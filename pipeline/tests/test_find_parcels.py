"""Unit and integration tests for pipeline.find_parcels and pipeline.parcel_finder."""

from __future__ import annotations

import decimal
import importlib
import os
import sqlite3
import sys
from pathlib import Path
from unittest import mock

import pytest

_ROOT = str(Path(__file__).resolve().parents[2])
if _ROOT not in sys.path:
    sys.path.insert(0, _ROOT)

from pipeline import config, find_parcels


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _real_sqlite_code():
    """Return a real cadastral code from parcels.sqlite, or None if unavailable."""
    db_path = str(config.PARCELS_SQLITE)
    if not os.path.exists(db_path):
        return None
    con = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    try:
        row = con.execute(
            "SELECT code, aria FROM parcels "
            "WHERE code IS NOT NULL AND code != '' AND aria IS NOT NULL "
            "AND bx0 BETWEEN 60000 AND 340000 AND by0 BETWEEN 35000 AND 375000 "
            "LIMIT 1"
        ).fetchone()
    finally:
        con.close()
    return row


class _FakeCursor:
    def __init__(self, existing_codes=None):
        self.existing_codes = set(existing_codes or [])
        self.queries = []
        self._last_rows = []

    def execute(self, sql, params=None):
        norm = " ".join(sql.split())
        self.queries.append((norm, params))
        if norm.startswith("SELECT cadastral_code FROM parcel"):
            requested = params[0] if params else []
            self._last_rows = [(c,) for c in requested if c in self.existing_codes]
        else:
            self._last_rows = []

    def fetchall(self):
        return list(self._last_rows)

    def close(self):
        pass


class _FakeConn:
    def __init__(self, existing_codes=None):
        self.cur = _FakeCursor(existing_codes=existing_codes)
        self.commits = 0
        self.rollbacks = 0

    def cursor(self):
        return self.cur

    def commit(self):
        self.commits += 1

    def rollback(self):
        self.rollbacks += 1


# ---------------------------------------------------------------------------
# 1. Package imports & environment defaults
# ---------------------------------------------------------------------------

@pytest.mark.parametrize(
    "module_name",
    [
        "pf2",
        "screenshot_match",
        "marking",
        "georef",
        "satmatch",
        "lgmatch",
        "locality",
        "parcels_local",
    ],
)
def test_parcel_finder_imports_cleanly(module_name):
    find_parcels.configure_pf_env()
    mod = importlib.import_module(f"pipeline.parcel_finder.{module_name}")
    assert mod is not None
    # Verify env defaults prevented creating a rogue cache dir inside pipeline/parcel_finder/
    rogue_cache = config.PARCEL_FINDER_DIR / "cache"
    assert not rogue_cache.exists()


# ---------------------------------------------------------------------------
# 2. build_ad_dict compatibility with pf2.text_codes and locality.*
# ---------------------------------------------------------------------------

def test_build_ad_dict_compatible_with_pf2_and_locality():
    find_parcels.configure_pf_env()
    from pipeline.parcel_finder import locality, pf2

    row = {
        "id": 42,
        "title": "Teren de vanzare in Bacioi",
        "description": "Numar cadastral 0121203.163, zona linistita",
        "photos": ["https://example.com/a.jpg"],
        "area_m2": decimal.Decimal("600.00"),
        "lat": 46.91234,
        "lon": 28.88765,
        "pin_zoom": 16,
        "district": "mun. Chisinau",
        "commune": "Bacioi",
        "locality": "Bacioi",
    }

    ad = find_parcels.build_ad_dict(row, photo_files=["/tmp/a.jpg"])
    assert ad["id"] == "42"
    assert ad["area"] == 600.0
    assert ad["pin"] == {"lat": 46.91234, "lon": 28.88765, "zoom": 16}
    assert ad["locality"] is True
    assert ad["files"] == ["/tmp/a.jpg"]

    # pf2.text_codes finds cadastral number inside JSON text
    assert pf2.text_codes(ad["text"]) == ["01212030163"]

    # locality.* reads synthetic feature controls identically to eval2.py
    fe = locality.fields(ad)
    assert fe[7] == {"translated": "mun. Chisinau"}
    assert fe[8] == {"translated": "Bacioi"}
    assert fe[3] == {"lat": 46.91234, "lon": 28.88765, "zoom": 16}
    assert locality.pin_zoom(ad) == 16
    assert locality._district(ad) == ("CHISINAU", "BACIOI")


def test_build_ad_dict_handles_missing_pin_and_commune_fallback():
    find_parcels.configure_pf_env()
    from pipeline.parcel_finder import locality

    row = {
        "id": 7,
        "title": "Lot agricol",
        "description": None,
        "photos": [],
        "area_m2": None,
        "lat": None,
        "lon": None,
        "pin_zoom": None,
        "district": "r-nul Orhei",
        "commune": None,
        "locality": "Peresecina",
    }
    ad = find_parcels.build_ad_dict(row)
    assert ad["pin"] is None
    assert ad["area"] is None
    assert ad["locality"] is True
    assert locality.pin_zoom(ad) is None
    assert locality._district(ad) == ("ORHEI", "PERESECINA")


# ---------------------------------------------------------------------------
# 3. classify_matches
# ---------------------------------------------------------------------------

def test_classify_matches_all_tag_styles():
    cases = [
        ({"01113060022": ["text"]}, 600, None, [("01113060022", "text", "whole")]),
        ({"01113060022": ["photo"]}, 600, None, [("01113060022", "photo", "whole")]),
        ({"55013030170": ["GPS:portion"]}, 500, None, [("55013030170", "GPS", "portion")]),
        (
            {"01113060022": ["A:pale-green", "G:whole"]},
            600,
            {"01113060022": 600},
            [("01113060022", "A,G", "whole")],
        ),
        ({"01212030163": ["L:whole"]}, 600, {"01212030163": 620}, [("01212030163", "L", "whole")]),
        ({"01212030163": ["L:several"]}, 1200, None, [("01212030163", "L", "several")]),
        ({"01212030163": ["S:part-of-several"]}, 1200, None, [("01212030163", "S", "several")]),
        (
            {"31532180338": ["photo"], "31532180339": ["photo"]},
            1200,
            {"31532180338": 600, "31532180339": 600},
            [
                ("31532180338", "photo", "several"),
                ("31532180339", "photo", "several"),
            ],
        ),
        # Area-based portion detection: 1500 > max(1.15 * 600, 600 + 100) = 700
        ({"01212030163": ["text"]}, 600, {"01212030163": 1500}, [("01212030163", "text", "portion")]),
        # Area within tolerance: 690 <= max(1.15 * 600, 700) = 700 -> whole
        ({"01212030163": ["text"]}, 600, {"01212030163": 690}, [("01212030163", "text", "whole")]),
        # Empty tag list fallback
        ({"01212030163": []}, 600, None, [("01212030163", "unknown", "whole")]),
        # Long method string capped at 32 chars
        (
            {"01212030163": ["LONGMETHODONE:a", "LONGMETHODTWO:b", "LONGMETHODTHREE:c"]},
            600,
            None,
            [("01212030163", "LONGMETHODONE,LONGMETHODTHREE,LO", "whole")],
        ),
    ]

    for found, ad_area, parcel_areas, expected in cases:
        got = find_parcels.classify_matches(found, ad_area, parcel_areas)
        assert [(m["cadastral_code"], m["method"], m["sale_type"]) for m in got] == expected
        for m in got:
            assert m["sale_type"] in {"whole", "several", "portion"}
            assert 1 <= len(m["method"]) <= 32

    assert find_parcels.classify_matches({}, 600, {}) == []


# ---------------------------------------------------------------------------
# 4. find_text_and_gps_only against real parcels.sqlite
# ---------------------------------------------------------------------------

def test_find_text_and_gps_only_real_sqlite():
    sample = _real_sqlite_code()
    if sample is None:
        pytest.skip("parcels.sqlite not available")
    code, _aria = sample
    formatted = f"{code[:7]}.{code[7:]}"

    find_parcels.configure_pf_env()
    from pipeline.parcel_finder import pf2

    row = {
        "id": 999,
        "title": f"Teren cadastral {formatted}",
        "description": "",
        "photos": [],
        "area_m2": 600,
        "lat": None,
        "lon": None,
        "pin_zoom": None,
        "district": None,
        "commune": None,
        "locality": None,
    }
    ad = find_parcels.build_ad_dict(row)
    found = find_parcels.find_text_and_gps_only(ad, pf2)
    assert code in found
    assert "text" in found[code]


# ---------------------------------------------------------------------------
# 5. save_result unit tests (fake conn) + live Postgres test
# ---------------------------------------------------------------------------

def test_save_result_logic_with_fake_conn():
    conn = _FakeConn(existing_codes={"14251010191"})
    ensured = []

    def fake_ensure(c, codes):
        ensured.append(list(codes))

    matches = [
        {"cadastral_code": "14251010191", "method": "text", "sale_type": "whole"},
        {"cadastral_code": "99999999999", "method": "photo", "sale_type": "whole"},
    ]
    written = find_parcels.save_result(
        conn, 101, matches, has_pin=True, finder_version="v9", ensure_parcels_fn=fake_ensure
    )
    assert written == 1
    assert ensured == [["14251010191", "99999999999"]]
    assert conn.commits == 1

    sqls = [q for q, _ in conn.cur.queries]
    assert any("DELETE FROM listing_parcel WHERE listing_id = %s AND method <> 'duplicate_group'" in s for s in sqls)
    update_params = [p for s, p in conn.cur.queries if s.startswith("UPDATE listing")][-1]
    assert update_params == ("exact_parcel", "v9", 101)

    # Portion match sets location_kind='portion'
    conn2 = _FakeConn(existing_codes={"14251010191"})
    w2 = find_parcels.save_result(
        conn2,
        102,
        [{"cadastral_code": "14251010191", "method": "GPS", "sale_type": "portion"}],
        has_pin=True,
        finder_version="v9",
        ensure_parcels_fn=lambda c, codes: None,
    )
    assert w2 == 1
    assert [p for s, p in conn2.cur.queries if s.startswith("UPDATE listing")][-1] == ("portion", "v9", 102)

    # Unmatched with pin -> approximate; without pin -> village
    conn3 = _FakeConn()
    assert find_parcels.save_result(conn3, 103, [], has_pin=True, finder_version="v9-text") == 0
    assert [p for s, p in conn3.cur.queries if s.startswith("UPDATE listing")][-1] == ("approximate", "v9-text", 103)

    conn4 = _FakeConn()
    assert find_parcels.save_result(conn4, 104, [], has_pin=False, finder_version="v9-text") == 0
    assert [p for s, p in conn4.cur.queries if s.startswith("UPDATE listing")][-1] == ("village", "v9-text", 104)


def test_selection_sql_never_downgrades_v9_in_text_only_mode():
    captured = []

    class _SelCur:
        def execute(self, sql, params=None):
            captured.append((" ".join(sql.split()), params))

        def fetchall(self):
            return []

        def __enter__(self):
            return self

        def __exit__(self, exc_type, exc, tb):
            return False

    class _SelConn:
        def cursor(self):
            return _SelCur()

    conn = _SelConn()
    find_parcels._select_target_ids(conn, text_only=True, force=False)
    assert "finder_version IS NULL" in captured[-1][0]

    find_parcels._select_target_ids(conn, text_only=False, no_lightglue=True, force=False)
    sql_fast, params_fast = captured[-1]
    assert "finder_version IS NULL" in sql_fast
    assert "NOT EXISTS" in sql_fast
    assert "method <> 'duplicate_group'" in sql_fast
    assert params_fast == (f"{config.FINDER_VERSION}-text",)

    find_parcels._select_target_ids(conn, text_only=False, no_lightglue=False, force=False)
    sql_full, params_full = captured[-1]
    assert "finder_version IS NULL" in sql_full
    assert "finder_version <> %s" in sql_full
    assert "NOT EXISTS" in sql_full
    assert "method <> 'duplicate_group'" in sql_full
    assert params_full == (config.FINDER_VERSION,)


def test_no_lightglue_versions_and_skips_download_on_text_match(monkeypatch):
    rows = [
        {
            "id": 1,
            "title": "Text match",
            "description": "0121103.0022",
            "photos": ["https://example.com/a.jpg"],
            "area_m2": 1600.0,
            "lat": 47.0,
            "lon": 28.8,
            "pin_zoom": 15,
            "district": None,
            "commune": None,
            "locality": None,
        },
        {
            "id": 2,
            "title": "Unmatched photo ad",
            "description": "",
            "photos": ["https://example.com/b.jpg"],
            "area_m2": 600.0,
            "lat": 47.0,
            "lon": 28.8,
            "pin_zoom": 15,
            "district": None,
            "commune": None,
            "locality": None,
        },
    ]

    saved = []
    downloaded = []

    class _FakePf2:
        @staticmethod
        def parcel_info(codes):
            return {c: 1600.0 for c in codes}

        @staticmethod
        def find_parcels(ad, ocr):
            return {}

    def fake_pre(ad, pf2_mod):
        if ad["id"] == "1":
            return {"01211030022": ["text"]}
        return {}

    def fake_download(urls, dest_dir, listing_id):
        downloaded.append(listing_id)
        return []

    def fake_save(conn, listing_id, matches, has_pin, finder_version):
        saved.append((listing_id, len(matches), finder_version))
        return len(matches)

    monkeypatch.delenv("PF_L", raising=False)
    monkeypatch.setattr(find_parcels, "_load_pf2", lambda: _FakePf2)
    monkeypatch.setattr(find_parcels, "_fetch_listings_by_ids", lambda c, ids: rows)
    monkeypatch.setattr(find_parcels, "find_text_and_gps_only", fake_pre)
    monkeypatch.setattr(find_parcels, "download_photos", fake_download)
    monkeypatch.setattr(find_parcels, "run_ocr", lambda paths: {})
    monkeypatch.setattr(find_parcels, "save_result", fake_save)

    stats = find_parcels._process_batch(
        None,
        [1, 2],
        text_only=False,
        finder_version="v9-fast",
        no_lightglue=True,
    )
    assert os.environ.get("PF_L") == "0"
    assert downloaded == [2]  # listing 1 skipped download because text matched
    assert saved == [(1, 1, "v9"), (2, 0, "v9-fast")]
    assert stats == {"processed": 2, "matched": 1, "unmatched": 1, "parcels_written": 1, "errors": 0}


def test_save_result_postgres_roundtrip():
    import psycopg2
    from pipeline.db import get_conn

    sample = _real_sqlite_code()
    if sample is None:
        pytest.skip("parcels.sqlite not available")
    real_code, _aria = sample

    try:
        conn = get_conn()
    except psycopg2.OperationalError as exc:
        pytest.skip(f"Postgres unavailable: {exc}")

    listing_id = None
    parcel_existed = False
    try:
        with conn.cursor() as cur:
            cur.execute("SELECT 1 FROM parcel WHERE cadastral_code = %s", (real_code,))
            parcel_existed = cur.fetchone() is not None
            cur.execute(
                """
                INSERT INTO listing (
                    portal, external_id, url, title, first_seen_at, last_seen_at, active
                )
                VALUES ('test', %s, 'https://example.com/test', 'PF test listing', NOW(), NOW(), TRUE)
                RETURNING id
                """,
                (f"pf-test-{os.getpid()}",),
            )
            listing_id = cur.fetchone()[0]
        conn.commit()

        matches = [{"cadastral_code": real_code, "method": "text", "sale_type": "whole"}]
        written = find_parcels.save_result(conn, listing_id, matches, has_pin=True, finder_version="v9")
        assert written == 1

        # Idempotent re-save
        written2 = find_parcels.save_result(conn, listing_id, matches, has_pin=True, finder_version="v9")
        assert written2 == 1

        with conn.cursor() as cur:
            cur.execute(
                "SELECT cadastral_code, method, sale_type, finder_version "
                "FROM listing_parcel WHERE listing_id = %s",
                (listing_id,),
            )
            rows = cur.fetchall()
            assert rows == [(real_code, "text", "whole", "v9")]

            cur.execute(
                "SELECT location_kind, finder_version, finder_checked_at IS NOT NULL "
                "FROM listing WHERE id = %s",
                (listing_id,),
            )
            assert cur.fetchone() == ("exact_parcel", "v9", True)

        # Unmatched with pin -> approximate
        assert find_parcels.save_result(conn, listing_id, [], has_pin=True, finder_version="v9") == 0
        with conn.cursor() as cur:
            cur.execute("SELECT location_kind FROM listing WHERE id = %s", (listing_id,))
            assert cur.fetchone() == ("approximate",)

        # Unmatched without pin -> village
        assert find_parcels.save_result(conn, listing_id, [], has_pin=False, finder_version="v9") == 0
        with conn.cursor() as cur:
            cur.execute("SELECT location_kind FROM listing WHERE id = %s", (listing_id,))
            assert cur.fetchone() == ("village",)
            cur.execute("SELECT count(*) FROM listing_parcel WHERE listing_id = %s", (listing_id,))
            assert cur.fetchone()[0] == 0
    finally:
        if listing_id is not None:
            with conn.cursor() as cur:
                cur.execute("DELETE FROM listing_parcel WHERE listing_id = %s", (listing_id,))
                cur.execute("DELETE FROM listing WHERE id = %s", (listing_id,))
                if not parcel_existed:
                    cur.execute("DELETE FROM parcel WHERE cadastral_code = %s", (real_code,))
            conn.commit()
        conn.close()


def test_run_ocr_missing_binary_returns_empty():
    with mock.patch("pipeline.find_parcels._resolve_ocrbox", return_value=None):
        assert find_parcels.run_ocr(["/nonexistent/a.jpg"]) == {}
