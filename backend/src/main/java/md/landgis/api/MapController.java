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
@RequestMapping("/api/map")
public class MapController {

    private static final CacheControl CACHE = CacheControl.maxAge(Duration.ofMinutes(5)).cachePublic();
    private final NamedParameterJdbcTemplate jdbc;
    private final ExchangeRateService exchangeRateService;

    public MapController(NamedParameterJdbcTemplate jdbc, ExchangeRateService exchangeRateService) {
        this.jdbc = jdbc;
        this.exchangeRateService = exchangeRateService;
    }

    /**
     * Zoomed out (zoom < 13): returns grid-cell counts.
     * Zoomed in (zoom >= 13): returns exact parcel polygons where matched, and approximate pin+radius otherwise.
     */
    @GetMapping
    public ResponseEntity<Map<String, Object>> mapData(
            @RequestParam double minLon,
            @RequestParam double minLat,
            @RequestParam double maxLon,
            @RequestParam double maxLat,
            @RequestParam(defaultValue = "10") int zoom,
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
            @RequestParam(required = false) String ids
    ) {
        if (!Double.isFinite(minLon) || !Double.isFinite(minLat)
                || !Double.isFinite(maxLon) || !Double.isFinite(maxLat)
                || minLon >= maxLon || minLat >= maxLat
                || minLon < -180 || maxLon > 180 || minLat < -90 || maxLat > 90) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid bounding box");
        }
        if (zoom >= 13 && ((maxLon - minLon) > 0.5 || (maxLat - minLat) > 0.5)) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Bounding box too large for detailed zoom");
        }

        MapSqlParameterSource p = new MapSqlParameterSource()
                .addValue("minLon", minLon)
                .addValue("minLat", minLat)
                .addValue("maxLon", maxLon)
                .addValue("maxLat", maxLat);

        StringBuilder filters = new StringBuilder();
        ListingController.appendCommonFilters(filters, p, q, district, commune, terrainTypes, portal, portals,
                currency, minPrice, maxPrice, minArea, maxArea, locationKind, locationKinds, dropsOnly, dupsOnly,
                ids, exchangeRateService);

        if (zoom < 13) {
            double cellDeg = zoom <= 8 ? 0.15 : zoom <= 10 ? 0.05 : 0.015;
            p.addValue("cell", cellDeg);
            String clusterSql = """
                    SELECT COUNT(*) AS count,
                           AVG(ST_Y(pt)) AS lat,
                           AVG(ST_X(pt)) AS lon
                    FROM (
                        SELECT COALESCE(
                            (SELECT ST_Centroid(pr.geom)
                             FROM listing_parcel lp
                             JOIN parcel pr ON pr.cadastral_code = lp.cadastral_code
                             WHERE lp.listing_id = l.id
                             LIMIT 1),
                            CASE WHEN l.location_kind <> 'village' THEN l.pin_geom ELSE NULL END
                        ) AS pt
                        FROM listing l
                        LEFT JOIN duplicate_group_member dgm ON dgm.listing_id = l.id
                        WHERE l.active = TRUE
                    """ + filters + """
                    ) sub
                    WHERE pt IS NOT NULL
                      AND pt && ST_MakeEnvelope(:minLon, :minLat, :maxLon, :maxLat, 4326)
                    GROUP BY ST_SnapToGrid(pt, :cell)
                    """;
            List<Map<String, Object>> clusters = jdbc.queryForList(clusterSql, p);
            return ResponseEntity.ok()
                    .cacheControl(CACHE)
                    .body(Map.of("mode", "clusters", "clusters", clusters));
        }

        String featuresSql = """
                SELECT l.id, l.portal, l.title, l.price, l.currency,
                       ROUND((CASE l.currency WHEN 'EUR' THEN l.price * :fxEur WHEN 'MDL' THEN l.price * :fxMdl WHEN 'USD' THEN l.price * :fxUsd ELSE NULL END)::numeric, 0) AS normalized_price,
                       :targetCurrency AS normalized_currency,
                       l.area_m2, l.area_original,
                       l.locality, l.district, l.commune,
                       l.photos->>0 AS thumbnail_url,
                       l.location_kind, l.approx_radius_m,
                       dgm.group_id AS duplicate_group_id,
                       COALESCE((SELECT NULLIF(COUNT(*), 0) FROM duplicate_group_member m2 WHERE m2.group_id = dgm.group_id), 1) AS group_size,
                       lp.cadastral_code, lp.sale_type,
                       COALESCE(ST_Y(ST_Centroid(pr.geom)), CASE WHEN l.location_kind <> 'village' THEN ST_Y(l.pin_geom) ELSE NULL END) AS lat,
                       COALESCE(ST_X(ST_Centroid(pr.geom)), CASE WHEN l.location_kind <> 'village' THEN ST_X(l.pin_geom) ELSE NULL END) AS lon,
                       COALESCE(ST_AsGeoJSON(pr.geom), CASE WHEN l.location_kind <> 'village' THEN ST_AsGeoJSON(l.pin_geom) ELSE NULL END) AS geojson
                FROM listing l
                LEFT JOIN duplicate_group_member dgm ON dgm.listing_id = l.id
                LEFT JOIN listing_parcel lp ON lp.listing_id = l.id
                LEFT JOIN parcel pr ON pr.cadastral_code = lp.cadastral_code
                WHERE l.active = TRUE
                """ + filters + """
                  AND (
                      (pr.geom IS NOT NULL AND pr.geom && ST_MakeEnvelope(:minLon, :minLat, :maxLon, :maxLat, 4326))
                      OR (pr.geom IS NULL AND l.location_kind <> 'village' AND l.pin_geom IS NOT NULL AND l.pin_geom && ST_MakeEnvelope(:minLon, :minLat, :maxLon, :maxLat, 4326))
                  )
                ORDER BY CASE WHEN l.location_kind IN ('exact_parcel', 'portion') THEN 0 ELSE 1 END ASC, l.last_seen_at DESC
                LIMIT 500
                """;
        List<Map<String, Object>> features = jdbc.queryForList(featuresSql, p);

        return ResponseEntity.ok()
                .cacheControl(CACHE)
                .body(Map.of("mode", "features", "features", features));
    }

    @GetMapping("/bounds")
    public ResponseEntity<Map<String, Object>> mapBounds(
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
            @RequestParam(required = false) String ids
    ) {
        MapSqlParameterSource p = new MapSqlParameterSource();
        StringBuilder filters = new StringBuilder();
        ListingController.appendCommonFilters(filters, p, q, district, commune, terrainTypes, portal, portals,
                currency, minPrice, maxPrice, minArea, maxArea, locationKind, locationKinds, dropsOnly, dupsOnly,
                ids, exchangeRateService);

        String sql = """
                SELECT COUNT(*) AS count,
                       ST_XMin(ST_Extent(pt)) AS min_lon,
                       ST_YMin(ST_Extent(pt)) AS min_lat,
                       ST_XMax(ST_Extent(pt)) AS max_lon,
                       ST_YMax(ST_Extent(pt)) AS max_lat
                FROM (
                    SELECT COALESCE(
                        (SELECT ST_Centroid(pr.geom)
                         FROM listing_parcel lp
                         JOIN parcel pr ON pr.cadastral_code = lp.cadastral_code
                         WHERE lp.listing_id = l.id
                         LIMIT 1),
                        CASE WHEN l.location_kind <> 'village' THEN l.pin_geom ELSE NULL END
                    ) AS pt
                    FROM listing l
                    LEFT JOIN duplicate_group_member dgm ON dgm.listing_id = l.id
                    WHERE l.active = TRUE
                """ + filters + """
                ) sub
                WHERE pt IS NOT NULL
                """;
        List<Map<String, Object>> rows = jdbc.queryForList(sql, p);
        Map<String, Object> body = new LinkedHashMap<>();
        if (rows.isEmpty() || rows.get(0).get("min_lon") == null) {
            body.put("count", 0);
            body.put("minLon", null);
            body.put("minLat", null);
            body.put("maxLon", null);
            body.put("maxLat", null);
        } else {
            Map<String, Object> row = rows.get(0);
            body.put("count", row.get("count"));
            body.put("minLon", row.get("min_lon"));
            body.put("minLat", row.get("min_lat"));
            body.put("maxLon", row.get("max_lon"));
            body.put("maxLat", row.get("max_lat"));
        }
        return ResponseEntity.ok().cacheControl(CACHE).body(body);
    }
}
