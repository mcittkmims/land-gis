-- Store cross-portal ad references (e.g. Proimobil's embedded {"999": "105933479"})
-- so deduplication can link identical listings across portals and propagate parcels.
ALTER TABLE listing
    ADD COLUMN external_links JSONB NOT NULL DEFAULT '{}'::jsonb;
