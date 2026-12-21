"""Export a compact static demo snapshot from PostGIS for Cloudflare Pages preview."""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

import psycopg2
import psycopg2.extras
from dotenv import load_dotenv


REPO_ROOT = Path(__file__).resolve().parent.parent
OUT_PATH = REPO_ROOT / "frontend" / "public" / "demo-data.json"


def connect():
    load_dotenv(REPO_ROOT / ".env")
    return psycopg2.connect(
        host=os.getenv("PGHOST", "localhost"),
        port=int(os.getenv("PGPORT", "5432")),
        dbname=os.getenv("PGDATABASE", "landgis"),
        user=os.getenv("PGUSER", "landgis"),
        password=os.getenv("PGPASSWORD", "landgis"),
    )


def select_listing_ids(cur) -> list[int]:
    ids: list[int] = []
    seen: set[int] = set()

    def add(rows):
        for (lid,) in rows:
            if lid not in seen:
                seen.add(lid)
                ids.append(lid)

    # 1. Showcase multi-portal groups + their full membership
    cur.execute(
        """
        WITH top_groups AS (
            SELECT dgm.group_id
            FROM duplicate_group_member dgm
            JOIN listing l ON l.id = dgm.listing_id
            LEFT JOIN listing_parcel lp ON lp.listing_id = l.id
            WHERE l.active = true
            GROUP BY dgm.group_id
            HAVING count(DISTINCT l.portal) >= 2
            ORDER BY
                CASE WHEN dgm.group_id IN (25685, 25713, 25779) THEN 0 ELSE 1 END,
                bool_or(lp.cadastral_code IS NOT NULL) DESC,
                count(*) DESC,
                dgm.group_id
            LIMIT 18
        )
        SELECT l.id
        FROM duplicate_group_member dgm
        JOIN top_groups tg ON tg.group_id = dgm.group_id
        JOIN listing l ON l.id = dgm.listing_id
        WHERE l.active = true
        ORDER BY dgm.group_id, l.id
        """
    )
    add(cur.fetchall())

    # 2. Listings with price-history changes (great for chart + Price drops filter)
    cur.execute(
        """
        SELECT l.id
        FROM listing l
        WHERE l.active = true
          AND EXISTS (SELECT 1 FROM listing_change lc WHERE lc.listing_id = l.id AND lc.field = 'price')
        ORDER BY (SELECT count(*) FROM listing_change lc WHERE lc.listing_id = l.id AND lc.field = 'price') DESC,
                 l.last_seen_at DESC, l.id DESC
        LIMIT 40
        """
    )
    add(cur.fetchall())

    # 3. Exact parcels across diverse communes & districts
    cur.execute(
        """
        WITH ranked AS (
            SELECT l.id,
                   row_number() OVER (
                       PARTITION BY COALESCE(l.commune, l.district, 'other')
                       ORDER BY l.last_seen_at DESC, l.id DESC
                   ) AS rn
            FROM listing l
            JOIN listing_parcel lp ON lp.listing_id = l.id
            WHERE l.active = true
              AND l.location_kind = 'exact_parcel'
              AND l.price IS NOT NULL
        )
        SELECT id FROM ranked
        ORDER BY rn, id DESC
        LIMIT 85
        """
    )
    add(cur.fetchall())

    # 4. Portions of parcels
    cur.execute(
        """
        SELECT l.id
        FROM listing l
        JOIN listing_parcel lp ON lp.listing_id = l.id
        WHERE l.active = true
          AND l.location_kind = 'portion'
        ORDER BY l.last_seen_at DESC, l.id DESC
        LIMIT 20
        """
    )
    add(cur.fetchall())

    # 5. Approximate pins distributed across Moldova
    cur.execute(
        """
        WITH ranked AS (
            SELECT l.id,
                   row_number() OVER (
                       PARTITION BY COALESCE(l.commune, l.district, 'other')
                       ORDER BY l.last_seen_at DESC, l.id DESC
                   ) AS rn
            FROM listing l
            WHERE l.active = true
              AND l.location_kind = 'approximate'
              AND l.pin_geom IS NOT NULL
              AND l.price IS NOT NULL
        )
        SELECT id FROM ranked
        ORDER BY rn, id DESC
        LIMIT 95
        """
    )
    add(cur.fetchall())

    # 6. Village / locality-only listings (including different currencies & terrain types)
    cur.execute(
        """
        WITH ranked AS (
            SELECT l.id,
                   row_number() OVER (
                       PARTITION BY COALESCE(l.terrain_type, 'other'), COALESCE(l.currency, 'EUR')
                       ORDER BY l.last_seen_at DESC, l.id DESC
                   ) AS rn
            FROM listing l
            WHERE l.active = true
              AND l.location_kind = 'village'
              AND l.price IS NOT NULL
        )
        SELECT id FROM ranked
        ORDER BY rn, id DESC
        LIMIT 45
        """
    )
    add(cur.fetchall())

    # Pull in any remaining duplicate-group siblings for selected listings so multi-portal offers stay consistent
    cur.execute(
        """
        SELECT DISTINCT dgm2.listing_id
        FROM duplicate_group_member dgm1
        JOIN duplicate_group_member dgm2 ON dgm2.group_id = dgm1.group_id
        JOIN listing l ON l.id = dgm2.listing_id
        WHERE dgm1.listing_id = ANY(%s)
          AND l.active = true
        """,
        (ids,),
    )
    add(cur.fetchall())

    return ids


def export_snapshot() -> dict[str, Any]:
    conn = connect()
    try:
        with conn.cursor() as cur:
            ids = select_listing_ids(cur)

        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                """
                SELECT
                    l.id,
                    l.portal,
                    l.external_id,
                    l.url,
                    l.title,
                    l.description,
                    l.photos::text AS photos_json,
                    l.area_m2,
                    l.area_original,
                    l.price::double precision AS price,
                    l.currency,
                    l.terrain_type,
                    l.location_kind,
                    l.approx_radius_m,
                    l.locality,
                    l.district,
                    l.commune,
                    l.first_seen_at,
                    l.last_seen_at,
                    l.active,
                    COALESCE(
                        ST_Y(ST_PointOnSurface(p_agg.geom)),
                        ST_Y(l.pin_geom)
                    ) AS lat,
                    COALESCE(
                        ST_X(ST_PointOnSurface(p_agg.geom)),
                        ST_X(l.pin_geom)
                    ) AS lon,
                    dgm.group_id AS duplicate_group_id,
                    dg.reason AS duplicate_reason
                FROM listing l
                LEFT JOIN LATERAL (
                    SELECT ST_Union(p.geom) AS geom
                    FROM listing_parcel lp
                    JOIN parcel p ON p.cadastral_code = lp.cadastral_code
                    WHERE lp.listing_id = l.id
                ) p_agg ON true
                LEFT JOIN duplicate_group_member dgm ON dgm.listing_id = l.id
                LEFT JOIN duplicate_group dg ON dg.id = dgm.group_id
                WHERE l.id = ANY(%s)
                ORDER BY l.last_seen_at DESC, l.id DESC
                """,
                (ids,),
            )
            listing_rows = cur.fetchall()

            cur.execute(
                """
                SELECT
                    lp.listing_id,
                    lp.cadastral_code,
                    lp.method,
                    lp.sale_type,
                    lp.finder_version,
                    lp.matched_at,
                    p.area_m2,
                    p.land_use,
                    p.snapshot_date,
                    ST_AsGeoJSON(p.geom, 6) AS geojson
                FROM listing_parcel lp
                JOIN parcel p ON p.cadastral_code = lp.cadastral_code
                WHERE lp.listing_id = ANY(%s)
                ORDER BY lp.listing_id, lp.cadastral_code
                """,
                (ids,),
            )
            parcels_by_listing: dict[int, list[dict[str, Any]]] = {}
            for row in cur.fetchall():
                lid = int(row["listing_id"])
                parcels_by_listing.setdefault(lid, []).append(
                    {
                        "cadastral_code": row["cadastral_code"],
                        "method": row["method"],
                        "sale_type": row["sale_type"],
                        "finder_version": row["finder_version"],
                        "matched_at": row["matched_at"].isoformat() if row["matched_at"] else "",
                        "area_m2": float(row["area_m2"]) if row["area_m2"] is not None else None,
                        "land_use": row["land_use"],
                        "snapshot_date": row["snapshot_date"].isoformat() if row["snapshot_date"] else "",
                        "geojson": row["geojson"],
                    }
                )

            cur.execute(
                """
                SELECT listing_id, changed_at, field, old_value, new_value
                FROM listing_change
                WHERE listing_id = ANY(%s)
                ORDER BY listing_id, changed_at ASC
                """,
                (ids,),
            )
            changes_by_listing: dict[int, list[dict[str, Any]]] = {}
            for row in cur.fetchall():
                lid = int(row["listing_id"])
                changes_by_listing.setdefault(lid, []).append(
                    {
                        "changed_at": row["changed_at"].isoformat() if row["changed_at"] else "",
                        "field": row["field"],
                        "old_value": row["old_value"],
                        "new_value": row["new_value"],
                    }
                )

        listings_out: list[dict[str, Any]] = []
        for row in listing_rows:
            lid = int(row["id"])
            photos_raw = row["photos_json"] or "[]"
            try:
                photos_list = json.loads(photos_raw)
                if not isinstance(photos_list, list):
                    photos_list = []
            except Exception:
                photos_list = []
            # Keep up to 6 photos per listing to stay compact for static edge delivery
            photos_trimmed = [p for p in photos_list if isinstance(p, str) and p.strip()][:6]
            thumb = photos_trimmed[0] if photos_trimmed else None

            desc = row["description"]
            if isinstance(desc, str) and len(desc) > 1200:
                desc = desc[:1200].rstrip() + "…"

            listings_out.append(
                {
                    "id": lid,
                    "portal": row["portal"],
                    "external_id": row["external_id"],
                    "url": row["url"],
                    "title": row["title"],
                    "description": desc,
                    "photos_json": json.dumps(photos_trimmed, ensure_ascii=False),
                    "thumbnail_url": thumb,
                    "area_m2": float(row["area_m2"]) if row["area_m2"] is not None else None,
                    "area_original": row["area_original"],
                    "price": float(row["price"]) if row["price"] is not None else None,
                    "currency": row["currency"],
                    "terrain_type": row["terrain_type"],
                    "location_kind": row["location_kind"],
                    "approx_radius_m": row["approx_radius_m"],
                    "locality": row["locality"],
                    "district": row["district"],
                    "commune": row["commune"],
                    "first_seen_at": row["first_seen_at"].isoformat() if row["first_seen_at"] else "",
                    "last_seen_at": row["last_seen_at"].isoformat() if row["last_seen_at"] else "",
                    "active": bool(row["active"]),
                    "lat": round(float(row["lat"]), 6) if row["lat"] is not None else None,
                    "lon": round(float(row["lon"]), 6) if row["lon"] is not None else None,
                    "duplicate_group_id": int(row["duplicate_group_id"]) if row["duplicate_group_id"] is not None else None,
                    "duplicate_reason": row["duplicate_reason"],
                    "parcels": parcels_by_listing.get(lid, []),
                    "changes": changes_by_listing.get(lid, []),
                }
            )

        distinct_parcels = {
            pr["cadastral_code"]
            for item in listings_out
            for pr in item["parcels"]
        }

        return {
            "generated_at": "2026-12-21",
            "rates": {
                "source": "BNM snapshot",
                "date": "2026-12-20",
                "mdl_per_unit": {"EUR": 20.0621, "MDL": 1, "USD": 18.7461},
            },
            "stats": {
                "active_listings": len(listings_out),
                "parcels": len(distinct_parcels),
            },
            "listings": listings_out,
        }
    finally:
        conn.close()


if __name__ == "__main__":
    snapshot = export_snapshot()
    OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    OUT_PATH.write_text(
        json.dumps(snapshot, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )
    size_kb = OUT_PATH.stat().st_size / 1024
    kinds: dict[str, int] = {}
    for l in snapshot["listings"]:
        kinds[l["location_kind"]] = kinds.get(l["location_kind"], 0) + 1
    print(
        f"Exported {len(snapshot['listings'])} listings "
        f"({snapshot['stats']['parcels']} parcels) -> {OUT_PATH} ({size_kb:.1f} KB) | kinds={kinds}"
    )
