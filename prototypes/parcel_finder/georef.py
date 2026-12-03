"""Locate a cadastre-map screenshot on the real cadastre by matching its parcel-line pattern.

georeference(img, items, ad) -> dict(x0, y1, mpp, score, label_check=(agree, total), ...) or None
    ground X = x0 + u * mpp ; ground Y = y1 - v * mpp   for screenshot pixel (u, v)   (EPSG:4026, metres)

Search: north-up, unknown scale (or from the scale bar), translation by template matching with a
bidirectional chamfer score (screenshot lines must lie on cadastre lines AND cadastre lines must appear
in the screenshot). Coarse search over the whole region, then refinement at full resolution.
Verification: OCR'd parcel labels must fall inside parcels whose number ends with that label.
"""
import math, os, re, sys
import cv2, numpy as np
from shapely.geometry import Point, shape
from shapely.strtree import STRtree

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import screenshot_match as sm  # noqa: E402
import marking  # noqa: E402

CLIP = 6.0          # chamfer distance cap (working pixels)


def region_parcels(x0, y0, x1, y1):
    feats = sm.wfs({"bbox": f"{x0:.0f},{y0:.0f},{x1:.0f},{y1:.0f},EPSG:4026", "count": "40000",
                    "propertyName": "codcadastral,geom"}, f"bbox_{x0:.0f}_{y0:.0f}_{x1:.0f}_{y1:.0f}") or []
    out = []
    for f in feats:
        try:
            g = shape(f["geometry"])
            out.append((f["properties"]["codcadastral"], g if g.is_valid else g.buffer(0)))
        except Exception:  # noqa: BLE001
            pass
    return out


def screenshot_lines(img):
    hsv = cv2.cvtColor(img, cv2.COLOR_BGR2HSV)
    h, s, v = hsv[..., 0], hsv[..., 1], hsv[..., 2]
    y = (h > 20) & (h < 38) & (s > 120) & (v > 150)                   # cadastre parcel lines
    g = (h > 45) & (h < 80) & (s > 140) & (v > 140)                   # e-Cadastru selection (also a boundary)
    m = (y | g).astype(np.uint8)
    # keep thin structures only (drop filled areas)
    blobs = cv2.morphologyEx(m, cv2.MORPH_OPEN, np.ones((7, 7), np.uint8))
    return m & (1 - blobs)


def render(pool, x0, y1, mpp, w, h):
    out = np.zeros((h, w), np.uint8)
    for _, g in pool:
        for poly in ([g] if g.geom_type == "Polygon" else list(g.geoms)):
            pts = np.array([[(x - x0) / mpp, (y1 - y) / mpp] for x, y in poly.exterior.coords], np.float32)
            if len(pts) >= 2:
                cv2.polylines(out, [np.round(pts).astype(np.int32)], True, 1, 1)
    return out


def chamfer_map(R, T):
    """Bidirectional chamfer score for every placement of template T (screenshot lines) on R (cadastre lines)."""
    DR = np.minimum(cv2.distanceTransform((1 - R).astype(np.uint8), cv2.DIST_L2, 3), CLIP).astype(np.float32)
    DS = np.minimum(cv2.distanceTransform((1 - T).astype(np.uint8), cv2.DIST_L2, 3), CLIP).astype(np.float32)
    Tf = T.astype(np.float32)
    s1 = cv2.matchTemplate(DR, Tf, cv2.TM_CCORR) / max(Tf.sum(), 1)
    Rf = R.astype(np.float32)
    num2 = cv2.matchTemplate(Rf, DS, cv2.TM_CCORR)
    cnt2 = cv2.matchTemplate(Rf, np.ones_like(DS), cv2.TM_CCORR)
    s2 = num2 / np.maximum(cnt2, 1)
    score = (s1 + s2) / 2
    score[cnt2 < 0.3 * Tf.sum()] = CLIP          # placements over empty land (no cadastre lines) are not matches
    return score


def scale_bar(items):
    return sm.read_text(items, None)[2]


def search_region(ad, items):
    sectors = set()
    for it in items:
        t = it["text"].replace(" ", "").replace("O", "0").replace("o", "0")
        sectors |= set(re.findall(r"(?<!\d)(\d{7})(?!\d)", t))
    boxes = []
    for s in sectors:
        ps = sm.sector_parcels(s) or []
        if ps:
            xs = [b for _, g in ps for b in (g.bounds[0], g.bounds[2])]
            ys = [b for _, g in ps for b in (g.bounds[1], g.bounds[3])]
            boxes.append((min(xs), min(ys), max(xs), max(ys)))
    if boxes:
        cx = sum((b[0] + b[2]) / 2 for b in boxes) / len(boxes)
        cy = sum((b[1] + b[3]) / 2 for b in boxes) / len(boxes)
        half = max(max(b[2] - b[0], b[3] - b[1]) for b in boxes) / 2 + 300
        return cx, cy, min(max(half, 800), 2500), "sector"
    if ad.get("pin"):
        x, y = sm.TO_MD.transform(ad["pin"]["lon"], ad["pin"]["lat"])
        return x, y, 1500, "pin"
    return None


def georeference(img, items, ad, debug=False):
    reg = search_region(ad, items)
    if reg is None:
        return None
    cx, cy, half, where = reg
    x0, y0, x1, y1 = cx - half, cy - half, cx + half, cy + half
    pool = region_parcels(x0, y0, x1, y1)
    if len(pool) < 20:
        return None
    T_full = screenshot_lines(img)
    H, W = T_full.shape
    if T_full.sum() < 300:
        return None
    mpp_bar = scale_bar(items)
    if mpp_bar:
        scales = [mpp_bar * f for f in (0.94, 0.97, 1.0, 1.03, 1.06)]
    else:
        lo, hi = 0.06, 3.0
        marks = marking.find_markings(img) if ad.get("area") else []
        if marks:                                   # scale prior: the marked area ~ the ad's area (x0.35..x2.8 for portions / several parcels)
            est = math.sqrt(ad["area"] / max(marks[0]["poly"].area, 1))
            lo, hi = max(lo, est * 0.35), min(hi, est * 2.8)
        scales = list(np.geomspace(lo, hi, 22)) if hi > lo else list(np.geomspace(0.06, 3.0, 30))
    # ---- coarse search
    work = max(2 * half / 2500, 0.3)                       # metres per working pixel for the region raster
    Rw = int(2 * half / work)
    R = render(pool, x0, y1, work, Rw, Rw)
    cands = []
    for mpp in scales:
        f = mpp / work
        tw, th = int(W * f), int(H * f)
        if tw < 50 or th < 50 or tw >= Rw or th >= Rw:
            continue
        T = (cv2.resize(T_full.astype(np.float32), (tw, th), interpolation=cv2.INTER_AREA) > 0.08).astype(np.uint8)
        if T.sum() < 60:
            continue
        sc = chamfer_map(R, T)
        v, _, loc, _ = cv2.minMaxLoc(sc)
        cands.append((v, mpp, loc, tw, th))
    if not cands:
        return None
    cands.sort(key=lambda c: c[0])
    # ---- refine the best few coarse candidates at full screenshot resolution (or <= 0.5 m/px)
    best = None
    for v, mpp, (lx, ly), tw, th in cands[:8]:
        gx0, gy1 = x0 + lx * work, y1 - ly * work                   # coarse ground position of the screenshot's top-left
        for mf in (0.97, 1.0, 1.03):
            m2 = mpp * mf
            fw = max(m2, 0.25)
            f = m2 / fw
            tw2, th2 = int(W * f), int(H * f)
            pad = 40 * work
            rx0, ry1 = gx0 - pad, gy1 + pad
            rw, rh = int((W * m2 + 2 * pad) / fw), int((H * m2 + 2 * pad) / fw)
            if rw * rh > 9e6 or tw2 >= rw or th2 >= rh:
                continue
            Rf = render(pool, rx0, ry1, fw, rw, rh)
            T2 = (cv2.resize(T_full.astype(np.float32), (tw2, th2), interpolation=cv2.INTER_AREA) > 0.08).astype(np.uint8)
            sc = chamfer_map(Rf, T2)
            v2, _, loc2, _ = cv2.minMaxLoc(sc)
            if best is None or v2 < best["score"]:
                # distinctness: best score elsewhere (> 15 m away)
                ex = sc.copy()
                rr = int(15 / fw)
                ex[max(0, loc2[1] - rr):loc2[1] + rr + 1, max(0, loc2[0] - rr):loc2[0] + rr + 1] = CLIP
                v_other = float(ex.min())
                best = dict(score=float(v2), second=v_other, mpp=m2,
                            x0=rx0 + loc2[0] * fw, y1=ry1 - loc2[1] * fw, where=where, n_pool=len(pool))
    if best is None:
        return None
    # ---- verification with parcel labels
    geoms = [g for _, g in pool]
    codes = [c for c, _ in pool]
    tree = STRtree(geoms)
    agree = total = 0
    for it in items:
        t = it["text"].strip().replace("O", "0")
        if not re.fullmatch(r"\d{3,4}", t):
            continue
        u, v = it["x"] + it["w"] / 2, it["y"] + it["h"] / 2
        P = Point(best["x0"] + u * best["mpp"], best["y1"] - v * best["mpp"])
        hit = [codes[i] for i in tree.query(P) if geoms[i].contains(P)]
        if hit:
            total += 1
            agree += any(c.endswith(t.zfill(4)) for c in hit)
    best["label_check"] = (agree, total)
    best["pool"] = pool
    best["tree"] = tree
    return best


def to_ground(geo, poly_px):
    from shapely.geometry import Polygon
    return Polygon([(geo["x0"] + u * geo["mpp"], geo["y1"] - v * geo["mpp"]) for u, v in poly_px.exterior.coords])


def parcels_under(geo, ground_poly):
    """Classify what a marking covers: whole parcels (>=60% covered) or a portion of one parcel."""
    geoms = [g for _, g in geo["pool"]]
    codes = [c for c, _ in geo["pool"]]
    whole, inside = [], []
    for i in geo["tree"].query(ground_poly):
        g = geoms[i]
        try:
            inter = g.intersection(ground_poly).area
        except Exception:  # noqa: BLE001
            continue
        if g.area > 0 and inter / g.area >= 0.6:
            whole.append(codes[i])
        if ground_poly.area > 0 and inter / ground_poly.area >= 0.8:
            inside.append(codes[i])
    if whole:
        return "whole", whole
    if len(inside) == 1:
        return "portion", inside
    return None, []


def settle(kind, codes, pool, ad_area):
    """Final sanity on what a placed marking covers (v4c, after the satellite route's several answers failed):
    drop slivers; accept several parcels only when they add up to the ad's area, else keep the single parcel
    that matches it; otherwise no answer."""
    if kind != "whole":
        return kind, codes
    geoms = dict(pool)
    codes = [c for c in codes if geoms[c].area >= max(50, 0.05 * (ad_area or 0))]
    if len(codes) <= 1:
        return ("whole", codes) if codes else (None, [])
    if not ad_area:
        return None, []
    tol = max(0.15 * ad_area, 100)
    areas = [geoms[c].area for c in codes]
    if abs(sum(areas) - ad_area) <= tol:
        return "several", codes
    one = [c for c, a in zip(codes, areas) if abs(a - ad_area) <= tol]
    return ("whole", one) if len(one) == 1 else (None, [])
