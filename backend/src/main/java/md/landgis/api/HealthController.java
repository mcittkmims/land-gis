package md.landgis.api;

import md.landgis.service.ExchangeRateService;
import org.springframework.http.CacheControl;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

import java.time.Duration;
import java.util.Map;

@RestController
public class HealthController {

    private final JdbcTemplate jdbc;
    private final ExchangeRateService exchangeRateService;

    public HealthController(JdbcTemplate jdbc, ExchangeRateService exchangeRateService) {
        this.jdbc = jdbc;
        this.exchangeRateService = exchangeRateService;
    }

    @GetMapping("/api/health")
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

    @GetMapping("/api/rates")
    public ResponseEntity<Map<String, Object>> rates() {
        return ResponseEntity.ok()
                .cacheControl(CacheControl.maxAge(Duration.ofMinutes(30)).cachePublic())
                .body(exchangeRateService.toApiResponse());
    }
}
