export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  run(): Promise<{ success: boolean; meta?: Record<string, unknown> }>;
}

export interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch<T = Record<string, unknown>>(
    statements: D1PreparedStatement[]
  ): Promise<Array<{ results: T[]; meta?: Record<string, unknown> }>>;
}

interface RateSnapshot {
  date: string;
  source: string;
  eurInMdl: number;
  usdInMdl: number;
  fetchedAt: number;
}

const FALLBACK_RATES: RateSnapshot = {
  date: '2026-12-20',
  source: 'fallback',
  eurInMdl: 20.0621,
  usdInMdl: 18.7461,
  fetchedAt: 0,
};

let cachedRates: RateSnapshot = FALLBACK_RATES;
let lastRateAttempt = 0;
const RATE_SUCCESS_TTL_MS = 12 * 60 * 60 * 1000;
const RATE_FAILURE_BACKOFF_MS = 15 * 60 * 1000;

const ALLOWED_PORTALS = new Set([
  '999',
  'proimobil',
  'casamare',
  'carpatics',
  'accesimobil',
  'realist',
  'okeyimobil',
]);
const ALLOWED_KINDS = new Set(['exact_parcel', 'portion', 'approximate', 'village']);
const ALLOWED_CURRENCIES = new Set(['EUR', 'MDL', 'USD']);
const ALLOWED_TERRAIN_TYPES = new Set([
  'construction',
  'agricultural',
  'garden',
  'commercial',
  'forest_water',
]);
const MAX_Q_LENGTH = 120;
const MAX_IDS = 50;

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function formatBnmDate(date: Date): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Chisinau',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).formatToParts(date);
  const d = parts.find((p) => p.type === 'day')?.value || '01';
  const m = parts.find((p) => p.type === 'month')?.value || '01';
  const y = parts.find((p) => p.type === 'year')?.value || '2026';
  return `${d}.${m}.${y}`;
}

function parseBnmXml(xml: string, now: number): RateSnapshot | null {
  const dateMatch = /Date="(\d{2})\.(\d{2})\.(\d{4})"/.exec(xml);
  const isoDate = dateMatch ? `${dateMatch[3]}-${dateMatch[2]}-${dateMatch[1]}` : new Date(now).toISOString().slice(0, 10);

  let eur: number | null = null;
  let usd: number | null = null;
  const valuteRe = /<Valute\b[^>]*>([\s\S]*?)<\/Valute>/g;
  let m: RegExpExecArray | null;
  while ((m = valuteRe.exec(xml)) !== null) {
    const block = m[1];
    const code = /<CharCode>([^<]+)<\/CharCode>/.exec(block)?.[1]?.trim();
    if (code !== 'EUR' && code !== 'USD') continue;
    const nomStr = /<Nominal>([^<]+)<\/Nominal>/.exec(block)?.[1]?.trim().replace(',', '.');
    const valStr = /<Value>([^<]+)<\/Value>/.exec(block)?.[1]?.trim().replace(',', '.');
    const nom = Number(nomStr);
    const val = Number(valStr);
    if (!Number.isFinite(nom) || nom <= 0 || !Number.isFinite(val) || val <= 0) continue;
    const unit = Math.round((val / nom) * 1e6) / 1e6;
    if (code === 'EUR') eur = unit;
    if (code === 'USD') usd = unit;
  }
  if (!eur || !usd) return null;
  return { date: isoDate, source: 'BNM', eurInMdl: eur, usdInMdl: usd, fetchedAt: now };
}

async function getRates(): Promise<RateSnapshot> {
  const now = Date.now();
  if (cachedRates.source === 'BNM' && now - cachedRates.fetchedAt < RATE_SUCCESS_TTL_MS) {
    return cachedRates;
  }
  if (now - lastRateAttempt < RATE_FAILURE_BACKOFF_MS) {
    return cachedRates;
  }
  lastRateAttempt = now;
  for (let delta = 0; delta <= 1; delta++) {
    const dt = new Date(now - delta * 86_400_000);
    const param = formatBnmDate(dt);
    try {
      const resp = await fetch(
        `https://www.bnm.md/en/official_exchange_rates?get_xml=1&date=${param}`,
        { headers: { 'User-Agent': 'LandGIS/1.0' }, signal: AbortSignal.timeout(4000) }
      );
      if (!resp.ok) continue;
      const parsed = parseBnmXml(await resp.text(), now);
      if (parsed) {
        cachedRates = parsed;
        return cachedRates;
      }
    } catch {
      // fall back to previous day or cached snapshot
    }
  }
  return cachedRates;
}

async function getFxMultipliers(currencyParam: string | null): Promise<{
  targetCurrency: string;
  fxEur: number;
  fxMdl: number;
  fxUsd: number;
}> {
  let target = 'EUR';
  if (currencyParam && currencyParam.trim() && currencyParam.trim().toUpperCase() !== 'ALL') {
    const norm = currencyParam.trim().toUpperCase();
    if (!ALLOWED_CURRENCIES.has(norm)) throw new HttpError(400, 'Invalid currency');
    target = norm;
  }
  const snap = await getRates();
  const targetInMdl = target === 'MDL' ? 1 : target === 'USD' ? snap.usdInMdl : snap.eurInMdl;
  const round8 = (v: number) => Math.round(v * 1e8) / 1e8;
  return {
    targetCurrency: target,
    fxEur: round8(snap.eurInMdl / targetInMdl),
    fxMdl: round8(1 / targetInMdl),
    fxUsd: round8(snap.usdInMdl / targetInMdl),
  };
}

function escapeLike(raw: string): string {
  return raw.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
}

function normalizePlace(raw: string, stripMunSuffix: boolean): string {
  let s = raw.trim().slice(0, 80);
  s = s.replace(/ş/g, 'ș').replace(/ţ/g, 'ț').replace(/Ş/g, 'Ș').replace(/Ţ/g, 'Ț');
  if (stripMunSuffix) s = s.replace(/\s+mun\.?$/i, '').trim();
  return s.toLowerCase();
}

function parseWhitelistedCsv(csv: string, allowlist: Set<string>): string[] {
  const out: string[] = [];
  for (const token of csv.split(',')) {
    const t = token.trim().toLowerCase();
    if (allowlist.has(t) && !out.includes(t)) out.push(t);
  }
  return out;
}

function parseIdCsv(csv: string): number[] {
  const out: number[] = [];
  for (const token of csv.split(',')) {
    const t = token.trim();
    if (!t) continue;
    if (!/^\d+$/.test(t)) throw new HttpError(400, 'Invalid listing id');
    const id = Number(t);
    if (!Number.isSafeInteger(id) || id <= 0) throw new HttpError(400, 'Invalid listing id');
    if (!out.includes(id)) out.push(id);
    if (out.length > MAX_IDS) throw new HttpError(400, 'Too many listing ids');
  }
  return out;
}

function parseOptionalNumber(raw: string | null, name: string): number | null {
  if (raw == null || raw.trim() === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n)) throw new HttpError(400, `Invalid ${name}`);
  return n;
}

const SEARCH_STOP_WORDS = new Set([
  'str', 'strada', 'sos', 'soseaua', 'bd', 'bulevard', 'bulevardul', 'blvd',
  's', 'sat', 'satul', 'com', 'comuna', 'or', 'oras', 'orasul', 'mun', 'municipiul',
  'r', 'rn', 'rnul', 'raion', 'raionul', 'de', 'din', 'la', 'pe',
  'ul', 'ул', 'шоссе', 'ш', 'с', 'г',
]);

function foldDiacritics(raw: string): string {
  return raw
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function searchTokens(raw: string): string[] {
  const folded = foldDiacritics(raw.slice(0, MAX_Q_LENGTH))
    .replace(/[.,;:/\\()\-–—"'`]+/g, ' ')
    .trim();
  if (!folded) return [];
  const all = folded.split(/\s+/).filter(Boolean);
  const meaningful = all.filter((w) => !SEARCH_STOP_WORDS.has(w));
  const chosen = meaningful.length > 0 ? meaningful : all;
  return chosen.slice(0, 4);
}

function foldSql(expr: string): string {
  return `REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(LOWER(COALESCE(${expr}, '')),'ș','s'),'ş','s'),'Ș','s'),'Ş','s'),'ț','t'),'ţ','t'),'Ț','t'),'Ţ','t'),'ă','a'),'Ă','a'),'â','a'),'Â','a'),'î','i'),'Î','i')`;
}

async function geocodeMoldovaPlaces(query: string): Promise<Array<{
  query: string;
  label: string;
  meta: string;
  listingId: null;
  bounds: { minLon: number; minLat: number; maxLon: number; maxLat: number };
}>> {
  const q = query.trim();
  if (q.length < 3 || /^[\d.\s-]+$/.test(q)) return [];
  const cacheKey = new Request(
    `https://land-gis.internal/geocode/v1?q=${encodeURIComponent(foldDiacritics(q))}`,
    { method: 'GET' }
  );
  try {
    const cache = (caches as unknown as { default?: Cache }).default;
    if (cache) {
      const hit = await cache.match(cacheKey);
      if (hit) {
        return (await hit.json()) as Array<{
          query: string;
          label: string;
          meta: string;
          listingId: null;
          bounds: { minLon: number; minLat: number; maxLon: number; maxLat: number };
        }>;
      }
    }
    const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&countrycodes=md&limit=3&accept-language=ro&addressdetails=1&q=${encodeURIComponent(q)}`;
    const resp = await fetch(url, {
      headers: {
        'User-Agent': 'LandGISMoldova/1.0 (+https://land.chillguys.studio)',
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(2200),
    });
    if (!resp.ok) return [];
    const raw = (await resp.json()) as Array<{
      display_name?: string;
      name?: string;
      type?: string;
      addresstype?: string;
      boundingbox?: [string, string, string, string];
      address?: {
        road?: string;
        suburb?: string;
        city?: string;
        town?: string;
        village?: string;
        municipality?: string;
      };
    }>;
    const seen = new Set<string>();
    const results: Array<{
      query: string;
      label: string;
      meta: string;
      listingId: null;
      bounds: { minLon: number; minLat: number; maxLon: number; maxLat: number };
    }> = [];
    for (const r of raw) {
      if (!r.boundingbox || r.boundingbox.length !== 4) continue;
      let minLat = Number(r.boundingbox[0]);
      let maxLat = Number(r.boundingbox[1]);
      let minLon = Number(r.boundingbox[2]);
      let maxLon = Number(r.boundingbox[3]);
      if (![minLat, maxLat, minLon, maxLon].every(Number.isFinite)) continue;
      // Pad very small point/short-street bboxes so nearby parcels are visible
      if (maxLat - minLat < 0.004) {
        const mid = (minLat + maxLat) / 2;
        minLat = mid - 0.0025;
        maxLat = mid + 0.0025;
      }
      if (maxLon - minLon < 0.006) {
        const mid = (minLon + maxLon) / 2;
        minLon = mid - 0.0035;
        maxLon = mid + 0.0035;
      }
      const addr = r.address || {};
      const city = addr.city || addr.town || addr.village || addr.municipality || '';
      const primary = r.name || addr.road || (r.display_name || '').split(',')[0].trim();
      if (!primary) continue;
      const label = city && !foldDiacritics(primary).includes(foldDiacritics(city))
        ? `${primary}, ${city}`
        : primary;
      const dedupKey = foldDiacritics(label);
      if (seen.has(dedupKey)) continue;
      seen.add(dedupKey);
      const isRoad = r.addresstype === 'road' || r.type === 'residential' || r.type === 'primary' || r.type === 'secondary' || r.type === 'tertiary' || Boolean(addr.road && primary === addr.road);
      results.push({
        query: primary,
        label,
        meta: isRoad ? 'Street · Map' : 'Place · Map',
        listingId: null,
        bounds: { minLon, minLat, maxLon, maxLat },
      });
    }
    if (cache && results.length > 0) {
      await cache.put(
        cacheKey,
        new Response(JSON.stringify(results), {
          headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=86400' },
        })
      );
    }
    return results;
  } catch {
    return [];
  }
}

function normPriceExpr(fx: { fxEur: number; fxMdl: number; fxUsd: number }): string {
  return `(CASE l.currency WHEN 'EUR' THEN l.price * ${fx.fxEur} WHEN 'MDL' THEN l.price * ${fx.fxMdl} WHEN 'USD' THEN l.price * ${fx.fxUsd} ELSE NULL END)`;
}

async function buildCommonFilters(params: URLSearchParams): Promise<{
  sql: string;
  binds: unknown[];
  fx: { targetCurrency: string; fxEur: number; fxMdl: number; fxUsd: number };
}> {
  const fx = await getFxMultipliers(params.get('currency'));
  const clauses: string[] = [];
  const binds: unknown[] = [];

  const minPrice = parseOptionalNumber(params.get('minPrice'), 'minPrice');
  const maxPrice = parseOptionalNumber(params.get('maxPrice'), 'maxPrice');
  const minArea = parseOptionalNumber(params.get('minArea'), 'minArea');
  const maxArea = parseOptionalNumber(params.get('maxArea'), 'maxArea');

  if (minPrice != null && minPrice < 0) throw new HttpError(400, 'Price must be non-negative');
  if (maxPrice != null && maxPrice < 0) throw new HttpError(400, 'Price must be non-negative');
  if (minPrice != null && maxPrice != null && minPrice > maxPrice) {
    throw new HttpError(400, 'minPrice cannot exceed maxPrice');
  }
  if (minArea != null && minArea < 0) throw new HttpError(400, 'Area must be non-negative');
  if (maxArea != null && maxArea < 0) throw new HttpError(400, 'Area must be non-negative');
  if (minArea != null && maxArea != null && minArea > maxArea) {
    throw new HttpError(400, 'minArea cannot exceed maxArea');
  }

  const q = params.get('q')?.trim() || '';
  if (q) {
    const tokens = searchTokens(q);
    for (const tok of tokens) {
      const like = `%${escapeLike(tok)}%`;
      clauses.push(`(
        ${foldSql('l.locality')} LIKE ? ESCAPE '\\'
        OR ${foldSql('l.district')} LIKE ? ESCAPE '\\'
        OR ${foldSql('l.commune')} LIKE ? ESCAPE '\\'
        OR ${foldSql('l.street_name')} LIKE ? ESCAPE '\\'
        OR ${foldSql('l.title')} LIKE ? ESCAPE '\\'
        OR ${foldSql('l.description')} LIKE ? ESCAPE '\\'
        OR EXISTS (
          SELECT 1 FROM listing_parcel lp2
          WHERE lp2.listing_id = l.id AND LOWER(lp2.cadastral_code) LIKE ? ESCAPE '\\'
        )
      )`);
      binds.push(like, like, like, like, like, like, like);
    }
  }

  const district = params.get('district');
  if (district && district.trim()) {
    const dNorm = normalizePlace(district, true);
    if (dNorm) {
      clauses.push('LOWER(COALESCE(l.norm_district, \'\')) = ?');
      binds.push(dNorm);
    }
  }

  const commune = params.get('commune');
  if (commune && commune.trim()) {
    const cNorm = normalizePlace(commune, false);
    if (cNorm) {
      clauses.push('LOWER(COALESCE(l.norm_commune, \'\')) = ?');
      binds.push(cNorm);
    }
  }

  const terrainTypes = params.get('terrainTypes');
  if (terrainTypes && terrainTypes.trim()) {
    const valid = parseWhitelistedCsv(terrainTypes, ALLOWED_TERRAIN_TYPES);
    if (!valid.length) clauses.push('1 = 0');
    else {
      clauses.push(`l.terrain_type IN (${valid.map(() => '?').join(',')})`);
      binds.push(...valid);
    }
  }

  const portals = params.get('portals');
  const portal = params.get('portal');
  if (portals && portals.trim()) {
    const valid = parseWhitelistedCsv(portals, ALLOWED_PORTALS);
    if (!valid.length) clauses.push('1 = 0');
    else {
      clauses.push(`l.portal IN (${valid.map(() => '?').join(',')})`);
      binds.push(...valid);
    }
  } else if (portal && portal.trim()) {
    const p = portal.trim().toLowerCase();
    if (!ALLOWED_PORTALS.has(p)) clauses.push('1 = 0');
    else {
      clauses.push('l.portal = ?');
      binds.push(p);
    }
  }

  const priceExpr = normPriceExpr(fx);
  if (minPrice != null) {
    clauses.push(`${priceExpr} >= ?`);
    binds.push(minPrice);
  }
  if (maxPrice != null) {
    clauses.push(`${priceExpr} <= ?`);
    binds.push(maxPrice);
  }
  if (minArea != null) {
    clauses.push('l.area_m2 >= ?');
    binds.push(minArea);
  }
  if (maxArea != null) {
    clauses.push('l.area_m2 <= ?');
    binds.push(maxArea);
  }

  const locationKinds = params.get('locationKinds');
  const locationKind = params.get('locationKind');
  if (locationKinds && locationKinds.trim()) {
    const valid = parseWhitelistedCsv(locationKinds, ALLOWED_KINDS);
    if (!valid.length) clauses.push('1 = 0');
    else {
      clauses.push(`l.location_kind IN (${valid.map(() => '?').join(',')})`);
      binds.push(...valid);
    }
  } else if (locationKind && locationKind.trim()) {
    const k = locationKind.trim().toLowerCase();
    if (!ALLOWED_KINDS.has(k)) clauses.push('1 = 0');
    else {
      clauses.push('l.location_kind = ?');
      binds.push(k);
    }
  }

  if (params.get('dropsOnly') === 'true') {
    clauses.push('l.has_price_drop = 1');
  }
  if (params.get('dupsOnly') === 'true') {
    clauses.push('l.duplicate_group_id IS NOT NULL');
  }

  const ids = params.get('ids');
  if (ids && ids.trim()) {
    const valid = parseIdCsv(ids);
    if (!valid.length) clauses.push('1 = 0');
    else {
      clauses.push(`l.id IN (${valid.map(() => '?').join(',')})`);
      binds.push(...valid);
    }
  }

  return {
    sql: clauses.length ? ' AND ' + clauses.join(' AND ') : '',
    binds,
    fx,
  };
}

function validateBbox(params: URLSearchParams, required: boolean): {
  minLon: number;
  minLat: number;
  maxLon: number;
  maxLat: number;
} | null {
  const hasAny =
    params.has('minLon') || params.has('minLat') || params.has('maxLon') || params.has('maxLat');
  if (!hasAny && !required) return null;
  const minLon = Number(params.get('minLon'));
  const minLat = Number(params.get('minLat'));
  const maxLon = Number(params.get('maxLon'));
  const maxLat = Number(params.get('maxLat'));
  if (
    !Number.isFinite(minLon) ||
    !Number.isFinite(minLat) ||
    !Number.isFinite(maxLon) ||
    !Number.isFinite(maxLat) ||
    minLon >= maxLon ||
    minLat >= maxLat ||
    minLon < -180 ||
    maxLon > 180 ||
    minLat < -90 ||
    maxLat > 90
  ) {
    throw new HttpError(400, 'Invalid bounding box');
  }
  return { minLon, minLat, maxLon, maxLat };
}

function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371.0;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function fmtPriceMeta(price: unknown, currency: unknown): string {
  if (typeof price !== 'number' || !Number.isFinite(price) || !currency) return '';
  return `${Math.round(price).toLocaleString('en-US')} ${currency}`;
}

export async function handleD1Api(
  pathname: string,
  params: URLSearchParams,
  db: D1Database
): Promise<{ status: number; body: unknown }> {
  try {
    if (pathname === '/api/health') {
      const m = await db
        .prepare('SELECT listings, active_listings, parcels FROM meta_counts WHERE id = 1')
        .first<{ listings?: number; active_listings?: number; parcels?: number }>();
      return {
        status: 200,
        body: {
          status: 'ok',
          listings: Number(m?.listings ?? 0),
          active_listings: Number(m?.active_listings ?? 0),
          parcels: Number(m?.parcels ?? 0),
        },
      };
    }

    if (pathname === '/api/rates') {
      const snap = await getRates();
      return {
        status: 200,
        body: {
          source: snap.source,
          date: snap.date,
          mdl_per_unit: { EUR: snap.eurInMdl, MDL: 1, USD: snap.usdInMdl },
        },
      };
    }

    if (pathname === '/api/listings/facets') {
      const [districtsRes, communesRes, terrainsRes] = await db.batch([
        db.prepare(`
          SELECT norm_district AS name, COUNT(*) AS count
          FROM listing
          WHERE active = 1 AND norm_district IS NOT NULL AND norm_district <> ''
          GROUP BY norm_district
          ORDER BY count DESC, name ASC
        `),
        db.prepare(`
          SELECT norm_commune AS name, COALESCE(norm_district, '') AS district, COUNT(*) AS count
          FROM listing
          WHERE active = 1 AND norm_commune IS NOT NULL AND norm_commune <> ''
          GROUP BY norm_commune, norm_district
          ORDER BY count DESC, name ASC
          LIMIT 250
        `),
        db.prepare(`
          SELECT terrain_type AS key, COUNT(*) AS count
          FROM listing
          WHERE active = 1 AND terrain_type IS NOT NULL
          GROUP BY terrain_type
          ORDER BY count DESC
        `),
      ]);
      return {
        status: 200,
        body: {
          districts: districtsRes.results,
          communes: communesRes.results,
          terrain_types: terrainsRes.results,
        },
      };
    }

    if (pathname === '/api/listings/suggest') {
      const trimmed = (params.get('q') || '').trim().slice(0, MAX_Q_LENGTH);
      const items: Array<{ query: unknown; label: unknown; meta: unknown; listingId: number | null }> = [];
      if (!trimmed) {
        const res = await db
          .prepare(`
            SELECT commune AS query,
                   commune || CASE WHEN district IS NOT NULL AND district <> '' THEN ', ' || district ELSE '' END AS label,
                   COUNT(*) || ' listings' AS meta
            FROM listing
            WHERE active = 1 AND commune IS NOT NULL AND commune <> ''
            GROUP BY commune, district
            ORDER BY COUNT(*) DESC
            LIMIT 6
          `)
          .all();
        for (const r of res.results) {
          items.push({ query: r.query, label: r.label, meta: r.meta, listingId: null });
        }
        return { status: 200, body: { items } };
      }

      const tokens = searchTokens(trimmed);
      const primaryTok = tokens[0] || foldDiacritics(trimmed);
      const esc = escapeLike(primaryTok);
      const qLike = `%${esc}%`;
      const qPrefix = `${esc}%`;
      const rawEsc = escapeLike(trimmed.toLowerCase());
      const rawLike = `%${rawEsc}%`;

      // Run D1 suggestions and Moldova OSM street/place geocoder in parallel
      const geoPromise = geocodeMoldovaPlaces(trimmed);

      const placeWhere = tokens
        .map(() => `(${foldSql('commune')} LIKE ? ESCAPE '\\' OR ${foldSql('district')} LIKE ? ESCAPE '\\')`)
        .join(' AND ');
      const placeBinds = tokens.flatMap((t) => {
        const l = `%${escapeLike(t)}%`;
        return [l, l];
      });

      const places = await db
        .prepare(`
          SELECT commune AS query,
                 commune || CASE WHEN district IS NOT NULL AND district <> '' THEN ', ' || district ELSE '' END AS label,
                 COUNT(*) || ' listings' AS meta
          FROM listing
          WHERE active = 1 AND commune IS NOT NULL AND commune <> ''
            AND ${placeWhere}
          GROUP BY commune, district
          ORDER BY (CASE WHEN ${foldSql('commune')} LIKE ? ESCAPE '\\' THEN 0 ELSE 1 END), COUNT(*) DESC
          LIMIT 3
        `)
        .bind(...placeBinds, qPrefix)
        .all();
      for (const r of places.results) {
        items.push({ query: r.query, label: r.label, meta: r.meta, listingId: null });
      }

      // Add map street/place jumps (e.g. "Șoseaua Muncești, Chișinău") right below communes
      const geoItems = await geoPromise;
      const existingLabels = new Set(items.map((it) => foldDiacritics(String(it.query || ''))));
      for (const g of geoItems) {
        if (existingLabels.has(foldDiacritics(g.query))) continue;
        items.push(g);
      }

      let rem = Math.max(0, 7 - items.length);
      if (rem > 0) {
        const exact = await db
          .prepare(`
            SELECT lp.cadastral_code AS query,
                   COALESCE(NULLIF(l.commune, ''), l.locality, 'Plot') || ' · ' || lp.cadastral_code AS label,
                   l.price, l.currency, l.area_original, l.id AS listing_id
            FROM listing_parcel lp
            JOIN listing l ON l.id = lp.listing_id
            WHERE l.active = 1 AND LOWER(lp.cadastral_code) LIKE ? ESCAPE '\\'
            ORDER BY l.last_seen_at DESC
            LIMIT ?
          `)
          .bind(rawLike, rem)
          .all();
        for (const r of exact.results) {
          items.push({
            query: r.query,
            label: r.label,
            meta: fmtPriceMeta(r.price, r.currency) || (r.area_original ?? ''),
            listingId: Number(r.listing_id),
          });
        }
      }

      rem = Math.max(0, 7 - items.length);
      if (rem > 0) {
        const titleWhere = tokens
          .map(() => `(${foldSql('locality')} LIKE ? ESCAPE '\\' OR ${foldSql('street_name')} LIKE ? ESCAPE '\\' OR ${foldSql('title')} LIKE ? ESCAPE '\\' OR ${foldSql('description')} LIKE ? ESCAPE '\\')`)
          .join(' AND ');
        const titleBinds = tokens.flatMap((t) => {
          const l = `%${escapeLike(t)}%`;
          return [l, l, l, l];
        });
        const titles = await db
          .prepare(`
            SELECT COALESCE(NULLIF(locality, ''), title) AS query,
                   COALESCE(NULLIF(locality, ''), title) AS label,
                   COALESCE(area_original, '') AS meta,
                   id AS listing_id
            FROM listing
            WHERE active = 1
              AND ${titleWhere}
            ORDER BY last_seen_at DESC
            LIMIT ?
          `)
          .bind(...titleBinds, rem)
          .all();
        for (const r of titles.results) {
          items.push({
            query: r.query,
            label: r.label,
            meta: r.meta,
            listingId: Number(r.listing_id),
          });
        }
      }

      return { status: 200, body: { items } };
    }

    if (pathname === '/api/listings') {
      const page = Number(params.get('page') || '0');
      const size = Math.min(Math.max(Number(params.get('size') || '50'), 1), 100);
      if (!Number.isInteger(page) || page < 0 || page > 200) {
        throw new HttpError(400, 'Invalid page');
      }
      const offset = page * size;
      const { sql: commonSql, binds: commonBinds, fx } = await buildCommonFilters(params);
      const bbox = validateBbox(params, false);
      let bboxSql = '';
      const bboxBinds: unknown[] = [];
      if (bbox) {
        bboxSql = ' AND l.lat IS NOT NULL AND l.lon IS NOT NULL AND l.lat BETWEEN ? AND ? AND l.lon BETWEEN ? AND ?';
        bboxBinds.push(bbox.minLat, bbox.maxLat, bbox.minLon, bbox.maxLon);
      }

      const collapseDups = !params.get('ids')?.trim();
      const primarySql = collapseDups ? ' AND l.is_primary = 1' : '';
      const whereSql = `WHERE l.active = 1${primarySql}${commonSql}${bboxSql}`;
      const allBinds = [...commonBinds, ...bboxBinds];

      const priceExpr = normPriceExpr(fx);
      const sort = params.get('sort') || 'newest';
      let orderBy = 'l.last_seen_at DESC, l.id DESC';
      if (sort === 'price_asc') orderBy = `${priceExpr} ASC NULLS LAST, l.last_seen_at DESC, l.id DESC`;
      else if (sort === 'price_desc') orderBy = `${priceExpr} DESC NULLS LAST, l.last_seen_at DESC, l.id DESC`;
      else if (sort === 'area_desc') orderBy = 'l.area_m2 DESC NULLS LAST, l.last_seen_at DESC, l.id DESC';
      else if (sort === 'ppm_asc') {
        orderBy = `(CASE WHEN l.area_m2 > 0 THEN ${priceExpr} / l.area_m2 ELSE NULL END) ASC NULLS LAST, l.last_seen_at DESC, l.id DESC`;
      }

      const isUnfiltered = collapseDups && !commonSql && !bboxSql;
      const countStmt = isUnfiltered
        ? db.prepare('SELECT active_listings AS cnt FROM meta_counts WHERE id = 1')
        : db.prepare(`SELECT COUNT(*) AS cnt FROM listing l ${whereSql}`).bind(...allBinds);

      const listSql = `
        SELECT l.id, l.portal, l.external_id, l.url, l.title,
               l.area_m2, l.area_original, l.price, l.currency,
               ROUND(${priceExpr}, 0) AS normalized_price,
               ? AS normalized_currency,
               l.terrain_type,
               l.location_kind, l.approx_radius_m, l.locality, l.district, l.commune,
               l.thumbnail_url, l.first_seen_at, l.last_seen_at, l.active,
               l.lat, l.lon,
               l.cadastral_code, l.land_use, l.parcel_area_m2, l.sale_type, l.parcel_geojson,
               l.duplicate_group_id, l.group_size, l.group_portals, l.initial_price
        FROM listing l
        ${whereSql}
        ORDER BY ${orderBy}
        LIMIT ? OFFSET ?
      `;
      const listStmt = db.prepare(listSql).bind(fx.targetCurrency, ...allBinds, size, offset);

      const [countRes, listRes] = await db.batch([countStmt, listStmt]);
      const total = Number((countRes.results[0] as { cnt?: number } | undefined)?.cnt ?? 0);
      const items = listRes.results.map((r) => ({ ...r, active: Boolean(r.active) }));
      return { status: 200, body: { total, page, size, items } };
    }

    const detailMatch = /^\/api\/listings\/(\d+)$/.exec(pathname);
    if (detailMatch) {
      const id = Number(detailMatch[1]);
      if (!Number.isSafeInteger(id) || id <= 0) throw new HttpError(400, 'Invalid listing id');
      const row = await db
        .prepare(`
          SELECT id, portal, external_id, url, title, description,
                 photos_json, area_m2, area_original,
                 price, currency, terrain_type, location_kind, approx_radius_m,
                 locality, district, commune,
                 first_seen_at, last_seen_at, active,
                 lat, lon, duplicate_group_id, duplicate_reason
          FROM listing
          WHERE id = ?
        `)
        .bind(id)
        .first<Record<string, unknown>>();
      if (!row) throw new HttpError(404, 'Listing not found');

      const gid = row.duplicate_group_id as number | null;
      const stmts: D1PreparedStatement[] = [
        db
          .prepare('SELECT changed_at, field, old_value, new_value FROM listing_change WHERE listing_id = ? ORDER BY changed_at DESC')
          .bind(id),
        db
          .prepare(`
            SELECT cadastral_code, method, sale_type, finder_version, matched_at,
                   area_m2, land_use, snapshot_date, geojson
            FROM listing_parcel
            WHERE listing_id = ?
          `)
          .bind(id),
        db.prepare('SELECT synced_at FROM meta_counts WHERE id = 1'),
      ];
      if (gid != null) {
        stmts.push(
          db
            .prepare(`
              SELECT id, portal, url, title, price, currency, area_m2, active, last_seen_at
              FROM listing
              WHERE duplicate_group_id = ?
              ORDER BY active DESC, last_seen_at DESC
            `)
            .bind(gid)
        );
      }

      const lat = typeof row.lat === 'number' ? row.lat : null;
      const lon = typeof row.lon === 'number' ? row.lon : null;
      const hasCoords = lat != null && lon != null;
      if (hasCoords) {
        stmts.push(
          db
            .prepare(`
              SELECT id, locality, district, commune, price, currency,
                     area_m2, area_original, location_kind, approx_radius_m,
                     thumbnail_url, lat, lon, parcel_geojson
              FROM listing
              WHERE active = 1 AND id <> ?
                AND (? IS NULL OR duplicate_group_id IS NULL OR duplicate_group_id <> ?)
                AND lat IS NOT NULL AND lon IS NOT NULL
                AND lat BETWEEN ? AND ?
                AND lon BETWEEN ? AND ?
              LIMIT 120
            `)
            .bind(id, gid, gid, lat - 0.25, lat + 0.25, lon - 0.35, lon + 0.35)
        );
      }

      const batchRes = await db.batch(stmts);
      const changes = batchRes[0].results;
      const parcels = batchRes[1].results;
      const syncedAt = String((batchRes[2].results[0] as { synced_at?: string } | undefined)?.synced_at || '');
      const effectiveLastSeen = (cur: unknown, isActive: boolean) => {
        const s = String(cur || '');
        if (isActive && syncedAt && syncedAt > s) return syncedAt;
        return s;
      };
      let idx = 3;
      const duplicates =
        gid != null
          ? batchRes[idx++].results.map((d) => {
              const isAct = Boolean(d.active);
              return { ...d, active: isAct, last_seen_at: effectiveLastSeen(d.last_seen_at, isAct) };
            })
          : [];
      let nearby: Record<string, unknown>[] = [];
      if (hasCoords) {
        const candidates = batchRes[idx].results;
        nearby = candidates
          .map((c) => {
            const dKm = haversineKm(lat!, lon!, Number(c.lat), Number(c.lon));
            return { ...c, distance_km: Math.round(dKm * 100) / 100, _d: dKm };
          })
          .filter((c) => c._d <= 25)
          .sort((a, b) => a._d - b._d)
          .slice(0, 3)
          .map(({ _d, ...rest }) => rest);
      }

      const isActive = Boolean(row.active);
      return {
        status: 200,
        body: {
          ...row,
          active: isActive,
          last_seen_at: effectiveLastSeen(row.last_seen_at, isActive),
          changes,
          parcels,
          duplicates,
          nearby,
        },
      };
    }

    if (pathname === '/api/map') {
      const bbox = validateBbox(params, true)!;
      const zoom = Number(params.get('zoom') || '10');
      if (!Number.isFinite(zoom)) throw new HttpError(400, 'Invalid zoom');
      if (zoom >= 13 && (bbox.maxLon - bbox.minLon > 0.5 || bbox.maxLat - bbox.minLat > 0.5)) {
        throw new HttpError(400, 'Bounding box too large for detailed zoom');
      }

      const { sql: commonSql, binds: commonBinds, fx } = await buildCommonFilters(params);

      if (zoom < 13) {
        const cellDeg = zoom <= 8 ? 0.15 : zoom <= 10 ? 0.05 : 0.015;
        const res = await db
          .prepare(`
            SELECT COUNT(*) AS count,
                   AVG(l.lat) AS lat,
                   AVG(l.lon) AS lon
            FROM listing l
            WHERE l.active = 1
              AND l.is_primary = 1
              ${commonSql}
              AND l.lat IS NOT NULL AND l.lon IS NOT NULL
              AND l.lat BETWEEN ? AND ?
              AND l.lon BETWEEN ? AND ?
            GROUP BY CAST(FLOOR(l.lat / ?) AS INTEGER), CAST(FLOOR(l.lon / ?) AS INTEGER)
          `)
          .bind(...commonBinds, bbox.minLat, bbox.maxLat, bbox.minLon, bbox.maxLon, cellDeg, cellDeg)
          .all();
        return { status: 200, body: { mode: 'clusters', clusters: res.results } };
      }

      const priceExpr = normPriceExpr(fx);
      const res = await db
        .prepare(`
          SELECT l.id, l.portal, l.title, l.price, l.currency,
                 ROUND(${priceExpr}, 0) AS normalized_price,
                 ? AS normalized_currency,
                 l.area_m2, l.area_original,
                 l.locality, l.district, l.commune,
                 l.thumbnail_url, l.location_kind, l.approx_radius_m,
                 l.duplicate_group_id, l.group_size,
                 COALESCE(lp.cadastral_code, l.cadastral_code) AS cadastral_code,
                 COALESCE(lp.sale_type, l.sale_type) AS sale_type,
                 COALESCE(lp.centroid_lat, l.lat) AS lat,
                 COALESCE(lp.centroid_lon, l.lon) AS lon,
                 COALESCE(lp.geojson, l.parcel_geojson) AS geojson
          FROM listing l
          LEFT JOIN listing_parcel lp ON lp.listing_id = l.id
          WHERE l.active = 1
            AND l.is_primary = 1
            ${commonSql}
            AND l.lat IS NOT NULL AND l.lon IS NOT NULL
            AND l.lat BETWEEN ? AND ?
            AND l.lon BETWEEN ? AND ?
          ORDER BY CASE WHEN l.location_kind IN ('exact_parcel', 'portion') THEN 0 ELSE 1 END ASC, l.last_seen_at DESC
          LIMIT 500
        `)
        .bind(fx.targetCurrency, ...commonBinds, bbox.minLat, bbox.maxLat, bbox.minLon, bbox.maxLon)
        .all();

      // For approximate pins without a parcel polygon, build Point GeoJSON just like ST_AsGeoJSON(pin_geom)
      const features = res.results.map((r) => {
        if (!r.geojson && typeof r.lat === 'number' && typeof r.lon === 'number') {
          return {
            ...r,
            geojson: JSON.stringify({ type: 'Point', coordinates: [r.lon, r.lat] }),
          };
        }
        return r;
      });
      return { status: 200, body: { mode: 'features', features } };
    }

    if (pathname === '/api/map/bounds') {
      const { sql: commonSql, binds: commonBinds } = await buildCommonFilters(params);
      const row = await db
        .prepare(`
          SELECT COUNT(*) AS count,
                 MIN(l.lon) AS min_lon,
                 MIN(l.lat) AS min_lat,
                 MAX(l.lon) AS max_lon,
                 MAX(l.lat) AS max_lat
          FROM listing l
          WHERE l.active = 1
            ${commonSql}
            AND l.lat IS NOT NULL AND l.lon IS NOT NULL
        `)
        .bind(...commonBinds)
        .first<{ count: number; min_lon: number | null; min_lat: number | null; max_lon: number | null; max_lat: number | null }>();
      return {
        status: 200,
        body: {
          count: row?.count ?? 0,
          minLon: row?.min_lon ?? null,
          minLat: row?.min_lat ?? null,
          maxLon: row?.max_lon ?? null,
          maxLat: row?.max_lat ?? null,
        },
      };
    }

    throw new HttpError(404, 'Not found');
  } catch (err) {
    if (err instanceof HttpError) {
      return { status: err.status, body: { error: err.message } };
    }
    throw err;
  }
}

export async function handleD1Sync(
  body: Record<string, unknown>,
  db: D1Database
): Promise<Record<string, unknown>> {
  const action = String(body.action || '');

  if (action === 'get_state') {
    const [listingsRes, parcelsRes, changesRes] = await db.batch([
      db.prepare(`
        SELECT id, price, currency, initial_price, has_price_drop,
               location_kind, cadastral_code, duplicate_group_id, group_size,
               active, last_seen_at, lat, lon, terrain_type, street_name, is_primary
        FROM listing
      `),
      db.prepare('SELECT listing_id, cadastral_code, sale_type, method FROM listing_parcel'),
      db.prepare('SELECT COALESCE(MAX(id), 0) AS max_id, COUNT(*) AS cnt FROM listing_change'),
    ]);
    const ch = (changesRes.results[0] as { max_id?: number; cnt?: number } | undefined) || {};
    return {
      ok: true,
      action,
      listings: listingsRes.results,
      parcels: parcelsRes.results,
      max_change_id: Number(ch.max_id ?? 0),
      change_count: Number(ch.cnt ?? 0),
    };
  }

  const sumRowsWritten = (results: Array<{ meta?: Record<string, unknown> }>): number =>
    results.reduce((acc, r) => acc + Number(r.meta?.rows_written ?? 0), 0);

  if (action === 'delete_listings') {
    const ids = Array.isArray(body.ids) ? (body.ids as number[]).filter((n) => Number.isInteger(n) && n > 0) : [];
    if (!ids.length) return { ok: true, action, count: 0, rows_written: 0 };
    const stmts: D1PreparedStatement[] = [];
    for (const id of ids) {
      stmts.push(db.prepare('DELETE FROM listing_parcel WHERE listing_id = ?').bind(id));
      stmts.push(db.prepare('DELETE FROM listing_change WHERE listing_id = ?').bind(id));
      stmts.push(db.prepare('DELETE FROM listing WHERE id = ?').bind(id));
    }
    const batchRes = await db.batch(stmts);
    return { ok: true, action, count: ids.length, rows_written: sumRowsWritten(batchRes) };
  }

  if (action === 'delete_parcels') {
    const keys = Array.isArray(body.keys) ? (body.keys as Array<[number, string]>) : [];
    if (!keys.length) return { ok: true, action, count: 0, rows_written: 0 };
    const stmts = keys.map(([lid, code]) =>
      db.prepare('DELETE FROM listing_parcel WHERE listing_id = ? AND cadastral_code = ?').bind(lid, code)
    );
    const batchRes = await db.batch(stmts);
    return { ok: true, action, count: keys.length, rows_written: sumRowsWritten(batchRes) };
  }

  if (action === 'clear_all') {
    const batchRes = await db.batch([
      db.prepare('DELETE FROM listing_parcel'),
      db.prepare('DELETE FROM listing_change'),
      db.prepare('DELETE FROM listing'),
    ]);
    return { ok: true, action, count: 0, rows_written: sumRowsWritten(batchRes) };
  }

  if (action === 'upsert_listings') {
    const rows = Array.isArray(body.rows) ? (body.rows as Record<string, unknown>[]) : [];
    if (!rows.length) return { ok: true, action, count: 0, rows_written: 0 };
    const sql = `
      INSERT INTO listing (
        id, portal, external_id, url, title, description, photos_json, thumbnail_url,
        area_m2, area_original, price, currency, initial_price, has_price_drop,
        terrain_type, location_kind, approx_radius_m, locality, district, commune,
        norm_district, norm_commune, street_name, is_primary, first_seen_at, last_seen_at, active,
        lat, lon, cadastral_code, land_use, parcel_area_m2, sale_type, parcel_geojson,
        duplicate_group_id, duplicate_reason, group_size, group_portals
      ) VALUES (
        ?, ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?
      )
      ON CONFLICT(id) DO UPDATE SET
        portal = excluded.portal,
        external_id = excluded.external_id,
        url = excluded.url,
        title = excluded.title,
        description = excluded.description,
        photos_json = excluded.photos_json,
        thumbnail_url = excluded.thumbnail_url,
        area_m2 = excluded.area_m2,
        area_original = excluded.area_original,
        price = excluded.price,
        currency = excluded.currency,
        initial_price = excluded.initial_price,
        has_price_drop = excluded.has_price_drop,
        terrain_type = excluded.terrain_type,
        location_kind = excluded.location_kind,
        approx_radius_m = excluded.approx_radius_m,
        locality = excluded.locality,
        district = excluded.district,
        commune = excluded.commune,
        norm_district = excluded.norm_district,
        norm_commune = excluded.norm_commune,
        street_name = excluded.street_name,
        is_primary = excluded.is_primary,
        first_seen_at = excluded.first_seen_at,
        last_seen_at = excluded.last_seen_at,
        active = excluded.active,
        lat = excluded.lat,
        lon = excluded.lon,
        cadastral_code = excluded.cadastral_code,
        land_use = excluded.land_use,
        parcel_area_m2 = excluded.parcel_area_m2,
        sale_type = excluded.sale_type,
        parcel_geojson = excluded.parcel_geojson,
        duplicate_group_id = excluded.duplicate_group_id,
        duplicate_reason = excluded.duplicate_reason,
        group_size = excluded.group_size,
        group_portals = excluded.group_portals
    `;
    const stmts = rows.map((r) =>
      db.prepare(sql).bind(
        r.id, r.portal, r.external_id, r.url, r.title ?? null, r.description ?? null,
        r.photos_json ?? '[]', r.thumbnail_url ?? null,
        r.area_m2 ?? null, r.area_original ?? null, r.price ?? null, r.currency ?? null,
        r.initial_price ?? null, r.has_price_drop ? 1 : 0,
        r.terrain_type ?? null, r.location_kind ?? 'approximate', r.approx_radius_m ?? null,
        r.locality ?? null, r.district ?? null, r.commune ?? null,
        r.norm_district ?? null, r.norm_commune ?? null, r.street_name ?? null,
        r.is_primary === undefined ? 1 : (r.is_primary ? 1 : 0),
        r.first_seen_at, r.last_seen_at, r.active ? 1 : 0,
        r.lat ?? null, r.lon ?? null, r.cadastral_code ?? null, r.land_use ?? null,
        r.parcel_area_m2 ?? null, r.sale_type ?? null, r.parcel_geojson ?? null,
        r.duplicate_group_id ?? null, r.duplicate_reason ?? null,
        r.group_size ?? 1, r.group_portals ?? null
      )
    );
    const batchRes = await db.batch(stmts);
    return { ok: true, action, count: rows.length, rows_written: sumRowsWritten(batchRes) };
  }

  if (action === 'upsert_parcels') {
    const rows = Array.isArray(body.rows) ? (body.rows as Record<string, unknown>[]) : [];
    if (!rows.length) return { ok: true, action, count: 0, rows_written: 0 };
    const sql = `
      INSERT INTO listing_parcel (
        listing_id, cadastral_code, method, sale_type, finder_version, matched_at,
        area_m2, land_use, snapshot_date, geojson, centroid_lat, centroid_lon
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(listing_id, cadastral_code) DO UPDATE SET
        method = excluded.method,
        sale_type = excluded.sale_type,
        finder_version = excluded.finder_version,
        matched_at = excluded.matched_at,
        area_m2 = excluded.area_m2,
        land_use = excluded.land_use,
        snapshot_date = excluded.snapshot_date,
        geojson = excluded.geojson,
        centroid_lat = excluded.centroid_lat,
        centroid_lon = excluded.centroid_lon
    `;
    const stmts = rows.map((r) =>
      db.prepare(sql).bind(
        r.listing_id, r.cadastral_code, r.method ?? null, r.sale_type ?? null,
        r.finder_version ?? null, r.matched_at ?? null,
        r.area_m2 ?? null, r.land_use ?? null, r.snapshot_date ?? null,
        r.geojson ?? null, r.centroid_lat ?? null, r.centroid_lon ?? null
      )
    );
    const batchRes = await db.batch(stmts);
    return { ok: true, action, count: rows.length, rows_written: sumRowsWritten(batchRes) };
  }

  if (action === 'upsert_changes') {
    const rows = Array.isArray(body.rows) ? (body.rows as Record<string, unknown>[]) : [];
    if (!rows.length) return { ok: true, action, count: 0, rows_written: 0 };
    const sql = `
      INSERT INTO listing_change (id, listing_id, changed_at, field, old_value, new_value)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO NOTHING
    `;
    const stmts = rows.map((r) =>
      db.prepare(sql).bind(r.id, r.listing_id, r.changed_at, r.field, r.old_value ?? null, r.new_value ?? null)
    );
    const batchRes = await db.batch(stmts);
    return { ok: true, action, count: rows.length, rows_written: sumRowsWritten(batchRes) };
  }

  if (action === 'set_meta') {
    const res = await db
      .prepare(`
        INSERT INTO meta_counts (id, listings, active_listings, parcels, synced_at)
        VALUES (1, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          listings = excluded.listings,
          active_listings = excluded.active_listings,
          parcels = excluded.parcels,
          synced_at = excluded.synced_at
      `)
      .bind(
        Number(body.listings || 0),
        Number(body.active_listings || 0),
        Number(body.parcels || 0),
        String(body.synced_at || new Date().toISOString())
      )
      .run();
    return { ok: true, action, count: 1, rows_written: Number(res.meta?.rows_written ?? 0) };
  }

  throw new HttpError(400, `Unknown sync action: ${action}`);
}
