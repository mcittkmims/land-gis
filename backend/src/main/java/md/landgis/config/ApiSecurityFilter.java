package md.landgis.config;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.LinkedHashSet;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicInteger;

@Component
@Order(Ordered.HIGHEST_PRECEDENCE + 10)
public class ApiSecurityFilter extends OncePerRequestFilter {

    private static final long WINDOW_MS = 60_000L;
    private static final int MAX_BUCKETS = 10_000;

    private final Set<String> allowedOrigins;
    private final boolean enforceFrontendOnly;
    private final String frontendHeaderValue;
    private final boolean allowSameOriginFetch;
    private final String proxyToken;
    private final boolean rateLimitEnabled;
    private final int rateLimitPerMinute;
    private final boolean trustProxyHeaders;
    private final ConcurrentHashMap<String, Bucket> buckets = new ConcurrentHashMap<>();

    public ApiSecurityFilter(
            @Value("${app.cors.allowed-origins:http://localhost:5173,http://localhost:3000}") String allowedOriginsCsv,
            @Value("${app.security.enforce-frontend-only:true}") boolean enforceFrontendOnly,
            @Value("${app.security.frontend-header-value:land-gis-web}") String frontendHeaderValue,
            @Value("${app.security.allow-same-origin-fetch:true}") boolean allowSameOriginFetch,
            @Value("${app.security.proxy-token:}") String proxyToken,
            @Value("${app.security.rate-limit-enabled:true}") boolean rateLimitEnabled,
            @Value("${app.security.rate-limit-per-minute:60}") int rateLimitPerMinute,
            @Value("${app.security.trust-proxy-headers:true}") boolean trustProxyHeaders
    ) {
        this.allowedOrigins = parseAllowedOrigins(allowedOriginsCsv);
        this.enforceFrontendOnly = enforceFrontendOnly;
        this.frontendHeaderValue = frontendHeaderValue == null ? "" : frontendHeaderValue;
        this.allowSameOriginFetch = allowSameOriginFetch;
        this.proxyToken = proxyToken == null ? "" : proxyToken.trim();
        this.rateLimitEnabled = rateLimitEnabled;
        this.rateLimitPerMinute = rateLimitPerMinute;
        this.trustProxyHeaders = trustProxyHeaders;
    }

    @Override
    protected boolean shouldNotFilter(HttpServletRequest request) {
        String path = request.getRequestURI();
        String contextPath = request.getContextPath();
        if (contextPath != null && !contextPath.isEmpty() && path.startsWith(contextPath)) {
            path = path.substring(contextPath.length());
        }
        return !path.startsWith("/api/");
    }

    @Override
    protected void doFilterInternal(
            HttpServletRequest request,
            HttpServletResponse response,
            FilterChain filterChain
    ) throws ServletException, IOException {
        response.setHeader("X-Content-Type-Options", "nosniff");
        response.setHeader("X-Frame-Options", "DENY");
        response.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");

        if ("OPTIONS".equalsIgnoreCase(request.getMethod())) {
            filterChain.doFilter(request, response);
            return;
        }

        if (enforceFrontendOnly && !isAuthorizedFrontendRequest(request)) {
            response.setStatus(HttpStatus.FORBIDDEN.value());
            response.setContentType(MediaType.APPLICATION_JSON_VALUE);
            response.getWriter().write("{\"error\":\"Forbidden\"}");
            return;
        }

        if (rateLimitEnabled && !allowRequest(resolveClientIp(request), System.currentTimeMillis())) {
            response.setStatus(HttpStatus.TOO_MANY_REQUESTS.value());
            response.setHeader("Retry-After", "60");
            response.setHeader("X-RateLimit-Limit", String.valueOf(rateLimitPerMinute));
            response.setContentType(MediaType.APPLICATION_JSON_VALUE);
            response.getWriter().write("{\"error\":\"Too many requests\"}");
            return;
        }

        filterChain.doFilter(request, response);
    }

    private boolean isAuthorizedFrontendRequest(HttpServletRequest request) {
        if (!proxyToken.isBlank()) {
            String suppliedToken = request.getHeader("X-Proxy-Token");
            if (suppliedToken == null || !MessageDigest.isEqual(
                    suppliedToken.getBytes(StandardCharsets.UTF_8),
                    proxyToken.getBytes(StandardCharsets.UTF_8)
            )) {
                return false;
            }
        }

        String requestedWith = request.getHeader("X-Requested-With");
        if (frontendHeaderValue.isBlank() || !frontendHeaderValue.equals(requestedWith)) {
            return false;
        }

        String origin = request.getHeader("Origin");
        if (origin != null && !origin.isBlank()) {
            return allowedOrigins.contains(normalizeOrigin(origin));
        }

        String referer = request.getHeader("Referer");
        if (referer != null && !referer.isBlank()) {
            String trimmedReferer = referer.trim();
            for (String allowed : allowedOrigins) {
                if (trimmedReferer.equals(allowed) || trimmedReferer.startsWith(allowed + "/")) {
                    return true;
                }
            }
        }

        return allowSameOriginFetch
                && "same-origin".equalsIgnoreCase(request.getHeader("Sec-Fetch-Site"));
    }

    private boolean allowRequest(String clientIp, long now) {
        if (!buckets.containsKey(clientIp) && buckets.size() >= MAX_BUCKETS) {
            buckets.entrySet().removeIf(entry -> now - entry.getValue().windowStartMs >= WINDOW_MS);
            if (buckets.size() >= MAX_BUCKETS) {
                return false;
            }
        }

        int[] countHolder = new int[1];
        buckets.compute(clientIp, (key, existing) -> {
            if (existing == null || now - existing.windowStartMs >= WINDOW_MS) {
                countHolder[0] = 1;
                return new Bucket(now, 1);
            }
            countHolder[0] = existing.count.incrementAndGet();
            return existing;
        });

        return countHolder[0] <= rateLimitPerMinute;
    }

    private String resolveClientIp(HttpServletRequest request) {
        if (trustProxyHeaders) {
            String cfIp = request.getHeader("CF-Connecting-IP");
            if (cfIp != null && !cfIp.isBlank()) {
                return cfIp.trim();
            }

            String forwardedFor = request.getHeader("X-Forwarded-For");
            if (forwardedFor != null && !forwardedFor.isBlank()) {
                String first = forwardedFor.split(",", 2)[0].trim();
                if (!first.isEmpty()) {
                    return first;
                }
            }

            String realIp = request.getHeader("X-Real-IP");
            if (realIp != null && !realIp.isBlank()) {
                return realIp.trim();
            }
        }

        String remoteAddr = request.getRemoteAddr();
        return remoteAddr != null && !remoteAddr.isBlank() ? remoteAddr : "unknown";
    }

    private static Set<String> parseAllowedOrigins(String csv) {
        Set<String> parsed = new LinkedHashSet<>();
        if (csv == null || csv.isBlank()) {
            return Set.of();
        }
        for (String entry : csv.split(",")) {
            String normalized = normalizeOrigin(entry);
            if (!normalized.isEmpty()) {
                parsed.add(normalized);
            }
        }
        return Set.copyOf(parsed);
    }

    private static String normalizeOrigin(String value) {
        if (value == null) {
            return "";
        }
        String trimmed = value.trim();
        while (trimmed.endsWith("/")) {
            trimmed = trimmed.substring(0, trimmed.length() - 1);
        }
        return trimmed;
    }

    private static final class Bucket {
        final long windowStartMs;
        final AtomicInteger count;

        Bucket(long windowStartMs, int initialCount) {
            this.windowStartMs = windowStartMs;
            this.count = new AtomicInteger(initialCount);
        }
    }
}
