"""Unit tests for v9.2 matcher, locality, marking, gmaps, dedup, and parser upgrades."""

from __future__ import annotations

import json
from pathlib import Path
import sys
import tempfile
import types

import cv2
import numpy as np

PROJECT_ROOT = Path(__file__).resolve().parents[2]
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))
PF_DIR = PROJECT_ROOT / "pipeline" / "parcel_finder"
if str(PF_DIR) not in sys.path:
    sys.path.insert(0, str(PF_DIR))

if "psycopg2" not in sys.modules:
    try:
        import psycopg2  # noqa: F401
    except ImportError:
        fake_pg = types.ModuleType("psycopg2")
        fake_extras = types.ModuleType("psycopg2.extras")
        fake_extras.Json = lambda x: x
        fake_extras.execute_batch = lambda *a, **kw: None
        fake_extras.execute_values = lambda *a, **kw: None
        sys.modules["psycopg2"] = fake_pg
        sys.modules["psycopg2.extras"] = fake_extras

from pipeline import clean_data, deduplicate, geocode_approx, photo_hash
from pipeline.parcel_finder import gmaps, locality, marking, pf2, satmatch
from pipeline.parsers import portal_accesimobil, portal_okeyimobil, portal_realist


def test_text_codes_and_phone_exclusion() -> None:
    assert pf2.text_codes("Soseaua poltava Mai sus de linela 0121122328 / 0121122354") == [
        "01211220328",
        "01211220354",
    ]
    assert pf2.text_codes("Lot pomicol IP Mururel Durlesti 0121214,011") == ["01212140011"]
    assert pf2.text_codes("Să vând 5 diferite loturile 0121125120 0121124384") == [
        "01211240384",
        "01211250120",
    ]
    payload = json.dumps({"title": "Teren Strășeni", "description": "Tel +37369123456 cod 80011080232"})
    assert pf2.text_codes(payload) == ["80011080232"]
    assert pf2.text_codes("Sunați la +37369123456 sau 069123456 sau 022123456") == []


def test_gmaps_parsing_and_keys() -> None:
    assert gmaps._extract_coords_from_str(
        "https://www.google.com/maps/search/46.989483,+28.741155/data=!18m1!1e1"
    ) == (46.989483, 28.741155)
    assert gmaps._extract_coords_from_str(
        "https://www.google.com/maps/place/foo/@47.01,28.88,17z/data=!3d47.018015!4d28.701124"
    ) == (47.018015, 28.701124)
    assert gmaps._extract_coords_from_str(
        "https://www.google.com/maps/place/46%C2%B052'30.0%22N+28%C2%B051'00.0%22E"
    ) == (46.875, 28.85)
    assert gmaps.normalize_gmaps_key("https://maps.app.goo.gl/ThdYnWvGpg7uyDNC8.") == "app:ThdYnWvGpg7uyDNC8"
    assert gmaps.extract_gmaps_urls("Locatia: https://maps.app.goo.gl/ThdYnWvGpg7uyDNC8, detalii") == [
        "https://maps.app.goo.gl/ThdYnWvGpg7uyDNC8"
    ]


def test_locality_folding_and_uat1_lookup() -> None:
    # Romanian â == î folding
    assert locality.fold("Sângera") == locality.fold("Sîngera") == "SINGERA"
    assert locality.fold("Hâncești") == locality.fold("Hîncești") == "HINCESTI"
    assert locality.fold("Bâc") == locality.fold("Bîc") == "BIC"
    assert locality.fold("Zâmbreni") == locality.fold("Zîmbreni") == "ZIMBRENI"

    # Cyrillic Moldova aliases
    assert locality.fold("Бубуечь") == "BUBUIECI"
    assert locality.fold("Кишинёв") == "CHISINAU"
    assert locality.fold("Дурлешты") == "DURLESTI"
    assert locality.fold("Сынжера") == "SINGERA"

    # Bundled uat1_bounds.json fallback for districtless / dist==loc / suburb cases
    assert locality._uat1_local_territory(None, locality.fold("Bubuieci")) is not None
    assert locality._uat1_local_territory(None, locality.fold("Suruceni")) is not None
    assert locality._uat1_local_territory(locality.fold("Dumbrava"), locality.fold("Dumbrava")) is not None
    assert locality._uat1_local_territory(locality.fold("Colonița"), locality.fold("Colonița")) is not None
    assert locality._uat1_local_territory("CHISINAU", locality.fold("Sângera")) is not None

    # clean_data Uat1Index with â/î and Carpatics dist==loc
    idx = clean_data.load_uat1_index()
    assert idx is not None
    assert idx.match_entries("okeyimobil", "Chișinău", "Sângera")
    assert idx.match_entries("carpatics", "Dumbrava", "Dumbrava")
    assert idx.match_entries("carpatics", "Colonița", "Colonița")
    assert idx.match_entries("casamare", None, "Bubuieci")


def test_marking_yellow_lshape_and_pale_green_fallback() -> None:
    # 1. Drone photo (non-cadastre) with bright yellow rectangular polygon outline
    drone = np.full((600, 800, 3), (55, 75, 50), dtype=np.uint8)  # dark green ground
    cv2.rectangle(drone, (220, 180), (480, 380), (0, 235, 250), 5)  # BGR vivid yellow outline
    assert not marking.is_cadastre_map(drone)
    cands = marking.find_markings(drone)
    assert any(c["colour"] == "yellow" and c["kind"] == "outline" for c in cands), cands

    # 2. L-shaped red outline on non-cadastre photo (solidity ~0.72) should be kept & stay concave
    limg = np.full((600, 800, 3), (60, 70, 60), dtype=np.uint8)
    l_pts = np.array([[200, 150], [320, 150], [320, 290], [460, 290], [460, 410], [200, 410]], np.int32)
    cv2.polylines(limg, [l_pts], True, (0, 0, 250), 5)
    lcands = marking.find_markings(limg)
    red_l = [c for c in lcands if c["colour"] == "red"]
    assert red_l, lcands
    # True L-shape area is ~46800, convex hull area is ~67600 -> polygon must NOT be flattened to hull
    assert red_l[0]["poly"].area < 55000, red_l[0]["poly"].area

    # 3. Pale-green parcel fill must NOT be suppressed when a vivid blue UI button is present
    ui_img = np.full((600, 800, 3), (50, 60, 50), dtype=np.uint8)
    cv2.rectangle(ui_img, (20, 20), (140, 80), (240, 80, 20), -1)  # vivid blue UI button
    # Pale-green translucent fill (BGR -> HSV hue ~60, S ~90, V ~190)
    cv2.rectangle(ui_img, (320, 220), (500, 360), (120, 195, 120), -1)

    # 4. On a cadastre map, teal-green building outlines (hue ~78) must NOT fuse with a
    #    lime-green parcel highlight (hue ~60) or produce false building candidates.
    cad = np.full((600, 800, 3), (70, 75, 70), dtype=np.uint8)
    # Draw thin e-Cadastru yellow parcel grid so is_cadastre_map(cad) is True
    for x in range(60, 760, 90):
        cv2.line(cad, (x, 20), (x, 580), (0, 235, 240), 1)
    for y in range(60, 560, 90):
        cv2.line(cad, (20, y), (780, y), (0, 235, 240), 1)
    assert marking.is_cadastre_map(cad)
    # Lime-green seller selection outline (HSV ~60, 255, 220 -> BGR 0, 220, 0)
    cv2.rectangle(cad, (240, 200), (420, 380), (0, 220, 0), 3)
    # Adjacent teal-green e-Cadastru building outline touching right edge (HSV ~78 -> BGR 135, 210, 0)
    cv2.rectangle(cad, (422, 260), (540, 360), (135, 210, 0), 3)
    cad_cands = marking.find_markings(cad)
    green_cands = [c for c in cad_cands if c["colour"] == "green"]
    assert len(green_cands) == 1, green_cands
    assert green_cands[0]["poly"].bounds[2] <= 430, green_cands[0]["poly"].bounds
    ucands = marking.find_markings(ui_img)
    colours = {c["colour"] for c in ucands}
    assert "blue" in colours and "pale-green" in colours, ucands


def test_oblique_drone_topdown_candidate() -> None:
    # Plain ground photo with 35% blue sky -> rejected
    ground = np.full((500, 800, 3), (60, 80, 60), dtype=np.uint8)
    ground[:180, :] = (230, 160, 60)  # BGR sky blue covering top > 20%
    assert not satmatch.is_topdown_candidate(ground)

    # Oblique drone photo with ~30% sky in top band (only top 20% strip inspected: make 35% of top strip sky)
    # AND a vivid yellow polygon outline -> accepted!
    oblique = np.full((500, 800, 3), (60, 80, 60), dtype=np.uint8)
    oblique[:35, :] = (230, 160, 60)  # 35/100 = 35% of top fifth is sky
    cv2.rectangle(oblique, (220, 200), (500, 380), (0, 235, 250), 5)
    assert satmatch.is_topdown_candidate(oblique)


def test_dedup_phones_and_portal_links() -> None:
    assert deduplicate.extract_md_phones("Detalii +373 61 265 395 / 079-123-456") == {
        "61265395",
        "79123456",
    }
    assert deduplicate.extract_md_phones("Cod cadastral 0121122328") == set()
    links = deduplicate.extract_desc_portal_links(
        "Vezi și https://999.md/ro/106154191 sau https://okeyimobil.md/properties/339 "
        "https://www.realist.md/teren-cojusna-cp3485271/"
    )
    assert links["999"] == "106154191"
    assert links["okeyimobil"] == "339"
    assert links["realist"] == "3485271"


def test_parsers_okeyimobil_and_area_priority() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        p = Path(tmp) / "339.json"
        p.write_text(
            json.dumps(
                {
                    "id": 339,
                    "deal": "sale",
                    "property_type": "land_plots",
                    "title": "Teren Vânzare, Sângera, 118 ari",
                    "ari": 118,
                    "price": 130000,
                    "location": {"name": "Alte", "region": {"name": "Suburbii"}},
                    "address": "Î.P. Zarea",
                    "gallery": {"large": ["https://example.com/1.jpg"]},
                }
            ),
            encoding="utf-8",
        )
        rec = portal_okeyimobil.parse_detail_file(p)
        assert rec is not None
        assert rec["commune"] == "Sângera"
        assert rec["district"] == "Chișinău"

        # Realist HTML with house 120 m² and land 6 ari should pick 600 m², not 120 m²
        rp = Path(tmp) / "realist.html"
        ld = {
            "@type": "RealEstateListing",
            "name": "Teren cu casă 120 m² și 6 ari, Cojușna",
            "description": "Casă 120 m² pe teren de 6 ari",
            "offers": {"price": 50000, "priceCurrency": "EUR"},
            "address": {"addressLocality": "Cojușna", "addressRegion": "Strășeni"},
        }
        rp.write_text(
            f'<script type="application/ld+json">{json.dumps(ld)}</script>',
            encoding="utf-8",
        )
        rrec = portal_realist.parse_detail_file(rp)
        assert rrec is not None
        assert rrec["area_m2"] == 600.0


def test_geocode_approx_extractors() -> None:
    assert "TRICOLORULUI" in geocode_approx.extract_street_candidates(
        "Durlești, str. Tricolorului 14, teren 5 ari"
    )
    assert "MUNCESTI" in geocode_approx.extract_street_candidates(
        "Teren amplasat pe șos. Muncești, prima linie"
    )
    assert "ALEXANDRU CEL BUN" in geocode_approx.extract_street_candidates(
        "Teren în Cimișlia, str. Alexandru cel Bun 127"
    )
    assert "IZVORAS" in geocode_approx.extract_coop_candidates(
        "Spre vânzare teren Î.P. Izvoraș, Dumbrava"
    )
    assert "ZAREA" in geocode_approx.extract_coop_candidates(
        'Lot pomicol Î.P. „Zarea”, Colonița'
    )
    assert "STRUGURAS" in geocode_approx.extract_coop_candidates(
        "Suruceni, strada I.P. Struguraș, 6 ari"
    )
    # Must NOT false-match "ipotecar" or Russian "строительство"
    assert geocode_approx.extract_coop_candidates("Posibil credit ipotecar, строительство дома") == []
    # Street stop-words & intersections
    cands_st = geocode_approx.extract_street_candidates("str. Ștefan cel Mare suprafață totală 6 ari")
    assert "STEFAN CEL MARE" in cands_st and not any("SUPRAFATA" in c for c in cands_st)
    cands_int = geocode_approx.extract_street_candidates("str. Poștei și str. Tudor Vladimirescu")
    assert "POSTEI" in cands_int and "TUDOR VLADIMIRESCU" in cands_int
    # District capitals & Chișinău sectors in Uat1Index
    idx = clean_data.load_uat1_index()
    assert idx.match_entries("999", "Hîncești", "Hîncești")
    assert idx.match_entries("proimobil", "Chișinău", "Ialoveni")
    assert idx.match_entries("okeyimobil", "Chișinău", "Buiucani")


def test_photo_dhash_resilience() -> None:
    rng = np.random.default_rng(42)
    base = np.zeros((300, 400, 3), dtype=np.uint8)
    # Create a structured gradient + parcel-like scene
    for y in range(300):
        base[y, :, 1] = int(40 + y * 0.6)
    cv2.rectangle(base, (40, 40), (200, 180), (180, 140, 90), -1)
    cv2.circle(base, (310, 210), 60, (60, 200, 220), -1)
    h1 = photo_hash.compute_dhash_from_bgr(base)
    assert h1 and len(h1) == 16

    # Re-encode as compressed JPEG + resize + add corner watermark (like portal re-upload)
    resized = cv2.resize(base, (640, 480))
    cv2.putText(resized, "PROIMOBIL", (480, 460), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (255, 255, 255), 2)
    ok, buf = cv2.imencode(".jpg", resized, [cv2.IMWRITE_JPEG_QUALITY, 65])
    assert ok
    h2 = photo_hash.compute_dhash_from_bytes(buf.tobytes())
    assert h2 and photo_hash.hamming_hex(h1, h2) <= 4
    assert photo_hash.has_dhash_match([h1], [h2])

    # Completely different random image must NOT match
    other = rng.integers(0, 255, size=(300, 400, 3), dtype=np.uint8)
    h3 = photo_hash.compute_dhash_from_bgr(other)
    assert h3 and not photo_hash.has_dhash_match([h1], [h3])


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
            print(f"PASS: {name}")
    print("ALL TESTS PASSED!")
