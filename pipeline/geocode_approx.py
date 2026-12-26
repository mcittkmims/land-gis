"""Local approximate geocoder for ``location_kind = 'village'`` listings.

Upgrades pinless/demoted ``Locality only`` listings to accurate ``approximate``
circles using zero-API-cost local data on bazzite, strictly bounded to each
listing's official Moldova UAT1 commune polygon so pins can never land in the
wrong village:
  1. Valid 7-digit cadastral sector codes in title/description (via parcels.sqlite).
  2. Named streets in title/locality/description matched against PostGIS ``osm_road``
     within the listing's UAT1 commune.
  3. Garden co-ops (``Î.P.`` / ``I.P.``) & residential zones matched against OSM
     ``allotments`` / ``residential`` polygons (``osm_place``) plus tight clusters
     self-learned from our own already-matched listings.
"""

from __future__ import annotations

from collections import defaultdict
import logging
import math
import os
from pathlib import Path
import re
import sqlite3
from typing import Any, Optional

from psycopg2.extras import execute_values

from . import clean_data, config
from .db import get_conn, transaction
from .enrich_streets import DEFAULT_GPKG_PATH, _gpkg_blob_to_wkb
from .parcel_finder import locality as loc_mod

log = logging.getLogger(__name__)

# Street name extraction after explicit street prefix
_STREET_EXTRACT_RE = re.compile(
    r"(?<!\w)(?:str\.|strada|șos\.|şos\.|sos\.|șoseaua|şoseaua|soseaua|bd\.|bulevard(?:ul)?|str-la|stradela|ул\.|улица|шоссе|бул\.)"
    r"\s*([0-9A-Za-zĂÂÎȘȚăâîșțŞŢşţА-Яа-яЁё][0-9A-Za-zĂÂÎȘȚăâîșțŞŢşţА-Яа-яЁё\s.\-]{2,40})",
    re.IGNORECASE,
)
_STREET_STOP_RE = re.compile(
    r"\b(?:nr|no|km|m|ari|ar|ha|eur|euro|lei|mdl|pret|preț|teren\w*|lot\w*|casa|casă|vanzare|vânzare|vinde|ofer\w*|"
    r"suprafat\w*|suprafaț\w*|total\w*|amplasat\w*|situat\w*|deschidere|prima|linie|toate|comunicat\w*|"
    r"langa|lângă|aproape|sector\w*|zona|zonă|com|sat|or|mun|chisinau|chișinău|straseni|strășeni|ialoveni|orhei|criuleni|"
    r"cu|in|în|din|la|pe|pentru|direct|acces|drum|asfalt\w*|construc\w*|agricol\w*|pomicol\w*)\b",
    re.IGNORECASE,
)
_ROAD_PREFIX_STRIP_RE = re.compile(
    r"^(?:STR|STRADA|SOS|SOSEAUA|BD|BULEVARDUL|BULEVARD|STR LA|STRADELA|UL|ULITA|SOSE)\s+",
    re.IGNORECASE,
)

# Garden co-op (Întovărășire Pomicolă) extraction — require word boundary after short prefixes so
# "ipotecar" / "строительство" never false-match.
_COOP_EXTRACT_RE = re.compile(
    r"(?<!\w)(?:î\.?\s*p\.?(?!\w)|i\.?\s*p\.?(?!\w)|întovărășir\w*\s+pomicol\w*|intovarasir\w*\s+pomicol\w*|с/т(?!\w)|с\.т\.?(?!\w)|сот(?!\w))"
    r"[\s:«\"'„“\-]*([A-Za-zĂÂÎȘȚăâîșțŞŢşţА-Яа-яЁё][A-Za-zĂÂÎȘȚăâîșțŞŢşţА-Яа-яЁё0-9\s\-]{2,32})",
    re.IGNORECASE,
)
_HIGHWAY_REF_RE = re.compile(
    r"(?:traseu\w*|drum\w*|șos\.|sos\.|șoseaua|soseaua|magistral\w*|трасс\w*)\W{0,18}\b([MR]\s?\d{1,2})\b"
    r"|\b([MR]\d{1,2})\b\W{0,12}(?:traseu|prima linie|chișinău|chisinau|orhei|bălți|balti|hîncești|hincesti|leu[sș]eni)",
    re.IGNORECASE,
)

# Distinct Moldova neighborhoods / sectors / constituent sub-villages to match directly in text
_CHISINAU_SECTORS = {
    "TELECENTRU": (46.9985, 28.8240, 900),
    "SCULENI": (47.0435, 28.8075, 900),
    "POSTA VECHE": (47.0585, 28.8420, 900),
    "SCHINOASA": (46.9795, 28.8170, 750),
    "MALINA MICA": (47.0010, 28.8455, 700),
    "PETRICANI": (47.0510, 28.8210, 800),
    "CIOCANA": (47.0445, 28.8885, 1200),
    "BUIUCANI": (47.0320, 28.7860, 1200),
    "BOTANICA": (46.9860, 28.8620, 1200),
    "RISCANI": (47.0470, 28.8565, 1100),
    "CENTRU": (47.0225, 28.8355, 1000),
    "POIANA DOMNEASCA": (47.0235, 28.7535, 550),
}
_COOP_PREFIX_STRIP_RE = re.compile(
    r"^(?:IP|I P|INTOVARASIREA POMICOLA|INTOVARASIRE POMICOLA|SOT|PK SOT|ST)\s+",
    re.IGNORECASE,
)
_COOP_NOISE_TOKENS = {
    "LA", "DIN", "IN", "DE", "CU", "PE", "SI", "SAU", "TEREN", "LOT", "LOTURI",
    "VANZARE", "VINDE", "ARI", "AR", "HA", "PRET", "CASA", "CONSTRUCTIE",
    "CONSTRUCTII", "GRADINA", "POMICOL", "POMICOLA", "SECTOR", "ZONA",
    "LANGA", "APROAPE", "DRUM", "ACCES", "APA", "GAZ", "LUMINA", "COMUNICATII",
    "CHISINAU", "DURLESTI", "TRUSENI", "DUMBRAVA", "BACIOI", "BUBUIECI",
    "TOHATIN", "COLONITA", "SINGERA", "COJUSNA", "SURUCENI", "STAUCENI",
    "CODRU", "CIORESCU", "CRICOVA", "BUDESTI", "GRATIESTI", "GHIDIGHICI",
    "IALOVENI", "STRASENI", "ORHEI", "CRIULENI", "ANENII", "NOI",
}

_SECTOR7_RE = re.compile(r"(?<!\d)(\d{7})(?!\d)")


def fold_name(raw: Optional[str]) -> str:
    return loc_mod.fold(raw or "")


def extract_street_candidates(text: Optional[str]) -> list[str]:
    """Extract normalized street-core names (e.g. ``'TRICOLORULUI'``, ``'MUNCESTI'``).

    Handles intersections (``str. Poștei și str. Tudor``) and trailing prose so
    both full names and clean shorter prefixes are returned.
    """
    if not text:
        return []
    out: list[str] = []
    seen: set[str] = set()
    for m in _STREET_EXTRACT_RE.finditer(text):
        raw_seg = re.split(r"[,;!?()\n\r/|*]+", m.group(1), maxsplit=1)[0].strip()
        # Split on " și " / " si " / " и " unless it's "Ștefan cel Mare și Sfânt"
        sub_segs = (
            [raw_seg]
            if re.search(r"cel\s+mare\s+[sș]i\s+sf", raw_seg, re.I)
            else re.split(r"\s+(?:și|si|и)\s+(?:str\.?|strada|șos\.?|sos\.?|bd\.?)?", raw_seg, flags=re.I)
        )
        for seg in sub_segs:
            seg = seg.strip()
            stop = _STREET_STOP_RE.search(seg)
            if stop:
                seg = seg[: stop.start()].strip()
            seg = re.sub(r"\s+\d+[A-Za-z]?(?:/\d+)?$", "", seg).strip()
            folded = _ROAD_PREFIX_STRIP_RE.sub("", fold_name(seg)).strip()
            words = [w for w in folded.split() if len(w) >= 2]
            if not words or len(folded) < 4:
                continue
            for k in range(min(len(words), 4), 0, -1):
                core = " ".join(words[:k])
                if len(core) >= 4 and (k >= 2 or len(core) >= 5) and core not in seen:
                    seen.add(core)
                    out.append(core)
    return out


def extract_highway_refs(text: Optional[str]) -> list[str]:
    if not text:
        return []
    out: list[str] = []
    seen: set[str] = set()
    for m in _HIGHWAY_REF_RE.finditer(text):
        ref = re.sub(r"\s+", "", (m.group(1) or m.group(2) or "").upper())
        if ref and ref not in seen:
            seen.add(ref)
            out.append(ref)
    return out


def extract_coop_candidates(text: Optional[str]) -> list[str]:
    """Extract normalized garden co-op (Î.P.) names from listing text."""
    if not text:
        return []
    out: list[str] = []
    seen: set[str] = set()
    for m in _COOP_EXTRACT_RE.finditer(text):
        seg = re.split(r"[,;!?()\n\r/|*\"'»”]+", m.group(1), maxsplit=1)[0].strip()
        folded = _COOP_PREFIX_STRIP_RE.sub("", fold_name(seg)).strip()
        words: list[str] = []
        for w in folded.split():
            if w in _COOP_NOISE_TOKENS:
                break
            if len(w) >= 2:
                words.append(w)
            if len(words) >= 3:
                break
        if not words:
            continue
        # Try longest phrase first, then 1-word distinctive name (>= 5 chars)
        for k in range(len(words), 0, -1):
            cand = " ".join(words[:k])
            if len(cand) >= 4 and (k >= 2 or len(cand) >= 5) and cand not in seen:
                seen.add(cand)
                out.append(cand)
    return out


def ensure_place_schema(conn: Any) -> None:
    with conn.cursor() as cur:
        cur.execute(
            """
            CREATE TABLE IF NOT EXISTS osm_place (
                id SERIAL PRIMARY KEY,
                name TEXT NOT NULL,
                fclass TEXT,
                geom GEOMETRY(Geometry, 4326) NOT NULL
            );
            """
        )
        cur.execute(
            "CREATE INDEX IF NOT EXISTS idx_osm_place_geom ON osm_place USING GIST (geom);"
        )


def load_osm_places(conn: Any, gpkg_path: Path = DEFAULT_GPKG_PATH, force: bool = False) -> int:
    ensure_place_schema(conn)
    with conn.cursor() as cur:
        cur.execute("SELECT COUNT(*) FROM osm_place;")
        existing = int(cur.fetchone()[0])
        if existing > 2000 and not force:
            return existing

    if not gpkg_path.exists():
        log.warning("OSM GeoPackage not found at %s; skipping osm_place load", gpkg_path)
        return 0

    sq = sqlite3.connect(f"file:{gpkg_path}?mode=ro", uri=True)
    rows = sq.execute(
        """
        SELECT name, fclass, geom
        FROM gis_osm_landuse_a_free
        WHERE fclass IN ('allotments', 'residential', 'industrial', 'commercial')
          AND name IS NOT NULL AND TRIM(name) <> '' AND geom IS NOT NULL
        """
    ).fetchall()
    rows += sq.execute(
        """
        SELECT name, fclass, geom
        FROM gis_osm_places_free
        WHERE fclass IN ('suburb', 'neighbourhood', 'quarter', 'hamlet', 'locality', 'village')
          AND name IS NOT NULL AND TRIM(name) <> '' AND geom IS NOT NULL
        """
    ).fetchall()
    sq.close()

    batch: list[tuple[str, str | None, bytes]] = []
    for name, fclass, blob in rows:
        wkb_bytes = _gpkg_blob_to_wkb(blob)
        if wkb_bytes:
            batch.append((str(name).strip(), str(fclass) if fclass else None, wkb_bytes))

    with conn.cursor() as cur:
        cur.execute("TRUNCATE TABLE osm_place RESTART IDENTITY;")
        chunk = 2000
        for i in range(0, len(batch), chunk):
            execute_values(
                cur,
                "INSERT INTO osm_place (name, fclass, geom) VALUES %s",
                batch[i : i + chunk],
                template="(%s, %s, ST_SetSRID(ST_GeomFromWKB(%s), 4326))",
            )
        cur.execute("ANALYZE osm_place;")
    log.info("Loaded %d named Moldova OSM places/allotments/suburbs into PostGIS", len(batch))
    return len(batch)


def _commune_bbox_wgs84(
    uat1: clean_data.Uat1Index,
    portal: Optional[str],
    district: Optional[str],
    commune: Optional[str],
) -> Optional[tuple[float, float, float, float]]:
    entries = uat1.match_entries(portal=portal, district=district, commune=commune)
    if not entries:
        return None
    minx = min(e["b"][0] for e in entries)
    miny = min(e["b"][1] for e in entries)
    maxx = max(e["b"][2] for e in entries)
    maxy = max(e["b"][3] for e in entries)
    # Small 0.005 deg (~450 m) buffer for roads/co-ops right on commune borders
    return minx - 0.005, miny - 0.005, maxx + 0.005, maxy + 0.005


def _haversine_m(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    dlat = (lat2 - lat1) * 111_170.0
    dlon = (lon2 - lon1) * 111_320.0 * math.cos(math.radians((lat1 + lat2) / 2.0))
    return math.hypot(dlat, dlon)


def _build_learned_coop_index(conn: Any) -> dict[tuple[str, str], tuple[float, float, int]]:
    """Learn (commune, coop_name) -> (lat, lon, radius_m) from tight clusters of matched listings."""
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT l.commune, l.title, l.locality, l.description,
                   ST_Y(ST_Centroid(ST_Union(pr.geom))) AS lat,
                   ST_X(ST_Centroid(ST_Union(pr.geom))) AS lon
            FROM listing l
            JOIN listing_parcel lp ON lp.listing_id = l.id
            JOIN parcel pr ON pr.cadastral_code = lp.cadastral_code
            WHERE l.commune IS NOT NULL
              AND (COALESCE(l.title, '') || ' ' || COALESCE(l.locality, '') || ' ' || COALESCE(l.description, ''))
                  ~* '(î\\.?\\s*p\\.?|i\\.?\\s*p\\.?|întovărășir|intovarasir|с/?т|сот)'
            GROUP BY l.id
            """
        )
        pts_by_key: dict[tuple[str, str], list[tuple[float, float]]] = defaultdict(list)
        for commune, title, locality, desc, lat, lon in cur.fetchall():
            fc = clean_data._fold_admin(commune)
            if not fc or lat is None or lon is None:
                continue
            txt = f"{title or ''} {locality or ''} {desc or ''}"
            for cname in extract_coop_candidates(txt):
                pts_by_key[(fc, cname)].append((float(lat), float(lon)))

    learned: dict[tuple[str, str], tuple[float, float, int]] = {}
    for key, pts in pts_by_key.items():
        if len(pts) < 2:
            continue
        lats = sorted(p[0] for p in pts)
        lons = sorted(p[1] for p in pts)
        med_lat = lats[len(lats) // 2]
        med_lon = lons[len(lons) // 2]
        dists = sorted(_haversine_m(med_lat, med_lon, p[0], p[1]) for p in pts)
        # Keep only genuinely tight co-op clusters (80th percentile <= 900 m)
        p80 = dists[min(len(dists) - 1, int(0.8 * len(dists)))]
        if p80 <= 900.0:
            radius = int(max(250, min(600, round(p80 + 150, -1))))
            learned[key] = (med_lat, med_lon, radius)
    return learned


def _lookup_sector_wgs84(
    sq_cur: sqlite3.Cursor,
    to_wgs: Any,
    sector: str,
) -> Optional[tuple[float, float, int]]:
    from shapely import wkb

    rows = sq_cur.execute(
        "SELECT wkb FROM parcels WHERE code >= ? AND code < ? LIMIT 400",
        (sector, sector + "\ufffd"),
    ).fetchall()
    if not rows:
        return None
    xs, ys = [], []
    for (blob,) in rows:
        try:
            c = wkb.loads(blob).centroid
            xs.append(c.x)
            ys.append(c.y)
        except Exception:  # noqa: BLE001
            continue
    if not xs:
        return None
    xs.sort()
    ys.sort()
    cx = xs[len(xs) // 2]
    cy = ys[len(ys) // 2]
    dists = sorted(math.hypot(x - cx, y - cy) for x, y in zip(xs, ys))
    p80 = dists[min(len(dists) - 1, int(0.8 * len(dists)))]
    lon, lat = to_wgs.transform(cx, cy)
    if not (45.2 <= lat <= 48.6 and 26.5 <= lon <= 30.3):
        return None
    radius = int(max(350, min(900, round(p80 + 100, -1))))
    return float(lat), float(lon), radius


def geocode_village_listings(
    conn: Any,
    *,
    parcels_sqlite: Path = config.PARCELS_SQLITE,
) -> dict[str, int]:
    """Upgrade ``location_kind = 'village'`` listings via sector, OSM street/intersection, co-op, and neighborhood matching."""
    stats = {
        "sector_upgraded": 0,
        "intersection_upgraded": 0,
        "street_upgraded": 0,
        "coop_upgraded": 0,
        "neighborhood_upgraded": 0,
    }
    uat1 = clean_data.load_uat1_index()
    if uat1 is None:
        return stats

    ensure_place_schema(conn)
    learned_coops = _build_learned_coop_index(conn)

    # Preload OSM roads and OSM places into memory indexed by folded core name (fast < 1s)
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT name,
                   ST_Y(ST_Centroid(geom)) AS lat,
                   ST_X(ST_Centroid(geom)) AS lon,
                   ST_YMin(geom), ST_YMax(geom), ST_XMin(geom), ST_XMax(geom)
            FROM osm_road
            """
        )
        roads_by_name: dict[str, list[tuple[float, float, float, float, float, float]]] = defaultdict(list)
        road_token_index: dict[str, set[str]] = defaultdict(set)
        for name, lat, lon, y0, y1, x0, x1 in cur.fetchall():
            core = _ROAD_PREFIX_STRIP_RE.sub("", fold_name(name)).strip()
            if len(core) >= 4 and lat is not None and lon is not None:
                roads_by_name[core].append((float(lat), float(lon), float(y0), float(y1), float(x0), float(x1)))
                for tok in core.split():
                    if len(tok) >= 4:
                        road_token_index[tok].add(core)

        cur.execute(
            """
            SELECT name, fclass,
                   ST_Y(ST_Centroid(geom)) AS lat,
                   ST_X(ST_Centroid(geom)) AS lon,
                   CASE
                     WHEN GeometryType(geom) IN ('POLYGON', 'MULTIPOLYGON')
                     THEN SQRT(GREATEST(ST_Area(geom::geography), 10000) / PI())
                     ELSE 400.0
                   END AS eq_r
            FROM osm_place
            """
        )
        places_by_name: dict[str, list[tuple[float, float, float, str]]] = defaultdict(list)
        place_token_index: dict[str, set[str]] = defaultdict(set)
        for name, fclass, lat, lon, eq_r in cur.fetchall():
            core = _COOP_PREFIX_STRIP_RE.sub("", fold_name(name)).strip()
            if len(core) >= 4 and lat is not None and lon is not None:
                places_by_name[core].append((float(lat), float(lon), float(eq_r or 350.0), str(fclass or "")))
                for tok in core.split():
                    if len(tok) >= 4:
                        place_token_index[tok].add(core)

        cur.execute(
            """
            SELECT id, portal, district, commune, locality, title, description
            FROM listing
            WHERE active = TRUE
              AND location_kind = 'village'
              AND NOT EXISTS (SELECT 1 FROM listing_parcel lp WHERE lp.listing_id = listing.id)
            ORDER BY id
            """
        )
        targets = cur.fetchall()

    def _find_road_segs_in_bbox(sc: str, minx: float, miny: float, maxx: float, maxy: float):
        # 1. Exact core match
        segs = [s for s in roads_by_name.get(sc, ()) if minx <= s[1] <= maxx and miny <= s[0] <= maxy]
        if segs:
            return segs
        # 2. Unique token-subset match inside this commune (e.g. "31 AUGUST" -> "31 AUGUST 1989",
        #    "STEFAN CEL MARE" -> "STEFAN CEL MARE SI SFINT", "EMINESCU" -> "MIHAI EMINESCU")
        sc_toks = [t for t in sc.split() if len(t) >= 4]
        if not sc_toks:
            return []
        cand_names = set(road_token_index.get(sc_toks[0], ()))
        for t in sc_toks[1:]:
            cand_names &= road_token_index.get(t, set())
        matched_names = []
        all_segs = []
        for cname in cand_names:
            c_segs = [s for s in roads_by_name[cname] if minx <= s[1] <= maxx and miny <= s[0] <= maxy]
            if c_segs:
                matched_names.append(cname)
                all_segs.extend(c_segs)
        return all_segs if len(matched_names) == 1 else []

    sq_con = None
    sq_cur = None
    to_wgs = None
    if parcels_sqlite.is_file():
        from pyproj import Transformer

        sq_con = sqlite3.connect(f"file:{parcels_sqlite}?mode=ro", uri=True)
        sq_cur = sq_con.cursor()
        to_wgs = Transformer.from_crs("EPSG:4026", "EPSG:4326", always_xy=True)

    updates: list[tuple[float, float, int, int]] = []
    try:
        for lid, portal, district, commune, locality, title, desc in targets:
            bbox = _commune_bbox_wgs84(uat1, portal, district, commune)
            fc = clean_data._fold_admin(commune)
            full_text = f"{locality or ''}\n{title or ''}\n{desc or ''}"
            folded_full = fold_name(full_text)
            placed: Optional[tuple[float, float, int, str]] = None

            # 1. Explicit 7-digit cadastral sector in text
            if sq_cur is not None and to_wgs is not None and bbox is not None:
                for smatch in _SECTOR7_RE.finditer(full_text):
                    sec = smatch.group(1)
                    if sec.startswith(("06", "07", "373")):
                        continue
                    hit = _lookup_sector_wgs84(sq_cur, to_wgs, sec)
                    if hit:
                        lat, lon, rad = hit
                        if bbox[0] <= lon <= bbox[2] and bbox[1] <= lat <= bbox[3]:
                            placed = (lat, lon, rad, "sector")
                            break

            # 2. Local OSM street (and street intersection!) inside listing's UAT1 commune
            if placed is None and bbox is not None:
                minx, miny, maxx, maxy = bbox
                # Narrow Chișinău city bbox to stated sector if present (allows matching long arterials!)
                eff_bbox = (minx, miny, maxx, maxy)
                if fc == "CHISINAU":
                    for sec_name, (slat, slon, srad) in _CHISINAU_SECTORS.items():
                        if sec_name in folded_full and sec_name != "POIANA DOMNEASCA":
                            d_deg = (srad + 800) / 111_000.0
                            eff_bbox = (slon - d_deg * 1.4, slat - d_deg, slon + d_deg * 1.4, slat + d_deg)
                            break

                matched_roads: list[tuple[str, list[tuple[float, float, float, float, float, float]]]] = []
                for sc in extract_street_candidates(full_text):
                    segs = _find_road_segs_in_bbox(sc, *eff_bbox)
                    if segs:
                        matched_roads.append((sc, segs))

                # 2a. Street intersection: two distinct roads passing within 200 m -> tight 150 m circle!
                if len(matched_roads) >= 2:
                    best_pair = None
                    for i in range(len(matched_roads)):
                        for j in range(i + 1, len(matched_roads)):
                            if matched_roads[i][0] in matched_roads[j][0] or matched_roads[j][0] in matched_roads[i][0]:
                                continue
                            for sa in matched_roads[i][1][:40]:
                                for sb in matched_roads[j][1][:40]:
                                    d = _haversine_m(sa[0], sa[1], sb[0], sb[1])
                                    if d <= 200.0 and (best_pair is None or d < best_pair[0]):
                                        best_pair = (d, (sa[0] + sb[0]) / 2.0, (sa[1] + sb[1]) / 2.0)
                    if best_pair is not None:
                        placed = (best_pair[1], best_pair[2], 180, "intersection")

                # 2b. Single matched street within commune (or Chișinău sector)
                if placed is None:
                    for _sc, segs in matched_roads:
                        lat_c = sum(s[0] for s in segs) / len(segs)
                        lon_c = sum(s[1] for s in segs) / len(segs)
                        s_miny = min(s[2] for s in segs)
                        s_maxy = max(s[3] for s in segs)
                        s_minx = min(s[4] for s in segs)
                        s_maxx = max(s[5] for s in segs)
                        span_m = _haversine_m(s_miny, s_minx, s_maxy, s_maxx)
                        if span_m <= 3200.0:
                            rad = int(max(200, min(600, round(span_m / 2.0 + 100, -1))))
                            placed = (lat_c, lon_c, rad, "street")
                            break

            # 3. Garden co-op (Î.P.) via self-learned clusters OR OSM allotments/places (exact or unique token)
            if placed is None and (bbox is not None or fc):
                for cc in extract_coop_candidates(full_text):
                    if fc and (fc, cc) in learned_coops:
                        lat_c, lon_c, rad = learned_coops[(fc, cc)]
                        placed = (lat_c, lon_c, rad, "coop")
                        break
                    if bbox is not None:
                        minx, miny, maxx, maxy = bbox
                        phits = [
                            p for p in places_by_name.get(cc, ())
                            if minx <= p[1] <= maxx and miny <= p[0] <= maxy
                        ]
                        if not phits:
                            ctoks = [t for t in cc.split() if len(t) >= 4]
                            if ctoks:
                                cnames = set(place_token_index.get(ctoks[0], ()))
                                for t in ctoks[1:]:
                                    cnames &= place_token_index.get(t, set())
                                for cn in cnames:
                                    phits.extend(
                                        p for p in places_by_name[cn]
                                        if minx <= p[1] <= maxx and miny <= p[0] <= maxy
                                    )
                        if len(phits) == 1:
                            lat_c, lon_c, eq_r, _fc = phits[0]
                            rad = int(max(250, min(550, round(eq_r + 100, -1))))
                            placed = (lat_c, lon_c, rad, "coop")
                            break

            # 4. Named Chișinău sector / sub-neighborhood (e.g. Poiana Domnească, Telecentru, Schinoasa,
            #    Sculeni, Poșta Veche) or named constituent sub-village inside a multi-village commune
            #    (e.g. Cheltuitori inside Tohatin, Dobrogea/Revaca inside Sîngera, Bîc/Humulești inside Bubuieci)
            if placed is None:
                if fc in ("CHISINAU", "DURLESTI", "CODRU"):
                    for sec_name, (slat, slon, srad) in _CHISINAU_SECTORS.items():
                        if sec_name == "CENTRU" and fc != "CHISINAU":
                            continue
                        if sec_name in ("BUIUCANI", "CIOCANA", "BOTANICA", "RISCANI", "CENTRU") and fc != "CHISINAU":
                            continue
                        if re.search(rf"\b{re.escape(sec_name)}\b", folded_full):
                            # Check locality/title (avoid matching "la 5 minute de Botanica" in description)
                            head_folded = fold_name(f"{locality or ''} {title or ''}")
                            if re.search(rf"\b{re.escape(sec_name)}\b", head_folded) or sec_name == "POIANA DOMNEASCA":
                                placed = (slat, slon, srad, "neighborhood")
                                break
                if placed is None and bbox is not None and fc:
                    minx, miny, maxx, maxy = bbox
                    head_folded = fold_name(f"{locality or ''} {title or ''}")
                    # Match distinct OSM sub-village / residential zone name appearing in locality/title
                    # (different from the commune name itself)
                    for pname, plist in places_by_name.items():
                        if pname == fc or len(pname) < 5:
                            continue
                        if not re.search(rf"\b{re.escape(pname)}\b", head_folded):
                            continue
                        phits = [
                            p for p in plist
                            if minx <= p[1] <= maxx and miny <= p[0] <= maxy and p[3] in ("allotments", "residential", "suburb", "neighbourhood", "quarter", "hamlet", "village")
                        ]
                        if len(phits) == 1:
                            lat_c, lon_c, eq_r, _fcl = phits[0]
                            rad = int(max(300, min(700, round(eq_r + 120, -1))))
                            placed = (lat_c, lon_c, rad, "neighborhood")
                            break

            if placed is not None:
                lat_p, lon_p, rad_p, kind_tag = placed
                updates.append((lon_p, lat_p, rad_p, lid))
                stats[f"{kind_tag}_upgraded"] += 1
    finally:
        if sq_con is not None:
            sq_con.close()

    if updates:
        with conn.cursor() as cur:
            cur.executemany(
                """
                UPDATE listing
                SET location_kind = 'approximate',
                    pin_geom = ST_SetSRID(ST_MakePoint(%s, %s), 4326),
                    approx_radius_m = %s
                WHERE id = %s
                  AND location_kind = 'village'
                """,
                updates,
            )

    return stats


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    conn = get_conn(config.DATABASE_URL)
    try:
        with transaction(conn):
            load_osm_places(conn)
            stats = geocode_village_listings(conn)
            log.info("Approximate village geocoding complete: %s", stats)
            print(stats)
    finally:
        conn.close()


if __name__ == "__main__":
    main()
