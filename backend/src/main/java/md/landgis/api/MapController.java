package md.landgis.api;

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

    public MapController(NamedParameterJdbcTemplate jdbc) {
        this.jdbc = jdbc;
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
            @RequestParam(required = false) String portal,
            @RequestParam(required = false) String currency,
            @RequestParam(required = false) BigDecimal minPrice,
            @RequestParam(required = false) BigDecimal maxPrice,
            @RequestParam(required = false) Double minArea,
            @RequestParam(required = false) Double maxArea,
            @RequestParam(required = false) String locationKind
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
        if (portal != null && !portal.isBlank()) {
            filters.append(" AND l.portal = :portal ");
            p.addValue("portal", portal);
        }
        if (currency != null && !currency.isBlank()) {
            filters.append(" AND l.currency = :currency ");
            p.addValue("currency", currency);
        }
        if (minPrice != null) {
            filters.append(" AND l.price >= :minPrice ");
            p.addValue("minPrice", minPrice);
        }
        if (maxPrice != null) {
            filters.append(" AND l.price <= :maxPrice ");
            p.addValue("maxPrice", maxPrice);
        }
        if (minArea != null) {
            filters.append(" AND l.area_m2 >= :minArea ");
            p.addValue("minArea", minArea);
        }
        if (maxArea != null) {
            filters.append(" AND l.area_m2 <= :maxArea ");
            p.addValue("maxArea", maxArea);
        }
        if (locationKind != null && !locationKind.isBlank()) {
            filters.append(" AND l.location_kind = :locationKind ");
            p.addValue("locationKind", locationKind);
        }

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
                            l.pin_geom
                        ) AS pt
                        FROM listing l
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
                SELECT l.id, l.portal, l.title, l.price, l.currency, l.area_m2,
                       l.location_kind, l.approx_radius_m,
                       dgm.group_id AS duplicate_group_id,
                       COALESCE((SELECT NULLIF(COUNT(*), 0) FROM duplicate_group_member m2 WHERE m2.group_id = dgm.group_id), 1) AS group_size,
                       lp.cadastral_code, lp.sale_type,
                       COALESCE(ST_AsGeoJSON(pr.geom), ST_AsGeoJSON(l.pin_geom)) AS geojson
                FROM listing l
                LEFT JOIN duplicate_group_member dgm ON dgm.listing_id = l.id
                LEFT JOIN listing_parcel lp ON lp.listing_id = l.id
                LEFT JOIN parcel pr ON pr.cadastral_code = lp.cadastral_code
                WHERE l.active = TRUE
                """ + filters + """
                  AND (
                      (pr.geom IS NOT NULL AND pr.geom && ST_MakeEnvelope(:minLon, :minLat, :maxLon, :maxLat, 4326))
                      OR (pr.geom IS NULL AND l.pin_geom IS NOT NULL AND l.pin_geom && ST_MakeEnvelope(:minLon, :minLat, :maxLon, :maxLat, 4326))
                  )
                LIMIT 500
                """;
        List<Map<String, Object>> features = jdbc.queryForList(featuresSql, p);

        return ResponseEntity.ok()
                .cacheControl(CACHE)
                .body(Map.of("mode", "features", "features", features));
    }
}
