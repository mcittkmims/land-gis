"""Data quality cleanup for Land GIS Moldova listings.

Keeps map pins, prices, areas, and active status honest without inventing data:
  1. ``demote_out_of_commune_pins`` — demotes ``approximate`` listings whose
     seller map pin falls >= 3 km outside their stated official Moldova UAT1
     commune territory (or district territory for CasaMare rows without a
     separate district field) to ``village`` (``Locality only``). ``pin_geom``
     is preserved in PostGIS for archival/debugging. Never touches verified
     ``exact_parcel`` or ``portion`` matches.
  2. ``clean_listing_anomalies`` — idempotently cleans unambiguous portal data
     defects:
       - Deactivates want-to-buy ads ("Cumpăr / Cumpărăm / Куплю...").
       - Fixes CasaMare tiny-area unit mistakes (``area_m2 < 50`` where title
         or description confirms ``ari`` or ``ha``; clears unconfirmed tiny
         areas rather than displaying bogus 5 m² plots).
       - Repairs obvious power-of-10 decimal-strip typos on huge areas
         (``area_m2 >= 500,000`` where the seller's description confirms the
         exact decimal area off by 10x–10,000x; clears remaining unconfirmed
         plots > 500 ha).
       - Clears placeholder / unit-price fake prices (``<= 1``, total price
         below 100 EUR equivalent, or repeating-digit keyboard mashes such as
         ``11111111``) so they render honestly as "Price on request".
"""

from __future__ import annotations

from functools import lru_cache
import json
import logging
import math
from pathlib import Path
import re
from typing import Any, Optional
import unicodedata

log = logging.getLogger(__name__)

UAT1_BOUNDS_PATH = Path(__file__).resolve().parent / "parcel_finder" / "uat1_bounds.json"

DEFAULT_MAX_PIN_OFFSET_M = 3000.0

_PREFIX_STRIP_RE = re.compile(
    r"\b(mun|r\s+nul|r-nul|raionul|uta|or|oras|sat|com)\b\.?",
    flags=re.IGNORECASE,
)
_NON_ALNUM_RE = re.compile(r"[^A-Z0-9 ]")
_WS_RE = re.compile(r"\s+")

_BUY_REQUEST_TITLE_SQL = r"^\s*(cump[ăa]r|cumpar|куплю|покупа|выкуп)"
_BUY_REQUEST_TITLE_RE = re.compile(_BUY_REQUEST_TITLE_SQL, flags=re.IGNORECASE)

_AREA_TEXT_HA_RE = re.compile(
    r"(?<![0-9])(\d+(?:[.,]\d+)?)\s*(?:ha|hectar[ei]?|hectre|га)\b",
    flags=re.IGNORECASE,
)
_AREA_TEXT_HA_SHORT_RE = re.compile(
    r"(?<![0-9])(\d+(?:[.,]\d+)?)\s*h\b",
    flags=re.IGNORECASE,
)
_AREA_TEXT_ARI_RE = re.compile(
    r"(?<![0-9])(\d+(?:[.,]\d+)?)\s*(?:de\s+)?(?:ari|ar|sote|so[țt]i|соток|сотки|сотка)\b",
    flags=re.IGNORECASE,
)
_AREA_TEXT_M2_RE = re.compile(
    r"(?<![0-9])(\d+(?:[.,]\d+)?)\s*(?:m\s*²|m2|mp|м\s*²|м2|кв\.?\s*м)\b",
    flags=re.IGNORECASE,
)
_BUILDING_AREA_PREFIX_RE = re.compile(
    r"(?:cas[ăa]|c[ăa]su[țt][ăa]|vil[ăa]|cl[ăa]dir|hal[ăa]|construc[țt]i|apartament|дом|здани|помещен|строени)\w*\W{0,20}$",
    flags=re.IGNORECASE,
)

_REPEATING_PLACEHOLDER_PRICES = {
    1111111, 2222222, 3333333, 4444444, 5555555, 6666666, 7777777, 8888888, 9999999,
    11111111, 22222222, 33333333, 44444444, 55555555, 66666666, 77777777, 88888888, 99999999,
    1234567, 12345678, 123456789,
}


def _fold_admin(value: Optional[str]) -> str:
    if not value:
        return ""
    # Normalize Romanian â/Â -> î/Î so Sângera == Sîngera, Hâncești == Hîncești, Bâc == Bîc
    txt = str(value).replace("â", "î").replace("Â", "Î")
    decomposed = unicodedata.normalize("NFKD", txt)
    ascii_only = "".join(ch for ch in decomposed if not unicodedata.combining(ch)).upper()
    cleaned = _WS_RE.sub(" ", _NON_ALNUM_RE.sub(" ", ascii_only)).strip()
    return _WS_RE.sub(" ", _PREFIX_STRIP_RE.sub("", cleaned)).strip()


def _point_in_ring(lon: float, lat: float, ring: list[list[float]]) -> bool:
    inside = False
    n = len(ring)
    if n < 3:
        return False
    x1, y1 = ring[-1]
    for x2, y2 in ring:
        if (y1 > lat) != (y2 > lat):
            x_intersect = (x2 - x1) * (lat - y1) / (y2 - y1) + x1
            if lon < x_intersect:
                inside = not inside
        x1, y1 = x2, y2
    return inside


def _point_to_ring_distance_m(lon: float, lat: float, ring: list[list[float]]) -> float:
    if len(ring) < 2:
        return float("inf")
    m_per_lat = 111_170.0
    m_per_lon = 111_320.0 * math.cos(math.radians(lat))
    best_sq = float("inf")
    x1, y1 = ring[-1]
    for x2, y2 in ring:
        ax = (x1 - lon) * m_per_lon
        ay = (y1 - lat) * m_per_lat
        bx = (x2 - lon) * m_per_lon
        by = (y2 - lat) * m_per_lat
        dx = bx - ax
        dy = by - ay
        seg_sq = dx * dx + dy * dy
        if seg_sq <= 1e-9:
            dist_sq = ax * ax + ay * ay
        else:
            t = max(0.0, min(1.0, -(ax * dx + ay * dy) / seg_sq))
            px = ax + t * dx
            py = ay + t * dy
            dist_sq = px * px + py * py
        if dist_sq < best_sq:
            best_sq = dist_sq
        x1, y1 = x2, y2
    return math.sqrt(best_sq)


def _distance_to_entries_m(lon: float, lat: float, entries: list[dict[str, Any]]) -> float:
    best = float("inf")
    m_per_lat = 111_170.0
    m_per_lon = 111_320.0 * math.cos(math.radians(lat))

    for entry in entries:
        minx, miny, maxx, maxy = entry["b"]
        # Fast bounding-box lower bound in metres
        dx = 0.0
        if lon < minx:
            dx = (minx - lon) * m_per_lon
        elif lon > maxx:
            dx = (lon - maxx) * m_per_lon
        dy = 0.0
        if lat < miny:
            dy = (miny - lat) * m_per_lat
        elif lat > maxy:
            dy = (lat - maxy) * m_per_lat
        bbox_dist = math.hypot(dx, dy)
        if bbox_dist >= best:
            continue

        for ring in entry["r"]:
            if dx == 0.0 and dy == 0.0 and _point_in_ring(lon, lat, ring):
                return 0.0
            d = _point_to_ring_distance_m(lon, lat, ring)
            if d < best:
                best = d
    return best


class Uat1Index:
    """In-memory lookup from Moldovan ``(district, commune)`` to UAT1 polygons."""

    def __init__(self, entries: list[dict[str, Any]]) -> None:
        self.entries = entries
        self.by_district: dict[str, list[dict[str, Any]]] = {}
        self.by_name: dict[str, list[dict[str, Any]]] = {}
        self.by_dist_and_name: dict[tuple[str, str], list[dict[str, Any]]] = {}

        for entry in entries:
            dist = _fold_admin(entry["d"])
            self.by_district.setdefault(dist, []).append(entry)
            for name in entry["n"]:
                fname = _fold_admin(name)
                if not fname:
                    continue
                self.by_name.setdefault(fname, []).append(entry)
                self.by_dist_and_name.setdefault((dist, fname), []).append(entry)

    def match_entries(
        self,
        portal: Optional[str],
        district: Optional[str],
        commune: Optional[str],
    ) -> list[dict[str, Any]]:
        dist = _fold_admin(district)
        loc = _fold_admin(commune)
        if not loc:
            return []

        # CasaMare does not separate district and commune; when commune holds a
        # district name (e.g. "Criuleni" for village Ratuș), validate against the
        # entire district territory so valid village pins are never demoted.
        if not dist and (portal or "").lower() == "casamare":
            if loc in self.by_district:
                return self.by_district[loc]

        if dist:
            candidate_dists = [dist]
            if dist in ("COMRAT", "CEADIR LUNGA", "CIADIR LUNGA", "VULCANESTI"):
                candidate_dists.append("GAGAUZIA")
            matched: list[dict[str, Any]] = []
            for d_key in candidate_dists:
                matched.extend(self.by_dist_and_name.get((d_key, loc), ()))
            if matched:
                return matched
            # Chișinău city sectors (Buiucani, Ciocana, Botanica, Rîșcani, Centru, Telecentru, Sculeni)
            if dist == "CHISINAU" and loc in (
                "BUIUCANI", "CIOCANA", "BOTANICA", "RISCANI", "CENTRU",
                "TELECENTRU", "SCULENI", "POSTA VECHE", "SCHINOASA",
            ):
                return self.by_dist_and_name.get(("CHISINAU", "CHISINAU"), [])

        # Fallback: no district, dist == loc (Carpatics suburbs), or portal put a nearby
        # town like Ialoveni/Strășeni under Chișinău. Match if unambiguous by name.
        candidates = self.by_name.get(loc, [])
        if not candidates:
            return []
        distinct_districts = {_fold_admin(e["d"]) for e in candidates}
        if len(distinct_districts) == 1:
            return candidates
        # If dist matches one of the candidate districts, prefer that exact district
        if dist and dist in distinct_districts:
            return [e for e in candidates if _fold_admin(e["d"]) == dist]
        return []

    def distance_m(
        self,
        lon: float,
        lat: float,
        portal: Optional[str],
        district: Optional[str],
        commune: Optional[str],
    ) -> Optional[float]:
        entries = self.match_entries(portal=portal, district=district, commune=commune)
        if not entries:
            return None
        return _distance_to_entries_m(lon, lat, entries)


@lru_cache(maxsize=1)
def load_uat1_index(path: Path = UAT1_BOUNDS_PATH) -> Optional[Uat1Index]:
    if not path.is_file():
        log.warning("UAT1 bounds file not found at %s; skipping commune pin check.", path)
        return None
    raw = json.loads(path.read_text(encoding="utf-8"))
    return Uat1Index(raw)


def demote_out_of_commune_pins(
    conn: Any,
    *,
    max_distance_m: float = DEFAULT_MAX_PIN_OFFSET_M,
    uat1_index: Optional[Uat1Index] = None,
) -> int:
    """Demote ``approximate`` pins sitting >= ``max_distance_m`` outside their stated UAT1 commune."""
    index = uat1_index if uat1_index is not None else load_uat1_index()
    if index is None:
        return 0

    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT id, portal, district, commune, ST_X(pin_geom), ST_Y(pin_geom)
            FROM listing
            WHERE active = TRUE
              AND location_kind = 'approximate'
              AND pin_geom IS NOT NULL
              AND commune IS NOT NULL
              AND TRIM(commune) <> ''
            """
        )
        to_demote: list[int] = []
        for lid, portal, district, commune, lon, lat in cur.fetchall():
            if lon is None or lat is None:
                continue
            dist_m = index.distance_m(float(lon), float(lat), portal, district, commune)
            if dist_m is not None and dist_m >= max_distance_m:
                to_demote.append(int(lid))

        if not to_demote:
            return 0

        cur.execute(
            """
            UPDATE listing
            SET location_kind = 'village'
            WHERE id = ANY(%s)
              AND location_kind = 'approximate'
            """,
            (to_demote,),
        )
        return cur.rowcount


def _parse_float(raw: str) -> Optional[float]:
    try:
        val = float(raw.replace(",", "."))
        return val if math.isfinite(val) and val > 0 else None
    except ValueError:
        return None


def _is_power_of_ten_ratio(ratio: float) -> bool:
    for factor in (10.0, 100.0, 1000.0, 10_000.0, 100_000.0):
        if abs(ratio - factor) / factor <= 0.01:
            return True
    return False


def repair_casamare_tiny_area(
    area_m2: float,
    title: Optional[str],
    description: Optional[str],
) -> tuple[Optional[float], Optional[str]]:
    """Repair CasaMare ``area_m2 < 50`` unit mistakes confirmed by title/description.

    Returns ``(new_area_m2, new_area_original)``, or ``(None, None)`` when no
    unit confirmation exists so bogus 5 m² plots are cleared instead of guessed.
    """
    text = f"{title or ''} {description or ''}"
    for pattern in (_AREA_TEXT_HA_RE, _AREA_TEXT_HA_SHORT_RE):
        for m in pattern.finditer(text):
            val = _parse_float(m.group(1))
            if val is not None and abs(val - area_m2) <= 0.5:
                return round(val * 10_000.0, 2), f"{val:g} ha"

    for m in _AREA_TEXT_ARI_RE.finditer(text):
        val = _parse_float(m.group(1))
        if val is not None and abs(val - area_m2) <= 1.0:
            # Prefer the structured value (e.g. 27 ari) unless exact match.
            chosen = area_m2 if abs(val - area_m2) > 0.01 else val
            return round(chosen * 100.0, 2), f"{chosen:g} ari"

    return None, None


def repair_huge_decimal_area(
    area_m2: float,
    description: Optional[str],
) -> tuple[Optional[float], Optional[str]]:
    """Repair power-of-10 decimal-stripped areas (e.g. ``3,2887 ha`` stored as ``32887 ha``).

    Returns ``(new_area_m2, new_area_original)`` if repaired; returns
    ``(area_m2, None)`` (sentinel meaning keep untouched) if area <= 500 ha and
    no power-of-10 typo is confirmed; returns ``(None, None)`` if area > 500 ha
    with no confirmed correction.
    """
    desc = description or ""
    candidates: list[tuple[float, str]] = []
    for m in _AREA_TEXT_HA_RE.finditer(desc):
        val = _parse_float(m.group(1))
        if val is not None and 0.01 <= val < 500.0:
            cand_m2 = round(val * 10_000.0, 2)
            if cand_m2 > 0 and _is_power_of_ten_ratio(area_m2 / cand_m2):
                candidates.append((cand_m2, f"{val:g} ha"))

    for m in _AREA_TEXT_ARI_RE.finditer(desc):
        val = _parse_float(m.group(1))
        if val is not None and 1.0 <= val < 50_000.0:
            cand_m2 = round(val * 100.0, 2)
            if cand_m2 > 0 and _is_power_of_ten_ratio(area_m2 / cand_m2):
                candidates.append((cand_m2, f"{val:g} ari"))

    if candidates:
        return candidates[0]

    if area_m2 > 5_000_000.0:
        return None, None

    return area_m2, None


def extract_area_from_text(
    title: Optional[str],
    description: Optional[str],
) -> tuple[Optional[float], Optional[str]]:
    """Fallback area extractor from title (preferred) or description for any portal.

    Returns ``(area_m2, area_original)`` or ``(None, None)``. Skips ``m²`` mentions
    immediately preceded by building words (e.g. ``casă 120 m²``) so house floor
    area is not mistaken for land area.
    """
    for chunk in (title or "", description or ""):
        if not chunk:
            continue
        for m in _AREA_TEXT_HA_RE.finditer(chunk):
            val = _parse_float(m.group(1))
            if val is not None and 0.01 <= val <= 500.0:
                return round(val * 10_000.0, 2), f"{val:g} ha"
        for m in _AREA_TEXT_ARI_RE.finditer(chunk):
            val = _parse_float(m.group(1))
            if val is not None and 0.5 <= val <= 50_000.0:
                return round(val * 100.0, 2), f"{val:g} ari"
        for m in _AREA_TEXT_M2_RE.finditer(chunk):
            prefix = chunk[max(0, m.start() - 30) : m.start()]
            if _BUILDING_AREA_PREFIX_RE.search(prefix):
                continue
            val = _parse_float(m.group(1))
            if val is not None and 50.0 <= val <= 5_000_000.0:
                return round(val, 2), f"{val:g} m²"
    return None, None


def is_placeholder_price(price: Optional[float], currency: Optional[str]) -> bool:
    """Return True for unambiguous placeholder or per-unit fake total prices."""
    if price is None:
        return False
    p = float(price)
    if p <= 1.0:
        return True
    if int(round(p)) in _REPEATING_PLACEHOLDER_PRICES and abs(p - round(p)) < 0.01:
        return True
    cur = (currency or "").upper()
    if cur in ("EUR", "USD") and p < 100.0:
        return True
    if cur == "MDL" and p < 2000.0:
        return True
    return False


def is_buy_request_title(title: Optional[str]) -> bool:
    return bool(title and _BUY_REQUEST_TITLE_RE.search(title))


def clean_listing_anomalies(conn: Any) -> dict[str, int]:
    """Run all idempotent listing data-quality cleanups inside the active transaction."""
    stats = {
        "deactivated_buy_requests": 0,
        "fixed_casamare_areas": 0,
        "cleared_tiny_areas": 0,
        "fixed_decimal_areas": 0,
        "cleared_absurd_areas": 0,
        "filled_missing_areas": 0,
        "cleared_placeholder_prices": 0,
    }

    with conn.cursor() as cur:
        # 1. Deactivate buy-request ads (not land for sale)
        cur.execute(
            """
            UPDATE listing
            SET active = FALSE
            WHERE active = TRUE
              AND title IS NOT NULL
              AND title ~* %s
            """,
            (_BUY_REQUEST_TITLE_SQL,),
        )
        stats["deactivated_buy_requests"] = cur.rowcount

        # 2. Repair / clear CasaMare tiny-area unit mistakes (< 50 m²)
        cur.execute(
            """
            SELECT id, area_m2, title, description
            FROM listing
            WHERE active = TRUE
              AND portal = 'casamare'
              AND area_m2 IS NOT NULL
              AND area_m2 < 50
            """
        )
        for lid, area_m2, title, description in cur.fetchall():
            new_m2, new_orig = repair_casamare_tiny_area(float(area_m2), title, description)
            cur.execute(
                """
                UPDATE listing
                SET area_m2 = %s, area_original = %s
                WHERE id = %s
                """,
                (new_m2, new_orig, lid),
            )
            if new_m2 is not None:
                stats["fixed_casamare_areas"] += 1
            else:
                stats["cleared_tiny_areas"] += 1

        # 3. Repair power-of-10 decimal-stripped huge areas (>= 50 ha) & clear unconfirmed > 500 ha
        cur.execute(
            """
            SELECT id, area_m2, description
            FROM listing
            WHERE active = TRUE
              AND area_m2 IS NOT NULL
              AND area_m2 >= 500000
            """
        )
        for lid, area_m2, description in cur.fetchall():
            cur_m2 = float(area_m2)
            new_m2, new_orig = repair_huge_decimal_area(cur_m2, description)
            if new_m2 is None:
                cur.execute(
                    "UPDATE listing SET area_m2 = NULL, area_original = NULL WHERE id = %s",
                    (lid,),
                )
                stats["cleared_absurd_areas"] += 1
            elif new_orig is not None and abs(new_m2 - cur_m2) > 1.0:
                cur.execute(
                    "UPDATE listing SET area_m2 = %s, area_original = %s WHERE id = %s",
                    (new_m2, new_orig, lid),
                )
                stats["fixed_decimal_areas"] += 1

        # 3b. Fill missing area_m2 from title/description across all portals
        cur.execute(
            """
            SELECT id, title, description
            FROM listing
            WHERE active = TRUE
              AND (area_m2 IS NULL OR area_m2 <= 0)
            """
        )
        for lid, title, description in cur.fetchall():
            ext_m2, ext_orig = extract_area_from_text(title, description)
            if ext_m2 is not None:
                cur.execute(
                    """
                    UPDATE listing
                    SET area_m2 = %s, area_original = %s
                    WHERE id = %s
                    """,
                    (ext_m2, ext_orig, lid),
                )
                stats["filled_missing_areas"] += 1

        # 4. Clear unambiguous placeholder / per-unit fake prices
        cur.execute(
            """
            SELECT id, price, currency
            FROM listing
            WHERE active = TRUE
              AND price IS NOT NULL
              AND (
                  price <= 1
                  OR (currency IN ('EUR', 'USD') AND price < 100)
                  OR (currency = 'MDL' AND price < 2000)
                  OR price >= 1000000
              )
            """
        )
        bad_price_ids = [
            int(lid)
            for lid, price, currency in cur.fetchall()
            if is_placeholder_price(float(price), currency)
        ]
        if bad_price_ids:
            cur.execute(
                """
                UPDATE listing
                SET price = NULL, currency = NULL
                WHERE id = ANY(%s)
                """,
                (bad_price_ids,),
            )
            stats["cleared_placeholder_prices"] = cur.rowcount

    return stats
