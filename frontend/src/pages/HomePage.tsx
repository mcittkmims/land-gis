import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { fetchHealth, fetchListings, fetchSuggestions } from '../api';
import { AerialParcelThumb } from '../components/AerialParcelThumb';
import { useFilters, defaultFilters } from '../filterContext';
import {
  areaSummary,
  convertPrice,
  displayLocality,
  fmtShortPrice,
  parseNumericInput,
  sanitizeDecimalInput,
  validateRange,
} from '../format';
import type { AreaUnit, CurrencyFilter, ExchangeRates, ListingSummary, SuggestionItem } from '../types';

function selectHomeSamples(
  parcelItems: ListingSummary[],
  approxItems: ListingSummary[]
): ListingSummary[] {
  const validParcels = parcelItems.filter((p) => p.parcel_geojson != null);
  const validExact = validParcels.filter((p) => p.location_kind === 'exact_parcel');
  const preferredExact = validExact.filter(
    (p) =>
      p.price != null &&
      p.parcel_area_m2 != null &&
      p.parcel_area_m2 >= 400 &&
      p.parcel_area_m2 <= 5000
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

export function HomePage() {
  const { filters, setFilters, setPrevBrowsePath, rates } = useFilters();
  const navigate = useNavigate();
  const [samples, setSamples] = useState<ListingSummary[]>([]);
  const [totalCount, setTotalCount] = useState<number>(6602);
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
        setSamples(selectHomeSamples(parcelRes.items, approxRes.items));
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
    setFilters((cur) => ({ ...cur, q: s.query }));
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

  const areaText =
    areaSummary(filters.minArea, filters.maxArea, filters.areaUnit) ||
    `Min–max ${filters.areaUnit === 'ari' ? 'ari' : 'm²'}`;

  const renderPolaroid = (p: ListingSummary, rotCls: string) => {
    const cap = polaroidCaption(p, filters.currency, rates);
    return (
      <Link
        key={p.id}
        to={`/plot/${p.id}`}
        className={`polaroid ${rotCls} block w-full lg:w-[198px] max-w-[198px] mx-auto text-left`}
      >
        <AerialParcelThumb listing={p} eager className="w-full aspect-[15/11]" />
        <div className="pt-2 text-center text-xs font-medium text-[var(--text-primary)] truncate">{cap}</div>
      </Link>
    );
  };

  const renderPlaceholderPolaroid = (key: string, rotCls: string) => (
    <div
      key={key}
      className={`polaroid ${rotCls} block w-full lg:w-[198px] max-w-[198px] mx-auto text-left`}
      aria-hidden="true"
    >
      <div className="w-full aspect-[15/11] bg-[var(--bg-skeleton)]" />
      <div className="pt-2.5 flex justify-center">
        <div className="h-3 w-24 rounded bg-[var(--bg-skeleton)]" />
      </div>
    </div>
  );

  const leftItems = [samples[0], samples[2], samples[3]].filter(Boolean) as ListingSummary[];
  const rightItems = [samples[1], samples[4], samples[5]].filter(Boolean) as ListingSummary[];
  const leftRots = ['rot-l1', 'rot-l2', 'rot-l3'];
  const rightRots = ['rot-r1', 'rot-r2', 'rot-r3'];

  return (
    <section className="relative bg-[var(--bg-canvas)] px-4 sm:px-8 pt-10 pb-8 sm:py-10 lg:py-12 min-h-[calc(100dvh-56px)] sm:min-h-[calc(100dvh-64px)] flex flex-col justify-center gap-7 lg:gap-0 overflow-x-clip">
      <div className="lg:hidden -mx-4 sm:-mx-8 px-4 sm:px-8 overflow-x-auto no-scrollbar">
        <div className="flex gap-3.5 snap-x snap-mandatory w-max py-2.5">
          {samples.length === 0
            ? [0, 1, 2].map((idx) => (
                <div
                  key={`pl-m-${idx}`}
                  className={`polaroid snap-start block w-[156px] sm:w-[196px] shrink-0 text-left ${
                    idx % 2 === 0 ? '-rotate-[1.6deg]' : 'rotate-[1.4deg]'
                  }`}
                  aria-hidden="true"
                >
                  <div className="w-full aspect-[15/11] bg-[var(--bg-skeleton)]" />
                  <div className="pt-2.5 flex justify-center">
                    <div className="h-3 w-24 rounded bg-[var(--bg-skeleton)]" />
                  </div>
                </div>
              ))
            : samples.map((p, idx) => {
                const cap = polaroidCaption(p, filters.currency, rates);
                return (
                  <Link
                    key={p.id}
                    to={`/plot/${p.id}`}
                    className={`polaroid snap-start block w-[156px] sm:w-[196px] shrink-0 text-left ${
                      idx % 2 === 0 ? '-rotate-[1.6deg]' : 'rotate-[1.4deg]'
                    }`}
                  >
                    <AerialParcelThumb listing={p} eager className="w-full aspect-[15/11]" />
                    <div className="pt-2 text-center text-xs font-medium text-[var(--text-primary)] truncate">
                      {cap}
                    </div>
                  </Link>
                );
              })}
        </div>
      </div>

      <div className="w-full max-w-[1360px] mx-auto grid grid-cols-1 lg:grid-cols-12 gap-6 items-center">
        <div className="hidden lg:flex lg:col-span-3 flex-col items-center gap-5">
          {samples.length === 0
            ? leftRots.map((rot, idx) => (
                <div
                  key={`pl-l-${idx}`}
                  className={idx === 1 ? 'self-start -mt-3' : idx === 2 ? 'self-end -mt-3' : 'self-end'}
                >
                  {renderPlaceholderPolaroid(`pl-l-${idx}`, rot)}
                </div>
              ))
            : leftItems.map((p, idx) => (
                <div
                  key={p.id}
                  className={idx === 1 ? 'self-start -mt-3' : idx === 2 ? 'self-end -mt-3' : 'self-end'}
                >
                  {renderPolaroid(p, leftRots[idx])}
                </div>
              ))}
        </div>

        <div className="lg:col-span-6 text-center px-0.5 sm:px-2 space-y-4 sm:space-y-5">
          <h1 className="text-[34px] sm:text-5xl font-bold tracking-tight text-[var(--text-primary)] leading-[1.08]">
            Land for sale
            <br />
            in Moldova.
          </h1>
          <p className="text-sm sm:text-base text-[var(--text-secondary)] max-w-[330px] sm:max-w-md mx-auto leading-relaxed">
            Listings from 999.md, Proimobil &amp; CasaMare on one map, with parcel boundaries and
            price history.
          </p>

          <div className="max-w-2xl mx-auto relative pt-1 sm:pt-0">
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 sm:gap-0 sm:bg-[var(--bg-surface)] sm:border sm:border-[var(--border-strong)] sm:rounded-full sm:p-1.5 sm:pill-shadow">
              <div className="relative flex-1 min-w-0 flex items-center h-12 sm:h-auto rounded-2xl sm:rounded-none bg-[var(--bg-surface)] sm:bg-transparent border border-[var(--border-strong)] sm:border-0 px-1 sm:px-0 pill-shadow sm:shadow-none">
                <svg
                  width="15"
                  height="15"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  className="ml-2.5 sm:ml-3 shrink-0 text-[var(--text-muted)]"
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
                  onKeyDown={(e) => {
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
                  }}
                  placeholder="Village, street, or cadastral code"
                  className="w-full min-w-0 px-2.5 py-2.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] bg-transparent focus:outline-none"
                />
              </div>

              <div className="hidden sm:block w-px h-6 bg-[var(--border-default)]" />

              <div className="flex items-center gap-2 sm:contents">
                <div className="relative flex-1 sm:flex-none sm:w-[132px] shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      setAreaOpen((o) => !o);
                      setAcOpen(false);
                    }}
                    className={`w-full h-11 sm:h-auto px-3 sm:py-2.5 rounded-xl sm:rounded-none bg-[var(--bg-surface)] sm:bg-transparent border border-[var(--border-strong)] sm:border-0 text-xs sm:text-sm text-center cursor-pointer truncate inline-flex items-center justify-center gap-1.5 ${
                      areaSummary(filters.minArea, filters.maxArea, filters.areaUnit)
                        ? 'text-[var(--text-primary)] font-medium'
                        : 'text-[var(--text-secondary)]'
                    }`}
                  >
                    <span className="truncate">{areaText}</span>
                    <svg
                      width="12"
                      height="12"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.2"
                      className="shrink-0 opacity-65 sm:hidden"
                      aria-hidden="true"
                    >
                      <path d="M6 9l6 6 6-6" />
                    </svg>
                  </button>
                  {areaOpen && (
                    <div className="absolute left-0 sm:left-1/2 sm:-translate-x-1/2 bottom-full mb-2 sm:bottom-auto sm:top-full sm:mt-2 z-50 w-64 max-w-[calc(100vw-2rem)] bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-xl map-card-shadow p-3.5 text-left space-y-3">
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
                  )}
                </div>

                <div className="hidden sm:block w-px h-6 bg-[var(--border-default)]" />

                <div className="flex items-center justify-center h-11 sm:h-auto px-3 sm:px-0 rounded-xl sm:rounded-none bg-[var(--bg-surface)] sm:bg-transparent border border-[var(--border-strong)] sm:border-0 shrink-0">
                  <select
                    aria-label="Currency"
                    value={filters.currency}
                    onChange={(e) =>
                      setFilters((cur) => ({ ...cur, currency: e.target.value as CurrencyFilter }))
                    }
                    className="sm:px-3 sm:py-2.5 text-xs sm:text-sm font-medium sm:font-normal text-[var(--text-primary)] sm:text-[var(--text-secondary)] bg-transparent focus:outline-none cursor-pointer"
                  >
                    <option value="EUR">EUR</option>
                    <option value="MDL">MDL</option>
                    <option value="USD">USD</option>
                  </select>
                </div>

                <button
                  type="button"
                  disabled={Boolean(areaError)}
                  onClick={goSearch}
                  className="px-6 h-11 sm:h-auto sm:py-2.5 rounded-xl sm:rounded-full bg-[#FDBB30] hover:bg-[#F3B021] disabled:opacity-50 disabled:cursor-not-allowed text-[#0F172A] text-sm font-semibold cursor-pointer whitespace-nowrap shrink-0"
                >
                  Search
                </button>
              </div>
            </div>

            {acOpen && (
              <div
                className="absolute left-0 right-0 bottom-full mb-2 sm:bottom-auto sm:top-full sm:mt-2 z-50 bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-xl map-card-shadow overflow-hidden py-1.5 text-left"
                role="listbox"
              >
                {acItems.length === 0 ? (
                  <div className="px-3.5 py-2 text-xs text-[var(--text-muted)]">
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
                      className={`w-full px-3.5 py-2 text-left flex items-center justify-between gap-3 cursor-pointer ${
                        idx === acIndex
                          ? 'bg-[var(--bg-accent-soft)] text-[var(--text-accent)]'
                          : 'hover:bg-[var(--bg-canvas)] text-[var(--text-primary)]'
                      }`}
                    >
                      <span className="text-xs sm:text-sm font-medium truncate">{s.label}</span>
                      <span className="text-xs text-[var(--text-muted)] whitespace-nowrap shrink-0 tabular">
                        {s.meta}
                      </span>
                    </button>
                  ))
                )}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-center text-sm pt-1">
            <Link
              to="/listings"
              className="font-semibold text-[var(--text-accent)] hover:text-[var(--text-accent-hover)] hover:underline underline-offset-4 tabular"
            >
              Browse all {totalCount.toLocaleString('en-US').replace(/,/g, ' ')} listings →
            </Link>
          </div>
        </div>

        <div className="hidden lg:flex lg:col-span-3 flex-col items-center gap-5">
          {samples.length === 0
            ? rightRots.map((rot, idx) => (
                <div
                  key={`pl-r-${idx}`}
                  className={idx === 1 ? 'self-end -mt-3' : idx === 2 ? 'self-start -mt-3' : 'self-start'}
                >
                  {renderPlaceholderPolaroid(`pl-r-${idx}`, rot)}
                </div>
              ))
            : rightItems.map((p, idx) => (
                <div
                  key={p.id}
                  className={idx === 1 ? 'self-end -mt-3' : idx === 2 ? 'self-start -mt-3' : 'self-start'}
                >
                  {renderPolaroid(p, rightRots[idx])}
                </div>
              ))}
        </div>
      </div>
    </section>
  );
}
