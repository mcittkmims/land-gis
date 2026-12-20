ALTER TABLE listing
    ADD COLUMN terrain_type VARCHAR(24);

CREATE INDEX idx_listing_terrain_type ON listing (active, terrain_type);

WITH p_lu AS (
    SELECT lp.listing_id,
           pr.land_use
    FROM (
        SELECT lp.listing_id,
               lp.cadastral_code,
               ROW_NUMBER() OVER (PARTITION BY lp.listing_id ORDER BY pr.area_m2 DESC NULLS LAST, lp.cadastral_code ASC) AS rn
        FROM listing_parcel lp
        JOIN parcel pr ON pr.cadastral_code = lp.cadastral_code
    ) lp
    JOIN parcel pr ON pr.cadastral_code = lp.cadastral_code
    WHERE lp.rn = 1
),
computed AS (
    SELECT l.id,
           CASE
               WHEN COALESCE(p.land_use, '') ~* 'special'
                    OR COALESCE(l.title, '') ~* 'industrial|comercial|depozit|hală|hala|промышл|коммерч' THEN 'commercial'
               WHEN COALESCE(p.land_use, '') ~* 'grădin|pomicol'
                    OR COALESCE(l.title, '') ~* 'grădin|gradin|pomicol|întovărășir|intovarasir|dacea|садов|дачн' THEN 'garden'
               WHEN COALESCE(p.land_use, '') ~* 'agricol'
                    OR COALESCE(l.title, '') ~* 'agricol|plantați|plantati|arabil|livadă|livada|viță|pășun|pasun|сельхоз|селькоз' THEN 'agricultural'
               WHEN COALESCE(l.title, '') ~* 'forestier|pădur|padur|silvic|lângă lac|langa lac|lîngă lac|у озера|лесной' THEN 'forest_water'
               WHEN COALESCE(p.land_use, '') ~* 'construc'
                    OR COALESCE(l.title, '') ~* 'construc|intravilan|întravilan|под строительств' THEN 'construction'
               WHEN COALESCE(l.description, '') ~* 'industrial|comercial|depozit|hală|hala|промышл|коммерч' THEN 'commercial'
               WHEN COALESCE(l.description, '') ~* 'teren grădin|teren gradin|pomicol|întovărășir|intovarasir|lot de vilă|dacea|садов|дачн' THEN 'garden'
               WHEN COALESCE(l.description, '') ~* 'teren agricol|destinație agricol|destinatie agricol|extravilan|arabil|livadă|livada|сельхоз' THEN 'agricultural'
               WHEN COALESCE(l.description, '') ~* 'forestier|pădure|padure|lângă lac|langa lac|iaz\b|у озера' THEN 'forest_water'
               WHEN COALESCE(l.description, '') ~* 'pentru construc|construcți|constructi|intravilan|întravilan|pentru casă|pentru casa|под строительств' THEN 'construction'
               ELSE NULL
           END AS computed_terrain
    FROM listing l
    LEFT JOIN p_lu p ON p.listing_id = l.id
)
UPDATE listing l
SET terrain_type = c.computed_terrain
FROM computed c
WHERE l.id = c.id;
