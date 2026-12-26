"""Parcel finder v2: text numbers + printed photo numbers + screenshot markings in any colour.

Screenshot routes per marked polygon (first that passes wins; all are verified against the cadastre):
  A   label      sector code(s) on the map + label inside the marking -> number exists (shape decides if several)
  A2  label+pin  label inside the marking, sector unknown -> parcels with that label within 3 km of the pin;
                 accept only if exactly one also matches the ad's area and the marking's shape
  B   shape      marking (in metres) vs every parcel of the visible sector(s) / near the pin; frozen rule:
                 shape overlap >= 0.9, context <= 9 px, clear gap >= 2 to the runner-up
"""
import json, math, os, re, sys
import cv2, numpy as np
from shapely.ops import unary_union
from shapely.geometry import Point, Polygon, shape
from shapely.affinity import translate, scale as sscale
from shapely.strtree import STRtree

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import screenshot_match as sm  # noqa: E402
import marking  # noqa: E402

C73 = re.compile(r"(?<![\d.])(\d{7})[ .,\-/](\d{3,4})(?:\.\d{2,3})?(?![\d])")
BARE11 = re.compile(r"(?<![+\d.])(\d{11})(?!\d)")
BARE10 = re.compile(r"(?<![+\d.])(\d{10})(?!\d)")
CANY = re.compile(r"(?:cadastr\w*|кадастр\w*)[^0-9]{0,25}(\d{7})[ .,\-/]?(\d{3,4})(?!\d)", re.I)
PHOTO_NUM = [re.compile(r"(?<!\d)(\d{7})\s*[.,:/_]\s*(\d{3,4})(?!\d)"),
             re.compile(r"(?<![\d.])(\d{7})[ \-]?(\d{3,4})(?![\d])"),          # 0124301151, 0124301 151 (v4d)
             re.compile(r"(?<!\d)(\d{7})\D{0,18}parcel\w*\D{0,4}(\d{1,4})(?!\d)", re.I)]


KEYWORD = re.compile(r"cadastr\w*|кадастр\w*", re.I)
CODE = re.compile(r"(?<![\d.])(\d{7})[ .,\-/]?(\d{3,4})(?![\d])")

# Phone number prefixes that should never be mistaken for bare cadastral codes
_PHONE_PREFIXES = ("373", "00373", "380", "407", "06", "07", "022", "023", "024", "025", "026", "027", "028", "029")


def _extract_raw_text(text):
    """Unpack JSON-wrapped text_payload into plain title+description so JSON IDs/URLs are excluded."""
    if not text:
        return ""
    if text.lstrip().startswith("{"):
        try:
            obj = json.loads(text)
            if isinstance(obj, dict) and ("title" in obj or "description" in obj):
                return f"{obj.get('title') or ''}\n{obj.get('description') or ''}"
        except ValueError:
            pass
    return text


def text_codes(text):
    raw = _extract_raw_text(text)
    codes = {m.group(1) + m.group(2).zfill(4) for m in C73.finditer(raw)}
    for k in KEYWORD.finditer(raw):                    # "Codurile cadastrale 0111305256 si 0111302256"
        for m in CODE.finditer(raw[k.end():k.end() + 240]):
            codes.add(m.group(1) + m.group(2).zfill(4))
    # Bare 11-digit and 10-digit (7-digit sector + 3-digit parcel without leading 0) codes
    for m in BARE11.finditer(raw):
        val = m.group(1)
        if not val.startswith(_PHONE_PREFIXES):
            codes.add(val)
    for m in BARE10.finditer(raw):
        val = m.group(1)
        if not val.startswith(_PHONE_PREFIXES):
            codes.add(val[:7] + "0" + val[7:])
    return sorted(codes)


def parcel_info(codes):
    if not codes:
        return {}
    lst = ",".join(f"'{c}'" for c in sorted(codes))
    feats = sm.wfs({"CQL_FILTER": f"codcadastral IN ({lst})", "propertyName": "codcadastral,aria"},
                   "info_" + "_".join(sorted(codes))[:150]) or []
    out = {}
    for f in feats:
        m = re.match(r"\s*([\d.]+)\s*ha", f["properties"].get("aria") or "")
        out[f["properties"]["codcadastral"]] = float(m.group(1)) * 10000 if m else None
    return out


def area_ok(ad_area, areas):
    vals = [a for a in areas if a]
    if not ad_area or not vals:
        return None
    tol = max(0.15 * ad_area, 100)
    return any(abs(a - ad_area) <= tol for a in vals) or abs(sum(vals) - ad_area) <= tol


def shape_only_iou(poly_px, parcel):
    """Pure shape agreement: screenshot polygon (y down) scaled to the parcel's area, centroids aligned."""
    p = Polygon([(x, -y) for x, y in poly_px.exterior.coords])
    if not p.is_valid:
        p = p.buffer(0)
    k = (parcel.area / max(p.area, 1e-9)) ** 0.5
    s = sscale(p, k, k, origin="centroid")
    return sm.iou(s, parcel)


def parcel_geom(code):
    feats = sm.wfs({"CQL_FILTER": f"codcadastral='{code}'"}, f"geom_{code}") or []
    if not feats:
        return None
    g = shape(feats[0]["geometry"])
    return g if g.geom_type == "Polygon" else max(g.geoms, key=lambda q: q.area)


def label_pin(labels, ad, poly_px):
    """A2: parcels with this label near the pin (or within the ad's commune territory when pinless);
    accept only if exactly one also matches area and shape."""
    if not labels:
        return None
    if ad.get("pin"):
        x, y = sm.TO_MD.transform(ad["pin"]["lon"], ad["pin"]["lat"])
        r = 3000
        bx0, by0, bx1, by1 = x - r, y - r, x + r, y + r
        cache_tag = f"{x:.0f}_{y:.0f}"
    else:
        import locality
        t = locality.territory(ad)
        if not t:
            return None
        bx0, by0, bx1, by1 = t["geom"].bounds
        cache_tag = f"terr_{bx0:.0f}_{by0:.0f}_{bx1:.0f}_{by1:.0f}"
    likes = " OR ".join(f"codcadastral LIKE '_______{l.zfill(4)}'" for l in sorted(set(labels)))
    feats = sm.wfs({"CQL_FILTER": f"({likes}) AND BBOX(geom,{bx0:.0f},{by0:.0f},{bx1:.0f},{by1:.0f})", "count": "2000"},
                   f"lp2_{'_'.join(sorted(set(labels)))}_{cache_tag}") or []
    ok = []
    for f in feats:
        g = shape(f["geometry"])
        g = g if g.geom_type == "Polygon" else max(g.geoms, key=lambda q: q.area)
        if ad.get("area") and not area_ok(ad["area"], [g.area]):
            continue
        if shape_only_iou(poly_px, g) >= 0.85:
            ok.append(f["properties"]["codcadastral"])
    return ok[0] if len(ok) == 1 else None


def match_polygon(img, poly, colour_mask, items, ad):
    sectors, labels, mpp = sm.read_text(items, poly)
    labels = [l for l in labels if len(l) >= 3]
    # A: sector + label
    label_found = set()
    if sectors and labels:
        label_found = sm.codes_exist({s + l.zfill(4) for s in sectors for l in labels})
        if len(label_found) == 1:
            code = next(iter(label_found))
            g = parcel_geom(code)
            if g is not None and shape_only_iou(poly, g) >= 0.8:
                return dict(route="A label", code=code)
    # A2: label + pin
    if labels and not label_found and not os.environ.get("PF_NO_A2"):
        c = label_pin(labels, ad, poly)
        if c:
            return dict(route="A2 label+pin", code=c)
    # B: shape + context
    pool = []
    for s in sectors:
        pool += sm.sector_parcels(s) or []
    if not pool and ad.get("pin"):
        pool = sm.pin_parcels(ad["pin"]["lat"], ad["pin"]["lon"]) or []
    if not pool:
        return None
    if mpp is None:
        if not ad.get("area"):
            return None
        mpp = math.sqrt(ad["area"] / poly.area)
    shot = sm.to_metres(poly, mpp)
    codes = [c for c, _ in pool]
    geoms = [g for _, g in pool]
    tree = STRtree(geoms)
    hsv = cv2.cvtColor(img, cv2.COLOR_BGR2HSV)
    lines = cv2.dilate(((marking.yellow_lines(hsv) | colour_mask) > 0).astype(np.uint8), np.ones((2, 2), np.uint8))
    dist = cv2.distanceTransform(1 - lines, cv2.DIST_L2, 3)
    scored = []
    for code, g in pool:
        if 0.6 < g.area / shot.area < 1.6:
            v = sm.iou(shot, g)
            if v >= 0.55:
                scored.append([code, v, None])
    scored.sort(key=lambda r: -r[1])
    for r in scored[:40]:
        r[2] = sm.context_cost(dist, poly, mpp, geoms[codes.index(r[0])], tree, geoms)
    if label_found:                                   # several label readings: shape decides among them
        lab = [r for r in scored[:40] if r[0] in label_found and r[1] >= 0.5]
        if lab:
            lab.sort(key=lambda r: (r[2], -r[1]))
            return dict(route="A label+shape", code=lab[0][0])
    top = sorted(scored[:40], key=lambda r: (r[2], -r[1]))
    if not top:
        return None
    gap = (top[1][2] - top[0][2]) if len(top) > 1 else 25.0
    if top[0][1] >= 0.9 and top[0][2] <= 9 and gap >= 2:
        return dict(route="B shape", code=top[0][0])
    return None


def screenshot_codes(path, items, ad):
    img = cv2.imread(path)
    if img is None or not marking.is_cadastre_map(img):
        return []
    found = []
    for cand in marking.find_markings(img):
        try:
            r = match_polygon(img, cand["poly"], cand["mask"], items, ad)
        except Exception as e:  # noqa: BLE001
            print("    match error", os.path.basename(path), e)
            r = None
        if r:
            found.append(dict(r, colour=cand["colour"], kind=cand["kind"], photo=os.path.basename(path)))
    return found


def find_parcels(ad, ocr, use_text=True):
    """ad: dict(id, area, pin, text, files). Returns {code: [methods]}."""
    found = {}
    if use_text:
        for c in parcel_info(text_codes(ad.get("text", ""))):
            found.setdefault(c, set()).add("text")
    pcodes = set()
    for p in ad["files"]:
        items_p = ocr.get(os.path.basename(p), [])
        joined_texts = []
        for it in items_p:
            clean_t = it["text"].replace("O", "0").replace("o", "0")
            joined_texts.append(clean_t)
            for rx in PHOTO_NUM:
                for m in rx.finditer(clean_t):
                    pcodes.add(m.group(1) + m.group(2).zfill(4))
        # Also scan joined OCR text of the photo so "0121122" + "Parcela: 101" across boxes matches
        if joined_texts:
            blob = " ".join(joined_texts)
            for m in PHOTO_NUM[2].finditer(blob):
                pcodes.add(m.group(1) + m.group(2).zfill(4))
    # a printed number counts if its area matches the ad, or if it explains the sale as several parcels
    # (areas add up to the ad's area) or as a portion (one parcel larger than the ad) - and it lies near the pin
    info = parcel_info(pcodes)
    def near(c):
        g = parcel_geom(c)
        if not ad.get("pin") or g is None:
            return True
        px, py = sm.TO_MD.transform(ad["pin"]["lon"], ad["pin"]["lat"])
        return g.centroid.distance(Point(px, py)) <= 5000
    cands = {c: a for c, a in info.items() if a and near(c)}
    ad_area = ad.get("area")
    if not ad_area:
        keep = set(cands) if len(cands) == 1 else set()
    else:
        tol = max(0.15 * ad_area, 100)
        keep = {c for c, a in cands.items() if abs(a - ad_area) <= tol}
        if len(keep) > 1 and abs(sum(cands[c] for c in keep) - ad_area) > tol:
            keep = set()                  # a list of similar plots (seller's portfolio): ambiguous, no answer
        elif not keep and cands:
            if abs(sum(cands.values()) - ad_area) <= tol:
                keep = set(cands)                                   # several parcels
            elif len(cands) == 1 and next(iter(cands.values())) > ad_area:
                keep = set(cands)                                   # portion of one parcel
    for c in keep:
        found.setdefault(c, set()).add("photo")
    # GPS coordinates written in the ad text or printed in a photo (e.g. Google Maps "point on map")
    texts = [ad.get("text", "")] + [it["text"] for p in ad["files"] for it in ocr.get(os.path.basename(p), [])]
    for c, kind in gps_codes(ad, texts):
        found.setdefault(c, set()).add("GPS:" + kind)
    # Extract 7-digit cadastral sector codes from OCR across ALL photos of this ad.
    # Always extract (even when a seller pin exists, because pins can be kilometres off or demoted),
    # and accept rural/extravilan sectors with >= 1 parcel (not just >= 3).
    sec_re = re.compile(r"\b(\d{7})\b")
    secs = []
    for p in ad["files"]:
        for it in ocr.get(os.path.basename(p), []):
            t = it["text"].replace(" ", "").replace("O", "0").replace("o", "0")
            for m in sec_re.finditer(t):
                s = m.group(1)
                if s not in secs:
                    secs.append(s)
    sec_regions = []
    valid_secs = []
    for s in secs[:6]:
        try:
            pts = sm.sector_parcels(s) or []
        except Exception:
            pts = []
        if len(pts) >= 1:
            valid_secs.append(s)
            xs = [g.centroid.x for _, g in pts[:400]]
            ys = [g.centroid.y for _, g in pts[:400]]
            cx = float(sorted(xs)[len(xs) // 2])
            cy = float(sorted(ys)[len(ys) // 2])
            sec_regions.append((cx, cy, 1400))
    if sec_regions:
        ad["_sector_regions"] = sec_regions
    if valid_secs:
        ad["_ocr_sectors"] = valid_secs

    for p in ad["files"]:
        items_p = ocr.get(os.path.basename(p), [])
        for r in screenshot_codes(p, items_p, ad):
            found.setdefault(r["code"], set()).add(r["route"].split()[0] + ":" + r["colour"])
        if not os.environ.get("PF_NO_GEOREF"):
            g = georef_codes(p, items_p, ad)
            for code, kind in g:
                found.setdefault(code, set()).add("G:" + kind)
            if not g and os.environ.get("PF_MAPSAT", "0") == "1":
                for code, kind in map_sat_codes(p, ad):
                    found.setdefault(code, set()).add("M:" + kind)

    # learned matching (route L) for cadastre screenshots with imagery that nothing placed
    if not found and os.environ.get("PF_L", "1") == "1":
        for p in ad["files"]:
            for code, kind in lg_route(p, ad, is_map=True):
                found.setdefault(code, set()).add("L:" + kind)
            if found:
                break
    # satellite matching on the national orthophoto (only for ads nothing else solved, unless forced)
    if not os.environ.get("PF_NO_SAT") and (not found or os.environ.get("PF_SAT_ALWAYS")):
        import satmatch
        for p in ad["files"]:
            img = cv2.imread(p)
            if img is None:
                continue
            try:
                res, _ = satmatch.sat_parcels(img, ad)
            except Exception as e:  # noqa: BLE001
                print("    sat error", os.path.basename(p), e)
                res = []
            for code, kind in res:
                found.setdefault(code, set()).add("S:" + kind)
            if res and not os.environ.get("PF_SAT_ALWAYS"):
                break
    # learned matching (route L) for other top-down photos with a seller marking
    if not found and os.environ.get("PF_L", "1") == "1":
        for p in ad["files"]:
            for code, kind in lg_route(p, ad, is_map=False):
                found.setdefault(code, set()).add("L:" + kind)
            if found:
                break
    # routes disagree: keep what the ad text states or two independent methods agree on, drop lone outliers
    route = lambda ms: {m.split(":")[0] for m in ms}
    strong = {c for c, ms in found.items() if len(route(ms)) >= 2 or "text" in route(ms)}
    if strong:
        found = {c: ms for c, ms in found.items() if c in strong}
    # Fallback approximate circle from OCR'd 7-digit cadastral sector when exact matching failed on a pinless ad
    if not found and not ad.get("pin") and not ad.get("_approx_pin") and ad.get("_sector_regions"):
        try:
            from pyproj import Transformer
            cx, cy, _r = ad["_sector_regions"][0]
            to_wgs = Transformer.from_crs("EPSG:4026", "EPSG:4326", always_xy=True)
            lon, lat = to_wgs.transform(cx, cy)
            if 45.0 <= lat <= 49.0 and 26.5 <= lon <= 30.5:
                ad["_approx_pin"] = {"lat": float(lat), "lon": float(lon), "radius_m": 600, "inliers": 0}
        except Exception:
            pass
    return {c: sorted(m) for c, m in found.items()}


COORD = re.compile(r"(?<!\d)(4[5-8]\.\d{4,})\s*[,;]?\s*(2[6-9]\.\d{4,})(?!\d)")


def gps_codes(ad, texts):
    import georef, gmaps, locality
    out = []
    pin = sm.TO_MD.transform(ad["pin"]["lon"], ad["pin"]["lat"]) if ad.get("pin") else None
    terr = locality.territory(ad) if not pin else None
    seen = set()

    def _check_point(lat, lon, source):
        key = (round(lat, 6), round(lon, 6))
        if key in seen:
            return
        seen.add(key)
        x, y = sm.TO_MD.transform(lon, lat)
        pt = Point(x, y)
        # Validate location agreement: within 3 km of seller pin (or 10 km of commune territory when pinless)
        if pin:
            max_dist = 3000 if source == "gmaps" else 1000
            if pt.distance(Point(*pin)) > max_dist:
                # Allow Google Maps link to override a wildly misplaced seller pin if it agrees with the commune
                t2 = locality.territory(ad)
                if not (source == "gmaps" and t2 and t2["geom"].distance(pt) <= 5000):
                    return
        elif terr:
            if terr["geom"].distance(pt) > 10000:
                return
        pool = georef.region_parcels(x - 60, y - 60, x + 60, y + 60)
        hit = [(c, g) for c, g in pool if g.contains(pt)]
        matched = False
        if len(hit) == 1:
            c, g = hit[0]
            min_edge = 2.0 if source == "gmaps" else 3.0
            if g.boundary.distance(pt) >= min_edge:
                a = ad.get("area")
                a_ok = area_ok(a, [g.area])
                # For Google Maps links, require area agreement (or portion) when ad_area is known
                if source == "gmaps":
                    if a_ok in (True, None):
                        out.append((c, "whole"))
                        matched = True
                    elif a and g.area > a:
                        out.append((c, "portion"))
                        matched = True
                else:
                    kind = "whole" if a_ok in (True, None) else ("portion" if a and g.area > a else "part-of-several")
                    out.append((c, kind))
                    matched = True
        # Even when a Google Maps link lands on the road / multi-lot boundary, upgrade the ad's pin!
        if source == "gmaps" and not matched:
            ad["_approx_pin"] = {
                "lat": float(lat),
                "lon": float(lon),
                "radius_m": 100,
                "inliers": 999,
                "override": True,
            }
            # Also seed ad["pin"] immediately so downstream screenshot/LightGlue routes search here first
            if not ad.get("pin"):
                ad["pin"] = {"lat": float(lat), "lon": float(lon), "zoom": 17}

    for t in texts:
        raw = _extract_raw_text(t)
        for lat, lon, _url in gmaps.resolve_all_in_text(raw):
            _check_point(lat, lon, "gmaps")
        for m in COORD.finditer(raw):
            _check_point(float(m.group(1)), float(m.group(2)), "coord")
    return out


def _locked(geo):
    """A placement is trusted when the parcel labels agree, or the line pattern fits clearly better than elsewhere."""
    if not geo:
        return False
    a, n = geo["label_check"]
    return (a >= 3 and a >= 0.6 * n) or (geo["score"] <= 1.5 and geo["second"] >= 2 * geo["score"])


def territory_georef(img, items, ad, geo):
    """The pin was missing or wrong (district default, a same-name village elsewhere): search the commune the ad
    states, window by window (3 x 3 km, nearest the village first), and keep the first trusted placement."""
    import georef, locality
    mode = os.environ.get("PF_TERRITORY", "1")
    if mode == "0" or (geo and geo.get("where") == "sector"):
        return geo
    if mode == "1" and locality.pin_trusted(ad):
        return geo
    p = locality.pin_xy(ad) if geo else None                        # the pin's own area was already searched
    for cx, cy, half in locality.search_windows(ad):
        if p and abs(cx - p[0]) < 700 and abs(cy - p[1]) < 700:
            continue
        try:
            g2 = georef.georeference(img, items, ad, region=(cx, cy, half, "territory"))
        except Exception as e:  # noqa: BLE001
            print("    territory georef error", e)
            continue
        if _locked(g2):
            return g2
    return geo


def lg_route(path, ad, is_map):
    """Route L (lgmatch.py): learned feature matching on the orthophoto. Needs torch + kornia; skipped without them."""
    try:
        import lgmatch, satmatch
    except ImportError:
        return []
    img = cv2.imread(path)
    if img is None or bool(marking.is_cadastre_map(img)) != is_map:
        return []
    if is_map and satmatch.imagery_mask(img).mean() < 255 * 0.2:
        return []                                   # a vector-only map: no imagery to match
    if not is_map and (
        not satmatch.is_topdown_candidate(img)
        or (not marking.find_markings(img) and not (not ad.get("pin") and ad.get("_sector_regions")))
    ):
        return []
    try:
        res, pl = lgmatch.lg_codes(img, ad, is_map)
    except Exception as e:  # noqa: BLE001
        print("    lg error", os.path.basename(path), e)
        return []
    if pl:
        print(f"    L {os.path.basename(path)} inliers={pl['inliers']} half={pl['half']} rot={pl['rot']} layer={pl.get('layer', '2020')} -> {res}", flush=True)
        can_set_approx = (not ad.get("pin") and pl.get("inliers", 0) >= 75) or (
            pl.get("inliers", 0) >= 150 and (ad.get("_approx_radius_m") or 999) >= 500
        )
        if not res and can_set_approx:
            try:
                from pyproj import Transformer
                marks = marking.find_markings(img)
                if marks:
                    c = marks[0]["poly"].centroid
                    gx, gy = lgmatch.to_ground(pl, c.x, c.y)
                    r_m = int(min(350, max(150, pl.get("half", 800) * 0.25)))
                else:
                    h, w = img.shape[:2]
                    gx, gy = lgmatch.to_ground(pl, w / 2.0, h / 2.0)
                    r_m = int(min(400, max(200, pl.get("half", 800) * 0.3)))
                to_wgs = Transformer.from_crs("EPSG:4026", "EPSG:4326", always_xy=True)
                lon, lat = to_wgs.transform(gx, gy)
                if 45.0 <= lat <= 49.0 and 26.5 <= lon <= 30.5:
                    prev = ad.get("_approx_pin")
                    if not prev or pl["inliers"] > prev["inliers"]:
                        ad["_approx_pin"] = {
                            "lat": float(lat),
                            "lon": float(lon),
                            "radius_m": r_m,
                            "inliers": int(pl["inliers"]),
                            "override": bool(ad.get("pin") and pl.get("inliers", 0) >= 150),
                        }
            except Exception:
                pass
    return res


def map_sat_codes(path, ad):
    """Route M (see satmatch.map_parcels): e-Cadastru screenshots with imagery, placed on the orthophoto."""
    import satmatch, locality
    img = cv2.imread(path)
    if img is None or not marking.is_cadastre_map(img):
        return []
    centres = []
    if not locality.pin_trusted(ad):
        t = locality.territory(ad)
        if t:
            c = (t["village"] or t["geom"]).centroid
            centres.append((c.x, c.y))
    try:
        res, _ = satmatch.map_parcels(img, ad, centres)
    except Exception as e:  # noqa: BLE001
        print("    mapsat error", os.path.basename(path), e)
        return []
    return res


def georef_codes(path, items, ad):
    import georef
    img = cv2.imread(path)
    if img is None or not marking.is_cadastre_map(img):
        return []
    try:
        geo = georef.georeference(img, items, ad)
    except Exception as e:  # noqa: BLE001
        print("    georef error", os.path.basename(path), e)
        return []
    if not _locked(geo):
        geo = territory_georef(img, items, ad, geo)
    if not _locked(geo):
        return []
    return read_placement(img, geo, ad)


def read_placement(img, geo, ad):
    """A screenshot placed north-up on the ground (geo: x0, y1 = ground of pixel (0, 0), mpp, pool): which parcels
    does the seller's marking cover, or which parcel's boundary did they draw?"""
    import georef
    marks = marking.find_markings(img)
    boundary = lambda: ([(r[0], "whole")] if os.environ.get("PF_G_BOUNDARY", "1") == "1" and
                        (r := georef.marked_parcels(img, geo, ad_area=ad.get("area"))) else [])
    if not marks:
        return boundary()
    if os.environ.get("PF_G_ALLMARKS", "1") != "1":
        marks = marks[:1]                                              # v4: strongest marking only
    for k, m in enumerate(marks):
        gp = georef.to_ground(geo, m["poly"])
        if not gp.is_valid:
            gp = gp.buffer(0)
        if gp.is_empty:
            continue
        # the parcels right around the marking (the search region can end inside the screenshot)
        x0, y0, x1, y1 = gp.bounds
        pool = (os.environ.get("PF_G_LOCAL", "1") == "1" and georef.region_parcels(x0 - 100, y0 - 100, x1 + 100, y1 + 100)) \
            or geo["pool"]
        local = dict(geo, pool=pool, tree=STRtree([g for _, g in pool]))
        geoms = dict(pool)
        kind, codes = georef.parcels_under(local, gp)
        if not codes:
            continue
        kind, codes = georef.settle(kind, codes, pool, ad.get("area"))
        if not codes or (kind == "portion" and not os.environ.get("PF_G_PORTION")):
            continue                      # portions: wrong all 4 times on known ads (like satellite portions)
        if k > 0 and kind in ("whole", "several"):
            # a later candidate must really outline its answer (same rule as the satellite route)
            u = unary_union([geoms[c] for c in codes])
            if gp.intersection(u).area / max(gp.union(u).area, 1e-9) < (0.5 if kind == "whole" else 0.8):
                continue
        return [(c, kind) for c in codes]
    return boundary()                     # no candidate shape worked: look for a parcel whose boundary is drawn
