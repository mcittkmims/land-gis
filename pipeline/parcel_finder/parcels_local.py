"""Our own copy of the cadastral parcels (layer cadastru_data:terenuri, snapshot "data current on 01.01.2026").

Built once from the GeoParquet file of the whole layer into SQLite with an R-tree:
    venv/bin/python -I parcels_local.py build mirror_parcels/cadastru_data_terenuri.parquet
query(params) answers the WFS requests the pipeline makes (see screenshot_match.wfs) in the same shape the server
returns (a list of GeoJSON features), or returns None when it cannot, and the caller then asks the server."""
import os, re, sqlite3, sys

HERE = os.path.dirname(os.path.abspath(__file__))
DB = os.environ.get("PF_PARCELS_DB", os.path.join(HERE, "parcels.sqlite"))
_con = None


def available():
    return os.path.exists(DB)


def _db():
    global _con
    if _con is None:
        _con = sqlite3.connect(f"file:{DB}?mode=ro", uri=True, check_same_thread=False)
    return _con


def _features(rows, limit=None):
    from shapely import from_wkb
    from shapely.geometry import mapping
    out = []
    for pid, code, aria, wkb in rows:
        if limit is not None and len(out) >= limit:
            break
        out.append({"type": "Feature", "id": f"terenuri.{pid}", "geometry": mapping(from_wkb(wkb)),
                    "properties": {"codcadastral": code, "aria": aria}})
    return out


def _bbox_rows(x0, y0, x1, y1):
    """Parcels whose bounding rectangle overlaps the box: what the server's bbox filter returns. Checked against
    500 saved server answers (535,000 parcels): 493 identical; in 7 the local answer has one extra parcel lying
    within 2 cm outside the box (the R-tree keeps 32-bit floats). Never fewer parcels than the server gave."""
    return _db().execute(
        "SELECT p.id, p.code, p.aria, p.wkb FROM idx i JOIN parcels p ON p.id = i.id "
        "WHERE i.x1 >= ? AND i.x0 <= ? AND i.y1 >= ? AND i.y0 <= ? ORDER BY p.id", (x0, x1, y0, y1)).fetchall()


def query(params):
    """-> list of features, or None if this request is not one the local copy can answer."""
    if not available() or params.get("typeNames", "cadastru_data:terenuri") != "cadastru_data:terenuri":
        return None
    limit = int(params["count"]) if params.get("count") else None
    if "bbox" in params and "CQL_FILTER" not in params:
        p = params["bbox"].split(",")
        if len(p) < 4 or (len(p) > 4 and p[4] != "EPSG:4026"):
            return None
        x0, y0, x1, y1 = map(float, p[:4])
        return _features(_bbox_rows(x0, y0, x1, y1), limit)
    cql = params.get("CQL_FILTER")
    if not cql or "bbox" in params:
        return None
    m = re.fullmatch(r"codcadastral='([^']*)'", cql)
    if m:
        return _features(_db().execute("SELECT id, code, aria, wkb FROM parcels WHERE code = ? ORDER BY id", (m[1],)), limit)
    m = re.fullmatch(r"codcadastral IN \((.*)\)", cql)
    if m:
        codes = re.findall(r"'([^']*)'", m[1])
        rows = []
        for k in range(0, len(codes), 500):
            part = codes[k:k + 500]
            rows += _db().execute(f"SELECT id, code, aria, wkb FROM parcels WHERE code IN ({','.join('?' * len(part))})",
                                  part).fetchall()
        return _features(sorted(rows), limit)
    m = re.fullmatch(r"codcadastral LIKE '([^'%_]+)%'", cql)
    if m:
        return _features(_db().execute("SELECT id, code, aria, wkb FROM parcels WHERE code >= ? AND code < ? ORDER BY id",
                                       (m[1], m[1] + "￿")), limit)
    m = re.fullmatch(r"\((.*)\) AND BBOX\(geom,([-\d.]+),([-\d.]+),([-\d.]+),([-\d.]+)\)", cql)
    if m:
        pats = re.findall(r"codcadastral LIKE '(_*)([^'_%]*)'", m[1])
        if not pats or len(pats) != m[1].count("LIKE"):
            return None
        ok = {(len(u), s) for u, s in pats}
        rows = [r for r in _bbox_rows(*map(float, m.groups()[1:]))
                if r[1] and any(len(r[1]) == n + len(s) and r[1].endswith(s) for n, s in ok)]
        return _features(rows, limit)
    return None


def build(parquet):
    import pyarrow.parquet as pq
    tmp = DB + ".building"
    if os.path.exists(tmp):
        os.remove(tmp)
    con = sqlite3.connect(tmp)
    con.executescript("""PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF;
        CREATE TABLE parcels(id INTEGER PRIMARY KEY, code TEXT, aria TEXT, landuse TEXT, wkb BLOB,
                             bx0 REAL, bx1 REAL, by0 REAL, by1 REAL);
        CREATE VIRTUAL TABLE idx USING rtree(id, x0, x1, y0, y1);
        CREATE TABLE meta(k TEXT PRIMARY KEY, v TEXT);""")
    pf = pq.ParquetFile(parquet)
    n = 0
    for b in pf.iter_batches(batch_size=50000, columns=["codcadastral", "aria", "landuse", "geometry", "bbox"]):
        d = b.to_pydict()
        ids = range(n + 1, n + 1 + b.num_rows)
        bb = [x or {} for x in d["bbox"]]
        con.executemany("INSERT INTO parcels VALUES (?,?,?,?,?,?,?,?,?)",
                        zip(ids, d["codcadastral"], d["aria"], d["landuse"], d["geometry"],
                            [x.get("xmin") for x in bb], [x.get("xmax") for x in bb],
                            [x.get("ymin") for x in bb], [x.get("ymax") for x in bb]))
        con.executemany("INSERT INTO idx VALUES (?,?,?,?,?)",
                        ((i, bb["xmin"], bb["xmax"], bb["ymin"], bb["ymax"]) for i, bb in zip(ids, d["bbox"]) if bb))
        n += b.num_rows
        if n % 500000 < 50000:
            print("rows", n, flush=True)
    con.execute("CREATE INDEX parcels_code ON parcels(code)")
    con.executemany("INSERT INTO meta VALUES (?,?)", [("rows", str(n)), ("source", os.path.basename(parquet)),
                                                      ("snapshot", "01.01.2026")])
    con.commit()
    con.close()
    os.replace(tmp, DB)
    print("built", DB, "rows", n)


if __name__ == "__main__" and len(sys.argv) > 2 and sys.argv[1] == "build":
    build(sys.argv[2])
