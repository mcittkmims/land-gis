package md.landgis.service;

import org.springframework.stereotype.Service;
import org.w3c.dom.Document;
import org.w3c.dom.Element;
import org.w3c.dom.NodeList;
import org.xml.sax.InputSource;

import javax.xml.parsers.DocumentBuilderFactory;
import java.io.StringReader;
import java.math.BigDecimal;
import java.math.MathContext;
import java.math.RoundingMode;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.LinkedHashMap;
import java.util.Map;

@Service
public class ExchangeRateService {

    public record RateSnapshot(
            String date,
            String source,
            BigDecimal eurInMdl,
            BigDecimal usdInMdl,
            Instant fetchedAt
    ) {}

    private static final ZoneId CHISINAU = ZoneId.of("Europe/Chisinau");
    private static final DateTimeFormatter BNM_DATE = DateTimeFormatter.ofPattern("dd.MM.yyyy");
    private static final Duration SUCCESS_TTL = Duration.ofHours(12);
    private static final Duration FAILURE_BACKOFF = Duration.ofMinutes(15);

    private static final RateSnapshot FALLBACK = new RateSnapshot(
            "2026-12-20",
            "fallback",
            new BigDecimal("20.0621"),
            new BigDecimal("18.7461"),
            Instant.EPOCH
    );

    private final HttpClient httpClient = HttpClient.newBuilder()
            .connectTimeout(Duration.ofSeconds(4))
            .followRedirects(HttpClient.Redirect.NORMAL)
            .build();

    private volatile RateSnapshot cached = FALLBACK;
    private volatile Instant lastAttemptAt = Instant.EPOCH;

    public RateSnapshot getSnapshot() {
        Instant now = Instant.now();
        RateSnapshot current = cached;
        if ("BNM".equals(current.source()) && Duration.between(current.fetchedAt(), now).compareTo(SUCCESS_TTL) < 0) {
            return current;
        }
        if (Duration.between(lastAttemptAt, now).compareTo(FAILURE_BACKOFF) < 0) {
            return current;
        }
        synchronized (this) {
            now = Instant.now();
            current = cached;
            if ("BNM".equals(current.source()) && Duration.between(current.fetchedAt(), now).compareTo(SUCCESS_TTL) < 0) {
                return current;
            }
            if (Duration.between(lastAttemptAt, now).compareTo(FAILURE_BACKOFF) < 0) {
                return current;
            }
            lastAttemptAt = now;
            RateSnapshot refreshed = fetchFromBnm(now);
            if (refreshed != null) {
                cached = refreshed;
            }
            return cached;
        }
    }

    public Map<String, BigDecimal> multipliersTo(String targetCurrency) {
        RateSnapshot snap = getSnapshot();
        BigDecimal targetInMdl = switch (targetCurrency == null ? "EUR" : targetCurrency.toUpperCase()) {
            case "MDL" -> BigDecimal.ONE;
            case "USD" -> snap.usdInMdl();
            default -> snap.eurInMdl();
        };

        MathContext mc = MathContext.DECIMAL64;
        Map<String, BigDecimal> out = new LinkedHashMap<>();
        out.put("EUR", snap.eurInMdl().divide(targetInMdl, mc).setScale(8, RoundingMode.HALF_UP));
        out.put("MDL", BigDecimal.ONE.divide(targetInMdl, mc).setScale(8, RoundingMode.HALF_UP));
        out.put("USD", snap.usdInMdl().divide(targetInMdl, mc).setScale(8, RoundingMode.HALF_UP));
        return out;
    }

    public Map<String, Object> toApiResponse() {
        RateSnapshot snap = getSnapshot();
        Map<String, BigDecimal> mdlPerUnit = new LinkedHashMap<>();
        mdlPerUnit.put("EUR", snap.eurInMdl());
        mdlPerUnit.put("MDL", BigDecimal.ONE);
        mdlPerUnit.put("USD", snap.usdInMdl());

        Map<String, Object> body = new LinkedHashMap<>();
        body.put("source", snap.source());
        body.put("date", snap.date());
        body.put("mdl_per_unit", mdlPerUnit);
        return body;
    }

    private RateSnapshot fetchFromBnm(Instant now) {
        LocalDate today = LocalDate.now(CHISINAU);
        for (int delta = 0; delta <= 1; delta++) {
            String dateParam = today.minusDays(delta).format(BNM_DATE);
            try {
                URI uri = URI.create("https://www.bnm.md/en/official_exchange_rates?get_xml=1&date=" + dateParam);
                HttpRequest req = HttpRequest.newBuilder(uri)
                        .timeout(Duration.ofSeconds(4))
                        .header("User-Agent", "LandGIS/1.0")
                        .GET()
                        .build();
                HttpResponse<String> resp = httpClient.send(req, HttpResponse.BodyHandlers.ofString());
                if (resp.statusCode() != 200 || resp.body() == null || resp.body().isBlank()) {
                    continue;
                }
                RateSnapshot parsed = parseBnmXml(resp.body(), now);
                if (parsed != null) {
                    return parsed;
                }
            } catch (Exception ignored) {
                // Fall back to previous day or cached snapshot
            }
        }
        return null;
    }

    static RateSnapshot parseBnmXml(String xml, Instant fetchedAt) {
        try {
            DocumentBuilderFactory factory = DocumentBuilderFactory.newInstance();
            factory.setFeature("http://apache.org/xml/features/disallow-doctype-decl", true);
            factory.setFeature("http://xml.org/sax/features/external-general-entities", false);
            factory.setFeature("http://xml.org/sax/features/external-parameter-entities", false);
            factory.setXIncludeAware(false);
            factory.setExpandEntityReferences(false);

            Document doc = factory.newDocumentBuilder().parse(new InputSource(new StringReader(xml)));
            Element root = doc.getDocumentElement();
            String dateAttr = root.getAttribute("Date");

            BigDecimal eur = null;
            BigDecimal usd = null;
            NodeList nodes = doc.getElementsByTagName("Valute");
            for (int i = 0; i < nodes.getLength(); i++) {
                Element el = (Element) nodes.item(i);
                String code = textOf(el, "CharCode");
                if (!"EUR".equals(code) && !"USD".equals(code)) continue;
                String nominalStr = textOf(el, "Nominal");
                String valueStr = textOf(el, "Value");
                if (nominalStr == null || valueStr == null) continue;
                BigDecimal nominal = new BigDecimal(nominalStr.trim().replace(',', '.'));
                BigDecimal value = new BigDecimal(valueStr.trim().replace(',', '.'));
                if (nominal.signum() <= 0 || value.signum() <= 0) continue;
                BigDecimal unitRate = value.divide(nominal, 6, RoundingMode.HALF_UP);
                if ("EUR".equals(code)) eur = unitRate;
                if ("USD".equals(code)) usd = unitRate;
            }

            if (eur == null || usd == null || eur.signum() <= 0 || usd.signum() <= 0) {
                return null;
            }
            String isoDate = normalizeBnmDate(dateAttr);
            return new RateSnapshot(isoDate, "BNM", eur, usd, fetchedAt);
        } catch (Exception ignored) {
            return null;
        }
    }

    private static String textOf(Element parent, String tag) {
        NodeList list = parent.getElementsByTagName(tag);
        if (list.getLength() == 0) return null;
        return list.item(0).getTextContent();
    }

    private static String normalizeBnmDate(String raw) {
        if (raw == null || raw.isBlank()) {
            return LocalDate.now(CHISINAU).toString();
        }
        String trimmed = raw.trim();
        try {
            return LocalDate.parse(trimmed, BNM_DATE).toString();
        } catch (Exception ignored) {
            return trimmed;
        }
    }
}
