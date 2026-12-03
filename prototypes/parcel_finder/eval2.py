"""Evaluate parcel finder v2.

precision SNAP S        : 160 ads with known parcels (tuning + validation sets); text numbers are HIDDEN,
                          so only photo/screenshot routes can answer. Truth = every number in the ad text.
coverage  SNAP WORK N SEED [EXCLUDE_RESULTS_JSON] : random ads, all methods; downloads + OCRs as needed.
"""
import glob, json, os, random, subprocess, sys, time, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import pf2  # noqa: E402

UNIT = {"UNIT_ARE": 100, "UNIT_HECTARE": 10000, "UNIT_SQUARE_METER": 1, "UNIT_M2": 1}


RAW = "/Users/avremere/Documents/teza/land_data/data/raw"


def parse_detail(f):
    adv = (json.load(open(f)).get("data") or {}).get("advert") or {}
    fe = {}
    for g in adv.get("groups") or []:
        for c in g.get("controls") or []:
            ft = c.get("feature") or {}
            fe[ft.get("id")] = ft.get("value")
    a = fe.get(245)
    return dict(
        id=str(adv.get("id")),
        area=a["value"] * UNIT[a["unit"]] if isinstance(a, dict) and a.get("unit") in UNIT and a.get("value") else None,
        pin=fe.get(3) if isinstance(fe.get(3), dict) and "lat" in fe.get(3) else None,
        locality=bool(fe.get(8)), text=json.dumps(adv, ensure_ascii=False),
        imgs=fe.get(14) if isinstance(fe.get(14), list) else [])


def load_snapshot(snap):
    ads = {}
    for f in sorted(glob.glob(f"{snap}/999/details/*.json")):
        if f.endswith(".meta.json"):
            continue
        ad = parse_detail(f)
        ads[ad["id"]] = ad
    return ads


def load_ocr(*paths):
    ocr = {}
    for p in paths:
        for l in open(p):
            o = json.loads(l)
            ocr[os.path.basename(o["path"])] = o["items"]
    return ocr


def precision(snap, S, sets=("gt", "val")):
    ads = load_snapshot(snap)
    ocr = load_ocr(*[f"{S}/{n}_ocr.jsonl" for n in sets])
    tally = dict(ads=0, answered=0, right=0, wrong=0)
    by_route = {}
    for gtfile in [f"{S}/{n}_photos/gt.json" for n in sets]:
        for g in json.load(open(gtfile)):
            src = parse_detail(os.path.join(RAW, g["detail"])) if g.get("detail") else ads[g["id"]]
            ad = dict(src, files=g["files"])
            truth = set(pf2.text_codes(ad["text"]))
            found = pf2.find_parcels(ad, ocr, use_text=False)
            tally["ads"] += 1
            if not found:
                continue
            tally["answered"] += 1
            ok = all(c in truth for c in found)
            tally["right" if ok else "wrong"] += 1
            for c, ms in found.items():
                for m in ms:
                    k = m.split(":")[0]
                    by_route.setdefault(k, [0, 0])[0 if c in truth else 1] += 1
            print(g["id"], "RIGHT" if ok else "WRONG", found, "truth", sorted(truth), flush=True)
    print("\nPRECISION", tally, "\nby route [right, wrong]:", by_route)


def coverage(snap, work, n, seed, exclude=None):
    ads = load_snapshot(snap)
    pool = sorted(ads)
    if exclude:
        ex = {r["id"] for r in json.load(open(exclude))}
        pool = [a for a in pool if a not in ex]
    random.seed(seed)
    sample = [ads[i] for i in random.sample(pool, n)]
    photos = os.path.join(work, "photos")
    os.makedirs(photos, exist_ok=True)
    for ad in sample:
        ad["files"] = []
        for i, name in enumerate(ad["imgs"][:12]):
            p = os.path.join(photos, f"{ad['id']}_{i:02d}.jpg")
            if not os.path.exists(p):
                try:
                    req = urllib.request.Request(f"https://i.simpalsmedia.com/999.md/BoardImages/900x900/{name}",
                                                 headers={"User-Agent": "land-gis-research/0.1"})
                    open(p, "wb").write(urllib.request.urlopen(req, timeout=30).read())
                    time.sleep(0.25)
                except Exception as e:  # noqa: BLE001
                    print("photo fail", e); continue
            ad["files"].append(p)
    ocr_path = os.path.join(work, "ocr.jsonl")
    done = {os.path.basename(json.loads(l)["path"]) for l in open(ocr_path)} if os.path.exists(ocr_path) else set()
    todo = [p for a in sample for p in a["files"] if os.path.basename(p) not in done]
    for k in range(0, len(todo), 40):
        out = subprocess.run([os.path.join(HERE, "ocrbox")] + todo[k:k + 40], capture_output=True, text=True).stdout
        open(ocr_path, "a").write(out)
    ocr = load_ocr(ocr_path)
    rows = []
    for ad in sample:
        found = pf2.find_parcels(ad, ocr)
        areas = pf2.parcel_info(set(found))
        rows.append(dict(id=ad["id"], parcels=found, area_match=pf2.area_ok(ad["area"], list(areas.values())),
                         pin=bool(ad["pin"]), locality=ad["locality"]))
        if found:
            print(ad["id"], found, rows[-1]["area_match"], flush=True)
    json.dump(rows, open(os.path.join(work, "results_v2.json"), "w"), indent=1)
    N = len(rows)
    ex = [r for r in rows if r["parcels"]]
    meth = lambda r: {m.split(":")[0] for ms in r["parcels"].values() for m in ms}
    pct = lambda k: f"{k} ({100 * k / N:.0f}%)"
    print(f"\nCOVERAGE seed={seed}: {N} random ads")
    print("  exact parcel:", pct(len(ex)), "| area also matches:", pct(sum(1 for r in ex if r["area_match"])))
    for m in ["text", "photo", "GPS", "A", "A2", "B", "G", "S"]:
        print(f"  via {m:5}:", pct(sum(1 for r in ex if m in meth(r))))
    print("  only via photos/screenshots:", pct(sum(1 for r in ex if "text" not in meth(r))))


if __name__ == "__main__":
    if sys.argv[1] == "precision":
        precision(sys.argv[2], sys.argv[3], *(sys.argv[4:5] and [sys.argv[4].split(",")]))
    else:
        coverage(sys.argv[2], sys.argv[3], int(sys.argv[4]), int(sys.argv[5]), sys.argv[6] if len(sys.argv) > 6 else None)
