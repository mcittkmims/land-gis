-- Track parcel-finder execution per listing so unchanged unmatched ads are not reprocessed every night,
-- and record a raw content/photo hash to detect when an ad's text or photos change.
ALTER TABLE listing
    ADD COLUMN finder_version    VARCHAR(16),
    ADD COLUMN finder_checked_at TIMESTAMPTZ,
    ADD COLUMN content_hash      VARCHAR(64),
    ADD COLUMN district          TEXT,
    ADD COLUMN commune           TEXT,
    ADD COLUMN pin_zoom          INTEGER;

CREATE INDEX idx_listing_finder_todo ON listing (active, finder_version);
