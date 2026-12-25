"""Load raw portal snapshots into PostGIS ``listing`` and ``listing_change`` tables."""

from __future__ import annotations

import argparse
import json
import sys
from datetime import datetime, timezone
from decimal import Decimal, ROUND_HALF_UP
from pathlib import Path
from typing import Any, Optional, Union

from psycopg2.extras import Json, execute_batch, execute_values

from . import config
from .clean_data import extract_area_from_text
from .db import get_conn, transaction
from .parsers import PARSERS


def _parse_iso_timestamp(value: str) -> datetime:
    """Parse an ISO-8601 timestamp string into a timezone-aware datetime (Python 3.9 safe)."""
    text = value.strip()
    if text.endswith("Z"):
        text = f"{text[:-1]}+00:00"
    dt = datetime.fromisoformat(text)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt


def format_price(
    price: Optional[Union[Decimal, int, float, str]],
    currency: Optional[str],
) -> Optional[str]:
    """Format price and currency cleanly without trailing ``.00`` for integers."""
    if price is None or currency is None:
        return None
    dec = price if isinstance(price, Decimal) else Decimal(str(price))
    dec = dec.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    if dec == dec.to_integral_value():
        return f"{int(dec)} {currency}"
    return f"{dec:.2f} {currency}"


def _read_manifest(snapshot_dir: Path) -> dict[str, Any]:
    manifest_path = snapshot_dir / "manifest.json"
    with open(manifest_path, "r", encoding="utf-8") as f:
        return json.load(f)


def discover_snapshots(
    raw_root: Union[str, Path],
    portal: str = "999",
    complete_only: bool = True,
) -> list[Path]:
    """Recursively find snapshot directories containing a top-level ``manifest.json``.

    Skips per-source manifests (which lack a ``sources`` dict), filters by portal
    presence (and ``status == "complete"`` + ``pagination_complete is True`` when
    ``complete_only=True``), and returns directories sorted oldest -> newest.
    """
    root = Path(raw_root)
    if not root.is_dir():
        return []

    matched: list[tuple[datetime, Path]] = []
    for manifest_path in root.rglob("manifest.json"):
        try:
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if not isinstance(manifest, dict):
            continue
        sources = manifest.get("sources")
        if not isinstance(sources, dict) or portal not in sources:
            continue
        started_at = manifest.get("started_at")
        if not isinstance(started_at, str) or not started_at:
            continue
        src = sources[portal]
        if not isinstance(src, dict):
            continue
        if complete_only and not (
            src.get("status") == "complete" and src.get("pagination_complete") is True
        ):
            continue
        try:
            ts = _parse_iso_timestamp(started_at)
        except ValueError:
            continue
        matched.append((ts, manifest_path.parent))

    matched.sort(key=lambda item: (item[0], str(item[1])))
    return [path for _, path in matched]


def load_snapshot(
    conn,
    snapshot_dir: Union[str, Path],
    portal: str = "999",
    include_partial: bool = False,
) -> dict[str, Any]:
    """Load one snapshot into PostGIS and record price/status changes.

    Failed source runs are skipped (returning ``{"skipped": True, "reason": ...}``)
    unless ``include_partial=True``. Missing ads are deactivated ONLY when the
    source manifest reports both ``status == "complete"`` and
    ``pagination_complete is True``.
    """
    snap_path = Path(snapshot_dir)
    if portal not in PARSERS:
        raise ValueError(f"Unsupported portal: {portal!r}")

    manifest = _read_manifest(snap_path)
    sources = manifest.get("sources") or {}
    if portal not in sources:
        return {
            "portal": portal,
            "snapshot": str(snap_path),
            "status": "missing",
            "skipped": True,
            "reason": f"portal '{portal}' not present in manifest sources",
        }

    src = sources[portal]
    src_status = src.get("status") or "unknown"
    pagination_complete = src.get("pagination_complete") is True
    snap_ts = _parse_iso_timestamp(manifest["started_at"])

    if not include_partial and src_status == "failed":
        return {
            "portal": portal,
            "snapshot": str(snap_path),
            "status": src_status,
            "skipped": True,
            "reason": "source status is 'failed' (pass include_partial=True to load)",
        }

    ads = PARSERS[portal](snap_path)
    can_deactivate = src_status == "complete" and pagination_complete

    inserted = 0
    updated = 0
    skipped_older = 0
    price_changes = 0
    reactivated = 0
    deactivated = 0
    content_changed = 0

    seen_ids: set[str] = set()
    changes_to_insert: list[tuple[int, datetime, str, Optional[str], Optional[str]]] = []
    updates_to_apply: list[tuple[Any, ...]] = []

    with transaction(conn):
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT id, external_id, price, currency, active,
                       content_hash, last_seen_at, location_kind, description
                FROM listing
                WHERE portal = %s
                """,
                (portal,),
            )
            existing: dict[str, dict[str, Any]] = {}
            for row in cur.fetchall():
                existing[row[1]] = {
                    "id": row[0],
                    "price": row[2],
                    "currency": row[3],
                    "active": row[4],
                    "content_hash": row[5],
                    "last_seen_at": row[6],
                    "location_kind": row[7],
                    "description": row[8],
                }

            for ad in ads:
                if ad.get("area_m2") is None or ad["area_m2"] <= 0:
                    fb_m2, fb_orig = extract_area_from_text(ad.get("title"), ad.get("description"))
                    if fb_m2 is not None:
                        ad["area_m2"] = fb_m2
                        ad["area_original"] = fb_orig
                ext_id = ad["external_id"]
                seen_ids.add(ext_id)
                lat = ad["lat"]
                lon = ad["lon"]

                prev = existing.get(ext_id)
                if prev is None:
                    location_kind = "approximate" if lat is not None else "village"
                    cur.execute(
                        """
                        INSERT INTO listing (
                            portal, external_id, url, title, description, photos,
                            area_m2, area_original, price, currency,
                            pin_geom, approx_radius_m, location_kind, locality,
                            first_seen_at, last_seen_at, active,
                            finder_version, content_hash, district, commune, pin_zoom,
                            external_links
                        ) VALUES (
                            %s, %s, %s, %s, %s, %s,
                            %s, %s, %s, %s,
                            CASE
                                WHEN %s::double precision IS NOT NULL AND %s::double precision IS NOT NULL
                                THEN ST_SetSRID(ST_MakePoint(%s::double precision, %s::double precision), 4326)
                                ELSE NULL
                            END,
                            %s, %s, %s,
                            %s, %s, TRUE,
                            NULL, %s, %s, %s, %s,
                            %s
                        )
                        """,
                        (
                            portal,
                            ext_id,
                            ad["url"],
                            ad["title"],
                            ad["description"],
                            Json(ad["photos"]),
                            ad["area_m2"],
                            ad["area_original"],
                            ad["price"],
                            ad["currency"],
                            lon,
                            lat,
                            lon,
                            lat,
                            ad["approx_radius_m"],
                            location_kind,
                            ad["locality"],
                            snap_ts,
                            snap_ts,
                            ad["content_hash"],
                            ad["district"],
                            ad["commune"],
                            ad["pin_zoom"],
                            Json(ad.get("external_links") or {}),
                        ),
                    )
                    inserted += 1
                    continue

                if prev["last_seen_at"] >= snap_ts:
                    skipped_older += 1
                    continue

                listing_id = prev["id"]

                old_price_fmt = format_price(prev["price"], prev["currency"])
                new_price_fmt = format_price(ad["price"], ad["currency"])
                if old_price_fmt != new_price_fmt and (
                    old_price_fmt is not None or new_price_fmt is not None
                ):
                    changes_to_insert.append(
                        (listing_id, snap_ts, "price", old_price_fmt, new_price_fmt)
                    )
                    price_changes += 1

                if not prev["active"]:
                    changes_to_insert.append(
                        (listing_id, snap_ts, "status", "inactive", "active")
                    )
                    reactivated += 1

                old_desc = (prev.get("description") or "").strip()
                new_desc = (ad.get("description") or "").strip()
                if old_desc and new_desc != old_desc:
                    changes_to_insert.append(
                        (listing_id, snap_ts, "description", old_desc, new_desc or None)
                    )

                hash_changed = prev["content_hash"] != ad["content_hash"]
                if hash_changed:
                    content_changed += 1

                prev_kind = prev["location_kind"]
                if prev_kind in ("exact_parcel", "portion"):
                    new_location_kind = prev_kind
                else:
                    new_location_kind = "approximate" if lat is not None else "village"

                updates_to_apply.append(
                    (
                        ad["url"],
                        ad["title"],
                        ad["description"],
                        Json(ad["photos"]),
                        ad["area_m2"],
                        ad["area_original"],
                        ad["price"],
                        ad["currency"],
                        lon,
                        lat,
                        lon,
                        lat,
                        ad["approx_radius_m"],
                        new_location_kind,
                        ad["locality"],
                        snap_ts,
                        hash_changed,
                        ad["content_hash"],
                        ad["district"],
                        ad["commune"],
                        ad["pin_zoom"],
                        Json(ad.get("external_links") or {}),
                        listing_id,
                    )
                )
                updated += 1

            if updates_to_apply:
                execute_batch(
                    cur,
                    """
                    UPDATE listing SET
                        url = %s,
                        title = %s,
                        description = %s,
                        photos = %s,
                        area_m2 = %s,
                        area_original = %s,
                        price = %s,
                        currency = %s,
                        pin_geom = CASE
                            WHEN %s::double precision IS NOT NULL AND %s::double precision IS NOT NULL
                            THEN ST_SetSRID(ST_MakePoint(%s::double precision, %s::double precision), 4326)
                            ELSE NULL
                        END,
                        approx_radius_m = %s,
                        location_kind = %s,
                        locality = %s,
                        last_seen_at = %s,
                        active = TRUE,
                        finder_version = CASE WHEN %s THEN NULL ELSE finder_version END,
                        content_hash = %s,
                        district = %s,
                        commune = %s,
                        pin_zoom = %s,
                        external_links = %s
                    WHERE id = %s
                    """,
                    updates_to_apply,
                    page_size=200,
                )

            if can_deactivate:
                to_deactivate: list[int] = []
                for ext_id, prev in existing.items():
                    if (
                        prev["active"]
                        and ext_id not in seen_ids
                        and prev["last_seen_at"] < snap_ts
                    ):
                        to_deactivate.append(prev["id"])
                        changes_to_insert.append(
                            (prev["id"], snap_ts, "status", "active", "inactive")
                        )
                if to_deactivate:
                    cur.execute(
                        "UPDATE listing SET active = FALSE WHERE id = ANY(%s)",
                        (to_deactivate,),
                    )
                    deactivated = len(to_deactivate)

            if changes_to_insert:
                execute_values(
                    cur,
                    """
                    INSERT INTO listing_change (
                        listing_id, changed_at, field, old_value, new_value
                    ) VALUES %s
                    """,
                    changes_to_insert,
                    page_size=500,
                )

    return {
        "portal": portal,
        "snapshot": str(snap_path),
        "status": src_status,
        "seen": len(ads),
        "inserted": inserted,
        "updated": updated,
        "skipped_older": skipped_older,
        "price_changes": price_changes,
        "reactivated": reactivated,
        "deactivated": deactivated,
        "content_changed": content_changed,
    }


def load_all_snapshots(
    conn,
    raw_root: Union[str, Path],
    portal: str = "999",
    last: Optional[int] = None,
    include_partial: bool = False,
) -> list[dict[str, Any]]:
    """Discover and chronologically load snapshots from ``raw_root``."""
    snapshots = discover_snapshots(
        raw_root,
        portal=portal,
        complete_only=not include_partial,
    )
    if last is not None:
        if last <= 0:
            return []
        snapshots = snapshots[-last:]

    results: list[dict[str, Any]] = []
    for snap_dir in snapshots:
        stats = load_snapshot(
            conn,
            snap_dir,
            portal=portal,
            include_partial=include_partial,
        )
        results.append(stats)
    return results


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Load raw portal listing snapshots into PostGIS."
    )
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument(
        "--snapshot",
        type=Path,
        help="Path to a single snapshot directory containing manifest.json.",
    )
    group.add_argument(
        "--all-from",
        type=Path,
        help="Root raw data directory to discover snapshots from.",
    )
    parser.add_argument(
        "--portal",
        default="999",
        help="Portal key to load, comma-separated list, or 'all' (default: 999).",
    )
    parser.add_argument(
        "--last",
        type=int,
        default=None,
        help="When using --all-from, load only the most recent N snapshots.",
    )
    parser.add_argument(
        "--include-partial",
        action="store_true",
        help="Include failed/incomplete snapshots (disappearance deactivation stays disabled).",
    )
    return parser


def _resolve_portals(portal_arg: str) -> list[str]:
    if portal_arg.strip().lower() == "all":
        return list(PARSERS.keys())
    return [p.strip() for p in portal_arg.split(",") if p.strip()]


def main(argv: Optional[list[str]] = None) -> int:
    args = _build_parser().parse_args(argv)
    portals = _resolve_portals(args.portal)
    conn = get_conn()
    try:
        if args.snapshot is not None:
            if len(portals) == 1:
                output: Any = load_snapshot(
                    conn,
                    args.snapshot,
                    portal=portals[0],
                    include_partial=args.include_partial,
                )
            else:
                output = [
                    load_snapshot(
                        conn,
                        args.snapshot,
                        portal=p,
                        include_partial=args.include_partial,
                    )
                    for p in portals
                ]
        else:
            if len(portals) == 1:
                output = load_all_snapshots(
                    conn,
                    args.all_from,
                    portal=portals[0],
                    last=args.last,
                    include_partial=args.include_partial,
                )
            else:
                output = {
                    p: load_all_snapshots(
                        conn,
                        args.all_from,
                        portal=p,
                        last=args.last,
                        include_partial=args.include_partial,
                    )
                    for p in portals
                }
        print(json.dumps(output, indent=2, ensure_ascii=False))
    finally:
        conn.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
