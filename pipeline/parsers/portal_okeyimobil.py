"""Parser for raw OkeyImobil.md land listing JSON files."""

from __future__ import annotations

from decimal import Decimal, InvalidOperation
import html as htmllib
import json
from pathlib import Path
import re
from typing import Any, Optional, Union

from pipeline.parsers.portal_999 import compute_content_hash

_TAG_RE = re.compile(r"<[^>]+>")


def _strip_html(raw: Optional[str]) -> Optional[str]:
    if not raw:
        return None
    text = htmllib.unescape(_TAG_RE.sub(" ", raw))
    text = re.sub(r"\s+", " ", text).strip()
    return text or None


def _to_float(value: Any) -> Optional[float]:
    if value is None or isinstance(value, bool):
        return None
    try:
        return float(str(value).strip().replace(" ", "").replace(",", "."))
    except ValueError:
        return None


def _to_decimal(value: Any) -> Optional[Decimal]:
    if value is None or isinstance(value, bool):
        return None
    try:
        d = Decimal(str(value).strip().replace(" ", "").replace(",", "."))
        return d if d > 0 else None
    except InvalidOperation:
        return None


def _parse_photos(data: dict[str, Any]) -> list[str]:
    out: list[str] = []
    seen: set[str] = set()
    gallery = data.get("gallery")
    if isinstance(gallery, dict):
        for key in ("large", "medium", "original", "thumb"):
            urls = gallery.get(key)
            if isinstance(urls, list) and urls:
                for u in urls:
                    if isinstance(u, str) and u.strip() and u.strip() not in seen:
                        seen.add(u.strip())
                        out.append(u.strip())
                break
    if not out:
        thumb = data.get("thumbnail")
        if isinstance(thumb, dict):
            u = thumb.get("large") or thumb.get("medium") or thumb.get("small")
            if isinstance(u, str) and u.strip():
                out.append(u.strip())
    return out


def parse_detail_file(path: Union[str, Path]) -> Optional[dict[str, Any]]:
    with open(path, "r", encoding="utf-8") as f:
        raw = json.load(f)

    data = raw.get("data") if isinstance(raw, dict) and isinstance(raw.get("data"), dict) else raw
    if not isinstance(data, dict):
        return None
    if str(data.get("deal") or "sale").lower() != "sale":
        return None
    if data.get("property_type") not in (None, "land_plots"):
        return None

    external_id = str(data.get("id") or "").strip()
    if not external_id:
        return None

    url = f"https://okeyimobil.md/properties/{external_id}"
    title = str(data.get("title") or "").strip() or None
    description = _strip_html(data.get("description"))
    photos = _parse_photos(data)

    ari_val = _to_float(data.get("ari"))
    if ari_val is None:
        ari_val = _to_float(data.get("total_area"))
    area_m2 = round(ari_val * 100.0, 2) if ari_val is not None and ari_val > 0 else None
    area_original = f"{ari_val:g} ari" if area_m2 is not None else None

    price = _to_decimal(data.get("price"))
    currency = "EUR"

    loc = data.get("location") if isinstance(data.get("location"), dict) else {}
    raw_loc = str(loc.get("name") or "").strip()
    if raw_loc.lower() in ("", "alte", "altele", "other", "другие"):
        raw_loc = ""
    if not raw_loc and title:
        # e.g. "Teren Vânzare, Sângera, 118 ari" -> "Sângera"
        parts_t = [p.strip() for p in title.split(",") if p.strip()]
        if len(parts_t) >= 2 and not re.search(r"\d", parts_t[1]):
            raw_loc = parts_t[1]
    if not raw_loc:
        raw_loc = str(data.get("address") or "").strip()
    commune = raw_loc or None
    region = loc.get("region") if isinstance(loc.get("region"), dict) else {}
    district = str(region.get("name") or "").strip() or None
    if district and district.lower() == "suburbii":
        district = "Chișinău"
    locality = str(data.get("address") or commune or "").strip() or None

    content_hash = compute_content_hash(
        title=title,
        description=description,
        photos=photos,
        area_m2=area_m2,
        district=district,
        commune=commune,
        lat=None,
        lon=None,
        pin_zoom=None,
    )

    return {
        "portal": "okeyimobil",
        "external_id": external_id,
        "url": url,
        "title": title,
        "description": description,
        "photos": photos,
        "area_m2": area_m2,
        "area_original": area_original,
        "price": price,
        "currency": currency,
        "lat": None,
        "lon": None,
        "pin_zoom": None,
        "approx_radius_m": None,
        "district": district,
        "commune": commune,
        "locality": locality,
        "content_hash": content_hash,
        "external_links": {},
    }


def parse_snapshot(snapshot_dir: Union[str, Path]) -> list[dict[str, Any]]:
    details_dir = Path(snapshot_dir) / "okeyimobil" / "details"
    if not details_dir.is_dir():
        return []
    records: list[dict[str, Any]] = []
    seen: set[str] = set()
    for path in sorted(details_dir.glob("*.json")):
        if path.name.endswith(".meta.json"):
            continue
        rec = parse_detail_file(path)
        if rec and rec["external_id"] not in seen:
            seen.add(rec["external_id"])
            records.append(rec)
    return records
