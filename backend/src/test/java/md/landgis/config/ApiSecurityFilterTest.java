package md.landgis.config;

import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockFilterChain;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;

import static org.assertj.core.api.Assertions.assertThat;

class ApiSecurityFilterTest {

    private static final String ALLOWED_ORIGINS = "http://localhost:5173,http://localhost:3000/";
    private static final String FRONTEND_HEADER = "land-gis-web";

    private ApiSecurityFilter newFilter(String proxyToken, int rateLimitPerMinute) {
        return new ApiSecurityFilter(
                ALLOWED_ORIGINS,
                true,
                FRONTEND_HEADER,
                true,
                proxyToken,
                true,
                rateLimitPerMinute,
                200,
                45,
                true
        );
    }

    @Test
    void directCallWithoutHeadersIsForbidden() throws Exception {
        ApiSecurityFilter filter = newFilter("", 60);
        MockHttpServletRequest req = new MockHttpServletRequest("GET", "/api/listings");
        MockHttpServletResponse res = new MockHttpServletResponse();
        MockFilterChain chain = new MockFilterChain();

        filter.doFilter(req, res, chain);

        assertThat(res.getStatus()).isEqualTo(403);
        assertThat(res.getContentType()).isEqualTo("application/json");
        assertThat(res.getContentAsString()).isEqualTo("{\"error\":\"Forbidden\"}");
        assertThat(chain.getRequest()).isNull();
        assertSecurityHeaders(res);
    }

    @Test
    void foreignOriginWithFrontendHeaderIsForbidden() throws Exception {
        ApiSecurityFilter filter = newFilter("", 60);
        MockHttpServletRequest req = new MockHttpServletRequest("GET", "/api/listings");
        req.addHeader("Origin", "https://evil.com");
        req.addHeader("X-Requested-With", FRONTEND_HEADER);
        MockHttpServletResponse res = new MockHttpServletResponse();
        MockFilterChain chain = new MockFilterChain();

        filter.doFilter(req, res, chain);

        assertThat(res.getStatus()).isEqualTo(403);
        assertThat(chain.getRequest()).isNull();
    }

    @Test
    void allowedOriginWithoutFrontendHeaderIsForbidden() throws Exception {
        ApiSecurityFilter filter = newFilter("", 60);
        MockHttpServletRequest req = new MockHttpServletRequest("GET", "/api/listings");
        req.addHeader("Origin", "http://localhost:5173");
        MockHttpServletResponse res = new MockHttpServletResponse();
        MockFilterChain chain = new MockFilterChain();

        filter.doFilter(req, res, chain);

        assertThat(res.getStatus()).isEqualTo(403);
        assertThat(chain.getRequest()).isNull();
    }

    @Test
    void allowedOriginWithFrontendHeaderPassesWithSecurityHeaders() throws Exception {
        ApiSecurityFilter filter = newFilter("", 60);
        MockHttpServletRequest req = new MockHttpServletRequest("GET", "/api/listings");
        req.addHeader("Origin", "http://localhost:5173");
        req.addHeader("X-Requested-With", FRONTEND_HEADER);
        MockHttpServletResponse res = new MockHttpServletResponse();
        MockFilterChain chain = new MockFilterChain();

        filter.doFilter(req, res, chain);

        assertThat(res.getStatus()).isEqualTo(200);
        assertThat(chain.getRequest()).isNotNull();
        assertSecurityHeaders(res);
    }

    @Test
    void allowedRefererWithoutOriginPasses() throws Exception {
        ApiSecurityFilter filter = newFilter("", 60);
        MockHttpServletRequest req = new MockHttpServletRequest("GET", "/api/map");
        req.addHeader("Referer", "http://localhost:3000/map");
        req.addHeader("X-Requested-With", FRONTEND_HEADER);
        MockHttpServletResponse res = new MockHttpServletResponse();
        MockFilterChain chain = new MockFilterChain();

        filter.doFilter(req, res, chain);

        assertThat(res.getStatus()).isEqualTo(200);
        assertThat(chain.getRequest()).isNotNull();
        assertSecurityHeaders(res);
    }

    @Test
    void sameOriginFetchWithoutOriginPasses() throws Exception {
        ApiSecurityFilter filter = newFilter("", 60);
        MockHttpServletRequest req = new MockHttpServletRequest("GET", "/api/listings");
        req.addHeader("Sec-Fetch-Site", "same-origin");
        req.addHeader("X-Requested-With", FRONTEND_HEADER);
        MockHttpServletResponse res = new MockHttpServletResponse();
        MockFilterChain chain = new MockFilterChain();

        filter.doFilter(req, res, chain);

        assertThat(res.getStatus()).isEqualTo(200);
        assertThat(chain.getRequest()).isNotNull();
        assertSecurityHeaders(res);
    }

    @Test
    void optionsPreflightPassesThrough() throws Exception {
        ApiSecurityFilter filter = newFilter("secret-token", 60);
        MockHttpServletRequest req = new MockHttpServletRequest("OPTIONS", "/api/listings");
        MockHttpServletResponse res = new MockHttpServletResponse();
        MockFilterChain chain = new MockFilterChain();

        filter.doFilter(req, res, chain);

        assertThat(res.getStatus()).isEqualTo(200);
        assertThat(chain.getRequest()).isNotNull();
        assertSecurityHeaders(res);
    }

    @Test
    void proxyTokenIsEnforcedWhenConfigured() throws Exception {
        ApiSecurityFilter filter = newFilter("super-secret", 60);

        MockHttpServletRequest missing = new MockHttpServletRequest("GET", "/api/listings");
        missing.addHeader("Origin", "http://localhost:5173");
        missing.addHeader("X-Requested-With", FRONTEND_HEADER);
        MockHttpServletResponse missingRes = new MockHttpServletResponse();
        MockFilterChain missingChain = new MockFilterChain();
        filter.doFilter(missing, missingRes, missingChain);
        assertThat(missingRes.getStatus()).isEqualTo(403);
        assertThat(missingChain.getRequest()).isNull();

        MockHttpServletRequest wrong = new MockHttpServletRequest("GET", "/api/listings");
        wrong.addHeader("Origin", "http://localhost:5173");
        wrong.addHeader("X-Requested-With", FRONTEND_HEADER);
        wrong.addHeader("X-Proxy-Token", "wrong-token");
        MockHttpServletResponse wrongRes = new MockHttpServletResponse();
        MockFilterChain wrongChain = new MockFilterChain();
        filter.doFilter(wrong, wrongRes, wrongChain);
        assertThat(wrongRes.getStatus()).isEqualTo(403);
        assertThat(wrongChain.getRequest()).isNull();

        MockHttpServletRequest valid = new MockHttpServletRequest("GET", "/api/listings");
        valid.addHeader("Origin", "http://localhost:5173");
        valid.addHeader("X-Requested-With", FRONTEND_HEADER);
        valid.addHeader("X-Proxy-Token", "super-secret");
        MockHttpServletResponse validRes = new MockHttpServletResponse();
        MockFilterChain validChain = new MockFilterChain();
        filter.doFilter(valid, validRes, validChain);
        assertThat(validRes.getStatus()).isEqualTo(200);
        assertThat(validChain.getRequest()).isNotNull();
    }

    @Test
    void rateLimitReturnsTooManyRequestsWithHeaders() throws Exception {
        ApiSecurityFilter filter = newFilter("", 2);

        for (int i = 0; i < 2; i++) {
            MockHttpServletRequest req = new MockHttpServletRequest("GET", "/api/listings");
            req.addHeader("Origin", "http://localhost:5173");
            req.addHeader("X-Requested-With", FRONTEND_HEADER);
            req.addHeader("X-Forwarded-For", "203.0.113.10, 10.0.0.1");
            MockHttpServletResponse res = new MockHttpServletResponse();
            MockFilterChain chain = new MockFilterChain();
            filter.doFilter(req, res, chain);
            assertThat(res.getStatus()).isEqualTo(200);
            assertThat(chain.getRequest()).isNotNull();
        }

        MockHttpServletRequest blocked = new MockHttpServletRequest("GET", "/api/listings");
        blocked.addHeader("Origin", "http://localhost:5173");
        blocked.addHeader("X-Requested-With", FRONTEND_HEADER);
        blocked.addHeader("X-Forwarded-For", "203.0.113.10, 10.0.0.1");
        MockHttpServletResponse blockedRes = new MockHttpServletResponse();
        MockFilterChain blockedChain = new MockFilterChain();
        filter.doFilter(blocked, blockedRes, blockedChain);

        assertThat(blockedRes.getStatus()).isEqualTo(429);
        assertThat(blockedRes.getHeader("Retry-After")).isEqualTo("60");
        assertThat(blockedRes.getHeader("X-RateLimit-Limit")).isEqualTo("2");
        assertThat(blockedRes.getContentType()).isEqualTo("application/json");
        assertThat(blockedRes.getContentAsString()).isEqualTo("{\"error\":\"Too many requests\"}");
        assertThat(blockedChain.getRequest()).isNull();
    }

    private static void assertSecurityHeaders(MockHttpServletResponse res) {
        assertThat(res.getHeader("X-Content-Type-Options")).isEqualTo("nosniff");
        assertThat(res.getHeader("X-Frame-Options")).isEqualTo("DENY");
        assertThat(res.getHeader("Referrer-Policy")).isEqualTo("strict-origin-when-cross-origin");
    }
}
