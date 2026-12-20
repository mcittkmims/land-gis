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
@RequestMapping("/api/listings")
public class ListingController {

    private static final CacheControl CACHE = CacheControl.maxAge(Duration.ofMinutes(5)).cachePublic();
    private final NamedParameterJdbcTemplate jdbc;

    public ListingController(NamedParameterJdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @GetMapping
    public ResponseEntity<Map<String, Object>> list(
            @RequestParam(required = false) String portal,
            @RequestParam(required = false) String currency,
            @RequestParam(required = false) BigDecimal minPrice,
            @RequestParam(required = false) BigDecimal maxPrice,
            @RequestParam(required = false) Double minArea,
            @RequestParam(required = false) Double maxArea,
            @RequestParam(required = false) String locationKind,
            @RequestParam(defaultValue = "true") boolean activeOnly,
            @RequestParam(defaultValue = "0") int page,
            @RequestParam(defaultValue = "50") int size
    ) {
        if (page < 0 || page > 50) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid page");
        }
        int safeSize = Math.min(Math.max(size, 1), 100);
        int offset = page * safeSize;

        StringBuilder where = new StringBuilder(" WHERE 1=1 ");
        MapSqlParameterSource params = new MapSqlParameterSource();

        if (activeOnly) {
            where.append(" AND l.active = TRUE ");
        }
        if (portal != null && !portal.isBlank()) {
            where.append(" AND l.portal = :portal ");
            params.addValue("portal", portal);
        }
        if (currency != null && !currency.isBlank()) {
            where.append(" AND l.currency = :currency ");
            params.addValue("currency", currency);
        }
        if (minPrice != null) {
            where.append(" AND l.price >= :minPrice ");
            params.addValue("minPrice", minPrice);
        }
        if (maxPrice != null) {
            where.append(" AND l.price <= :maxPrice ");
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
        if (locationKind != null && !locationKind.isBlank()) {
            where.append(" AND l.location_kind = :locationKind ");
            params.addValue("locationKind", locationKind);
        }

        Long total = jdbc.queryForObject("SELECT COUNT(*) FROM listing l" + where, params, Long.class);

        params.addValue("limit", safeSize);
        params.addValue("offset", offset);
        String sql = """
                SELECT l.id, l.portal, l.external_id, l.url, l.title,
                       l.area_m2, l.area_original, l.price, l.currency,
                       l.location_kind, l.approx_radius_m, l.locality,
                       l.first_seen_at, l.last_seen_at, l.active,
                       ST_Y(l.pin_geom) AS lat, ST_X(l.pin_geom) AS lon,
                       dgm.group_id AS duplicate_group_id
                FROM listing l
                LEFT JOIN duplicate_group_member dgm ON dgm.listing_id = l.id
                """ + where + " ORDER BY l.last_seen_at DESC, l.id DESC LIMIT :limit OFFSET :offset";

        List<Map<String, Object>> items = jdbc.queryForList(sql, params);
        return ResponseEntity.ok()
                .cacheControl(CACHE)
                .body(Map.of("total", total != null ? total : 0L, "page", page, "size", safeSize, "items", items));
    }

    @GetMapping("/{id}")
    public ResponseEntity<Map<String, Object>> detail(@PathVariable long id) {
        MapSqlParameterSource p = new MapSqlParameterSource("id", id);
        List<Map<String, Object>> rows = jdbc.queryForList("""
                SELECT l.id, l.portal, l.external_id, l.url, l.title, l.description,
                       l.photos::text AS photos_json, l.area_m2, l.area_original,
                       l.price, l.currency, l.location_kind, l.approx_radius_m, l.locality,
                       l.first_seen_at, l.last_seen_at, l.active,
                       ST_Y(l.pin_geom) AS lat, ST_X(l.pin_geom) AS lon,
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

        return ResponseEntity.ok().cacheControl(CACHE).body(listing);
    }
}
