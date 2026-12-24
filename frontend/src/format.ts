import type {
  CurrencyFilter,
  ExchangeRates,
  ListingChange,
  LocationKind,
  PricePoint,
  TerrainType,
} from './types';

export function terrainLabel(type: TerrainType | string | null | undefined): string {
  if (type === 'construction') return 'Construction';
  if (type === 'agricultural') return 'Agricultural';
  if (type === 'garden') return 'Garden / Orchard';
  if (type === 'commercial') return 'Commercial / Industrial';
  if (type === 'forest_water') return 'Forest / Waterfront';
  return '';
}

export const DEFAULT_RATES: ExchangeRates = {
  source: 'fallback',
  date: '2026-12-20',
  mdl_per_unit: { EUR: 20.0621, MDL: 1, USD: 18.7461 },
};

export function sanitizeIntInput(raw: string, maxDigits = 10): string {
  return raw.replace(/\D/g, '').slice(0, maxDigits);
}

export function sanitizeDecimalInput(raw: string, maxLen = 9): string {
  const normalized = raw.replace(/,/g, '.').replace(/[^0-9.]/g, '');
  const dotIdx = normalized.indexOf('.');
  let cleaned = normalized;
  if (dotIdx !== -1) {
    const intPart = normalized.slice(0, dotIdx);
    const fracPart = normalized.slice(dotIdx + 1).replace(/\./g, '').slice(0, 2);
    cleaned = `${intPart}.${fracPart}`;
  }
  return cleaned.slice(0, maxLen);
}

export function parseNumericInput(raw: string): number | null {
  const trimmed = raw.trim().replace(/\s+/g, '').replace(',', '.');
  if (!trimmed || trimmed === '.') return null;
  const n = Number(trimmed);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

export function validateRange(minRaw: string, maxRaw: string, label: string): string | null {
  const min = parseNumericInput(minRaw);
  const max = parseNumericInput(maxRaw);
  if (min != null && max != null && min > max) {
    return `Min ${label} cannot exceed max ${label}`;
  }
  return null;
}

export function convertPrice(
  price: number | null | undefined,
  fromCurrency: string | null | undefined,
  toCurrency: CurrencyFilter,
  rates: ExchangeRates
): number | null {
  if (price == null || !Number.isFinite(Number(price))) return null;
  const num = Number(price);
  const from = (fromCurrency ?? '').toUpperCase() as CurrencyFilter;
  if (!from || !(from in rates.mdl_per_unit)) return null;
  if (from === toCurrency) return num;
  const fromRate = rates.mdl_per_unit[from];
  const toRate = rates.mdl_per_unit[toCurrency];
  if (!fromRate || !toRate || toRate <= 0) return null;
  return Math.round((num * fromRate) / toRate);
}

export function fmtDisplayPrice(
  price: number | null | undefined,
  origCurrency: string | null | undefined,
  displayCurrency: CurrencyFilter,
  rates: ExchangeRates
): { text: string; isConverted: boolean; originalText: string | null; value: number | null } {
  if (price == null || !Number.isFinite(Number(price))) {
    return { text: 'Price on request', isConverted: false, originalText: null, value: null };
  }
  const orig = (origCurrency ?? '').toUpperCase();
  if (orig === displayCurrency) {
    return {
      text: fmtPrice(price, origCurrency),
      isConverted: false,
      originalText: null,
      value: Number(price),
    };
  }
  const converted = convertPrice(price, origCurrency, displayCurrency, rates);
  if (converted == null) {
    return {
      text: fmtPrice(price, origCurrency),
      isConverted: false,
      originalText: null,
      value: Number(price),
    };
  }
  return {
    text: `~${fmtPrice(converted, displayCurrency)}`,
    isConverted: true,
    originalText: fmtPrice(price, origCurrency),
    value: converted,
  };
}

export function fmtNum(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return '—';
  return Math.round(n)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}

export function currencySymbol(currency: string | null | undefined): string {
  if (currency === 'EUR') return '€';
  if (currency === 'USD') return '$';
  return currency ?? '';
}

export function currencyPerM2Unit(currency: string | null | undefined): string {
  if (currency === 'EUR') return ' €/m²';
  if (currency === 'USD') return ' $/m²';
  return currency ? ` ${currency}/m²` : '/m²';
}

export function fmtPrice(price: number | null | undefined, currency: string | null | undefined): string {
  if (price == null || !Number.isFinite(Number(price))) return 'Price on request';
  const sym = currencySymbol(currency);
  return sym ? `${fmtNum(Number(price))} ${sym}` : fmtNum(Number(price));
}

export function fmtShortPrice(price: number | null | undefined, currency: string | null | undefined): string {
  if (price == null || !Number.isFinite(Number(price))) return '—';
  const v = Number(price);
  const sym = currencySymbol(currency);
  if (v >= 1000) {
    const k = v / 1000;
    const s = Number.isInteger(k) ? String(k) : k.toFixed(1).replace(/\.0$/, '');
    return sym ? `${s}k ${sym}` : `${s}k`;
  }
  return sym ? `${fmtNum(v)} ${sym}` : fmtNum(v);
}

export function perM2Value(price: number | null | undefined, areaM2: number | null | undefined): number | null {
  if (price == null || areaM2 == null || !Number.isFinite(Number(price)) || !Number.isFinite(Number(areaM2)) || Number(areaM2) <= 0) {
    return null;
  }
  return Number(price) / Number(areaM2);
}

export function fmtPerM2(
  price: number | null | undefined,
  areaM2: number | null | undefined,
  currency: string | null | undefined
): string {
  const v = perM2Value(price, areaM2);
  if (v == null) return '—';
  const formatted = v > 0 && v < 1 ? v.toFixed(2) : fmtNum(v);
  return `${formatted}${currencyPerM2Unit(currency)}`;
}

export function portalLabel(portal: string): string {
  const p = portal.toLowerCase();
  if (p === '999' || p === '999.md') return '999.md';
  if (p === 'proimobil') return 'Proimobil';
  if (p === 'casamare') return 'CasaMare';
  if (p === 'carpatics') return 'Carpatics';
  if (p === 'accesimobil') return 'Acces Imobil';
  if (p === 'realist') return 'Realist';
  if (p === 'okeyimobil') return 'Okey Imobil';
  return portal;
}

export function formatPortalList(csvOrArray: string | string[] | null | undefined): string {
  if (!csvOrArray) return '';
  const items = Array.isArray(csvOrArray) ? csvOrArray : csvOrArray.split(',');
  const labels = Array.from(new Set(items.map((x) => portalLabel(x.trim())).filter(Boolean)));
  return labels.join(', ');
}

export function kindShort(kind: LocationKind, approxRadiusM?: number | null): string {
  if (kind === 'exact_parcel') return 'Exact parcel';
  if (kind === 'portion') return 'Portion';
  if (kind === 'approximate') {
    if (approxRadiusM != null && approxRadiusM >= 1000) {
      return `~${Math.round(approxRadiusM / 1000)} km`;
    }
    if (approxRadiusM != null) {
      return `~${approxRadiusM} m`;
    }
    return 'Approximate';
  }
  return 'Locality only';
}

export function kindLabel(kind: LocationKind, approxRadiusM?: number | null): string {
  if (kind === 'exact_parcel') return 'Exact parcel';
  if (kind === 'portion') return 'Portion of parcel';
  if (kind === 'approximate') {
    return approxRadiusM == null ? 'Approximate location' : `${fmtNum(approxRadiusM)} m radius`;
  }
  return 'Locality only';
}

export function kindColor(kind: LocationKind): string {
  if (kind === 'exact_parcel') return '#1D63DC';
  if (kind === 'portion') return '#D97706';
  if (kind === 'approximate') return '#0D9488';
  return '#64748B';
}

export function displayLocality(row: {
  commune?: string | null;
  locality?: string | null;
  district?: string | null;
}): string {
  if (row.commune && row.commune.trim()) return row.commune.trim();
  if (row.locality && row.locality.trim()) {
    const parts = row.locality.split(',').map((p) => p.trim()).filter(Boolean);
    if (parts.length >= 2) return parts[1];
    return parts[0];
  }
  if (row.district && row.district.trim()) return row.district.trim();
  return 'Moldova';
}

export function displaySubarea(row: {
  commune?: string | null;
  locality?: string | null;
  district?: string | null;
}): string {
  const loc = displayLocality(row);
  if (row.locality && row.locality.trim()) {
    const parts = row.locality.split(',').map((p) => p.trim()).filter(Boolean);
    const rest = parts.filter((p) => p.toLowerCase() !== loc.toLowerCase());
    if (rest.length > 0) return rest.join(', ');
  }
  return row.district && row.district.trim() ? row.district.trim() : '';
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function fmtShortDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

export function parseChangePrice(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const first = raw.trim().split(/\s+/)[0].replace(/[^0-9.,]/g, '').replace(',', '.');
  if (!first) return null;
  const n = Number(first);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function computeDeltaPct(
  currentPrice: number | null | undefined,
  initialPrice: number | null | undefined
): number | null {
  if (currentPrice == null || initialPrice == null) return null;
  const cur = Number(currentPrice);
  const init = Number(initialPrice);
  if (!Number.isFinite(cur) || !Number.isFinite(init) || init <= 0 || cur === init) return null;
  return Math.round(((cur - init) / init) * 100);
}

export function fmtDelta(deltaPct: number | null): string {
  if (deltaPct == null || deltaPct === 0) return '';
  return deltaPct < 0 ? `−${Math.abs(deltaPct)}%` : `+${deltaPct}%`;
}

export function buildPriceHistory(
  changes: ListingChange[],
  firstSeenAt: string,
  lastSeenAt: string,
  currentPrice: number | null
): PricePoint[] {
  const priceChanges = [...changes]
    .filter((c) => c.field === 'price')
    .sort((a, b) => new Date(a.changed_at).getTime() - new Date(b.changed_at).getTime());

  const points: PricePoint[] = [];
  if (priceChanges.length > 0) {
    const firstOld = parseChangePrice(priceChanges[0].old_value);
    if (firstOld != null) {
      points.push({ date: fmtShortDate(firstSeenAt), value: firstOld, iso: firstSeenAt });
    }
    for (const ch of priceChanges) {
      const nextVal = parseChangePrice(ch.new_value);
      if (nextVal != null) {
        points.push({ date: fmtShortDate(ch.changed_at), value: nextVal, iso: ch.changed_at });
      }
    }
  } else if (currentPrice != null && Number.isFinite(Number(currentPrice))) {
    points.push({ date: fmtShortDate(firstSeenAt), value: Number(currentPrice), iso: firstSeenAt });
    if (fmtShortDate(lastSeenAt) !== fmtShortDate(firstSeenAt)) {
      points.push({ date: fmtShortDate(lastSeenAt), value: Number(currentPrice), iso: lastSeenAt });
    }
  }

  return points;
}

export function parsePhotosJson(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((x): x is string => typeof x === 'string' && x.trim().length > 0);
  } catch {
    return [];
  }
}

export function areaSummary(minArea: string, maxArea: string, unit: 'm2' | 'ari'): string {
  const min = minArea.trim();
  const max = maxArea.trim();
  const u = unit === 'ari' ? 'ari' : 'm²';
  if (min && max) return `${min}–${max} ${u}`;
  if (min) return `≥ ${min} ${u}`;
  if (max) return `≤ ${max} ${u}`;
  return '';
}

export function priceSummary(minPrice: string, maxPrice: string, currency: string): string {
  const min = minPrice.trim();
  const max = maxPrice.trim();
  const suffix = currency === 'EUR' ? ' €' : currency === 'MDL' ? ' MDL' : currency === 'USD' ? ' $' : '';
  if (min && max) return `${min}–${max}${suffix}`;
  if (min) return `≥ ${min}${suffix}`;
  if (max) return `≤ ${max}${suffix}`;
  return '';
}
