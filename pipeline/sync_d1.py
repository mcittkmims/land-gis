"""Sync PostGIS dataset from bazzite to Cloudflare D1 via the Worker's /api/internal/sync endpoint."""

from __future__ import annotations

import argparse
from datetime import datetime, timezone
import json
import logging
import os
import sys
import time
import urllib.error
import urllib.request
from typing import Any, Sequence

from . import config
from .db import get_conn

log = logging.getLogger(__name__)


def _post_sync(sync_url: str, token: str, payload: dict[str, Any], timeout: int = 45) -> dict[str, Any]:
    data = json.dumps(payload, default=str).encode("utf-8")
    req = urllib.request.Request(
        sync_url,
        data=data,
        headers={
            "Content-Type": "application/json",
            "X-Purge-Token": token,
            "User-Agent": "land-gis-sync-d1/1.0",
        },
        method="POST",
    )
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return json.loads(resp.read().decode("utf-8", errors="replace"))
        except urllib.error.HTTPError as exc:
            body = exc.read().decode("utf-8", errors="replace")
            if attempt < 2 and exc.code >= 500:
                time.sleep(2 * (attempt + 1))
                continue
            raise RuntimeError(f"Sync HTTP {exc.code}: {body[:400]}") from exc
        except Exception:
            if attempt < 2:
                time.sleep(2 * (attempt + 1))
                continue
            raise
    raise RuntimeError("Sync failed after retries")


def _chunks(items: Sequence[Any], size: int):
    for i in range(0, len(items), size):
        yield items[i : i + size]


def _num(v: Any) -> Any:
    if v is None:
        return None
    if isinstance(v, bool):
        return int(v)
    if isinstance(v, (int, float)):
        return round(float(v), 6)
    return v


def _listing_fp(r: dict[str, Any]) -> tuple[Any, ...]:
    return (
        _num(r.get("price")),
        r.get("currency"),
        _num(r.get("initial_price")),
        int(bool(r.get("has_price_drop"))),
        r.get("location_kind"),
        r.get("cadastral_code"),
        r.get("duplicate_group_id"),
        int(r.get("group_size") or 1),
        int(bool(r.get("active"))),
        _num(r.get("lat")),
        _num(r.get("lon")),
        r.get("terrain_type"),
        r.get("street_name"),
        int(1 if r.get("is_primary") is None else bool(r.get("is_primary"))),
    )


def sync_to_d1(
    dsn: str | None = None,
    sync_url: str | None = None,
    token: str | None = None,
    full: bool = False,
) -> dict[str, Any]:
    purge_url = os.environ.get("CACHE_PURGE_URL", "").strip()
    resolved_url = (sync_url or os.environ.get("D1_SYNC_URL", "").strip())
    if not resolved_url and purge_url:
        resolved_url = purge_url.replace("/api/internal/purge-cache", "/api/internal/sync")
    resolved_token = token or os.environ.get("CACHE_PURGE_TOKEN", "").strip()
    if not resolved_url or not resolved_token:
        raise RuntimeError("D1_SYNC_URL (or CACHE_PURGE_URL) and CACHE_PURGE_TOKEN must be set")

    t0 = time.monotonic()
    conn = get_conn(dsn or config.DATABASE_URL)
    try:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT
                  (SELECT COUNT(*) FROM listing) AS total_listings,
                  (SELECT COUNT(DISTINCT COALESCE(dgm.group_id, -l.id))
                   FROM listing l
                   LEFT JOIN duplicate_group_member dgm ON dgm.listing_id = l.id
                   WHERE l.active = TRUE) AS active_listings,
                  (SELECT COUNT(*) FROM parcel) AS total_parcels
                """
            )
            total_listings, active_listings, total_parcels = cur.fetchone()

            # Sync all active listings + any inactive siblings in an active duplicate group
            cur.execute(
                """
                WITH target_ids AS (
                    SELECT id FROM listing WHERE active = TRUE
                    UNION
                    SELECT dgm2.listing_id
                    FROM duplicate_group_member dgm1
                    JOIN listing l1 ON l1.id = dgm1.listing_id AND l1.active = TRUE
                    JOIN duplicate_group_member dgm2 ON dgm2.group_id = dgm1.group_id
                )
                SELECT
                    l.id, l.portal, l.external_id, l.url, l.title, l.description,
                    l.photos::text AS photos_json,
                    l.photos->>0 AS thumbnail_url,
                    l.area_m2, l.area_original,
                    l.price::double precision AS price,
                    l.currency,
                    ic.initial_price::double precision AS initial_price,
                    CASE WHEN ic.initial_price IS NOT NULL AND l.price IS NOT NULL AND ic.initial_price > l.price THEN 1 ELSE 0 END AS has_price_drop,
                    l.terrain_type, l.location_kind, l.approx_radius_m,
                    l.locality, l.district, l.commune,
                    TRIM(regexp_replace(translate(COALESCE(l.district, ''), 'şţŞŢ', 'șțȘȚ'), '\\s+mun\\.?$', '', 'i')) AS norm_district,
                    TRIM(translate(COALESCE(l.commune, ''), 'şţŞŢ', 'șțȘȚ')) AS norm_commune,
                    l.street_name,
                    CASE WHEN l.active AND ROW_NUMBER() OVER (
                        PARTITION BY COALESCE(dgm.group_id, -l.id)
                        ORDER BY
                            CASE WHEN l.active THEN 0 ELSE 1 END ASC,
                            CASE l.location_kind WHEN 'exact_parcel' THEN 0 WHEN 'portion' THEN 1 WHEN 'approximate' THEN 2 ELSE 3 END ASC,
                            CASE WHEN l.photos->>0 IS NOT NULL THEN 0 ELSE 1 END ASC,
                            l.last_seen_at DESC,
                            l.id DESC
                    ) = 1 THEN 1 ELSE 0 END AS is_primary,
                    to_char(l.first_seen_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS first_seen_at,
                    to_char(l.last_seen_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS last_seen_at,
                    l.active,
                    COALESCE(ST_Y(mp.centroid), CASE WHEN l.location_kind <> 'village' THEN ST_Y(l.pin_geom) ELSE NULL END) AS lat,
                    COALESCE(ST_X(mp.centroid), CASE WHEN l.location_kind <> 'village' THEN ST_X(l.pin_geom) ELSE NULL END) AS lon,
                    mp.cadastral_code, mp.land_use, mp.parcel_area_m2, mp.sale_type, mp.parcel_geojson,
                    CASE WHEN dgm.group_id IS NOT NULL THEN (
                        SELECT MIN(m_id.listing_id)
                        FROM duplicate_group_member m_id
                        WHERE m_id.group_id = dgm.group_id
                    ) ELSE NULL END AS duplicate_group_id,
                    dg.reason AS duplicate_reason,
                    COALESCE((SELECT COUNT(*) FROM duplicate_group_member m2 WHERE m2.group_id = dgm.group_id), 1) AS group_size,
                    CASE WHEN dgm.group_id IS NOT NULL THEN (
                        SELECT array_to_string(ARRAY(
                            SELECT DISTINCT l2.portal
                            FROM duplicate_group_member m3
                            JOIN listing l2 ON l2.id = m3.listing_id
                            WHERE m3.group_id = dgm.group_id
                            ORDER BY l2.portal
                        ), ',')
                    ) ELSE l.portal END AS group_portals
                FROM listing l
                JOIN target_ids t ON t.id = l.id
                LEFT JOIN duplicate_group_member dgm ON dgm.listing_id = l.id
                LEFT JOIN duplicate_group dg ON dg.id = dgm.group_id
                LEFT JOIN LATERAL (
                    SELECT lp.cadastral_code, lp.sale_type, pr.land_use, pr.area_m2 AS parcel_area_m2,
                           ST_Centroid(pr.geom) AS centroid,
                           ST_AsGeoJSON(pr.geom, 6) AS parcel_geojson
                    FROM listing_parcel lp
                    JOIN parcel pr ON pr.cadastral_code = lp.cadastral_code
                    WHERE lp.listing_id = l.id
                    ORDER BY pr.area_m2 DESC NULLS LAST, lp.cadastral_code ASC
                    LIMIT 1
                ) mp ON TRUE
                LEFT JOIN LATERAL (
                    SELECT NULLIF(regexp_replace(split_part(lc.old_value, ' ', 1), '[^0-9.]', '', 'g'), '')::numeric AS initial_price
                    FROM listing_change lc
                    WHERE lc.listing_id = l.id AND lc.field = 'price'
                    ORDER BY lc.changed_at ASC, lc.id ASC
                    LIMIT 1
                ) ic ON TRUE
                ORDER BY l.id
                """
            )
            listing_cols = [d[0] for d in cur.description]
            listings = [dict(zip(listing_cols, row)) for row in cur.fetchall()]
            target_id_list = [r["id"] for r in listings]

            cur.execute(
                """
                SELECT
                    lp.listing_id, lp.cadastral_code, lp.method, lp.sale_type, lp.finder_version,
                    to_char(lp.matched_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS matched_at,
                    pr.area_m2, pr.land_use,
                    pr.snapshot_date::text AS snapshot_date,
                    ST_AsGeoJSON(pr.geom, 6) AS geojson,
                    ST_Y(ST_Centroid(pr.geom)) AS centroid_lat,
                    ST_X(ST_Centroid(pr.geom)) AS centroid_lon
                FROM listing_parcel lp
                JOIN parcel pr ON pr.cadastral_code = lp.cadastral_code
                WHERE lp.listing_id = ANY(%s)
                ORDER BY lp.listing_id, lp.cadastral_code
                """,
                (target_id_list,),
            )
            parcel_cols = [d[0] for d in cur.description]
            parcels = [dict(zip(parcel_cols, row)) for row in cur.fetchall()]

            cur.execute(
                """
                SELECT
                    id, listing_id,
                    to_char(changed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS changed_at,
                    field, old_value, new_value
                FROM listing_change
                WHERE listing_id = ANY(%s)
                  AND field IN ('price', 'status')
                ORDER BY id
                """,
                (target_id_list,),
            )
            change_cols = [d[0] for d in cur.description]
            changes = [dict(zip(change_cols, row)) for row in cur.fetchall()]
    finally:
        conn.close()

    log.info(
        "Exported from PostGIS in %.1fs: %d listings, %d parcel links, %d changes",
        time.monotonic() - t0,
        len(listings),
        len(parcels),
        len(changes),
    )

    if full:
        _post_sync(resolved_url, resolved_token, {"action": "clear_all"})
        listings_to_upsert = listings
        listings_to_delete: list[int] = []
        parcels_to_upsert = parcels
        parcels_to_delete: list[list[Any]] = []
        changes_to_upsert = changes
    else:
        state = _post_sync(resolved_url, resolved_token, {"action": "get_state"})
        remote_listings = {int(r["id"]): _listing_fp(r) for r in state.get("listings") or []}
        remote_parcels = {
            (int(r["listing_id"]), str(r["cadastral_code"])): (r.get("sale_type"), r.get("method"))
            for r in state.get("parcels") or []
        }
        max_change_id = int(state.get("max_change_id") or 0)

        local_ids = {int(r["id"]) for r in listings}
        listings_to_delete = sorted(remote_listings.keys() - local_ids)
        listings_to_upsert = [
            r for r in listings if remote_listings.get(int(r["id"])) != _listing_fp(r)
        ]

        local_parcel_keys = {(int(r["listing_id"]), str(r["cadastral_code"])) for r in parcels}
        parcels_to_delete = [
            [lid, code]
            for (lid, code) in sorted(remote_parcels.keys() - local_parcel_keys)
            if lid in local_ids
        ]
        parcels_to_upsert = [
            r
            for r in parcels
            if remote_parcels.get((int(r["listing_id"]), str(r["cadastral_code"])))
            != (r.get("sale_type"), r.get("method"))
        ]

        new_listing_ids = {int(r["id"]) for r in listings if int(r["id"]) not in remote_listings}
        changes_to_upsert = [
            r
            for r in changes
            if int(r["id"]) > max_change_id or int(r["listing_id"]) in new_listing_ids
        ]

    log.info(
        "Incremental diff: +%d/-%d listings, +%d/-%d parcels, +%d changes",
        len(listings_to_upsert),
        len(listings_to_delete),
        len(parcels_to_upsert),
        len(parcels_to_delete),
        len(changes_to_upsert),
    )

    rows_written = 0

    for chunk in _chunks(listings_to_delete, 50):
        res = _post_sync(resolved_url, resolved_token, {"action": "delete_listings", "ids": chunk})
        rows_written += int(res.get("rows_written") or 0)

    for chunk in _chunks(listings_to_upsert, 150):
        res = _post_sync(resolved_url, resolved_token, {"action": "upsert_listings", "rows": chunk})
        rows_written += int(res.get("rows_written") or 0)

    for chunk in _chunks(parcels_to_delete, 100):
        res = _post_sync(resolved_url, resolved_token, {"action": "delete_parcels", "keys": chunk})
        rows_written += int(res.get("rows_written") or 0)

    for chunk in _chunks(parcels_to_upsert, 250):
        res = _post_sync(resolved_url, resolved_token, {"action": "upsert_parcels", "rows": chunk})
        rows_written += int(res.get("rows_written") or 0)

    for chunk in _chunks(changes_to_upsert, 500):
        res = _post_sync(resolved_url, resolved_token, {"action": "upsert_changes", "rows": chunk})
        rows_written += int(res.get("rows_written") or 0)

    meta_res = _post_sync(
        resolved_url,
        resolved_token,
        {
            "action": "set_meta",
            "listings": total_listings,
            "active_listings": active_listings,
            "parcels": total_parcels,
            "synced_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "purge": True,
        },
    )
    rows_written += int(meta_res.get("rows_written") or 0)

    elapsed = round(time.monotonic() - t0, 1)
    summary = {
        "mode": "full" if full else "incremental",
        "listings_synced": len(listings_to_upsert),
        "listings_deleted": len(listings_to_delete),
        "parcels_synced": len(parcels_to_upsert),
        "parcels_deleted": len(parcels_to_delete),
        "changes_synced": len(changes_to_upsert),
        "d1_rows_written": rows_written,
        "active_listings": active_listings,
        "total_parcels": total_parcels,
        "cacheVersion": meta_res.get("cacheVersion"),
        "elapsed_sec": elapsed,
    }
    log.info("D1 sync complete: %s", summary)
    return summary


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Sync PostGIS data to Cloudflare D1.")
    parser.add_argument("--dsn", default=None)
    parser.add_argument("--url", default=None)
    parser.add_argument("--full", action="store_true", help="Clear and reload all D1 tables instead of incremental diff.")
    args = parser.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    res = sync_to_d1(dsn=args.dsn, sync_url=args.url, full=args.full)
    print(json.dumps(res))
    return 0


if __name__ == "__main__":
    sys.exit(main())
