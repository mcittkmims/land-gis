export type PortalKey =
  | '999'
  | 'proimobil'
  | 'casamare'
  | 'carpatics'
  | 'accesimobil'
  | 'realist'
  | 'okeyimobil';
export type LocationKind = 'exact_parcel' | 'portion' | 'approximate' | 'village';
export type TerrainType = 'construction' | 'agricultural' | 'garden' | 'commercial' | 'forest_water';
export type CurrencyFilter = 'EUR' | 'MDL' | 'USD';

export const ALL_TERRAIN_TYPES: TerrainType[] = [
  'construction',
  'agricultural',
  'garden',
  'commercial',
  'forest_water',
];

export interface ListingFacets {
  districts: { name: string; count: number }[];
  communes: { name: string; district: string; count: number }[];
  terrain_types: { key: TerrainType; count: number }[];
}

export interface ExchangeRates {
  source: string;
  date: string;
  mdl_per_unit: Record<CurrencyFilter, number>;
}
export type AreaUnit = 'm2' | 'ari';
export type SortKey = 'newest' | 'price_asc' | 'price_desc' | 'area_desc' | 'ppm_asc';

export const ALL_PORTALS: PortalKey[] = [
  '999',
  'proimobil',
  'casamare',
  'carpatics',
  'accesimobil',
  'realist',
  'okeyimobil',
];
export const ALL_KINDS: LocationKind[] = ['exact_parcel', 'portion', 'approximate', 'village'];

export interface FilterState {
  q: string;
  district: string;
  commune: string;
  terrainTypes: TerrainType[];
  currency: CurrencyFilter;
  minPrice: string;
  maxPrice: string;
  areaUnit: AreaUnit;
  minArea: string;
  maxArea: string;
  kinds: LocationKind[];
  portals: PortalKey[];
  dropsOnly: boolean;
  dupsOnly: boolean;
  savedOnly: boolean;
  sort: SortKey;
}

export interface HealthResponse {
  status: string;
  postgis: string;
  listings: number;
  active_listings: number;
  parcels: number;
}

export interface ListingSummary {
  id: number;
  portal: string;
  external_id: string;
  url: string;
  title: string | null;
  area_m2: number | null;
  area_original: string | null;
  price: number | null;
  currency: string | null;
  normalized_price?: number | null;
  normalized_currency?: CurrencyFilter | null;
  terrain_type?: TerrainType | null;
  location_kind: LocationKind;
  approx_radius_m: number | null;
  locality: string | null;
  district: string | null;
  commune: string | null;
  thumbnail_url: string | null;
  first_seen_at: string;
  last_seen_at: string;
  active: boolean;
  lat: number | null;
  lon: number | null;
  cadastral_code: string | null;
  land_use: string | null;
  parcel_area_m2: number | null;
  sale_type: string | null;
  parcel_geojson: string | null;
  duplicate_group_id: number | null;
  group_size: number;
  group_portals: string;
  initial_price: number | null;
}

export interface ListingsResponse {
  total: number;
  page: number;
  size: number;
  items: ListingSummary[];
}

export interface ListingChange {
  changed_at: string;
  field: string;
  old_value: string | null;
  new_value: string | null;
}

export interface ListingParcel {
  cadastral_code: string;
  method: string;
  sale_type: string;
  finder_version: string;
  matched_at: string;
  area_m2: number | null;
  land_use: string | null;
  snapshot_date: string;
  geojson: string;
}

export interface ListingDuplicate {
  id: number;
  portal: string;
  url: string;
  title: string | null;
  price: number | null;
  currency: string | null;
  normalized_price?: number | null;
  normalized_currency?: CurrencyFilter | null;
  area_m2: number | null;
  active: boolean;
  last_seen_at: string;
}

export interface NearbyListing {
  id: number;
  locality: string | null;
  district: string | null;
  commune: string | null;
  price: number | null;
  currency: string | null;
  normalized_price?: number | null;
  normalized_currency?: CurrencyFilter | null;
  area_m2: number | null;
  area_original: string | null;
  location_kind: LocationKind;
  approx_radius_m: number | null;
  lat: number | null;
  lon: number | null;
  parcel_geojson: string | null;
  thumbnail_url: string | null;
  distance_km: number;
}

export interface ListingDetail {
  id: number;
  portal: string;
  external_id: string;
  url: string;
  title: string | null;
  description: string | null;
  photos_json: string | null;
  area_m2: number | null;
  area_original: string | null;
  price: number | null;
  currency: string | null;
  normalized_price?: number | null;
  normalized_currency?: CurrencyFilter | null;
  terrain_type?: TerrainType | null;
  location_kind: LocationKind;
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
  changes: ListingChange[];
  parcels: ListingParcel[];
  duplicates: ListingDuplicate[];
  nearby: NearbyListing[];
}

export interface MapCluster {
  count: number;
  lat: number;
  lon: number;
}

export interface MapFeature {
  id: number;
  portal: string;
  title: string | null;
  price: number | null;
  currency: string | null;
  normalized_price?: number | null;
  normalized_currency?: CurrencyFilter | null;
  area_m2: number | null;
  area_original: string | null;
  locality: string | null;
  district: string | null;
  commune: string | null;
  thumbnail_url: string | null;
  location_kind: LocationKind;
  approx_radius_m: number | null;
  duplicate_group_id: number | null;
  group_size: number;
  cadastral_code: string | null;
  sale_type: string | null;
  lat: number | null;
  lon: number | null;
  geojson: string;
}

export interface MapBounds {
  minLon: number;
  minLat: number;
  maxLon: number;
  maxLat: number;
}

export interface MapBoundsResponse {
  count: number;
  minLon: number | null;
  minLat: number | null;
  maxLon: number | null;
  maxLat: number | null;
}

export interface MapResponse {
  mode: 'clusters' | 'features';
  clusters?: MapCluster[];
  features?: MapFeature[];
}

export interface SuggestionItem {
  query: string;
  label: string;
  meta: string;
  listingId: number | null;
  bounds?: MapBounds | null;
}

export interface SavedEntry {
  id: number;
  savedAt: string;
  note: string;
}

export interface PricePoint {
  date: string;
  value: number;
  iso: string;
}
