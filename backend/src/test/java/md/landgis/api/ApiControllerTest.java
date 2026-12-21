package md.landgis.api;

import md.landgis.service.ExchangeRateService;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.WebMvcTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

import java.math.BigDecimal;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@WebMvcTest({HealthController.class, ListingController.class, MapController.class})
class ApiControllerTest {

    @Autowired
    private MockMvc mockMvc;

    @MockitoBean
    private JdbcTemplate jdbcTemplate;

    @MockitoBean
    private NamedParameterJdbcTemplate namedParameterJdbcTemplate;

    @MockitoBean
    private ExchangeRateService exchangeRateService;

    @BeforeEach
    void stubRates() {
        when(exchangeRateService.multipliersTo(anyString())).thenReturn(Map.of(
                "EUR", BigDecimal.ONE,
                "MDL", new BigDecimal("0.05"),
                "USD", new BigDecimal("0.93")
        ));
        when(exchangeRateService.toApiResponse()).thenReturn(Map.of(
                "source", "BNM",
                "date", "2026-12-20",
                "mdl_per_unit", Map.of("EUR", 20.0621, "MDL", 1.0, "USD", 18.7461)
        ));
    }

    @Test
    void healthReturnsOkWithCounts() throws Exception {
        when(jdbcTemplate.queryForObject("SELECT PostGIS_Version()", String.class)).thenReturn("3.4 USE_GEOS=1");
        when(jdbcTemplate.queryForObject("SELECT COUNT(*) FROM listing", Long.class)).thenReturn(42L);
        when(jdbcTemplate.queryForObject("SELECT COUNT(*) FROM listing WHERE active = TRUE", Long.class)).thenReturn(30L);
        when(jdbcTemplate.queryForObject("SELECT COUNT(*) FROM parcel", Long.class)).thenReturn(128L);

        mockMvc.perform(get("/api/health")
                        .header("Origin", "http://localhost:5173")
                        .header("X-Requested-With", "land-gis-web"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("ok"))
                .andExpect(jsonPath("$.postgis").value("3.4 USE_GEOS=1"))
                .andExpect(jsonPath("$.listings").value(42))
                .andExpect(jsonPath("$.active_listings").value(30))
                .andExpect(jsonPath("$.parcels").value(128));
    }

    @Test
    void listingsReturnsCachedPagedResultsWithFilters() throws Exception {
        when(namedParameterJdbcTemplate.queryForObject(anyString(), any(MapSqlParameterSource.class), eq(Long.class)))
                .thenReturn(1L);
        when(namedParameterJdbcTemplate.queryForList(anyString(), any(MapSqlParameterSource.class)))
                .thenReturn(List.of(Map.of("id", 1L, "portal", "999", "currency", "EUR", "area_m2", 650.0)));

        mockMvc.perform(get("/api/listings")
                        .header("Origin", "http://localhost:5173")
                        .header("X-Requested-With", "land-gis-web")
                        .param("portal", "999")
                        .param("currency", "EUR")
                        .param("minArea", "500"))
                .andExpect(status().isOk())
                .andExpect(header().string("Cache-Control", "max-age=300, public"))
                .andExpect(jsonPath("$.total").value(1))
                .andExpect(jsonPath("$.items[0].id").value(1))
                .andExpect(jsonPath("$.items[0].portal").value("999"));
    }

    @Test
    void listingDetailReturnsNotFoundWhenMissing() throws Exception {
        when(namedParameterJdbcTemplate.queryForList(anyString(), any(MapSqlParameterSource.class)))
                .thenReturn(List.of());

        mockMvc.perform(get("/api/listings/999")
                        .header("Origin", "http://localhost:5173")
                        .header("X-Requested-With", "land-gis-web"))
                .andExpect(status().isNotFound());
    }

    @Test
    void listingsRejectsDeepPagination() throws Exception {
        mockMvc.perform(get("/api/listings")
                        .header("Origin", "http://localhost:5173")
                        .header("X-Requested-With", "land-gis-web")
                        .param("page", "201"))
                .andExpect(status().isBadRequest());
    }

    @Test
    void listingsSupportsSearchPortalsFlagsIdsAndSort() throws Exception {
        when(namedParameterJdbcTemplate.queryForObject(anyString(), any(MapSqlParameterSource.class), eq(Long.class)))
                .thenReturn(1L);
        when(namedParameterJdbcTemplate.queryForList(anyString(), any(MapSqlParameterSource.class)))
                .thenReturn(List.of(Map.of("id", 1712L, "portal", "999", "currency", "EUR")));

        mockMvc.perform(get("/api/listings")
                        .header("Origin", "http://localhost:5173")
                        .header("X-Requested-With", "land-gis-web")
                        .param("q", "Durlești")
                        .param("portals", "999,casamare")
                        .param("locationKinds", "exact_parcel,portion")
                        .param("dropsOnly", "true")
                        .param("dupsOnly", "true")
                        .param("ids", "1712,11470")
                        .param("sort", "price_asc"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].id").value(1712));

        ArgumentCaptor<String> sqlCaptor = ArgumentCaptor.forClass(String.class);
        ArgumentCaptor<MapSqlParameterSource> paramsCaptor = ArgumentCaptor.forClass(MapSqlParameterSource.class);
        verify(namedParameterJdbcTemplate).queryForList(sqlCaptor.capture(), paramsCaptor.capture());

        String sql = sqlCaptor.getValue();
        assertThat(sql).contains("ILIKE :qLike");
        assertThat(sql).contains("l.portal IN (:portals)");
        assertThat(sql).contains("l.location_kind IN (:locationKinds)");
        assertThat(sql).contains("listing_change");
        assertThat(sql).contains("dgm.group_id IS NOT NULL");
        assertThat(sql).contains("l.id IN (:ids)");
        assertThat(sql).contains(":fxEur");
        assertThat(sql).contains("parcel_geojson");
        assertThat(sql).contains("ASC NULLS LAST");
        assertThat(paramsCaptor.getValue().getValue("qLike")).isEqualTo("%Durlești%");
        assertThat(paramsCaptor.getValue().getValue("portals")).isEqualTo(List.of("999", "casamare"));
        assertThat(paramsCaptor.getValue().getValue("ids")).isEqualTo(List.of(1712L, 11470L));
    }

    @Test
    void listingsRejectsInvalidIdsParam() throws Exception {
        mockMvc.perform(get("/api/listings")
                        .header("Origin", "http://localhost:5173")
                        .header("X-Requested-With", "land-gis-web")
                        .param("ids", "1712,abc"))
                .andExpect(status().isBadRequest());
    }

    @Test
    void suggestReturnsCachedItems() throws Exception {
        when(namedParameterJdbcTemplate.queryForList(anyString(), any(MapSqlParameterSource.class)))
                .thenReturn(List.of(Map.of(
                        "query", "Durlești",
                        "label", "Durlești, Chișinău",
                        "meta", "42 listings"
                )));

        mockMvc.perform(get("/api/listings/suggest")
                        .header("Origin", "http://localhost:5173")
                        .header("X-Requested-With", "land-gis-web")
                        .param("q", ""))
                .andExpect(status().isOk())
                .andExpect(header().string("Cache-Control", "max-age=300, public"))
                .andExpect(jsonPath("$.items[0].query").value("Durlești"))
                .andExpect(jsonPath("$.items[0].meta").value("42 listings"));
    }

    @Test
    void listingDetailIncludesNearbyParcelsChangesAndDuplicates() throws Exception {
        Map<String, Object> row = Map.of(
                "id", 1712L,
                "portal", "999",
                "lat", 47.0268,
                "lon", 28.7436,
                "duplicate_group_id", 6603L
        );
        when(namedParameterJdbcTemplate.queryForList(anyString(), any(MapSqlParameterSource.class)))
                .thenReturn(List.of(row))
                .thenReturn(List.of(Map.of("field", "price", "old_value", "87900 EUR", "new_value", "77700 EUR")))
                .thenReturn(List.of(Map.of("cadastral_code", "0121104.0720")))
                .thenReturn(List.of(Map.of("id", 11965L, "portal", "casamare")))
                .thenReturn(List.of(Map.of("id", 10808L, "distance_km", 2.4)));

        mockMvc.perform(get("/api/listings/1712")
                        .header("Origin", "http://localhost:5173")
                        .header("X-Requested-With", "land-gis-web"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.changes[0].old_value").value("87900 EUR"))
                .andExpect(jsonPath("$.parcels[0].cadastral_code").value("0121104.0720"))
                .andExpect(jsonPath("$.duplicates[0].portal").value("casamare"))
                .andExpect(jsonPath("$.nearby[0].id").value(10808));
    }

    @Test
    void mapClustersReturnsCachedClusterMode() throws Exception {
        when(namedParameterJdbcTemplate.queryForList(anyString(), any(MapSqlParameterSource.class)))
                .thenReturn(List.of(Map.of("count", 5, "lat", 47.01, "lon", 28.86)));

        mockMvc.perform(get("/api/map")
                        .header("Origin", "http://localhost:5173")
                        .header("X-Requested-With", "land-gis-web")
                        .param("minLon", "28.7")
                        .param("minLat", "46.9")
                        .param("maxLon", "29.0")
                        .param("maxLat", "47.1")
                        .param("zoom", "10"))
                .andExpect(status().isOk())
                .andExpect(header().string("Cache-Control", "max-age=300, public"))
                .andExpect(jsonPath("$.mode").value("clusters"))
                .andExpect(jsonPath("$.clusters[0].count").value(5));
    }

    @Test
    void mapFeaturesAppliesFiltersAndIncludesGroupSize() throws Exception {
        when(namedParameterJdbcTemplate.queryForList(anyString(), any(MapSqlParameterSource.class)))
                .thenReturn(List.of(Map.of(
                        "id", 10L,
                        "portal", "proimobil",
                        "currency", "EUR",
                        "area_m2", 750.0,
                        "group_size", 2
                )));

        mockMvc.perform(get("/api/map")
                        .header("Origin", "http://localhost:5173")
                        .header("X-Requested-With", "land-gis-web")
                        .param("minLon", "28.8")
                        .param("minLat", "47.0")
                        .param("maxLon", "28.9")
                        .param("maxLat", "47.05")
                        .param("zoom", "15")
                        .param("portal", "proimobil")
                        .param("minArea", "500")
                        .param("currency", "EUR"))
                .andExpect(status().isOk())
                .andExpect(header().string("Cache-Control", "max-age=300, public"))
                .andExpect(jsonPath("$.mode").value("features"))
                .andExpect(jsonPath("$.features[0].group_size").value(2));

        ArgumentCaptor<String> sqlCaptor = ArgumentCaptor.forClass(String.class);
        ArgumentCaptor<MapSqlParameterSource> paramsCaptor = ArgumentCaptor.forClass(MapSqlParameterSource.class);
        verify(namedParameterJdbcTemplate).queryForList(sqlCaptor.capture(), paramsCaptor.capture());

        String sql = sqlCaptor.getValue();
        assertThat(sql).contains("l.portal = :portal");
        assertThat(sql).contains("l.area_m2 >= :minArea");
        assertThat(sql).contains(":fxEur");
        assertThat(sql).contains("group_size");
        assertThat(sql).contains("CASE WHEN l.location_kind IN ('exact_parcel', 'portion')");
        assertThat(sql).contains("l.location_kind <> 'village'");
        assertThat(sql).contains("LIMIT 500");

        Map<String, Object> values = paramsCaptor.getValue().getValues();
        assertThat(values.get("portal")).isEqualTo("proimobil");
        assertThat(values.get("minArea")).isEqualTo(500.0);
        assertThat(values.get("targetCurrency")).isEqualTo("EUR");
    }

    @Test
    void mapRejectsInvertedBoundingBox() throws Exception {
        mockMvc.perform(get("/api/map")
                        .header("Origin", "http://localhost:5173")
                        .header("X-Requested-With", "land-gis-web")
                        .param("minLon", "29.0")
                        .param("minLat", "47.0")
                        .param("maxLon", "28.8")
                        .param("maxLat", "47.05")
                        .param("zoom", "15"))
                .andExpect(status().isBadRequest());
    }

    @Test
    void mapRejectsOversizedDetailedBoundingBox() throws Exception {
        mockMvc.perform(get("/api/map")
                        .header("Origin", "http://localhost:5173")
                        .header("X-Requested-With", "land-gis-web")
                        .param("minLon", "26.6")
                        .param("minLat", "45.5")
                        .param("maxLon", "30.0")
                        .param("maxLat", "48.4")
                        .param("zoom", "15"))
                .andExpect(status().isBadRequest());
    }

    @Test
    void ratesReturnsCachedExchangeRates() throws Exception {
        mockMvc.perform(get("/api/rates")
                        .header("Origin", "http://localhost:5173")
                        .header("X-Requested-With", "land-gis-web"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.source").value("BNM"))
                .andExpect(jsonPath("$.mdl_per_unit.EUR").value(20.0621));
    }

    @Test
    void listingsRejectsInvalidCurrency() throws Exception {
        mockMvc.perform(get("/api/listings")
                        .header("Origin", "http://localhost:5173")
                        .header("X-Requested-With", "land-gis-web")
                        .param("currency", "GBP"))
                .andExpect(status().isBadRequest());
    }

    @Test
    void listingsRejectsInvertedPriceRange() throws Exception {
        mockMvc.perform(get("/api/listings")
                        .header("Origin", "http://localhost:5173")
                        .header("X-Requested-With", "land-gis-web")
                        .param("minPrice", "50000")
                        .param("maxPrice", "10000"))
                .andExpect(status().isBadRequest());
    }

    @Test
    void listingsRejectsNegativeArea() throws Exception {
        mockMvc.perform(get("/api/listings")
                        .header("Origin", "http://localhost:5173")
                        .header("X-Requested-With", "land-gis-web")
                        .param("minArea", "-5"))
                .andExpect(status().isBadRequest());
    }

    @Test
    void facetsReturnsDistrictsCommunesAndTerrainTypes() throws Exception {
        when(namedParameterJdbcTemplate.queryForList(anyString(), any(MapSqlParameterSource.class)))
                .thenReturn(List.of(Map.of("name", "Chișinău", "count", 3455)))
                .thenReturn(List.of(Map.of("name", "Durlești", "district", "Chișinău", "count", 570)))
                .thenReturn(List.of(Map.of("key", "construction", "count", 3920)));

        mockMvc.perform(get("/api/listings/facets")
                        .header("Origin", "http://localhost:5173")
                        .header("X-Requested-With", "land-gis-web"))
                .andExpect(status().isOk())
                .andExpect(header().string("Cache-Control", "max-age=600, public"))
                .andExpect(jsonPath("$.districts[0].name").value("Chișinău"))
                .andExpect(jsonPath("$.communes[0].name").value("Durlești"))
                .andExpect(jsonPath("$.terrain_types[0].key").value("construction"));
    }

    @Test
    void listingsSupportsDistrictCommuneAndTerrainTypes() throws Exception {
        when(namedParameterJdbcTemplate.queryForObject(anyString(), any(MapSqlParameterSource.class), eq(Long.class)))
                .thenReturn(1L);
        when(namedParameterJdbcTemplate.queryForList(anyString(), any(MapSqlParameterSource.class)))
                .thenReturn(List.of(Map.of("id", 1L, "terrain_type", "agricultural")));

        mockMvc.perform(get("/api/listings")
                        .header("Origin", "http://localhost:5173")
                        .header("X-Requested-With", "land-gis-web")
                        .param("district", "Chișinău mun.")
                        .param("commune", "Durleşti")
                        .param("terrainTypes", "agricultural,garden"))
                .andExpect(status().isOk());

        ArgumentCaptor<String> sqlCaptor = ArgumentCaptor.forClass(String.class);
        ArgumentCaptor<MapSqlParameterSource> paramsCaptor = ArgumentCaptor.forClass(MapSqlParameterSource.class);
        verify(namedParameterJdbcTemplate).queryForList(sqlCaptor.capture(), paramsCaptor.capture());

        String sql = sqlCaptor.getValue();
        assertThat(sql).contains("ILIKE :district");
        assertThat(sql).contains("ILIKE :commune");
        assertThat(sql).contains("l.terrain_type IN (:terrainTypes)");
        assertThat(paramsCaptor.getValue().getValue("district")).isEqualTo("Chișinău");
        assertThat(paramsCaptor.getValue().getValue("commune")).isEqualTo("Durlești");
        assertThat(paramsCaptor.getValue().getValue("terrainTypes")).isEqualTo(List.of("agricultural", "garden"));
    }

    @Test
    void listingsSupportsViewportBoundingBox() throws Exception {
        when(namedParameterJdbcTemplate.queryForObject(anyString(), any(MapSqlParameterSource.class), eq(Long.class)))
                .thenReturn(4L);
        when(namedParameterJdbcTemplate.queryForList(anyString(), any(MapSqlParameterSource.class)))
                .thenReturn(List.of(Map.of("id", 1712L, "commune", "Durlești")));

        mockMvc.perform(get("/api/listings")
                        .header("Origin", "http://localhost:5173")
                        .header("X-Requested-With", "land-gis-web")
                        .param("minLon", "28.70")
                        .param("minLat", "46.95")
                        .param("maxLon", "28.95")
                        .param("maxLat", "47.08"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.total").value(4));

        ArgumentCaptor<String> sqlCaptor = ArgumentCaptor.forClass(String.class);
        ArgumentCaptor<MapSqlParameterSource> paramsCaptor = ArgumentCaptor.forClass(MapSqlParameterSource.class);
        verify(namedParameterJdbcTemplate).queryForList(sqlCaptor.capture(), paramsCaptor.capture());

        assertThat(sqlCaptor.getValue()).contains("ST_MakeEnvelope(:minLon, :minLat, :maxLon, :maxLat, 4326)");
        assertThat(sqlCaptor.getValue()).contains("l.location_kind <> 'village'");
        assertThat(paramsCaptor.getValue().getValue("minLon")).isEqualTo(28.70);
        assertThat(paramsCaptor.getValue().getValue("maxLat")).isEqualTo(47.08);
    }

    @Test
    void listingsRejectsPartialOrInvertedBoundingBox() throws Exception {
        mockMvc.perform(get("/api/listings")
                        .header("Origin", "http://localhost:5173")
                        .header("X-Requested-With", "land-gis-web")
                        .param("minLon", "28.70")
                        .param("minLat", "46.95"))
                .andExpect(status().isBadRequest());

        mockMvc.perform(get("/api/listings")
                        .header("Origin", "http://localhost:5173")
                        .header("X-Requested-With", "land-gis-web")
                        .param("minLon", "28.95")
                        .param("minLat", "46.95")
                        .param("maxLon", "28.70")
                        .param("maxLat", "47.08"))
                .andExpect(status().isBadRequest());
    }

    @Test
    void mapBoundsReturnsExtentForFilteredPlots() throws Exception {
        when(namedParameterJdbcTemplate.queryForList(anyString(), any(MapSqlParameterSource.class)))
                .thenReturn(List.of(Map.of(
                        "count", 18,
                        "min_lon", 28.75,
                        "min_lat", 46.90,
                        "max_lon", 28.85,
                        "max_lat", 46.98
                )));

        mockMvc.perform(get("/api/map/bounds")
                        .header("Origin", "http://localhost:5173")
                        .header("X-Requested-With", "land-gis-web")
                        .param("commune", "Ialoveni"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.count").value(18))
                .andExpect(jsonPath("$.minLon").value(28.75))
                .andExpect(jsonPath("$.maxLat").value(46.98));
    }
}
