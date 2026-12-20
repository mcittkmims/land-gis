"""Tests for pipeline.load_parcels and pipeline.collect."""

from __future__ import annotations

import sqlite3
from pathlib import Path
from unittest import mock

import pytest
from shapely.geometry import Polygon

from pipeline import collect as collect_mod
from pipeline import config
from pipeline.db import get_conn
from pipeline.load_parcels import ensure_parcels_loaded, load_parcels, parse_aria_m2


def _make_temp_sqlite(tmp_path: Path, rows: list) -> Path:
    db_path = tmp_path / "test_parcels.sqlite"
    sq = sqlite3.connect(str(db_path))
    try:
        sq.execute(
            "CREATE TABLE parcels("
            "id INTEGER PRIMARY KEY, code TEXT, aria TEXT, landuse TEXT, wkb BLOB)"
        )
        sq.executemany(
            "INSERT INTO parcels(id, code, aria, landuse, wkb) VALUES (?, ?, ?, ?, ?)",
            rows,
        )
        sq.commit()
    finally:
        sq.close()
    return db_path


def _square_wkb(x0: float, y0: float, size: float = 20.0) -> bytes:
    """Return WKB for a square polygon in EPSG:4026 (Moldova / MOLDREF99)."""
    poly = Polygon(
        [
            (x0, y0),
            (x0 + size, y0),
            (x0 + size, y0 + size),
            (x0, y0 + size),
            (x0, y0),
        ]
    )
    return poly.wkb


@pytest.fixture()
def pg_conn():
    """Provide a Postgres connection that is always rolled back after each test."""
    conn = get_conn()
    try:
        yield conn
    finally:
        conn.rollback()
        conn.close()


class TestParseAriaM2:
    @pytest.mark.parametrize(
        ("raw", "expected"),
        [
            ("0.06 ha", 600.0),
            ("1.45 ha", 14500.0),
            (None, None),
            ("", None),
            ("invalid", None),
            ("12.3 ha", 123000.0),
        ],
    )
    def test_parse_aria_m2(self, raw, expected):
        result = parse_aria_m2(raw)
        if expected is None:
            assert result is None
        else:
            assert result == pytest.approx(expected)


class TestLoadParcelsDB:
    def test_skip_null_and_empty_codes(self, tmp_path: Path, pg_conn):
        prefix = "TST_EMPTY_"
        db_path = _make_temp_sqlite(
            tmp_path,
            [
                (1, None, "0.10 ha", "Agricol", _square_wkb(230000, 210000)),
                (2, "", "0.20 ha", "Agricol", _square_wkb(230100, 210000)),
                (3, "   ", "0.30 ha", "Agricol", _square_wkb(230200, 210000)),
                (4, f"{prefix}001", "0.04 ha", "Pentru construcţii", _square_wkb(230300, 210000)),
            ],
        )

        stats = load_parcels(pg_conn, sqlite_path=db_path)

        assert stats["read"] == 4
        assert stats["skipped_empty_code"] == 3
        assert stats["skipped_invalid_geom"] == 0
        assert stats["loaded"] == 1

        with pg_conn.cursor() as cur:
            cur.execute(
                "SELECT cadastral_code, area_m2, land_use FROM parcel WHERE cadastral_code LIKE %s",
                (f"{prefix}%",),
            )
            rows = cur.fetchall()
        assert rows == [(f"{prefix}001", pytest.approx(400.0), "Pentru construcţii")]

    def test_merge_duplicate_multipart_code(self, tmp_path: Path, pg_conn):
        code = "TST_DUP_001"
        single_size = 25.0
        wkb_a = _square_wkb(231000, 211000, size=single_size)
        wkb_b = _square_wkb(231100, 211000, size=single_size)  # disjoint part
        db_path = _make_temp_sqlite(
            tmp_path,
            [
                (1, code, "0.12 ha", "Teren pentru grădini", wkb_a),
                (2, code, "0.12 ha", "", wkb_b),
            ],
        )

        stats = load_parcels(pg_conn, sqlite_path=db_path)

        assert stats["read"] == 2
        assert stats["loaded"] == 1

        # Re-run to verify idempotency (area and geometry count stay the same).
        stats_repeat = load_parcels(pg_conn, sqlite_path=db_path)
        assert stats_repeat["loaded"] == 1

        with pg_conn.cursor() as cur:
            cur.execute(
                """
                SELECT
                    COUNT(*),
                    ST_GeometryType(geom),
                    ST_NumGeometries(geom),
                    ST_IsValid(geom),
                    ST_Area(geom::geography),
                    area_m2,
                    land_use
                FROM parcel
                WHERE cadastral_code = %s
                GROUP BY geom, area_m2, land_use
                """,
                (code,),
            )
            row = cur.fetchone()

        assert row is not None
        count, geom_type, num_geoms, is_valid, geom_area, area_m2, land_use = row
        assert count == 1
        assert geom_type == "ST_MultiPolygon"
        assert num_geoms == 2
        assert is_valid is True
        single_area_m2 = single_size * single_size
        assert geom_area > single_area_m2
        assert geom_area == pytest.approx(2 * single_area_m2, rel=0.05)
        assert area_m2 == pytest.approx(1200.0)
        assert land_use == "Teren pentru grădini"

    def test_ensure_parcels_loaded(self, tmp_path: Path, pg_conn):
        assert ensure_parcels_loaded(pg_conn, [], sqlite_path=tmp_path / "missing.sqlite") == 0

        code1 = "TST_ENS_001"
        code2 = "TST_ENS_002"
        db_path = _make_temp_sqlite(
            tmp_path,
            [
                (1, code1, "0.05 ha", "Agricol", _square_wkb(232000, 212000)),
                (2, code2, "0.08 ha", "Amenajat", _square_wkb(232100, 212000)),
            ],
        )

        # Pre-load code1.
        initial = load_parcels(pg_conn, sqlite_path=db_path, codes=[code1])
        assert initial["loaded"] == 1

        # ensure_parcels_loaded should load only code2.
        added = ensure_parcels_loaded(pg_conn, [code1, code2], sqlite_path=db_path)
        assert added == 1

        # Calling again should load 0.
        added_again = ensure_parcels_loaded(pg_conn, [code1, code2], sqlite_path=db_path)
        assert added_again == 0

        # Non-existent code should return 0.
        assert ensure_parcels_loaded(pg_conn, ["TST_ENS_NONEXISTENT"], sqlite_path=db_path) == 0

    def test_load_200_real_rows_rolled_back(self, pg_conn):
        assert config.PARCELS_SQLITE.is_file(), f"Missing SQLite DB: {config.PARCELS_SQLITE}"

        # Load 200 real Moldova parcels well inside the country bounds.
        sq = sqlite3.connect(str(config.PARCELS_SQLITE))
        try:
            sample_codes = [
                r[0]
                for r in sq.execute(
                    "SELECT code FROM parcels "
                    "WHERE code IS NOT NULL AND code != '' "
                    "AND bx0 BETWEEN 100000 AND 300000 AND by0 BETWEEN 100000 AND 320000 "
                    "ORDER BY id LIMIT 200"
                ).fetchall()
            ]
        finally:
            sq.close()

        assert len(sample_codes) == 200
        stats = load_parcels(pg_conn, codes=sample_codes)
        assert stats["read"] >= 200
        assert stats["loaded"] == len(set(sample_codes))

        with pg_conn.cursor() as cur:
            cur.execute(
                """
                SELECT
                    COUNT(*),
                    BOOL_AND(ST_IsValid(geom)),
                    BOOL_AND(ST_GeometryType(geom) = 'ST_MultiPolygon'),
                    BOOL_AND(ST_SRID(geom) = 4326),
                    MIN(ST_XMin(geom)),
                    MAX(ST_XMax(geom)),
                    MIN(ST_YMin(geom)),
                    MAX(ST_YMax(geom))
                FROM parcel
                WHERE cadastral_code = ANY(%s)
                """,
                (sample_codes,),
            )
            count, all_valid, all_multi, all_4326, xmin, xmax, ymin, ymax = cur.fetchone()

        assert count == stats["loaded"]
        assert all_valid is True
        assert all_multi is True
        assert all_4326 is True
        assert 26.0 <= xmin <= xmax <= 31.0
        assert 45.0 <= ymin <= ymax <= 49.0

        # Exercise limit=200 directly: load_parcels itself must drop source-data outliers
        # (including id=1 '14251010191' outside Moldova bounds).
        limit_stats = load_parcels(pg_conn, limit=200)
        assert limit_stats["read"] == 200
        assert limit_stats["skipped_invalid_geom"] > 0
        assert limit_stats["loaded"] > 0

        with pg_conn.cursor() as cur:
            cur.execute("SELECT COUNT(*) FROM parcel WHERE cadastral_code = '14251010191'")
            assert cur.fetchone()[0] == 0
            cur.execute(
                """
                SELECT
                    MIN(ST_XMin(geom)), MAX(ST_XMax(geom)),
                    MIN(ST_YMin(geom)), MAX(ST_YMax(geom))
                FROM parcel
                """
            )
            lxmin, lxmax, lymin, lymax = cur.fetchone()
        assert 26.55 <= lxmin <= lxmax <= 30.25
        assert 45.40 <= lymin <= lymax <= 48.55

    def test_rejects_known_out_of_bounds_outliers(self, pg_conn):
        if not config.PARCELS_SQLITE.is_file():
            pytest.skip("parcels.sqlite not available")
        outliers = ["14251010191", "31251100421"]
        stats = load_parcels(pg_conn, codes=outliers)
        assert stats["read"] == 2
        assert stats["loaded"] == 0
        assert stats["skipped_invalid_geom"] == 2
        with pg_conn.cursor() as cur:
            cur.execute("SELECT COUNT(*) FROM parcel WHERE cadastral_code = ANY(%s)", (outliers,))
            assert cur.fetchone()[0] == 0


class TestCollectWrapper:
    def test_collect_passes_defaults_and_dedupes_sources(self, tmp_path: Path):
        fake_root = tmp_path / "snap"
        fake_state = {"status": "partial"}
        with mock.patch.object(collect_mod, "_run_collector", return_value=(fake_root, fake_state)) as m_run:
            root, state = collect_mod.collect(
                sources=["999", "casamare", "999"],
                output=tmp_path,
                details="none",
                max_pages=1,
                max_details=2,
                delay=0.0,
                timeout=15,
                retries=1,
            )

        assert root == fake_root
        assert state == fake_state
        m_run.assert_called_once_with(
            output=tmp_path,
            names=["999", "casamare"],
            delay=0.0,
            timeout=15,
            retries=1,
            max_pages=1,
            max_details=2,
            details="none",
        )

    def test_collect_default_sources_and_parser(self):
        with mock.patch.object(collect_mod, "_run_collector", return_value=(Path("/tmp/x"), {"status": "complete"})) as m_run:
            collect_mod.collect()
        kwargs = m_run.call_args.kwargs
        assert kwargs["output"] == config.RAW_DATA_DIR
        assert kwargs["names"] == list(collect_mod.SOURCES)
        assert kwargs["details"] == "all"

        parser = collect_mod.build_parser()
        args = parser.parse_args(["--sources", "999", "--max-pages", "2", "--details", "html", "--delay", "0"])
        assert args.sources == ["999"]
        assert args.max_pages == 2
        assert args.details == "html"
        assert args.delay == 0.0
