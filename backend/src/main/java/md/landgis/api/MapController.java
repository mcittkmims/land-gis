package md.landgis.api;

import org.springframework.http.CacheControl;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.web.bind.annotation.*;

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
            @RequestParam(defaultValue = "10") int zoom
    ) {
        MapSqlParameterSource p = new MapSqlParameterSource()
                .addValue("minLon", minLon)
                .addValue("minLat", minLat)
                .addValue("maxLon", maxLon)
                .addValue("maxLat", maxLat);

        if (zoom < 13) {
            double cellDeg = zoom <= 8 ? 0.15 : zoom <= 10 ? 0.05 : 0.015;
            p.addValue("cell", cellDeg);
            List<Map<String, Object>> clusters = jdbc.queryForList("""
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
                    ) sub
                    WHERE pt IS NOT NULL
                      AND pt && ST_MakeEnvelope(:minLon, :minLat, :maxLon, :maxLat, 4326)
                    GROUP BY ST_SnapToGrid(pt, :cell)
                    """, p);
            return ResponseEntity.ok()
                    .cacheControl(CACHE)
                    .body(Map.of("mode", "clusters", "clusters", clusters));
        }

        List<Map<String, Object>> features = jdbc.queryForList("""
                SELECT l.id, l.portal, l.title, l.price, l.currency, l.area_m2,
                       l.location_kind, l.approx_radius_m,
                       dgm.group_id AS duplicate_group_id,
                       lp.cadastral_code, lp.sale_type,
                       COALESCE(ST_AsGeoJSON(pr.geom), ST_AsGeoJSON(l.pin_geom)) AS geojson
                FROM listing l
                LEFT JOIN duplicate_group_member dgm ON dgm.listing_id = l.id
                LEFT JOIN listing_parcel lp ON lp.listing_id = l.id
                LEFT JOIN parcel pr ON pr.cadastral_code = lp.cadastral_code
                WHERE l.active = TRUE
                  AND (
                      (pr.geom IS NOT NULL AND pr.geom && ST_MakeEnvelope(:minLon, :minLat, :maxLon, :maxLat, 4326))
                      OR (pr.geom IS NULL AND l.pin_geom IS NOT NULL AND l.pin_geom && ST_MakeEnvelope(:minLon, :minLat, :maxLon, :maxLat, 4326))
                  )
                LIMIT 1000
                """, p);

        return ResponseEntity.ok()
                .cacheControl(CACHE)
                .body(Map.of("mode", "features", "features", features));
    }
}
