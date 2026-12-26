"""Parser for raw AccesImobil.md land listing HTML (Inertia.js data-page JSON)."""

from __future__ import annotations

from decimal import Decimal, InvalidOperation
import html as htmllib
import json
from pathlib import Path
import re
from typing import Any, Optional, Union

from pipeline.clean_data import extract_area_from_text
from pipeline.parsers.portal_999 import compute_content_hash

_TAG_RE = re.compile(r"<[^>]+>")
_AREA_RE = re.compile(r"(\d+(?:[.,]\d+)?)\s*(ha|hectar\w*|ari|ar|sot\w*|m2|m²)", re.I)


def _strip_html(raw: Optional[str]) -> Optional[str]:
    if not raw:
        return None
    text = htmllib.unescape(_TAG_RE.sub(" ", raw))
    text = re.sub(r"\s+", " ", text).strip()
    return text or None


def _parse_area(text: str) -> tuple[Optional[float], Optional[str]]:
    m = _AREA_RE.search(text or "")
    if not m:
        return None, None
    try:
        val = float(m.group(1).replace(",", "."))
    except ValueError:
        return None, None
    if val <= 0:
        return None, None
    unit = m.group(2).lower()
    if unit.startswith("ha") or unit.startswith("hect"):
        return round(val * 10000.0, 2), m.group(0).strip()
    if unit.startswith("ar") or unit.startswith("sot"):
        return round(val * 100.0, 2), m.group(0).strip()
    return round(val, 2), m.group(0).strip()


def _to_decimal(value: Any) -> Optional[Decimal]:
    if value is None or isinstance(value, bool):
        return None
    try:
        d = Decimal(str(value).strip().replace(" ", "").replace(",", "."))
        return d if d > 0 else None
    except InvalidOperation:
        return None


def parse_detail_file(path: Union[str, Path]) -> Optional[dict[str, Any]]:
    raw = Path(path).read_text(encoding="utf-8", errors="replace")
    m = re.search(r'data-page="([^"]+)"', raw)
    if not m:
        return None
    try:
        dp = json.loads(htmllib.unescape(m.group(1)))
    except ValueError:
        return None

    props = dp.get("props") or {}
    re_wrap = props.get("realEstate") or {}
    data = re_wrap.get("data") if isinstance(re_wrap, dict) else None
    if not isinstance(data, dict):
        return None

    external_id = str(data.get("crm_id") or data.get("id") or "").strip()
    if not external_id:
        return None

    rel_url = str(dp.get("url") or "").strip()
    url = (
        f"https://accesimobil.md{rel_url}"
        if rel_url.startswith("/")
        else f"https://accesimobil.md/terenuri-vanzare/{external_id}"
    )

    title = str(data.get("full_title") or data.get("title") or "").strip() or None
    description = _strip_html(data.get("desc"))

    photos: list[str] = []
    seen: set[str] = set()
    for img in data.get("images") or []:
        u = (img.get("large") or img.get("medium") or img.get("small")) if isinstance(img, dict) else None
        if isinstance(u, str) and u.strip() and u.strip() not in seen:
            seen.add(u.strip())
            photos.append(u.strip())
    poster = data.get("poster")
    if not photos and isinstance(poster, str) and poster.strip():
        photos.append(poster.strip())

    commune = None
    area_m2: Optional[float] = None
    area_original: Optional[str] = None
    for prop in data.get("props") or []:
        if not isinstance(prop, dict):
            continue
        pname = str(prop.get("name") or "").lower()
        ptext = str(prop.get("text") or "").strip()
        if "loca" in pname and ptext:
            commune = ptext
        elif ("teren" in pname or "supraf" in pname) and ptext and area_m2 is None:
            area_m2, area_original = _parse_area(ptext)
    if area_m2 is None:
        area_m2, area_original = extract_area_from_text(title, description)
    if area_m2 is None:
        area_m2, area_original = _parse_area(f"{title or ''} {description or ''}")

    price = _to_decimal(data.get("price"))
    currency = "EUR"

    lat: Optional[float] = None
    lon: Optional[float] = None
    loc = data.get("location")
    if isinstance(loc, list) and len(loc) == 2:
        try:
            la, lo = float(loc[0]), float(loc[1])
            if 45.0 <= la <= 49.0 and 26.0 <= lo <= 31.0:
                lat, lon = la, lo
        except (TypeError, ValueError):
            pass
    approx_radius_m = 500 if (lat is not None and lon is not None) else None

    street_title = str(data.get("title") or "").strip()
    locality = street_title or commune

    content_hash = compute_content_hash(
        title=title,
        description=description,
        photos=photos,
        area_m2=area_m2,
        district=None,
        commune=commune,
        lat=lat,
        lon=lon,
        pin_zoom=None,
    )

    return {
        "portal": "accesimobil",
        "external_id": external_id,
        "url": url,
        "title": title,
        "description": description,
        "photos": photos,
        "area_m2": area_m2,
        "area_original": area_original,
        "price": price,
        "currency": currency,
        "lat": lat,
        "lon": lon,
        "pin_zoom": None,
        "approx_radius_m": approx_radius_m,
        "district": None,
        "commune": commune,
        "locality": locality,
        "content_hash": content_hash,
        "external_links": {},
    }


def parse_snapshot(snapshot_dir: Union[str, Path]) -> list[dict[str, Any]]:
    details_dir = Path(snapshot_dir) / "accesimobil" / "details"
    if not details_dir.is_dir():
        return []
    records: list[dict[str, Any]] = []
    seen: set[str] = set()
    for path in sorted(details_dir.glob("*.html")):
        rec = parse_detail_file(path)
        if rec and rec["external_id"] not in seen:
            seen.add(rec["external_id"])
            records.append(rec)
    return records
