import { Failure } from './failures';
import { convertPrice, parseChangePrice, parseNumericInput } from './format';
import {
  ALL_KINDS,
  ALL_PORTALS,
  type CurrencyFilter,
  type ExchangeRates,
  type FilterState,
  type HealthResponse,
  type ListingChange,
  type ListingDetail,
  type ListingDuplicate,
  type ListingFacets,
  type ListingParcel,
  type ListingsResponse,
  type ListingSummary,
  type MapBounds,
  type MapBoundsResponse,
  type MapCluster,
  type MapFeature,
  type MapResponse,
  type NearbyListing,
  type SuggestionItem,
  type TerrainType,
} from './types';

interface RawDemoListing {
  id: number;
  portal: string;
  external_id: string;
  url: string;
  title: string | null;
  description: string | null;
  photos_json: string | null;
  thumbnail_url: string | null;
  area_m2: number | null;
  area_original: string | null;
  price: number | null;
  currency: string | null;
  terrain_type: TerrainType | null;
  location_kind: ListingSummary['location_kind'];
  approx_radius_m: number | null;
  locality: string | null;
  district: string | null;
  commune: string | null;
  first_seen_at: string;
  last_seen_at: string;
  active: boolean;
  lat: number | null;
  lon: number | null;
  duplicate_group_id: number | null;
  duplicate_reason: string | null;
  parcels: ListingParcel[];
  changes: ListingChange[];
}

interface RawDemoSnapshot {
  generated_at: string;
  rates: ExchangeRates;
  stats: { active_listings: number; parcels: number };
  listings: RawDemoListing[];
}

interface HydratedDemo {
  rates: ExchangeRates;
  stats: { active_listings: number; parcels: number };
  rawById: Map<number, RawDemoListing>;
  summaries: ListingSummary[];
  groups: Map<number, RawDemoListing[]>;
  facets: ListingFacets;
}

let cachedPromise: Promise<HydratedDemo> | null = null;

function areaToM2(raw: string, unit: FilterState['areaUnit']): number | null {
  const n = parseNumericInput(raw);
  if (n == null) return null;
  return unit === 'ari' ? n * 100 : n;
}

function norm(s: string | null | undefined): string {
  if (!s) return '';
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ş/g, 's')
    .replace(/ţ/g, 't')
    .replace(/Ş/g, 's')
    .replace(/Ţ/g, 't')
    .toLowerCase()
    .trim();
}

function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function computeInitialPrice(item: RawDemoListing): number | null {
  const priceChanges = item.changes
    .filter((c) => c.field === 'price')
    .sort((a, b) => new Date(a.changed_at).getTime() - new Date(b.changed_at).getTime());
  if (priceChanges.length > 0) {
    return parseChangePrice(priceChanges[0].old_value);
  }
  return item.price;
}

function hydrate(raw: RawDemoSnapshot): HydratedDemo {
  const rawById = new Map<number, RawDemoListing>();
  const groups = new Map<number, RawDemoListing[]>();

  for (const item of raw.listings) {
    rawById.set(item.id, item);
    if (item.duplicate_group_id != null) {
      const list = groups.get(item.duplicate_group_id) ?? [];
      list.push(item);
      groups.set(item.duplicate_group_id, list);
    }
  }

  const summaries: ListingSummary[] = raw.listings.map((item) => {
    const firstParcel = item.parcels[0] ?? null;
    const parcelAreaSum = item.parcels.reduce((acc, pr) => acc + (pr.area_m2 ?? 0), 0);
    const groupMembers =
      item.duplicate_group_id != null ? groups.get(item.duplicate_group_id) ?? [item] : [item];
    const portals = Array.from(new Set(groupMembers.map((m) => m.portal))).join(',');
    const initialPrice = computeInitialPrice(item);

    return {
      id: item.id,
      portal: item.portal,
      external_id: item.external_id,
      url: item.url,
      title: item.title,
      area_m2: item.area_m2,
      area_original: item.area_original,
      price: item.price,
      currency: item.currency,
      terrain_type: item.terrain_type,
      location_kind: item.location_kind,
      approx_radius_m: item.approx_radius_m,
      locality: item.locality,
      district: item.district,
      commune: item.commune,
      thumbnail_url: item.thumbnail_url,
      first_seen_at: item.first_seen_at,
      last_seen_at: item.last_seen_at,
      active: item.active,
      lat: item.lat,
      lon: item.lon,
      cadastral_code: firstParcel?.cadastral_code ?? null,
      land_use: firstParcel?.land_use ?? null,
      parcel_area_m2: parcelAreaSum > 0 ? parcelAreaSum : null,
      sale_type: firstParcel?.sale_type ?? null,
      parcel_geojson: firstParcel?.geojson ?? null,
      duplicate_group_id: item.duplicate_group_id,
      group_size: groupMembers.length,
      group_portals: portals,
      initial_price: initialPrice,
    };
  });

  // Compute facets
  const districtMap = new Map<string, number>();
  const communeMap = new Map<string, { name: string; district: string; count: number }>();
  const terrainMap = new Map<TerrainType, number>();

  for (const s of summaries) {
    if (s.district?.trim()) {
      const d = s.district.trim();
      districtMap.set(d, (districtMap.get(d) ?? 0) + 1);
    }
    if (s.commune?.trim()) {
      const c = s.commune.trim();
      const d = s.district?.trim() ?? '';
      const key = `${d.toLowerCase()}|${c.toLowerCase()}`;
      const existing = communeMap.get(key);
      if (existing) existing.count += 1;
      else communeMap.set(key, { name: c, district: d, count: 1 });
    }
    if (s.terrain_type) {
      terrainMap.set(s.terrain_type, (terrainMap.get(s.terrain_type) ?? 0) + 1);
    }
  }

  const facets: ListingFacets = {
    districts: [...districtMap.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
    communes: [...communeMap.values()].sort(
      (a, b) => b.count - a.count || a.name.localeCompare(b.name)
    ),
    terrain_types: [...terrainMap.entries()]
      .map(([key, count]) => ({ key, count }))
      .sort((a, b) => b.count - a.count),
  };

  return {
    rates: raw.rates,
    stats: raw.stats,
    rawById,
    summaries,
    groups,
    facets,
  };
}

function loadDemo(): Promise<HydratedDemo> {
  if (!cachedPromise) {
    cachedPromise = fetch('/demo-data.json')
      .then((res) => {
        if (!res.ok) throw new Error(`Demo snapshot HTTP ${res.status}`);
        return res.json() as Promise<RawDemoSnapshot>;
      })
      .then(hydrate)
      .catch((error) => {
        cachedPromise = null;
        throw error;
      });
  }
  return cachedPromise;
}

function filterSummaries(
  demo: HydratedDemo,
  filters: FilterState,
  opts: { savedIds?: number[]; bounds?: MapBounds | null } = {}
): ListingSummary[] {
  if (filters.kinds.length === 0 || filters.portals.length === 0) return [];

  const minP = parseNumericInput(filters.minPrice);
  const maxP = parseNumericInput(filters.maxPrice);
  if (minP != null && maxP != null && minP > maxP) return [];

  const minA = areaToM2(filters.minArea, filters.areaUnit);
  const maxA = areaToM2(filters.maxArea, filters.areaUnit);
  if (minA != null && maxA != null && minA > maxA) return [];

  const savedSet = filters.savedOnly ? new Set(opts.savedIds ?? []) : null;
  if (savedSet && savedSet.size === 0) return [];

  const qNorm = norm(filters.q);
  const qTokens = qNorm ? qNorm.split(/\s+/).filter(Boolean) : [];
  const distNorm = norm(filters.district);
  const commNorm = norm(filters.commune);
  const kindSet = filters.kinds.length === ALL_KINDS.length ? null : new Set(filters.kinds);
  const portalSet =
    filters.portals.length === ALL_PORTALS.length ? null : new Set(filters.portals);
  const terrainSet = filters.terrainTypes.length > 0 ? new Set(filters.terrainTypes) : null;
  const bounds = opts.bounds ?? null;

  return demo.summaries.filter((s) => {
    if (savedSet && !savedSet.has(s.id)) return false;
    if (kindSet && !kindSet.has(s.location_kind)) return false;
    if (portalSet && !portalSet.has(s.portal as FilterState['portals'][number])) return false;
    if (terrainSet && (!s.terrain_type || !terrainSet.has(s.terrain_type))) return false;
    if (distNorm && norm(s.district) !== distNorm) return false;
    if (commNorm && norm(s.commune) !== commNorm) return false;

    if (bounds) {
      if (s.lat == null || s.lon == null) return false;
      if (
        s.lon < bounds.minLon ||
        s.lon > bounds.maxLon ||
        s.lat < bounds.minLat ||
        s.lat > bounds.maxLat
      ) {
        return false;
      }
    }

    if (minP != null || maxP != null) {
      const conv = convertPrice(s.price, s.currency, filters.currency, demo.rates);
      if (conv == null) return false;
      if (minP != null && conv < minP) return false;
      if (maxP != null && conv > maxP) return false;
    }

    if (minA != null || maxA != null) {
      if (s.area_m2 == null) return false;
      if (minA != null && s.area_m2 < minA) return false;
      if (maxA != null && s.area_m2 > maxA) return false;
    }

    if (filters.dropsOnly) {
      if (s.price == null || s.initial_price == null || s.price >= s.initial_price) return false;
    }

    if (filters.dupsOnly) {
      const portals = s.group_portals.split(',').filter(Boolean);
      if (portals.length < 2) return false;
    }

    if (qTokens.length > 0) {
      const haystack = norm(
        [s.commune, s.locality, s.district, s.title, s.cadastral_code, s.external_id]
          .filter(Boolean)
          .join(' ')
      );
      for (const tok of qTokens) {
        if (!haystack.includes(tok)) return false;
      }
    }

    return true;
  });
}

function sortSummaries(
  items: ListingSummary[],
  sort: FilterState['sort'],
  currency: CurrencyFilter,
  rates: ExchangeRates
): ListingSummary[] {
  const copy = [...items];
  const normPrice = (s: ListingSummary) => convertPrice(s.price, s.currency, currency, rates);

  copy.sort((a, b) => {
    if (sort === 'price_asc') {
      const pa = normPrice(a) ?? Infinity;
      const pb = normPrice(b) ?? Infinity;
      return pa - pb || b.id - a.id;
    }
    if (sort === 'price_desc') {
      const pa = normPrice(a) ?? -Infinity;
      const pb = normPrice(b) ?? -Infinity;
      return pb - pa || b.id - a.id;
    }
    if (sort === 'area_desc') {
      return (b.area_m2 ?? -1) - (a.area_m2 ?? -1) || b.id - a.id;
    }
    if (sort === 'ppm_asc') {
      const pa = normPrice(a);
      const pb = normPrice(b);
      const ppma = pa != null && a.area_m2 && a.area_m2 > 0 ? pa / a.area_m2 : Infinity;
      const ppmb = pb != null && b.area_m2 && b.area_m2 > 0 ? pb / b.area_m2 : Infinity;
      return ppma - ppmb || b.id - a.id;
    }
    // newest
    return (
      new Date(b.last_seen_at).getTime() - new Date(a.last_seen_at).getTime() || b.id - a.id
    );
  });

  return copy;
}

function withNormalized(
  s: ListingSummary,
  currency: CurrencyFilter,
  rates: ExchangeRates
): ListingSummary {
  return {
    ...s,
    normalized_price: convertPrice(s.price, s.currency, currency, rates),
    normalized_currency: currency,
  };
}

export async function mockFetchHealth(): Promise<HealthResponse> {
  const demo = await loadDemo();
  return {
    status: 'ok',
    postgis: 'demo-snapshot',
    listings: demo.stats.active_listings,
    active_listings: demo.stats.active_listings,
    parcels: demo.stats.parcels,
  };
}

export async function mockFetchRates(): Promise<ExchangeRates> {
  const demo = await loadDemo();
  return demo.rates;
}

export async function mockFetchFacets(): Promise<ListingFacets> {
  const demo = await loadDemo();
  return demo.facets;
}

export async function mockFetchListings(
  filters: FilterState,
  opts: {
    page?: number;
    size?: number;
    savedIds?: number[];
    bounds?: MapBounds | null;
  } = {}
): Promise<ListingsResponse> {
  const demo = await loadDemo();
  const page = opts.page ?? 0;
  const size = opts.size ?? 24;
  const filtered = filterSummaries(demo, filters, opts);
  const sorted = sortSummaries(filtered, filters.sort, filters.currency, demo.rates);
  const slice = sorted
    .slice(page * size, (page + 1) * size)
    .map((s) => withNormalized(s, filters.currency, demo.rates));

  return {
    total: sorted.length,
    page,
    size,
    items: slice,
  };
}

export async function mockFetchListingsByIds(
  ids: number[],
  currency: CurrencyFilter = 'EUR'
): Promise<ListingsResponse> {
  const demo = await loadDemo();
  const wanted = new Set(ids);
  const items = demo.summaries
    .filter((s) => wanted.has(s.id))
    .map((s) => withNormalized(s, currency, demo.rates));
  return { total: items.length, page: 0, size: items.length, items };
}

export async function mockFetchListingDetail(id: number): Promise<ListingDetail> {
  const demo = await loadDemo();
  const raw = demo.rawById.get(id);
  if (!raw) {
    throw new Failure('removed');
  }

  const groupMembers =
    raw.duplicate_group_id != null ? demo.groups.get(raw.duplicate_group_id) ?? [] : [];
  const duplicates: ListingDuplicate[] = groupMembers
    .filter((m) => m.id !== raw.id)
    .map((m) => ({
      id: m.id,
      portal: m.portal,
      url: m.url,
      title: m.title,
      price: m.price,
      currency: m.currency,
      area_m2: m.area_m2,
      active: m.active,
      last_seen_at: m.last_seen_at,
    }));

  const nearby: NearbyListing[] = [];
  if (raw.lat != null && raw.lon != null) {
    const candidates: { item: ListingSummary; dist: number }[] = [];
    for (const s of demo.summaries) {
      if (s.id === raw.id) continue;
      if (raw.duplicate_group_id != null && s.duplicate_group_id === raw.duplicate_group_id) {
        continue;
      }
      if (s.lat == null || s.lon == null) continue;
      const dist = haversineKm(raw.lat, raw.lon, s.lat, s.lon);
      if (dist <= 20) candidates.push({ item: s, dist });
    }
    candidates.sort((a, b) => a.dist - b.dist);
    for (const { item, dist } of candidates.slice(0, 3)) {
      nearby.push({
        id: item.id,
        locality: item.locality,
        district: item.district,
        commune: item.commune,
        price: item.price,
        currency: item.currency,
        area_m2: item.area_m2,
        area_original: item.area_original,
        location_kind: item.location_kind,
        approx_radius_m: item.approx_radius_m,
        lat: item.lat,
        lon: item.lon,
        parcel_geojson: item.parcel_geojson,
        thumbnail_url: item.thumbnail_url,
        distance_km: Math.round(dist * 100) / 100,
      });
    }
  }

  return {
    id: raw.id,
    portal: raw.portal,
    external_id: raw.external_id,
    url: raw.url,
    title: raw.title,
    description: raw.description,
    photos_json: raw.photos_json,
    area_m2: raw.area_m2,
    area_original: raw.area_original,
    price: raw.price,
    currency: raw.currency,
    terrain_type: raw.terrain_type,
    location_kind: raw.location_kind,
    approx_radius_m: raw.approx_radius_m,
    locality: raw.locality,
    district: raw.district,
    commune: raw.commune,
    first_seen_at: raw.first_seen_at,
    last_seen_at: raw.last_seen_at,
    active: raw.active,
    lat: raw.lat,
    lon: raw.lon,
    duplicate_group_id: raw.duplicate_group_id,
    duplicate_reason: raw.duplicate_reason,
    changes: raw.changes,
    parcels: raw.parcels,
    duplicates,
    nearby,
  };
}

export async function mockFetchMap(
  bounds: MapBounds,
  zoom: number,
  filters: FilterState,
  opts: { savedIds?: number[] } = {}
): Promise<MapResponse> {
  const demo = await loadDemo();
  const matched = filterSummaries(demo, filters, { savedIds: opts.savedIds, bounds });

  if (zoom < 13) {
    const cellDeg = Math.max(0.008, 28 / Math.pow(2, zoom));
    const buckets = new Map<string, { count: number; sumLat: number; sumLon: number }>();
    for (const s of matched) {
      if (s.lat == null || s.lon == null) continue;
      const gx = Math.floor(s.lon / cellDeg);
      const gy = Math.floor(s.lat / cellDeg);
      const key = `${gx}:${gy}`;
      const b = buckets.get(key);
      if (b) {
        b.count += 1;
        b.sumLat += s.lat;
        b.sumLon += s.lon;
      } else {
        buckets.set(key, { count: 1, sumLat: s.lat, sumLon: s.lon });
      }
    }
    const clusters: MapCluster[] = [...buckets.values()].map((b) => ({
      count: b.count,
      lat: b.sumLat / b.count,
      lon: b.sumLon / b.count,
    }));
    return { mode: 'clusters', clusters };
  }

  const features: MapFeature[] = [];
  for (const s of matched) {
    if (s.lat == null || s.lon == null) continue;
    const geojson =
      s.parcel_geojson ??
      JSON.stringify({ type: 'Point', coordinates: [s.lon, s.lat] });
    features.push({
      id: s.id,
      portal: s.portal,
      title: s.title,
      price: s.price,
      currency: s.currency,
      normalized_price: convertPrice(s.price, s.currency, filters.currency, demo.rates),
      normalized_currency: filters.currency,
      area_m2: s.area_m2,
      area_original: s.area_original,
      locality: s.locality,
      district: s.district,
      commune: s.commune,
      thumbnail_url: s.thumbnail_url,
      location_kind: s.location_kind,
      approx_radius_m: s.approx_radius_m,
      duplicate_group_id: s.duplicate_group_id,
      group_size: s.group_size,
      cadastral_code: s.cadastral_code,
      sale_type: s.sale_type,
      lat: s.lat,
      lon: s.lon,
      geojson,
    });
  }
  return { mode: 'features', features };
}

export async function mockFetchMapBounds(
  filters: FilterState,
  opts: { savedIds?: number[] } = {}
): Promise<MapBoundsResponse> {
  const demo = await loadDemo();
  const matched = filterSummaries(demo, filters, { savedIds: opts.savedIds }).filter(
    (s) => s.lat != null && s.lon != null
  );
  if (matched.length === 0) {
    return { count: 0, minLon: null, minLat: null, maxLon: null, maxLat: null };
  }
  let minLon = Infinity;
  let maxLon = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  for (const s of matched) {
    if (s.lon! < minLon) minLon = s.lon!;
    if (s.lon! > maxLon) maxLon = s.lon!;
    if (s.lat! < minLat) minLat = s.lat!;
    if (s.lat! > maxLat) maxLat = s.lat!;
  }
  return { count: matched.length, minLon, minLat, maxLon, maxLat };
}

export async function mockFetchSuggestions(q: string): Promise<SuggestionItem[]> {
  const demo = await loadDemo();
  const needle = norm(q);
  const out: SuggestionItem[] = [];
  const seen = new Set<string>();

  const communes = demo.facets.communes
    .filter((c) => !needle || norm(`${c.name} ${c.district}`).includes(needle))
    .slice(0, 5);
  for (const c of communes) {
    const label = c.district && norm(c.district) !== norm(c.name) ? `${c.name}, ${c.district}` : c.name;
    if (seen.has(label.toLowerCase())) continue;
    seen.add(label.toLowerCase());
    out.push({
      query: c.name,
      label,
      meta: `${c.count} ${c.count === 1 ? 'listing' : 'listings'}`,
      listingId: null,
    });
  }

  if (needle.length >= 2) {
    for (const s of demo.summaries) {
      if (out.length >= 8) break;
      const codeMatch = s.cadastral_code && norm(s.cadastral_code).includes(needle);
      const titleMatch = s.title && norm(s.title).includes(needle);
      if (!codeMatch && !titleMatch) continue;
      const label = codeMatch
        ? `${s.cadastral_code} · ${s.commune ?? s.locality ?? 'Plot'}`
        : s.title ?? s.commune ?? `Plot #${s.id}`;
      if (seen.has(label.toLowerCase())) continue;
      seen.add(label.toLowerCase());
      out.push({
        query: s.cadastral_code ?? s.commune ?? q,
        label,
        meta: s.area_m2 ? `${Math.round(s.area_m2 / 100)} ari` : s.portal,
        listingId: s.id,
      });
    }
  }

  return out;
}
