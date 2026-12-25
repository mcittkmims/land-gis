"""Enrich listings with their physical OSM street name (reverse-geocoded locally in PostGIS).

Loads named Moldova roads from Geofabrik's ``moldova.gpkg`` (``gis_osm_roads_free``)
into a PostGIS ``osm_road`` table with a GiST spatial index, then assigns each
active listing's ``street_name`` to the nearest named road:
  - Matched parcel (``exact_parcel`` / ``portion``): within 80 m of the parcel polygon.
  - Approximate pin (unmatched): within 40 m of the pin.
"""

from __future__ import annotations

import logging
import os
from pathlib import Path
import sqlite3
from typing import Any

from psycopg2.extras import execute_values

from . import config
from .db import get_conn, transaction

log = logging.getLogger(__name__)

DEFAULT_GPKG_PATH = Path(
    os.environ.get("OSM_MOLDOVA_GPKG", "/home/mcittkmims/land-gis-data/osm/moldova.gpkg")
)


def _gpkg_blob_to_wkb(blob: bytes) -> bytes | None:
    if not blob or len(blob) < 8 or blob[:2] != b"GP":
        return None
    flags = blob[3]
    env_code = (flags >> 1) & 0x7
    env_lens = (0, 32, 48, 48, 64)
    if env_code >= len(env_lens):
        return None
    offset = 8 + env_lens[env_code]
    if offset >= len(blob):
        return None
    return bytes(blob[offset:])


def ensure_schema(conn: Any) -> None:
    with conn.cursor() as cur:
        cur.execute("ALTER TABLE listing ADD COLUMN IF NOT EXISTS street_name TEXT;")
        cur.execute(
            """
            CREATE TABLE IF NOT EXISTS osm_road (
                id SERIAL PRIMARY KEY,
                name TEXT NOT NULL,
                fclass TEXT,
                geom GEOMETRY(Geometry, 4326) NOT NULL
            );
            """
        )
        cur.execute(
            "CREATE INDEX IF NOT EXISTS idx_osm_road_geom ON osm_road USING GIST (geom);"
        )


def load_osm_roads(conn: Any, gpkg_path: Path = DEFAULT_GPKG_PATH, force: bool = False) -> int:
    ensure_schema(conn)
    with conn.cursor() as cur:
        cur.execute("SELECT COUNT(*) FROM osm_road;")
        existing = int(cur.fetchone()[0])
        if existing > 0 and not force:
            log.info("osm_road already populated with %d named roads", existing)
            return existing

    if not gpkg_path.exists():
        log.warning("OSM GeoPackage not found at %s; skipping road load", gpkg_path)
        return 0

    sq = sqlite3.connect(f"file:{gpkg_path}?mode=ro", uri=True)
    rows = sq.execute(
        """
        SELECT name, fclass, geom
        FROM gis_osm_roads_free
        WHERE name IS NOT NULL AND TRIM(name) <> '' AND geom IS NOT NULL
        """
    ).fetchall()
    sq.close()

    batch: list[tuple[str, str | None, bytes]] = []
    for name, fclass, blob in rows:
        wkb_bytes = _gpkg_blob_to_wkb(blob)
        if wkb_bytes:
            batch.append((str(name).strip(), str(fclass) if fclass else None, wkb_bytes))

    with conn.cursor() as cur:
        cur.execute("TRUNCATE TABLE osm_road RESTART IDENTITY;")
        chunk = 5000
        for i in range(0, len(batch), chunk):
            execute_values(
                cur,
                "INSERT INTO osm_road (name, fclass, geom) VALUES %s",
                batch[i : i + chunk],
                template="(%s, %s, ST_SetSRID(ST_GeomFromWKB(%s), 4326))",
            )
        cur.execute("ANALYZE osm_road;")
    log.info("Loaded %d named Moldova OSM roads into PostGIS", len(batch))
    return len(batch)


def enrich_listing_streets(conn: Any) -> dict[str, int]:
    ensure_schema(conn)
    with conn.cursor() as cur:
        cur.execute("SELECT COUNT(*) FROM osm_road;")
        if int(cur.fetchone()[0]) == 0:
            return {"parcel_streets": 0, "pin_streets": 0}

        # 1. Matched listings (exact_parcel / portion): up to 3 nearest distinct named roads within 120 m
        # (so parcels on a side lane off a major arterial like Șoseaua Muncești match both streets).
        cur.execute(
            """
            WITH parcel_geoms AS (
                SELECT lp.listing_id, ST_Union(p.geom) AS geom
                FROM listing_parcel lp
                JOIN listing l ON l.id = lp.listing_id
                JOIN parcel p ON p.cadastral_code = lp.cadastral_code
                WHERE l.active = TRUE
                GROUP BY lp.listing_id
            ),
            nearest AS (
                SELECT pg.listing_id,
                       (
                         SELECT string_agg(sub.name, ', ' ORDER BY sub.d)
                         FROM (
                           SELECT r.name, MIN(ST_Distance(r.geom::geography, pg.geom::geography)) AS d
                           FROM osm_road r
                           WHERE ST_DWithin(r.geom, pg.geom, 0.0018)
                             AND ST_DWithin(r.geom::geography, pg.geom::geography, 120)
                           GROUP BY r.name
                           ORDER BY d ASC
                           LIMIT 3
                         ) sub
                       ) AS street_name
                FROM parcel_geoms pg
            )
            UPDATE listing l
            SET street_name = n.street_name
            FROM nearest n
            WHERE l.id = n.listing_id
              AND n.street_name IS NOT NULL
              AND COALESCE(l.street_name, '') <> n.street_name
            """
        )
        parcel_streets = cur.rowcount

        # 2. Unmatched approximate listings: up to 2 nearest distinct named roads within 60 m of seller pin
        cur.execute(
            """
            WITH nearest AS (
                SELECT l.id AS listing_id,
                       (
                         SELECT string_agg(sub.name, ', ' ORDER BY sub.d)
                         FROM (
                           SELECT r.name, MIN(ST_Distance(r.geom::geography, l.pin_geom::geography)) AS d
                           FROM osm_road r
                           WHERE ST_DWithin(r.geom, l.pin_geom, 0.001)
                             AND ST_DWithin(r.geom::geography, l.pin_geom::geography, 60)
                           GROUP BY r.name
                           ORDER BY d ASC
                           LIMIT 2
                         ) sub
                       ) AS street_name
                FROM listing l
                WHERE l.active = TRUE
                  AND l.location_kind = 'approximate'
                  AND l.pin_geom IS NOT NULL
                  AND NOT EXISTS (SELECT 1 FROM listing_parcel lp WHERE lp.listing_id = l.id)
            )
            UPDATE listing l
            SET street_name = n.street_name
            FROM nearest n
            WHERE l.id = n.listing_id
              AND n.street_name IS NOT NULL
              AND COALESCE(l.street_name, '') <> n.street_name
            """
        )
        pin_streets = cur.rowcount

    return {"parcel_streets": parcel_streets, "pin_streets": pin_streets}


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    conn = get_conn(config.DATABASE_URL)
    try:
        with transaction(conn):
            load_osm_roads(conn)
            stats = enrich_listing_streets(conn)
            log.info("Street enrichment complete: %s", stats)
            print(stats)
    finally:
        conn.close()


if __name__ == "__main__":
    main()
