"""Parser for raw Realist.md land listing HTML (schema.org RealEstateListing JSON-LD)."""

from __future__ import annotations

from decimal import Decimal, InvalidOperation
import json
from pathlib import Path
import re
from typing import Any, Optional, Union

from pipeline.clean_data import extract_area_from_text
from pipeline.parsers.portal_999 import compute_content_hash

_LD_RE = re.compile(r'<script[^>]+application/ld\+json[^>]*>(.*?)</script>', re.S | re.I)
_CANON_RE = re.compile(r'<link[^>]+rel=["\']canonical["\'][^>]+href=["\']([^"\']+)["\']', re.I)
_MAP_RE = re.compile(
    r'data-lat=["\'](4[5-9]\.\d+)["\'][^>]*data-lng=["\'](2[6-9]\.\d+)["\'](?:[^>]*data-zoom=["\'](\d+)["\'])?',
    re.I,
)
_AREA_RE = re.compile(r"(\d+(?:[.,]\d+)?)\s*(ha|hectar\w*|ari|ar|sot\w*|m2|m²)", re.I)


def _to_decimal(value: Any) -> Optional[Decimal]:
    if value is None or isinstance(value, bool):
        return None
    try:
        d = Decimal(str(value).strip().replace(" ", "").replace(",", "."))
        return d if d > 0 else None
    except InvalidOperation:
        return None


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


def parse_detail_file(path: Union[str, Path]) -> Optional[dict[str, Any]]:
    raw = Path(path).read_text(encoding="utf-8", errors="replace")
    ld: Optional[dict[str, Any]] = None
    for m in _LD_RE.finditer(raw):
        try:
            obj = json.loads(m.group(1))
        except ValueError:
            continue
        if isinstance(obj, dict) and obj.get("@type") == "RealEstateListing":
            ld = obj
            break
    if not ld:
        return None

    offers = ld.get("offers") or {}
    if isinstance(offers, list):
        offers = offers[0] if offers else {}
    bf = str(offers.get("businessFunction") or "")
    if bf and "lease" in bf.lower():
        return None

    canon_m = _CANON_RE.search(raw)
    url = canon_m.group(1).strip() if canon_m else ""
    id_m = re.search(r"-cp(\d+)/?$", url)
    external_id = id_m.group(1) if id_m else Path(path).stem
    if not external_id:
        return None
    if not url:
        url = f"https://www.realist.md/terenuri/{external_id}/"

    title = str(ld.get("name") or "").strip() or None
    description = str(ld.get("description") or "").strip() or None

    raw_imgs = ld.get("image") or []
    if isinstance(raw_imgs, str):
        raw_imgs = [raw_imgs]
    photos = [u.strip() for u in raw_imgs if isinstance(u, str) and u.strip()]

    area_m2, area_original = extract_area_from_text(title, description)
    if area_m2 is None:
        area_m2, area_original = _parse_area(f"{title or ''} {description or ''}")

    price = _to_decimal(offers.get("price"))
    raw_cur = str(offers.get("priceCurrency") or "EUR").strip().upper()
    currency = raw_cur if raw_cur in ("EUR", "MDL", "USD") else "EUR"

    lat = lon = None
    pin_zoom = None
    mm = _MAP_RE.search(raw)
    if mm:
        lat = float(mm.group(1))
        lon = float(mm.group(2))
        pin_zoom = int(mm.group(3)) if mm.group(3) else None
    approx_radius_m = 500 if (lat is not None and lon is not None) else None

    addr = ld.get("address") or {}
    commune = str(addr.get("addressLocality") or "").strip() or None
    district = str(addr.get("addressRegion") or "").strip() or None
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
        pin_zoom=pin_zoom,
    )

    return {
        "portal": "realist",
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
        "external_links": {},
    }


def parse_snapshot(snapshot_dir: Union[str, Path]) -> list[dict[str, Any]]:
    details_dir = Path(snapshot_dir) / "realist" / "details"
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
