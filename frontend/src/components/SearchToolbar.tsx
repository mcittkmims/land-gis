import { useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { PageLink, usePageNavigate } from '../navigation';
import { fetchSuggestions } from '../api';
import { useFilters } from '../filterContext';
import { areaSummary, kindShort, portalLabel, priceSummary, terrainLabel } from '../format';
import { ALL_KINDS, ALL_PORTALS, type MapBounds, type SortKey, type SuggestionItem } from '../types';
import { SearchSuggestions } from './SearchSuggestions';
import { ToolbarHost } from './Navbar';

const SORT_OPTIONS: { value: SortKey; short: string; label: string }[] = [
  { value: 'newest', short: 'Newest', label: 'Newest' },
  { value: 'price_asc', short: 'Price ↑', label: 'Price: low to high' },
  { value: 'price_desc', short: 'Price ↓', label: 'Price: high to low' },
  { value: 'area_desc', short: 'Area ↓', label: 'Largest area' },
  { value: 'ppm_asc', short: 'Price/m² ↑', label: 'Lowest price / m²' },
];

interface SearchToolbarProps {
  context: 'explore' | 'listings';
  exploreMapOnly?: boolean;
  onExploreMapOnly?: (val: boolean) => void;
  mobileExploreView?: 'map' | 'list';
  onMobileExploreView?: (val: 'map' | 'list') => void;
  listingsView?: 'grid' | 'table';
  onListingsView?: (val: 'grid' | 'table') => void;
  onJumpToBounds?: (bounds: MapBounds) => void;
}

export function SearchToolbar({
  context,
  exploreMapOnly,
  onExploreMapOnly,
  mobileExploreView,
  onMobileExploreView,
  listingsView,
  onListingsView,
  onJumpToBounds,
}: SearchToolbarProps) {
  const { filters, setFilters, resetFilters, setFiltersOpen } = useFilters();
  const navigate = usePageNavigate();
  const toolbarHost = useContext(ToolbarHost);
  const [acOpen, setAcOpen] = useState(false);
  const [acItems, setAcItems] = useState<SuggestionItem[]>([]);
  const [acIndex, setAcIndex] = useState(-1);
  const [sortOpen, setSortOpen] = useState(false);
  const sortWrap = useRef<HTMLDivElement>(null);
  const blurTimer = useRef<number | null>(null);

  const isExplore = context === 'explore';
  const activeSort = SORT_OPTIONS.find((o) => o.value === filters.sort) ?? SORT_OPTIONS[0];

  useEffect(() => {
    if (!sortOpen) return;
    const onDown = (e: PointerEvent) => {
      if (!sortWrap.current?.contains(e.target as Node)) setSortOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSortOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [sortOpen]);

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
    if (item.bounds) {
      // Jump directly to the street/place on the Explore map without restricting
      // results to ads that literally contain the street name in their text.
      setFilters((cur) => ({ ...cur, q: '' }));
      if (onJumpToBounds) {
        onJumpToBounds(item.bounds);
      } else {
        try {
          window.sessionStorage.setItem('landgis_pending_bounds', JSON.stringify(item.bounds));
        } catch {
          // ignore storage errors
        }
        navigate('/explore');
      }
      return;
    }
    setFilters((cur) => ({ ...cur, q: item.query }));
  };

  const chips: { key: string; label: string; clear: () => void }[] = [];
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
      label: filters.commune.trim(),
      clear: () => setFilters((cur) => ({ ...cur, commune: '' })),
    });
  }
  if (filters.terrainTypes.length > 0) {
    chips.push({
      key: 'terrainTypes',
      label: filters.terrainTypes.map(terrainLabel).join(', '),
      clear: () => setFilters((cur) => ({ ...cur, terrainTypes: [] })),
    });
  }
  if (filters.currency !== 'EUR') {
    chips.push({
      key: 'currency',
      label: filters.currency,
      clear: () => setFilters((cur) => ({ ...cur, currency: 'EUR' })),
    });
  }
  const pSum = priceSummary(filters.minPrice, filters.maxPrice, filters.currency);
  if (pSum) {
    chips.push({
      key: 'price',
      label: pSum,
      clear: () => setFilters((cur) => ({ ...cur, minPrice: '', maxPrice: '' })),
    });
  }
  const aSum = areaSummary(filters.minArea, filters.maxArea, filters.areaUnit);
  if (aSum) {
    chips.push({
      key: 'area',
      label: aSum,
      clear: () => setFilters((cur) => ({ ...cur, minArea: '', maxArea: '' })),
    });
  }
  if (filters.kinds.length !== ALL_KINDS.length) {
    chips.push({
      key: 'kinds',
      label: filters.kinds.length === 0 ? 'No location types selected' : filters.kinds.map(kind => kindShort(kind)).join(', '),
      clear: () => setFilters((cur) => ({ ...cur, kinds: [...ALL_KINDS] })),
    });
  }
  if (filters.portals.length !== ALL_PORTALS.length) {
    chips.push({
      key: 'portals',
      label:
        filters.portals.length === 0
          ? 'No sites selected'
          : filters.portals.map(portalLabel).join(', '),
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
      label: 'Multiple sites',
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

  const sortMenu = (
    <div ref={sortWrap} className="sort-menu relative shrink-0">
      <button
        type="button"
        id={`sort-${context}`}
        aria-haspopup="listbox"
        aria-expanded={sortOpen}
        aria-label={`Sort: ${activeSort.label}`}
        onClick={() => {
          setSortOpen((o) => !o);
          setAcOpen(false);
        }}
        className="browse-sort inline-flex items-center gap-1.5 px-3 py-2 rounded-full text-[13px] font-medium text-[var(--text-primary)] hover:text-[var(--text-accent)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#fdbb30] cursor-pointer whitespace-nowrap transition-colors"
      >
        <span>{activeSort.short}</span>
        <svg
          width="12"
          height="12"
          viewBox="0 0 12 12"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          className={`text-[var(--text-secondary)] transition-transform duration-150 ${sortOpen ? 'rotate-180' : ''}`}
        >
          <path d="m2.5 4.25 3.5 3.5 3.5-3.5" />
        </svg>
      </button>
      {sortOpen && (
        <div
          role="listbox"
          aria-label="Sort listings"
          className="hero-popover absolute left-0 sm:left-auto sm:right-0 top-full mt-2 z-50 w-44 rounded-2xl p-1.5 text-left"
        >
          {SORT_OPTIONS.map((opt) => {
            const active = filters.sort === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                role="option"
                aria-selected={active}
                onClick={() => {
                  setFilters((cur) => ({ ...cur, sort: opt.value }));
                  setSortOpen(false);
                }}
                className={`hero-option w-full px-3 py-1.5 rounded-xl flex items-center justify-between gap-2 text-xs font-medium cursor-pointer ${
                  active ? 'is-active' : ''
                }`}
              >
                <span>{opt.label}</span>
                {active && (
                  <svg
                    width="13"
                    height="13"
                    viewBox="0 0 16 16"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.3"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                    className="shrink-0 text-[#fdbb30]"
                  >
                    <path d="M3.5 8.5 6.5 11.5 12.5 4.5" />
                  </svg>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );

  // Only the controls join the wide header. Filter chips stay with the results.
  const controls = (
    <div className="browse-toolbar">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 sm:gap-4">
        <form
          role="search"
          autoComplete="off"
          onSubmit={(e) => {
            e.preventDefault();
            setAcOpen(false);
          }}
          className="browse-search flex w-full sm:flex-1 sm:min-w-0 items-center relative"
        >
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
              type="search"
              name="search"
              inputMode="search"
              enterKeyHint="search"
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              data-1p-ignore="true"
              data-lpignore="true"
              data-bwignore="true"
              data-form-type="search"
              value={filters.q}
              onChange={(e) => {
                setFilters((cur) => ({ ...cur, q: e.target.value }));
                setAcOpen(true);
                setAcIndex(-1);
              }}
              onFocus={() => {
                if (blurTimer.current) window.clearTimeout(blurTimer.current);
                setSortOpen(false);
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
                    e.preventDefault();
                    pickSuggestion(acItems[acIndex]);
                  } else {
                    setAcOpen(false);
                  }
                }
              }}
              aria-label="Search plots by locality or parcel"
              placeholder="Location or parcel"
              className="toolbar-query w-full pl-9 pr-7 py-2 text-base sm:text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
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
          </div>
          {toolbarHost && sortMenu}
          {acOpen && <SearchSuggestions items={acItems} activeIndex={acIndex} onPick={pickSuggestion} />}
          <button
            type="button"
            onClick={() => {
              setAcOpen(false);
              setFiltersOpen(true);
            }}
            className="action-gold"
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
            {chips.length > 0 && (
              <span className="px-1.5 py-1 rounded-full bg-[#10243a] text-white text-xs leading-none tabular">
                {chips.length}
              </span>
            )}
          </button>
        </form>
        <div className="browse-views flex w-full sm:w-auto items-center justify-between sm:justify-end gap-1.5 sm:gap-2.5 text-xs">
          {!toolbarHost && sortMenu}
          {isExplore ? (
            <>
              <div className="inline-flex lg:hidden view-switch shrink-0">
                <button
                  type="button"
                  aria-pressed={mobileExploreView !== 'list'}
                  onClick={() => onMobileExploreView?.('map')}
                >
                  Map
                </button>
                <button
                  type="button"
                  aria-pressed={mobileExploreView === 'list'}
                  onClick={() => onMobileExploreView?.('list')}
                >
                  List
                </button>
              </div>
              <div className="hidden lg:inline-flex view-switch shrink-0">
                <button
                  type="button"
                  aria-pressed={!exploreMapOnly}
                  onClick={() => onExploreMapOnly?.(false)}
                >
                  Split
                </button>
                <button
                  type="button"
                  aria-pressed={exploreMapOnly}
                  onClick={() => onExploreMapOnly?.(true)}
                >
                  Full map
                </button>
              </div>
            </>
          ) : (
            <div className="inline-flex view-switch shrink-0">
              <button
                type="button"
                aria-pressed={listingsView === 'grid'}
                onClick={() => onListingsView?.('grid')}
              >
                Grid
              </button>
              <button
                type="button"
                aria-pressed={listingsView === 'table'}
                onClick={() => onListingsView?.('table')}
              >
                Table
              </button>
              <PageLink to="/explore" className="lg:hidden">Map</PageLink>
            </div>
          )}
        </div>
      </div>
    </div>
  );

  return (
    <>
      {toolbarHost ? createPortal(controls, toolbarHost) : controls}
      {chips.length > 0 && (
        <div className="browse-filters">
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
                aria-label={`Remove filter ${c.label}`}
                className="filter-chip inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[var(--text-primary)] font-medium cursor-pointer hover:border-[#df9f15]"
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
