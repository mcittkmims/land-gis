import { timedFetch, responseFailure } from './failures';
import type {
  CurrencyFilter,
  ExchangeRates,
  FilterState,
  HealthResponse,
  ListingDetail,
  ListingFacets,
  ListingsResponse,
  MapBounds,
  MapBoundsResponse,
  MapResponse,
  SuggestionItem,
} from './types';
import { ALL_KINDS, ALL_PORTALS } from './types';
import { parseNumericInput } from './format';

import { ensureSession, IS_TURNSTILE_ENABLED } from './turnstile';

export const API_BASE = import.meta.env.VITE_API_BASE_URL ?? '';
export const IS_DEMO_MODE = import.meta.env.VITE_DEMO_MODE === 'true';

let mockApiPromise: Promise<typeof import('./mockApi')> | null = null;
function loadMockApi() {
  return (mockApiPromise ??= import('./mockApi'));
}

const MAX_CACHE_ENTRIES = 80;
const responseCache = new Map<string, { expires: number; data: unknown }>();
const inflightRequests = new Map<string, Promise<unknown>>();

function readCache<T>(key: string): T | undefined {
  const hit = responseCache.get(key);
  if (!hit) return undefined;
  if (hit.expires <= Date.now()) {
    responseCache.delete(key);
    return undefined;
  }
  return hit.data as T;
}

function writeCache(key: string, data: unknown, ttlMs: number) {
  if (responseCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = responseCache.keys().next().value;
    if (oldest !== undefined) responseCache.delete(oldest);
  }
  responseCache.set(key, { expires: Date.now() + ttlMs, data });
}

export async function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  if (IS_TURNSTILE_ENABLED) {
    await ensureSession();
  }
  const headers = new Headers(init.headers);
  if (!headers.has('X-Requested-With')) {
    headers.set('X-Requested-With', 'land-gis-web');
  }
  const resp = await timedFetch(`${API_BASE}${path}`, {
    ...init,
    credentials: 'same-origin',
    headers,
  });
  if (resp.status === 401 && IS_TURNSTILE_ENABLED) {
    await ensureSession(true);
    return timedFetch(`${API_BASE}${path}`, {
      ...init,
      credentials: 'same-origin',
      headers,
    });
  }
  return resp;
}

async function getJson<T>(path: string, signal?: AbortSignal, ttlMs = 30_000): Promise<T> {
  if (ttlMs > 0) {
    const cached = readCache<T>(path);
    if (cached !== undefined) return cached;
  }
  const existing = !signal ? inflightRequests.get(path) : undefined;
  if (existing) return existing as Promise<T>;

  const req = (async () => {
    const res = await apiFetch(path, { signal });
    if (!res.ok) {
      throw await responseFailure(res, /^\/api\/listings\/\d+$/.test(path));
    }
    const data = (await res.json()) as T;
    if (ttlMs > 0) writeCache(path, data, ttlMs);
    return data;
  })();

  if (!signal) {
    inflightRequests.set(path, req);
    const clear = () => inflightRequests.delete(path);
    req.then(clear, clear);
  }
  return req;
}

export function areaToM2(raw: string, unit: FilterState['areaUnit']): number | null {
  const n = parseNumericInput(raw);
  if (n == null) return null;
  return unit === 'ari' ? n * 100 : n;
}

export function appendFilterParams(
  params: URLSearchParams,
  filters: FilterState,
  savedIds?: number[]
): boolean {
  if (filters.q.trim()) params.set('q', filters.q.trim());
  if (filters.district.trim()) params.set('district', filters.district.trim());
  if (filters.commune.trim()) params.set('commune', filters.commune.trim());
  if (filters.terrainTypes.length > 0) params.set('terrainTypes', filters.terrainTypes.join(','));
  params.set('currency', filters.currency);

  const minP = parseNumericInput(filters.minPrice);
  const maxP = parseNumericInput(filters.maxPrice);
  if (minP != null && maxP != null && minP > maxP) return false;
  if (minP != null) params.set('minPrice', String(minP));
  if (maxP != null) params.set('maxPrice', String(maxP));

  const minA = areaToM2(filters.minArea, filters.areaUnit);
  const maxA = areaToM2(filters.maxArea, filters.areaUnit);
  if (minA != null && maxA != null && minA > maxA) return false;
  if (minA != null) params.set('minArea', String(minA));
  if (maxA != null) params.set('maxArea', String(maxA));

  if (filters.kinds.length === 0) {
    return false;
  }
  if (filters.kinds.length !== ALL_KINDS.length) {
    params.set('locationKinds', filters.kinds.join(','));
  }

  if (filters.portals.length === 0) {
    return false;
  }
  if (filters.portals.length !== ALL_PORTALS.length) {
    params.set('portals', filters.portals.join(','));
  }

  if (filters.dropsOnly) params.set('dropsOnly', 'true');
  if (filters.dupsOnly) params.set('dupsOnly', 'true');

  if (filters.savedOnly) {
    if (!savedIds || savedIds.length === 0) return false;
    params.set('ids', savedIds.slice(0, 50).join(','));
  }

  return true;
}

export async function fetchHealth(signal?: AbortSignal): Promise<HealthResponse> {
  if (IS_DEMO_MODE) return (await loadMockApi()).mockFetchHealth();
  return getJson<HealthResponse>('/api/health', signal, 300_000);
}

export async function fetchRates(signal?: AbortSignal): Promise<ExchangeRates> {
  if (IS_DEMO_MODE) return (await loadMockApi()).mockFetchRates();
  return getJson<ExchangeRates>('/api/rates', signal, 300_000);
}

export async function fetchFacets(signal?: AbortSignal): Promise<ListingFacets> {
  if (IS_DEMO_MODE) return (await loadMockApi()).mockFetchFacets();
  return getJson<ListingFacets>('/api/listings/facets', signal, 300_000);
}

export async function fetchListings(
  filters: FilterState,
  opts: {
    page?: number;
    size?: number;
    savedIds?: number[];
    bounds?: MapBounds | null;
    signal?: AbortSignal;
  } = {}
): Promise<ListingsResponse> {
  if (IS_DEMO_MODE) return (await loadMockApi()).mockFetchListings(filters, opts);
  const params = new URLSearchParams();
  const page = opts.page ?? 0;
  const size = opts.size ?? 24;
  params.set('page', String(page));
  params.set('size', String(size));
  params.set('sort', filters.sort);

  if (opts.bounds) {
    params.set('minLon', opts.bounds.minLon.toFixed(5));
    params.set('minLat', opts.bounds.minLat.toFixed(5));
    params.set('maxLon', opts.bounds.maxLon.toFixed(5));
    params.set('maxLat', opts.bounds.maxLat.toFixed(5));
  }

  const ok = appendFilterParams(params, filters, opts.savedIds);
  if (!ok) {
    return { total: 0, page, size, items: [] };
  }
  return getJson<ListingsResponse>(`/api/listings?${params.toString()}`, opts.signal);
}

export async function fetchListingsByIds(
  ids: number[],
  signal?: AbortSignal,
  currency: CurrencyFilter = 'EUR'
): Promise<ListingsResponse> {
  if (IS_DEMO_MODE) return (await loadMockApi()).mockFetchListingsByIds(ids, currency);
  const clean = ids.filter((id) => Number.isInteger(id) && id > 0).slice(0, 50);
  if (clean.length === 0) {
    return { total: 0, page: 0, size: 50, items: [] };
  }
  const params = new URLSearchParams({
    ids: clean.join(','),
    size: String(clean.length),
    activeOnly: 'false',
    currency,
  });
  return getJson<ListingsResponse>(`/api/listings?${params.toString()}`, signal);
}

export async function fetchListingDetail(id: number, signal?: AbortSignal): Promise<ListingDetail> {
  if (IS_DEMO_MODE) return (await loadMockApi()).mockFetchListingDetail(id);
  return getJson<ListingDetail>(`/api/listings/${id}`, signal, 60_000);
}

export async function fetchMap(
  bounds: MapBounds,
  zoom: number,
  filters: FilterState,
  opts: { savedIds?: number[]; signal?: AbortSignal } = {}
): Promise<MapResponse> {
  if (IS_DEMO_MODE) return (await loadMockApi()).mockFetchMap(bounds, zoom, filters, opts);
  const params = new URLSearchParams({
    minLon: bounds.minLon.toFixed(5),
    minLat: bounds.minLat.toFixed(5),
    maxLon: bounds.maxLon.toFixed(5),
    maxLat: bounds.maxLat.toFixed(5),
    zoom: String(zoom),
  });
  const ok = appendFilterParams(params, filters, opts.savedIds);
  if (!ok) {
    return zoom < 13 ? { mode: 'clusters', clusters: [] } : { mode: 'features', features: [] };
  }
  return getJson<MapResponse>(`/api/map?${params.toString()}`, opts.signal);
}

export async function fetchMapBounds(
  filters: FilterState,
  opts: { savedIds?: number[]; signal?: AbortSignal } = {}
): Promise<MapBoundsResponse> {
  if (IS_DEMO_MODE) return (await loadMockApi()).mockFetchMapBounds(filters, opts);
  const params = new URLSearchParams();
  const ok = appendFilterParams(params, filters, opts.savedIds);
  if (!ok) {
    return { count: 0, minLon: null, minLat: null, maxLon: null, maxLat: null };
  }
  return getJson<MapBoundsResponse>(`/api/map/bounds?${params.toString()}`, opts.signal);
}

export async function fetchSuggestions(
  q: string,
  signal?: AbortSignal
): Promise<SuggestionItem[]> {
  if (IS_DEMO_MODE) return (await loadMockApi()).mockFetchSuggestions(q);
  const params = new URLSearchParams({ q });
  const data = await getJson<{ items: SuggestionItem[] }>(
    `/api/listings/suggest?${params.toString()}`,
    signal
  );
  return data.items ?? [];
}
