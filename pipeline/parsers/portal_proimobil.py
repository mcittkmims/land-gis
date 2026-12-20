"""Parser for Proimobil.md raw detail JSON snapshots."""

from __future__ import annotations

import html
import json
import math
import re
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from pathlib import Path
from typing import Any, Optional, Union

from pipeline.parsers.portal_999 import compute_content_hash

_CURRENCY_MAP = {
    "€": "EUR",
    "EUR": "EUR",
    "$": "USD",
    "USD": "USD",
    "MDL": "MDL",
    "LEI": "MDL",
}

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
_URL_999_RE = re.compile(r"999\.md/(?:ro|ru)/(\d+)")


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
    i18n = data.get("i18n") if isinstance(data.get("i18n"), dict) else {}
    ro = i18n.get("ro") if isinstance(i18n.get("ro"), dict) else {}
    ru = i18n.get("ru") if isinstance(i18n.get("ru"), dict) else {}
    slug = _clean_str(ro.get("url")) or _clean_str(ru.get("url"))
    if slug:
        return f"https://proimobil.md/terenuri-in-chisinau/{slug.strip('/')}"
    return f"https://proimobil.md/terenuri/{external_id}"


def _parse_area(raw: Any) -> tuple[Optional[float], Optional[str], Optional[Union[int, float]]]:
    """Convert Proimobil surface to m².

    Proimobil hardcodes ``surface.units = "m2"`` on land ads even though
    ``surface.value`` is always expressed in ari.
    """
    if not isinstance(raw, dict):
        return None, None, None
    val = raw.get("value")
    if not _is_number(val) or val <= 0:
        return None, None, None
    return float(val) * 100.0, f"{val:g} ari", val


def _parse_title(
    data: dict[str, Any],
    area_val: Optional[Union[int, float]],
    region_name: Optional[str],
) -> Optional[str]:
    nine = data.get("999") if isinstance(data.get("999"), dict) else {}
    nine_title = _clean_str(nine.get("title"))
    if nine_title and not nine_title.lower().startswith("http"):
        return nine_title

    i18n = data.get("i18n") if isinstance(data.get("i18n"), dict) else {}
    ro = i18n.get("ro") if isinstance(i18n.get("ro"), dict) else {}
    meta = ro.get("meta") if isinstance(ro.get("meta"), dict) else {}
    meta_title = _clean_str(meta.get("title"))
    if meta_title:
        return meta_title

    if area_val is not None and region_name:
        return f"Teren {area_val:g} ari, {region_name}"
    if area_val is not None:
        return f"Teren {area_val:g} ari"
    if region_name:
        return f"Teren, {region_name}"
    return None


def _parse_description(data: dict[str, Any]) -> Optional[str]:
    nine = data.get("999") if isinstance(data.get("999"), dict) else {}
    nine_desc = _clean_str(nine.get("description"))
    if nine_desc:
        return nine_desc

    i18n = data.get("i18n") if isinstance(data.get("i18n"), dict) else {}
    ro = i18n.get("ro") if isinstance(i18n.get("ro"), dict) else {}
    ru = i18n.get("ru") if isinstance(i18n.get("ru"), dict) else {}
    return _strip_html(ro.get("description")) or _strip_html(ru.get("description"))


def _parse_photos(data: dict[str, Any]) -> list[str]:
    assets = data.get("assets") if isinstance(data.get("assets"), dict) else {}
    photos: list[str] = []
    seen: set[str] = set()

    def _add(url: Any) -> None:
        cleaned = _clean_str(url)
        if not cleaned or not _is_http_url(cleaned) or cleaned in seen:
            return
        seen.add(cleaned)
        photos.append(cleaned)

    image = assets.get("image")
    if isinstance(image, dict):
        for size in ("lg", "md", "sm"):
            candidate = image.get(size)
            if _is_http_url(candidate):
                _add(candidate)
                break

    gallery = assets.get("gallery")
    if isinstance(gallery, dict):
        selected: Optional[list[Any]] = None
        for size in ("lg", "md", "sm"):
            items = gallery.get(size)
            if isinstance(items, list) and any(_is_http_url(u) for u in items):
                selected = items
                break
        if selected:
            for item in selected:
                _add(item)

    return photos


def _parse_price(data: dict[str, Any]) -> tuple[Optional[Decimal], Optional[str]]:
    if data.get("hidePrice") is True:
        return None, None
    raw = data.get("price")
    if not isinstance(raw, dict):
        return None, None
    amount = raw.get("amount")
    raw_curr = _clean_str(raw.get("currency"))
    if not raw_curr or not _is_number(amount) or amount <= 0:
        return None, None
    currency = _CURRENCY_MAP.get(raw_curr) or _CURRENCY_MAP.get(raw_curr.upper())
    if currency is None:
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
    lat: Any = data.get("lat")
    lon: Any = data.get("lon")
    if lat is None or lon is None:
        geo = data.get("geo") if isinstance(data.get("geo"), dict) else {}
        if lat is None:
            lat = geo.get("lat")
        if lon is None:
            lon = geo.get("lon") if geo.get("lon") is not None else geo.get("lng")
    if not (_is_number(lat) and _is_number(lon)):
        return None, None, None, None
    lat_f = float(lat)
    lon_f = float(lon)
    if not (_MIN_LAT <= lat_f <= _MAX_LAT and _MIN_LON <= lon_f <= _MAX_LON):
        return None, None, None, None
    return lat_f, lon_f, None, 500


def _embedded_ro_name(embedded: dict[str, Any], key: str) -> Optional[str]:
    obj = embedded.get(key)
    if not isinstance(obj, dict):
        return None
    i18n = obj.get("i18n")
    if not isinstance(i18n, dict):
        return None
    ro = i18n.get("ro")
    if not isinstance(ro, dict):
        return None
    return _clean_str(ro.get("name"))


def _parse_location(
    data: dict[str, Any],
) -> tuple[Optional[str], Optional[str], Optional[str], Optional[str]]:
    embedded = data.get("_embedded") if isinstance(data.get("_embedded"), dict) else {}
    city_name = _embedded_ro_name(embedded, "city")
    region_name = _embedded_ro_name(embedded, "region")

    i18n = data.get("i18n") if isinstance(data.get("i18n"), dict) else {}
    ro = i18n.get("ro") if isinstance(i18n.get("ro"), dict) else {}
    address = _clean_str(ro.get("address"))

    if city_name == "Suburbie":
        district: Optional[str] = "Chișinău"
        commune: Optional[str] = region_name
    else:
        district = city_name
        commune = region_name

    parts: list[str] = []
    seen: set[str] = set()
    for part in (district, commune, address):
        if part and part not in seen:
            seen.add(part)
            parts.append(part)
    locality = ", ".join(parts) if parts else None
    return district, commune, locality, region_name


def _parse_external_links(data: dict[str, Any]) -> dict[str, str]:
    nine = data.get("999")
    if not isinstance(nine, dict):
        return {}
    nine_id = nine.get("id")
    if nine_id is not None:
        cleaned_id = str(nine_id).strip()
        if cleaned_id:
            return {"999": cleaned_id}
    match = _URL_999_RE.search(str(nine.get("title") or ""))
    if match:
        return {"999": match.group(1)}
    return {}


def parse_detail_file(path: Union[str, Path]) -> Optional[dict[str, Any]]:
    """Parse a single Proimobil.md detail JSON file into a normalized listing dict."""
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

    area_m2, area_original, area_val = _parse_area(data.get("surface"))
    district, commune, locality, region_name = _parse_location(data)
    title = _parse_title(data, area_val, region_name)
    description = _parse_description(data)
    photos = _parse_photos(data)
    price, currency = _parse_price(data)
    lat, lon, pin_zoom, approx_radius_m = _parse_coords(data)
    url = _parse_url(data, external_id)
    external_links = _parse_external_links(data)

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
        "portal": "proimobil",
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
    """Parse all Proimobil.md detail JSON files in a snapshot directory.

    Excludes ``*.meta.json`` files and deduplicates by ``external_id``.
    """
    details_dir = Path(snapshot_dir) / "proimobil" / "details"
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
