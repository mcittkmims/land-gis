"""Parser for CasaMare.md raw detail JSON snapshots."""

from __future__ import annotations

import html
import json
import math
import re
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from pathlib import Path
from typing import Any, Optional, Union

from pipeline.clean_data import repair_casamare_tiny_area
from pipeline.parsers.portal_999 import compute_content_hash

_ALLOWED_CURRENCIES = {"EUR", "MDL", "USD"}

_MIN_LAT = 45.0
_MAX_LAT = 49.0
_MIN_LON = 26.0
_MAX_LON = 31.0

_BLOCK_TAG_RE = re.compile(
    r"</?(?:p|div|br|li|ul|ol|h[1-6]|tr|td|th|blockquote)\b[^>]*>",
    re.IGNORECASE,
)
_TAG_RE = re.compile(r"<[^>]+>")
_WS_RE = re.compile(r"\s+")


def _is_number(value: Any) -> bool:
    return (
        isinstance(value, (int, float))
        and not isinstance(value, bool)
        and math.isfinite(value)
    )


def _clean_str(value: Any) -> Optional[str]:
    if not isinstance(value, str):
        return None
    stripped = value.strip()
    return stripped or None


def _is_http_url(value: Any) -> bool:
    cleaned = _clean_str(value)
    return bool(cleaned and cleaned.lower().startswith(("http://", "https://")))


def _strip_html(raw: Any) -> Optional[str]:
    text = _clean_str(raw)
    if not text:
        return None
    text = _BLOCK_TAG_RE.sub(" ", text)
    text = _TAG_RE.sub("", text)
    text = html.unescape(text)
    text = text.replace("\xa0", " ").replace("\u200b", "")
    text = _WS_RE.sub(" ", text).strip()
    return text or None


def _parse_url(data: dict[str, Any], external_id: str) -> str:
    slug = _clean_str(data.get("slug"))
    if slug:
        return f"https://casamare.md/{slug.strip('/')}/"
    return f"https://casamare.md/{external_id}/"


def _parse_title(data: dict[str, Any]) -> Optional[str]:
    return (
        _clean_str(data.get("publicTitle"))
        or _clean_str(data.get("title"))
        or _clean_str(data.get("publicTitleRu"))
    )


def _parse_description(data: dict[str, Any]) -> Optional[str]:
    return _strip_html(data.get("description")) or _strip_html(data.get("descriptionRu"))


def _parse_photos(data: dict[str, Any]) -> list[str]:
    raw = data.get("photos")
    if not isinstance(raw, list):
        return []
    photos: list[str] = []
    seen: set[str] = set()
    for item in raw:
        if not isinstance(item, dict):
            continue
        candidate = None
        for key in ("fallback", "webp"):
            val = _clean_str(item.get(key))
            if val and _is_http_url(val):
                candidate = val
                break
        if candidate and candidate not in seen:
            seen.add(candidate)
            photos.append(candidate)
    return photos


def _parse_area(
    data: dict[str, Any],
    title: Optional[str] = None,
    description: Optional[str] = None,
) -> tuple[Optional[float], Optional[str]]:
    area_sqm = data.get("areaSqm")
    if not _is_number(area_sqm) or area_sqm <= 0:
        return None, None
    area_m2 = float(area_sqm)
    if area_m2 < 50.0:
        return repair_casamare_tiny_area(area_m2, title, description)
    if data.get("areaUnit") == "ar":
        return area_m2, f"{area_sqm / 100.0:g} ari"
    return area_m2, f"{area_sqm:g} m²"


def _parse_price(data: dict[str, Any]) -> tuple[Optional[Decimal], Optional[str]]:
    raw = data.get("price")
    if not isinstance(raw, dict):
        return None, None
    amount = raw.get("amount")
    raw_curr = _clean_str(raw.get("currency"))
    if not raw_curr or not _is_number(amount) or amount <= 0:
        return None, None
    currency = raw_curr.upper()
    if currency not in _ALLOWED_CURRENCIES:
        return None, None
    try:
        dec = Decimal(str(amount)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    except (InvalidOperation, ValueError):
        return None, None
    if dec <= 0:
        return None, None
    return dec, currency


def _parse_coords(
    data: dict[str, Any],
) -> tuple[Optional[float], Optional[float], Optional[int], Optional[int]]:
    loc = data.get("location") if isinstance(data.get("location"), dict) else {}
    geo = loc.get("geo") if isinstance(loc.get("geo"), dict) else {}
    lat = geo.get("lat")
    lon = geo.get("lng")
    if not (_is_number(lat) and _is_number(lon)):
        return None, None, None, None
    lat_f = float(lat)
    lon_f = float(lon)
    if not (_MIN_LAT <= lat_f <= _MAX_LAT and _MIN_LON <= lon_f <= _MAX_LON):
        return None, None, None, None
    return lat_f, lon_f, None, 500


def _parse_location(
    data: dict[str, Any],
) -> tuple[Optional[str], Optional[str], Optional[str]]:
    loc = data.get("location") if isinstance(data.get("location"), dict) else {}
    commune = _clean_str(loc.get("city"))
    address = _clean_str(loc.get("address"))
    if address == "-":
        address = None

    parts: list[str] = []
    seen: set[str] = set()
    for part in (commune, address):
        if part and part not in seen:
            seen.add(part)
            parts.append(part)
    locality = ", ".join(parts) if parts else None
    return None, commune, locality


def parse_detail_file(path: Union[str, Path]) -> Optional[dict[str, Any]]:
    """Parse a single CasaMare.md detail JSON file into a normalized listing dict."""
    with open(path, "r", encoding="utf-8") as f:
        data = json.load(f)

    if not isinstance(data, dict):
        return None
    raw_id = data.get("id")
    if raw_id is None:
        return None
    external_id = str(raw_id).strip()
    if not external_id:
        return None

    title = _parse_title(data)
    description = _parse_description(data)
    photos = _parse_photos(data)
    area_m2, area_original = _parse_area(data, title, description)
    price, currency = _parse_price(data)
    lat, lon, pin_zoom, approx_radius_m = _parse_coords(data)
    district, commune, locality = _parse_location(data)
    url = _parse_url(data, external_id)
    external_links: dict[str, str] = {}

    content_hash = compute_content_hash(
        title=title,
        description=description,
        photos=photos,
        area_m2=area_m2,
        district=district,
        commune=commune,
        lat=lat,
        lon=lon,
        pin_zoom=pin_zoom,
    )

    return {
        "portal": "casamare",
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
        "pin_zoom": pin_zoom,
        "approx_radius_m": approx_radius_m,
        "district": district,
        "commune": commune,
        "locality": locality,
        "content_hash": content_hash,
        "external_links": external_links,
    }


def parse_snapshot(snapshot_dir: Union[str, Path]) -> list[dict[str, Any]]:
    """Parse all CasaMare.md detail JSON files in a snapshot directory.

    Excludes ``*.meta.json`` files and deduplicates by ``external_id``.
    """
    details_dir = Path(snapshot_dir) / "casamare" / "details"
    if not details_dir.is_dir():
        return []

    records: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    for path in sorted(details_dir.glob("*.json")):
        if path.name.endswith(".meta.json"):
            continue
        parsed = parse_detail_file(path)
        if parsed is None:
            continue
        ext_id = parsed["external_id"]
        if ext_id in seen_ids:
            continue
        seen_ids.add(ext_id)
        records.append(parsed)
    return records
