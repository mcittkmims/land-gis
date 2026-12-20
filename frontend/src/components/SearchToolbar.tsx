import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { fetchSuggestions } from '../api';
import { useFilters } from '../filterContext';
import { areaSummary, kindShort, portalLabel, priceSummary, terrainLabel } from '../format';
import { ALL_KINDS, ALL_PORTALS, type SortKey, type SuggestionItem } from '../types';

interface SearchToolbarProps {
  context: 'explore' | 'listings';
  resultCount?: number;
  exploreMapOnly?: boolean;
  onExploreMapOnly?: (val: boolean) => void;
  mobileExploreView?: 'map' | 'list';
  onMobileExploreView?: (val: 'map' | 'list') => void;
  listingsView?: 'grid' | 'table';
  onListingsView?: (val: 'grid' | 'table') => void;
}

export function SearchToolbar({
  context,
  resultCount,
  exploreMapOnly,
  onExploreMapOnly,
  mobileExploreView,
  onMobileExploreView,
  listingsView,
  onListingsView,
}: SearchToolbarProps) {
  const { filters, setFilters, resetFilters, activeFilterCount, setFiltersOpen } = useFilters();
  const navigate = useNavigate();
  const [acOpen, setAcOpen] = useState(false);
  const [acItems, setAcItems] = useState<SuggestionItem[]>([]);
  const [acIndex, setAcIndex] = useState(-1);
  const blurTimer = useRef<number | null>(null);

  const isExplore = context === 'explore';

  useEffect(() => {
    if (!acOpen) return;
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => {
      fetchSuggestions(filters.q, ctrl.signal)
        .then(setAcItems)
        .catch(() => {
          // ignore aborted requests
        });
    }, 180);
    return () => {
      window.clearTimeout(timer);
      ctrl.abort();
    };
  }, [acOpen, filters.q]);

  const pickSuggestion = (item: SuggestionItem) => {
    setAcOpen(false);
    setAcIndex(-1);
    if (item.listingId) {
      navigate(`/plot/${item.listingId}`);
      return;
    }
    setFilters((cur) => ({ ...cur, q: item.query }));
  };

  const chips: { key: string; label: string; clear: () => void }[] = [];
  if (filters.q.trim()) {
    chips.push({
      key: 'q',
      label: `Search: "${filters.q.trim()}"`,
      clear: () => setFilters((cur) => ({ ...cur, q: '' })),
    });
  }
  if (filters.district.trim()) {
    chips.push({
      key: 'district',
      label: `District: ${filters.district.trim()}`,
      clear: () => setFilters((cur) => ({ ...cur, district: '' })),
    });
  }
  if (filters.commune.trim()) {
    chips.push({
      key: 'commune',
      label: `City: ${filters.commune.trim()}`,
      clear: () => setFilters((cur) => ({ ...cur, commune: '' })),
    });
  }
  if (filters.terrainTypes.length > 0) {
    chips.push({
      key: 'terrainTypes',
      label: `Terrain: ${filters.terrainTypes.map(terrainLabel).join(', ')}`,
      clear: () => setFilters((cur) => ({ ...cur, terrainTypes: [] })),
    });
  }
  if (filters.currency !== 'EUR') {
    chips.push({
      key: 'currency',
      label: `Currency: ${filters.currency}`,
      clear: () => setFilters((cur) => ({ ...cur, currency: 'EUR' })),
    });
  }
  const pSum = priceSummary(filters.minPrice, filters.maxPrice, filters.currency);
  if (pSum) {
    chips.push({
      key: 'price',
      label: `Price: ${pSum}`,
      clear: () => setFilters((cur) => ({ ...cur, minPrice: '', maxPrice: '' })),
    });
  }
  const aSum = areaSummary(filters.minArea, filters.maxArea, filters.areaUnit);
  if (aSum) {
    chips.push({
      key: 'area',
      label: `Area: ${aSum}`,
      clear: () => setFilters((cur) => ({ ...cur, minArea: '', maxArea: '' })),
    });
  }
  if (filters.kinds.length !== ALL_KINDS.length) {
    chips.push({
      key: 'kinds',
      label: filters.kinds.length === 0 ? 'Location: None' : filters.kinds.map(kindShort).join(', '),
      clear: () => setFilters((cur) => ({ ...cur, kinds: [...ALL_KINDS] })),
    });
  }
  if (filters.portals.length !== ALL_PORTALS.length) {
    chips.push({
      key: 'portals',
      label:
        filters.portals.length === 0
          ? 'Portals: None'
          : `Portals: ${filters.portals.map(portalLabel).join(', ')}`,
      clear: () => setFilters((cur) => ({ ...cur, portals: [...ALL_PORTALS] })),
    });
  }
  if (filters.dropsOnly) {
    chips.push({
      key: 'dropsOnly',
      label: 'Price drops',
      clear: () => setFilters((cur) => ({ ...cur, dropsOnly: false })),
    });
  }
  if (filters.dupsOnly) {
    chips.push({
      key: 'dupsOnly',
      label: 'Multiple portals',
      clear: () => setFilters((cur) => ({ ...cur, dupsOnly: false })),
    });
  }
  if (filters.savedOnly) {
    chips.push({
      key: 'savedOnly',
      label: 'Saved only',
      clear: () => setFilters((cur) => ({ ...cur, savedOnly: false })),
    });
  }

  const wrapCls = isExplore
    ? 'px-3.5 sm:px-5 py-2.5 sm:py-3 flex flex-col sm:flex-row sm:flex-wrap sm:items-center sm:justify-between gap-2 sm:gap-2.5'
    : 'max-w-[1280px] mx-auto px-3.5 sm:px-8 py-2.5 sm:py-3.5 flex flex-col sm:flex-row sm:flex-wrap sm:items-center sm:justify-between gap-2 sm:gap-3';

  return (
    <>
      <div className="border-b border-[var(--border-default)] bg-[var(--bg-surface)]">
        <div className={wrapCls}>
          <div className="flex w-full sm:flex-1 sm:min-w-[240px] sm:max-w-xl items-center gap-2 relative">
            <div className="relative flex-1 min-w-0">
              <svg
                width="15"
                height="15"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                className="absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none text-[var(--text-muted)]"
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
                    if (acIndex >= 0 && acItems[acIndex]) {
                      pickSuggestion(acItems[acIndex]);
                    } else {
                      setAcOpen(false);
                    }
                  }
                }}
                placeholder="Village, street, or cadastral code..."
                className={`w-full pl-9 pr-8 py-2 rounded-lg border border-[var(--border-strong)] ${
                  isExplore
                    ? 'bg-[var(--bg-subtle)] focus:bg-[var(--bg-surface)]'
                    : 'bg-[var(--bg-surface)]'
                } focus:border-[var(--accent-solid)] text-xs sm:text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none`}
              />
              {filters.q && (
                <button
                  type="button"
                  aria-label="Clear search"
                  onClick={() => {
                    setFilters((cur) => ({ ...cur, q: '' }));
                    setAcOpen(false);
                  }}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)] text-sm cursor-pointer px-1"
                >
                  ×
                </button>
              )}

              {acOpen && (
                <div
                  className="absolute left-0 right-0 top-full mt-2 z-50 bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-xl map-card-shadow overflow-hidden py-1.5"
                  role="listbox"
                >
                  {acItems.length === 0 ? (
                    <div className="px-3.5 py-2 text-xs text-[var(--text-muted)]">
                      {filters.q.trim()
                        ? `Press Enter to search "${filters.q.trim()}"`
                        : 'Type a village, street, or cadastral code'}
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
                        <span className="min-w-0 flex items-center gap-2.5">
                          <svg
                            width="14"
                            height="14"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2"
                            className="shrink-0 text-[var(--text-muted)]"
                            aria-hidden="true"
                          >
                            <circle cx="11" cy="11" r="7" />
                            <path d="M20 20l-3.5-3.5" />
                          </svg>
                          <span className="text-xs sm:text-sm font-medium truncate">{s.label}</span>
                        </span>
                        <span className="text-xs text-[var(--text-muted)] whitespace-nowrap shrink-0 tabular">
                          {s.meta}
                        </span>
                      </button>
                    ))
                  )}
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => {
                setAcOpen(false);
                setFiltersOpen(true);
              }}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border text-xs sm:text-sm font-medium cursor-pointer whitespace-nowrap ${
                activeFilterCount > 0
                  ? 'border-[var(--accent-solid)] bg-[var(--bg-accent-soft)] text-[var(--text-accent)]'
                  : 'border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-canvas)]'
              }`}
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                aria-hidden="true"
              >
                <line x1="4" y1="6" x2="20" y2="6" />
                <line x1="7" y1="12" x2="17" y2="12" />
                <line x1="10" y1="18" x2="14" y2="18" />
              </svg>
              <span>Filters</span>
              {activeFilterCount > 0 && (
                <span className="px-1.5 py-0.5 rounded bg-[var(--accent-solid)] text-[var(--accent-solid-text)] text-xs font-mono leading-none tabular">
                  {activeFilterCount}
                </span>
              )}
            </button>
          </div>

          <div className="flex w-full sm:w-auto items-center justify-between sm:justify-end gap-2 sm:gap-2.5 text-xs">
            {!isExplore && typeof resultCount === 'number' && (
              <span className="hidden sm:inline text-xs text-[var(--text-muted)] tabular whitespace-nowrap">
                {resultCount.toLocaleString('en-US').replace(/,/g, ' ')}{' '}
                {resultCount === 1 ? 'listing' : 'listings'}
              </span>
            )}
            <label className="sr-only" htmlFor={`sort-${context}`}>
              Sort
            </label>
            <select
              id={`sort-${context}`}
              value={filters.sort}
              onChange={(e) => setFilters((cur) => ({ ...cur, sort: e.target.value as SortKey }))}
              className="flex-1 sm:flex-none min-w-0 max-w-[210px] px-2.5 sm:px-3 py-1.5 sm:py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent-solid)] cursor-pointer"
            >
              <option value="newest">Sort: Newest</option>
              <option value="price_asc">Price: Low to high</option>
              <option value="price_desc">Price: High to low</option>
              <option value="area_desc">Largest area</option>
              <option value="ppm_asc">Price / m²: Low to high</option>
            </select>

            {isExplore ? (
              <>
                <div className="inline-flex lg:hidden rounded-lg bg-[var(--bg-surface)] p-0.5 border border-[var(--border-strong)] shrink-0">
                  <button
                    type="button"
                    onClick={() => onMobileExploreView?.('map')}
                    className={`px-3 py-1 rounded-md cursor-pointer transition-colors ${
                      mobileExploreView !== 'list'
                        ? 'bg-[var(--seg-active-bg)] text-[var(--seg-active-text)] font-medium'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    Map
                  </button>
                  <button
                    type="button"
                    onClick={() => onMobileExploreView?.('list')}
                    className={`px-3 py-1 rounded-md cursor-pointer transition-colors ${
                      mobileExploreView === 'list'
                        ? 'bg-[var(--seg-active-bg)] text-[var(--seg-active-text)] font-medium'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    List
                  </button>
                </div>
                <div className="hidden lg:inline-flex rounded-lg bg-[var(--pill-track-bg)] p-0.5 border border-[var(--border-default)] shrink-0">
                  <button
                    type="button"
                    onClick={() => onExploreMapOnly?.(false)}
                    className={`px-3 py-1 rounded-md cursor-pointer transition-colors ${
                      !exploreMapOnly
                        ? 'bg-[var(--pill-knob-bg)] text-[var(--text-primary)] font-semibold shadow-sm'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    Split
                  </button>
                  <button
                    type="button"
                    onClick={() => onExploreMapOnly?.(true)}
                    className={`px-3 py-1 rounded-md cursor-pointer transition-colors ${
                      exploreMapOnly
                        ? 'bg-[var(--pill-knob-bg)] text-[var(--text-primary)] font-semibold shadow-sm'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    Full Map
                  </button>
                </div>
              </>
            ) : (
              <div className="inline-flex rounded-lg bg-[var(--bg-surface)] p-0.5 border border-[var(--border-strong)] shrink-0">
                <button
                  type="button"
                  onClick={() => onListingsView?.('grid')}
                  className={`px-3 py-1 rounded-md cursor-pointer transition-colors ${
                    listingsView === 'grid'
                      ? 'bg-[var(--seg-active-bg)] text-[var(--seg-active-text)] font-medium'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  Grid
                </button>
                <button
                  type="button"
                  onClick={() => onListingsView?.('table')}
                  className={`px-3 py-1 rounded-md cursor-pointer transition-colors ${
                    listingsView === 'table'
                      ? 'bg-[var(--seg-active-bg)] text-[var(--seg-active-text)] font-medium'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  Table
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {chips.length > 0 && (
        <div className="border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]">
          <div
            className={`${
              isExplore ? 'px-4 sm:px-5 py-2' : 'max-w-[1280px] mx-auto px-4 sm:px-8 py-2.5'
            } flex flex-wrap items-center gap-2 text-xs`}
          >
            {chips.map((c) => (
              <button
                key={c.key}
                type="button"
                onClick={c.clear}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[var(--bg-accent-soft)] border border-[var(--border-accent)] text-[var(--text-accent)] font-medium cursor-pointer hover:bg-[var(--bg-accent-hover)]"
              >
                <span>{c.label}</span>
                <span aria-hidden="true">×</span>
              </button>
            ))}
            <button
              type="button"
              onClick={() => resetFilters(true)}
              className="px-2 py-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)] underline underline-offset-2 cursor-pointer"
            >
              Clear all
            </button>
          </div>
        </div>
      )}
    </>
  );
}
