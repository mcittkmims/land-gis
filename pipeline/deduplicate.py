"""Automatic two-tier deduplication with reversible parcel propagation.

Tier 1 (``same_parcel``):
    Active listings sharing the exact same non-empty set of direct
    ``listing_parcel`` cadastral codes and a compatible ``sale_type``
    (both ``whole``, both ``several``, or both ``portion`` with areas
    within ±15% when both areas are known).

Tier 2 (multi-signal fallback — never location alone):
    Active listings within 400 m, area within 5%, same currency and
    price within 10%, AND either token Jaccard similarity >= 0.45 or
    at least 1 shared photo URL basename. Never merges two listings
    that have conflicting direct ``listing_parcel`` matches.

Reversibility:
    Every run clears prior ``method = 'duplicate_group'`` rows, restores
    ``listing.location_kind`` for listings that no longer have any
    ``listing_parcel`` match, and rebuilds ``duplicate_group`` /
    ``duplicate_group_member`` inside a single database transaction.
"""

from __future__ import annotations

import argparse
from collections import defaultdict
import itertools
import json
import logging
import re
import sys
import unicodedata
from typing import Any, Iterable, Optional

from . import clean_data, config
from .db import get_conn, transaction
from .parcel_finder.gmaps import extract_gmaps_urls, normalize_gmaps_key
from .photo_hash import has_dhash_match

log = logging.getLogger(__name__)

PROPAGATION_METHOD = "duplicate_group"
HISTORICAL_METHOD = "historical_dedup"
PROPAGATION_METHODS = (PROPAGATION_METHOD, HISTORICAL_METHOD)
PROPAGATION_FINDER_VERSION = "dedup"

MAX_DISTANCE_M = 400
MAX_AREA_DIFF_RATIO = 0.05
MAX_PRICE_DIFF_RATIO = 0.10
PINLESS_AREA_DIFF_RATIO = 0.03
PINLESS_PRICE_DIFF_RATIO = 0.05
PINLESS_MIN_TEXT_JACCARD = 0.55
PORTION_AREA_DIFF_RATIO = 0.15
MIN_TEXT_JACCARD = 0.45
MIN_PHOTO_OVERLAP = 1
MAX_REASON_LEN = 500

_TOKEN_RE = re.compile(r"[^\W_]{3,}", flags=re.UNICODE)
_MD_PHONE_RE = re.compile(
    r"(?<!\d)(?:\+?373[\s.\-()]*|0)?([67]\d)[\s.\-()]*(\d{3})[\s.\-()]*(\d{3})(?!\d)"
)
_DESC_PORTAL_LINKS = (
    ("999", re.compile(r"999\.md/(?:ro|ru)/(\d+)", re.I)),
    ("okeyimobil", re.compile(r"okeyimobil\.md/properties/(\d+)", re.I)),
    ("accesimobil", re.compile(r"accesimobil\.md/[^\s\"'<>]*?id(\d+)\b", re.I)),
    ("realist", re.compile(r"realist\.md/[^\s\"'<>]*?-cp(\d+)\b", re.I)),
    ("casamare", re.compile(r"casamare\.md/[^\s\"'<>]*?-(\d+)/?(?:\b|$)", re.I)),
)


def extract_md_phones(text: Optional[str]) -> set[str]:
    """Extract canonical 8-digit Moldovan mobile phone numbers (e.g. ``61265395``)."""
    if not text:
        return set()
    out: set[str] = set()
    for m in _MD_PHONE_RE.finditer(text):
        # Skip matches embedded inside 10-11 digit cadastral codes (already preceded by digits
        # is guarded by (?<!\d), also ensure the match doesn't look like a decimal or code).
        out.add(m.group(1) + m.group(2) + m.group(3))
    return out


def extract_desc_portal_links(text: Optional[str]) -> dict[str, str]:
    """Extract cross-portal listing IDs pasted in listing descriptions."""
    if not text:
        return {}
    links: dict[str, str] = {}
    for portal, rx in _DESC_PORTAL_LINKS:
        m = rx.search(text)
        if m:
            links[portal] = m.group(1)
    return links


def normalize_tokens(text: Optional[str]) -> set[str]:
    """Strip accents (NFKD), lowercase, and extract alphanumeric tokens len >= 3."""
    if not text:
        return set()
    decomposed = unicodedata.normalize("NFKD", str(text))
    stripped = "".join(ch for ch in decomposed if not unicodedata.combining(ch))
    return set(_TOKEN_RE.findall(stripped.lower()))


def jaccard_tokens(a_text: Optional[str], b_text: Optional[str]) -> float:
    """Return Jaccard similarity between normalized token sets (0.0 if either empty)."""
    ta = normalize_tokens(a_text)
    tb = normalize_tokens(b_text)
    if not ta or not tb:
        return 0.0
    union = ta | tb
    if not union:
        return 0.0
    return len(ta & tb) / len(union)


def _token_jaccard(ta: set[str], tb: set[str]) -> float:
    """Fast Jaccard similarity for pre-tokenized sets."""
    if not ta or not tb:
        return 0.0
    return len(ta & tb) / len(ta | tb)


def photo_basenames(photos: Any) -> set[str]:
    """Extract lowercased, non-empty URL basenames from a listing's photos JSONB value."""
    if not photos:
        return set()
    items = photos
    if isinstance(photos, str):
        raw = photos.strip()
        if not raw.startswith("["):
            return set()
        try:
            items = json.loads(raw)
        except ValueError:
            return set()
    if not isinstance(items, (list, tuple, set)):
        return set()

    names: set[str] = set()
    for item in items:
        if not isinstance(item, str):
            continue
        cleaned = item.strip()
        if not cleaned:
            continue
        basename = cleaned.rsplit("/", 1)[-1].split("?", 1)[0].split("#", 1)[0].strip().lower()
        if basename:
            names.add(basename)
    return names


def format_reason(reasons: Iterable[str], max_len: int = MAX_REASON_LEN) -> str:
    """Sort, deduplicate, join with '; ', and truncate cleanly to max_len characters."""
    unique_sorted = sorted({r for r in reasons if r})
    joined = "; ".join(unique_sorted)
    if len(joined) <= max_len:
        return joined

    parts: list[str] = []
    used = 0
    for idx, item in enumerate(unique_sorted):
        remaining = len(unique_sorted) - idx
        suffix = f"; ... (+{remaining} more)" if parts else f"... (+{remaining} more)"
        sep = "; " if parts else ""
        if used + len(sep) + len(item) + len(f"; ... (+{remaining - 1} more)") <= max_len:
            parts.append(item)
            used += len(sep) + len(item)
        else:
            if parts:
                return "; ".join(parts) + suffix
            return joined[: max(0, max_len - 3)] + "..."
    return "; ".join(parts)


class _UnionFind:
    """Disjoint-set structure tracking per-component deduplication reasons."""

    def __init__(self) -> None:
        self.parent: dict[int, int] = {}
        self.rank: dict[int, int] = {}
        self.reasons: dict[int, set[str]] = {}

    def _ensure(self, x: int) -> None:
        if x not in self.parent:
            self.parent[x] = x
            self.rank[x] = 0
            self.reasons[x] = set()

    def find(self, x: int) -> int:
        self._ensure(x)
        root = x
        while self.parent[root] != root:
            root = self.parent[root]
        while self.parent[x] != root:
            nxt = self.parent[x]
            self.parent[x] = root
            x = nxt
        return root

    def union(self, a: int, b: int, reason: str) -> None:
        ra = self.find(a)
        rb = self.find(b)
        if ra == rb:
            if reason:
                self.reasons[ra].add(reason)
            return
        if self.rank[ra] < self.rank[rb]:
            ra, rb = rb, ra
        self.parent[rb] = ra
        if self.rank[ra] == self.rank[rb]:
            self.rank[ra] += 1
        self.reasons[ra].update(self.reasons.pop(rb, ()))
        if reason:
            self.reasons[ra].add(reason)

    def components(self) -> list[tuple[list[int], set[str]]]:
        grouped: dict[int, list[int]] = defaultdict(list)
        for node in self.parent:
            grouped[self.find(node)].append(node)
        result: list[tuple[list[int], set[str]]] = []
        for root, members in grouped.items():
            if len(members) >= 2:
                members.sort()
                result.append((members, self.reasons.get(root, set())))
        result.sort(key=lambda item: item[0][0])
        return result


def _overall_sale_kind(parcel_map: dict[str, str]) -> str:
    sale_types = set(parcel_map.values())
    if "portion" in sale_types:
        return "portion"
    if "several" in sale_types or len(parcel_map) > 1:
        return "several"
    return "whole"


def _sale_types_compatible(
    parcel_map_a: dict[str, str],
    parcel_map_b: dict[str, str],
    area_a: Optional[float],
    area_b: Optional[float],
) -> bool:
    kind_a = _overall_sale_kind(parcel_map_a)
    kind_b = _overall_sale_kind(parcel_map_b)
    if kind_a != kind_b:
        return False
    if kind_a == "portion":
        if area_a is not None and area_b is not None and area_a > 0 and area_b > 0:
            diff_ratio = abs(area_a - area_b) / max(area_a, area_b)
            return diff_ratio <= PORTION_AREA_DIFF_RATIO
    return True


def _run_deduplicate(conn: Any) -> dict[str, int]:
    stats = {
        "groups": 0,
        "grouped_listings": 0,
        "tier1_pairs": 0,
        "portal_link_pairs": 0,
        "gmaps_link_pairs": 0,
        "tier2_pairs": 0,
        "pin_on_parcel_pairs": 0,
        "pinless_commune_pairs": 0,
        "propagated_listings": 0,
        "propagated_approx_pins": 0,
        "historical_propagated": 0,
    }

    with conn.cursor() as cur:
        # Step A: Clear previous propagated matches & old duplicate groups.
        cur.execute(
            "DELETE FROM listing_parcel WHERE method = ANY(%s)",
            (list(PROPAGATION_METHODS),),
        )
        cur.execute(
            """
            UPDATE listing l
            SET location_kind = CASE WHEN l.pin_geom IS NOT NULL THEN 'approximate' ELSE 'village' END
            WHERE l.location_kind IN ('exact_parcel', 'portion')
              AND NOT EXISTS (
                  SELECT 1 FROM listing_parcel lp WHERE lp.listing_id = l.id
              )
            """
        )
        cur.execute("DELETE FROM duplicate_group")
        cur.execute("ALTER TABLE listing ADD COLUMN IF NOT EXISTS photo_dhashes JSONB")

        # Load active listings.
        cur.execute(
            """
            SELECT id, portal, external_id, title, description, photos,
                   area_m2, price, currency, location_kind, external_links,
                   commune, (pin_geom IS NOT NULL) AS has_pin,
                   ST_Y(pin_geom) AS pin_lat, ST_X(pin_geom) AS pin_lon,
                   approx_radius_m, photo_dhashes
            FROM listing
            WHERE active = TRUE
            ORDER BY id
            """
        )
        areas: dict[int, Optional[float]] = {}
        prices_by_id: dict[int, tuple[Optional[float], Optional[str]]] = {}
        tokens_by_id: dict[int, set[str]] = {}
        photos_by_id: dict[int, set[str]] = {}
        dhashes_by_id: dict[int, list[str]] = {}
        gmaps_keys_by_id: dict[int, set[str]] = {}
        phones_by_id: dict[int, set[str]] = {}
        commune_by_id: dict[int, str] = {}
        pinless_ids: set[int] = set()
        approx_pin_by_id: dict[int, tuple[float, float, int]] = {}
        portal_by_id: dict[int, str] = {}
        by_key: dict[tuple[str, str], int] = {}
        ext_links_by_id: dict[int, dict[str, str]] = {}
        for row in cur.fetchall():
            (
                lid,
                portal,
                external_id,
                title,
                description,
                photos,
                area_m2,
                price,
                currency,
                loc_kind,
                ext_links,
                commune,
                has_pin,
                pin_lat,
                pin_lon,
                approx_rad,
                raw_dhashes,
            ) = row
            areas[lid] = float(area_m2) if area_m2 is not None else None
            prices_by_id[lid] = (float(price) if price is not None else None, currency)
            combined_text = f"{title or ''} {description or ''}"
            tokens_by_id[lid] = normalize_tokens(combined_text)
            photos_by_id[lid] = photo_basenames(photos)
            if isinstance(raw_dhashes, str):
                try:
                    raw_dhashes = json.loads(raw_dhashes)
                except ValueError:
                    raw_dhashes = None
            if isinstance(raw_dhashes, list) and raw_dhashes:
                dhashes_by_id[lid] = [str(h) for h in raw_dhashes if isinstance(h, str) and len(h) == 16]
            gm_keys = {
                k for u in extract_gmaps_urls(description)
                if (k := normalize_gmaps_key(u))
            }
            if gm_keys:
                gmaps_keys_by_id[lid] = gm_keys
            ph = extract_md_phones(combined_text)
            if ph:
                phones_by_id[lid] = ph
            fc = clean_data._fold_admin(commune)
            if fc:
                commune_by_id[lid] = fc
            if not has_pin or loc_kind == "village":
                pinless_ids.add(lid)
            elif loc_kind == "approximate" and pin_lat is not None and pin_lon is not None:
                approx_pin_by_id[lid] = (float(pin_lat), float(pin_lon), int(approx_rad or 500))
            portal_by_id[lid] = portal
            by_key[(portal, str(external_id))] = lid
            if isinstance(ext_links, str):
                try:
                    ext_links = json.loads(ext_links)
                except ValueError:
                    ext_links = {}
            merged_links: dict[str, str] = {}
            if isinstance(ext_links, dict):
                for k, v in ext_links.items():
                    if k and v is not None and str(v).strip():
                        merged_links[str(k)] = str(v).strip()
            for dp, did in extract_desc_portal_links(description).items():
                if dp != portal:
                    merged_links.setdefault(dp, did)
            if merged_links:
                ext_links_by_id[lid] = merged_links

        # Fold past descriptions (from listing_change) into token sets so edited ads still match duplicates.
        cur.execute(
            """
            SELECT lc.listing_id, lc.old_value
            FROM listing_change lc
            JOIN listing l ON l.id = lc.listing_id
            WHERE l.active = TRUE
              AND lc.field = 'description'
              AND lc.old_value IS NOT NULL
            """
        )
        for lid, old_desc in cur.fetchall():
            if lid in tokens_by_id and old_desc:
                tokens_by_id[lid] |= normalize_tokens(old_desc)

        # Load direct (non-propagated) parcel matches for active listings.
        cur.execute(
            """
            SELECT lp.listing_id, lp.cadastral_code, lp.sale_type
            FROM listing_parcel lp
            JOIN listing l ON l.id = lp.listing_id
            WHERE l.active = TRUE
              AND NOT (lp.method = ANY(%s))
            ORDER BY lp.listing_id, lp.cadastral_code
            """,
            (list(PROPAGATION_METHODS),),
        )
        direct_map: dict[int, dict[str, str]] = defaultdict(dict)
        for lid, code, sale_type in cur.fetchall():
            direct_map[lid][code] = sale_type

        uf = _UnionFind()

        # Step B: Tier 1 — identical non-empty direct cadastral code set + compatible sale_type.
        buckets: dict[frozenset[str], list[int]] = defaultdict(list)
        for lid, parcel_map in direct_map.items():
            if parcel_map:
                buckets[frozenset(parcel_map.keys())].append(lid)

        for _code_set, lids in buckets.items():
            if len(lids) < 2:
                continue
            lids.sort()
            for a_id, b_id in itertools.combinations(lids, 2):
                if _sale_types_compatible(
                    direct_map[a_id],
                    direct_map[b_id],
                    areas.get(a_id),
                    areas.get(b_id),
                ):
                    uf.union(a_id, b_id, "same_parcel")
                    stats["tier1_pairs"] += 1

        # Step B2: Explicit cross-portal links (e.g. Proimobil -> 999.md ID).
        seen_portal_pairs: set[tuple[int, int]] = set()
        for a_id, links in ext_links_by_id.items():
            a_portal = portal_by_id[a_id]
            for target_portal, target_ext_id in links.items():
                b_id = by_key.get((target_portal, target_ext_id))
                if b_id is None or b_id == a_id:
                    continue
                pair_key = (min(a_id, b_id), max(a_id, b_id))
                if pair_key in seen_portal_pairs:
                    continue
                a_direct = direct_map.get(a_id)
                b_direct = direct_map.get(b_id)
                if a_direct and b_direct:
                    if frozenset(a_direct.keys()) != frozenset(b_direct.keys()):
                        continue
                    if not _sale_types_compatible(
                        a_direct, b_direct, areas.get(a_id), areas.get(b_id)
                    ):
                        continue
                area_a = areas.get(a_id)
                area_b = areas.get(b_id)
                if area_a is not None and area_b is not None and area_a > 0 and area_b > 0:
                    if abs(area_a - area_b) / max(area_a, area_b) > PORTION_AREA_DIFF_RATIO:
                        continue
                seen_portal_pairs.add(pair_key)
                uf.union(a_id, b_id, f"portal_link({a_portal}->{target_portal})")
                stats["portal_link_pairs"] += 1

        # Step B3: Shared Google Maps link (catches RO/RU pairs & cross-portal ads with exact same pin URL).
        gmaps_buckets: dict[str, list[int]] = defaultdict(list)
        for lid, keys in gmaps_keys_by_id.items():
            for k in keys:
                gmaps_buckets[k].append(lid)
        seen_gmaps_pairs: set[tuple[int, int]] = set()
        for _gkey, lids in gmaps_buckets.items():
            if len(lids) < 2:
                continue
            lids.sort()
            for a_id, b_id in itertools.combinations(lids, 2):
                pair_key = (a_id, b_id)
                if pair_key in seen_gmaps_pairs:
                    continue
                a_direct = direct_map.get(a_id)
                b_direct = direct_map.get(b_id)
                if a_direct and b_direct:
                    if frozenset(a_direct.keys()) != frozenset(b_direct.keys()):
                        continue
                    if not _sale_types_compatible(
                        a_direct, b_direct, areas.get(a_id), areas.get(b_id)
                    ):
                        continue
                area_a, area_b = areas.get(a_id), areas.get(b_id)
                if area_a and area_b and abs(area_a - area_b) / max(area_a, area_b) > MAX_AREA_DIFF_RATIO:
                    continue
                pa, ca = prices_by_id.get(a_id, (None, None))
                pb, cb = prices_by_id.get(b_id, (None, None))
                if pa and pb and ca and ca == cb and abs(pa - pb) / max(pa, pb) > MAX_PRICE_DIFF_RATIO:
                    continue
                seen_gmaps_pairs.add(pair_key)
                uf.union(a_id, b_id, "shared_gmaps_link+area+price")
                stats["gmaps_link_pairs"] += 1

        # Step C: Tier 2 — multi-signal fallback (never location alone).
        cur.execute(
            """
            SELECT a.id, b.id, ST_Distance(a.pin_geom::geography, b.pin_geom::geography) AS dist_m
            FROM listing a
            JOIN listing b ON a.id < b.id
            WHERE a.active = TRUE AND b.active = TRUE
              AND a.pin_geom IS NOT NULL AND b.pin_geom IS NOT NULL
              AND ST_DWithin(a.pin_geom, b.pin_geom, 0.006)
              AND ST_DWithin(a.pin_geom::geography, b.pin_geom::geography, %s)
              AND a.area_m2 IS NOT NULL AND b.area_m2 IS NOT NULL
              AND a.area_m2 > 0 AND b.area_m2 > 0
              AND ABS(a.area_m2 - b.area_m2) / GREATEST(a.area_m2, b.area_m2) <= %s
              AND a.currency IS NOT NULL AND a.currency = b.currency
              AND a.price IS NOT NULL AND b.price IS NOT NULL
              AND a.price > 0 AND b.price > 0
              AND ABS(a.price - b.price) / GREATEST(a.price, b.price) <= %s
            ORDER BY a.id, b.id
            """,
            (MAX_DISTANCE_M, MAX_AREA_DIFF_RATIO, MAX_PRICE_DIFF_RATIO),
        )
        for a_id, b_id, dist_m in cur.fetchall():
            a_direct = direct_map.get(a_id)
            b_direct = direct_map.get(b_id)
            if a_direct and b_direct:
                if frozenset(a_direct.keys()) != frozenset(b_direct.keys()):
                    # Conflict guard: never merge two ads matched to different parcels.
                    continue
                if not _sale_types_compatible(
                    a_direct, b_direct, areas.get(a_id), areas.get(b_id)
                ):
                    continue

            text_sim = _token_jaccard(
                tokens_by_id.get(a_id, set()),
                tokens_by_id.get(b_id, set()),
            )
            photo_overlap = len(
                photos_by_id.get(a_id, set()) & photos_by_id.get(b_id, set())
            )
            dhash_hit = (
                photo_overlap == 0
                and bool(dhashes_by_id.get(a_id))
                and bool(dhashes_by_id.get(b_id))
                and has_dhash_match(dhashes_by_id[a_id], dhashes_by_id[b_id])
            )
            if text_sim < MIN_TEXT_JACCARD and photo_overlap < MIN_PHOTO_OVERLAP and not dhash_hit:
                continue

            parts = [f"nearby({int(round(dist_m))}m)+area+price"]
            if text_sim >= MIN_TEXT_JACCARD:
                parts.append(f"text({text_sim:.2f})")
            if photo_overlap >= MIN_PHOTO_OVERLAP:
                parts.append(f"photo({photo_overlap})")
            elif dhash_hit:
                parts.append("dhash")
            uf.union(a_id, b_id, "+".join(parts))
            stats["tier2_pairs"] += 1

        # Step C2: Pin-on-parcel — unmatched active ad whose trusted pin falls within 15 m of
        # a matched active ad's direct parcel polygon, with matching area (±5%) and price (±10%).
        cur.execute(
            """
            SELECT a.id, b.id, ROUND(ST_Distance(pr.geom::geography, a.pin_geom::geography)::numeric, 1) AS dist_m
            FROM listing a
            JOIN listing b ON b.active = TRUE AND b.id <> a.id
            JOIN listing_parcel lp ON lp.listing_id = b.id AND NOT (lp.method = ANY(%s))
            JOIN parcel pr ON pr.cadastral_code = lp.cadastral_code
            WHERE a.active = TRUE
              AND a.location_kind = 'approximate'
              AND a.pin_geom IS NOT NULL
              AND NOT EXISTS (SELECT 1 FROM listing_parcel lpa WHERE lpa.listing_id = a.id)
              AND ST_DWithin(pr.geom, a.pin_geom, 0.0003)
              AND ST_DWithin(pr.geom::geography, a.pin_geom::geography, 15)
              AND a.area_m2 IS NOT NULL AND b.area_m2 IS NOT NULL
              AND a.area_m2 > 0 AND b.area_m2 > 0
              AND ABS(a.area_m2 - b.area_m2) / GREATEST(a.area_m2, b.area_m2) <= %s
              AND a.currency IS NOT NULL AND a.currency = b.currency
              AND a.price IS NOT NULL AND b.price IS NOT NULL
              AND a.price > 0 AND b.price > 0
              AND ABS(a.price - b.price) / GREATEST(a.price, b.price) <= %s
            ORDER BY a.id, dist_m ASC, b.id
            """,
            (list(PROPAGATION_METHODS), MAX_AREA_DIFF_RATIO, MAX_PRICE_DIFF_RATIO),
        )
        seen_pop: set[int] = set()
        for a_id, b_id, dist_m in cur.fetchall():
            if a_id in seen_pop:
                continue
            seen_pop.add(a_id)
            uf.union(a_id, b_id, f"pin_on_parcel({dist_m}m)+area+price")
            stats["pin_on_parcel_pairs"] += 1

        # Step C3: Pinless / same-commune high-confidence dedup (covers Proimobil, OkeyImobil,
        # and village-only ads that Step C skips because pin_geom is NULL or demoted).
        by_commune: dict[str, list[int]] = defaultdict(list)
        for lid, comm in commune_by_id.items():
            a_val = areas.get(lid)
            p_val, cur_code = prices_by_id.get(lid, (None, None))
            if a_val and a_val > 0 and p_val and p_val > 0 and cur_code:
                by_commune[comm].append(lid)

        for _comm, lids in by_commune.items():
            if len(lids) < 2:
                continue
            # Sort by area so we only compare close-area pairs in O(N log N)
            lids.sort(key=lambda x: areas[x] or 0.0)
            n = len(lids)
            for i in range(n):
                a_id = lids[i]
                area_a = areas[a_id] or 0.0
                pa, ca = prices_by_id[a_id]
                a_pinless = a_id in pinless_ids
                for j in range(i + 1, n):
                    b_id = lids[j]
                    area_b = areas[b_id] or 0.0
                    if area_b > area_a * (1.0 + PINLESS_AREA_DIFF_RATIO) + 1e-6:
                        break
                    if abs(area_a - area_b) / max(area_a, area_b) > PINLESS_AREA_DIFF_RATIO:
                        continue
                    pb, cb = prices_by_id[b_id]
                    if ca != cb or not pa or not pb:
                        continue
                    if abs(pa - pb) / max(pa, pb) > PINLESS_PRICE_DIFF_RATIO:
                        continue
                    # Only needed when at least one listing has no trusted pin, OR both share an explicit phone
                    shared_phones = phones_by_id.get(a_id, set()) & phones_by_id.get(b_id, set())
                    if not (a_pinless or (b_id in pinless_ids) or shared_phones):
                        continue
                    a_direct = direct_map.get(a_id)
                    b_direct = direct_map.get(b_id)
                    if a_direct and b_direct:
                        if frozenset(a_direct.keys()) != frozenset(b_direct.keys()):
                            continue
                        if not _sale_types_compatible(a_direct, b_direct, area_a, area_b):
                            continue
                    text_sim = _token_jaccard(
                        tokens_by_id.get(a_id, set()),
                        tokens_by_id.get(b_id, set()),
                    )
                    photo_overlap = len(
                        photos_by_id.get(a_id, set()) & photos_by_id.get(b_id, set())
                    )
                    dhash_hit = (
                        photo_overlap == 0
                        and bool(dhashes_by_id.get(a_id))
                        and bool(dhashes_by_id.get(b_id))
                        and has_dhash_match(dhashes_by_id[a_id], dhashes_by_id[b_id])
                    )
                    # Guard against agency boilerplate templates (e.g. Proimobil/Carpatics using identical
                    # generic copy for multiple different plots in the same commune):
                    #   - photo overlap >= 1 or perceptual dHash match is strong on its own
                    #   - text-only match requires DIFFERENT portals, exact area (±1%), exact price (±1%),
                    #     and near-verbatim text (>= 0.88) with >= 18 tokens (rules out short generic templates)
                    #   - phone match requires non-capital commune, exact area (±1%), exact price (±2%),
                    #     and either cross-portal or moderate text similarity (>= 0.30)
                    area_diff = abs(area_a - area_b) / max(area_a, area_b)
                    price_diff = abs(pa - pb) / max(pa, pb)
                    diff_portal = portal_by_id.get(a_id) != portal_by_id.get(b_id)
                    min_toks = min(len(tokens_by_id.get(a_id, ())), len(tokens_by_id.get(b_id, ())))
                    verbatim_text_match = bool(
                        diff_portal
                        and area_diff <= 0.01
                        and price_diff <= 0.01
                        and text_sim >= 0.88
                        and min_toks >= 18
                    )
                    phone_match = bool(
                        shared_phones
                        and _comm != "CHISINAU"
                        and area_diff <= 0.01
                        and price_diff <= 0.02
                        and (diff_portal or text_sim >= 0.30)
                    )
                    if (
                        photo_overlap < MIN_PHOTO_OVERLAP
                        and not dhash_hit
                        and not verbatim_text_match
                        and not phone_match
                    ):
                        continue
                    parts = ["same_commune+area+price"]
                    if phone_match:
                        parts.append("phone")
                    if verbatim_text_match:
                        parts.append(f"text({text_sim:.2f})")
                    if photo_overlap >= MIN_PHOTO_OVERLAP:
                        parts.append(f"photo({photo_overlap})")
                    elif dhash_hit:
                        parts.append("dhash")
                    uf.union(a_id, b_id, "+".join(parts))
                    stats["pinless_commune_pairs"] += 1

        # Step D & E: Write duplicate groups and propagate unanimous direct parcels.
        propagated_ids: set[int] = set()
        components = uf.components()
        for members, reasons in components:
            reason_str = format_reason(reasons)
            cur.execute(
                "INSERT INTO duplicate_group (reason) VALUES (%s) RETURNING id",
                (reason_str,),
            )
            group_id = cur.fetchone()[0]
            cur.executemany(
                "INSERT INTO duplicate_group_member (group_id, listing_id) VALUES (%s, %s)",
                [(group_id, lid) for lid in members],
            )
            stats["groups"] += 1
            stats["grouped_listings"] += len(members)

            distinct_direct_sigs = {
                frozenset(direct_map[lid].items())
                for lid in members
                if direct_map.get(lid)
            }
            if len(distinct_direct_sigs) != 1:
                if len(distinct_direct_sigs) > 1:
                    log.warning(
                        "Skipping parcel propagation for group %s (members=%s): conflicting direct parcel sets",
                        group_id,
                        members,
                    )
                elif len(distinct_direct_sigs) == 0:
                    # No exact parcel yet, but propagate a trusted approximate pin to pinless
                    # (village) twins in this group when all approximate members agree within 500 m.
                    approx_members = [approx_pin_by_id[m] for m in members if m in approx_pin_by_id]
                    village_members = [m for m in members if m in pinless_ids]
                    if approx_members and village_members:
                        approx_members.sort(key=lambda t: t[2])  # tightest radius first
                        best_lat, best_lon, best_rad = approx_members[0]
                        all_close = all(
                            ((lat - best_lat) * 111_170.0) ** 2
                            + ((lon - best_lon) * 111_320.0 * 0.68) ** 2
                            <= 500.0 ** 2
                            for lat, lon, _ in approx_members
                        )
                        if all_close:
                            for vid in village_members:
                                cur.execute(
                                    """
                                    UPDATE listing
                                    SET location_kind = 'approximate',
                                        pin_geom = ST_SetSRID(ST_MakePoint(%s, %s), 4326),
                                        approx_radius_m = %s
                                    WHERE id = %s AND location_kind = 'village'
                                    """,
                                    (best_lon, best_lat, best_rad, vid),
                                )
                                stats["propagated_approx_pins"] += cur.rowcount
                continue

            shared_parcels = sorted(next(iter(distinct_direct_sigs)))
            target_location_kind = (
                "portion"
                if any(sale_type == "portion" for _code, sale_type in shared_parcels)
                else "exact_parcel"
            )

            for lid in members:
                if direct_map.get(lid):
                    continue
                cur.executemany(
                    """
                    INSERT INTO listing_parcel (listing_id, cadastral_code, method, sale_type, finder_version)
                    VALUES (%s, %s, %s, %s, %s)
                    ON CONFLICT (listing_id, cadastral_code) DO NOTHING
                    """,
                    [
                        (lid, code, PROPAGATION_METHOD, sale_type, PROPAGATION_FINDER_VERSION)
                        for code, sale_type in shared_parcels
                    ],
                )
                cur.execute(
                    "UPDATE listing SET location_kind = %s WHERE id = %s",
                    (target_location_kind, lid),
                )
                propagated_ids.add(lid)
                stats["propagated_listings"] += 1

        # Step F: Historical parcel inheritance from expired/inactive matched ads.
        # Copies unanimous direct parcels from expired ads to unmatched active reposts
        # without exposing expired ads in public duplicate_group clusters.
        cur.execute(
            """
            SELECT lp.listing_id, lp.cadastral_code, lp.sale_type
            FROM listing_parcel lp
            JOIN listing l ON l.id = lp.listing_id
            WHERE l.active = FALSE
              AND NOT (lp.method = ANY(%s))
            ORDER BY lp.listing_id, lp.cadastral_code
            """,
            (list(PROPAGATION_METHODS),),
        )
        inactive_direct: dict[int, dict[str, str]] = defaultdict(dict)
        for lid, code, sale_type in cur.fetchall():
            inactive_direct[lid][code] = sale_type

        if inactive_direct:
            hist_candidates: dict[int, set[frozenset[tuple[str, str]]]] = defaultdict(set)
            inactive_tokens_cache: dict[int, set[str]] = {}
            inactive_photos_cache: dict[int, set[str]] = {}

            # F1: Nearby pin + area + (text, photo basename, or perceptual dHash overlap)
            cur.execute(
                """
                SELECT a.id, b.id, b.title, b.description, b.photos, b.photo_dhashes
                FROM listing a
                JOIN listing b ON b.active = FALSE
                WHERE a.active = TRUE
                  AND NOT EXISTS (SELECT 1 FROM listing_parcel lp WHERE lp.listing_id = a.id)
                  AND b.id = ANY(%s)
                  AND a.pin_geom IS NOT NULL AND b.pin_geom IS NOT NULL
                  AND ST_DWithin(a.pin_geom, b.pin_geom, 0.006)
                  AND ST_DWithin(a.pin_geom::geography, b.pin_geom::geography, %s)
                  AND a.area_m2 IS NOT NULL AND b.area_m2 IS NOT NULL
                  AND a.area_m2 > 0 AND b.area_m2 > 0
                  AND ABS(a.area_m2 - b.area_m2) / GREATEST(a.area_m2, b.area_m2) <= %s
                """,
                (list(inactive_direct.keys()), MAX_DISTANCE_M, MAX_AREA_DIFF_RATIO),
            )
            inactive_dhashes_cache: dict[int, list[str]] = {}
            for a_id, b_id, b_title, b_desc, b_photos, b_dhashes in cur.fetchall():
                if b_id not in inactive_tokens_cache:
                    inactive_tokens_cache[b_id] = normalize_tokens(f"{b_title or ''} {b_desc or ''}")
                    inactive_photos_cache[b_id] = photo_basenames(b_photos)
                    if isinstance(b_dhashes, str):
                        try:
                            b_dhashes = json.loads(b_dhashes)
                        except ValueError:
                            b_dhashes = None
                    inactive_dhashes_cache[b_id] = (
                        [str(h) for h in b_dhashes if isinstance(h, str) and len(h) == 16]
                        if isinstance(b_dhashes, list)
                        else []
                    )
                text_sim = _token_jaccard(
                    tokens_by_id.get(a_id, set()),
                    inactive_tokens_cache[b_id],
                )
                photo_overlap = len(
                    photos_by_id.get(a_id, set()) & inactive_photos_cache[b_id]
                )
                dhash_hit = (
                    photo_overlap == 0
                    and bool(dhashes_by_id.get(a_id))
                    and bool(inactive_dhashes_cache.get(b_id))
                    and has_dhash_match(dhashes_by_id[a_id], inactive_dhashes_cache[b_id])
                )
                if text_sim < MIN_TEXT_JACCARD and photo_overlap < MIN_PHOTO_OVERLAP and not dhash_hit:
                    continue
                hist_candidates[a_id].add(frozenset(inactive_direct[b_id].items()))

            # F2: Historical pin-on-parcel — active approximate pin <= 15 m from an expired
            # matched ad's direct parcel polygon + area (±5%) + same currency & price (±10%).
            cur.execute(
                """
                SELECT a.id, b.id
                FROM listing a
                JOIN listing b ON b.active = FALSE AND b.id = ANY(%s)
                JOIN listing_parcel lp ON lp.listing_id = b.id AND NOT (lp.method = ANY(%s))
                JOIN parcel pr ON pr.cadastral_code = lp.cadastral_code
                WHERE a.active = TRUE
                  AND a.location_kind = 'approximate'
                  AND a.pin_geom IS NOT NULL
                  AND NOT EXISTS (SELECT 1 FROM listing_parcel lpa WHERE lpa.listing_id = a.id)
                  AND ST_DWithin(pr.geom, a.pin_geom, 0.0003)
                  AND ST_DWithin(pr.geom::geography, a.pin_geom::geography, 15)
                  AND a.area_m2 IS NOT NULL AND b.area_m2 IS NOT NULL
                  AND a.area_m2 > 0 AND b.area_m2 > 0
                  AND ABS(a.area_m2 - b.area_m2) / GREATEST(a.area_m2, b.area_m2) <= %s
                  AND a.currency IS NOT NULL AND a.currency = b.currency
                  AND a.price IS NOT NULL AND b.price IS NOT NULL
                  AND a.price > 0 AND b.price > 0
                  AND ABS(a.price - b.price) / GREATEST(a.price, b.price) <= %s
                """,
                (
                    list(inactive_direct.keys()),
                    list(PROPAGATION_METHODS),
                    MAX_AREA_DIFF_RATIO,
                    MAX_PRICE_DIFF_RATIO,
                ),
            )
            for a_id, b_id in cur.fetchall():
                hist_candidates[a_id].add(frozenset(inactive_direct[b_id].items()))

            # F3: Historical shared Google Maps link or same-commune pinless repost (area ±3% + strong text/photo/dHash/phone)
            cur.execute(
                """
                SELECT id, title, description, photos, area_m2, price, currency, commune, photo_dhashes
                FROM listing
                WHERE active = FALSE AND id = ANY(%s)
                """,
                (list(inactive_direct.keys()),),
            )
            inact_by_gmaps: dict[str, list[tuple[int, Optional[float]]]] = defaultdict(list)
            inact_by_commune: dict[str, list[tuple[int, float, Optional[float], Optional[str], set[str]]]] = defaultdict(list)
            for b_id, b_title, b_desc, b_photos, b_area, b_price, b_curr, b_comm, b_dhashes in cur.fetchall():
                if b_id not in inactive_tokens_cache:
                    inactive_tokens_cache[b_id] = normalize_tokens(f"{b_title or ''} {b_desc or ''}")
                    inactive_photos_cache[b_id] = photo_basenames(b_photos)
                if b_id not in inactive_dhashes_cache:
                    if isinstance(b_dhashes, str):
                        try:
                            b_dhashes = json.loads(b_dhashes)
                        except ValueError:
                            b_dhashes = None
                    inactive_dhashes_cache[b_id] = (
                        [str(h) for h in b_dhashes if isinstance(h, str) and len(h) == 16]
                        if isinstance(b_dhashes, list)
                        else []
                    )
                b_area_f = float(b_area) if b_area is not None and float(b_area) > 0 else None
                for u in extract_gmaps_urls(b_desc):
                    gk = normalize_gmaps_key(u)
                    if gk:
                        inact_by_gmaps[gk].append((b_id, b_area_f))
                fc = clean_data._fold_admin(b_comm)
                if fc and b_area_f:
                    inact_by_commune[fc].append(
                        (
                            b_id,
                            b_area_f,
                            float(b_price) if b_price is not None else None,
                            b_curr,
                            extract_md_phones(f"{b_title or ''} {b_desc or ''}"),
                        )
                    )

            unmatched_active = [
                lid for lid in areas
                if not direct_map.get(lid) and lid not in propagated_ids and lid not in hist_candidates
            ]
            for a_id in unmatched_active:
                area_a = areas.get(a_id)
                for gk in gmaps_keys_by_id.get(a_id, ()):
                    for b_id, b_area_f in inact_by_gmaps.get(gk, ()):
                        if area_a and b_area_f and abs(area_a - b_area_f) / max(area_a, b_area_f) > MAX_AREA_DIFF_RATIO:
                            continue
                        hist_candidates[a_id].add(frozenset(inactive_direct[b_id].items()))
                if a_id in pinless_ids and area_a and area_a > 0:
                    fc = commune_by_id.get(a_id)
                    pa, ca = prices_by_id.get(a_id, (None, None))
                    a_phones = phones_by_id.get(a_id, set())
                    for b_id, b_area, b_price, b_curr, b_phones in inact_by_commune.get(fc or "", ()):
                        if abs(area_a - b_area) / max(area_a, b_area) > PINLESS_AREA_DIFF_RATIO:
                            continue
                        if pa and b_price and ca and ca == b_curr:
                            if abs(pa - b_price) / max(pa, b_price) > MAX_PRICE_DIFF_RATIO:
                                continue
                        sim = _token_jaccard(tokens_by_id.get(a_id, set()), inactive_tokens_cache[b_id])
                        p_ov = len(photos_by_id.get(a_id, set()) & inactive_photos_cache[b_id])
                        dh_ov = (
                            p_ov == 0
                            and bool(dhashes_by_id.get(a_id))
                            and bool(inactive_dhashes_cache.get(b_id))
                            and has_dhash_match(dhashes_by_id[a_id], inactive_dhashes_cache[b_id])
                        )
                        ph_ov = bool(a_phones & b_phones and fc != "CHISINAU" and sim >= 0.30)
                        if sim >= 0.88 or p_ov >= MIN_PHOTO_OVERLAP or dh_ov or ph_ov:
                            hist_candidates[a_id].add(frozenset(inactive_direct[b_id].items()))

            for a_id, sigs in hist_candidates.items():
                if len(sigs) != 1:
                    continue
                shared_parcels = sorted(next(iter(sigs)))
                target_location_kind = (
                    "portion"
                    if any(sale_type == "portion" for _code, sale_type in shared_parcels)
                    else "exact_parcel"
                )
                cur.executemany(
                    """
                    INSERT INTO listing_parcel (listing_id, cadastral_code, method, sale_type, finder_version)
                    VALUES (%s, %s, %s, %s, %s)
                    ON CONFLICT (listing_id, cadastral_code) DO NOTHING
                    """,
                    [
                        (a_id, code, HISTORICAL_METHOD, sale_type, PROPAGATION_FINDER_VERSION)
                        for code, sale_type in shared_parcels
                    ],
                )
                cur.execute(
                    "UPDATE listing SET location_kind = %s WHERE id = %s",
                    (target_location_kind, a_id),
                )
                stats["historical_propagated"] += 1

    return stats


def demote_default_pins(conn: Any) -> dict[str, int]:
    """Demote misleading whole-city and stacked portal default-centroid pins to ``village``.

    Never touches ``exact_parcel`` or ``portion`` rows and keeps ``pin_geom``
    archived in PostGIS for future parcel-finder runs.
    """
    with conn.cursor() as cur:
        cur.execute(
            """
            UPDATE listing
            SET location_kind = 'village'
            WHERE location_kind = 'approximate'
              AND approx_radius_m >= 3000
            """
        )
        demoted_radius_3000 = cur.rowcount

        cur.execute(
            """
            WITH pin_groups AS (
                SELECT ST_SnapToGrid(l.pin_geom, 0.0001) AS g
                FROM listing l
                LEFT JOIN duplicate_group_member dgm ON dgm.listing_id = l.id
                WHERE l.pin_geom IS NOT NULL
                  AND l.location_kind = 'approximate'
                GROUP BY 1
                HAVING COUNT(DISTINCT COALESCE(dgm.group_id, -l.id)) >= 3
            )
            UPDATE listing l
            SET location_kind = 'village'
            FROM pin_groups pg
            WHERE l.location_kind = 'approximate'
              AND l.pin_geom IS NOT NULL
              AND ST_SnapToGrid(l.pin_geom, 0.0001) = pg.g
            """
        )
        demoted_default_centroids = cur.rowcount

        cur.execute(
            """
            UPDATE listing
            SET location_kind = 'village'
            WHERE location_kind = 'approximate'
              AND pin_geom IS NOT NULL
              AND COALESCE(commune, '') NOT ILIKE 'Chi%in%'
              AND (
                  ST_DWithin(pin_geom, ST_SetSRID(ST_MakePoint(28.8337, 47.0230), 4326), 0.0006)
                  OR ST_DWithin(pin_geom, ST_SetSRID(ST_MakePoint(28.8638, 47.0105), 4326), 0.0006)
              )
            """
        )
        demoted_chisinau_fallback = cur.rowcount

    demoted_out_of_commune = clean_data.demote_out_of_commune_pins(conn)

    return {
        "demoted_radius_3000": demoted_radius_3000,
        "demoted_default_centroids": demoted_default_centroids,
        "demoted_chisinau_fallback": demoted_chisinau_fallback,
        "demoted_out_of_commune": demoted_out_of_commune,
    }


def refresh_terrain_types(conn: Any) -> int:
    """Recompute ``listing.terrain_type`` from cadastral ``land_use``, title, and description."""
    with conn.cursor() as cur:
        cur.execute(
            """
            WITH p_lu AS (
                SELECT lp.listing_id, pr.land_use
                FROM (
                    SELECT lp.listing_id,
                           lp.cadastral_code,
                           ROW_NUMBER() OVER (
                               PARTITION BY lp.listing_id
                               ORDER BY pr.area_m2 DESC NULLS LAST, lp.cadastral_code ASC
                           ) AS rn
                    FROM listing_parcel lp
                    JOIN parcel pr ON pr.cadastral_code = lp.cadastral_code
                ) lp
                JOIN parcel pr ON pr.cadastral_code = lp.cadastral_code
                WHERE lp.rn = 1
            ),
            computed AS (
                SELECT l.id,
                       CASE
                           WHEN COALESCE(p.land_use, '') ~* 'special'
                                OR COALESCE(l.title, '') ~* 'industrial|comercial|depozit|hală|hala|промышл|коммерч' THEN 'commercial'
                           WHEN COALESCE(p.land_use, '') ~* 'grădin|pomicol'
                                OR COALESCE(l.title, '') ~* 'grădin|gradin|pomicol|întovărășir|intovarasir|dacea|садов|дачн' THEN 'garden'
                           WHEN COALESCE(p.land_use, '') ~* 'agricol'
                                OR COALESCE(l.title, '') ~* 'agricol|plantați|plantati|arabil|livadă|livada|viță|pășun|pasun|сельхоз|селькоз' THEN 'agricultural'
                           WHEN COALESCE(l.title, '') ~* 'forestier|pădur|padur|silvic|lângă lac|langa lac|lîngă lac|у озера|лесной' THEN 'forest_water'
                           WHEN COALESCE(p.land_use, '') ~* 'construc'
                                OR COALESCE(l.title, '') ~* 'construc|intravilan|întravilan|под строительств' THEN 'construction'
                           WHEN COALESCE(l.description, '') ~* 'industrial|comercial|depozit|hală|hala|промышл|коммерч' THEN 'commercial'
                           WHEN COALESCE(l.description, '') ~* 'teren grădin|teren gradin|pomicol|întovărășir|intovarasir|lot de vilă|dacea|садов|дачн' THEN 'garden'
                           WHEN COALESCE(l.description, '') ~* 'teren agricol|destinație agricol|destinatie agricol|extravilan|arabil|livadă|livada|сельхоз' THEN 'agricultural'
                           WHEN COALESCE(l.description, '') ~* 'forestier|pădure|padure|lângă lac|langa lac|iaz\\b|у озера' THEN 'forest_water'
                           WHEN COALESCE(l.description, '') ~* 'pentru construc|construcți|constructi|intravilan|întravilan|pentru casă|pentru casa|под строительств' THEN 'construction'
                           ELSE NULL
                       END AS computed_terrain
                FROM listing l
                LEFT JOIN p_lu p ON p.listing_id = l.id
            )
            UPDATE listing l
            SET terrain_type = c.computed_terrain
            FROM computed c
            WHERE l.id = c.id
              AND l.terrain_type IS DISTINCT FROM c.computed_terrain
            """
        )
        return cur.rowcount


def deduplicate(
    conn: Any,
    *,
    manage_transaction: bool = True,
    clean_default_pins: bool = False,
) -> dict[str, int]:
    """Run two-tier deduplication and parcel propagation.

    By default wraps the work in ``pipeline.db.transaction(conn)`` so any
    error rolls back cleanly. Pass ``manage_transaction=False`` when the
    caller already owns the transaction (for example, inside tests that
    roll back after assertions).
    """
    if manage_transaction:
        with transaction(conn):
            pre_stats = clean_data.clean_listing_anomalies(conn) if clean_default_pins else {}
            stats = _run_deduplicate(conn)
            if clean_default_pins:
                stats.update(pre_stats)
                stats.update(demote_default_pins(conn))
                stats["updated_terrain_types"] = refresh_terrain_types(conn)
            return stats
    pre_stats = clean_data.clean_listing_anomalies(conn) if clean_default_pins else {}
    stats = _run_deduplicate(conn)
    if clean_default_pins:
        stats.update(pre_stats)
        stats.update(demote_default_pins(conn))
        stats["updated_terrain_types"] = refresh_terrain_types(conn)
    return stats


def main(argv: Optional[list[str]] = None) -> int:
    parser = argparse.ArgumentParser(
        description="Run two-tier listing deduplication and parcel propagation."
    )
    parser.add_argument(
        "--dsn",
        default=config.DATABASE_URL,
        help="PostgreSQL connection string (default: pipeline.config.DATABASE_URL).",
    )
    args = parser.parse_args(argv)

    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s: %(message)s",
    )

    conn = get_conn(args.dsn)
    try:
        stats = deduplicate(conn, clean_default_pins=True)
    finally:
        conn.close()

    print(json.dumps(stats, indent=2, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
