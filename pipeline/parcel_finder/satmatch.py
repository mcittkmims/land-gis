"""Locate an ad's top-down photo (satellite screenshot, cadastre map with imagery) on the national orthophoto.

sat_parcels(img, ad) -> list of (code, kind)   kind in {whole, several}
Coarse-to-fine: wide coarse orthophoto around the pin (catches far-off pins), refine on a sharp tile at the
found spot; fallback: sharp tile around the pin. Transform: similarity (rotation + scale + shift), RANSAC.
The seller's marking is mapped to the ground and classified against cadastral parcels.
"""
import math, os, sys, time, urllib.parse, urllib.request
import cv2, numpy as np
from shapely.geometry import Polygon, Point, box
from shapely.strtree import STRtree
from shapely.ops import unary_union

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import screenshot_match as sm  # noqa: E402
import marking  # noqa: E402
import georef  # noqa: E402

LAYER = "orthophoto:Ortofoto"
LAYER_2026 = "orthophoto:sat_ortho_2026"
WMS_URLS = {
    LAYER_2026: ("https://maps2.ingeocad.md/geoserver/wms", "https://maps2.ingeocad.md/"),
}
DEFAULT_WMS = ("https://geodata.gov.md/geoserver/wms", "https://geodata.gov.md/")
_feat_cache = {}


def ortho(cx, cy, half, mpp, layer=None):
    layer = layer or LAYER
    cx, cy = round(cx / 200) * 200, round(cy / 200) * 200          # snap so nearby ads share tiles
    n = int(2 * half / mpp)
    tag = "" if layer == "orthophoto:Ortofoto" else "_" + layer.split(":")[-1]
    key = os.path.join(sm.CACHE, f"ortho{tag}_{cx:.0f}_{cy:.0f}_{half}_{mpp}.jpg")
    missing_key = key + ".missing"
    if os.path.exists(missing_key):
        return None
    if not os.path.exists(key) and not tag and os.environ.get("PF_ORTHO_LOCAL", "1") == "1":
        _compose(cx, cy, half, mpp, n, key)         # from our own copy of the orthophoto, when it covers the tile
    if not os.path.exists(key) and os.environ.get("PF_ORTHO_OFFLINE") == "1":
        return None                                 # local copy only: never ask the server
    if not os.path.exists(key):
        q = {"service": "WMS", "version": "1.1.1", "request": "GetMap", "layers": layer, "styles": "",
             "srs": "EPSG:4026", "bbox": f"{cx-half:.1f},{cy-half:.1f},{cx+half:.1f},{cy+half:.1f}",
             "width": str(n), "height": str(n), "format": "image/jpeg"}
        wms_url, referer = WMS_URLS.get(layer, DEFAULT_WMS)
        err = None
        for i in range(3):
            try:
                resp = urllib.request.urlopen(urllib.request.Request(
                    wms_url + "?" + urllib.parse.urlencode(q),
                    headers={"User-Agent": "land-gis-research/0.1", "Referer": referer}), timeout=60)
                data, end = b"", time.time() + 120          # hard limit: a trickling download once stalled a run 9 h
                while chunk := resp.read(1 << 16):
                    data += chunk
                    if time.time() > end:
                        raise TimeoutError("tile download over 120 s")
                if data[:2] != b"\xff\xd8":
                    if b"ServiceException" in data or i >= 1:
                        try:
                            open(missing_key, "wb").close()
                        except OSError:
                            pass
                        print("    ortho missing (cached):", os.path.basename(key), flush=True)
                        return None
                    raise ValueError("not a JPEG")
                part = f"{key}.{os.getpid()}.part"           # per process: the bulk downloader may fetch the same tile
                open(part, "wb").write(data)
                os.replace(part, key)            # atomic: parallel readers never see half a file
                time.sleep(0.5)
                break
            except Exception as e:  # noqa: BLE001
                err = e
                time.sleep(2 if isinstance(e, ValueError) else 5 * (i + 1))
        else:
            print("    ortho failed:", os.path.basename(key), err, flush=True)     # visible in run logs: rerun the ad
            return None
    img = cv2.imread(key)
    return (img, cx - half, cy + half, mpp, key) if img is not None else None


BASE_G, BASE_HALF, BASE_MPP, BASE_N = 1200, 600, 0.4, 3000      # the local orthophoto copy (bulk_ortho.py)


def _compose(cx, cy, half, mpp, n, key):
    """Build the tile from the local base tiles (1200 m squares at 0.4 m/px) instead of asking the server.
    Does nothing if the tile is finer than the copy or a base tile is missing; the caller then downloads it."""
    if mpp < 0.39 or (half == BASE_HALF and mpp == BASE_MPP):
        return False
    x0, y1 = cx - half, cy + half
    ii = range(math.floor((x0 + BASE_HALF) / BASE_G), math.floor((x0 + 2 * half + BASE_HALF - 1e-6) / BASE_G) + 1)
    jj = range(math.floor((y1 - 2 * half + BASE_HALF) / BASE_G), math.floor((y1 + BASE_HALF - 1e-6) / BASE_G) + 1)
    paths = {(i, j): os.path.join(sm.CACHE, f"ortho_{i * BASE_G}_{j * BASE_G}_{BASE_HALF}_{BASE_MPP}.jpg")
             for i in ii for j in jj}
    if not all(os.path.exists(p) for p in paths.values()):
        return False
    red = 8 if mpp >= 3.2 else 4 if mpp >= 1.6 else 2 if mpp >= 0.8 else 1      # decode smaller: faster, averaged
    flag = {1: cv2.IMREAD_COLOR, 2: cv2.IMREAD_REDUCED_COLOR_2, 4: cv2.IMREAD_REDUCED_COLOR_4,
            8: cv2.IMREAD_REDUCED_COLOR_8}[red]
    canvas = np.zeros((n, n, 3), np.uint8)
    for (i, j), p in paths.items():
        t = cv2.imread(p, flag)
        if t is None:
            return False
        u0, u1 = round((i * BASE_G - BASE_HALF - x0) / mpp), round((i * BASE_G + BASE_HALF - x0) / mpp)
        v0, v1 = round((y1 - (j * BASE_G + BASE_HALF)) / mpp), round((y1 - (j * BASE_G - BASE_HALF)) / mpp)
        if u1 <= u0 or v1 <= v0:
            continue
        if t.shape[1] != u1 - u0 or t.shape[0] != v1 - v0:
            t = cv2.resize(t, (u1 - u0, v1 - v0), interpolation=cv2.INTER_AREA if t.shape[1] >= u1 - u0 else cv2.INTER_LINEAR)
        a0, b0, a1, b1 = max(u0, 0), max(v0, 0), min(u1, n), min(v1, n)
        if a1 > a0 and b1 > b0:
            canvas[b0:b1, a0:a1] = t[b0 - v0:b1 - v0, a0 - u0:a1 - u0]
    part = f"{key}.{os.getpid()}.part.jpg"
    cv2.imwrite(part, canvas, [cv2.IMWRITE_JPEG_QUALITY, 90])
    os.replace(part, key)
    return True


def features(img, key=None, n=15000):
    if key and key in _feat_cache:
        return _feat_cache[key]
    sift = cv2.SIFT_create(nfeatures=n)
    k, d = sift.detectAndCompute(cv2.cvtColor(img, cv2.COLOR_BGR2GRAY), None)
    out = (np.float32([p.pt for p in k]) if k else np.zeros((0, 2), np.float32), d)
    if key:
        if len(_feat_cache) > 40:
            _feat_cache.clear()
        _feat_cache[key] = out
    return out


def match(photo_feats, tile_feats):
    (p1, d1), (p2, d2) = photo_feats, tile_feats
    if d1 is None or d2 is None or len(p1) < 15 or len(p2) < 15:
        return None
    fl = cv2.FlannBasedMatcher(dict(algorithm=1, trees=5), dict(checks=64))
    good = [m for m, n in fl.knnMatch(d1, d2, k=2) if m.distance < 0.8 * n.distance]
    if len(good) < 12:
        return None
    a = np.float32([p1[m.queryIdx] for m in good]); b = np.float32([p2[m.trainIdx] for m in good])
    M, inl = cv2.estimateAffinePartial2D(a, b, method=cv2.RANSAC, ransacReprojThreshold=6, maxIters=5000)
    if M is None:
        return None
    s = math.hypot(M[0, 0], M[1, 0])
    rot = math.degrees(math.atan2(M[1, 0], M[0, 0]))
    return dict(M=M, inliers=int(inl.sum()), ratio=float(inl.sum()) / len(good), scale=s, rot=rot)


def is_topdown_candidate(img):
    """Skip obvious ground-level photos (sky in the top band); allow high oblique drone shots
    that have a drawn parcel outline/marking and less than 45% sky in the top band."""
    if marking.is_cadastre_map(img):
        return True
    hsv = cv2.cvtColor(img, cv2.COLOR_BGR2HSV)
    top = hsv[: img.shape[0] // 5]
    sky = ((top[..., 0] > 90) & (top[..., 0] < 130) & (top[..., 2] > 140) & (top[..., 1] > 40)).mean() + \
          ((top[..., 1] < 30) & (top[..., 2] > 200)).mean()
    if sky < 0.2:
        return True
    if sky < 0.45:
        marks = marking.find_markings(img, max_candidates=2)
        if any(m["kind"] == "outline" or m["colour"] in ("yellow", "red", "orange") for m in marks):
            return True
    return False


def _full(r, f):
    """Transform of the full-size photo, from a match made on the photo downscaled by f."""
    M = np.vstack([r["M"], [0, 0, 1]]) @ np.diag([f, f, 1.0])
    return M, r["scale"] * f


def locate(photo, ad):
    if not ad.get("pin"):
        return None
    px, py = sm.TO_MD.transform(ad["pin"]["lon"], ad["pin"]["lat"])
    h, w = photo.shape[:2]
    feats = {1.0: features(photo)}
    for f in (0.5, 0.25):
        feats[f] = features(cv2.resize(photo, None, fx=f, fy=f, interpolation=cv2.INTER_AREA), None, 8000)

    def try_tile(t, min_in, min_ratio):
        tf = features(t[0], t[4])
        best = None
        for f, pf in feats.items():
            r = match(pf, tf)
            if not r:
                continue
            M, sc = _full(r, f)
            mpp_photo = t[3] * sc
            if r["inliers"] >= min_in and r["ratio"] >= min_ratio and 0.05 <= mpp_photo <= 12 and \
                    (abs(r["rot"]) < 20 or r["inliers"] >= 50):
                if best is None or r["inliers"] > best["inliers"]:
                    best = dict(M=M, ox=t[1], oy=t[2], mpp=t[3], inliers=r["inliers"], ratio=round(r["ratio"], 2),
                                rot=round(r["rot"], 1), photo_mpp=round(mpp_photo, 3))
        return best

    # 1. coarse: +-3.2 km at 3.2 m/px around the pin (catches pins that are kilometres off)
    coarse = None
    c = ortho(px, py, 3200, 3.2)
    if c:
        coarse = try_tile(c, 15, 0.2)
    # 2. refine with a window sized to the photo's footprint, centred where the coarse match put it
    targets = []
    if coarse:
        gx, gy = to_ground(coarse, w / 2, h / 2)
        mpp_t = float(np.clip(coarse["photo_mpp"] / 1.5, 0.7, 3.2))
        targets.append((gx, gy, int(np.clip(1000 * mpp_t, 700, 3200)), round(mpp_t, 1)))
    targets.append((px, py, 700, 0.7))                                    # fallback: sharp tile at the pin
    for gx, gy, half, mpp_t in targets:
        t = ortho(gx, gy, half, mpp_t)
        if not t:
            continue
        r = try_tile(t, 25, 0.3)
        if r:
            r["stage"] = "refined" if coarse else "pin"
            return r
    # 3. a strong coarse match is precise enough for zoomed-out screenshots
    if coarse and coarse["inliers"] >= 60 and coarse["ratio"] >= 0.6 and coarse["photo_mpp"] >= 2:
        coarse["stage"] = "coarse"
        return coarse
    return None


def to_ground(loc, u, v):
    x, y, _ = loc["M"] @ np.array([u, v, 1.0])
    return loc["ox"] + x * loc["mpp"], loc["oy"] - y * loc["mpp"]


def loc_to_px(loc):
    """ground (X, Y) -> photo pixel (u, v) for a satellite placement (inverse of to_ground)."""
    Minv = np.linalg.inv(np.vstack([loc["M"][:2], [0, 0, 1]]) if loc["M"].shape[0] == 2 else loc["M"])
    def f(X, Y):
        u, v, _ = Minv @ np.array([(X - loc["ox"]) / loc["mpp"], (loc["oy"] - Y) / loc["mpp"], 1.0])
        return u, v
    return f


def loc_view(loc, img):
    H, W = img.shape[:2]
    return Polygon([to_ground(loc, u, v) for u, v in ((0, 0), (W, 0), (W, H), (0, H))])


def _dbg(res, loc, m, gp, pool, ratio):
    from shapely.ops import unary_union
    geoms = dict(pool)
    u = unary_union([geoms[c] for c, _ in res])
    loc["dbg"] = dict(colour=m["colour"], mkind=m["kind"], mscore=round(m.get("score", 0), 2),
                      garea=round(gp.area), aratio=round(ratio, 2) if ratio else None,
                      iou=round(gp.intersection(u).area / gp.union(u).area, 2))
    return res, loc


def sat_parcels(img, ad):
    if not is_topdown_candidate(img):
        return [], None
    loc = locate(img, ad)
    if not loc:
        return [], None
    import pf2
    ad_area = ad.get("area")
    for m in marking.find_markings(img):                                 # strongest first; first sane one wins
        gp = Polygon([to_ground(loc, u, v) for u, v in m["poly"].exterior.coords])
        if not gp.is_valid:
            gp = gp.buffer(0)
        if gp.is_empty or gp.area <= 0:
            continue
        ratio = gp.area / ad_area if ad_area else None
        if ratio is not None and ratio > 4:                                # village / zoning boundary, not the plot
            continue
        x0, y0, x1, y1 = gp.bounds
        pool = georef.region_parcels(x0 - 150, y0 - 150, x1 + 150, y1 + 150)
        if not pool:
            continue
        if gp.area < 150 or (ratio is not None and ratio < 0.3):         # a pin / dot: too imprecise (1 of 2 right)
            continue
        geo = dict(pool=pool, tree=STRtree([g for _, g in pool]))
        kind, codes = georef.parcels_under(geo, gp)
        if not codes or len(codes) > 8:
            continue
        kind, codes = georef.settle(kind, codes, pool, ad_area)
        if not codes or kind == "portion":                             # portion: 1 right, 1 wrong so far - too weak
            continue
        if kind in ("whole", "several"):
            # the placed marking must actually outline the answer: wrong answers overlapped 0.07-0.26,
            # right ones mostly >= 0.7; a multi-parcel answer needs a tighter fit
            geoms = dict(pool)
            u = unary_union([geoms[c] for c in codes])
            if gp.intersection(u).area / gp.union(u).area < (0.5 if kind == "whole" else 0.8):
                continue
        return _dbg([(c, kind) for c in codes], loc, m, gp, pool, ratio)
    return [], loc


# ---------------------------------------------------------------- e-Cadastru screenshots (v7)
MAP_LAYERS = ("orthophoto:Ortofoto", "orthophoto:Ortofoto_2016_RM")
MAP_TILES = ((3200, 3.2), (1600, 1.0), (700, 0.7))


def imagery_mask(img):
    """Pixels that show imagery only: no parcel lines, markings, labels or UI bars."""
    hsv = cv2.cvtColor(img, cv2.COLOR_BGR2HSV)
    over = georef.screenshot_lines(img) | marking.yellow_lines(hsv)
    for specs in marking.COLOURS.values():
        over |= marking.colour_mask(hsv, specs)
    over |= ((hsv[..., 1] < 25) & (hsv[..., 2] > 225)).astype(np.uint8)          # white labels / UI
    mask = (1 - cv2.dilate(over, np.ones((9, 9), np.uint8))) * 255
    box_ = georef.map_box(georef.screenshot_lines(img), min_gain=0.0)
    if box_:
        keep = np.zeros_like(mask); keep[box_[1]:box_[3], box_[0]:box_[2]] = 1; mask = mask * keep
    return mask.astype(np.uint8)


def _feats_masked(img, mask, f, n=8000):
    if f != 1.0:
        img = cv2.resize(img, None, fx=f, fy=f, interpolation=cv2.INTER_AREA)
        mask = cv2.resize(mask, (img.shape[1], img.shape[0]), interpolation=cv2.INTER_NEAREST)
    sift = cv2.SIFT_create(nfeatures=n)
    k, d = sift.detectAndCompute(cv2.cvtColor(img, cv2.COLOR_BGR2GRAY), mask)
    return (np.float32([p.pt for p in k]) if k else np.zeros((0, 2), np.float32), d)


def locate_map(img, ad, max_rot=3.0, centre=None, tiles=MAP_TILES, layers=MAP_LAYERS):
    """Place a north-up e-Cadastru screenshot on the orthophoto (its own background imagery)."""
    if centre:
        px, py = centre
    elif ad.get("pin"):
        px, py = sm.TO_MD.transform(ad["pin"]["lon"], ad["pin"]["lat"])
    else:
        return None
    mask = imagery_mask(img)
    if mask.mean() < 255 * 0.2:
        return None
    feats = {f: _feats_masked(img, mask, f) for f in (1.0, 0.5, 0.25)}
    best = None
    for layer in layers:
        for half, mpp in tiles:
            t = ortho(px, py, half, mpp, layer)
            if not t:
                continue
            tf = features(t[0], t[4])
            for f, pf in feats.items():
                r = match(pf, tf)
                if not r:
                    continue
                M, sc = _full(r, f)
                photo_mpp = t[3] * sc
                if abs(r["rot"]) > max_rot or not 0.05 <= photo_mpp <= 12 or r["inliers"] < 20 or r["ratio"] < 0.25:
                    continue
                if best is None or r["inliers"] > best["inliers"]:
                    best = dict(M=M, ox=t[1], oy=t[2], mpp=t[3], inliers=r["inliers"], ratio=round(r["ratio"], 2),
                                rot=round(r["rot"], 1), photo_mpp=round(photo_mpp, 3), layer=layer, tile=(half, mpp))
        if best and best["inliers"] >= 60:
            break                                                    # good enough; skip the other year
    return best


def map_parcels(img, ad, centres=()):
    """Route M: an e-Cadastru screenshot the line pattern could not place is placed by its background imagery
    (north-up, on the orthophoto), first around the pin, then around the given centres (the stated village).
    Answer: the parcel whose boundary the seller drew (boundary check), else the parcel(s) under the marking."""
    loc = locate_map(img, ad) if ad.get("pin") else None
    for c in centres:
        if loc:
            break
        loc = locate_map(img, ad, centre=c)
    if not loc:
        return [], None
    view = loc_view(loc, img)
    b = georef.marked_parcels(img, ad_area=ad.get("area"), to_px=loc_to_px(loc), view=view)
    if b:
        return [(b[0], "whole")], loc
    ad_area = ad.get("area")
    for m in marking.find_markings(img):
        gp = Polygon([to_ground(loc, u, v) for u, v in m["poly"].exterior.coords])
        gp = gp if gp.is_valid else gp.buffer(0)
        if gp.is_empty or gp.area < 150:
            continue
        x0, y0, x1, y1 = gp.bounds
        pool = georef.region_parcels(x0 - 150, y0 - 150, x1 + 150, y1 + 150)
        if not pool:
            continue
        geo = dict(pool=pool, tree=STRtree([g for _, g in pool]))
        kind, codes = georef.parcels_under(geo, gp)
        if not codes or len(codes) > 8:
            continue
        kind, codes = georef.settle(kind, codes, pool, ad_area)
        if not codes or kind not in ("whole", "several"):
            continue
        geoms = dict(pool)
        u = unary_union([geoms[c] for c in codes])
        if gp.intersection(u).area / gp.union(u).area < (0.5 if kind == "whole" else 0.8):
            continue
        return [(c, kind) for c in codes], loc
    return [], loc
