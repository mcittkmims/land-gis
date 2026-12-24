package md.landgis.api;

import md.landgis.service.ExchangeRateService;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import java.math.BigDecimal;
import java.time.Duration;
import java.util.*;

@RestController
@RequestMapping("/api/listings")
public class ListingController {

    private static final CacheControl CACHE = CacheControl.maxAge(Duration.ofMinutes(5)).cachePublic();
    private static final CacheControl FACETS_CACHE = CacheControl.maxAge(Duration.ofMinutes(10)).cachePublic();
    static final Set<String> ALLOWED_PORTALS = Set.of(
            "999", "proimobil", "casamare", "carpatics", "accesimobil", "realist", "okeyimobil"
    );
    static final Set<String> ALLOWED_KINDS = Set.of("exact_parcel", "portion", "approximate", "village");
    static final Set<String> ALLOWED_CURRENCIES = Set.of("EUR", "MDL", "USD");
    static final Set<String> ALLOWED_TERRAIN_TYPES = Set.of(
            "construction", "agricultural", "garden", "commercial", "forest_water"
    );
    static final String NORM_DISTRICT_EXPR =
            "TRIM(regexp_replace(translate(COALESCE(l.district, ''), 'şţŞŢ', 'șțȘȚ'), '\\s+mun\\.?$', '', 'i'))";
    static final String NORM_COMMUNE_EXPR =
            "TRIM(translate(COALESCE(l.commune, ''), 'şţŞŢ', 'șțȘȚ'))";
    static final String NORM_PRICE_EXPR = """
            (CASE l.currency
                WHEN 'EUR' THEN l.price * :fxEur
                WHEN 'MDL' THEN l.price * :fxMdl
                WHEN 'USD' THEN l.price * :fxUsd
                ELSE NULL
            END)""";
    private static final int MAX_Q_LENGTH = 120;
    private static final int MAX_IDS = 50;

    private final NamedParameterJdbcTemplate jdbc;
    private final ExchangeRateService exchangeRateService;

    public ListingController(NamedParameterJdbcTemplate jdbc, ExchangeRateService exchangeRateService) {
        this.jdbc = jdbc;
        this.exchangeRateService = exchangeRateService;
    }

    @GetMapping
    public ResponseEntity<Map<String, Object>> list(
            @RequestParam(required = false) String q,
            @RequestParam(required = false) String district,
            @RequestParam(required = false) String commune,
            @RequestParam(required = false) String terrainTypes,
            @RequestParam(required = false) String portal,
            @RequestParam(required = false) String portals,
            @RequestParam(required = false) String currency,
            @RequestParam(required = false) BigDecimal minPrice,
            @RequestParam(required = false) BigDecimal maxPrice,
            @RequestParam(required = false) Double minArea,
            @RequestParam(required = false) Double maxArea,
            @RequestParam(required = false) String locationKind,
            @RequestParam(required = false) String locationKinds,
            @RequestParam(defaultValue = "false") boolean dropsOnly,
            @RequestParam(defaultValue = "false") boolean dupsOnly,
            @RequestParam(required = false) String ids,
            @RequestParam(required = false) Double minLon,
            @RequestParam(required = false) Double minLat,
            @RequestParam(required = false) Double maxLon,
            @RequestParam(required = false) Double maxLat,
            @RequestParam(defaultValue = "newest") String sort,
            @RequestParam(defaultValue = "true") boolean activeOnly,
            @RequestParam(defaultValue = "0") int page,
            @RequestParam(defaultValue = "50") int size
    ) {
        if (page < 0 || page > 200) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid page");
        }
        int safeSize = Math.min(Math.max(size, 1), 100);
        int offset = page * safeSize;

        StringBuilder where = new StringBuilder(" WHERE 1=1 ");
        MapSqlParameterSource params = new MapSqlParameterSource();

        if (activeOnly) {
            where.append(" AND l.active = TRUE ");
        }

        appendCommonFilters(where, params, q, district, commune, terrainTypes, portal, portals, currency,
                minPrice, maxPrice, minArea, maxArea, locationKind, locationKinds, dropsOnly, dupsOnly, ids,
                exchangeRateService);

        if (minLon != null || minLat != null || maxLon != null || maxLat != null) {
            if (minLon == null || minLat == null || maxLon == null || maxLat == null
                    || !Double.isFinite(minLon) || !Double.isFinite(minLat)
                    || !Double.isFinite(maxLon) || !Double.isFinite(maxLat)
                    || minLon >= maxLon || minLat >= maxLat
                    || minLon < -180 || maxLon > 180 || minLat < -90 || maxLat > 90) {
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid bounding box");
            }
            params.addValue("minLon", minLon);
            params.addValue("minLat", minLat);
            params.addValue("maxLon", maxLon);
            params.addValue("maxLat", maxLat);
            where.append("""
                     AND (
                         EXISTS (
                             SELECT 1
                             FROM listing_parcel lp_b
                             JOIN parcel pr_b ON pr_b.cadastral_code = lp_b.cadastral_code
                             WHERE lp_b.listing_id = l.id
                               AND pr_b.geom && ST_MakeEnvelope(:minLon, :minLat, :maxLon, :maxLat, 4326)
                         )
                         OR (
                             NOT EXISTS (SELECT 1 FROM listing_parcel lp_b2 WHERE lp_b2.listing_id = l.id)
                             AND l.location_kind <> 'village'
                             AND l.pin_geom IS NOT NULL
                             AND l.pin_geom && ST_MakeEnvelope(:minLon, :minLat, :maxLon, :maxLat, 4326)
                         )
                     )
                    """);
        }

        String countSql = """
                SELECT COUNT(*)
                FROM listing l
                LEFT JOIN duplicate_group_member dgm ON dgm.listing_id = l.id
                """ + where;
        Long total = jdbc.queryForObject(countSql, params, Long.class);

        String orderBy = switch (sort == null ? "newest" : sort) {
            case "price_asc" -> NORM_PRICE_EXPR + " ASC NULLS LAST, l.last_seen_at DESC, l.id DESC";
            case "price_desc" -> NORM_PRICE_EXPR + " DESC NULLS LAST, l.last_seen_at DESC, l.id DESC";
            case "area_desc" -> "l.area_m2 DESC NULLS LAST, l.last_seen_at DESC, l.id DESC";
            case "ppm_asc" -> "(CASE WHEN l.area_m2 > 0 THEN " + NORM_PRICE_EXPR + " / l.area_m2 ELSE NULL END) ASC NULLS LAST, l.last_seen_at DESC, l.id DESC";
            default -> "l.last_seen_at DESC, l.id DESC";
        };

        params.addValue("limit", safeSize);
        params.addValue("offset", offset);
        String sql = """
                SELECT l.id, l.portal, l.external_id, l.url, l.title,
                       l.area_m2, l.area_original, l.price, l.currency,
                       ROUND((CASE l.currency WHEN 'EUR' THEN l.price * :fxEur WHEN 'MDL' THEN l.price * :fxMdl WHEN 'USD' THEN l.price * :fxUsd ELSE NULL END)::numeric, 0) AS normalized_price,
                       :targetCurrency AS normalized_currency,
                       l.terrain_type,
                       l.location_kind, l.approx_radius_m, l.locality, l.district, l.commune,
                       l.photos->>0 AS thumbnail_url,
                       l.first_seen_at, l.last_seen_at, l.active,
                       COALESCE(ST_Y(mp.centroid), CASE WHEN l.location_kind <> 'village' THEN ST_Y(l.pin_geom) ELSE NULL END) AS lat,
                       COALESCE(ST_X(mp.centroid), CASE WHEN l.location_kind <> 'village' THEN ST_X(l.pin_geom) ELSE NULL END) AS lon,
                       mp.cadastral_code, mp.land_use, mp.parcel_area_m2, mp.sale_type,
                       mp.parcel_geojson,
                       dgm.group_id AS duplicate_group_id,
                       COALESCE((SELECT COUNT(*) FROM duplicate_group_member m2 WHERE m2.group_id = dgm.group_id), 1) AS group_size,
                       CASE WHEN dgm.group_id IS NOT NULL THEN (
                           SELECT array_to_string(ARRAY(
                               SELECT DISTINCT l2.portal
                               FROM duplicate_group_member m3
                               JOIN listing l2 ON l2.id = m3.listing_id
                               WHERE m3.group_id = dgm.group_id
                               ORDER BY l2.portal
                           ), ',')
                       ) ELSE l.portal END AS group_portals,
                       ic.initial_price
                FROM listing l
                LEFT JOIN duplicate_group_member dgm ON dgm.listing_id = l.id
                LEFT JOIN LATERAL (
                    SELECT lp.cadastral_code, lp.sale_type, pr.land_use, pr.area_m2 AS parcel_area_m2,
                           ST_Centroid(pr.geom) AS centroid,
                           ST_AsGeoJSON(pr.geom, 6) AS parcel_geojson
                    FROM listing_parcel lp
                    JOIN parcel pr ON pr.cadastral_code = lp.cadastral_code
                    WHERE lp.listing_id = l.id
                    ORDER BY pr.area_m2 DESC NULLS LAST, lp.cadastral_code ASC
                    LIMIT 1
                ) mp ON TRUE
                LEFT JOIN LATERAL (
                    SELECT NULLIF(regexp_replace(split_part(lc.old_value, ' ', 1), '[^0-9.]', '', 'g'), '')::numeric AS initial_price
                    FROM listing_change lc
                    WHERE lc.listing_id = l.id AND lc.field = 'price'
                    ORDER BY lc.changed_at ASC, lc.id ASC
                    LIMIT 1
                ) ic ON TRUE
                """ + where + " ORDER BY " + orderBy + " LIMIT :limit OFFSET :offset";

        List<Map<String, Object>> items = jdbc.queryForList(sql, params);
        return ResponseEntity.ok()
                .cacheControl(CACHE)
                .body(Map.of("total", total != null ? total : 0L, "page", page, "size", safeSize, "items", items));
    }

    @GetMapping("/facets")
    public ResponseEntity<Map<String, Object>> facets() {
        MapSqlParameterSource empty = new MapSqlParameterSource();
        List<Map<String, Object>> districts = jdbc.queryForList("""
                SELECT TRIM(regexp_replace(translate(COALESCE(l.district, ''), 'şţŞŢ', 'șțȘȚ'), '\\s+mun\\.?$', '', 'i')) AS name,
                       COUNT(*) AS count
                FROM listing l
                WHERE l.active = TRUE
                  AND TRIM(COALESCE(l.district, '')) <> ''
                GROUP BY 1
                ORDER BY COUNT(*) DESC, 1 ASC
                """, empty);

        List<Map<String, Object>> communes = jdbc.queryForList("""
                SELECT TRIM(translate(COALESCE(l.commune, ''), 'şţŞŢ', 'șțȘȚ')) AS name,
                       TRIM(regexp_replace(translate(COALESCE(l.district, ''), 'şţŞŢ', 'șțȘȚ'), '\\s+mun\\.?$', '', 'i')) AS district,
                       COUNT(*) AS count
                FROM listing l
                WHERE l.active = TRUE
                  AND TRIM(COALESCE(l.commune, '')) <> ''
                GROUP BY 1, 2
                ORDER BY COUNT(*) DESC, 1 ASC
                LIMIT 250
                """, empty);

        List<Map<String, Object>> terrainTypes = jdbc.queryForList("""
                SELECT l.terrain_type AS key, COUNT(*) AS count
                FROM listing l
                WHERE l.active = TRUE AND l.terrain_type IS NOT NULL
                GROUP BY l.terrain_type
                ORDER BY COUNT(*) DESC
                """, empty);

        Map<String, Object> body = new LinkedHashMap<>();
        body.put("districts", districts);
        body.put("communes", communes);
        body.put("terrain_types", terrainTypes);
        return ResponseEntity.ok().cacheControl(FACETS_CACHE).body(body);
    }

    @GetMapping("/suggest")
    public ResponseEntity<Map<String, Object>> suggest(@RequestParam(defaultValue = "") String q) {
        String trimmed = q == null ? "" : q.trim();
        if (trimmed.length() > MAX_Q_LENGTH) {
            trimmed = trimmed.substring(0, MAX_Q_LENGTH);
        }

        List<Map<String, Object>> results = new ArrayList<>();
        MapSqlParameterSource p = new MapSqlParameterSource();

        if (trimmed.isEmpty()) {
            List<Map<String, Object>> topPlaces = jdbc.queryForList("""
                    SELECT l.commune AS query,
                           l.commune || COALESCE(', ' || NULLIF(l.district, ''), '') AS label,
                           COUNT(*) || ' listings' AS meta
                    FROM listing l
                    WHERE l.active = TRUE AND l.commune IS NOT NULL AND l.commune <> ''
                    GROUP BY l.commune, l.district
                    ORDER BY COUNT(*) DESC
                    LIMIT 6
                    """, p);
            for (Map<String, Object> row : topPlaces) {
                Map<String, Object> item = new LinkedHashMap<>();
                item.put("query", row.get("query"));
                item.put("label", row.get("label"));
                item.put("meta", row.get("meta"));
                item.put("listingId", null);
                results.add(item);
            }
            return ResponseEntity.ok().cacheControl(CACHE).body(Map.of("items", results));
        }

        String escaped = escapeLike(trimmed);
        p.addValue("qLike", "%" + escaped + "%");
        p.addValue("qPrefix", escaped + "%");

        List<Map<String, Object>> places = jdbc.queryForList("""
                SELECT l.commune AS query,
                       l.commune || COALESCE(', ' || NULLIF(l.district, ''), '') AS label,
                       COUNT(*) || ' listings' AS meta
                FROM listing l
                WHERE l.active = TRUE
                  AND l.commune IS NOT NULL AND l.commune <> ''
                  AND (l.commune ILIKE :qLike ESCAPE '\\' OR COALESCE(l.district, '') ILIKE :qLike ESCAPE '\\')
                GROUP BY l.commune, l.district
                ORDER BY (CASE WHEN l.commune ILIKE :qPrefix ESCAPE '\\' THEN 0 ELSE 1 END), COUNT(*) DESC
                LIMIT 4
                """, p);
        for (Map<String, Object> row : places) {
            Map<String, Object> item = new LinkedHashMap<>();
            item.put("query", row.get("query"));
            item.put("label", row.get("label"));
            item.put("meta", row.get("meta"));
            item.put("listingId", null);
            results.add(item);
        }

        int remaining = Math.max(0, 6 - results.size());
        if (remaining > 0) {
            p.addValue("rem", remaining);
            List<Map<String, Object>> exactMatches = jdbc.queryForList("""
                    SELECT lp.cadastral_code AS query,
                           COALESCE(NULLIF(l.commune, ''), l.locality, 'Plot') || ' · ' || lp.cadastral_code AS label,
                           CASE WHEN l.price IS NOT NULL AND l.currency IS NOT NULL
                                THEN to_char(l.price, 'FM999,999,999') || ' ' || l.currency
                                ELSE COALESCE(l.area_original, '') END AS meta,
                           l.id AS listing_id
                    FROM listing_parcel lp
                    JOIN listing l ON l.id = lp.listing_id
                    WHERE l.active = TRUE AND lp.cadastral_code ILIKE :qLike
                    ORDER BY l.last_seen_at DESC
                    LIMIT :rem
                    """, p);
            for (Map<String, Object> row : exactMatches) {
                Map<String, Object> item = new LinkedHashMap<>();
                item.put("query", row.get("query"));
                item.put("label", row.get("label"));
                item.put("meta", row.get("meta"));
                item.put("listingId", row.get("listing_id"));
                results.add(item);
            }
        }

        remaining = Math.max(0, 6 - results.size());
        if (remaining > 0) {
            p.addValue("rem2", remaining);
            List<Map<String, Object>> titleMatches = jdbc.queryForList("""
                    SELECT COALESCE(NULLIF(l.locality, ''), l.title) AS query,
                           COALESCE(NULLIF(l.locality, ''), l.title) AS label,
                           COALESCE(l.area_original, '') AS meta,
                           l.id AS listing_id
                    FROM listing l
                    WHERE l.active = TRUE
                      AND (l.locality ILIKE :qLike OR COALESCE(l.title, '') ILIKE :qLike)
                    ORDER BY l.last_seen_at DESC
                    LIMIT :rem2
                    """, p);
            for (Map<String, Object> row : titleMatches) {
                Map<String, Object> item = new LinkedHashMap<>();
                item.put("query", row.get("query"));
                item.put("label", row.get("label"));
                item.put("meta", row.get("meta"));
                item.put("listingId", row.get("listing_id"));
                results.add(item);
            }
        }

        return ResponseEntity.ok().cacheControl(CACHE).body(Map.of("items", results));
    }

    @GetMapping("/{id}")
    public ResponseEntity<Map<String, Object>> detail(@PathVariable long id) {
        MapSqlParameterSource p = new MapSqlParameterSource("id", id);
        List<Map<String, Object>> rows = jdbc.queryForList("""
                SELECT l.id, l.portal, l.external_id, l.url, l.title, l.description,
                       l.photos::text AS photos_json, l.area_m2, l.area_original,
                       l.price, l.currency, l.terrain_type, l.location_kind, l.approx_radius_m,
                       l.locality, l.district, l.commune,
                       l.first_seen_at, l.last_seen_at, l.active,
                       COALESCE(
                           (SELECT ST_Y(ST_Centroid(pr.geom))
                            FROM listing_parcel lp
                            JOIN parcel pr ON pr.cadastral_code = lp.cadastral_code
                            WHERE lp.listing_id = l.id
                            ORDER BY pr.area_m2 DESC NULLS LAST
                            LIMIT 1),
                           CASE WHEN l.location_kind <> 'village' THEN ST_Y(l.pin_geom) ELSE NULL END
                       ) AS lat,
                       COALESCE(
                           (SELECT ST_X(ST_Centroid(pr.geom))
                            FROM listing_parcel lp
                            JOIN parcel pr ON pr.cadastral_code = lp.cadastral_code
                            WHERE lp.listing_id = l.id
                            ORDER BY pr.area_m2 DESC NULLS LAST
                            LIMIT 1),
                           CASE WHEN l.location_kind <> 'village' THEN ST_X(l.pin_geom) ELSE NULL END
                       ) AS lon,
                       dgm.group_id AS duplicate_group_id, dg.reason AS duplicate_reason
                FROM listing l
                LEFT JOIN duplicate_group_member dgm ON dgm.listing_id = l.id
                LEFT JOIN duplicate_group dg ON dg.id = dgm.group_id
                WHERE l.id = :id
                """, p);
        if (rows.isEmpty()) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Listing not found");
        }

        Map<String, Object> listing = new LinkedHashMap<>(rows.get(0));

        List<Map<String, Object>> history = jdbc.queryForList("""
                SELECT changed_at, field, old_value, new_value
                FROM listing_change
                WHERE listing_id = :id
                ORDER BY changed_at DESC
                """, p);
        listing.put("changes", history);

        List<Map<String, Object>> parcels = jdbc.queryForList("""
                SELECT lp.cadastral_code, lp.method, lp.sale_type, lp.finder_version, lp.matched_at,
                       pr.area_m2, pr.land_use, pr.snapshot_date,
                       ST_AsGeoJSON(pr.geom) AS geojson
                FROM listing_parcel lp
                JOIN parcel pr ON pr.cadastral_code = lp.cadastral_code
                WHERE lp.listing_id = :id
                """, p);
        listing.put("parcels", parcels);

        Object groupId = listing.get("duplicate_group_id");
        if (groupId != null) {
            List<Map<String, Object>> siblings = jdbc.queryForList("""
                    SELECT l.id, l.portal, l.url, l.title, l.price, l.currency, l.area_m2, l.active, l.last_seen_at
                    FROM duplicate_group_member dgm
                    JOIN listing l ON l.id = dgm.listing_id
                    WHERE dgm.group_id = :gid
                    ORDER BY l.active DESC, l.last_seen_at DESC
                    """, new MapSqlParameterSource("gid", groupId));
            listing.put("duplicates", siblings);
        } else {
            listing.put("duplicates", List.of());
        }

        Object latObj = listing.get("lat");
        Object lonObj = listing.get("lon");
        if (latObj instanceof Number latNum && lonObj instanceof Number lonNum) {
            double refLat = latNum.doubleValue();
            double refLon = lonNum.doubleValue();
            MapSqlParameterSource np = new MapSqlParameterSource()
                    .addValue("id", id)
                    .addValue("gid", groupId)
                    .addValue("refLat", refLat)
                    .addValue("refLon", refLon)
                    .addValue("minLon", refLon - 0.35)
                    .addValue("maxLon", refLon + 0.35)
                    .addValue("minLat", refLat - 0.25)
                    .addValue("maxLat", refLat + 0.25);
            List<Map<String, Object>> nearby = jdbc.queryForList("""
                    SELECT l.id, l.locality, l.district, l.commune, l.price, l.currency,
                           l.area_m2, l.area_original, l.location_kind, l.approx_radius_m,
                           l.photos->>0 AS thumbnail_url,
                           COALESCE(ST_Y(mp.centroid), CASE WHEN l.location_kind <> 'village' THEN ST_Y(l.pin_geom) ELSE NULL END) AS lat,
                           COALESCE(ST_X(mp.centroid), CASE WHEN l.location_kind <> 'village' THEN ST_X(l.pin_geom) ELSE NULL END) AS lon,
                           mp.parcel_geojson,
                           ROUND((ST_DistanceSphere(
                               COALESCE(mp.centroid, CASE WHEN l.location_kind <> 'village' THEN l.pin_geom ELSE NULL END),
                               ST_SetSRID(ST_MakePoint(:refLon, :refLat), 4326)
                           ) / 1000.0)::numeric, 2) AS distance_km
                    FROM listing l
                    LEFT JOIN duplicate_group_member dgm ON dgm.listing_id = l.id
                    LEFT JOIN LATERAL (
                        SELECT ST_Centroid(pr.geom) AS centroid,
                               ST_AsGeoJSON(pr.geom, 6) AS parcel_geojson
                        FROM listing_parcel lp
                        JOIN parcel pr ON pr.cadastral_code = lp.cadastral_code
                        WHERE lp.listing_id = l.id
                        ORDER BY pr.area_m2 DESC NULLS LAST
                        LIMIT 1
                    ) mp ON TRUE
                    WHERE l.active = TRUE
                      AND l.id <> :id
                      AND (:gid::bigint IS NULL OR dgm.group_id IS DISTINCT FROM :gid::bigint)
                      AND COALESCE(mp.centroid, CASE WHEN l.location_kind <> 'village' THEN l.pin_geom ELSE NULL END) IS NOT NULL
                      AND COALESCE(mp.centroid, CASE WHEN l.location_kind <> 'village' THEN l.pin_geom ELSE NULL END) && ST_MakeEnvelope(:minLon, :minLat, :maxLon, :maxLat, 4326)
                      AND ST_DistanceSphere(
                          COALESCE(mp.centroid, CASE WHEN l.location_kind <> 'village' THEN l.pin_geom ELSE NULL END),
                          ST_SetSRID(ST_MakePoint(:refLon, :refLat), 4326)
                      ) <= 25000
                    ORDER BY ST_DistanceSphere(
                        COALESCE(mp.centroid, CASE WHEN l.location_kind <> 'village' THEN l.pin_geom ELSE NULL END),
                        ST_SetSRID(ST_MakePoint(:refLon, :refLat), 4326)
                    ) ASC
                    LIMIT 3
                    """, np);
            listing.put("nearby", nearby);
        } else {
            listing.put("nearby", List.of());
        }

        return ResponseEntity.ok().cacheControl(CACHE).body(listing);
    }

    static String resolveTargetCurrency(String currency) {
        if (currency == null || currency.isBlank() || "ALL".equalsIgnoreCase(currency.trim())) {
            return "EUR";
        }
        String normalized = currency.trim().toUpperCase(Locale.ROOT);
        if (!ALLOWED_CURRENCIES.contains(normalized)) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid currency");
        }
        return normalized;
    }

    static void bindFxParams(
            MapSqlParameterSource params,
            String targetCurrency,
            ExchangeRateService exchangeRateService
    ) {
        Map<String, BigDecimal> mult = exchangeRateService.multipliersTo(targetCurrency);
        params.addValue("targetCurrency", targetCurrency);
        params.addValue("fxEur", mult.get("EUR"));
        params.addValue("fxMdl", mult.get("MDL"));
        params.addValue("fxUsd", mult.get("USD"));
    }

    static void appendCommonFilters(
            StringBuilder where,
            MapSqlParameterSource params,
            String q,
            String district,
            String commune,
            String terrainTypes,
            String portal,
            String portals,
            String currency,
            BigDecimal minPrice,
            BigDecimal maxPrice,
            Double minArea,
            Double maxArea,
            String locationKind,
            String locationKinds,
            boolean dropsOnly,
            boolean dupsOnly,
            String ids,
            ExchangeRateService exchangeRateService
    ) {
        String targetCurrency = resolveTargetCurrency(currency);
        bindFxParams(params, targetCurrency, exchangeRateService);

        if (minPrice != null && minPrice.signum() < 0) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Price must be non-negative");
        }
        if (maxPrice != null && maxPrice.signum() < 0) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Price must be non-negative");
        }
        if (minPrice != null && maxPrice != null && minPrice.compareTo(maxPrice) > 0) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "minPrice cannot exceed maxPrice");
        }
        if (minArea != null && (!Double.isFinite(minArea) || minArea < 0)) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Area must be non-negative");
        }
        if (maxArea != null && (!Double.isFinite(maxArea) || maxArea < 0)) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Area must be non-negative");
        }
        if (minArea != null && maxArea != null && minArea > maxArea) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "minArea cannot exceed maxArea");
        }

        if (q != null && !q.isBlank()) {
            String trimmed = q.trim();
            if (trimmed.length() > MAX_Q_LENGTH) {
                trimmed = trimmed.substring(0, MAX_Q_LENGTH);
            }
            String escaped = escapeLike(trimmed);
            where.append("""
                     AND (
                         l.locality ILIKE :qLike ESCAPE '\\'
                         OR COALESCE(l.district, '') ILIKE :qLike ESCAPE '\\'
                         OR COALESCE(l.commune, '') ILIKE :qLike ESCAPE '\\'
                         OR COALESCE(l.title, '') ILIKE :qLike ESCAPE '\\'
                         OR EXISTS (
                             SELECT 1 FROM listing_parcel lp2
                             WHERE lp2.listing_id = l.id AND lp2.cadastral_code ILIKE :qLike ESCAPE '\\'
                         )
                     )
                    """);
            params.addValue("qLike", "%" + escaped + "%");
        }

        if (district != null && !district.isBlank()) {
            String dNorm = normalizePlace(district, true);
            if (!dNorm.isEmpty()) {
                where.append(" AND ").append(NORM_DISTRICT_EXPR).append(" ILIKE :district ");
                params.addValue("district", dNorm);
            }
        }

        if (commune != null && !commune.isBlank()) {
            String cNorm = normalizePlace(commune, false);
            if (!cNorm.isEmpty()) {
                where.append(" AND ").append(NORM_COMMUNE_EXPR).append(" ILIKE :commune ");
                params.addValue("commune", cNorm);
            }
        }

        if (terrainTypes != null && !terrainTypes.isBlank()) {
            List<String> validTypes = parseWhitelistedCsv(terrainTypes, ALLOWED_TERRAIN_TYPES);
            if (validTypes.isEmpty()) {
                where.append(" AND 1=0 ");
            } else {
                where.append(" AND l.terrain_type IN (:terrainTypes) ");
                params.addValue("terrainTypes", validTypes);
            }
        }

        if (portals != null && !portals.isBlank()) {
            List<String> validPortals = parseWhitelistedCsv(portals, ALLOWED_PORTALS);
            if (validPortals.isEmpty()) {
                where.append(" AND 1=0 ");
            } else {
                where.append(" AND l.portal IN (:portals) ");
                params.addValue("portals", validPortals);
            }
        } else if (portal != null && !portal.isBlank()) {
            String normalizedPortal = portal.trim().toLowerCase();
            if (!ALLOWED_PORTALS.contains(normalizedPortal)) {
                where.append(" AND 1=0 ");
            } else {
                where.append(" AND l.portal = :portal ");
                params.addValue("portal", normalizedPortal);
            }
        }

        if (minPrice != null) {
            where.append(" AND ").append(NORM_PRICE_EXPR).append(" >= :minPrice ");
            params.addValue("minPrice", minPrice);
        }
        if (maxPrice != null) {
            where.append(" AND ").append(NORM_PRICE_EXPR).append(" <= :maxPrice ");
            params.addValue("maxPrice", maxPrice);
        }
        if (minArea != null) {
            where.append(" AND l.area_m2 >= :minArea ");
            params.addValue("minArea", minArea);
        }
        if (maxArea != null) {
            where.append(" AND l.area_m2 <= :maxArea ");
            params.addValue("maxArea", maxArea);
        }

        if (locationKinds != null && !locationKinds.isBlank()) {
            List<String> validKinds = parseWhitelistedCsv(locationKinds, ALLOWED_KINDS);
            if (validKinds.isEmpty()) {
                where.append(" AND 1=0 ");
            } else {
                where.append(" AND l.location_kind IN (:locationKinds) ");
                params.addValue("locationKinds", validKinds);
            }
        } else if (locationKind != null && !locationKind.isBlank()) {
            String normalizedKind = locationKind.trim().toLowerCase();
            if (!ALLOWED_KINDS.contains(normalizedKind)) {
                where.append(" AND 1=0 ");
            } else {
                where.append(" AND l.location_kind = :locationKind ");
                params.addValue("locationKind", normalizedKind);
            }
        }

        if (dropsOnly) {
            where.append("""
                     AND EXISTS (
                         SELECT 1 FROM (
                             SELECT lc.old_value
                             FROM listing_change lc
                             WHERE lc.listing_id = l.id AND lc.field = 'price'
                             ORDER BY lc.changed_at ASC, lc.id ASC
                             LIMIT 1
                         ) init_c
                         WHERE NULLIF(regexp_replace(split_part(init_c.old_value, ' ', 1), '[^0-9.]', '', 'g'), '')::numeric > l.price
                     )
                    """);
        }

        if (dupsOnly) {
            where.append(" AND dgm.group_id IS NOT NULL ");
        }

        if (ids != null && !ids.isBlank()) {
            List<Long> parsedIds = parseIdCsv(ids);
            if (parsedIds.isEmpty()) {
                where.append(" AND 1=0 ");
            } else {
                where.append(" AND l.id IN (:ids) ");
                params.addValue("ids", parsedIds);
            }
        }
    }

    private static String normalizePlace(String raw, boolean stripMunSuffix) {
        String s = raw.trim();
        if (s.length() > 80) {
            s = s.substring(0, 80);
        }
        s = s.replace('ş', 'ș').replace('ţ', 'ț').replace('Ş', 'Ș').replace('Ţ', 'Ț');
        if (stripMunSuffix) {
            s = s.replaceAll("(?i)\\s+mun\\.?$", "").trim();
        }
        return s;
    }

    private static List<String> parseWhitelistedCsv(String csv, Set<String> allowlist) {
        List<String> out = new ArrayList<>();
        for (String token : csv.split(",")) {
            String trimmed = token.trim().toLowerCase(Locale.ROOT);
            if (allowlist.contains(trimmed) && !out.contains(trimmed)) {
                out.add(trimmed);
            }
        }
        return out;
    }

    private static List<Long> parseIdCsv(String csv) {
        List<Long> out = new ArrayList<>();
        for (String token : csv.split(",")) {
            String trimmed = token.trim();
            if (trimmed.isEmpty()) {
                continue;
            }
            long id;
            try {
                id = Long.parseLong(trimmed);
            } catch (NumberFormatException ex) {
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid listing id");
            }
            if (id <= 0) {
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid listing id");
            }
            if (!out.contains(id)) {
                out.add(id);
            }
            if (out.size() > MAX_IDS) {
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Too many listing ids");
            }
        }
        return out;
    }

    private static String escapeLike(String raw) {
        return raw.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_");
    }
}
