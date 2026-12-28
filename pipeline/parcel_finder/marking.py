"""Find the parcel a seller marked on a cadastre-map screenshot, in any colour, as an outline or a fill.

find_markings(img) -> list of candidates, best first:
    dict(poly=shapely Polygon in pixel coords (y down), colour=str, kind='outline'|'fill', score=float, mask=uint8)
The caller verifies each candidate against the cadastre, so this step may be permissive;
it only has to put the real marking among the first few candidates.
"""
import cv2
import numpy as np
from shapely.geometry import Polygon

# hue ranges in OpenCV units (0-179); saturated, bright pixels only (seller markings are vivid;
# e-Cadastru's own road / public-land fills are muted red-brown and fall below these thresholds)
COLOURS = {
    "red":    [((0, 8), 160, 140), ((170, 180), 160, 140)],
    "orange": [((9, 19), 180, 180)],
    "green":  [((40, 85), 130, 130)],
    "cyan":   [((86, 99), 150, 150)],
    "blue":   [((100, 130), 150, 90)],
    "purple": [((131, 169), 110, 120)],
}

# Vivid yellow markings (e.g. O'Key Imobil / drone polygons & circles): safe ONLY on non-cadastre photos
# where e-Cadastru's yellow parcel grid is absent.
YELLOW_NON_MAP = [((20, 38), 150, 170)]

# On e-Cadastru maps, building footprints are drawn in teal-green (hue ~72-85). Narrow green on
# cadastre maps to lime-green (hue 45-70, matching georef.marked_parcels) so building footprints
# never fuse with a seller's green parcel selection outline or emit false building candidates.
GREEN_CAD_MAP = [((45, 70), 130, 130)]


import os
if os.environ.get("PF_COLOURS"):
    COLOURS = {k: v for k, v in COLOURS.items() if k in os.environ["PF_COLOURS"].split(",")}


def colour_mask(hsv, specs):
    h, s, v = hsv[..., 0], hsv[..., 1], hsv[..., 2]
    m = np.zeros(h.shape, bool)
    for (lo, hi), smin, vmin in specs:
        m |= (h >= lo) & (h <= hi) & (s >= smin) & (v >= vmin)
    return m.astype(np.uint8)


def yellow_lines(hsv):
    h, s, v = hsv[..., 0], hsv[..., 1], hsv[..., 2]
    return ((h > 22) & (h < 38) & (s > 150) & (v > 180)).astype(np.uint8)


def is_cadastre_map(img):
    hsv = cv2.cvtColor(img, cv2.COLOR_BGR2HSV)
    y = yellow_lines(hsv)
    thin = y & (1 - cv2.morphologyEx(y, cv2.MORPH_OPEN, np.ones((5, 5), np.uint8)))
    return y.mean() >= 0.003 and thin.sum() / max(y.sum(), 1) > 0.6


def _poly(c):
    ap = cv2.approxPolyDP(c, 0.015 * cv2.arcLength(c, True), True)
    pts = [(float(p[0][0]), float(p[0][1])) for p in ap]
    if len(pts) < 3:
        return None, 0
    p = Polygon(pts)
    if not p.is_valid:
        p = p.buffer(0)
        if p.geom_type != "Polygon":
            return None, 0
    return p, len(pts)


# Second pass, used only when the vivid pass finds nothing (so it cannot change an answer that already works):
# - hysteresis: grow vivid pixels into connected, slightly paler ones of the same hue (anti-aliased thin outlines);
# - pale green: e-Cadastru-style translucent highlight (hue ~55, S 50-130, brighter than the imagery under it);
# - thin strips: an outline around a narrow plot covers 40-60% of it, so such shapes count as the plot itself.
# Weak candidates are tried only on cadastre maps, must have no parcel line running through them (the seller's
# marking hides the plot's own border, so 'along the lines' cannot be tested) and rank below any vivid one.
WEAK_S, WEAK_V = 0.7, 0.85
PALE_GREEN = ((48, 68), 50, 130, 155)       # hue range, S min, S max, V min
WEAK_MAX_INSIDE_YELLOW = 0.002


def _shapes(m, name, ylw, W, H, weak=False, ymask=None):
    out = []
    mc = cv2.morphologyEx(m, cv2.MORPH_CLOSE, np.ones((5, 5), np.uint8))
    cnts, _ = cv2.findContours(mc, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    for c in cnts:
        area = cv2.contourArea(c)
        if area < 250 or area > 0.45 * W * H:
            continue
        hull = cv2.convexHull(c)
        solidity = area / max(cv2.contourArea(hull), 1)
        filled = cv2.drawContours(np.zeros_like(m), [c], -1, 1, -1)
        ratio = cv2.countNonZero(filled & m) / area
        kind = "outline" if ratio < 0.4 else "fill" if ratio > 0.6 else ("fill" if weak else None)
        min_sol = 0.65 if kind == "outline" else 0.8
        if kind is None or solidity < min_sol:
            continue
        # Keep true concave contour for L-shaped / corner outlines instead of flattening to convex hull
        use_contour = c if (kind != "outline" or solidity < 0.85) else hull
        poly, nv = _poly(use_contour)
        if poly is None or nv > 14:
            continue
        x, y, w, h = cv2.boundingRect(c)
        elong = max(w, h) / max(min(w, h), 1)
        if elong > 12:                        # long strips: roads, boundaries
            continue
        # touches the image border on two sides -> probably a UI panel or a big zoning area
        if (x <= 1) + (y <= 1) + (x + w >= W - 1) + (y + h >= H - 1) >= 2:
            continue
        # how much of the outline runs along / meets yellow parcel lines (real parcels share edges)
        ring = cv2.drawContours(np.zeros_like(m), [c], -1, 1, 9) & (1 - cv2.erode(filled, np.ones((5, 5), np.uint8)))
        align = cv2.countNonZero(ring & ylw) / max(cv2.countNonZero(ring), 1)
        if weak:
            inner = cv2.erode(filled, np.ones((9, 9), np.uint8))
            if cv2.countNonZero(inner & ymask) > WEAK_MAX_INSIDE_YELLOW * max(cv2.countNonZero(inner), 1):
                continue
        score = (1.0 if kind == "outline" else 0.8) * (0.5 + align) * min(1.0, area / 2000) * solidity
        out.append(dict(poly=poly, colour=name, kind=kind, score=round(score * (0.5 if weak else 1), 3),
                        align=round(align, 2), area=int(area), mask=m, weak=weak))
    return out


def _weak_masks(hsv, cad_map=True):
    h, s, v = hsv[..., 0], hsv[..., 1], hsv[..., 2]
    for name, specs in COLOURS.items():
        if name == "red":                   # paler red is e-Cadastru's own road / public-land fill
            continue
        if cad_map and name == "green":
            specs = GREEN_CAD_MAP
        strong = colour_mask(hsv, specs)
        if strong.sum() < 30:
            continue
        loose = colour_mask(hsv, [(hr, smin * WEAK_S, vmin * WEAK_V) for hr, smin, vmin in specs])
        n, lab = cv2.connectedComponents(loose, connectivity=8)
        keep = np.zeros(n, bool)
        keep[np.unique(lab[strong > 0])] = True
        keep[0] = False
        yield name, keep[lab].astype(np.uint8)
    (lo, hi), smin, smax, vmin = PALE_GREEN
    pale = ((h >= lo) & (h <= hi) & (s >= smin) & (s <= smax) & (v >= vmin)).astype(np.uint8)
    pale = cv2.morphologyEx(pale, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
    if pale.sum() >= 150:
        yield "pale-green", pale


def _pale_green_mask(hsv):
    h, s, v = hsv[..., 0], hsv[..., 1], hsv[..., 2]
    (lo, hi), smin, _smax, vmin = PALE_GREEN
    pale = ((h >= lo) & (h <= hi) & (s >= smin) & (v >= vmin)).astype(np.uint8)
    pale = cv2.morphologyEx(pale, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
    return pale


def _overlaps_existing(poly, existing, min_iou=0.6):
    for e in existing:
        try:
            inter = poly.intersection(e["poly"]).area
            if inter > 0 and inter / max(poly.union(e["poly"]).area, 1e-9) >= min_iou:
                return True
        except Exception:  # noqa: BLE001
            continue
    return False


def find_markings(img, max_candidates=6):
    H, W = img.shape[:2]
    hsv = cv2.cvtColor(img, cv2.COLOR_BGR2HSV)
    ymask = yellow_lines(hsv)
    ylw = cv2.dilate(ymask, np.ones((7, 7), np.uint8))
    cad_map = is_cadastre_map(img)
    cands = []
    for name, specs in COLOURS.items():
        eff_specs = GREEN_CAD_MAP if (cad_map and name == "green") else specs
        m = colour_mask(hsv, eff_specs)
        if m.sum() < 150:
            continue
        cands += _shapes(m, name, ylw, W, H)
    # Yellow polygons/outlines on drone & satellite photos (non-cadastre only)
    if not cad_map and (not os.environ.get("PF_COLOURS") or "yellow" in os.environ.get("PF_COLOURS", "").split(",")):
        ym = colour_mask(hsv, YELLOW_NON_MAP)
        if ym.sum() >= 150:
            cands += _shapes(ym, "yellow", ylw, W, H)
    # Always append non-overlapping weak/pale-green fallbacks ranked below vivid shapes so a stray
    # UI icon or pin never suppresses a translucent e-Cadastru parcel highlight.
    if os.environ.get("PF_WEAK", "1") == "1":
        weak_cands = []
        if cad_map:
            for name, m in _weak_masks(hsv, cad_map=True):
                weak_cands += _shapes(m, name, ylw, W, H, weak=True, ymask=ymask)
        else:
            pale = _pale_green_mask(hsv)
            if pale.sum() >= 150:
                weak_cands += _shapes(pale, "pale-green", ylw, W, H, weak=True, ymask=ymask)
        for wc in weak_cands:
            if not _overlaps_existing(wc["poly"], cands):
                cands.append(wc)
    cands.sort(key=lambda c: -c["score"])
    # several near-identical shapes of one colour (zoning patterns, many fills) -> ambiguous, keep the best few
    return cands[:max_candidates]


def draw(img, cands, path):
    out = img.copy()
    for i, c in enumerate(cands):
        pts = np.array([[int(x), int(y)] for x, y in c["poly"].exterior.coords], np.int32)
        col = (255, 0, 255) if i == 0 else (0, 255, 255)
        cv2.polylines(out, [pts], True, col, 4 if i == 0 else 2)
        x, y = pts[0]
        cv2.putText(out, f"{i}:{c['colour']}/{c['kind']} {c['score']}", (int(x), int(y)), cv2.FONT_HERSHEY_SIMPLEX, 0.6, col, 2)
    cv2.imwrite(path, out)
