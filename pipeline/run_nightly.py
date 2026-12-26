"""Nightly orchestrator for the Land GIS Moldova pipeline.

Runs the four pipeline steps in order with timestamped logging:
    1. collect       (optional; skipped with --skip-collect or --snapshot)
    2. load_listings (loads collected, --snapshot, or latest complete snapshot)
    3. find_parcels  (optional; skipped with --skip-finder)
    4. deduplicate   (optional; skipped with --skip-dedup)

Sibling modules are imported lazily inside each step so this module can
be imported standalone.
"""

from __future__ import annotations

import argparse
import json
import logging
from pathlib import Path
import re
import sys
import time
from typing import Any, Optional, Sequence

from . import config
from .db import get_conn

log = logging.getLogger(__name__)

_DATE_DIR_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def _read_json(path: Path) -> Optional[dict[str, Any]]:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def find_latest_snapshot(raw_dir: Path, portal: str = "999") -> Optional[Path]:
    """Return the latest complete snapshot directory under ``raw_dir``.

    Walks ``YYYY-MM-DD/<run_id>`` directories in reverse chronological order.
    Prefers snapshots whose top-level ``manifest.json`` reports a completed
    status or where ``<portal>/manifest.json`` marks ``pagination_complete``
    as true; falls back to the newest snapshot containing ``<portal>/index.json``.
    """
    if not raw_dir.is_dir():
        return None

    fallback: Optional[Path] = None
    date_dirs = sorted(
        (p for p in raw_dir.iterdir() if p.is_dir() and _DATE_DIR_RE.match(p.name)),
        key=lambda p: p.name,
        reverse=True,
    )
    for date_dir in date_dirs:
        run_dirs = sorted(
            (p for p in date_dir.iterdir() if p.is_dir()),
            key=lambda p: p.name,
            reverse=True,
        )
        for run_dir in run_dirs:
            portal_dir = run_dir / portal
            index_file = portal_dir / "index.json"
            if not index_file.is_file():
                continue

            if fallback is None:
                fallback = run_dir

            root_manifest = _read_json(run_dir / "manifest.json") or {}
            portal_manifest = _read_json(portal_dir / "manifest.json") or {}
            root_status = str(root_manifest.get("status", "")).lower()
            portal_source = (root_manifest.get("sources") or {}).get(portal) or {}

            if portal_source or portal_manifest:
                is_complete = (
                    (
                        str(portal_source.get("status", "")).lower() == "complete"
                        and portal_source.get("pagination_complete") is True
                    )
                    or (
                        str(portal_manifest.get("status", "")).lower() == "complete"
                        and portal_manifest.get("pagination_complete") is True
                    )
                )
            else:
                is_complete = root_status in ("ok", "complete", "completed", "success")
            if is_complete:
                return run_dir

    return fallback


def _run_step(name: str, fn) -> Any:
    log.info("=== START step: %s ===", name)
    t0 = time.monotonic()
    result = fn()
    elapsed = time.monotonic() - t0
    log.info("=== END step: %s (%.1fs) stats=%s ===", name, elapsed, result)
    return result


def _step_collect(
    raw_dir: Path,
    sources: Optional[Sequence[str]],
    max_pages: Optional[int],
    max_details: Optional[int],
) -> tuple[Path, dict[str, Any]]:
    from . import collect as collect_mod

    snapshot_root, state = collect_mod.collect(
        sources=sources,
        output=raw_dir,
        max_pages=max_pages,
        max_details=max_details,
    )
    status = str((state or {}).get("status", "")).lower()
    if status == "failed":
        raise RuntimeError(f"collect step failed for snapshot {snapshot_root}")
    return Path(snapshot_root), state


def _step_load_listings(snapshot_dir: Path, portals: Sequence[str]) -> dict[str, Any]:
    from . import load_listings as load_mod

    if not snapshot_dir.is_dir():
        raise FileNotFoundError(f"Snapshot directory does not exist: {snapshot_dir}")
    conn = get_conn()
    try:
        out: dict[str, Any] = {}
        for portal in portals:
            out[portal] = load_mod.load_snapshot(conn, snapshot_dir=snapshot_dir, portal=portal)
        return out
    finally:
        conn.close()


def _step_find_parcels(
    text_only: bool,
    finder_limit: Optional[int],
    batch_size: int,
) -> dict[str, int]:
    from . import find_parcels as finder_mod

    return finder_mod.run_find_parcels(
        limit=finder_limit,
        text_only=text_only,
        batch_size=batch_size,
    )


def _step_deduplicate() -> dict[str, int]:
    from . import deduplicate as dedup_mod

    conn = get_conn()
    try:
        return dedup_mod.deduplicate(conn, clean_default_pins=True)
    finally:
        conn.close()


def _step_ai_dedup(
    max_pairs: int, vision_max_pairs: int, model: Optional[str]
) -> dict[str, Any]:
    from . import ai_dedup as ai_mod

    conn = get_conn()
    try:
        kwargs: dict[str, Any] = {}
        if model:
            kwargs["model"] = model
        text_stats = ai_mod.verify_borderline_pairs(conn, max_pairs=max_pairs, **kwargs)
        vision_stats = ai_mod.verify_vision_pairs(
            conn, max_pairs=vision_max_pairs, **kwargs
        )
        return {"text": text_stats, "vision": vision_stats}
    finally:
        conn.close()


def _step_enrich_streets() -> dict[str, int]:
    from . import enrich_streets as streets_mod
    from . import geocode_approx
    from .db import transaction

    conn = get_conn()
    try:
        with transaction(conn):
            streets_mod.load_osm_roads(conn)
            geocode_approx.load_osm_places(conn)
            geo_stats = geocode_approx.geocode_village_listings(conn)
            street_stats = streets_mod.enrich_listing_streets(conn)
            return {**geo_stats, **street_stats}
    finally:
        conn.close()


def run_nightly(args: argparse.Namespace) -> dict[str, Any]:
    """Execute the nightly pipeline according to parsed CLI arguments."""
    summary: dict[str, Any] = {}
    raw_dir = Path(args.raw_dir)
    snapshot_dir: Optional[Path] = Path(args.snapshot) if args.snapshot else None

    # 1. Collect
    if args.skip_collect or snapshot_dir is not None:
        reason = "--snapshot provided" if snapshot_dir is not None else "--skip-collect"
        log.info("Skipping step: collect (%s)", reason)
    else:
        collected_root, state = _run_step(
            "collect",
            lambda: _step_collect(
                raw_dir=raw_dir,
                sources=args.sources,
                max_pages=args.max_pages,
                max_details=args.max_details,
            ),
        )
        snapshot_dir = collected_root
        summary["collect"] = {
            "snapshot": str(collected_root),
            "status": (state or {}).get("status"),
        }

    # 2. Load listings
    if getattr(args, "skip_load", False):
        log.info("Skipping step: load_listings (--skip-load)")
    else:
        portals = list(args.portals) if getattr(args, "portals", None) else [args.portal]
        if snapshot_dir is None:
            snapshot_dir = find_latest_snapshot(raw_dir, portal=portals[0])
            if snapshot_dir is None:
                raise FileNotFoundError(
                    f"No complete snapshot found for portal '{portals[0]}' in {raw_dir}"
                )
            log.info("Selected latest snapshot: %s", snapshot_dir)

        summary["load_listings"] = _run_step(
            "load_listings",
            lambda: _step_load_listings(snapshot_dir=snapshot_dir, portals=portals),
        )

    # 3a. Pre-deduplicate so new duplicate listings inherit known parcels before GPU matching
    if not args.skip_dedup and not args.skip_finder:
        summary["deduplicate_pre"] = _run_step("deduplicate_pre", _step_deduplicate)

    # 3b. Find parcels
    if args.skip_finder:
        log.info("Skipping step: find_parcels (--skip-finder)")
    else:
        summary["find_parcels"] = _run_step(
            "find_parcels",
            lambda: _step_find_parcels(
                text_only=args.text_only,
                finder_limit=args.finder_limit,
                batch_size=args.batch_size,
            ),
        )

    # 4. Deduplicate (+ optional cached AI verification for uncached borderline pairs)
    if args.skip_dedup:
        log.info("Skipping step: deduplicate (--skip-dedup)")
    else:
        summary["deduplicate"] = _run_step("deduplicate", _step_deduplicate)
        if not getattr(args, "skip_ai_dedup", False):
            ai_stats = _run_step(
                "ai_dedup",
                lambda: _step_ai_dedup(
                    max_pairs=getattr(args, "ai_dedup_limit", 60),
                    vision_max_pairs=getattr(args, "ai_vision_limit", 30),
                    model=getattr(args, "ai_dedup_model", None),
                ),
            )
            summary["ai_dedup"] = ai_stats
            new_same = (
                (ai_stats.get("text") or {}).get("same_plot", 0)
                + (ai_stats.get("vision") or {}).get("same_plot", 0)
            )
            if new_same > 0:
                summary["deduplicate_post_ai"] = _run_step(
                    "deduplicate_post_ai", _step_deduplicate
                )

    # 5. Enrich physical OSM street names (fast local PostGIS spatial join)
    summary["enrich_streets"] = _run_step("enrich_streets", _step_enrich_streets)

    return summary


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Run the Land GIS Moldova nightly pipeline end-to-end."
    )
    parser.add_argument(
        "--skip-collect",
        action="store_true",
        help="Skip downloading a fresh snapshot.",
    )
    parser.add_argument(
        "--skip-load",
        action="store_true",
        help="Skip loading raw snapshots into the database (run finder/dedup directly on DB).",
    )
    parser.add_argument(
        "--snapshot",
        type=Path,
        default=None,
        help="Existing snapshot directory to load (implies --skip-collect).",
    )
    parser.add_argument(
        "--raw-dir",
        type=Path,
        default=config.RAW_DATA_DIR,
        help="Root directory of raw snapshots (default: pipeline.config.RAW_DATA_DIR).",
    )
    parser.add_argument(
        "--portals",
        nargs="+",
        default=["999", "proimobil", "casamare", "carpatics", "accesimobil", "realist", "okeyimobil"],
        help="Portals to load from the snapshot.",
    )
    parser.add_argument(
        "--sources",
        nargs="+",
        default=["999", "proimobil", "casamare", "carpatics", "accesimobil", "realist", "okeyimobil"],
        help="Sources passed to collect.",
    )
    parser.add_argument(
        "--text-only",
        action="store_true",
        help="Run parcel finder in text/GPS-only mode (no photo OCR).",
    )
    parser.add_argument(
        "--finder-limit",
        type=int,
        default=None,
        help="Maximum number of listings to process in find_parcels.",
    )
    parser.add_argument(
        "--batch-size",
        type=int,
        default=int(config.get_hardware_profile()["batch_size"]),
        help="Batch size passed to find_parcels (default from hardware profile).",
    )
    parser.add_argument(
        "--skip-finder",
        action="store_true",
        help="Skip the find_parcels step.",
    )
    parser.add_argument(
        "--skip-dedup",
        action="store_true",
        help="Skip the deduplicate step.",
    )
    parser.add_argument(
        "--skip-ai-dedup",
        action="store_true",
        help="Skip AI borderline duplicate verification (cached verdicts still apply).",
    )
    parser.add_argument(
        "--ai-dedup-limit",
        type=int,
        default=60,
        help="Max uncached text borderline pairs to send to agy CLI per nightly run (default: 60).",
    )
    parser.add_argument(
        "--ai-vision-limit",
        type=int,
        default=30,
        help="Max uncached dHash/uncertain vision pairs to send to agy CLI per nightly run (default: 30).",
    )
    parser.add_argument(
        "--ai-dedup-model",
        default=None,
        help="Override agy --model for AI borderline dedup (default: Gemini Helium (Medium)).",
    )
    parser.add_argument(
        "--max-pages",
        type=int,
        default=None,
        help="Testing page limit per source passed to collect.",
    )
    parser.add_argument(
        "--max-details",
        type=int,
        default=None,
        help="Testing detail limit per source passed to collect.",
    )
    return parser


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)

    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s: %(message)s",
    )

    started = time.monotonic()
    log.info("Nightly pipeline started.")
    try:
        summary = run_nightly(args)
    except Exception:
        log.exception("Nightly pipeline failed after %.1fs.", time.monotonic() - started)
        return 1

    log.info(
        "Nightly pipeline completed in %.1fs: %s",
        time.monotonic() - started,
        json.dumps(summary, default=str, sort_keys=True),
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
