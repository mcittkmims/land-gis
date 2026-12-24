-- Land GIS Moldova — Cloudflare D1 read-only storefront schema
-- Synced from bazzite PostGIS after each pipeline run.

CREATE TABLE IF NOT EXISTS listing (
  id INTEGER PRIMARY KEY,
  portal TEXT NOT NULL,
  external_id TEXT NOT NULL,
  url TEXT NOT NULL,
  title TEXT,
  description TEXT,
  photos_json TEXT NOT NULL DEFAULT '[]',
  thumbnail_url TEXT,
  area_m2 REAL,
  area_original TEXT,
  price REAL,
  currency TEXT,
  initial_price REAL,
  has_price_drop INTEGER NOT NULL DEFAULT 0,
  terrain_type TEXT,
  location_kind TEXT NOT NULL,
  approx_radius_m INTEGER,
  locality TEXT,
  district TEXT,
  commune TEXT,
  norm_district TEXT,
  norm_commune TEXT,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  lat REAL,
  lon REAL,
  cadastral_code TEXT,
  land_use TEXT,
  parcel_area_m2 REAL,
  sale_type TEXT,
  parcel_geojson TEXT,
  duplicate_group_id INTEGER,
  duplicate_reason TEXT,
  group_size INTEGER NOT NULL DEFAULT 1,
  group_portals TEXT
);

CREATE INDEX IF NOT EXISTS idx_listing_active_seen ON listing(active, last_seen_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_listing_active_coords ON listing(active, lat, lon);
CREATE INDEX IF NOT EXISTS idx_listing_active_portal ON listing(active, portal);
CREATE INDEX IF NOT EXISTS idx_listing_active_kind ON listing(active, location_kind);
CREATE INDEX IF NOT EXISTS idx_listing_active_terrain ON listing(active, terrain_type);
CREATE INDEX IF NOT EXISTS idx_listing_active_district ON listing(active, norm_district);
CREATE INDEX IF NOT EXISTS idx_listing_active_commune ON listing(active, norm_commune);
CREATE INDEX IF NOT EXISTS idx_listing_dup_group ON listing(duplicate_group_id);

CREATE TABLE IF NOT EXISTS listing_parcel (
  listing_id INTEGER NOT NULL,
  cadastral_code TEXT NOT NULL,
  method TEXT,
  sale_type TEXT,
  finder_version TEXT,
  matched_at TEXT,
  area_m2 REAL,
  land_use TEXT,
  snapshot_date TEXT,
  geojson TEXT,
  centroid_lat REAL,
  centroid_lon REAL,
  PRIMARY KEY (listing_id, cadastral_code)
);

CREATE INDEX IF NOT EXISTS idx_lp_code ON listing_parcel(cadastral_code);
CREATE INDEX IF NOT EXISTS idx_lp_coords ON listing_parcel(centroid_lat, centroid_lon);

CREATE TABLE IF NOT EXISTS listing_change (
  id INTEGER PRIMARY KEY,
  listing_id INTEGER NOT NULL,
  changed_at TEXT NOT NULL,
  field TEXT NOT NULL,
  old_value TEXT,
  new_value TEXT
);

CREATE INDEX IF NOT EXISTS idx_lc_listing ON listing_change(listing_id, changed_at DESC);

CREATE TABLE IF NOT EXISTS meta_counts (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  listings INTEGER NOT NULL DEFAULT 0,
  active_listings INTEGER NOT NULL DEFAULT 0,
  parcels INTEGER NOT NULL DEFAULT 0,
  synced_at TEXT NOT NULL DEFAULT ''
);
