"""Where is the ad's village?  The ad's district (999 feature 7) and village (feature 8) are looked up in the
national address register (cadastru_data:adresa_point); the village's address points give its centre and size.
Used when the ad's pin is missing, imprecise (district default, zoom <= 11) or far from the stated village."""
import json, math, os, re, sys, unicodedata
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import screenshot_match as sm  # noqa: E402

ADMIN = re.compile(r"^(SAT|COM|OR|ORAS|MUN|S)\.?\s+(.+)$")

# Common Russian/Cyrillic -> Romanian place-name aliases in Moldova
_RU_PLACE_ALIASES = {
    "КИШИНЕВ": "CHISINAU",
    "КИШИНЁВ": "CHISINAU",
    "ДУРЛЕШТЫ": "DURLESTI",
    "ДУРЛЕШТЬ": "DURLESTI",
    "СТАВЧЕНЫ": "STAUCENI",
    "СТАВЧЕНЬ": "STAUCENI",
    "ТРУШЕНЫ": "TRUSENI",
    "ТРУШЕНЬ": "TRUSENI",
    "ДУМБРАВА": "DUMBRAVA",
    "БЭЧОЙ": "BACIOI",
    "БАЧОЙ": "BACIOI",
    "БУБУЕЧЬ": "BUBUIECI",
    "БУБУЕЧИ": "BUBUIECI",
    "ТОХАТИН": "TOHATIN",
    "КОЛОНИЦА": "COLONITA",
    "СЫНЖЕРА": "SINGERA",
    "КОЖУШНА": "COJUSNA",
    "ГИДИГИЧ": "GHIDIGHICI",
    "КОДРУ": "CODRU",
    "ЯЛОВЕНЫ": "IALOVENI",
    "ЯЛОВЕНЬ": "IALOVENI",
    "СТРАШЕНЫ": "STRASENI",
    "СТРАШЕНЬ": "STRASENI",
    "ОРГЕЕВ": "ORHEI",
    "ОРХЕЙ": "ORHEI",
    "КРИУЛЯНЫ": "CRIULENI",
    "КРИУЛЕНЬ": "CRIULENI",
    "АНЕНИЙ НОЙ": "ANENII NOI",
    "НОВЫЕ АНЕНЫ": "ANENII NOI",
    "ХЫНЧЕШТЫ": "HINCESTI",
    "ХЫНЧЕШТЬ": "HINCESTI",
    "СУРУЧЕНЫ": "SURUCENI",
    "ПЕРЕСЕЧИНА": "PERESECINA",
    "ЧОРЕСКУ": "CIORESCU",
    "КРИКОВА": "CRICOVA",
    "ВАТРА": "VATRA",
    "ВАДУЛ ЛУЙ ВОДЭ": "VADUL LUI VODA",
    "ВАДУЛ ЛУЙ ВОДА": "VADUL LUI VODA",
    "ГРЭТИЕШТЬ": "GRATIESTI",
    "ГРАТИЕШТЫ": "GRATIESTI",
    "СЫНДЖЕРЕЙ": "SINGEREI",
    "РЫШКАНЫ": "RISCANI",
    "РЫШКАНЬ": "RISCANI",
    "БЕЛЬЦЫ": "BALTI",
    "КАГУЛ": "CAHUL",
    "УНГЕНЫ": "UNGHENI",
    "СОРОКА": "SOROCA",
    "КАУШАНЫ": "CAUSENI",
    "ЕДИНЕЦ": "EDINET",
    "ФЛОРЕШТЫ": "FLORESTI",
    "ФАЛЕШТЫ": "FALESTI",
    "ДРОКИЯ": "DROCHIA",
    "НИСПОРЕНЫ": "NISPORENI",
    "ТЕЛЕНЕШТЫ": "TELENESTI",
    "КАЛАРАШ": "CALARASI",
    "КОМРАТ": "COMRAT",
    "БЫК": "BIC",
    "ГУРА БЫКУЛУЙ": "GURA BICULUI",
    "ЗЫМБРЕНЬ": "ZIMBRENI",
    "ЗЫМБРЕНЫ": "ZIMBRENI",
    "ДОБРОДЖА": "DOBROGEA",
    "РЕВАКА": "REVACA",
    "БУДЕШТЫ": "BUDESTI",
    "БУДЕШТЬ": "BUDESTI",
    "КРУЗЕШТЫ": "CRUZESTI",
    "КРУЗЕШТЬ": "CRUZESTI",
    "ДАНЧЕНЫ": "DANCENI",
    "ДАНЧЕНЬ": "DANCENI",
    "СОЧИТЕНЬ": "SOCITENI",
    "БАРДАР": "BARDAR",
    "МАГДАЧЕШТЫ": "MAGDACESTI",
    "МАГДАЧЕШТЬ": "MAGDACESTI",
    "ГОЯН": "GOIAN",
    "ПОРУМБЕНЬ": "PORUMBENI",
    "РАТУШ": "RATUS",
    "ФЛОРЕНЬ": "FLORENI",
    "ФЛОРЕНЫ": "FLORENI",
    "СЫНГЕРА": "SINGERA",
}

_CYR_TO_LAT = str.maketrans({
    "А": "A", "Б": "B", "В": "V", "Г": "G", "Д": "D", "Е": "E", "Ё": "E",
    "Ж": "J", "З": "Z", "И": "I", "Й": "I", "К": "C", "Л": "L", "М": "M",
    "Н": "N", "О": "O", "П": "P", "Р": "R", "С": "S", "Т": "T", "У": "U",
    "Ф": "F", "Х": "H", "Ц": "T", "Ч": "C", "Ш": "S", "Щ": "S", "Ъ": "",
    "Ы": "I", "Ь": "", "Э": "E", "Ю": "U", "Я": "A",
})


def fold(s):
    if not s:
        return ""
    # Normalize Romanian â/Â -> î/Î BEFORE NFKD stripping so Sângera == Sîngera, Hâncești == Hîncești, Bâc == Bîc
    txt = str(s).replace("â", "î").replace("Â", "Î")
    # Handle Cyrillic Moldova locality names
    upper_raw = re.sub(r"\s+", " ", re.sub(r"[-–—.,]", " ", txt.upper())).strip()
    upper_raw = re.sub(r"^(МУН|Р Н|РАЙОН|С|Г|КОМ)\s+", "", upper_raw).strip()
    if upper_raw in _RU_PLACE_ALIASES:
        txt = _RU_PLACE_ALIASES[upper_raw]
    elif any("\u0400" <= ch <= "\u04ff" for ch in upper_raw):
        txt = upper_raw.translate(_CYR_TO_LAT)
    out = "".join(c for c in unicodedata.normalize("NFKD", txt) if not unicodedata.combining(c)).upper()
    return re.sub(r"\s+", " ", re.sub(r"[^A-Z0-9 ]", " ", out)).strip()            # hyphens too: STEFAN-VODA = STEFAN VODA


def fields(ad):
    fe = {}
    for g in (json.loads(ad["text"]).get("groups") or []):
        for c in g.get("controls") or []:
            ft = c.get("feature") or {}
            fe[ft.get("id")] = ft.get("value")
    return fe


def village(ad):
    """-> dict(x, y, radius, n, name) or None"""
    fe = fields(ad)
    d, l = fe.get(7), fe.get(8)
    if not isinstance(d, dict) or not isinstance(l, dict):
        return None
    dist = fold(re.sub(r"\b(mun|r-nul|raionul)\.?", "", d.get("translated") or "", flags=re.I))
    loc = fold(l.get("translated"))
    if not dist or not loc:
        return None
    feats = sm.wfs({"typeNames": "cadastru_data:adresa_point", "propertyName": "gfullname_up,geom", "count": "5000",
                    "cql_filter": f"gfullname_up ILIKE '%{dist}%' AND gfullname_up ILIKE '%{loc}%'"},
                   f"vill_{dist}_{loc}".replace(" ", "_")) or []
    pts = []
    for f in feats:
        parts = [fold(p) for p in (f["properties"].get("gfullname_up") or "").split(",")]
        admin = [m.group(2) for p in parts if (m := ADMIN.match(p))]
        if admin and admin[-1] == loc and any(dist in p for p in parts[:2]):
            pts.append(f["geometry"]["coordinates"][:2])
    if len(pts) < 5:
        return None
    a = np.array(pts, float)
    x, y = np.median(a[:, 0]), np.median(a[:, 1])
    r = float(np.percentile(np.hypot(a[:, 0] - x, a[:, 1] - y), 90))
    return dict(x=float(x), y=float(y), radius=r, n=len(pts), name=loc)


def pin_xy(ad):
    p = ad.get("pin")
    if not p or "lat" not in p:
        return None
    return sm.TO_MD.transform(p["lon"], p["lat"])


def pin_zoom(ad):
    p = fields(ad).get(3)
    return p.get("zoom") if isinstance(p, dict) else None


# ---------------------------------------------------------------- commune territories (UAT1) and village areas
_layers = {}


def _layer(name):
    """cadastru_data:UAT1 (commune territories, fields included) / UAT1_intravelan (village built-up areas)."""
    if name not in _layers:
        from shapely.geometry import shape
        path = os.path.join(sm.CACHE, f"layer_{name}.json")
        if not os.path.exists(path):
            import urllib.request
            url = (f"https://geodata.gov.md/geoserver/cadastru_data/wfs?service=WFS&version=2.0.0&request=GetFeature"
                   f"&typeNames=cadastru_data:{name}&outputFormat=application/json")
            data = urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "land-gis-research/0.1", "Referer": "https://geodata.gov.md/"}),
                                          timeout=900).read()
            open(path, "wb").write(data)
        out = []
        for f in json.load(open(path))["features"]:
            p = f["properties"]
            full = fold(p.get("gfullname_up") or p.get("name_up") or p.get("name") or "")
            parts = [q.strip() for q in full.split(" , ")] if " , " in full else [q.strip() for q in (p.get("gfullname_up") or p.get("name_up") or "").split(",")]
            parts = [fold(q) for q in parts]
            admin = [m.group(2) for q in parts if (m := ADMIN.match(q))]
            g = shape(f["geometry"])
            out.append(dict(parts=parts, admin=admin, geom=g if g.is_valid else g.buffer(0)))
        _layers[name] = out
    return _layers[name]


def _district(ad):
    fe = fields(ad)
    d, l = fe.get(7), fe.get(8)
    dist = None
    loc = None
    if isinstance(d, dict):
        dist = fold(re.sub(r"\b(mun|r-nul|raionul)\.?", "", d.get("translated") or "", flags=re.I)) or None
    if isinstance(l, dict):
        loc = fold(re.sub(r"\b(mun|r-nul|raionul|com|sat|or|oras|s)\.?", "", l.get("translated") or "", flags=re.I)) or None
    if dist in ("SUBURBII", "SUBURBIE", "SUBURBS", "ALTE", "ALTELE"):
        dist = "CHISINAU" if dist.startswith("SUBURB") else None
    return dist, loc


_uat1_local_cache = None


def _uat1_local_territory(dist, loc, pin_pt=None):
    """Fallback to bundled pipeline/parcel_finder/uat1_bounds.json (WGS84 -> EPSG:4026)."""
    global _uat1_local_cache
    if _uat1_local_cache is None:
        path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "uat1_bounds.json")
        if os.path.exists(path):
            _uat1_local_cache = json.load(open(path, "r", encoding="utf-8"))
        else:
            _uat1_local_cache = []
    if not _uat1_local_cache or not loc:
        return None
    from shapely.geometry import Polygon
    from shapely.ops import unary_union

    cands = [e for e in _uat1_local_cache if any(fold(n) == loc for n in e.get("n", ()))]
    if dist and dist != loc:
        gag = dist in ("COMRAT", "CEADIR LUNGA", "CIADIR LUNGA", "VULCANESTI")
        by_d = [e for e in cands if fold(e.get("d", "")) == dist or (gag and "GAGAUZIA" in fold(e.get("d", "")))]
        if by_d:
            cands = by_d
    if not cands:
        return None

    def _to_4026(entry):
        polys = []
        for ring in entry.get("r", ()):
            if len(ring) >= 3:
                pts = [sm.TO_MD.transform(pt[0], pt[1]) for pt in ring]
                p = Polygon(pts)
                if not p.is_valid:
                    p = p.buffer(0)
                if not p.is_empty:
                    polys.append(p)
        return unary_union(polys) if polys else None

    if len(cands) == 1:
        g = _to_4026(cands[0])
        return dict(geom=g, village=None, name=loc) if g is not None else None
    if pin_pt is not None:
        scored = []
        for e in cands:
            g = _to_4026(e)
            if g is not None:
                scored.append((g.distance(pin_pt), g))
        if scored:
            scored.sort(key=lambda r: r[0])
            if scored[0][0] <= 15000:
                return dict(geom=scored[0][1], village=None, name=loc)
    # Prefer Chișinău suburb if ambiguous and one entry is in Chișinău
    ch = [e for e in cands if fold(e.get("d", "")) == "CHISINAU"]
    if len(ch) == 1:
        g = _to_4026(ch[0])
        return dict(geom=g, village=None, name=loc) if g is not None else None
    return None


def territory(ad):
    """-> dict(geom=commune territory, village=built-up area or None, name) or None"""
    dist, loc = _district(ad)
    if not loc:
        return None
    from shapely.geometry import Point
    pxy = pin_xy(ad)
    pin_pt = Point(pxy) if pxy else None

    def _lookup(use_dist):
        try:
            intrav = _layer("UAT1_intravelan")
            uat_all = _layer("UAT1")
        except Exception:  # noqa: BLE001
            return None
        if use_dist:
            gag = use_dist in ("COMRAT", "CEADIR LUNGA", "CIADIR LUNGA", "VULCANESTI")
            in_d = lambda e: bool(e["parts"]) and (use_dist in e["parts"][0] or (gag and "GAGAUZIA" in e["parts"][0]))
            vill = [e for e in intrav if in_d(e) and e["admin"] and e["admin"][-1] == loc]
            uat = [e for e in uat_all if in_d(e)]
        else:
            vill = [e for e in intrav if e["admin"] and e["admin"][-1] == loc]
            uat = uat_all

        if vill:
            if len(vill) > 1 and pin_pt is not None:
                v = min(vill, key=lambda e: e["geom"].distance(pin_pt))["geom"]
            elif len(vill) > 1 and not use_dist:
                # Ambiguous across multiple districts without a pin: only accept if unique district
                dists = {e["parts"][0] for e in vill if e["parts"]}
                if len(dists) > 1:
                    return None
                v = max(vill, key=lambda e: e["geom"].area)["geom"]
            else:
                v = max(vill, key=lambda e: e["geom"].area)["geom"]
            c = v.representative_point()
            terr = [e for e in uat if e["geom"].contains(c)]
            return dict(geom=terr[0]["geom"] if terr else v.buffer(1500), village=v, name=loc)

        terr = [e for e in uat if e["admin"] and loc in e["admin"]]
        if terr:
            if len(terr) == 1:
                return dict(geom=terr[0]["geom"], village=None, name=loc)
            if pin_pt is not None:
                best = min(terr, key=lambda e: e["geom"].distance(pin_pt))
                if best["geom"].distance(pin_pt) <= 15000:
                    return dict(geom=best["geom"], village=None, name=loc)
        return None

    # 1. Exact (district, locality) match when district is distinct from locality
    if dist and dist != loc:
        hit = _lookup(dist)
        if hit:
            return hit
    # 2. Fallback: match locality across all Moldova (handles CasaMare/AccesImobil district=None
    #    and Carpatics suburbs where district == commune e.g. Dumbrava/Colonița)
    hit = _lookup(None)
    if hit:
        return hit
    # 3. Fallback: bundled uat1_bounds.json (includes all constituent villages like Dumbrava, Cheltuitori)
    return _uat1_local_territory(dist, loc, pin_pt=pin_pt)


def search_windows(ad, half=1500, step=2000, max_windows=16):
    """Square windows (cx, cy, half) covering the ad's commune territory, nearest the village first."""
    t = territory(ad)
    if not t:
        return []
    from shapely.geometry import box
    g = t["geom"]
    x0, y0, x1, y1 = g.bounds
    c = (t["village"] or g).centroid
    xs = list(np.arange(x0 + half * 0.6, x1 - half * 0.6 + 1, step)) or [(x0 + x1) / 2]
    ys = list(np.arange(y0 + half * 0.6, y1 - half * 0.6 + 1, step)) or [(y0 + y1) / 2]
    wins = [(float(x), float(y)) for x in xs for y in ys if box(x - half, y - half, x + half, y + half).intersects(g)]
    wins.sort(key=lambda w: (w[0] - c.x) ** 2 + (w[1] - c.y) ** 2)
    return [(x, y, half) for x, y in wins[:max_windows]]


def pin_trusted(ad):
    """The pin can stand for the plot's area: precise zoom and inside (or near) the stated commune."""
    p, z = pin_xy(ad), pin_zoom(ad)
    if p is None or (z is not None and z <= 11):
        return False
    t = territory(ad)
    if not t:
        return True
    from shapely.geometry import Point
    return t["geom"].distance(Point(p)) <= 500
