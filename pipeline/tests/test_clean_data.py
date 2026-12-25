"""Unit and integration tests for pipeline.clean_data."""

from __future__ import annotations

from pathlib import Path
import sys
import uuid

import pytest

_ROOT = str(Path(__file__).resolve().parent.parent.parent)
if _ROOT not in sys.path:
    sys.path.insert(0, _ROOT)

from pipeline import clean_data, config, db


class TestUat1Index:
    def test_ialoveni_in_chisinau_is_flagged_while_valid_pin_is_inside(self):
        idx = clean_data.load_uat1_index()
        assert idx is not None

        # Listing #112: Ialoveni pinned in Chisinau Ciocana (~7.9 km outside)
        bad_dist = idx.distance_m(28.87247, 47.01516, "999", "Ialoveni", "Ialoveni")
        assert bad_dist is not None and bad_dist > 7000

        # Valid pin inside Ialoveni
        ok_dist = idx.distance_m(28.7780, 46.9430, "999", "Ialoveni", "Ialoveni")
        assert ok_dist == 0.0

    def test_intravilan_village_alias_dumbrava(self):
        idx = clean_data.load_uat1_index()
        assert idx is not None

        # Valid Dumbrava pin (within Truseni commune UAT1)
        ok_dist = idx.distance_m(28.7350, 47.0460, "999", "Chișinău mun.", "Dumbrava")
        assert ok_dist == 0.0

        # Misplaced Dumbrava pin in Chisinau Centru
        bad_dist = idx.distance_m(28.84849, 47.00816, "999", "Chișinău mun.", "Dumbrava")
        assert bad_dist is not None and bad_dist > 7000

    def test_casamare_district_level_commune_keeps_valid_villages(self):
        idx = clean_data.load_uat1_index()
        assert idx is not None

        # CasaMare row with district=None, commune='Criuleni', pin in village Ratus (Criuleni district)
        ok_dist = idx.distance_m(28.81627, 47.16656, "casamare", None, "Criuleni")
        assert ok_dist == 0.0

        # CasaMare row with district=None, commune='Edineț', pin near Chisinau (~142 km from Edinet district)
        bad_dist = idx.distance_m(28.82425, 47.13828, "casamare", None, "Edineț")
        assert bad_dist is not None and bad_dist > 100_000


class TestAreaAndPriceRepairs:
    def test_casamare_tiny_areas(self):
        assert clean_data.repair_casamare_tiny_area(
            25.0, "Teren de vânzare – 25 ari – Sculeni", ""
        ) == (2500.0, "25 ari")
        assert clean_data.repair_casamare_tiny_area(
            15.0, "Teren, 15h, Cojușna", "Suprafața de 15 hectare"
        ) == (150_000.0, "15 ha")
        assert clean_data.repair_casamare_tiny_area(
            27.0, "Teren, Budești", "cu suprafața de 28 ari"
        ) == (2700.0, "27 ari")
        assert clean_data.repair_casamare_tiny_area(7.0, "Teren, Ciorescu", "Teren bun") == (
            None,
            None,
        )

    def test_huge_decimal_area_repairs(self):
        assert clean_data.repair_huge_decimal_area(
            328_870_000.0, "suprafață totală de 3,2887 ha"
        ) == (32_887.0, "3.2887 ha")
        assert clean_data.repair_huge_decimal_area(
            139_470_000.0, "Suprafață totală 1,3947 ha, trei sectoare"
        ) == (13_947.0, "1.3947 ha")
        assert clean_data.repair_huge_decimal_area(
            3_000_000.0, "Vind 300 de soți or.Straseni"
        ) == (30_000.0, "300 ari")
        # Real 200 ha farm stays untouched (sentinel orig=None with unchanged area_m2)
        assert clean_data.repair_huge_decimal_area(
            2_000_000.0, "domeniu agricol cu suprafața de aproximativ 200 hectare"
        ) == (2_000_000.0, None)
        # Unconfirmed > 500 ha is cleared
        assert clean_data.repair_huge_decimal_area(9_000_000.0, "Teren agricol") == (
            None,
            None,
        )

    def test_extract_area_from_text(self):
        # CasaMare description-only area (#11853)
        assert clean_data.extract_area_from_text(
            "Spre vânzare teren pentru construcție | Tohatin",
            "Caracteristici tehnice: Suprafața totală: 3 ari Destinație: construcție",
        ) == (300.0, "3 ari")
        # Russian 999.md ad
        assert clean_data.extract_area_from_text(
            "срочно продаётся участок 6 соток", ""
        ) == (600.0, "6 ari")
        # Title wins over per-lot breakdown in description (#11675)
        assert clean_data.extract_area_from_text(
            "Teren Agricol de Vânzare – 88 Ari | Cojușna",
            "compusă din două terenuri a câte 44 ari",
        ) == (8800.0, "88 ari")
        # Hectares with comma decimal
        assert clean_data.extract_area_from_text(
            "Teren agricol", "suprafața de 0,8337 ha"
        ) == (8337.0, "0.8337 ha")
        # Square meters
        assert clean_data.extract_area_from_text(
            "Teren pentru construcții", "Suprafața terenului 650 m²"
        ) == (650.0, "650 m²")
        # Skip house floor area in m²
        assert clean_data.extract_area_from_text(
            "Teren cu casă 120 m²", "casă 120 m² în Chișinău"
        ) == (None, None)

    def test_placeholder_prices_and_buy_requests(self):
        assert clean_data.is_placeholder_price(1.0, "EUR")
        assert clean_data.is_placeholder_price(1.0, "MDL")
        assert clean_data.is_placeholder_price(50.0, "EUR")
        assert clean_data.is_placeholder_price(1000.0, "MDL")
        assert clean_data.is_placeholder_price(11111111.0, "EUR")

        assert not clean_data.is_placeholder_price(120.0, "EUR")
        assert not clean_data.is_placeholder_price(2500.0, "MDL")
        assert not clean_data.is_placeholder_price(50_000.0, "EUR")
        assert not clean_data.is_placeholder_price(3_900_000.0, "EUR")

        assert clean_data.is_buy_request_title("Cumpăr terenuri de construcție cash!")
        assert clean_data.is_buy_request_title("Cumpărăm terenuri construcție")
        assert clean_data.is_buy_request_title("Куплю участок под строительство")
        assert not clean_data.is_buy_request_title("Teren pentru construcții, 6 ari")


@pytest.fixture
def tx_conn():
    try:
        conn = db.get_conn(config.DATABASE_URL)
    except Exception as exc:
        pytest.skip(f"PostgreSQL unavailable for integration tests: {exc}")
    conn.autocommit = False
    try:
        yield conn
    finally:
        conn.rollback()
        conn.close()


def test_clean_data_db_integration(tx_conn):
    portal = f"tclean_{uuid.uuid4().hex[:6]}"
    with tx_conn.cursor() as cur:
        def insert_row(**kw):
            ext = f"ext-{uuid.uuid4().hex[:8]}"
            lon = kw.get("lon")
            lat = kw.get("lat")
            geom_sql = (
                "ST_SetSRID(ST_MakePoint(%s, %s), 4326)" if lon is not None and lat is not None else "NULL"
            )
            params = [
                kw.get("portal", portal),
                ext,
                f"https://example.test/{ext}",
                kw.get("title", "6 ari, teren"),
                kw.get("description", ""),
                kw.get("area_m2", 600),
                kw.get("area_original", "6 ari"),
                kw.get("price", 20000),
                kw.get("currency", "EUR"),
                kw.get("district", "Ialoveni"),
                kw.get("commune", "Ialoveni"),
                kw.get("location_kind", "approximate"),
                kw.get("approx_radius_m", 300),
            ]
            if lon is not None and lat is not None:
                params.extend([lon, lat])
            cur.execute(
                f"""
                INSERT INTO listing (
                    portal, external_id, url, title, description,
                    area_m2, area_original, price, currency,
                    district, commune, location_kind, approx_radius_m,
                    active, first_seen_at, last_seen_at, pin_geom
                )
                VALUES (
                    %s, %s, %s, %s, %s,
                    %s, %s, %s, %s,
                    %s, %s, %s, %s,
                    TRUE, NOW(), NOW(), {geom_sql}
                )
                RETURNING id
                """,
                params,
            )
            return cur.fetchone()[0]

        bad_pin = insert_row(lon=28.87247, lat=47.01516, district="Ialoveni", commune="Ialoveni")
        good_pin = insert_row(lon=28.7780, lat=46.9430, district="Ialoveni", commune="Ialoveni")
        exact_pin = insert_row(
            lon=28.87247, lat=47.01516, district="Ialoveni", commune="Ialoveni", location_kind="exact_parcel"
        )
        buy_ad = insert_row(title="Cumpăr terenuri cash!")
        fake_price = insert_row(price=1, currency="EUR")
        mash_price = insert_row(price=11111111, currency="EUR")
        tiny_cm = insert_row(
            portal="casamare", area_m2=18, area_original="18 m²", title="Teren, 18 ari, Ialoveni"
        )
        huge_typo = insert_row(
            area_m2=328_870_000, area_original="32887 ha", description="suprafață de 3,2887 ha"
        )

    anomalies = clean_data.clean_listing_anomalies(tx_conn)
    demoted = clean_data.demote_out_of_commune_pins(tx_conn)

    assert demoted >= 1
    assert anomalies["deactivated_buy_requests"] >= 1
    assert anomalies["fixed_casamare_areas"] >= 1
    assert anomalies["fixed_decimal_areas"] >= 1
    assert anomalies["cleared_placeholder_prices"] >= 2

    with tx_conn.cursor() as cur:
        cur.execute("SELECT location_kind FROM listing WHERE id = %s", (bad_pin,))
        assert cur.fetchone()[0] == "village"
        cur.execute("SELECT location_kind FROM listing WHERE id = %s", (good_pin,))
        assert cur.fetchone()[0] == "approximate"
        cur.execute("SELECT location_kind FROM listing WHERE id = %s", (exact_pin,))
        assert cur.fetchone()[0] == "exact_parcel"

        cur.execute("SELECT active FROM listing WHERE id = %s", (buy_ad,))
        assert cur.fetchone()[0] is False

        cur.execute("SELECT price, currency FROM listing WHERE id = %s", (fake_price,))
        assert cur.fetchone() == (None, None)
        cur.execute("SELECT price, currency FROM listing WHERE id = %s", (mash_price,))
        assert cur.fetchone() == (None, None)

        cur.execute("SELECT area_m2, area_original FROM listing WHERE id = %s", (tiny_cm,))
        assert cur.fetchone() == (1800.0, "18 ari")

        cur.execute("SELECT area_m2, area_original FROM listing WHERE id = %s", (huge_typo,))
        assert cur.fetchone() == (32887.0, "3.2887 ha")
