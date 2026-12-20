"""Find the cadastral parcel shown (highlighted in green) on an e-Cadastru screenshot, without a number in the text.

Routes, in order:
  A  label: sector code(s) printed on the map + parcel label inside the green outline -> full cadastral number
  B  shape: compare the green outline (scaled to metres) with every parcel in the visible sector(s),
            or near the ad's pin when no sector code is visible; tie-break with the surrounding parcel lines.

usage: screenshot_match.py GT_JSON OCR_JSONL CACHE_DIR
GT_JSON comes from gt_download.py; the true code is used ONLY for scoring at the end.
"""
import json, math, os, re, sys, time, urllib.parse, urllib.request
import cv2, numpy as np
from pyproj import Transformer
from shapely.geometry import Polygon, shape, box
from shapely.affinity import translate
from shapely.strtree import STRtree

CACHE = os.environ.get("PF_CACHE", os.path.join(os.path.dirname(os.path.abspath(__file__)), "cache"))
os.makedirs(CACHE, exist_ok=True)
WFS = "https://geodata.gov.md/geoserver/cadastru_data/wfs"
TO_MD = Transformer.from_crs("EPSG:4326", "EPSG:4026", always_xy=True)


# ---------------------------------------------------------------- cadastre access (cached)
def wfs(params, key):
    path = os.path.join(CACHE, re.sub(r"[^\w.-]", "_", key) + ".json")
    if os.path.exists(path):
        return json.load(open(path))
    if os.environ.get("PF_PARCELS_LOCAL", "1") == "1":       # our own copy of the parcels (parcels_local.py)
        import parcels_local
        feats = parcels_local.query(params)
        if feats is not None:
            return feats
    q = {"service": "WFS", "version": "2.0.0", "request": "GetFeature", "outputFormat": "application/json",
         "typeNames": "cadastru_data:terenuri", "propertyName": "codcadastral,aria,geom"}
    q.update(params)
    for i in range(3):
        try:
            req = urllib.request.Request(WFS + "?" + urllib.parse.urlencode(q),
                                         headers={"User-Agent": "land-gis-research/0.1", "Referer": "https://geodata.gov.md/"})
            feats = json.load(urllib.request.urlopen(req, timeout=180)).get("features", [])
            json.dump(feats, open(path, "w"))
            time.sleep(1)
            return feats
        except Exception as e:  # noqa: BLE001
            err = e
            time.sleep(4 * (i + 1))
    print("    WFS failed:", key, err)
    return None


def parcels(feats):
    out = []
    for f in feats or []:
        try:
            g = shape(f["geometry"])
            if not g.is_valid:
                g = g.buffer(0)
            out.append((f["properties"].get("codcadastral"), g))
        except Exception:  # noqa: BLE001
            pass
    return out


def sector_parcels(sector):
    return parcels(wfs({"CQL_FILTER": f"codcadastral LIKE '{sector}%'", "count": "20000"}, f"sector_{sector}"))


def pin_parcels(lat, lon, r=1000):
    x, y = TO_MD.transform(lon, lat)
    return parcels(wfs({"bbox": f"{x-r},{y-r},{x+r},{y+r},EPSG:4026", "count": "20000"}, f"pin_{lat:.5f}_{lon:.5f}_{r}"))


def codes_exist(codes):
    if not codes:
        return set()
    lst = ",".join(f"'{c}'" for c in sorted(codes))
    feats = wfs({"CQL_FILTER": f"codcadastral IN ({lst})", "propertyName": "codcadastral"}, "exist_" + "_".join(sorted(codes))[:150])
    return {f["properties"]["codcadastral"] for f in feats or []}


# ---------------------------------------------------------------- screenshot analysis
def masks(img):
    hsv = cv2.cvtColor(img, cv2.COLOR_BGR2HSV)
    h, s, v = hsv[..., 0], hsv[..., 1], hsv[..., 2]
    green = ((h > 45) & (h < 80) & (s > 140) & (v > 140)).astype(np.uint8)
    yellow = ((h > 22) & (h < 38) & (s > 140) & (v > 170)).astype(np.uint8)
    return green, yellow


def highlight_polygon(green):
    """Largest closed thin green outline -> polygon in pixel coords."""
    g = cv2.morphologyEx(green, cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8))
    cnts, _ = cv2.findContours(g, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    best = None
    for c in cnts:
        filled = cv2.contourArea(c)
        if filled < 300:
            continue
        line_px = cv2.countNonZero(cv2.drawContours(np.zeros_like(g), [c], -1, 1, -1) & g)
        if line_px / filled > 0.6:          # a filled green blob (grass), not an outline
            continue
        if best is None or filled > best[0]:
            best = (filled, c)
    if best is None:
        long = [c for c in cnts if cv2.arcLength(c, False) > 150]
        if not long:
            return None
        c = cv2.convexHull(max(long, key=lambda c: cv2.arcLength(c, False)))
        a = cv2.contourArea(c)
        if a < 300 or cv2.countNonZero(cv2.drawContours(np.zeros_like(g), [c], -1, 1, -1) & g) / a > 0.3:
            return None
        best = (a, c)
    c = best[1]
    approx = cv2.approxPolyDP(c, 0.01 * cv2.arcLength(c, True), True)
    pts = [(float(p[0][0]), float(p[0][1])) for p in approx]
    return Polygon(pts) if len(pts) >= 3 else None


def read_text(items, poly):
    sectors, labels, scale = set(), [], None
    marks = []
    for it in items:
        t = it["text"].replace(" ", "").replace("O", "0").replace("o", "0")
        cx, cy = it["x"] + it["w"] / 2, it["y"] + it["h"] / 2
        for m in re.finditer(r"(?<!\d)(\d{7})(?!\d)", t):
            sectors.add(m.group(1))
        if re.fullmatch(r"\d{2,4}", t) and poly is not None and poly.buffer(2).contains(Polygon([(cx-1, cy-1), (cx+1, cy-1), (cx+1, cy+1), (cx-1, cy+1)])):
            labels.append(t)
        m = re.fullmatch(r"(\d+)(m|м)", t)
        if m:
            marks.append((int(m.group(1)), cx, cy))
    # scale bar: two distance marks on the same line
    for a in marks:
        for b in marks:
            if b[0] > a[0] and abs(a[2] - b[2]) < 15 and b[1] > a[1]:
                mpp = (b[0] - a[0]) / (b[1] - a[1])
                if 0.02 < mpp < 20:
                    scale = mpp
    return sectors, labels, scale


def to_metres(poly_px, mpp):
    """Pixel polygon -> metre polygon (y up), centred on its centroid."""
    c = poly_px.centroid
    return Polygon([((x - c.x) * mpp, -(y - c.y) * mpp) for x, y in poly_px.exterior.coords])


def iou(a, b):
    a = translate(a, -a.centroid.x, -a.centroid.y)
    b = translate(b, -b.centroid.x, -b.centroid.y)
    a = a if a.is_valid else a.buffer(0)          # self-crossing outline from a noisy screenshot
    b = b if b.is_valid else b.buffer(0)
    try:
        inter = a.intersection(b).area
        return inter / (a.union(b).area or 1)
    except Exception:  # noqa: BLE001
        return 0.0


def context_cost(dist, poly_px, mpp, cand, tree, geoms):
    """Mean distance (px) from rendered neighbour boundaries to drawn lines in the screenshot."""
    H, W = dist.shape
    cx_m, cy_m = cand.centroid.x, cand.centroid.y
    cx_p, cy_p = poly_px.centroid.x, poly_px.centroid.y
    ext = box(cx_m - (cx_p) * mpp, cy_m - (H - cy_p) * mpp, cx_m + (W - cx_p) * mpp, cy_m + cy_p * mpp)
    vals = []
    for idx in tree.query(ext):
        g = geoms[idx]
        for ring in ([g.exterior] if g.geom_type == "Polygon" else [p.exterior for p in g.geoms]):
            L = ring.length
            for k in range(0, int(L / max(mpp * 4, 0.5)) + 1):
                p = ring.interpolate(min(k * mpp * 4, L))
                px = int((p.x - cx_m) / mpp + cx_p)
                py = int(-(p.y - cy_m) / mpp + cy_p)
                if 0 <= px < W and 0 <= py < H:
                    vals.append(min(dist[py, px], 25))
    return float(np.mean(vals)) if len(vals) > 30 else 25.0


def match_screenshot(path, items, ad):
    img = cv2.imread(path)
    if img is None:
        return None
    green, yellow = masks(img)
    if yellow.mean() < 0.003:
        return None                                    # not a cadastre-map screenshot
    poly = highlight_polygon(green)
    if poly is None or poly.area < 300:
        return None
    sectors, labels, mpp = read_text(items, poly)
    info = dict(photo=os.path.basename(path), sectors=sorted(sectors), labels=labels, mpp=mpp)

    # Route A: sector code + label inside the outline
    label_found = set()
    if sectors and labels:
        cand = {s + l.zfill(4) for s in sectors for l in labels}
        label_found = codes_exist(cand)
        if len(label_found) == 1:
            return dict(info, route="A label", code=next(iter(label_found)), score=1.0)

    # Route B: shape (+ context) within visible sectors, else near the pin
    pool = []
    for s in sectors:
        pool += sector_parcels(s) or []
    where = "sector"
    if not pool and ad.get("pin"):
        pool = pin_parcels(ad["pin"]["lat"], ad["pin"]["lon"]) or []
        where = "pin"
    if not pool:
        return dict(info, route="B none", code=None, score=0)
    if mpp is None:
        if not ad.get("area"):
            return dict(info, route="B no scale", code=None, score=0)
        mpp = math.sqrt(ad["area"] / poly.area)       # scale from the ad's stated area
        info["mpp_from"] = "ad area"
    shot = to_metres(poly, mpp)
    geoms = [g for _, g in pool]
    tree = STRtree(geoms)
    lines = cv2.dilate(((green | yellow) > 0).astype(np.uint8), np.ones((2, 2), np.uint8))
    dist = cv2.distanceTransform(1 - lines, cv2.DIST_L2, 3)
    scored = []
    for code, g in pool:
        if not (0.6 < g.area / shot.area < 1.6):
            continue
        s_iou = iou(shot, g)
        if s_iou < 0.55:
            continue
        scored.append([code, s_iou, None])
    scored.sort(key=lambda r: -r[1])
    for r in scored[:40]:
        g = geoms[[c for c, _ in pool].index(r[0])]
        r[2] = context_cost(dist, poly, mpp, g, tree, geoms)
    top = sorted(scored[:40], key=lambda r: (r[2], -r[1]))
    if label_found:                                   # several label readings exist: let the shape decide
        codes = [c for c, _ in pool]
        lab = []
        for c in label_found:
            if c in codes:
                g = geoms[codes.index(c)]
                lab.append([c, iou(shot, g), context_cost(dist, poly, mpp, g, tree, geoms)])
        lab = [r for r in lab if r[1] >= 0.5]
        if lab:
            lab.sort(key=lambda r: (r[2], -r[1]))
            return dict(info, route="A label+shape", code=lab[0][0], iou=round(lab[0][1], 2),
                        ctx=round(lab[0][2], 2), n=len(pool), ranked=[r[0] for r in lab])
    if not top:
        return dict(info, route=f"B {where}", code=None, score=0, n=len(pool))
    gap = (top[1][2] - top[0][2]) if len(top) > 1 else 25.0
    return dict(info, route=f"B {where}", code=top[0][0], iou=round(top[0][1], 2),
                ctx=round(top[0][2], 2), gap=round(gap, 2), n=len(pool),
                ranked=[r[0] for r in top[:10]])


if __name__ == "__main__":
    GT, OCR = sys.argv[1], sys.argv[2]
    gt = {a["id"]: a for a in json.load(open(GT))}
    ocr = {}
    for line in open(OCR):
        o = json.loads(line)
        ocr[os.path.basename(o["path"])] = o["items"]

    summary = dict(ads=0, with_screenshot=0, solved=0, right=0, wrong=0, truth_in_top10=0)
    by_route = {}
    for ad_id, ad in gt.items():
        summary["ads"] += 1
        results = []
        for p in ad["files"]:
            r = match_screenshot(p, ocr.get(os.path.basename(p), []), ad)
            if r:
                results.append(r)
        if not results:
            continue
        summary["with_screenshot"] += 1
        # prefer a label hit; otherwise the shape result with the best context fit
        labelled = [r for r in results if r["route"] == "A label"]
        shaped = sorted([r for r in results if r.get("code") and r["route"].startswith("B")],
                        key=lambda r: (r.get("ctx", 99), -r.get("iou", 0)))
        best = labelled[0] if labelled else (shaped[0] if shaped else results[0])
        truth = ad["code"]
        ok = best.get("code") == truth
        # confidence rule, frozen after the first (tuning) set: label hit, or a clear shape + context win
        accepted = bool(best.get("code")) and (best["route"].startswith("A") or (
            (best.get("iou") or 0) >= 0.9 and (best.get("ctx") or 99) <= 9 and (best.get("gap") or 0) >= 2))
        if accepted:
            summary["accepted_right" if ok else "accepted_wrong"] = summary.get("accepted_right" if ok else "accepted_wrong", 0) + 1
        best["route"] = best["route"] + (" ACCEPT" if accepted else "")
        in10 = any(truth in (r.get("ranked") or [r.get("code")]) for r in results)
        route = best["route"]
        by_route.setdefault(route, [0, 0])
        if best.get("code"):
            summary["solved"] += 1
            summary["right" if ok else "wrong"] += 1
            by_route[route][0 if ok else 1] += 1
        summary["truth_in_top10"] += in10
        print(f"{ad_id}: truth {truth} | {route:10} -> {best.get('code')} {'RIGHT' if ok else 'wrong'} "
              f"| sectors {best.get('sectors')} labels {best.get('labels')} mpp {best.get('mpp')} "
              f"iou {best.get('iou')} ctx {best.get('ctx')} gap {best.get('gap')} pool {best.get('n')}")

    print("\nSUMMARY", summary)
    print("by route [right, wrong]:", by_route)
