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
            code = f["properties"].get("codcadastral")
            if not code:                          # a few features have no number (would break label matching)
                continue
            g = shape(f["geometry"])
            out.append((code, g if g.is_valid else g.buffer(0)))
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


def line_length(T):
    """Length of the lines in a binary image in pixels (morphological skeleton), whatever their thickness."""
    img, skel = T.copy(), np.zeros_like(T)
    k = cv2.getStructuringElement(cv2.MORPH_CROSS, (3, 3))
    for _ in range(20):
        if not img.any():
            break
        er = cv2.erode(img, k)
        skel |= img & (1 - cv2.dilate(er, k))
        img = er
    return int(skel.sum())


def chamfer_map(R, T, line_len=None):
    """Bidirectional chamfer score for every placement of template T (screenshot lines) on R (cadastre lines).
    line_len: length of T's lines; thick e-Cadastru lines at close zoom otherwise make every placement 'empty land'."""
    DR = np.minimum(cv2.distanceTransform((1 - R).astype(np.uint8), cv2.DIST_L2, 3), CLIP).astype(np.float32)
    DS = np.minimum(cv2.distanceTransform((1 - T).astype(np.uint8), cv2.DIST_L2, 3), CLIP).astype(np.float32)
    Tf = T.astype(np.float32)
    s1 = cv2.matchTemplate(DR, Tf, cv2.TM_CCORR) / max(Tf.sum(), 1)
    Rf = R.astype(np.float32)
    num2 = cv2.matchTemplate(Rf, DS, cv2.TM_CCORR)
    cnt2 = cv2.matchTemplate(Rf, np.ones_like(DS), cv2.TM_CCORR)
    s2 = num2 / np.maximum(cnt2, 1)
    score = (s1 + s2) / 2
    score[cnt2 < 0.3 * (line_len or Tf.sum())] = CLIP   # placements over empty land (no cadastre lines) are not matches
    return score


def scale_bar(items):
    return sm.read_text(items, None)[2]


def search_region(ad, items):
    sectors = set()
    for it in items:
        t = it["text"].replace(" ", "").replace("O", "0").replace("o", "0")
        sectors |= set(re.findall(r"(?<!\d)(\d{7})(?!\d)", t))
    if not sectors and ad.get("_ocr_sectors"):
        sectors |= set(ad["_ocr_sectors"])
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


def map_box(T, min_gain=0.2):
    """Where the map is inside a screenshot (phone / browser UI around it): the box holding the parcel lines.
    None when the map fills (almost) the whole image."""
    ys, xs = np.nonzero(T)
    if len(xs) < 300:
        return None
    H, W = T.shape
    x0, x1 = np.percentile(xs, [0.5, 99.5]).astype(int)
    y0, y1 = np.percentile(ys, [0.5, 99.5]).astype(int)
    x0, y0 = max(0, x0 - 8), max(0, y0 - 8)
    x1, y1 = min(W, x1 + 9), min(H, y1 + 9)
    if (x1 - x0) * (y1 - y0) > (1 - min_gain) * W * H:
        return None
    return x0, y0, x1, y1


def georeference(img, items, ad, debug=False, region=None):
    reg = region or search_region(ad, items)
    if reg is None:
        return None
    cx, cy, half, where = reg
    x0, y0, x1, y1 = cx - half, cy - half, cx + half, cy + half
    pool = region_parcels(x0, y0, x1, y1)
    if len(pool) < 20:
        return None
    T_full = screenshot_lines(img)
    if T_full.sum() < 300:
        return None
    box = map_box(T_full) if os.environ.get("PF_CROP", "1") == "1" else None
    cx0, cy0 = (box[0], box[1]) if box else (0, 0)
    if box:                                  # match only the map part; UI bars would count as "no lines here"
        T_full = T_full[box[1]:box[3], box[0]:box[2]]
    H, W = T_full.shape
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
    alts = []                                # every refined placement, for the top-K check when nothing locks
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
            alts.append(dict(score=float(v2), mpp=m2, x0=rx0 + loc2[0] * fw - cx0 * m2, y1=ry1 - loc2[1] * fw + cy0 * m2))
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
    best["x0"] -= cx0 * best["mpp"]          # back to full-image pixel coordinates
    best["y1"] += cy0 * best["mpp"]
    best["crop"] = box
    # ---- verification with parcel labels
    geoms = [g for _, g in pool]
    codes = [c for c, _ in pool]
    tree = STRtree(geoms)
    labs = _labels(items)
    agree, total = label_check(labs, best["x0"], best["y1"], best["mpp"], tree, geoms, codes)
    # ---- the line pattern alone can be ambiguous (rows of identical strips): place by the labels instead
    if not (agree >= 3 and agree >= 0.6 * total) and len(labs) >= 3 and os.environ.get("PF_LABEL_VOTE", "1") == "1":
        lv = label_vote(labs, pool, tree, geoms, codes)
        if lv and lv[3] >= 3 and lv[3] >= 0.6 * lv[4] and lv[3] > agree:
            lx0, ly1, lmpp, la, ln, sup = lv
            r = refine_at(T_full, pool, lx0 + cx0 * lmpp, ly1 - cy0 * lmpp, lmpp)
            cand = dict(score=CLIP, second=CLIP, mpp=lmpp, x0=lx0, y1=ly1)
            if r:
                rx0, ry1 = r["x0"] - cx0 * r["mpp"], r["y1"] + cy0 * r["mpp"]
                ra, rn = label_check(labs, rx0, ry1, r["mpp"], tree, geoms, codes)
                if ra >= la:
                    cand = dict(r, x0=rx0, y1=ry1)
                    la, ln = ra, rn
                else:
                    cand.update(score=r["score"], second=r["second"])
            best = dict(best, **cand, via="labels", votes=sup)
            agree, total = la, ln
    best["label_check"] = (agree, total)
    alts.sort(key=lambda a: a["score"])
    best["alts"] = [a for i, a in enumerate(alts) if a["score"] < CLIP - 0.01 and
                    all(abs(a["x0"] - b["x0"]) + abs(a["y1"] - b["y1"]) > 10 or abs(a["mpp"] / b["mpp"] - 1) > 0.02
                        for b in alts[:i])]
    best["pool"] = pool
    best["tree"] = tree
    return best


def _labels(items):
    out = []
    for it in items:
        t = it["text"].strip().strip(".,;:|()[]").replace("O", "0").replace("o", "0")
        if re.fullmatch(r"\d{3,4}", t):
            out.append((it["x"] + it["w"] / 2, it["y"] + it["h"] / 2, t.zfill(4)))
    return out


def label_check(labs, x0, y1, mpp, tree, geoms, codes):
    agree = total = 0
    for u, v, t in labs:
        P = Point(x0 + u * mpp, y1 - v * mpp)
        hit = [codes[i] for i in tree.query(P) if geoms[i].contains(P)]
        if hit:
            total += 1
            agree += any(c.endswith(t) for c in hit)
    return agree, total


def label_vote(labs, pool, tree, geoms, codes, max_per_label=12):
    """Placement from the printed parcel labels alone: every pair of labels, matched to real parcels with those
    numbers, implies a scale and a shift (north-up). The placement most pairs agree on is checked with all labels."""
    by_suffix = {}
    for c, g in pool:
        by_suffix.setdefault(c[-4:], []).append(g)
    cand = []
    for u, v, t in labs:
        gs = by_suffix.get(t, [])
        if 0 < len(gs) <= max_per_label:
            cand.append((u, v, [(lambda q: (q.x, q.y))(g.centroid if g.contains(g.centroid) else g.representative_point())
                                for g in gs]))
    if len(cand) < 3:
        return None
    votes = []
    for i in range(len(cand)):
        ui, vi, Pi = cand[i]
        for j in range(i + 1, len(cand)):
            uj, vj, Pj = cand[j]
            dx, dy = uj - ui, vj - vi
            d2 = dx * dx + dy * dy
            if d2 < 40 ** 2:
                continue
            for Xi, Yi in Pi:
                for Xj, Yj in Pj:
                    dX, dY = Xj - Xi, Yj - Yi
                    mpp = (dX * dx - dY * dy) / d2
                    if not 0.03 <= mpp <= 5:
                        continue
                    if math.hypot(dX - dx * mpp, dY + dy * mpp) > max(8, 0.12 * math.hypot(dX, dY)):
                        continue
                    votes.append((Xi - ui * mpp, Yi + vi * mpp, mpp))
    if not votes:
        return None
    V = np.array(votes[:4000])
    tol = np.maximum(10, 40 * V[:, 2])                      # ~40 screenshot pixels, at least 10 m
    near = (np.abs(V[:, None, 0] - V[None, :, 0]) < tol[:, None]) & \
           (np.abs(V[:, None, 1] - V[None, :, 1]) < tol[:, None]) & \
           (np.abs(np.log(V[:, None, 2] / V[None, :, 2])) < 0.08)
    support = near.sum(1)
    best = None
    for k in np.argsort(-support)[:6]:
        x0, y1, mpp = np.median(V[near[k]], axis=0)
        a, n = label_check(labs, x0, y1, mpp, tree, geoms, codes)
        if best is None or (a, -n) > (best[3], -best[4]):
            best = (x0, y1, mpp, a, n, int(support[k]))
    return best


def refine_at(T, pool, x0, y1, mpp, pad_m=30):
    """Chamfer search in a small window around a placement (x0, y1 = ground of template pixel (0, 0))."""
    H, W = T.shape
    best = None
    for mf in (0.95, 0.975, 1.0, 1.025, 1.05):
        m2 = mpp * mf
        fw = max(m2, 0.25)
        f = m2 / fw
        tw2, th2 = int(W * f), int(H * f)
        rx0, ry1 = x0 - pad_m, y1 + pad_m
        rw, rh = int((W * m2 + 2 * pad_m) / fw), int((H * m2 + 2 * pad_m) / fw)
        if rw * rh > 9e6 or tw2 >= rw or th2 >= rh or tw2 < 20 or th2 < 20:
            continue
        Rf = render(pool, rx0, ry1, fw, rw, rh)
        T2 = (cv2.resize(T.astype(np.float32), (tw2, th2), interpolation=cv2.INTER_AREA) > 0.08).astype(np.uint8)
        sc = chamfer_map(Rf, T2, line_length(T2))
        v2, _, loc2, _ = cv2.minMaxLoc(sc)
        if v2 < CLIP - 0.01 and (best is None or v2 < best["score"]):
            ex = sc.copy()
            rr = int(15 / fw)
            ex[max(0, loc2[1] - rr):loc2[1] + rr + 1, max(0, loc2[0] - rr):loc2[0] + rr + 1] = CLIP
            best = dict(score=float(v2), second=float(ex.min()), mpp=m2,
                        x0=rx0 + loc2[0] * fw, y1=ry1 - loc2[1] * fw)
    return best


def _area_ok(ad_area, a):
    return bool(ad_area) and abs(a - ad_area) <= max(0.15 * ad_area, 100)


def geo_to_px(geo):
    x0, y1, mpp = geo["x0"], geo["y1"], geo["mpp"]
    return lambda X, Y: ((X - x0) / mpp, (y1 - Y) / mpp)


def marked_parcels(img, geo=None, min_cover=0.6, ad_area=None, to_px=None, view=None):
    """For a placed image: which real parcel has its boundary drawn in a marking colour (not e-Cadastru yellow)?
    Works for any outline shape (L, U, broken, with a measuring line attached). -> (code, cover, second_cover) or None
    Placement: a georef result (geo), or any ground->pixel function (to_px) plus the ground polygon in view."""
    from shapely.geometry import box
    H, W = img.shape[:2]
    if to_px is None:
        to_px = geo_to_px(geo)
        view = box(geo["x0"], geo["y1"] - H * geo["mpp"], geo["x0"] + W * geo["mpp"], geo["y1"])
    hsv = cv2.cvtColor(img, cv2.COLOR_BGR2HSV)
    vivid = np.zeros((H, W), np.uint8)
    for name, specs in marking.COLOURS.items():
        if name == "green":                  # e-Cadastru draws buildings in teal-green (hue ~75): leave them out;
            specs = [((45, 70), 90, 110)]     # thin selection lines are paler (S ~110); only boundaries are checked
        vivid |= marking.colour_mask(hsv, specs)
    if not marking.is_cadastre_map(img):
        vivid |= marking.colour_mask(hsv, marking.YELLOW_NON_MAP)
    vivid = cv2.dilate(vivid, np.ones((5, 5), np.uint8))   # tolerate a few pixels of placement error
    pool = region_parcels(*view.bounds)
    res = []
    for code, g in pool:
        if g.area < 50 or g.intersection(view).area < 0.95 * g.area:
            continue                          # the whole parcel must be in view
        ring = np.zeros((H, W), np.uint8)
        for poly in ([g] if g.geom_type == "Polygon" else list(g.geoms)):
            pts = np.array([to_px(x, y) for x, y in poly.exterior.coords], np.float32)
            cv2.polylines(ring, [np.round(pts).astype(np.int32)], True, 1, 3)
        n = int(ring.sum())
        if n < 60:                            # too small on screen to judge
            continue
        res.append((float((ring & vivid).sum()) / n, code, ring, g.area))
    if not res:
        return None
    res.sort(key=lambda r: -r[0])
    best = res[0]
    if best[0] < min_cover:
        return None
    # a runner-up counts only by the part of its boundary it does NOT share with the best parcel
    # (a neighbour inside an L-shaped plot shares most of its edges with it)
    shared = cv2.dilate(best[2], np.ones((7, 7), np.uint8))
    second, second_area = 0.0, None
    for cov, code, ring, area in res[1:]:
        if cov < 0.3:
            break
        own = ring & (1 - shared)
        if own.sum() >= 30:
            c2 = float((own & vivid).sum()) / own.sum()
            if c2 > second:
                second, second_area = c2, area
    # a close runner-up is tolerated only when the ad's area picks the best parcel and not the runner-up
    if second < 0.5 * best[0] or (_area_ok(ad_area, best[3]) and not _area_ok(ad_area, second_area)):
        return best[1], round(best[0], 2), round(second, 2)
    return None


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
