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
_feat_cache = {}


def ortho(cx, cy, half, mpp):
    cx, cy = round(cx / 200) * 200, round(cy / 200) * 200          # snap so nearby ads share tiles
    n = int(2 * half / mpp)
    key = os.path.join(sm.CACHE, f"ortho_{cx:.0f}_{cy:.0f}_{half}_{mpp}.jpg")
    if not os.path.exists(key):
        q = {"service": "WMS", "version": "1.1.1", "request": "GetMap", "layers": LAYER, "styles": "",
             "srs": "EPSG:4026", "bbox": f"{cx-half:.1f},{cy-half:.1f},{cx+half:.1f},{cy+half:.1f}",
             "width": str(n), "height": str(n), "format": "image/jpeg"}
        for i in range(3):
            try:
                data = urllib.request.urlopen(urllib.request.Request(
                    "https://geodata.gov.md/geoserver/wms?" + urllib.parse.urlencode(q),
                    headers={"User-Agent": "land-gis-research/0.1"}), timeout=300).read()
                if data[:2] != b"\xff\xd8":
                    raise ValueError("not a JPEG")
                open(key, "wb").write(data)
                time.sleep(0.5)
                break
            except Exception:  # noqa: BLE001
                time.sleep(5 * (i + 1))
        else:
            return None
    img = cv2.imread(key)
    return (img, cx - half, cy + half, mpp, key) if img is not None else None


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
    """Skip only obvious ground-level photos (sky in the top band); everything else is tried."""
    if marking.is_cadastre_map(img):
        return True
    hsv = cv2.cvtColor(img, cv2.COLOR_BGR2HSV)
    top = hsv[: img.shape[0] // 5]
    sky = ((top[..., 0] > 90) & (top[..., 0] < 130) & (top[..., 2] > 140) & (top[..., 1] > 40)).mean() + \
          ((top[..., 1] < 30) & (top[..., 2] > 200)).mean()
    return sky < 0.2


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
