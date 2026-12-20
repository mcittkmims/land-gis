"""Where is the ad's village?  The ad's district (999 feature 7) and village (feature 8) are looked up in the
national address register (cadastru_data:adresa_point); the village's address points give its centre and size.
Used when the ad's pin is missing, imprecise (district default, zoom <= 11) or far from the stated village."""
import json, math, os, re, sys, unicodedata
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import screenshot_match as sm  # noqa: E402

ADMIN = re.compile(r"^(SAT|COM|OR|ORAS|MUN|S)\.?\s+(.+)$")


def fold(s):
    s = "".join(c for c in unicodedata.normalize("NFKD", s or "") if not unicodedata.combining(c)).upper()
    return re.sub(r"\s+", " ", re.sub(r"[^A-Z0-9 ]", " ", s)).strip()            # hyphens too: STEFAN-VODA = STEFAN VODA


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
    if not isinstance(d, dict) or not isinstance(l, dict):
        return None, None
    return fold(re.sub(r"\b(mun|r-nul|raionul)\.?", "", d.get("translated") or "", flags=re.I)), fold(l.get("translated"))


def territory(ad):
    """-> dict(geom=commune territory, village=built-up area or None, name) or None"""
    dist, loc = _district(ad)
    if not dist or not loc:
        return None
    gag = dist in ("COMRAT", "CEADIR LUNGA", "VULCANESTI")                    # districts of UTA Gagauzia
    in_d = lambda e: bool(e["parts"]) and (dist in e["parts"][0] or (gag and "GAGAUZIA" in e["parts"][0]))
    vill = [e for e in _layer("UAT1_intravelan") if in_d(e) and e["admin"] and e["admin"][-1] == loc]
    uat = [e for e in _layer("UAT1") if in_d(e)]
    if vill:
        v = max(vill, key=lambda e: e["geom"].area)["geom"]
        c = v.representative_point()
        terr = [e for e in uat if e["geom"].contains(c)]
        return dict(geom=terr[0]["geom"] if terr else v.buffer(1500), village=v, name=loc)
    terr = [e for e in uat if e["admin"] and loc in e["admin"]]
    if terr:
        return dict(geom=terr[0]["geom"], village=None, name=loc)
    return None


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
