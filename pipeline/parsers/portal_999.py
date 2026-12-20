"""Parser for 999.md raw detail JSON snapshots."""

from __future__ import annotations

import hashlib
import json
import math
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from pathlib import Path
from typing import Any, Optional, Union

IMAGE_BASE_URL = "https://i.simpalsmedia.com/999.md/BoardImages/900x900/"

_AREA_FACTORS = {
    "UNIT_ARE": (100.0, "ari"),
    "UNIT_HECTARE": (10000.0, "ha"),
    "UNIT_SQUARE_METER": (1.0, "m²"),
    "UNIT_M2": (1.0, "m²"),
}

_CURRENCY_MAP = {
    "UNIT_EUR": "EUR",
    "UNIT_MDL": "MDL",
    "UNIT_USD": "USD",
}

_MIN_LAT = 45.0
_MAX_LAT = 49.0
_MIN_LON = 26.0
_MAX_LON = 31.0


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


def _extract_features(adv: dict[str, Any]) -> dict[int, Any]:
    features: dict[int, Any] = {}
    groups = adv.get("groups")
    if not isinstance(groups, list):
        return features
    for group in groups:
        if not isinstance(group, dict):
            continue
        controls = group.get("controls")
        if not isinstance(controls, list):
            continue
        for control in controls:
            if not isinstance(control, dict):
                continue
            feature = control.get("feature")
            if not isinstance(feature, dict):
                continue
            fid = feature.get("id")
            if fid is not None:
                features[fid] = feature.get("value")
    return features


def _parse_description(raw: Any) -> Optional[str]:
    if isinstance(raw, str):
        return _clean_str(raw)
    if isinstance(raw, dict):
        ro = _clean_str(raw.get("ro"))
        if ro:
            return ro
        for val in raw.values():
            cleaned = _clean_str(val)
            if cleaned:
                return cleaned
    return None


def _parse_photos(raw: Any) -> list[str]:
    if not isinstance(raw, list):
        return []
    photos: list[str] = []
    for item in raw:
        cleaned = _clean_str(item)
        if not cleaned:
            continue
        if cleaned.startswith("http"):
            photos.append(cleaned)
        else:
            photos.append(f"{IMAGE_BASE_URL}{cleaned}")
    return photos


def _parse_area(raw: Any) -> tuple[Optional[float], Optional[str]]:
    if not isinstance(raw, dict):
        return None, None
    unit = raw.get("unit")
    val = raw.get("value")
    if unit not in _AREA_FACTORS or not _is_number(val) or val <= 0:
        return None, None
    factor, label = _AREA_FACTORS[unit]
    return float(val) * factor, f"{val} {label}"


def _parse_price(raw: Any) -> tuple[Optional[Decimal], Optional[str]]:
    if not isinstance(raw, dict):
        return None, None
    unit = raw.get("unit")
    val = raw.get("value")
    currency = _CURRENCY_MAP.get(unit)
    if currency is None or not _is_number(val) or val <= 0:
        return None, None
    try:
        dec = Decimal(str(val)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    except (InvalidOperation, ValueError):
        return None, None
    if dec <= 0:
        return None, None
    return dec, currency


def _parse_pin(
    raw: Any,
) -> tuple[Optional[float], Optional[float], Optional[int], Optional[int]]:
    if not isinstance(raw, dict):
        return None, None, None, None
    lat = raw.get("lat")
    lon = raw.get("lon")
    if not (_is_number(lat) and _is_number(lon)):
        return None, None, None, None
    lat_f = float(lat)
    lon_f = float(lon)
    if not (_MIN_LAT <= lat_f <= _MAX_LAT and _MIN_LON <= lon_f <= _MAX_LON):
        return None, None, None, None

    zoom_raw = raw.get("zoom")
    pin_zoom: Optional[int] = None
    if _is_number(zoom_raw):
        pin_zoom = int(round(zoom_raw))

    if pin_zoom is None:
        approx_radius_m = 500
    elif pin_zoom >= 15:
        approx_radius_m = 300
    elif pin_zoom >= 12:
        approx_radius_m = 1000
    else:
        approx_radius_m = 3000

    return lat_f, lon_f, pin_zoom, approx_radius_m


def _translated_field(raw: Any) -> Optional[str]:
    if not isinstance(raw, dict):
        return None
    return _clean_str(raw.get("translated"))


def compute_content_hash(
    title: Optional[str],
    description: Optional[str],
    photos: list[str],
    area_m2: Optional[float],
    district: Optional[str],
    commune: Optional[str],
    lat: Optional[float],
    lon: Optional[float],
    pin_zoom: Optional[int],
) -> str:
    """Compute SHA-256 hex digest of canonical JSON for change detection."""
    payload = [
        title,
        description,
        photos,
        area_m2,
        district,
        commune,
        lat,
        lon,
        pin_zoom,
    ]
    canonical = json.dumps(payload, sort_keys=True, ensure_ascii=False)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def parse_detail_file(path: Union[str, Path]) -> Optional[dict[str, Any]]:
    """Parse a single 999.md detail JSON file into a normalized listing dict."""
    with open(path, "r", encoding="utf-8") as f:
        data = json.load(f)

    adv = ((data or {}).get("data") or {}).get("advert") or {}
    adv_id = adv.get("id")
    if adv_id is None:
        return None
    external_id = str(adv_id).strip()
    if not external_id:
        return None

    fe = _extract_features(adv)

    title = _clean_str(adv.get("title"))
    description = _parse_description(fe.get(13))
    photos = _parse_photos(fe.get(14))
    area_m2, area_original = _parse_area(fe.get(245))
    price, currency = _parse_price(fe.get(2))
    lat, lon, pin_zoom, approx_radius_m = _parse_pin(fe.get(3))

    district = _translated_field(fe.get(7))
    commune = _translated_field(fe.get(8))
    sector = _translated_field(fe.get(9))
    locality_parts = [part for part in (district, commune, sector) if part]
    locality = ", ".join(locality_parts) if locality_parts else None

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
        "portal": "999",
        "external_id": external_id,
        "url": f"https://999.md/ro/{external_id}",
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
    }


def parse_snapshot(snapshot_dir: Union[str, Path]) -> list[dict[str, Any]]:
    """Parse all 999.md detail JSON files in a snapshot directory.

    Excludes ``*.meta.json`` files and deduplicates by ``external_id``.
    """
    details_dir = Path(snapshot_dir) / "999" / "details"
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
