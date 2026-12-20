CREATE EXTENSION IF NOT EXISTS postgis;

-- Local copy of the state cadastre (AGCC cadastru_data:terenuri, EPSG:4326 for MapLibre)
CREATE TABLE parcel (
    cadastral_code VARCHAR(32) PRIMARY KEY,
    geom           GEOMETRY(MultiPolygon, 4326) NOT NULL,
    area_m2        DOUBLE PRECISION,
    land_use       TEXT,
    snapshot_date  DATE NOT NULL
);

CREATE INDEX idx_parcel_geom ON parcel USING GIST (geom);

-- One row per land-for-sale ad per portal
CREATE TABLE listing (
    id              BIGSERIAL PRIMARY KEY,
    portal          VARCHAR(32) NOT NULL,
    external_id     VARCHAR(128) NOT NULL,
    url             TEXT NOT NULL,
    title           TEXT,
    description     TEXT,
    photos          JSONB NOT NULL DEFAULT '[]'::jsonb,
    area_m2         DOUBLE PRECISION,
    area_original   TEXT,
    price           NUMERIC(14, 2),
    currency        VARCHAR(8),
    pin_geom        GEOMETRY(Point, 4326),
    approx_radius_m INTEGER,
    location_kind   VARCHAR(24) NOT NULL DEFAULT 'approximate'
                    CHECK (location_kind IN ('exact_parcel', 'portion', 'approximate', 'village')),
    locality        TEXT,
    first_seen_at   TIMESTAMPTZ NOT NULL,
    last_seen_at    TIMESTAMPTZ NOT NULL,
    active          BOOLEAN NOT NULL DEFAULT TRUE,
    UNIQUE (portal, external_id)
);

CREATE INDEX idx_listing_pin_geom ON listing USING GIST (pin_geom);
CREATE INDEX idx_listing_active_filters ON listing (active, currency, price, area_m2);
CREATE INDEX idx_listing_portal ON listing (portal);

-- Append-only price, text, and status history
CREATE TABLE listing_change (
    id          BIGSERIAL PRIMARY KEY,
    listing_id  BIGINT NOT NULL REFERENCES listing(id) ON DELETE CASCADE,
    changed_at  TIMESTAMPTZ NOT NULL,
    field       VARCHAR(32) NOT NULL,
    old_value   TEXT,
    new_value   TEXT
);

CREATE INDEX idx_listing_change_listing ON listing_change (listing_id, changed_at DESC);

-- Parcel-finder matches (supports multi-parcel and portion sales)
CREATE TABLE listing_parcel (
    listing_id      BIGINT NOT NULL REFERENCES listing(id) ON DELETE CASCADE,
    cadastral_code  VARCHAR(32) NOT NULL REFERENCES parcel(cadastral_code),
    method          VARCHAR(32) NOT NULL,
    sale_type       VARCHAR(16) NOT NULL CHECK (sale_type IN ('whole', 'several', 'portion')),
    finder_version  VARCHAR(16) NOT NULL,
    matched_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (listing_id, cadastral_code)
);

CREATE INDEX idx_listing_parcel_code ON listing_parcel (cadastral_code);

-- Automatic duplicate groups (all original listings preserved inside each group)
CREATE TABLE duplicate_group (
    id          BIGSERIAL PRIMARY KEY,
    reason      TEXT NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE duplicate_group_member (
    group_id    BIGINT NOT NULL REFERENCES duplicate_group(id) ON DELETE CASCADE,
    listing_id  BIGINT NOT NULL UNIQUE REFERENCES listing(id) ON DELETE CASCADE,
    added_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (group_id, listing_id)
);
