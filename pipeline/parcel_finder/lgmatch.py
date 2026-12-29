"""Route L: learned feature matching (DISK keypoints + LightGlue) of an ad photo against the national orthophoto.

SIFT fails when the photo and the orthophoto differ in season or year; DISK + LightGlue does not (dev test,
windows centred on the true parcel: 66 of 127 photos placed vs 27 with SIFT; at 6 km away <= 10 matched points).

Search: the pin's area (+-1.6 km); when the pin cannot be trusted, also the commune the ad states (UAT1).
Windows of 0.4-3.2 km are cut from a 0.4 m/px orthophoto mosaic (1.2 km tiles, downloaded once), at the scale
the seller's marking suggests first, and the search stops at the first strong match.
Reading the answer:
  - cadastre screenshots (north-up): the placement is refined with the screenshot's own parcel lines, then read
    like route G (marking -> parcels, else the parcel whose boundary was drawn);
  - other top-down photos: not if the view is tilted; the answer's area must match the ad's area.
"""
import math, os, sys
from concurrent.futures import ThreadPoolExecutor
os.environ.setdefault("PYTORCH_ENABLE_MPS_FALLBACK", "1")
import cv2, numpy as np
from shapely.geometry import Polygon
from shapely.ops import unary_union
from shapely.strtree import STRtree

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import satmatch, georef, marking, locality  # noqa: E402

SIZE = int(os.environ.get("PF_L_SIZE", "1024"))          # photo and window size for matching (px)
KPTS = int(os.environ.get("PF_L_KPTS", "2048"))          # DISK keypoints per image/window
HALVES = (200, 400, 800, 1600)           # window half-widths (m)
LEVELS = {0.4: 600, 0.8: 1200, 1.6: 2400, 3.2: 4800}   # orthophoto mosaic levels: m/px -> tile half-width (3000 px tiles)
MIN_INLIERS = int(os.environ.get("PF_L_MIN", "60"))
GOOD = min(250, max(120, KPTS // 6))     # stop searching at this many matched points
MAX_WINDOWS = int(os.environ.get("PF_L_MAXWIN", "250"))
_m, _tiles, _wfeat = {}, {}, {}
_WFEAT_MAX = int(os.environ.get("PF_L_WFEAT_CACHE", "150"))
_TILES_MAX = int(os.environ.get("PF_L_TILE_CACHE", "12"))
PREFETCH = int(os.environ.get("PF_L_PREFETCH", "4"))     # parallel orthophoto downloads (0 = none)
_pool, _fut = (ThreadPoolExecutor(PREFETCH) if PREFETCH else None), {}


# ---------------------------------------------------------------- models and matching
def _select_device(torch):
    pref = os.environ.get("PF_DEVICE", "").strip().lower()
    if pref == "cuda" and torch.cuda.is_available():
        return torch.device("cuda")
    if pref == "mps" and torch.backends.mps.is_available():
        return torch.device("mps")
    if pref == "cpu":
        return torch.device("cpu")
    if torch.cuda.is_available():
        return torch.device("cuda")
    if torch.backends.mps.is_available():
        return torch.device("mps")
    return torch.device("cpu")


def _models():
    if not _m:
        import torch, kornia.feature as KF
        dev = _select_device(torch)
        use_fp16 = dev.type == "cuda" and os.environ.get("PF_USE_FP16", "1") != "0"
        if dev.type == "cuda":
            torch.backends.cudnn.benchmark = True
            workers = max(1, int(os.environ.get("PF_WORKERS", "1")))
            if workers >= 2:
                try:
                    torch.cuda.set_per_process_memory_fraction(round(0.88 / workers, 2))
                except Exception:
                    pass
            # CUDA handles dynamic shapes natively: enable LightGlue early-exit + point pruning
            lg_params = {"depth_confidence": 0.95, "width_confidence": 0.99}
        else:
            # MPS leaks memory per dynamic tensor shape: disable early-exit / pruning
            lg_params = {"depth_confidence": -1, "width_confidence": -1}
        _m.update(
            torch=torch,
            KF=KF,
            dev=dev,
            use_fp16=use_fp16,
            fixed_shape=(dev.type == "mps"),
            disk=KF.DISK.from_pretrained("depth").to(dev).eval(),
            lg=KF.LightGlueMatcher("disk", params=lg_params).to(dev).eval(),
        )
    return _m


def _feats(img):
    m = _models()
    torch = m["torch"]
    h, w = img.shape[:2]
    if m["fixed_shape"]:
        sq = np.zeros((SIZE, SIZE, 3), np.uint8)          # one fixed input shape: MPS keeps memory per shape
        sq[:min(h, SIZE), :min(w, SIZE)] = img[:SIZE, :SIZE]
        src = sq
        hw = (SIZE, SIZE)
    else:
        src = img[:SIZE, :SIZE]
        hw = (src.shape[0], src.shape[1])
    t = torch.from_numpy(cv2.cvtColor(src, cv2.COLOR_BGR2RGB)).float().div(255).permute(2, 0, 1)[None].to(m["dev"])
    # Run DISK in native FP32 (5.3x faster than FP16 autocast on non-Tensor-Core GPUs like GTX 1660 Ti)
    with torch.inference_mode():
        f = m["disk"](t, KPTS, pad_if_not_divisible=True)[0]
    k, d = f.keypoints.float().cpu(), f.descriptors.float().cpu()
    del t, f
    if m["fixed_shape"] and len(k) < KPTS:                # fixed point count only needed for MPS
        pad = KPTS - len(k)
        k = torch.cat([k, torch.full((pad, 2), SIZE - 1.0)]); d = torch.cat([d, torch.zeros(pad, d.shape[1])])
    valid = ((k[:, 0] < w - 2) & (k[:, 1] < h - 2)).numpy()   # points on the padding are dropped after matching
    return k, d, hw, valid


def _match(fa, fb):
    m = _models()
    torch, KF, dev = m["torch"], m["KF"], m["dev"]
    (k0, d0, hw0, v0), (k1, d1, hw1, v1) = fa, fb
    if v0.sum() < 8 or v1.sum() < 8:
        return 0, None
    with torch.inference_mode(), torch.amp.autocast("cuda", dtype=torch.float16, enabled=m["use_fp16"]):
        l0 = KF.laf_from_center_scale_ori(k0[None].to(dev), torch.ones(1, len(k0), 1, 1, device=dev))
        l1 = KF.laf_from_center_scale_ori(k1[None].to(dev), torch.ones(1, len(k1), 1, 1, device=dev))
        _, idx = m["lg"](d0.to(dev), d1.to(dev), l0, l1, hw1=torch.tensor(hw0, device=dev),
                         hw2=torch.tensor(hw1, device=dev))
    idx = idx.cpu().numpy()
    idx = idx[v0[idx[:, 0]] & v1[idx[:, 1]]] if len(idx) else idx
    if len(idx) < 8:
        return 0, None
    H, mask = cv2.findHomography(k0.numpy()[idx[:, 0]], k1.numpy()[idx[:, 1]], cv2.USAC_MAGSAC, 5.0,
                                 maxIters=5000, confidence=0.999)
    return (int(mask.sum()), H) if H is not None else (0, None)


def _sane(H, w, h):
    c = cv2.perspectiveTransform(np.float32([[0, 0], [w, 0], [w, h], [0, h]])[None], H)[0]
    poly = Polygon(c)
    if not poly.is_valid or poly.area <= 0:
        return False
    sc = (poly.area / (w * h)) ** 0.5
    return 0.03 <= sc <= 30 and poly.convex_hull.area / poly.area < 1.2


def _rot(img, r):
    return img if r == 0 else cv2.rotate(img, {90: cv2.ROTATE_90_CLOCKWISE, 180: cv2.ROTATE_180,
                                               270: cv2.ROTATE_90_COUNTERCLOCKWISE}[r])


def _rot_matrix(r, w, h):                # resized photo px -> rotated px
    return {0: np.eye(3), 90: np.array([[0, -1, h - 1], [1, 0, 0], [0, 0, 1.]]),
            180: np.array([[-1, 0, w - 1], [0, -1, h - 1], [0, 0, 1.]]),
            270: np.array([[0, 1, 0], [-1, 0, w - 1], [0, 0, 1.]])}[r]


# ---------------------------------------------------------------- orthophoto mosaic
def _fetch(layer, lv, i, j):
    th = LEVELS[lv]
    return satmatch.ortho(i * 2 * th, j * 2 * th, th, lv, layer=layer)


def _prefetch(keys):
    """Start downloading mosaic tiles in the background (files land in the cache; nothing is decoded twice)."""
    if not _pool:
        return
    for k in keys:
        if k not in _fut and k not in _tiles:
            _fut[k] = _pool.submit(_fetch, *k)


def _tile(layer, lv, i, j):
    k = (layer, lv, i, j)
    if k not in _tiles:
        f = _fut.pop(k, None)
        t = f.result() if f else _fetch(layer, lv, i, j)
        _tiles[k] = t[0] if t else None
        if len(_tiles) > _TILES_MAX:
            _tiles.pop(next(iter(_tiles)))
    return _tiles[k]


def _tiles_for(cx, cy, half, layer=None):
    """Mosaic level of a window and the tiles it is cut from."""
    layer = layer or satmatch.LAYER
    want = 2 * half / SIZE
    lv = max([l for l in LEVELS if l <= want * 1.05] or [min(LEVELS)])
    th = LEVELS[lv]
    g, x0, y1 = 2 * th, cx - half, cy + half
    return lv, [(layer, lv, i, j) for i in range(math.floor((x0 + th) / g), math.floor((x0 + 2 * half + th) / g) + 1)
                for j in range(math.floor((y1 - 2 * half + th) / g), math.floor((y1 + th) / g) + 1)]


def window(cx, cy, half, layer=None):
    """Orthophoto square centred at (cx, cy), 2*half metres wide, as SIZE x SIZE px -> (img, x0, y1, mpp).
    Cut from the mosaic level whose resolution matches the window, so coarse windows need few downloads."""
    layer = layer or satmatch.LAYER
    lv, keys = _tiles_for(cx, cy, half, layer=layer)
    th = LEVELS[lv]
    g, n = 2 * th, int(round(2 * half / lv))
    x0, y1 = cx - half, cy + half
    canvas = np.zeros((n, n, 3), np.uint8)
    for _, _, i, j in keys:
        t = _tile(layer, lv, i, j)
        if t is None:
            continue
        u0 = int(round((i * g - th - x0) / lv))
        v0 = int(round((y1 - (j * g + th)) / lv))
        a0, b0 = max(u0, 0), max(v0, 0)
        a1, b1 = min(u0 + t.shape[1], n), min(v0 + t.shape[0], n)
        if a1 > a0 and b1 > b0:
            canvas[b0:b1, a0:a1] = t[b0 - v0:b1 - v0, a0 - u0:a1 - u0]
    if (canvas.max(axis=2) == 0).mean() > 0.5:
        return None
    return cv2.resize(canvas, (SIZE, SIZE), interpolation=cv2.INTER_AREA), x0, y1, 2 * half / SIZE


def _window_feats(cx, cy, half, layer=None):
    layer = layer or satmatch.LAYER
    key = (layer, round(cx), round(cy), half)
    if key not in _wfeat:
        w = window(cx, cy, half, layer=layer)
        # Keep only window geo metadata (x0, y1, mpp) + extracted keypoints; drop the 768x768 RGB image
        # immediately so 150-300 cached windows don't waste ~500 MB of system RAM per worker.
        _wfeat[key] = ((None, w[1], w[2], w[3]), _feats(w[0])) if w else (None, None)
        if len(_wfeat) > _WFEAT_MAX:
            _wfeat.pop(next(iter(_wfeat)))
    return _wfeat[key]


# ---------------------------------------------------------------- search
def regions(ad):
    """(cx, cy, R): OCR cadastral sectors first (exact ground truth when visible on a screenshot),
    then the seller's pin area, then the commune the ad states, nearest the village first."""
    out = []
    for cx, cy, r in (ad.get("_sector_regions") or []):
        if not any(abs(cx - ox) < 600 and abs(cy - oy) < 600 for ox, oy, _ in out):
            out.append((cx, cy, r))
    p = locality.pin_xy(ad)
    if p and not any(abs(p[0] - ox) < 600 and abs(p[1] - oy) < 600 for ox, oy, _ in out):
        out.append((p[0], p[1], 1600))
    out += [(x, y, h) for x, y, h in locality.search_windows(ad)
            if not any(abs(x - ox) < 800 and abs(y - oy) < 800 for ox, oy, _ in out)]
    return out


def halves_for(img, ad):
    """Window sizes to try, the most likely first: the marking should cover about the ad's area."""
    marks = marking.find_markings(img)
    if marks and ad.get("area"):
        h, w = img.shape[:2]
        foot = max(h, w) * math.sqrt(ad["area"] / max(marks[0]["poly"].area, 1.0))
        return sorted(HALVES, key=lambda hh: abs(math.log(2 * hh / foot)))[:3]
    return (800, 400, 1600, 200)


def plan(regs, halves, max_windows=None):
    limit = max_windows if max_windows is not None else MAX_WINDOWS
    wins = []
    for k, (cx, cy, R) in enumerate(regs):
        for hi, half in enumerate(halves):
            offs = np.arange(-R + half / 2, R - half / 2 + 1, 1.5 * half) if R > half else [0.0]
            cells = sorted(((float(dx), float(dy)) for dx in offs for dy in offs), key=lambda d: d[0] ** 2 + d[1] ** 2)
            wins += [(k, hi, cx + dx, cy + dy, half) for dx, dy in cells]
    wins.sort(key=lambda w: (w[1], w[0]))          # the likely scale everywhere first, nearest region first
    return [(x, y, h) for _, _, x, y, h in wins[:limit]]


def locate(img, ad, rots=(0,), halves=None, layer=None):
    layer = layer or satmatch.LAYER
    h, w = img.shape[:2]
    s = SIZE / max(h, w)
    small = cv2.resize(img, (round(w * s), round(h * s)), interpolation=cv2.INTER_AREA)
    pf = {r: _feats(_rot(small, r)) for r in rots}
    for k in [k for k, f in _fut.items() if f.done()]:   # finished leftovers: the file is cached
        del _fut[k]
    best = None
    win_cap = int(os.environ.get("PF_L_FALLBACK_MAXWIN", "16")) if layer == satmatch.LAYER_2026 else MAX_WINDOWS
    P = plan(regions(ad), halves or halves_for(img, ad), max_windows=win_cap)
    try:
        for k, (cx, cy, half) in enumerate(P):
            for w in P[k:k + 6]:                     # download the next windows' tiles while this one is matched
                if (layer, round(w[0]), round(w[1]), w[2]) not in _wfeat:
                    _prefetch(_tiles_for(*w, layer=layer)[1])
            win, tf = _window_feats(cx, cy, half, layer=layer)
            if win is None:
                continue
            for r in rots:
                n, H = _match(pf[r], tf)
                pr = _rot(small, r)
                if H is None or n < MIN_INLIERS or not _sane(H, pr.shape[1], pr.shape[0]):
                    continue
                if best is None or n > best["inliers"]:
                    Ht = H @ _rot_matrix(r, small.shape[1], small.shape[0]) @ np.diag([s, s, 1.0])   # orig px -> window px
                    best = dict(H=Ht, x0=win[1], y1=win[2], mpp=win[3], inliers=n, rot=r, half=half, layer=layer)
            if best and best["inliers"] >= GOOD:
                break
    finally:
        # Release completed/stale prefetch futures holding decoded 27 MB orthophoto tile arrays
        for k in [k for k, f in _fut.items() if f.done()]:
            del _fut[k]
    return best


# ---------------------------------------------------------------- placement -> ground
def to_ground(pl, u, v):
    p = pl["H"] @ np.array([u, v, 1.0])
    return pl["x0"] + p[0] / p[2] * pl["mpp"], pl["y1"] - p[1] / p[2] * pl["mpp"]


def to_px_fn(pl):
    Hi = np.linalg.inv(pl["H"])

    def f(X, Y):
        q = Hi @ np.array([(X - pl["x0"]) / pl["mpp"], (pl["y1"] - Y) / pl["mpp"], 1.0])
        return q[0] / q[2], q[1] / q[2]
    return f


def view(pl, img):
    h, w = img.shape[:2]
    return Polygon([to_ground(pl, u, v) for u, v in ((0, 0), (w, 0), (w, h), (0, h))])


def tilt(pl, img):
    """max / min ground size of a pixel across the photo (1 = straight down)."""
    h, w = img.shape[:2]
    sizes = []
    for u, v in ((0, 0), (w, 0), (w, h), (0, h), (w / 2, h / 2)):
        a, b = np.array(to_ground(pl, u, v)), np.array(to_ground(pl, u + 1, v))
        sizes.append(np.hypot(*(a - b)))
    return max(sizes) / max(min(sizes), 1e-9)


def north_up(pl, img):
    """A similarity placement (x0, y1, mpp) if the photo is placed north-up without tilt, else None."""
    h, w = img.shape[:2]
    if tilt(pl, img) > 1.15:
        return None
    (ax, ay), (bx, by) = to_ground(pl, 0, 0), to_ground(pl, w, 0)
    if abs(math.degrees(math.atan2(by - ay, bx - ax))) > 3:
        return None
    return dict(x0=ax, y1=ay, mpp=math.hypot(bx - ax, by - ay) / w)


# ---------------------------------------------------------------- reading the answer
def map_answer(img, pl, ad):
    """Cadastre screenshot: refine with its own parcel lines, then read it like route G."""
    import pf2
    sim = north_up(pl, img)
    if not sim:
        return []
    vb = view(pl, img).bounds
    pool = georef.region_parcels(vb[0] - 60, vb[1] - 60, vb[2] + 60, vb[3] + 60)
    if not pool:
        return []
    T = georef.screenshot_lines(img)
    box = georef.map_box(T) or (0, 0, T.shape[1], T.shape[0])
    Tc = T[box[1]:box[3], box[0]:box[2]]
    geo = dict(sim)
    if Tc.sum() >= 300:
        r = georef.refine_at(Tc, pool, sim["x0"] + box[0] * sim["mpp"], sim["y1"] - box[1] * sim["mpp"], sim["mpp"])
        if r and r["score"] <= 3.0:
            geo = dict(x0=r["x0"] - box[0] * r["mpp"], y1=r["y1"] + box[1] * r["mpp"], mpp=r["mpp"])
    geo.update(pool=pool, tree=STRtree([g for _, g in pool]))
    return pf2.read_placement(img, geo, ad)


def photo_answer(img, pl, ad):
    """Other top-down / oblique drone photos: projective homography placement verified by area & IoU."""
    ad_area = ad.get("area")
    t_val = tilt(pl, img)
    # Allow mildly oblique drone shots (tilt up to 2.4) when LightGlue has a strong lock (>= 50 inliers)
    if not ad_area or t_val > (2.4 if pl.get("inliers", 0) >= 50 else 1.6):
        return []
    vw = view(pl, img)
    if not vw.is_valid or vw.area > 2.5e7:
        return []
    b = georef.marked_parcels(img, ad_area=ad_area, to_px=to_px_fn(pl), view=vw)
    if b:
        geoms = dict(georef.region_parcels(*vw.bounds))
        if b[0] in geoms and georef._area_ok(ad_area, geoms[b[0]].area):
            return [(b[0], "whole")]
    min_whole_iou = 0.6 if t_val > 1.6 else 0.5
    for m in marking.find_markings(img):
        gp = Polygon([to_ground(pl, u, v) for u, v in m["poly"].exterior.coords])
        gp = gp if gp.is_valid else gp.buffer(0)
        if gp.is_empty or gp.area < 150:
            continue
        x0, y0, x1, y1 = gp.bounds
        pool = georef.region_parcels(x0 - 150, y0 - 150, x1 + 150, y1 + 150)
        if not pool:
            continue
        kind, codes = georef.parcels_under(dict(pool=pool, tree=STRtree([g for _, g in pool])), gp)
        if not codes or len(codes) > 8:
            continue
        kind, codes = georef.settle(kind, codes, pool, ad_area)
        if not codes or kind not in ("whole", "several"):
            continue
        geoms = dict(pool)
        u = unary_union([geoms[c] for c in codes])
        if gp.intersection(u).area / gp.union(u).area < (min_whole_iou if kind == "whole" else 0.8):
            continue
        if not georef._area_ok(ad_area, u.area):
            continue
        return [(c, kind) for c in codes]
    return []


def _free():
    if not _m:
        return
    if _m["dev"].type == "mps":
        _m["torch"].mps.empty_cache()
    elif _m["dev"].type == "cuda":
        _m["torch"].cuda.empty_cache()


def _locate_safe(img, ad, rots, layer):
    try:
        return locate(img, ad, rots=rots, layer=layer)
    except RuntimeError as e:                             # out of GPU memory: free it and try once more
        if "out of memory" not in str(e):
            raise
        _wfeat.clear(); _free()
        return locate(img, ad, rots=rots, layer=layer)
    finally:
        _free()


def lg_codes(img, ad, is_map):
    """-> [(code, kind)], placement (Pass 1: 2020 local ortho; Pass 2 fallback: 2026 ingeocad ortho)"""
    rots = (0,) if is_map else (0, 90, 180, 270)
    layers = [satmatch.LAYER]
    if os.environ.get("PF_L_FALLBACK_2026", "1") != "0":
        layers.append(satmatch.LAYER_2026)

    last_pl = None
    for layer in layers:
        pl = _locate_safe(img, ad, rots, layer)
        if not pl:
            continue
        last_pl = pl
        ans = map_answer(img, pl, ad) if is_map else photo_answer(img, pl, ad)
        if ans:
            return ans, pl
    return [], last_pl
