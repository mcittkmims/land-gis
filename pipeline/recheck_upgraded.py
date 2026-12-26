"""Targeted re-check runner for unmatched listings unlocked by the v9.2 matcher upgrades.

Usage (on bazzite inside landgis-pipeline container):
    # Pass 1 (~30s, zero GPU): text cadastral codes + Google Maps links + dedup + street enrichment
    python3 -m pipeline.recheck_upgraded --pass1-only

    # Pass 1 + Pass 2 (targeted GPU re-run on portals/communes affected by yellow-marking,
    # locality â/î/districtless, OCR-sector, and demoted-pin fixes)
    python3 -m pipeline.recheck_upgraded --gpu-limit 600
"""

from __future__ import annotations

import argparse
import logging

from . import config, deduplicate, enrich_streets, find_parcels
from .db import get_conn, transaction

log = logging.getLogger(__name__)


def select_pass1_ids(conn) -> list[int]:
    """Unmatched active ads with bare 10/11-digit/comma cadastral codes or Google Maps/GPS links."""
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT id
            FROM listing
            WHERE active = TRUE
              AND location_kind NOT IN ('exact_parcel', 'portion')
              AND (
                (COALESCE(title, '') || ' ' || COALESCE(description, '')) ~ '\\m[0-9]{10,11}\\M'
                OR (COALESCE(title, '') || ' ' || COALESCE(description, '')) ~ '\\m[0-9]{7}[.,/\\s-][0-9]{3,4}\\M'
                OR (COALESCE(title, '') || ' ' || COALESCE(description, '')) ~*
                   '(maps\\.app\\.goo\\.gl|goo\\.gl/maps|google\\.[a-z]+/maps|maps\\.google\\.|4[5-8]\\.[0-9]{4,}[,\\s]+2[6-9]\\.[0-9]{4,})'
              )
            ORDER BY id
            """
        )
        return [int(r[0]) for r in cur.fetchall()]


def select_pass2_ids(conn, limit: int | None = None) -> list[int]:
    """Unmatched active ads with photos that were directly affected by our v9.2 visual/locality fixes:
      1. All non-999 portals (okeyimobil, proimobil, casamare, accesimobil, carpatics, realist)
         which were hit by yellow-outline blindness, district=None / dist==loc locality bugs,
         1-parcel OCR sector skip, and demoted-pin interference.
      2. 999.md ads in â/î communes (Sângera, Hâncești, Bâc, Zâmbreni, Râșcani, Sângerei, Târnova)
         or recently upgraded with a Google Maps pin (approx_radius_m = 100).
    """
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT id
            FROM listing
            WHERE active = TRUE
              AND location_kind NOT IN ('exact_parcel', 'portion')
              AND jsonb_array_length(COALESCE(photos, '[]'::jsonb)) > 0
              AND (
                portal IN ('okeyimobil', 'proimobil', 'casamare', 'accesimobil', 'carpatics', 'realist')
                OR approx_radius_m = 100
                OR COALESCE(commune, '') ~* '(s[aâî]nger|h[aâî]nce|r[aâî][sș]can|z[aâî]mbren|t[aâî]rnov|\\bb[aâî]c\\b|gura b[aâî]c)'
                OR COALESCE(district, '') ~* '(h[aâî]nce|r[aâî][sș]can|s[aâî]ngerei)'
              )
            ORDER BY
              CASE portal
                WHEN 'okeyimobil' THEN 0
                WHEN 'proimobil' THEN 1
                WHEN 'realist' THEN 2
                WHEN 'carpatics' THEN 3
                WHEN 'accesimobil' THEN 4
                WHEN 'casamare' THEN 5
                ELSE 6
              END,
              id DESC
            """
        )
        ids = [int(r[0]) for r in cur.fetchall()]
    return ids[:limit] if limit else ids


def main() -> None:
    parser = argparse.ArgumentParser(description="Targeted re-check of unmatched ads for v9.2 upgrades.")
    parser.add_argument("--pass1-only", action="store_true", help="Only run fast text/gmaps + dedup + streets.")
    parser.add_argument("--gpu-limit", type=int, default=None, help="Cap Pass-2 GPU re-check count.")
    parser.add_argument("--batch-size", type=int, default=50, help="Subprocess batch size for Pass 2.")
    args = parser.parse_args()

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")

    conn = get_conn(config.DATABASE_URL)
    try:
        p1_ids = select_pass1_ids(conn)
    finally:
        conn.close()

    log.info("Pass 1 (text cadastral + Google Maps links): %d candidate listings", len(p1_ids))
    if p1_ids:
        stats1 = find_parcels.run_find_parcels(ids=p1_ids, text_only=True, force=True)
        log.info("Pass 1 stats: %s", stats1)

    conn = get_conn(config.DATABASE_URL)
    try:
        dedup1 = deduplicate.deduplicate(conn, clean_default_pins=True)
        log.info("Post-Pass-1 dedup: %s", dedup1)
        if not args.pass1_only:
            p2_ids = select_pass2_ids(conn, limit=args.gpu_limit)
        else:
            p2_ids = []
    finally:
        conn.close()

    if not args.pass1_only and p2_ids:
        log.info("Pass 2 (targeted GPU re-run): %d listings", len(p2_ids))
        stats2 = find_parcels.run_find_parcels(
            ids=p2_ids,
            text_only=False,
            batch_size=args.batch_size,
            force=True,
        )
        log.info("Pass 2 stats: %s", stats2)
        conn = get_conn(config.DATABASE_URL)
        try:
            dedup2 = deduplicate.deduplicate(conn, clean_default_pins=True)
            log.info("Post-Pass-2 dedup: %s", dedup2)
        finally:
            conn.close()

    conn = get_conn(config.DATABASE_URL)
    try:
        with transaction(conn):
            enrich_streets.load_osm_roads(conn)
            s_stats = enrich_streets.enrich_listing_streets(conn)
            log.info("Street enrichment: %s", s_stats)
    finally:
        conn.close()


if __name__ == "__main__":
    main()
