import { dailyReset } from './availability';
import { handleD1Api, handleD1Sync, type D1Database } from './d1Api';

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
}

declare const caches: { default: Cache };

interface Env {
  ASSETS: { fetch(req: Request): Promise<Response> };
  DB: D1Database;
  DOMAIN_TOKEN: string;
  TURNSTILE_SECRET: string;
  SESSION_SIGNING_KEY: string;
  CACHE_PURGE_TOKEN: string;
  PUBLIC_ORIGIN: string;
  TURNSTILE_HOSTNAMES: string;
  TURNSTILE_ACTION?: string;
  CACHE_TTL_SECONDS?: string;
  MAINTENANCE?: string;
}

const COOKIE_NAME = '__Host-landgis';
const SESSION_TTL_SEC = 900; // 15 minutes (IP + User-Agent bound)
const VERSION_CACHE_PATH = '/__internal/cache-version';
const SESSION_RATE_WINDOW_MS = 60_000;
const SESSION_RATE_LIMIT = 20;
const API_HOUR_WINDOW_MS = 3_600_000;
const API_HOUR_LIMIT = 1200;
const DETAIL_HOUR_LIMIT = 150;

const ALLOWED_QUERY_PARAMS = new Set([
  'q',
  'district',
  'commune',
  'terrainTypes',
  'currency',
  'minPrice',
  'maxPrice',
  'minArea',
  'maxArea',
  'locationKinds',
  'locationKind',
  'portals',
  'portal',
  'dropsOnly',
  'dupsOnly',
  'ids',
  'sort',
  'page',
  'size',
  'minLon',
  'minLat',
  'maxLon',
  'maxLat',
  'zoom',
]);

const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'geolocation=(), microphone=(), camera=()',
};

const sessionBuckets = new Map<string, { start: number; count: number }>();
const apiHourBuckets = new Map<string, { start: number; count: number }>();
const detailHourBuckets = new Map<string, { start: number; count: number }>();
const textEncoder = new TextEncoder();

function retryInSeconds(
  map: Map<string, { start: number; count: number }>,
  key: string,
  windowMs: number,
  limit: number
): number {
  const now = Date.now();
  const k = key || 'unknown';
  if (map.size > 5000) {
    for (const [mk, mv] of map) {
      if (now - mv.start >= windowMs) map.delete(mk);
    }
  }
  const existing = map.get(k);
  if (!existing || now - existing.start >= windowMs) {
    map.set(k, { start: now, count: 1 });
    return 0;
  }
  existing.count += 1;
  return existing.count > limit ? Math.ceil((windowMs - (now - existing.start)) / 1000) : 0;
}

function rateLimited(seconds: number) {
  return jsonResponse({ code: 'RATE_LIMITED', error: 'Too many requests' }, 429, {
    'Retry-After': String(seconds),
  });
}

function withAssetHeaders(resp: Response, pathname: string): Response {
  const headers = new Headers(resp.headers);
  // A missing Vite chunk can return the SPA's HTML fallback with status 200.
  const extension = /^\/assets\/[^/]+-[\w-]{8}\.(js|css)$/.exec(pathname)?.[1];
  const mime = headers.get('Content-Type')?.split(';')[0].trim().toLowerCase();
  if (resp.status === 200 && (
    (extension === 'js' && (mime === 'text/javascript' || mime === 'application/javascript')) ||
    (extension === 'css' && mime === 'text/css')
  )) {
    headers.set('Cache-Control', 'private, max-age=31536000, immutable');
  }
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
    if (!headers.has(k)) headers.set(k, v);
  }
  return new Response(resp.body, {
    status: resp.status,
    statusText: resp.statusText,
    headers,
  });
}

function constantTimeEqual(a: string, b: string): boolean {
  const ab = textEncoder.encode(a);
  const bb = textEncoder.encode(b);
  if (ab.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ab.length; i++) {
    diff |= ab[i] ^ bb[i];
  }
  return diff === 0;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function hmacSign(secret: string, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    textEncoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, textEncoder.encode(payload));
  return toBase64Url(new Uint8Array(sig));
}

async function createSessionToken(
  secret: string,
  clientIp: string,
  userAgent: string
): Promise<string> {
  const exp = Math.floor(Date.now() / 1000) + SESSION_TTL_SEC;
  const nonceBytes = new Uint8Array(12);
  crypto.getRandomValues(nonceBytes);
  const payload = `${exp}.${toBase64Url(nonceBytes)}`;
  const sig = await hmacSign(secret, `${payload}.${clientIp}.${userAgent}`);
  return `${payload}.${sig}`;
}

async function verifySessionToken(
  secret: string,
  token: string,
  clientIp: string,
  userAgent: string
): Promise<boolean> {
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  const [expStr, nonce, sig] = parts;
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) {
    return false;
  }
  const expected = await hmacSign(secret, `${expStr}.${nonce}.${clientIp}.${userAgent}`);
  return constantTimeEqual(sig, expected);
}

function readCookie(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    if (k === name) return part.slice(idx + 1).trim();
  }
  return null;
}

function jsonResponse(body: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...SECURITY_HEADERS,
      ...extraHeaders,
    },
  });
}

async function getCacheVersion(origin: string): Promise<string> {
  const cache = caches.default;
  const key = new Request(`${origin}${VERSION_CACHE_PATH}`, { method: 'GET' });
  const hit = await cache.match(key);
  if (hit) {
    const v = (await hit.text()).trim();
    if (v) return v;
  }
  return '1';
}

async function bumpCacheVersion(origin: string): Promise<string> {
  const cache = caches.default;
  const version = String(Date.now());
  const key = new Request(`${origin}${VERSION_CACHE_PATH}`, { method: 'GET' });
  await cache.put(
    key,
    new Response(version, {
      headers: { 'Cache-Control': 'public, max-age=86400' },
    })
  );
  return version;
}

async function handleSession(request: Request, env: Env): Promise<Response> {
  if (request.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, 405);
  }

  const clientIp = request.headers.get('X-Land-Client-IP') || '';
  const wait = retryInSeconds(sessionBuckets, clientIp, SESSION_RATE_WINDOW_MS, SESSION_RATE_LIMIT);
  if (wait) return rateLimited(wait);

  let body: { 'cf-turnstile-response'?: unknown };
  try {
    body = (await request.json()) as { 'cf-turnstile-response'?: unknown };
  } catch {
    return jsonResponse({ error: 'Invalid JSON' }, 400);
  }

  const token = body['cf-turnstile-response'];
  const expectedAction = env.TURNSTILE_ACTION || 'api_session';
  const expectedHostnames = new Set(
    (env.TURNSTILE_HOSTNAMES || '')
      .split(',')
      .map((h) => h.trim())
      .filter(Boolean)
  );

  if (
    typeof token !== 'string' ||
    token.length === 0 ||
    token.length > 2048 ||
    expectedHostnames.size === 0
  ) {
    return jsonResponse({ code: 'VERIFICATION_FAILED', error: 'Forbidden' }, 403);
  }

  let verifyResult: { success?: boolean; action?: string; hostname?: string };
  try {
    const form = new URLSearchParams({
      secret: env.TURNSTILE_SECRET,
      response: token,
    });
    if (clientIp) form.set('remoteip', clientIp);

    const verifyResp = await fetch(
      'https://challenges.cloudflare.com/turnstile/v0/siteverify',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        signal: AbortSignal.timeout(10_000),
        body: form,
      }
    );
    if (!verifyResp.ok) throw new Error(`siteverify ${verifyResp.status}`);
    verifyResult = (await verifyResp.json()) as {
      success?: boolean;
      action?: string;
      hostname?: string;
    };
  } catch {
    return jsonResponse({ code: 'UNAVAILABLE' }, 503);
  }

  if (
    !verifyResult.success ||
    verifyResult.action !== expectedAction ||
    !verifyResult.hostname ||
    !expectedHostnames.has(verifyResult.hostname)
  ) {
    return jsonResponse({ code: 'VERIFICATION_FAILED', error: 'Forbidden' }, 403);
  }

  const userAgent = request.headers.get('User-Agent') || '';
  const sessionToken = await createSessionToken(env.SESSION_SIGNING_KEY, clientIp, userAgent);
  return jsonResponse({ ok: true, expiresIn: SESSION_TTL_SEC }, 200, {
    'Set-Cookie': `${COOKIE_NAME}=${sessionToken}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_TTL_SEC}`,
  });
}

async function handleCachePurge(request: Request, env: Env): Promise<Response> {
  if (request.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, 405);
  }
  const supplied = request.headers.get('X-Purge-Token') || '';
  if (!env.CACHE_PURGE_TOKEN || !constantTimeEqual(supplied, env.CACHE_PURGE_TOKEN)) {
    return jsonResponse({ error: 'Forbidden' }, 403);
  }
  const version = await bumpCacheVersion(new URL(request.url).origin);
  return jsonResponse({ ok: true, cacheVersion: version });
}

async function handleInternalSync(request: Request, env: Env): Promise<Response> {
  if (request.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, 405);
  }
  const supplied = request.headers.get('X-Purge-Token') || '';
  if (!env.CACHE_PURGE_TOKEN || !constantTimeEqual(supplied, env.CACHE_PURGE_TOKEN)) {
    return jsonResponse({ error: 'Forbidden' }, 403);
  }
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return jsonResponse({ error: 'Invalid JSON' }, 400);
  }
  try {
    const res = await handleD1Sync(body, env.DB);
    let cacheVersion: string | undefined;
    if (body.purge === true) {
      cacheVersion = await bumpCacheVersion(new URL(request.url).origin);
    }
    return jsonResponse({ ...res, ...(cacheVersion ? { cacheVersion } : {}) }, 200);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Sync failed';
    return jsonResponse({ ok: false, error: msg }, 500);
  }
}

function filterAllowedParams(searchParams: URLSearchParams): { qs: string; error?: string } {
  const clean = new URLSearchParams();
  const hasIds = searchParams.has('ids') && Boolean(searchParams.get('ids')?.trim());
  const maxSize = hasIds ? 50 : 36;
  const maxPage = 25;

  for (const [k, v] of searchParams.entries()) {
    if (!ALLOWED_QUERY_PARAMS.has(k)) continue;
    if (k === 'size') {
      const n = Number(v);
      if (!Number.isFinite(n) || n < 1) {
        return { qs: '', error: 'Invalid size' };
      }
      clean.set('size', String(Math.min(Math.floor(n), maxSize)));
      continue;
    }
    if (k === 'page') {
      const n = Number(v);
      if (!Number.isFinite(n) || n < 0 || n > maxPage) {
        return { qs: '', error: 'Pagination limit exceeded' };
      }
      clean.set('page', String(Math.floor(n)));
      continue;
    }
    clean.append(k, v);
  }
  clean.sort();
  return { qs: clean.toString() };
}

async function handleApiProxy(
  request: Request,
  env: Env,
  ctx: ExecutionContext
): Promise<Response> {
  // 1. Read-only API: allow only GET and HEAD
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return jsonResponse({ error: 'Method not allowed' }, 405, { Allow: 'GET, HEAD' });
  }

  // 2. Reject path traversal or encoded dots/slashes
  const url = new URL(request.url);
  const rawPath = url.pathname;
  if (rawPath.includes('..') || /%2e|%2f|%5c/i.test(rawPath)) {
    return jsonResponse({ error: 'Bad request' }, 400);
  }

  // 3. Require browser fetch headers + verify IP+UA-bound Turnstile session cookie BEFORE any cache lookup
  const reqWith = request.headers.get('X-Requested-With');
  const fetchSite = request.headers.get('Sec-Fetch-Site');
  if (reqWith !== 'land-gis-web' || (fetchSite && fetchSite !== 'same-origin')) {
    return jsonResponse({ error: 'Forbidden' }, 403);
  }
  const clientIp = request.headers.get('X-Land-Client-IP') || '';
  const userAgent = request.headers.get('User-Agent') || '';
  const cookieToken = readCookie(request.headers.get('Cookie'), COOKIE_NAME);
  if (
    !cookieToken ||
    !(await verifySessionToken(env.SESSION_SIGNING_KEY, cookieToken, clientIp, userAgent))
  ) {
    return jsonResponse({ code: 'SESSION_EXPIRED', error: 'Session required' }, 401);
  }

  if (env.MAINTENANCE === 'true') {
    return jsonResponse({ code: 'MAINTENANCE' }, 503);
  }

  // 4. Allowlist, clamp size/page, and sort query params to prevent cache-busting & catalog dumps
  const { qs, error: paramError } = filterAllowedParams(url.searchParams);
  if (paramError) {
    return jsonResponse({ code: 'INVALID_SEARCH', error: paramError }, 400);
  }
  const cleanPathAndQuery = `${rawPath}${qs ? `?${qs}` : ''}`;
  const isCacheableGet = request.method === 'GET';
  const ttlSec = Math.max(0, Number(env.CACHE_TTL_SECONDS || '86400') || 86400);
  const browserTtlSec = 300;
  let cacheKey: Request | null = null;

  if (isCacheableGet && ttlSec > 0) {
    const version = await getCacheVersion(url.origin);
    cacheKey = new Request(`${url.origin}/__cache/v${version}${cleanPathAndQuery}`, {
      method: 'GET',
    });
    const cached = await caches.default.match(cacheKey);
    if (cached) {
      const hitHeaders = new Headers(cached.headers);
      hitHeaders.set('X-Cache', 'HIT');
      hitHeaders.set('Cache-Control', `private, max-age=${browserTtlSec}`);
      for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
        hitHeaders.set(k, v);
      }
      return new Response(cached.body, {
        status: cached.status,
        headers: hitHeaders,
      });
    }
  }

  // 5. Per-IP anti-scraping quotas (hourly API + detail-view quota)
  const wait = retryInSeconds(apiHourBuckets, clientIp, API_HOUR_WINDOW_MS, API_HOUR_LIMIT);
  if (wait) return rateLimited(wait);
  if (/^\/api\/listings\/\d+$/.test(rawPath)) {
    const detailWait = retryInSeconds(detailHourBuckets, clientIp, API_HOUR_WINDOW_MS, DETAIL_HOUR_LIMIT);
    if (detailWait) return rateLimited(detailWait);
  }

  // 6. Query Cloudflare D1 directly at the edge
  let result: { status: number; body: unknown };
  try {
    const cleanParams = new URLSearchParams(qs);
    result = await handleD1Api(rawPath, cleanParams, env.DB);
  } catch (err) {
    console.error('D1 API error', rawPath, err);
    const reset = dailyReset(err);
    if (reset) {
      return jsonResponse({ code: 'DAILY_CAPACITY' }, 503, { 'Retry-After': new Date(reset).toUTCString() });
    }
    return jsonResponse({ code: 'UNAVAILABLE', error: 'Internal server error' }, 500);
  }

  const bodyStr = request.method === 'HEAD' ? null : JSON.stringify(result.body);
  const respHeaders = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'X-Cache': 'MISS',
    'Cache-Control':
      isCacheableGet && result.status === 200
        ? `private, max-age=${browserTtlSec}`
        : 'private, no-store',
    ...SECURITY_HEADERS,
  });

  if (isCacheableGet && ttlSec > 0 && cacheKey && result.status === 200 && bodyStr !== null) {
    const cacheHeaders = new Headers({
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': `public, max-age=${ttlSec}`,
    });
    const cacheEntry = new Response(bodyStr, {
      status: 200,
      headers: cacheHeaders,
    });
    ctx.waitUntil(caches.default.put(cacheKey, cacheEntry));
  }

  return new Response(bodyStr, {
    status: result.status,
    headers: respHeaders,
  });
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    // Only the domain Worker can attest to the visitor IP across Cloudflare zones.
    const supplied = request.headers.get('X-Land-Domain-Token') || '';
    if (!env.DOMAIN_TOKEN || !constantTimeEqual(supplied, env.DOMAIN_TOKEN) ||
        !request.headers.get('X-Land-Client-IP')) {
      return new Response('Forbidden', { status: 403, headers: { 'Cache-Control': 'no-store' } });
    }
    request = new Request(request);
    request.headers.delete('X-Land-Domain-Token');

    if (url.pathname === '/api/session') {
      return handleSession(request, env);
    }
    if (url.pathname === '/api/internal/purge-cache') {
      return handleCachePurge(request, env);
    }
    if (url.pathname === '/api/internal/sync') {
      return handleInternalSync(request, env);
    }
    if (url.pathname.startsWith('/api/')) {
      return handleApiProxy(request, env, ctx);
    }

    const assetResp = await env.ASSETS.fetch(request);
    return withAssetHeaders(assetResp, url.pathname);
  },
};
