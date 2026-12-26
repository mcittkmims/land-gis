"""Unit and integration tests for pipeline.deduplicate and pipeline.run_nightly."""

from __future__ import annotations

import json
from pathlib import Path
import subprocess
import sys
import uuid

import pytest

_ROOT = str(Path(__file__).resolve().parent.parent.parent)
if _ROOT not in sys.path:
    sys.path.insert(0, _ROOT)

from pipeline import ai_dedup, config, db, deduplicate as dedup, run_nightly


# ---------------------------------------------------------------------------
# Pure unit tests (no DB required)
# ---------------------------------------------------------------------------


class TestNormalizeAndJaccard:
    def test_romanian_diacritics_folded(self):
        tokens_a = dedup.normalize_tokens("Teren în Chișinău, de vânzare — str. Ștefan")
        tokens_b = dedup.normalize_tokens("teren in chisinau, de vanzare - str. stefan")
        assert tokens_a == tokens_b
        assert "chisinau" in tokens_a
        assert "vanzare" in tokens_a
        assert "stefan" in tokens_a
        assert "teren" in tokens_a
        assert "in" not in tokens_a
        assert "de" not in tokens_a
        assert dedup.jaccard_tokens(
            "Teren în Chișinău, de vânzare — str. Ștefan",
            "teren in chisinau, de vanzare - str. stefan",
        ) == pytest.approx(1.0)

    def test_short_words_and_empty_strings(self):
        assert dedup.normalize_tokens("") == set()
        assert dedup.normalize_tokens(None) == set()
        assert dedup.normalize_tokens("a an 12 10 de în") == set()
        assert dedup.jaccard_tokens("", "teren bun pentru constructie") == 0.0
        assert dedup.jaccard_tokens("teren bun", "") == 0.0
        assert dedup.jaccard_tokens("a b", "a b") == 0.0
        assert dedup.jaccard_tokens(None, None) == 0.0

    def test_partial_overlap_score(self):
        sim = dedup.jaccard_tokens(
            "teren agricol codru drum asfaltat",
            "teren agricol codru apa gaz",
        )
        # Shared: {teren, agricol, codru} = 3; union = 7
        assert sim == pytest.approx(3 / 7)


class TestPhotoBasenames:
    def test_extracts_lowercased_basenames(self):
        photos = [
            "https://cdn.example.com/images/large/IMG_1234.JPG?w=800&v=2",
            "https://other.host/path/photo_abc.webp#fragment",
            "/local/dir/ParcelPlan.PNG",
            "",
            "   ",
            "https://cdn.example.com/trailing-slash/",
            None,
        ]
        assert dedup.photo_basenames(photos) == {
            "img_1234.jpg",
            "photo_abc.webp",
            "parcelplan.png",
        }

    def test_accepts_json_string_and_handles_empty(self):
        raw = json.dumps(["https://x.md/a/b/One.jpg?sig=1", "https://x.md/two.png"])
        assert dedup.photo_basenames(raw) == {"one.jpg", "two.png"}
        assert dedup.photo_basenames(None) == set()
        assert dedup.photo_basenames([]) == set()
        assert dedup.photo_basenames("not-json") == set()


class TestFormatReason:
    def test_sorts_deduplicates_and_truncates(self):
        assert dedup.format_reason(["b", "a", "a", ""]) == "a; b"
        huge = [f"nearby({i}m)+area+price+text(0.99)" for i in range(50)]
        formatted = dedup.format_reason(huge, max_len=120)
        assert len(formatted) <= 120
        assert "more)" in formatted


class TestBoilerplateAndVetoHelpers:
    def test_strip_boilerplate_makes_proimobil_and_carpatics_match(self):
        pro = (
            "Achiziția acestui imobil reprezintă o investiție sigură și de durată!\n"
            "https://proimobil.md/terenuri-in-chisinau/vinzare-suburbie-bacioi-afanasie-chiochiu-e0ffe\n"
            "Spre vânzare se oferă teren pentru construcții, situat în Băcioi, str. Afanasie Chiochiu."
        )
        carp = (
            "Spre vânzare se oferă\xa0teren pentru construcții, situat\xa0în Băcioi, str. Afanasie Chiochiu."
        )
        ta = dedup.normalize_clean_tokens(pro)
        tb = dedup.normalize_clean_tokens(carp)
        assert ta == tb
        assert "afanasie" in ta
        assert "chiochiu" in ta
        assert "proimobil" not in ta

    def test_specific_listing_urls_and_conflict_veto(self):
        rev_a = dedup.extract_specific_listing_urls(
            "https://revolutionestate.md/oferta/teren-pentru-constructii-str-alexandru-lapusneanu-cricova/?_locale=user Biroul de Imobiliare"
        )
        rev_b = dedup.extract_specific_listing_urls(
            "https://revolutionestate.md/oferta/teren-pentru-constructii-str-8-martie-posta-veche/?_locale=user Biroul de Imobiliare"
        )
        assert dedup.has_conflicting_listing_url(rev_a, rev_b) is True

        # Same air.md URL must NOT conflict and must extract identically
        air_a = dedup.extract_specific_listing_urls("https://air.md/detail/6a3005110e203c36dc0ed2b2 Teren Ciocana")
        air_b = dedup.extract_specific_listing_urls("https://air.md/detail/6a3005110e203c36dc0ed2b2/ Teren Ciocana")
        assert air_a == air_b
        assert "air.md" in air_a
        assert dedup.has_conflicting_listing_url(air_a, air_b) is False

        # Bare category URLs must be ignored
        bare = dedup.extract_specific_listing_urls("https://proimobil.md/terenuri-in-chisinau www.topestate.md")
        assert bare == {}

    def test_detect_template_bodies_flags_agency_bios_but_not_true_reposts(self):
        bio = "biroul de imobiliare revolution estate ofera servicii complete de intermediere imobiliara"
        repost = "crangul privighetorilor 24 ari cu un potential extraordinar intr o zona verde linistita"
        clean_bodies = {1: bio, 2: bio, 3: repost, 4: repost}
        areas = {1: 600.0, 2: 1500.0, 3: 2400.0, 4: 2400.0}
        prices = {
            1: (110000.0, "EUR"),
            2: (25000.0, "EUR"),
            3: (28800.0, "EUR"),
            4: (28800.0, "EUR"),
        }
        flagged = dedup.detect_template_bodies(clean_bodies, areas, prices)
        assert flagged == {1, 2}

    def test_compute_rare_tokens_excludes_high_df_and_digits(self):
        corpus = {i: {"teren", "vanzare", "600", f"unique{i}"} for i in range(1, 30)}
        corpus[1].add("crangul")
        corpus[2].add("crangul")
        rare = dedup.compute_rare_tokens(corpus, max_df_ratio=0.10, min_max_df=3)
        assert "teren" not in rare[1]
        assert "600" not in rare[1]
        assert "crangul" in rare[1]
        assert "crangul" in rare[2]

    def test_ai_dedup_offline_fails_open_without_caching(self):
        sample_batch = [
            {
                "pair_id": "1_2",
                "listing_a": 1,
                "listing_b": 2,
                "hash_a": "aaaa",
                "hash_b": "bbbb",
                "cat": "cross_lang",
                "dist_m": 10,
                "a": {"id": 1},
                "b": {"id": 2},
            }
        ]
        # Non-existent binary -> returns None (fail-open; caller leaves pairs unmatched)
        assert (
            ai_dedup.verify_batch_with_agy(
                sample_batch, agy_bin="/nonexistent/path/to/agy_offline_test"
            )
            is None
        )
        assert (
            ai_dedup.verify_vision_batch_with_agy(
                sample_batch, agy_bin="/nonexistent/path/to/agy_offline_test"
            )
            is None
        )
        assert ai_dedup._is_per_ar_pair(600.0, 10000.0, 60000.0)
        assert not ai_dedup._is_per_ar_pair(600.0, 20000.0, 60000.0)
        h1 = dedup.listing_ai_hash("Teren", "Desc A", 600.0, 50000.0, "EUR", "Durlesti")
        h2 = dedup.listing_ai_hash("Teren", "Desc A", 600.0, 50000.0, "EUR", "Durlesti")
        h3 = dedup.listing_ai_hash("Teren", "Desc B", 600.0, 50000.0, "EUR", "Durlesti")
        assert h1 == h2 and len(h1) == 16 and h1 != h3


class TestRunNightlyStandalone:
    def test_import_and_help_exit_zero(self):
        proc = subprocess.run(
            [sys.executable, "-m", "pipeline.run_nightly", "--help"],
            capture_output=True,
            text=True,
            check=False,
        )
        assert proc.returncode == 0, proc.stderr
        for flag in (
            "--skip-collect",
            "--snapshot",
            "--raw-dir",
            "--portal",
            "--sources",
            "--text-only",
            "--finder-limit",
            "--batch-size",
            "--skip-finder",
            "--skip-dedup",
            "--max-pages",
            "--max-details",
        ):
            assert flag in proc.stdout

    def test_find_latest_snapshot_prefers_complete(self, tmp_path):
        # Older complete snapshot
        old_run = tmp_path / "2026-12-01" / "100000-aaa"
        (old_run / "999").mkdir(parents=True)
        (old_run / "999" / "index.json").write_text("[]", encoding="utf-8")
        (old_run / "manifest.json").write_text(
            json.dumps({"status": "complete"}), encoding="utf-8"
        )

        # Newer incomplete snapshot
        new_run = tmp_path / "2026-12-02" / "100000-bbb"
        (new_run / "999").mkdir(parents=True)
        (new_run / "999" / "index.json").write_text("[]", encoding="utf-8")
        (new_run / "manifest.json").write_text(
            json.dumps({"status": "failed", "sources": {"999": {"pagination_complete": False}}}),
            encoding="utf-8",
        )

        assert run_nightly.find_latest_snapshot(tmp_path, portal="999") == old_run


# ---------------------------------------------------------------------------
# PostgreSQL + PostGIS integration tests (rolled back after every test)
# ---------------------------------------------------------------------------


def _db_available() -> bool:
    try:
        conn = db.get_conn(config.DATABASE_URL)
        conn.close()
        return True
    except Exception:
        return False


@pytest.fixture
def tx_conn():
    """Provide a DB connection inside a transaction that always rolls back."""
    if not _db_available():
        pytest.skip("PostgreSQL/PostGIS is not reachable at DATABASE_URL")
    conn = db.get_conn(config.DATABASE_URL)
    conn.autocommit = False
    try:
        yield conn
    finally:
        conn.rollback()
        conn.close()


def _insert_parcel(conn, code: str, lon: float = 28.86, lat: float = 47.01, area_m2: float = 600.0) -> str:
    wkt = (
        f"MULTIPOLYGON((({lon} {lat}, {lon + 0.0005} {lat}, "
        f"{lon + 0.0005} {lat + 0.0005}, {lon} {lat + 0.0005}, {lon} {lat})))"
    )
    with conn.cursor() as cur:
        cur.execute(
            """
            INSERT INTO parcel (cadastral_code, geom, area_m2, land_use, snapshot_date)
            VALUES (%s, ST_GeomFromText(%s, 4326), %s, 'test', '2026-01-01')
            """,
            (code, wkt, area_m2),
        )
    return code


def _insert_listing(
    conn,
    *,
    portal: str,
    title: str = "Teren intravilan pentru casa in Chisinau",
    description: str = "Lot plat dreptunghiular drum asfaltat apa gaz electricitate langa padure",
    photos=None,
    area_m2: float = 600.0,
    price: float = 30000.0,
    currency: str = "EUR",
    lon: float = 28.8600,
    lat: float = 47.0100,
    location_kind: str = "approximate",
    active: bool = True,
    external_id: Optional[str] = None,
) -> int:
    ext_id = external_id or uuid.uuid4().hex[:16]
    with conn.cursor() as cur:
        cur.execute(
            """
            INSERT INTO listing (
                portal, external_id, url, title, description, photos,
                area_m2, area_original, price, currency,
                pin_geom, approx_radius_m, location_kind, locality,
                first_seen_at, last_seen_at, active
            )
            VALUES (
                %s, %s, %s, %s, %s, %s::jsonb,
                %s, %s, %s, %s,
                CASE WHEN %s IS NULL OR %s IS NULL THEN NULL
                     ELSE ST_SetSRID(ST_MakePoint(%s, %s), 4326) END,
                150, %s, 'Chisinau',
                NOW(), NOW(), %s
            )
            RETURNING id
            """,
            (
                portal,
                ext_id,
                f"https://example.test/{ext_id}",
                title,
                description,
                json.dumps(photos or []),
                area_m2,
                f"{area_m2} m2",
                price,
                currency,
                lon,
                lat,
                lon,
                lat,
                location_kind,
                active,
            ),
        )
        return cur.fetchone()[0]


def _link_direct_parcel(conn, listing_id: int, code: str, sale_type: str = "whole") -> None:
    with conn.cursor() as cur:
        cur.execute(
            """
            INSERT INTO listing_parcel (listing_id, cadastral_code, method, sale_type, finder_version)
            VALUES (%s, %s, 'ocr_exact', %s, 'v9')
            """,
            (listing_id, code, sale_type),
        )
        cur.execute(
            "UPDATE listing SET location_kind = %s WHERE id = %s",
            ("portion" if sale_type == "portion" else "exact_parcel", listing_id),
        )


def _groups_for_ids(conn, ids: list[int]) -> list[tuple[int, str, list[int]]]:
    """Return [(group_id, reason, sorted_member_ids), ...] touching any id in ids."""
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT g.id, g.reason, ARRAY_AGG(m.listing_id ORDER BY m.listing_id)
            FROM duplicate_group g
            JOIN duplicate_group_member m ON m.group_id = g.id
            WHERE g.id IN (
                SELECT group_id FROM duplicate_group_member WHERE listing_id = ANY(%s)
            )
            GROUP BY g.id, g.reason
            ORDER BY g.id
            """,
            (ids,),
        )
        return [(row[0], row[1], list(row[2])) for row in cur.fetchall()]


def _parcels_for_listing(conn, listing_id: int) -> list[tuple[str, str, str]]:
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT cadastral_code, method, sale_type
            FROM listing_parcel
            WHERE listing_id = %s
            ORDER BY cadastral_code
            """,
            (listing_id,),
        )
        return list(cur.fetchall())


def _location_kind(conn, listing_id: int) -> str:
    with conn.cursor() as cur:
        cur.execute("SELECT location_kind FROM listing WHERE id = %s", (listing_id,))
        return cur.fetchone()[0]


class TestDeduplicateIntegration:
    def test_tier1_same_parcel_groups_whole_listings(self, tx_conn):
        portal = f"td_t1_{uuid.uuid4().hex[:8]}"
        p1 = _insert_parcel(tx_conn, f"TDDP{uuid.uuid4().hex[:8]}")
        a = _insert_listing(tx_conn, portal=portal, title="Lot unu diferit", description="Descriere alfa bravo charlie", price=10000, area_m2=500)
        b = _insert_listing(tx_conn, portal=portal, title="Anunt doi separat", description="Alta descriere delta echo foxtrot", price=25000, area_m2=900)
        _link_direct_parcel(tx_conn, a, p1, "whole")
        _link_direct_parcel(tx_conn, b, p1, "whole")

        dedup.deduplicate(tx_conn, manage_transaction=False)

        groups = _groups_for_ids(tx_conn, [a, b])
        assert len(groups) == 1
        _gid, reason, members = groups[0]
        assert members == sorted([a, b])
        assert "same_parcel" in reason

    def test_tier1_safety_does_not_merge_whole_and_portion(self, tx_conn):
        portal = f"td_wp_{uuid.uuid4().hex[:8]}"
        p1 = _insert_parcel(tx_conn, f"TDDP{uuid.uuid4().hex[:8]}")
        a = _insert_listing(tx_conn, portal=portal, area_m2=1000, price=50000)
        b = _insert_listing(tx_conn, portal=portal, area_m2=1000, price=50000)
        _link_direct_parcel(tx_conn, a, p1, "whole")
        _link_direct_parcel(tx_conn, b, p1, "portion")

        dedup.deduplicate(tx_conn, manage_transaction=False)

        assert _groups_for_ids(tx_conn, [a, b]) == []

    def test_tier1_portion_respects_area_tolerance(self, tx_conn):
        portal = f"td_pt_{uuid.uuid4().hex[:8]}"
        p1 = _insert_parcel(tx_conn, f"TDDP{uuid.uuid4().hex[:8]}")
        a = _insert_listing(tx_conn, portal=portal, title="Unic alfa", description="Portiune nord", area_m2=500, price=15000)
        b = _insert_listing(tx_conn, portal=portal, title="Unic bravo", description="Portiune sud", area_m2=540, price=20000)
        c = _insert_listing(tx_conn, portal=portal, title="Unic charlie", description="Portiune mare", area_m2=900, price=35000)
        _link_direct_parcel(tx_conn, a, p1, "portion")
        _link_direct_parcel(tx_conn, b, p1, "portion")
        _link_direct_parcel(tx_conn, c, p1, "portion")

        dedup.deduplicate(tx_conn, manage_transaction=False)

        groups = _groups_for_ids(tx_conn, [a, b, c])
        assert len(groups) == 1
        assert groups[0][2] == sorted([a, b])
        assert "same_parcel" in groups[0][1]

    def test_tier2_negative_location_alone_not_grouped(self, tx_conn):
        portal = f"td_neg_{uuid.uuid4().hex[:8]}"
        # Same pin, same area/price, completely different text & no shared photos
        a = _insert_listing(
            tx_conn,
            portal=portal,
            title="Vand lot agricol langa rau",
            description="Acces direct drum pietruit zona linistita livezi pruni",
            photos=["https://cdn.test/one.jpg"],
            area_m2=600,
            price=30000,
        )
        b = _insert_listing(
            tx_conn,
            portal=portal,
            title="Parcela comerciala bulevard principal",
            description="Ideal depozit hala industriala parcare camioane tir",
            photos=["https://cdn.test/two.jpg"],
            area_m2=600,
            price=30000,
        )
        # Same pin, same text & photo, but different area
        c = _insert_listing(
            tx_conn,
            portal=portal,
            title="Vand lot agricol langa rau",
            description="Acces direct drum pietruit zona linistita livezi pruni",
            photos=["https://cdn.test/one.jpg"],
            area_m2=800,
            price=30000,
        )
        # Same pin, same text & photo & area, but different price
        d = _insert_listing(
            tx_conn,
            portal=portal,
            title="Vand lot agricol langa rau",
            description="Acces direct drum pietruit zona linistita livezi pruni",
            photos=["https://cdn.test/one.jpg"],
            area_m2=600,
            price=45000,
        )

        dedup.deduplicate(tx_conn, manage_transaction=False)

        assert _groups_for_ids(tx_conn, [a, b, c, d]) == []

    def test_tier2_positive_text_similarity(self, tx_conn):
        portal = f"td_txt_{uuid.uuid4().hex[:8]}"
        # ~111 m north (0.001 deg lat)
        a = _insert_listing(
            tx_conn,
            portal=portal,
            title="Teren în Chișinău pentru construcție",
            description="Lot dreptunghiular cu gaz apă electricitate drum asfaltat zonă liniștită",
            photos=["https://cdn.test/alpha.jpg"],
            area_m2=600,
            price=30000,
            lat=47.0100,
        )
        b = _insert_listing(
            tx_conn,
            portal=portal,
            title="Teren in Chisinau pentru constructie",
            description="Lot dreptunghiular cu gaz apa electricitate drum asfaltat zona linistita",
            photos=["https://cdn.test/beta.jpg"],
            area_m2=618,   # 3% diff
            price=31500,   # 5% diff
            lat=47.0110,
        )

        dedup.deduplicate(tx_conn, manage_transaction=False)

        groups = _groups_for_ids(tx_conn, [a, b])
        assert len(groups) == 1
        _gid, reason, members = groups[0]
        assert members == sorted([a, b])
        assert "nearby(" in reason
        assert "text(" in reason

    def test_tier2_positive_photo_overlap(self, tx_conn):
        portal = f"td_pho_{uuid.uuid4().hex[:8]}"
        a = _insert_listing(
            tx_conn,
            portal=portal,
            title="Vand lot agricol langa rau",
            description="Acces direct drum pietruit livezi pruni",
            photos=["https://cdn1.test/dir/SHARED_IMG_77.JPG?w=1000"],
            area_m2=700,
            price=40000,
            lat=47.0200,
        )
        b = _insert_listing(
            tx_conn,
            portal=portal,
            title="Parcela comerciala bulevard principal",
            description="Ideal depozit hala industriala camioane tir",
            photos=["https://cdn2.test/other/shared_img_77.jpg?size=small"],
            area_m2=710,
            price=41000,
            lat=47.0205,
        )

        dedup.deduplicate(tx_conn, manage_transaction=False)

        groups = _groups_for_ids(tx_conn, [a, b])
        assert len(groups) == 1
        _gid, reason, members = groups[0]
        assert members == sorted([a, b])
        assert "nearby(" in reason
        assert "photo(1)" in reason

    def test_tier2_conflict_guard_skips_different_direct_parcels(self, tx_conn):
        portal = f"td_cf_{uuid.uuid4().hex[:8]}"
        p1 = _insert_parcel(tx_conn, f"TDDP{uuid.uuid4().hex[:8]}")
        p2 = _insert_parcel(tx_conn, f"TDDP{uuid.uuid4().hex[:8]}")
        a = _insert_listing(
            tx_conn,
            portal=portal,
            photos=["https://cdn.test/same.jpg"],
            area_m2=600,
            price=30000,
            lat=47.0300,
        )
        b = _insert_listing(
            tx_conn,
            portal=portal,
            photos=["https://cdn.test/same.jpg"],
            area_m2=600,
            price=30000,
            lat=47.0302,
        )
        _link_direct_parcel(tx_conn, a, p1, "whole")
        _link_direct_parcel(tx_conn, b, p2, "whole")

        dedup.deduplicate(tx_conn, manage_transaction=False)

        assert _groups_for_ids(tx_conn, [a, b]) == []

    def test_parcel_propagation_reversibility_and_idempotency(self, tx_conn):
        portal = f"td_pr_{uuid.uuid4().hex[:8]}"
        p1 = _insert_parcel(tx_conn, f"TDDP{uuid.uuid4().hex[:8]}")
        a = _insert_listing(
            tx_conn,
            portal=portal,
            photos=["https://cdn.test/prop.jpg"],
            area_m2=600,
            price=30000,
            lat=47.0400,
        )
        b = _insert_listing(
            tx_conn,
            portal=portal,
            photos=["https://cdn.test/prop.jpg"],
            area_m2=600,
            price=30000,
            lat=47.0402,
            location_kind="approximate",
        )
        _link_direct_parcel(tx_conn, a, p1, "whole")

        # First run: B inherits p1 via duplicate_group.
        dedup.deduplicate(tx_conn, manage_transaction=False)
        assert _parcels_for_listing(tx_conn, b) == [(p1, "duplicate_group", "whole")]
        assert _location_kind(tx_conn, b) == "exact_parcel"

        # Second run (idempotency): state unchanged.
        dedup.deduplicate(tx_conn, manage_transaction=False)
        assert len(_groups_for_ids(tx_conn, [a, b])) == 1
        assert _parcels_for_listing(tx_conn, b) == [(p1, "duplicate_group", "whole")]
        assert _location_kind(tx_conn, b) == "exact_parcel"

        # Deactivate B and re-run: propagated match cleared and location_kind restored.
        with tx_conn.cursor() as cur:
            cur.execute("UPDATE listing SET active = FALSE WHERE id = %s", (b,))
        dedup.deduplicate(tx_conn, manage_transaction=False)
        assert _groups_for_ids(tx_conn, [a, b]) == []
        assert _parcels_for_listing(tx_conn, b) == []
        assert _location_kind(tx_conn, b) == "approximate"
        # A's direct parcel must remain intact.
        assert _parcels_for_listing(tx_conn, a) == [(p1, "ocr_exact", "whole")]
        assert _location_kind(tx_conn, a) == "exact_parcel"

    def test_transitive_conflict_blocks_propagation(self, tx_conn):
        portal = f"td_tr_{uuid.uuid4().hex[:8]}"
        p1 = _insert_parcel(tx_conn, f"TDDP{uuid.uuid4().hex[:8]}")
        p2 = _insert_parcel(tx_conn, f"TDDP{uuid.uuid4().hex[:8]}")
        a = _insert_listing(
            tx_conn,
            portal=portal,
            title="Unic alfa unu",
            description="Descriere speciala nord",
            photos=["https://cdn.test/bridge1.jpg"],
            area_m2=600,
            price=30000,
            lat=47.0500,
        )
        # B bridges A (via bridge1.jpg) and C (via bridge2.jpg)
        b = _insert_listing(
            tx_conn,
            portal=portal,
            title="Unic bravo doi",
            description="Descriere mijloc neutrala",
            photos=["https://cdn.test/bridge1.jpg", "https://cdn.test/bridge2.jpg"],
            area_m2=600,
            price=30000,
            lat=47.0505,
            location_kind="approximate",
        )
        c = _insert_listing(
            tx_conn,
            portal=portal,
            title="Unic charlie trei",
            description="Descriere speciala sud",
            photos=["https://cdn.test/bridge2.jpg"],
            area_m2=600,
            price=30000,
            lat=47.0510,
        )
        _link_direct_parcel(tx_conn, a, p1, "whole")
        _link_direct_parcel(tx_conn, c, p2, "whole")

        dedup.deduplicate(tx_conn, manage_transaction=False)

        groups = _groups_for_ids(tx_conn, [a, b, c])
        assert len(groups) == 1
        assert groups[0][2] == sorted([a, b, c])
        # Conflicting direct parcel sets (p1 vs p2) must prevent propagation to B.
        assert _parcels_for_listing(tx_conn, b) == []
        assert _location_kind(tx_conn, b) == "approximate"

    def test_portal_link_groups_and_propagates_parcel(self, tx_conn):
        p1 = _insert_parcel(tx_conn, f"TDDP{uuid.uuid4().hex[:8]}")
        src_portal = f"td_pro_{uuid.uuid4().hex[:6]}"
        dst_portal = f"td_999_{uuid.uuid4().hex[:6]}"
        dst_ext = f"ext-{uuid.uuid4().hex[:8]}"
        bad_ext = f"bad-{uuid.uuid4().hex[:8]}"

        dst = _insert_listing(
            tx_conn,
            portal=dst_portal,
            external_id=dst_ext,
            area_m2=1000,
            price=50000,
            lat=47.0600,
        )
        _link_direct_parcel(tx_conn, dst, p1, "whole")

        src = _insert_listing(
            tx_conn,
            portal=src_portal,
            area_m2=1000,
            price=50000,
            lat=None,
            location_kind="village",
        )
        with tx_conn.cursor() as cur:
            cur.execute(
                "UPDATE listing SET external_links = %s::jsonb WHERE id = %s",
                (json.dumps({dst_portal: dst_ext}), src),
            )

        # Area mismatch (>15%) must NOT merge even with explicit portal_link.
        bad_dst = _insert_listing(
            tx_conn,
            portal=dst_portal,
            external_id=bad_ext,
            area_m2=5000,
            price=50000,
            lat=47.0700,
        )
        bad_src = _insert_listing(
            tx_conn,
            portal=src_portal,
            area_m2=800,
            price=50000,
            lat=None,
            location_kind="village",
        )
        with tx_conn.cursor() as cur:
            cur.execute(
                "UPDATE listing SET external_links = %s::jsonb WHERE id = %s",
                (json.dumps({dst_portal: bad_ext}), bad_src),
            )

        stats = dedup.deduplicate(tx_conn, manage_transaction=False)
        assert stats["portal_link_pairs"] >= 1

        groups = _groups_for_ids(tx_conn, [src, dst])
        assert len(groups) == 1
        assert f"portal_link({src_portal}->{dst_portal})" in groups[0][1]
        assert _parcels_for_listing(tx_conn, src) == [(p1, "duplicate_group", "whole")]
        assert _location_kind(tx_conn, src) == "exact_parcel"
        assert _groups_for_ids(tx_conn, [bad_src, bad_dst]) == []

    def test_cached_ai_verdict_merges_and_respects_hash_and_parcel_veto(self, tx_conn):
        ai_dedup.ensure_ai_verdict_table(tx_conn)
        portal = f"td_ai_{uuid.uuid4().hex[:8]}"
        p1 = _insert_parcel(tx_conn, f"TDDP{uuid.uuid4().hex[:8]}")
        p2 = _insert_parcel(tx_conn, f"TDDP{uuid.uuid4().hex[:8]}")
        p3 = _insert_parcel(tx_conn, f"TDDP{uuid.uuid4().hex[:8]}")

        # RO <-> RU pair with zero text overlap -> merged ONLY via cached 'same_plot' verdict
        a = _insert_listing(
            tx_conn,
            portal=portal,
            title="2 ari centru",
            description="Vanzare centru Ion Doncev 16 cladire 36m2",
            area_m2=200,
            price=65900,
            lat=47.0800,
        )
        b = _insert_listing(
            tx_conn,
            portal=portal,
            title="2 сотки центр",
            description="Продажа центр Ион Дончев 16 строение 36м2",
            area_m2=200,
            price=65900,
            lat=47.0800,
            location_kind="approximate",
        )
        _link_direct_parcel(tx_conn, a, p1, "whole")

        # Conflicting parcel pair MUST be vetoed even if cached as same_plot
        c = _insert_listing(
            tx_conn, portal=portal, title="Conflict A", description="Unique alpha", area_m2=700, price=40000, lat=47.0900
        )
        d = _insert_listing(
            tx_conn, portal=portal, title="Conflict B", description="Unique beta", area_m2=700, price=40000, lat=47.0900
        )
        _link_direct_parcel(tx_conn, c, p3, "whole")
        _link_direct_parcel(tx_conn, d, p2, "whole")

        ha = dedup.listing_ai_hash("2 ari centru", "Vanzare centru Ion Doncev 16 cladire 36m2", 200.0, 65900.0, "EUR", None)
        hb = dedup.listing_ai_hash("2 сотки центр", "Продажа центр Ион Дончев 16 строение 36м2", 200.0, 65900.0, "EUR", None)
        hc = dedup.listing_ai_hash("Conflict A", "Unique alpha", 700.0, 40000.0, "EUR", None)
        hd = dedup.listing_ai_hash("Conflict B", "Unique beta", 700.0, 40000.0, "EUR", None)

        lo1, hi1, hlo1, hhi1 = (a, b, ha, hb) if a < b else (b, a, hb, ha)
        lo2, hi2, hlo2, hhi2 = (c, d, hc, hd) if c < d else (d, c, hd, hc)
        with tx_conn.cursor() as cur:
            cur.executemany(
                """
                INSERT INTO dedup_ai_verdict (listing_a, listing_b, hash_a, hash_b, verdict, reason, model)
                VALUES (%s, %s, %s, %s, 'same_plot', %s, 'Gemini Helium (Medium)')
                """,
                [
                    (lo1, hi1, hlo1, hhi1, "Exact RO/RU translation Ion Doncev 16"),
                    (lo2, hi2, hlo2, hhi2, "Stale false positive test"),
                ],
            )

        stats = dedup.deduplicate(tx_conn, manage_transaction=False)
        assert stats["ai_verified_pairs"] >= 1
        groups = _groups_for_ids(tx_conn, [a, b])
        assert len(groups) == 1
        assert groups[0][2] == sorted([a, b])
        assert "ai_verified(" in groups[0][1]
        assert _parcels_for_listing(tx_conn, b) == [(p1, "duplicate_group", "whole")]
        assert _groups_for_ids(tx_conn, [c, d]) == []


def test_demote_default_pins_cleans_whole_city_and_centroid_stacks(tx_conn):
    with tx_conn.cursor() as cur:
        # Whole-city radius >= 3000m (approximate -> village)
        whole_city = _insert_listing(tx_conn, portal="999", lon=28.5100, lat=47.1100)
        cur.execute("UPDATE listing SET approx_radius_m = 3000 WHERE id = %s", (whole_city,))

        # 3 unrelated approximate listings on the same 10m pixel -> village
        s1 = _insert_listing(tx_conn, portal="999", lon=28.5200, lat=47.1200, title="Plot A")
        s2 = _insert_listing(tx_conn, portal="999", lon=28.5200, lat=47.1200, title="Plot B")
        s3 = _insert_listing(tx_conn, portal="999", lon=28.5200, lat=47.1200, title="Plot C")

        # Unique real approximate listing (300m) -> stays approximate
        real_pin = _insert_listing(tx_conn, portal="999", lon=28.5300, lat=47.1300)
        cur.execute("UPDATE listing SET approx_radius_m = 300 WHERE id = %s", (real_pin,))

        # Matched exact_parcel with approx_radius_m = 3000 -> stays exact_parcel
        matched = _insert_listing(tx_conn, portal="999", lon=28.5400, lat=47.1400)
        cur.execute(
            "UPDATE listing SET approx_radius_m = 3000, location_kind = 'exact_parcel' WHERE id = %s",
            (matched,),
        )

    stats = dedup.demote_default_pins(tx_conn)
    assert stats["demoted_radius_3000"] >= 1
    assert stats["demoted_default_centroids"] >= 3
    assert _location_kind(tx_conn, whole_city) == "village"
    assert _location_kind(tx_conn, s1) == "village"
    assert _location_kind(tx_conn, s2) == "village"
    assert _location_kind(tx_conn, s3) == "village"
    assert _location_kind(tx_conn, real_pin) == "approximate"
    assert _location_kind(tx_conn, matched) == "exact_parcel"
