package md.landgis.api;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.Map;

@RestController
@RequestMapping("/api/health")
public class HealthController {

    private final JdbcTemplate jdbc;

    public HealthController(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @GetMapping
    public Map<String, Object> health() {
        String postgis = jdbc.queryForObject("SELECT PostGIS_Version()", String.class);
        Long listings = jdbc.queryForObject("SELECT COUNT(*) FROM listing", Long.class);
        Long activeListings = jdbc.queryForObject("SELECT COUNT(*) FROM listing WHERE active = TRUE", Long.class);
        Long parcels = jdbc.queryForObject("SELECT COUNT(*) FROM parcel", Long.class);
        return Map.of(
                "status", "ok",
                "postgis", postgis != null ? postgis : "unknown",
                "listings", listings != null ? listings : 0L,
                "active_listings", activeListings != null ? activeListings : 0L,
                "parcels", parcels != null ? parcels : 0L
        );
    }
}
