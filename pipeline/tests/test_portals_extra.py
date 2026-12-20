"""Tests for Proimobil and CasaMare detail JSON parsers."""

from __future__ import annotations

import json
from decimal import Decimal
from pathlib import Path

from pipeline.parsers import portal_casamare, portal_proimobil

SNAPSHOT_DIR = Path(
    "/Users/avremere/Documents/teza/land_data/data/raw/2026-12-19/221345-736292-c30dc2"
)

EXPECTED_KEYS = {
    "portal",
    "external_id",
    "url",
    "title",
    "description",
    "photos",
    "area_m2",
    "area_original",
    "price",
    "currency",
    "lat",
    "lon",
    "pin_zoom",
    "approx_radius_m",
    "district",
    "commune",
    "locality",
    "content_hash",
    "external_links",
}


def _write_json(path: Path, payload: dict) -> Path:
    path.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    return path


def test_proimobil_real_snapshot() -> None:
    records = portal_proimobil.parse_snapshot(SNAPSHOT_DIR)
    assert len(records) == 379

    by_id = {r["external_id"]: r for r in records}
    assert len(by_id) == 379

    sample = by_id["e984b7ef-2987-4455-948e-9bafcb3f6b9b"]
    assert sample["area_m2"] == 10900.0
    assert sample["area_original"] == "109 ari"
    assert sample["price"] == Decimal("6300.00")
    assert sample["currency"] == "EUR"
    assert sample["district"] == "Chișinău"
    assert sample["commune"] == "Ghidighici"
    assert sample["external_links"] == {"999": "105933479"}
    assert sample["url"] == (
        "https://proimobil.md/terenuri-in-chisinau/"
        "vinzare-suburbie-ghidighici-victoriei-e984b"
    )
    assert len(sample["photos"]) >= 1
    assert all(p.startswith("https://images.proimobil.md/") for p in sample["photos"])

    with_999 = [r for r in records if r["external_links"].get("999")]
    assert len(with_999) > 300

    for rec in records:
        assert set(rec.keys()) == EXPECTED_KEYS
        assert rec["portal"] == "proimobil"
        if rec["price"] is not None:
            assert rec["currency"] == "EUR"
        if rec["description"]:
            assert "<p>" not in rec["description"].lower()
            assert "<span" not in rec["description"].lower()
        assert len(rec["photos"]) == len(set(rec["photos"]))


def test_casamare_real_snapshot() -> None:
    records = portal_casamare.parse_snapshot(SNAPSHOT_DIR)
    assert len(records) == 172

    by_id = {r["external_id"]: r for r in records}
    assert len(by_id) == 172

    # 4700 m² marked with areaUnit == "ar" -> "47 ari"
    sample_47 = next(
        r for r in records if r["area_m2"] == 4700.0 and r["area_original"] == "47 ari"
    )
    assert sample_47["photos"]
    assert all(p.endswith(".jpg") for p in sample_47["photos"])

    # Verify areaSqm == 0 files map to (None, None)
    zero_count = 0
    for path in (SNAPSHOT_DIR / "casamare" / "details").glob("*.json"):
        if path.name.endswith(".meta.json"):
            continue
        raw = json.loads(path.read_text(encoding="utf-8"))
        if raw.get("areaSqm") == 0:
            zero_count += 1
            rec = by_id[str(raw["id"]).strip()]
            assert rec["area_m2"] is None
            assert rec["area_original"] is None
    assert zero_count > 0

    valid_pins = [
        r for r in records if r["lat"] is not None and r["lon"] is not None
    ]
    # Note: 2 of 172 Dec 19 ads (5b810f12ebe3af2946a5fd93, b05046fb31ef72bbbb922855)
    # have empty `geo: {}` in the raw snapshot.
    assert len(valid_pins) == 170
    for r in valid_pins:
        assert 45.0 <= r["lat"] <= 49.0
        assert 26.0 <= r["lon"] <= 31.0
        assert r["pin_zoom"] is None
        assert r["approx_radius_m"] == 500

    # At least some photos prefer JPEG fallback over webp
    all_photos = [p for r in records for p in r["photos"]]
    assert any(p.endswith(".jpg") for p in all_photos)

    for rec in records:
        assert set(rec.keys()) == EXPECTED_KEYS
        assert rec["portal"] == "casamare"
        assert rec["external_links"] == {}
        if rec["description"]:
            assert "<p>" not in rec["description"].lower()
            assert "<span" not in rec["description"].lower()
            assert "<h3>" not in rec["description"].lower()
        assert len(rec["photos"]) == len(set(rec["photos"]))


def test_proimobil_edge_cases(tmp_path: Path) -> None:
    path = _write_json(
        tmp_path / "edge.json",
        {
            "id": "abc-123",
            "hidePrice": True,
            "price": {"amount": 50000, "currency": "€"},
            "surface": {"value": 10.5, "units": "m2"},
            "999": {
                "id": "",
                "title": "https://999.md/ro/103804183",
                "description": "",
            },
            "i18n": {
                "ro": {
                    "url": "",
                    "address": "Str. Păcii",
                    "description": "<p>Teren&nbsp;<span>frumos &amp; verde</span><br>10.5 ari</p>",
                    "meta": {"title": ""},
                },
                "ru": {"url": ""},
            },
            "_embedded": {
                "city": {"i18n": {"ro": {"name": "Suburbie"}}},
                "region": {"i18n": {"ro": {"name": "Băcioi"}}},
            },
            "assets": {
                "image": {
                    "sm": "https://images.proimobil.md/sm.jpg",
                    "md": "https://images.proimobil.md/md.jpg",
                },
                "gallery": {
                    "lg": [
                        "https://images.proimobil.md/md.jpg",
                        "https://images.proimobil.md/g1.jpg",
                        "not-a-url",
                    ]
                },
            },
        },
    )

    rec = portal_proimobil.parse_detail_file(path)
    assert rec is not None
    assert rec["url"] == "https://proimobil.md/terenuri/abc-123"
    assert rec["price"] is None
    assert rec["currency"] is None
    assert rec["area_m2"] == 1050.0
    assert rec["area_original"] == "10.5 ari"
    assert rec["title"] == "Teren 10.5 ari, Băcioi"
    assert rec["description"] == "Teren frumos & verde 10.5 ari"
    assert rec["district"] == "Chișinău"
    assert rec["commune"] == "Băcioi"
    assert rec["locality"] == "Chișinău, Băcioi, Str. Păcii"
    assert rec["external_links"] == {"999": "103804183"}
    assert rec["photos"] == [
        "https://images.proimobil.md/md.jpg",
        "https://images.proimobil.md/g1.jpg",
    ]
    assert rec["lat"] is None
    assert rec["lon"] is None


def test_casamare_edge_cases(tmp_path: Path) -> None:
    path = _write_json(
        tmp_path / "edge.json",
        {
            "id": "cm-999",
            "slug": "",
            "publicTitle": "",
            "title": "",
            "publicTitleRu": "Участок",
            "description": "<p>Teren &amp; livadă &quot;Eco&quot;</p>",
            "price": {"amount": 250000, "currency": "MDL"},
            "areaSqm": 1200,
            "areaUnit": None,
            "location": {
                "geo": {"lat": 40.0, "lng": 20.0},
                "city": "Orhei",
                "address": "-",
            },
            "photos": [
                {"webp": "https://media.casamare.md/a.webp"},
                {
                    "webp": "https://media.casamare.md/b.webp",
                    "fallback": "https://media.casamare.md/b.jpg",
                },
                {"fallback": "https://media.casamare.md/b.jpg"},
            ],
        },
    )

    rec = portal_casamare.parse_detail_file(path)
    assert rec is not None
    assert rec["url"] == "https://casamare.md/cm-999/"
    assert rec["title"] == "Участок"
    assert rec["description"] == 'Teren & livadă "Eco"'
    assert rec["price"] == Decimal("250000.00")
    assert rec["currency"] == "MDL"
    assert rec["area_m2"] == 1200.0
    assert rec["area_original"] == "1200 m²"
    assert rec["lat"] is None
    assert rec["lon"] is None
    assert rec["pin_zoom"] is None
    assert rec["approx_radius_m"] is None
    assert rec["district"] is None
    assert rec["commune"] == "Orhei"
    assert rec["locality"] == "Orhei"
    assert rec["photos"] == [
        "https://media.casamare.md/a.webp",
        "https://media.casamare.md/b.jpg",
    ]
    assert rec["external_links"] == {}
