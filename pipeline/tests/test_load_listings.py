"""Tests for portal_999 parser and load_listings diff engine."""

from __future__ import annotations

import json
import sys
from decimal import Decimal
from pathlib import Path

import pytest

_PROJECT_ROOT = str(Path(__file__).resolve().parents[2])
if _PROJECT_ROOT not in sys.path:
    sys.path.insert(0, _PROJECT_ROOT)

from pipeline import config
from pipeline.db import get_conn
from pipeline.load_listings import (
    discover_snapshots,
    format_price,
    load_snapshot,
)
from pipeline.parsers import PARSERS, portal_999

SAMPLE_SNAP = (
    Path("/Users/avremere/Documents/teza/land_data/data/raw")
    / "2026-12-01"
    / "232335-682478-e8bc39"
)
SAMPLE_DETAILS = SAMPLE_SNAP / "999" / "details"
TEST_PORTAL = "test_999"


def _make_advert(
    adv_id: str,
    *,
    title: str = "Teren 10 ari",
    description=None,
    photos=None,
    area=None,
    price=None,
    pin=None,
    district: str | None = "Chișinău mun.",
    commune: str | None = "Colonița",
    sector: str | None = "Centru",
) -> dict:
    if description is None:
        description = {"ro": "Descriere RO", "ru": "Descriere RU"}
    if photos is None:
        photos = ["abc.jpg", "def.jpg"]
    if area is None:
        area = {"unit": "UNIT_ARE", "value": 10}
    if price is None:
        price = {"unit": "UNIT_EUR", "value": 100000}
    if pin is None:
        pin = {"lat": 47.03905, "lon": 28.943596, "zoom": 16}

    controls = [
        {"feature": {"id": 13, "value": description}},
        {"feature": {"id": 14, "value": photos}},
        {"feature": {"id": 245, "value": area}},
        {"feature": {"id": 2, "value": price}},
        {"feature": {"id": 3, "value": pin}},
    ]
    if district is not None:
        controls.append({"feature": {"id": 7, "value": {"translated": district}}})
    if commune is not None:
        controls.append({"feature": {"id": 8, "value": {"translated": commune}}})
    if sector is not None:
        controls.append({"feature": {"id": 9, "value": {"translated": sector}}})

    return {
        "data": {
            "advert": {
                "id": adv_id,
                "title": title,
                "groups": [{"title": "All", "controls": controls}],
            }
        }
    }


def _write_snapshot(
    base: Path,
    name: str,
    started_at: str,
    adverts: list[dict],
    *,
    status: str = "complete",
    pagination_complete: bool = True,
) -> Path:
    snap_dir = base / name
    details_dir = snap_dir / "999" / "details"
    details_dir.mkdir(parents=True, exist_ok=True)
    for idx, adv in enumerate(adverts):
        (details_dir / f"{idx:04d}.json").write_text(
            json.dumps(adv, ensure_ascii=False), encoding="utf-8"
        )
    manifest = {
        "started_at": started_at,
        "status": status,
        "sources": {
            TEST_PORTAL: {
                "source": TEST_PORTAL,
                "status": status,
                "pagination_complete": pagination_complete,
            }
        },
    }
    (snap_dir / "manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False), encoding="utf-8"
    )
    return snap_dir


@pytest.fixture
def db_conn():
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute("DELETE FROM listing WHERE portal = %s", (TEST_PORTAL,))
        conn.commit()
        yield conn
    finally:
        conn.rollback()
        with conn.cursor() as cur:
            cur.execute("DELETE FROM listing WHERE portal = %s", (TEST_PORTAL,))
        conn.commit()
        conn.close()


@pytest.fixture
def register_test_portal():
    PARSERS[TEST_PORTAL] = portal_999.parse_snapshot
    try:
        yield
    finally:
        PARSERS.pop(TEST_PORTAL, None)


def test_parse_real_detail_files():
    sample_file = SAMPLE_DETAILS / "00041ac86208c445d79ecc05.json"
    parsed = portal_999.parse_detail_file(sample_file)
    assert parsed is not None
    assert parsed["portal"] == "999"
    assert parsed["external_id"] == "105689107"
    assert parsed["url"] == "https://999.md/ro/105689107"
    assert parsed["area_m2"] == 1000.0
    assert parsed["area_original"] == "10 ari"
    assert parsed["price"] == Decimal("155000.00")
    assert parsed["currency"] == "EUR"
    assert len(parsed["photos"]) == 5
    assert parsed["photos"][0].startswith(
        "https://i.simpalsmedia.com/999.md/BoardImages/900x900/"
    )
    assert parsed["district"] == "Chișinău mun."
    assert parsed["commune"] == "Colonița"
    assert parsed["locality"] == "Chișinău mun., Colonița, Centru"
    assert parsed["lat"] == pytest.approx(47.03905)
    assert parsed["lon"] == pytest.approx(28.943596)
    assert parsed["pin_zoom"] == 18
    assert parsed["approx_radius_m"] == 300
    assert len(parsed["content_hash"]) == 64

    # Check a second real file as well.
    sample_file_2 = SAMPLE_DETAILS / "001fdecc1d206b0baa80473f.json"
    parsed_2 = portal_999.parse_detail_file(sample_file_2)
    assert parsed_2 is not None
    assert parsed_2["external_id"] == "105722751"
    assert parsed_2["area_m2"] == 15000.0
    assert parsed_2["price"] == Decimal("395000.00")
    assert parsed_2["currency"] == "EUR"
    assert parsed_2["district"] == "Chișinău mun."
    assert parsed_2["commune"] == "Trușeni"


def test_unit_edge_cases(tmp_path: Path):
    cases = [
        (
            "1",
            {
                "price": {"unit": "UNIT_MDL", "value": 250000.5},
                "area": {"unit": "UNIT_HECTARE", "value": 2.5},
                "pin": {"lat": 47.0, "lon": 28.8, "zoom": 13},
                "description": {"ru": "Только русский"},
                "photos": ["https://example.com/p.jpg", "", 123, "rel.jpg"],
            },
            {
                "price": Decimal("250000.50"),
                "currency": "MDL",
                "area_m2": 25000.0,
                "area_original": "2.5 ha",
                "approx_radius_m": 1000,
                "description": "Только русский",
                "photos": [
                    "https://example.com/p.jpg",
                    "https://i.simpalsmedia.com/999.md/BoardImages/900x900/rel.jpg",
                ],
            },
        ),
        (
            "2",
            {
                "price": {"unit": "UNIT_USD", "value": 45000},
                "area": {"unit": "UNIT_M2", "value": 650},
                "pin": {"lat": 47.1, "lon": 28.9, "zoom": 10},
                "description": "Plain string desc",
            },
            {
                "price": Decimal("45000.00"),
                "currency": "USD",
                "area_m2": 650.0,
                "area_original": "650 m²",
                "approx_radius_m": 3000,
                "description": "Plain string desc",
            },
        ),
        (
            "3",
            {
                "price": {"unit": "UNIT_EUR", "value": 0},
                "area": {"unit": "UNIT_SQUARE_METER", "value": 1200},
                "pin": {"lat": 44.0, "lon": 28.8, "zoom": 17},  # out of bounds
                "description": {},
            },
            {
                "price": None,
                "currency": None,
                "area_m2": 1200.0,
                "area_original": "1200 m²",
                "lat": None,
                "lon": None,
                "pin_zoom": None,
                "approx_radius_m": None,
                "description": None,
            },
        ),
        (
            "4",
            {
                "price": {"unit": "UNIT_UNKNOWN", "value": 100},
                "area": {"unit": "UNIT_UNKNOWN", "value": 10},
                "pin": {"lat": 47.0, "lon": 28.8},  # no zoom
                "description": None,
            },
            {
                "price": None,
                "currency": None,
                "area_m2": None,
                "area_original": None,
                "approx_radius_m": 500,
                "pin_zoom": None,
            },
        ),
    ]

    for adv_id, kwargs, expected in cases:
        p = tmp_path / f"ad_{adv_id}.json"
        p.write_text(json.dumps(_make_advert(adv_id, **kwargs)), encoding="utf-8")
        parsed = portal_999.parse_detail_file(p)
        assert parsed is not None
        for key, val in expected.items():
            assert parsed[key] == val, f"case {adv_id} field {key}: {parsed[key]} != {val}"

    # Missing id returns None
    no_id = tmp_path / "no_id.json"
    no_id.write_text(json.dumps({"data": {"advert": {"title": "x"}}}), encoding="utf-8")
    assert portal_999.parse_detail_file(no_id) is None


def test_format_price():
    assert format_price(Decimal("155000.00"), "EUR") == "155000 EUR"
    assert format_price(Decimal("12345.50"), "EUR") == "12345.50 EUR"
    assert format_price(None, "EUR") is None
    assert format_price(Decimal("100"), None) is None


def test_load_snapshot_diff_engine(db_conn, register_test_portal, tmp_path: Path):
    ad1_v1 = _make_advert("101", price={"unit": "UNIT_EUR", "value": 100000})
    ad2_v1 = _make_advert(
        "102",
        title="Ad 2",
        price={"unit": "UNIT_EUR", "value": 50000},
        photos=["p1.jpg"],
    )

    # 1. Initial load inserts both ads with active=TRUE and no listing_change.
    snap1 = _write_snapshot(tmp_path, "s1", "2026-12-01T10:00:00+00:00", [ad1_v1, ad2_v1])
    stats1 = load_snapshot(db_conn, snap1, portal=TEST_PORTAL)
    assert stats1["inserted"] == 2
    assert stats1["updated"] == 0
    assert stats1["price_changes"] == 0
    assert stats1["deactivated"] == 0

    with db_conn.cursor() as cur:
        cur.execute(
            "SELECT COUNT(*) FROM listing WHERE portal = %s AND active = TRUE",
            (TEST_PORTAL,),
        )
        assert cur.fetchone()[0] == 2
        cur.execute(
            """
            SELECT COUNT(*) FROM listing_change lc
            JOIN listing l ON l.id = lc.listing_id
            WHERE l.portal = %s
            """,
            (TEST_PORTAL,),
        )
        assert cur.fetchone()[0] == 0

    # 2. Re-running the same snapshot is 100% idempotent.
    stats1_dup = load_snapshot(db_conn, snap1, portal=TEST_PORTAL)
    assert stats1_dup["skipped_older"] == 2
    assert stats1_dup["inserted"] == 0
    assert stats1_dup["updated"] == 0
    assert stats1_dup["price_changes"] == 0

    # Mark both ads as checked by finder_version='v9'.
    with db_conn.cursor() as cur:
        cur.execute(
            "UPDATE listing SET finder_version = 'v9' WHERE portal = %s",
            (TEST_PORTAL,),
        )
    db_conn.commit()

    # 3. Price change on ad1 (keeps finder_version='v9'); photo change on ad2 (resets finder_version=NULL).
    ad1_v2 = _make_advert("101", price={"unit": "UNIT_EUR", "value": 95000})
    ad2_v2 = _make_advert(
        "102",
        title="Ad 2",
        price={"unit": "UNIT_EUR", "value": 50000},
        photos=["p1.jpg", "p2.jpg"],
    )
    snap2 = _write_snapshot(tmp_path, "s2", "2026-12-02T10:00:00+00:00", [ad1_v2, ad2_v2])
    stats2 = load_snapshot(db_conn, snap2, portal=TEST_PORTAL)
    assert stats2["updated"] == 2
    assert stats2["price_changes"] == 1
    assert stats2["content_changed"] == 1

    with db_conn.cursor() as cur:
        cur.execute(
            """
            SELECT external_id, price, finder_version, last_seen_at
            FROM listing WHERE portal = %s ORDER BY external_id
            """,
            (TEST_PORTAL,),
        )
        rows = {r[0]: r for r in cur.fetchall()}
        assert rows["101"][1] == Decimal("95000.00")
        assert rows["101"][2] == "v9"
        assert rows["102"][2] is None
        ad2_last_seen_before_disappear = rows["102"][3]

        cur.execute(
            """
            SELECT l.external_id, lc.field, lc.old_value, lc.new_value
            FROM listing_change lc
            JOIN listing l ON l.id = lc.listing_id
            WHERE l.portal = %s
            """,
            (TEST_PORTAL,),
        )
        assert cur.fetchall() == [("101", "price", "100000 EUR", "95000 EUR")]

    # 4. Failed snapshot is skipped when include_partial=False.
    snap_failed = _write_snapshot(
        tmp_path,
        "s3_failed",
        "2026-12-03T09:00:00+00:00",
        [ad1_v2],
        status="failed",
        pagination_complete=True,
    )
    stats_failed = load_snapshot(db_conn, snap_failed, portal=TEST_PORTAL, include_partial=False)
    assert stats_failed["skipped"] is True

    # 5. Partial snapshot missing ad2 does NOT deactivate ad2.
    snap3_partial = _write_snapshot(
        tmp_path,
        "s3_partial",
        "2026-12-03T10:00:00+00:00",
        [ad1_v2],
        status="partial",
        pagination_complete=False,
    )
    stats3 = load_snapshot(db_conn, snap3_partial, portal=TEST_PORTAL, include_partial=True)
    assert stats3["deactivated"] == 0
    with db_conn.cursor() as cur:
        cur.execute(
            "SELECT active FROM listing WHERE portal = %s AND external_id = '102'",
            (TEST_PORTAL,),
        )
        assert cur.fetchone()[0] is True

    # 5. Complete snapshot missing ad2 deactivates it WITHOUT bumping last_seen_at.
    snap4 = _write_snapshot(tmp_path, "s4", "2026-12-04T10:00:00+00:00", [ad1_v2])
    stats4 = load_snapshot(db_conn, snap4, portal=TEST_PORTAL)
    assert stats4["deactivated"] == 1
    with db_conn.cursor() as cur:
        cur.execute(
            "SELECT active, last_seen_at FROM listing WHERE portal = %s AND external_id = '102'",
            (TEST_PORTAL,),
        )
        active, last_seen = cur.fetchone()
        assert active is False
        assert last_seen == ad2_last_seen_before_disappear

        cur.execute(
            """
            SELECT lc.field, lc.old_value, lc.new_value
            FROM listing_change lc
            JOIN listing l ON l.id = lc.listing_id
            WHERE l.portal = %s AND l.external_id = '102'
            ORDER BY lc.changed_at
            """,
            (TEST_PORTAL,),
        )
        assert cur.fetchall() == [("status", "active", "inactive")]

    # 6. Re-appearance in a later complete snapshot reactivates ad2.
    snap5 = _write_snapshot(tmp_path, "s5", "2026-12-05T10:00:00+00:00", [ad1_v2, ad2_v2])
    stats5 = load_snapshot(db_conn, snap5, portal=TEST_PORTAL)
    assert stats5["reactivated"] == 1
    assert stats5["deactivated"] == 0
    with db_conn.cursor() as cur:
        cur.execute(
            "SELECT active FROM listing WHERE portal = %s AND external_id = '102'",
            (TEST_PORTAL,),
        )
        assert cur.fetchone()[0] is True
        cur.execute(
            """
            SELECT lc.field, lc.old_value, lc.new_value
            FROM listing_change lc
            JOIN listing l ON l.id = lc.listing_id
            WHERE l.portal = %s AND l.external_id = '102'
            ORDER BY lc.changed_at
            """,
            (TEST_PORTAL,),
        )
        assert cur.fetchall() == [
            ("status", "active", "inactive"),
            ("status", "inactive", "active"),
        ]


def test_discover_snapshots_real_archive():
    snaps = discover_snapshots(config.RAW_DATA_DIR, portal="999", complete_only=True)
    assert len(snaps) >= 2
    last_two = snaps[-2:]
    timestamps = [
        json.loads((p / "manifest.json").read_text(encoding="utf-8"))["started_at"]
        for p in last_two
    ]
    assert timestamps[0] < timestamps[1]
    for p in last_two:
        manifest = json.loads((p / "manifest.json").read_text(encoding="utf-8"))
        src = manifest["sources"]["999"]
        assert src["status"] == "complete"
        assert src["pagination_complete"] is True


def test_external_links_persisted_on_insert_and_update(db_conn, tmp_path, monkeypatch):
    import pipeline.load_listings as ll

    ext_portal = "test_extlink"
    try:
        raw_path = tmp_path / "ext_raw.json"
        raw_path.write_text(
            json.dumps(_make_advert("1", price={"unit": "UNIT_EUR", "value": 50000}, photos=["a.jpg"])),
            encoding="utf-8",
        )
        ad_v1 = portal_999.parse_detail_file(raw_path)
        assert ad_v1 is not None
        ad_v1["portal"] = ext_portal
        ad_v1["external_links"] = {"999": "105933479"}
        snap1 = _write_snapshot(tmp_path, "el1", "2026-12-01T10:00:00+00:00", [])
        m1 = json.loads((snap1 / "manifest.json").read_text(encoding="utf-8"))
        m1["sources"] = {ext_portal: {"status": "complete", "pagination_complete": True}}
        (snap1 / "manifest.json").write_text(json.dumps(m1), encoding="utf-8")

        monkeypatch.setitem(ll.PARSERS, ext_portal, lambda _d: [ad_v1])
        ll.load_snapshot(db_conn, snap1, portal=ext_portal)

        with db_conn.cursor() as cur:
            cur.execute(
                "SELECT external_links FROM listing WHERE portal = %s AND external_id = '1'",
                (ext_portal,),
            )
            assert cur.fetchone()[0] == {"999": "105933479"}

        ad_v2 = dict(ad_v1, external_links={"999": "105999999"})
        snap2 = _write_snapshot(tmp_path, "el2", "2026-12-02T10:00:00+00:00", [])
        m2 = json.loads((snap2 / "manifest.json").read_text(encoding="utf-8"))
        m2["sources"] = {ext_portal: {"status": "complete", "pagination_complete": True}}
        (snap2 / "manifest.json").write_text(json.dumps(m2), encoding="utf-8")

        monkeypatch.setitem(ll.PARSERS, ext_portal, lambda _d: [ad_v2])
        ll.load_snapshot(db_conn, snap2, portal=ext_portal)

        with db_conn.cursor() as cur:
            cur.execute(
                "SELECT external_links FROM listing WHERE portal = %s AND external_id = '1'",
                (ext_portal,),
            )
            assert cur.fetchone()[0] == {"999": "105999999"}
    finally:
        with db_conn.cursor() as cur:
            cur.execute("DELETE FROM listing WHERE portal = %s", (ext_portal,))
        db_conn.commit()
