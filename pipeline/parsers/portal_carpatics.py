"""Parser for raw Carpatics.md land listing JSON files."""

from __future__ import annotations

from decimal import Decimal, InvalidOperation
import json
from pathlib import Path
from typing import Any, Optional, Union

from pipeline.parsers.portal_999 import compute_content_hash


def _to_float(value: Any) -> Optional[float]:
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return float(value)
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
    for img in data.get("images") or []:
        url = img.get("url") if isinstance(img, dict) else (img if isinstance(img, str) else None)
        if isinstance(url, str):
            url = url.strip()
            if url and url not in seen:
                seen.add(url)
                out.append(url)
    return out


def parse_detail_file(path: Union[str, Path]) -> Optional[dict[str, Any]]:
    with open(path, "r", encoding="utf-8") as f:
        data = json.load(f)

    if not isinstance(data, dict):
        return None
    if str(data.get("offerType") or "sell").lower() != "sell":
        return None
    if str(data.get("country") or "MD").upper() != "MD":
        return None

    external_id = str(data.get("id") or "").strip()
    if not external_id:
        return None

    slug = str(data.get("slug") or "").strip()
    url = f"https://carpatics.md/ads/{slug}" if slug else f"https://carpatics.md/ads/{external_id}"
    title = str(data.get("title") or "").strip() or None
    description = str(data.get("description") or "").strip() or None
    photos = _parse_photos(data)

    area_f = _to_float(data.get("surfaceTotal"))
    area_m2 = round(area_f, 2) if area_f is not None and area_f > 0 else None
    area_original = f"{area_f:g} m²" if area_m2 is not None else None

    price = _to_decimal(data.get("price"))
    raw_cur = str(data.get("currency") or "EUR").strip().upper()
    currency = raw_cur if raw_cur in ("EUR", "MDL", "USD") else "EUR"

    lat = _to_float(data.get("lat"))
    lon = _to_float(data.get("lng"))
    if lat is not None and lon is not None and (lat == 0.0 and lon == 0.0):
        lat = lon = None
    approx_radius_m = 500 if (lat is not None and lon is not None) else None

    commune = str(data.get("locationCity") or data.get("sellerLocationCity") or "").strip() or None
    district = str(data.get("regionName") or "").strip() or None
    parts = [p for p in (district, commune) if p]
    locality = ", ".join(dict.fromkeys(parts)) if parts else None

    content_hash = compute_content_hash(
        title=title,
        description=description,
        photos=photos,
        area_m2=area_m2,
        district=district,
        commune=commune,
        lat=lat,
        lon=lon,
        pin_zoom=None,
    )

    return {
        "portal": "carpatics",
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
        "district": district,
        "commune": commune,
        "locality": locality,
        "content_hash": content_hash,
        "external_links": {},
    }


def parse_snapshot(snapshot_dir: Union[str, Path]) -> list[dict[str, Any]]:
    details_dir = Path(snapshot_dir) / "carpatics" / "details"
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
