"""Load cadastral parcel polygons from parcels.sqlite (EPSG:4026) into PostGIS (EPSG:4326)."""

from __future__ import annotations

import argparse
import re
import sqlite3
from pathlib import Path
from typing import Dict, Iterable, List, Optional, Sequence, Set, Tuple

from psycopg2.extras import execute_values

from . import config
from .db import get_conn, transaction

_ARIA_HA_RE = re.compile(r"([\d.]+)\s*ha", re.IGNORECASE)
_SQLITE_IN_CHUNK = 500

# Strict Moldova WGS84 bounds (excludes ~124 source-shapefile outliers in parcels.sqlite)
MOLDOVA_MIN_LON = 26.55
MOLDOVA_MAX_LON = 30.25
MOLDOVA_MIN_LAT = 45.40
MOLDOVA_MAX_LAT = 48.55

_CREATE_STAGING_SQL = """
CREATE TEMP TABLE IF NOT EXISTS staging_parcel (
    cadastral_code TEXT,
    wkb_hex        TEXT,
    area_m2        DOUBLE PRECISION,
    land_use       TEXT
) ON COMMIT PRESERVE ROWS
"""

_FLUSH_STAGING_SQL = f"""
WITH cleaned AS (
    SELECT
        cadastral_code,
        ST_MakeValid(
            ST_Transform(
                ST_SetSRID(ST_GeomFromWKB(decode(wkb_hex, 'hex')), 4026),
                4326
            )
        ) AS geom,
        area_m2,
        NULLIF(BTRIM(land_use), '') AS land_use
    FROM staging_parcel
),
grouped AS (
    SELECT
        cadastral_code,
        ST_Multi(
            ST_CollectionExtract(
                ST_MakeValid(ST_Union(geom)),
                3
            )
        ) AS geom,
        MAX(area_m2) AS area_m2,
        MIN(land_use) AS land_use
    FROM cleaned
    WHERE geom IS NOT NULL AND NOT ST_IsEmpty(geom)
    GROUP BY cadastral_code
),
valid_grouped AS (
    SELECT cadastral_code, geom, area_m2, land_use
    FROM grouped
    WHERE geom IS NOT NULL
      AND NOT ST_IsEmpty(geom)
      AND ST_XMin(geom) >= {MOLDOVA_MIN_LON} AND ST_XMax(geom) <= {MOLDOVA_MAX_LON}
      AND ST_YMin(geom) >= {MOLDOVA_MIN_LAT} AND ST_YMax(geom) <= {MOLDOVA_MAX_LAT}
)
INSERT INTO parcel (cadastral_code, geom, area_m2, land_use, snapshot_date)
SELECT cadastral_code, geom, area_m2, land_use, %s
FROM valid_grouped
ON CONFLICT (cadastral_code) DO UPDATE SET
    geom = EXCLUDED.geom,
    area_m2 = EXCLUDED.area_m2,
    land_use = EXCLUDED.land_use,
    snapshot_date = EXCLUDED.snapshot_date
"""


def parse_aria_m2(aria: Optional[str]) -> Optional[float]:
    """Parse Moldovan cadastre aria strings such as '0.06 ha' into square meters."""
    if not aria:
        return None
    match = _ARIA_HA_RE.search(str(aria))
    if not match:
        return None
    try:
        return float(match.group(1)) * 10000.0
    except ValueError:
        return None


def _normalize_codes(codes: Iterable[str]) -> List[str]:
    seen: Set[str] = set()
    out: List[str] = []
    for raw in codes:
        if raw is None:
            continue
        code = str(raw).strip()
        if not code or code in seen:
            continue
        seen.add(code)
        out.append(code)
    return out


def _flush_batch(cur, rows: Sequence[Tuple[str, str, Optional[float], Optional[str]]], snapshot_date: str) -> Tuple[int, int]:
    """Stage rows, union by cadastral_code, upsert into parcel.

    Returns (loaded_count, skipped_invalid_geom_count).
    """
    if not rows:
        return 0, 0
    unique_codes = len({r[0] for r in rows})
    cur.execute("TRUNCATE staging_parcel")
    execute_values(
        cur,
        "INSERT INTO staging_parcel (cadastral_code, wkb_hex, area_m2, land_use) VALUES %s",
        rows,
        page_size=5000,
    )
    cur.execute(_FLUSH_STAGING_SQL, (snapshot_date,))
    loaded = cur.rowcount if cur.rowcount >= 0 else 0
    skipped_invalid = max(0, unique_codes - loaded)
    cur.execute("TRUNCATE staging_parcel")
    return loaded, skipped_invalid


def _find_duplicate_codes(sq: sqlite3.Connection) -> Set[str]:
    """Return cadastral codes appearing more than once in SQLite."""
    rows = sq.execute(
        "SELECT code FROM parcels "
        "WHERE code IS NOT NULL AND code != '' "
        "GROUP BY code HAVING COUNT(*) > 1"
    ).fetchall()
    return {str(r[0]).strip() for r in rows if r[0] is not None and str(r[0]).strip()}


def _iter_sqlite_rows(
    sq: sqlite3.Connection,
    limit: Optional[int] = None,
    codes: Optional[List[str]] = None,
) -> Iterable[Tuple[Optional[str], Optional[str], Optional[str], Optional[bytes]]]:
    if codes is not None:
        for i in range(0, len(codes), _SQLITE_IN_CHUNK):
            chunk = codes[i : i + _SQLITE_IN_CHUNK]
            placeholders = ",".join("?" for _ in chunk)
            sql = (
                "SELECT code, aria, landuse, wkb FROM parcels "
                f"WHERE code IN ({placeholders})"
            )
            cur = sq.execute(sql, chunk)
            for row in cur:
                yield row
    elif limit is not None:
        cur = sq.execute(
            "SELECT code, aria, landuse, wkb FROM parcels ORDER BY id LIMIT ?",
            (int(limit),),
        )
        for row in cur:
            yield row
    else:
        cur = sq.execute("SELECT code, aria, landuse, wkb FROM parcels")
        for row in cur:
            yield row


def load_parcels(
    conn,
    sqlite_path: Optional[Path] = None,
    limit: Optional[int] = None,
    codes: Optional[Iterable[str]] = None,
    batch_size: int = 25000,
    snapshot_date: Optional[str] = None,
) -> Dict[str, int]:
    """Load parcels from SQLite into Postgres parcel table.

    Multi-part parcels (duplicate cadastral_code) are buffered together so every
    cadastral_code is unioned completely in a single batch, keeping upserts
    idempotent.
    """
    if batch_size < 1:
        raise ValueError("batch_size must be at least 1")

    db_path = Path(sqlite_path) if sqlite_path is not None else config.PARCELS_SQLITE
    snap_date = snapshot_date or config.PARCEL_SNAPSHOT_DATE

    stats = {
        "read": 0,
        "skipped_empty_code": 0,
        "skipped_invalid_geom": 0,
        "loaded": 0,
    }

    norm_codes: Optional[List[str]] = None
    if codes is not None:
        norm_codes = _normalize_codes(codes)
        if not norm_codes:
            return stats

    sq = sqlite3.connect(str(db_path))
    try:
        # For full loads (and multi-batch loads), keep duplicate cadastral codes
        # together in a final flush so ST_Union always sees every part.
        dup_codes: Set[str] = set()
        if norm_codes is None and limit is None:
            dup_codes = _find_duplicate_codes(sq)

        with conn.cursor() as cur:
            cur.execute(_CREATE_STAGING_SQL)
            batch: List[Tuple[str, str, Optional[float], Optional[str]]] = []
            deferred: List[Tuple[str, str, Optional[float], Optional[str]]] = []
            deferred_by_code: Dict[str, List[Tuple[str, str, Optional[float], Optional[str]]]] = {}

            def flush_current(rows: List[Tuple[str, str, Optional[float], Optional[str]]]) -> None:
                loaded, skipped_inv = _flush_batch(cur, rows, snap_date)
                stats["loaded"] += loaded
                stats["skipped_invalid_geom"] += skipped_inv

            for code_raw, aria, landuse, wkb_bytes in _iter_sqlite_rows(sq, limit=limit, codes=norm_codes):
                stats["read"] += 1
                if code_raw is None:
                    stats["skipped_empty_code"] += 1
                    continue
                code = str(code_raw).strip()
                if not code:
                    stats["skipped_empty_code"] += 1
                    continue
                if not wkb_bytes:
                    stats["skipped_invalid_geom"] += 1
                    continue
                if isinstance(wkb_bytes, memoryview):
                    wkb_bytes = wkb_bytes.tobytes()
                area_m2 = parse_aria_m2(aria)
                land_use_clean = str(landuse).strip() if landuse is not None else None
                if land_use_clean == "":
                    land_use_clean = None
                entry = (code, wkb_bytes.hex(), area_m2, land_use_clean)

                if dup_codes and code in dup_codes:
                    deferred.append(entry)
                    continue

                if norm_codes is not None:
                    # Codes queries may return multi-part rows spread across SQLite chunks.
                    deferred_by_code.setdefault(code, []).append(entry)
                    continue

                if limit is not None:
                    # Keep duplicate codes within the limit window together.
                    deferred_by_code.setdefault(code, []).append(entry)
                    continue

                batch.append(entry)
                if len(batch) >= batch_size:
                    flush_current(batch)
                    batch.clear()

            if batch:
                flush_current(batch)
                batch.clear()

            if deferred:
                deferred.sort(key=lambda r: r[0])
                idx = 0
                total_def = len(deferred)
                while idx < total_def:
                    end = min(idx + batch_size, total_def)
                    if end < total_def:
                        last_code = deferred[end - 1][0]
                        while end < total_def and deferred[end][0] == last_code:
                            end += 1
                    flush_current(deferred[idx:end])
                    idx = end
                deferred.clear()

            if deferred_by_code:
                grouped_batch: List[Tuple[str, str, Optional[float], Optional[str]]] = []
                for rows_for_code in deferred_by_code.values():
                    if grouped_batch and len(grouped_batch) + len(rows_for_code) > batch_size:
                        flush_current(grouped_batch)
                        grouped_batch.clear()
                    grouped_batch.extend(rows_for_code)
                if grouped_batch:
                    flush_current(grouped_batch)
                deferred_by_code.clear()
    finally:
        sq.close()

    return stats


def ensure_parcels_loaded(
    conn,
    codes: Iterable[str],
    sqlite_path: Optional[Path] = None,
    snapshot_date: Optional[str] = None,
) -> int:
    """Load only cadastral codes not yet present in Postgres parcel table.

    Returns the number of newly loaded parcels.
    """
    norm_codes = _normalize_codes(codes)
    if not norm_codes:
        return 0

    existing: Set[str] = set()
    with conn.cursor() as cur:
        for i in range(0, len(norm_codes), 1000):
            chunk = norm_codes[i : i + 1000]
            cur.execute(
                "SELECT cadastral_code FROM parcel WHERE cadastral_code = ANY(%s)",
                (chunk,),
            )
            existing.update(row[0] for row in cur.fetchall())

    missing = [code for code in norm_codes if code not in existing]
    if not missing:
        return 0

    stats = load_parcels(
        conn,
        sqlite_path=sqlite_path,
        codes=missing,
        snapshot_date=snapshot_date,
    )
    return stats["loaded"]


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description=__doc__)
    mode = p.add_mutually_exclusive_group(required=True)
    mode.add_argument("--limit", type=int, help="load first N rows from SQLite")
    mode.add_argument("--codes", type=str, help="comma-separated cadastral codes to load")
    mode.add_argument("--full", action="store_true", help="load all parcels from SQLite")
    p.add_argument(
        "--sqlite",
        type=Path,
        default=config.PARCELS_SQLITE,
        help="path to parcels.sqlite (default: config.PARCELS_SQLITE)",
    )
    p.add_argument(
        "--batch-size",
        type=int,
        default=25000,
        help="rows per staging batch (default: 25000)",
    )
    p.add_argument(
        "--snapshot-date",
        type=str,
        default=config.PARCEL_SNAPSHOT_DATE,
        help="snapshot date YYYY-MM-DD (default: config.PARCEL_SNAPSHOT_DATE)",
    )
    return p


def main(argv: Optional[List[str]] = None) -> int:
    p = build_parser()
    args = p.parse_args(argv)
    if args.limit is not None and args.limit < 1:
        p.error("--limit must be at least 1")
    codes = None
    if args.codes is not None:
        codes = [c.strip() for c in args.codes.split(",") if c.strip()]
    conn = get_conn()
    try:
        with transaction(conn):
            stats = load_parcels(
                conn,
                sqlite_path=args.sqlite,
                limit=args.limit,
                codes=codes,
                batch_size=args.batch_size,
                snapshot_date=args.snapshot_date,
            )
    finally:
        conn.close()
    print(stats)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
