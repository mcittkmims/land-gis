"""Extract and resolve Google Maps links (shortlinks & full URLs) into Moldova GPS coordinates.

Caches resolved shortlink targets under ``PF_CACHE/gmaps_cache.json`` so each URL
is only fetched once across pipeline runs.
"""

from __future__ import annotations

import json
import os
import re
import urllib.error
import urllib.parse
import urllib.request
from typing import Dict, List, Optional, Tuple

GMAPS_URL_RE = re.compile(
    r"https?://(?:maps\.app\.goo\.gl|goo\.gl/maps|(?:www\.)?google\.[a-z.]+/maps|maps\.google\.[a-z.]+)[^\s\"'<>)\]]+",
    re.IGNORECASE,
)

# Order matters: !3d/!4d is the exact pinned place (unlike @lat,lon which can be the viewport center).
_COORD_PATTERNS = (
    re.compile(r"!3d(4[5-8]\.\d{4,})!4d(2[6-9]\.\d{4,})"),
    re.compile(r"/maps/search/(4[5-8]\.\d{4,})[,+%20\s]+(2[6-9]\.\d{4,})"),
    re.compile(r"/maps/place/(4[5-8]\.\d{4,})[,+%20\s]+(2[6-9]\.\d{4,})"),
    re.compile(r"[?&](?:q|ll|destination|query)=(4[5-8]\.\d{4,})[,+%20\s]+(2[6-9]\.\d{4,})"),
    re.compile(r"@(4[5-8]\.\d{4,}),(2[6-9]\.\d{4,})"),
)

# DMS format in /maps/place/46°52'12.3"N+28°51'23.4"E
_DMS_RE = re.compile(
    r"(4[5-8])°(\d{1,2})'(\d{1,2}(?:\.\d+)?)\"?N[+,\s]+(2[6-9])°(\d{1,2})'(\d{1,2}(?:\.\d+)?)\"?E",
    re.IGNORECASE,
)

_MEM_CACHE: Dict[str, Optional[List[float]]] = {}
_CACHE_LOADED = False


def _cache_path() -> str:
    base = os.environ.get("PF_CACHE") or os.path.join(
        os.path.dirname(os.path.abspath(__file__)), "cache"
    )
    os.makedirs(base, exist_ok=True)
    return os.path.join(base, "gmaps_cache.json")


def _load_cache() -> None:
    global _CACHE_LOADED
    if _CACHE_LOADED:
        return
    _CACHE_LOADED = True
    p = _cache_path()
    if os.path.exists(p):
        try:
            data = json.load(open(p, "r", encoding="utf-8"))
            if isinstance(data, dict):
                _MEM_CACHE.update(data)
        except Exception:  # noqa: BLE001
            pass


def _save_cache() -> None:
    p = _cache_path()
    tmp = p + f".{os.getpid()}.tmp"
    try:
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(_MEM_CACHE, fh)
        os.replace(tmp, p)
    except Exception:  # noqa: BLE001
        pass


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _extract_coords_from_str(text: str) -> Optional[Tuple[float, float]]:
    unq = urllib.parse.unquote(text or "")
    for rx in _COORD_PATTERNS:
        m = rx.search(unq)
        if m:
            lat, lon = float(m.group(1)), float(m.group(2))
            if 45.2 <= lat <= 48.6 and 26.5 <= lon <= 30.3:
                return lat, lon
    dm = _DMS_RE.search(unq)
    if dm:
        lat = float(dm.group(1)) + float(dm.group(2)) / 60.0 + float(dm.group(3)) / 3600.0
        lon = float(dm.group(4)) + float(dm.group(5)) / 60.0 + float(dm.group(6)) / 3600.0
        if 45.2 <= lat <= 48.6 and 26.5 <= lon <= 30.3:
            return lat, lon
    return None


def extract_gmaps_urls(text: Optional[str]) -> List[str]:
    if not text:
        return []
    out: List[str] = []
    seen: set[str] = set()
    for m in GMAPS_URL_RE.finditer(text):
        u = m.group(0).rstrip(".,;:!)\\]\"'")
        if u and u not in seen:
            seen.add(u)
            out.append(u)
    return out


def normalize_gmaps_key(url: str) -> Optional[str]:
    """Return a canonical dedup key for a Google Maps URL (shortlink slug or rounded coords)."""
    u = url.strip().rstrip(".,;:!)\\]\"'")
    m = re.search(r"maps\.app\.goo\.gl/([A-Za-z0-9_-]{6,})", u)
    if m:
        return f"app:{m.group(1)}"
    m = re.search(r"goo\.gl/maps/([A-Za-z0-9_-]{6,})", u)
    if m:
        return f"short:{m.group(1)}"
    coords = _extract_coords_from_str(u)
    if coords:
        return f"ll:{coords[0]:.5f},{coords[1]:.5f}"
    return None


def resolve_gmaps_url(url: str, timeout: float = 5.0) -> Optional[Tuple[float, float]]:
    """Resolve a Google Maps URL (following redirects if needed) to ``(lat, lon)`` in Moldova."""
    clean = url.strip().rstrip(".,;:!)\\]\"'")
    if not clean:
        return None
    direct = _extract_coords_from_str(clean)
    if direct:
        return direct

    _load_cache()
    if clean in _MEM_CACHE:
        val = _MEM_CACHE[clean]
        return (float(val[0]), float(val[1])) if val else None

    if os.environ.get("PF_NO_GMAPS_NET") == "1":
        return None

    cur_url = clean
    found: Optional[Tuple[float, float]] = None
    opener = urllib.request.build_opener(_NoRedirect)
    for _ in range(5):
        found = _extract_coords_from_str(cur_url)
        if found:
            break
        try:
            req = urllib.request.Request(
                cur_url,
                headers={"User-Agent": "Mozilla/5.0 (compatible; LandGIS/1.0)"},
            )
            try:
                resp = opener.open(req, timeout=timeout)
                body = resp.read(24_000).decode("utf-8", errors="ignore")
                found = _extract_coords_from_str(body)
                break
            except urllib.error.HTTPError as err:
                loc = err.headers.get("Location")
                if not loc:
                    break
                cur_url = urllib.parse.urljoin(cur_url, loc)
        except Exception:  # noqa: BLE001
            break

    _MEM_CACHE[clean] = [found[0], found[1]] if found else None
    _save_cache()
    return found


def resolve_all_in_text(text: Optional[str]) -> List[Tuple[float, float, str]]:
    """Return ``[(lat, lon, url), ...]`` for every resolvable Google Maps link in ``text``."""
    out: List[Tuple[float, float, str]] = []
    seen: set[Tuple[float, float]] = set()
    for url in extract_gmaps_urls(text):
        coords = resolve_gmaps_url(url)
        if not coords:
            continue
        key = (round(coords[0], 6), round(coords[1], 6))
        if key not in seen:
            seen.add(key)
            out.append((coords[0], coords[1], url))
    return out
