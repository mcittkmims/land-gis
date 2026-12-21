import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { fetchHealth, fetchListings, fetchSuggestions } from '../api';
import { AerialParcelThumb } from '../components/AerialParcelThumb';
import { useFilters, defaultFilters } from '../filterContext';
import {
  areaSummary,
  convertPrice,
  displayLocality,
  fmtNum,
  fmtShortPrice,
  kindShort,
  parseNumericInput,
  sanitizeDecimalInput,
  validateRange,
} from '../format';
import type {
  AreaUnit,
  CurrencyFilter,
  ExchangeRates,
  ListingSummary,
  SuggestionItem,
} from '../types';

function selectHomeSamples(
  parcelItems: ListingSummary[],
  approxItems: ListingSummary[]
): ListingSummary[] {
  const validParcels = parcelItems.filter((p) => p.parcel_geojson != null);
  const validExact = validParcels.filter((p) => p.location_kind === 'exact_parcel');
  const preferredExact = validExact.filter(
    (p) =>
      p.price != null &&
      p.area_m2 != null &&
      p.parcel_area_m2 != null &&
      p.parcel_area_m2 >= 400 &&
      p.parcel_area_m2 <= 5000 &&
      Math.abs(p.area_m2 - p.parcel_area_m2) / p.parcel_area_m2 <= 0.35
  );
  const validPortions = validParcels.filter((p) => p.location_kind === 'portion');
  const validApprox = approxItems.filter(
    (p) => p.lat != null && p.lon != null && p.price != null
  );

  const slots: (ListingSummary | null)[] = [null, null, null, null, null, null];
  const usedIds = new Set<number>();
  const usedLocs = new Set<string>();

  const locKey = (p: ListingSummary) => displayLocality(p).toLowerCase();

  const pick = (pools: ListingSummary[][], uniqueLoc: boolean): ListingSummary | null => {
    for (const pool of pools) {
      for (const item of pool) {
        if (usedIds.has(item.id)) continue;
        if (uniqueLoc && usedLocs.has(locKey(item))) continue;
        usedIds.add(item.id);
        usedLocs.add(locKey(item));
        return item;
      }
    }
    return null;
  };

  slots[0] = pick([preferredExact, validExact], true);
  slots[1] = pick([preferredExact, validExact], true);
  slots[2] = pick([validPortions, preferredExact, validExact], true);
  slots[3] = pick([preferredExact, validExact], true);
  slots[4] = pick([validApprox, preferredExact, validExact], true);
  slots[5] = pick([preferredExact, validExact], true);

  const allPool = [...preferredExact, ...validExact, ...validPortions, ...validApprox];
  for (let i = 0; i < slots.length; i++) {
    if (!slots[i]) {
      slots[i] = pick([allPool], true) ?? pick([allPool], false);
    }
  }

  return slots.filter((p): p is ListingSummary => p != null);
}

function polaroidCaption(
  p: ListingSummary,
  displayCurrency: CurrencyFilter,
  rates: ExchangeRates
): string {
  const loc = displayLocality(p);
  if (
    p.location_kind === 'portion' &&
    p.area_m2 != null &&
    p.parcel_area_m2 != null &&
    p.parcel_area_m2 > p.area_m2 &&
    p.area_m2 >= 100
  ) {
    return `${loc} · ${Math.round(p.area_m2 / 100)}/${Math.round(p.parcel_area_m2 / 100)} ari`;
  }
  if (p.location_kind === 'approximate') {
    return `${loc} · ~${p.approx_radius_m ?? 300} m`;
  }
  const orig = (p.currency ?? '').toUpperCase();
  const converted =
    orig && orig !== displayCurrency
      ? convertPrice(p.price, p.currency, displayCurrency, rates)
      : p.price;
  const priceText =
    converted != null
      ? `${orig && orig !== displayCurrency ? '~' : ''}${fmtShortPrice(converted, displayCurrency)}`
      : fmtShortPrice(p.price, p.currency);
  return `${loc} · ${priceText}`;
}

function polaroidHoverMeta(p: ListingSummary): string {
  const m2 = p.area_m2 ?? (p.location_kind === 'exact_parcel' ? p.parcel_area_m2 : null);
  const area =
    m2 == null
      ? ''
      : m2 >= 100
        ? `${Number.isInteger(Math.round((m2 / 100) * 10) / 10) ? Math.round(m2 / 100) : (Math.round((m2 / 100) * 10) / 10).toFixed(1)} ari`
        : `${fmtNum(m2)} m²`;
  const kind = kindShort(p.location_kind, p.approx_radius_m);
  return [area, kind].filter(Boolean).join(' · ');
}

const HOME_SAMPLES_CACHE_KEY = 'landgis_home_samples_v1';

function readCachedHomeSamples(): ListingSummary[] {
  try {
    const raw = window.localStorage.getItem(HOME_SAMPLES_CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as ListingSummary[]) : [];
  } catch {
    return [];
  }
}

export function HomePage() {
  const { filters, setFilters, setPrevBrowsePath, rates } = useFilters();
  const navigate = useNavigate();
  const [samples, setSamples] = useState<ListingSummary[]>(() => readCachedHomeSamples());
  const [totalCount, setTotalCount] = useState<number>(6600);
  const [areaOpen, setAreaOpen] = useState(false);
  const [acOpen, setAcOpen] = useState(false);
  const [acItems, setAcItems] = useState<SuggestionItem[]>([]);
  const [acIndex, setAcIndex] = useState(-1);
  const blurTimer = useRef<number | null>(null);
  const areaError = validateRange(filters.minArea, filters.maxArea, 'area');

  useEffect(() => {
    setPrevBrowsePath('/');
    const ctrl = new AbortController();
    fetchHealth(ctrl.signal)
      .then((h) => {
        if (h.active_listings > 0) setTotalCount(h.active_listings);
      })
      .catch(() => {});

    const parcelFilters = defaultFilters();
    parcelFilters.kinds = ['exact_parcel', 'portion'];
    const approxFilters = defaultFilters();
    approxFilters.kinds = ['approximate'];

    Promise.all([
      fetchListings(parcelFilters, { page: 0, size: 36, signal: ctrl.signal }),
      fetchListings(approxFilters, { page: 0, size: 12, signal: ctrl.signal }),
    ])
      .then(([parcelRes, approxRes]) => {
        const picked = selectHomeSamples(parcelRes.items, approxRes.items);
        setSamples(picked);
        try {
          window.localStorage.setItem(HOME_SAMPLES_CACHE_KEY, JSON.stringify(picked));
        } catch {
          // ignore quota errors
        }
      })
      .catch(() => {});
    return () => ctrl.abort();
  }, [setPrevBrowsePath]);

  useEffect(() => {
    if (!acOpen) return;
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => {
      fetchSuggestions(filters.q, ctrl.signal)
        .then(setAcItems)
        .catch(() => {});
    }, 180);
    return () => {
      window.clearTimeout(timer);
      ctrl.abort();
    };
  }, [acOpen, filters.q]);

  const switchUnit = (nextUnit: AreaUnit) => {
    if (nextUnit === filters.areaUnit) return;
    const factor = nextUnit === 'm2' ? 100 : 0.01;
    const convert = (raw: string) => {
      const n = parseNumericInput(raw);
      if (n == null) return '';
      return String(Math.round(n * factor * 100) / 100);
    };
    setFilters((cur) => ({
      ...cur,
      areaUnit: nextUnit,
      minArea: convert(cur.minArea),
      maxArea: convert(cur.maxArea),
    }));
  };

  const pickSuggestion = (s: SuggestionItem) => {
    setAcOpen(false);
    setAcIndex(-1);
    if (s.listingId) {
      navigate(`/plot/${s.listingId}`);
      return;
    }
    setFilters((cur) => ({ ...cur, q: s.query, commune: '', district: '' }));
    navigate('/explore');
  };

  const goSearch = () => {
    if (areaError) {
      setAreaOpen(true);
      setAcOpen(false);
      return;
    }
    setAcOpen(false);
    setAreaOpen(false);
    navigate('/explore');
  };

  const handleQueryKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setAcIndex((i) => Math.min(acItems.length - 1, i + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setAcIndex((i) => Math.max(-1, i - 1));
    } else if (e.key === 'Escape') {
      setAcOpen(false);
      setAcIndex(-1);
    } else if (e.key === 'Enter') {
      if (acIndex >= 0 && acItems[acIndex]) pickSuggestion(acItems[acIndex]);
      else goSearch();
    }
  };

  const areaText =
    areaSummary(filters.minArea, filters.maxArea, filters.areaUnit) ||
    `Min–max ${filters.areaUnit === 'ari' ? 'ari' : 'm²'}`;

  const renderAreaPopover = () => (
    <div className="absolute left-1/2 -translate-x-1/2 top-full mt-2 z-50 w-64 max-w-[calc(100vw-2rem)] bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-xl map-card-shadow p-3.5 text-left space-y-3">
      <div className="flex items-center justify-between">
        <span className="text-xs font-semibold text-[var(--text-primary)]">Area range</span>
        <div className="inline-flex rounded-lg bg-[var(--pill-track-bg)] p-0.5 border border-[var(--border-default)] text-xs">
          <button
            type="button"
            onClick={() => switchUnit('m2')}
            className={`px-2 py-0.5 rounded-md cursor-pointer ${
              filters.areaUnit === 'm2'
                ? 'bg-[var(--pill-knob-bg)] text-[var(--text-primary)] font-semibold shadow-sm'
                : 'text-[var(--text-secondary)]'
            }`}
          >
            m²
          </button>
          <button
            type="button"
            onClick={() => switchUnit('ari')}
            className={`px-2 py-0.5 rounded-md cursor-pointer ${
              filters.areaUnit === 'ari'
                ? 'bg-[var(--pill-knob-bg)] text-[var(--text-primary)] font-semibold shadow-sm'
                : 'text-[var(--text-secondary)]'
            }`}
          >
            ari
          </button>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <label className="text-xs text-[var(--text-secondary)] space-y-1">
          <span>Min {filters.areaUnit === 'ari' ? 'ari' : 'm²'}</span>
          <input
            type="text"
            inputMode="decimal"
            autoComplete="off"
            value={filters.minArea}
            onChange={(e) =>
              setFilters((cur) => ({
                ...cur,
                minArea: sanitizeDecimalInput(e.target.value),
              }))
            }
            placeholder="e.g. 5"
            aria-invalid={Boolean(areaError)}
            className={`w-full px-2.5 py-1.5 rounded-lg border bg-[var(--bg-surface)] text-xs font-mono text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none ${
              areaError
                ? 'border-[var(--text-danger)] focus:border-[var(--text-danger)]'
                : 'border-[var(--border-strong)] focus:border-[var(--accent-solid)]'
            }`}
          />
        </label>
        <label className="text-xs text-[var(--text-secondary)] space-y-1">
          <span>Max {filters.areaUnit === 'ari' ? 'ari' : 'm²'}</span>
          <input
            type="text"
            inputMode="decimal"
            autoComplete="off"
            value={filters.maxArea}
            onChange={(e) =>
              setFilters((cur) => ({
                ...cur,
                maxArea: sanitizeDecimalInput(e.target.value),
              }))
            }
            placeholder="e.g. 20"
            aria-invalid={Boolean(areaError)}
            className={`w-full px-2.5 py-1.5 rounded-lg border bg-[var(--bg-surface)] text-xs font-mono text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none ${
              areaError
                ? 'border-[var(--text-danger)] focus:border-[var(--text-danger)]'
                : 'border-[var(--border-strong)] focus:border-[var(--accent-solid)]'
            }`}
          />
        </label>
      </div>
      {areaError && (
        <p role="alert" className="text-xs text-[var(--text-danger)]">
          {areaError}
        </p>
      )}
      <div className="flex items-center justify-between pt-1 text-xs">
        <button
          type="button"
          onClick={() => setFilters((cur) => ({ ...cur, minArea: '', maxArea: '' }))}
          className="text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
        >
          Clear
        </button>
        <button
          type="button"
          disabled={Boolean(areaError)}
          onClick={() => setAreaOpen(false)}
          className="px-3 py-1 rounded-lg bg-[var(--btn-dark-bg)] disabled:opacity-45 disabled:cursor-not-allowed text-[var(--btn-dark-text)] font-medium cursor-pointer"
        >
          Done
        </button>
      </div>
    </div>
  );

  const renderAutocomplete = () => (
    <div
      className="absolute left-0 right-0 top-full mt-2 z-50 bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-2xl map-card-shadow overflow-hidden py-1.5 text-left"
      role="listbox"
    >
      {acItems.length === 0 ? (
        <div className="px-4 py-2.5 text-xs text-[var(--text-muted)]">
          Press Enter to search &ldquo;{filters.q.trim()}&rdquo;
        </div>
      ) : (
        acItems.map((s, idx) => (
          <button
            key={`${s.query}-${s.listingId ?? 'q'}-${idx}`}
            type="button"
            onMouseDown={(e) => {
              e.preventDefault();
              pickSuggestion(s);
            }}
            className={`w-full px-4 py-2.5 text-left flex items-center justify-between gap-3 cursor-pointer ${
              idx === acIndex
                ? 'bg-[var(--bg-accent-soft)] text-[var(--text-accent)]'
                : 'hover:bg-[var(--bg-canvas)] text-[var(--text-primary)]'
            }`}
          >
            <span className="text-sm font-medium truncate">{s.label}</span>
            <span className="text-xs text-[var(--text-muted)] whitespace-nowrap shrink-0 tabular">
              {s.meta}
            </span>
          </button>
        ))
      )}
    </div>
  );

  const renderPolaroid = (p: ListingSummary, rotCls: string) => {
    const cap = polaroidCaption(p, filters.currency, rates);
    const meta = polaroidHoverMeta(p);
    return (
      <Link
        key={p.id}
        to={`/plot/${p.id}`}
        className={`polaroid group ${rotCls} relative block w-[198px] max-w-[198px] mx-auto text-left`}
      >
        <div className="relative overflow-hidden">
          <AerialParcelThumb
            listing={p}
            eager
            className="w-full aspect-[15/11] transition-transform duration-300 ease-out group-hover:scale-[1.03]"
          />
          {meta && (
            <div
              className="pointer-events-none absolute inset-x-0 bottom-0 px-2 py-1.5 bg-gradient-to-t from-black/75 to-transparent text-[11px] font-medium text-white/95 leading-tight truncate opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 transition-opacity duration-200"
              aria-hidden="true"
            >
              {meta}
            </div>
          )}
        </div>
        <div className="pt-2 text-center text-xs font-medium text-[var(--text-primary)] truncate">
          {cap}
        </div>
      </Link>
    );
  };

  const renderPlaceholderPolaroid = (key: string, rotCls: string) => (
    <div
      key={key}
      className={`polaroid ${rotCls} block w-[198px] max-w-[198px] mx-auto text-left`}
      aria-hidden="true"
    >
      <div className="w-full aspect-[15/11] bg-[var(--bg-skeleton)]" />
      <div className="pt-2.5 flex justify-center">
        <div className="h-3 w-24 rounded bg-[var(--bg-skeleton)]" />
      </div>
    </div>
  );

  const renderFanPolaroid = (
    p: ListingSummary | undefined,
    posCls: string,
    keyFallback: string
  ) => {
    if (!p) {
      return (
        <div key={keyFallback} aria-hidden="true" className={`polaroid ${posCls} text-left`}>
          <div className="w-full aspect-[11/10] bg-[var(--bg-skeleton)]" />
          <div className="pt-2.5 h-6 flex items-center justify-center">
            <div className="h-3 w-24 rounded bg-[var(--bg-skeleton)]" />
          </div>
        </div>
      );
    }

    const cap = polaroidCaption(p, filters.currency, rates);
    const meta = polaroidHoverMeta(p);

    return (
      <Link
        key={p.id}
        to={`/plot/${p.id}`}
        aria-label={cap}
        className={`polaroid group ${posCls} block text-left`}
      >
        <div className="relative overflow-hidden">
          <AerialParcelThumb
            listing={p}
            width={240}
            height={218}
            eager
            className="w-full aspect-[11/10] transition-transform duration-300 ease-out group-hover:scale-[1.03]"
          />
          {meta && (
            <div
              className="pointer-events-none absolute inset-x-0 bottom-0 px-2 py-1.5 bg-gradient-to-t from-black/80 to-transparent text-center text-[10.5px] sm:text-[11px] font-medium text-white/95 leading-tight truncate opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 transition-opacity duration-200"
              aria-hidden="true"
            >
              {meta}
            </div>
          )}
        </div>
        <div className="pt-2 h-6 px-1 text-center text-[11px] sm:text-xs font-medium text-[var(--text-primary)] truncate">
          {cap}
        </div>
      </Link>
    );
  };

  const leftItems = [samples[0], samples[2], samples[3]].filter(Boolean) as ListingSummary[];
  const rightItems = [samples[1], samples[4], samples[5]].filter(Boolean) as ListingSummary[];
  const leftRots = ['rot-l1', 'rot-l2', 'rot-l3'];
  const rightRots = ['rot-r1', 'rot-r2', 'rot-r3'];

  const formattedTotal = totalCount.toLocaleString('en-US').replace(/,/g, ' ');

  return (
    <>
      {/* Mobile & tablet: Land GIS Polaroid hero with middle-placed search pill */}
      <section className="lg:hidden relative bg-[var(--bg-canvas)] min-h-[calc(100dvh-56px)] sm:min-h-[calc(100dvh-64px)] px-5 pb-5 flex flex-col items-center overflow-x-clip">
        <div className="flex-[1.55] min-h-8" aria-hidden="true" />

        <div className="w-full max-w-[460px] mx-auto text-center">
          <h1 className="text-[36px] sm:text-5xl font-bold tracking-tight text-[var(--text-primary)] leading-[1.08]">
            Land for sale
            <br />
            in Moldova.
          </h1>
          <p className="mt-3 text-sm sm:text-base text-[var(--text-secondary)] max-w-[344px] sm:max-w-md mx-auto leading-relaxed text-balance">
            Listings from 999.md, Proimobil &amp; CasaMare on one map, with parcel boundaries and
            price history.
          </p>

          <div className="mt-7 relative">
            <div className="flex items-center bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-full p-1.5 pill-shadow">
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                className="ml-3 shrink-0 text-[var(--text-muted)]"
                aria-hidden="true"
              >
                <circle cx="11" cy="11" r="7" />
                <path d="M20 20l-3.5-3.5" />
              </svg>
              <input
                type="text"
                autoComplete="off"
                value={filters.q}
                onChange={(e) => {
                  setFilters((cur) => ({ ...cur, q: e.target.value }));
                  setAcOpen(true);
                  setAcIndex(-1);
                }}
                onFocus={() => {
                  if (blurTimer.current) window.clearTimeout(blurTimer.current);
                  setAcOpen(true);
                }}
                onBlur={() => {
                  blurTimer.current = window.setTimeout(() => setAcOpen(false), 140);
                }}
                onKeyDown={handleQueryKeyDown}
                placeholder="Village, street, or code"
                className="w-full min-w-0 px-2.5 py-2.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] bg-transparent focus:outline-none"
              />
              <button
                type="button"
                onClick={goSearch}
                className="px-5 py-2.5 rounded-full bg-[#FDBB30] hover:bg-[#F3B021] text-[#0F172A] text-sm font-semibold cursor-pointer whitespace-nowrap shrink-0 transition-colors"
              >
                Search
              </button>
            </div>
            {acOpen && renderAutocomplete()}
          </div>

          <div className="mt-3.5 text-sm">
            <Link
              to="/listings"
              className="font-semibold text-[var(--text-accent)] hover:text-[var(--text-accent-hover)] hover:underline underline-offset-4 tabular"
            >
              Browse all {formattedTotal} listings →
            </Link>
          </div>
        </div>

        <div className="flex-[0.75] min-h-7" aria-hidden="true" />

        <div className="relative w-full h-[252px] sm:h-[292px] flex items-start justify-center">
          {renderFanPolaroid(
            samples[1],
            'absolute z-10 top-6 right-[calc(50%+102px)] sm:right-[calc(50%+122px)] w-[192px] sm:w-[224px] -rotate-[7deg] hover:-translate-y-1.5 focus-visible:-translate-y-1.5',
            'fan-left'
          )}
          {renderFanPolaroid(
            samples[0],
            'relative z-20 w-[218px] sm:w-[258px] hover:-translate-y-1.5 focus-visible:-translate-y-1.5',
            'fan-center'
          )}
          {renderFanPolaroid(
            samples[2],
            'absolute z-10 top-6 left-[calc(50%+102px)] sm:left-[calc(50%+122px)] w-[192px] sm:w-[224px] rotate-[7deg] hover:-translate-y-1.5 focus-visible:-translate-y-1.5',
            'fan-right'
          )}
        </div>
      </section>

      {/* Desktop: Polaroid Daylight hero */}
      <section className="hidden lg:flex relative bg-[var(--bg-canvas)] px-8 py-14 min-h-[calc(100dvh-64px)] flex-col justify-center overflow-x-clip">
        <div className="w-full max-w-[1360px] mx-auto grid grid-cols-12 gap-6 items-center">
          <div className="col-span-3 flex flex-col items-center gap-5">
            {samples.length === 0
              ? leftRots.map((rot, idx) => (
                  <div
                    key={`pl-l-${idx}`}
                    className={
                      idx === 1 ? 'self-start -mt-3' : idx === 2 ? 'self-end -mt-3' : 'self-end'
                    }
                  >
                    {renderPlaceholderPolaroid(`pl-l-${idx}`, rot)}
                  </div>
                ))
              : leftItems.map((p, idx) => (
                  <div
                    key={p.id}
                    className={
                      idx === 1 ? 'self-start -mt-3' : idx === 2 ? 'self-end -mt-3' : 'self-end'
                    }
                  >
                    {renderPolaroid(p, leftRots[idx])}
                  </div>
                ))}
          </div>

          <div className="col-span-6 text-center px-2 space-y-5">
            <h1 className="text-5xl font-bold tracking-tight text-[var(--text-primary)] leading-[1.08]">
              Land for sale
              <br />
              in Moldova.
            </h1>
            <p className="text-base text-[var(--text-secondary)] max-w-md mx-auto leading-relaxed">
              Listings from 999.md, Proimobil &amp; CasaMare on one map, with parcel boundaries and
              price history.
            </p>

            <div className="max-w-2xl mx-auto relative">
              <div className="flex flex-row items-center bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-full p-1.5 pill-shadow">
                <div className="relative flex-1 min-w-0 flex items-center">
                  <svg
                    width="15"
                    height="15"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    className="ml-3 shrink-0 text-[var(--text-muted)]"
                    aria-hidden="true"
                  >
                    <circle cx="11" cy="11" r="7" />
                    <path d="M20 20l-3.5-3.5" />
                  </svg>
                  <input
                    type="text"
                    autoComplete="off"
                    value={filters.q}
                    onChange={(e) => {
                      setFilters((cur) => ({ ...cur, q: e.target.value }));
                      setAcOpen(true);
                      setAcIndex(-1);
                    }}
                    onFocus={() => {
                      if (blurTimer.current) window.clearTimeout(blurTimer.current);
                      setAcOpen(true);
                      setAreaOpen(false);
                    }}
                    onBlur={() => {
                      blurTimer.current = window.setTimeout(() => setAcOpen(false), 140);
                    }}
                    onKeyDown={handleQueryKeyDown}
                    placeholder="Village, street, or cadastral code"
                    className="w-full min-w-0 px-2.5 py-2.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] bg-transparent focus:outline-none"
                  />
                </div>

                <div className="w-px h-6 bg-[var(--border-default)]" />

                <div className="relative w-[132px] shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      setAreaOpen((o) => !o);
                      setAcOpen(false);
                    }}
                    className={`w-full px-3 py-2.5 text-sm text-center cursor-pointer truncate ${
                      areaSummary(filters.minArea, filters.maxArea, filters.areaUnit)
                        ? 'text-[var(--text-primary)] font-medium'
                        : 'text-[var(--text-secondary)]'
                    }`}
                  >
                    {areaText}
                  </button>
                  {areaOpen && renderAreaPopover()}
                </div>

                <div className="w-px h-6 bg-[var(--border-default)]" />

                <select
                  aria-label="Currency"
                  value={filters.currency}
                  onChange={(e) =>
                    setFilters((cur) => ({ ...cur, currency: e.target.value as CurrencyFilter }))
                  }
                  className="px-3 py-2.5 text-sm text-[var(--text-secondary)] bg-transparent focus:outline-none cursor-pointer shrink-0"
                >
                  <option value="EUR">EUR</option>
                  <option value="MDL">MDL</option>
                  <option value="USD">USD</option>
                </select>

                <button
                  type="button"
                  disabled={Boolean(areaError)}
                  onClick={goSearch}
                  className="px-6 py-2.5 rounded-full bg-[#FDBB30] hover:bg-[#F3B021] disabled:opacity-50 disabled:cursor-not-allowed text-[#0F172A] text-sm font-semibold cursor-pointer whitespace-nowrap shrink-0"
                >
                  Search
                </button>
              </div>

              {acOpen && renderAutocomplete()}
            </div>

            <div className="flex flex-wrap items-center justify-center text-sm pt-1">
              <Link
                to="/listings"
                className="font-semibold text-[var(--text-accent)] hover:text-[var(--text-accent-hover)] hover:underline underline-offset-4 tabular"
              >
                Browse all {formattedTotal} listings →
              </Link>
            </div>
          </div>

          <div className="col-span-3 flex flex-col items-center gap-5">
            {samples.length === 0
              ? rightRots.map((rot, idx) => (
                  <div
                    key={`pl-r-${idx}`}
                    className={
                      idx === 1 ? 'self-end -mt-3' : idx === 2 ? 'self-start -mt-3' : 'self-start'
                    }
                  >
                    {renderPlaceholderPolaroid(`pl-r-${idx}`, rot)}
                  </div>
                ))
              : rightItems.map((p, idx) => (
                  <div
                    key={p.id}
                    className={
                      idx === 1 ? 'self-end -mt-3' : idx === 2 ? 'self-start -mt-3' : 'self-start'
                    }
                  >
                    {renderPolaroid(p, rightRots[idx])}
                  </div>
                ))}
          </div>
        </div>
      </section>
    </>
  );
}
