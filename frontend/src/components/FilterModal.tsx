import { useEffect, useMemo, useRef, useState } from 'react';
import { fetchListings } from '../api';
import { asFailure, type Failure } from '../failures';
import { ErrorState } from './ErrorState';
import { KindDot } from './BrandLogo';
import { useFilters } from '../filterContext';
import {
  convertPrice,
  currencySymbol,
  fmtNum,
  parseNumericInput,
  portalLabel,
  sanitizeDecimalInput,
  sanitizeIntInput,
  terrainLabel,
  validateRange,
} from '../format';
import { useSavedStore } from '../savedStore';
import {
  ALL_KINDS,
  ALL_PORTALS,
  ALL_TERRAIN_TYPES,
  type AreaUnit,
  type CurrencyFilter,
  type LocationKind,
  type PortalKey,
  type TerrainType,
} from '../types';

interface SelectOption {
  value: string;
  label: string;
  count?: number;
}

function FilterSelect({
  label,
  value,
  placeholder,
  options,
  searchable,
  onChange,
}: {
  label: string;
  value: string;
  placeholder: string;
  options: SelectOption[];
  searchable?: boolean;
  onChange: (next: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) {
      setQuery('');
      return;
    }
    const onDown = (e: PointerEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter((o) => o.label.toLowerCase().includes(q));
  }, [options, query]);

  const currentLabel = options.find((o) => o.value === value)?.label ?? '';

  return (
    <div ref={wrapRef} className="relative space-y-1.5">
      <span className="block text-xs font-medium text-[var(--text-secondary)]">{label}</span>
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className={`hero-input w-full px-3.5 py-2.5 rounded-full text-sm flex items-center justify-between gap-2 text-left cursor-pointer ${
          currentLabel ? 'text-[var(--text-primary)] font-medium' : 'text-[var(--text-muted)]'
        }`}
      >
        <span className="truncate">{currentLabel || placeholder}</span>
        <svg
          width="13"
          height="13"
          viewBox="0 0 12 12"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          className={`shrink-0 text-[var(--text-secondary)] transition-transform duration-150 ${open ? 'rotate-180' : ''}`}
        >
          <path d="m2.5 4.25 3.5 3.5 3.5-3.5" />
        </svg>
      </button>

      {open && (
        <div
          role="listbox"
          aria-label={label}
          className="hero-popover absolute left-0 right-0 top-full mt-1.5 z-30 rounded-2xl overflow-hidden"
        >
          {searchable && options.length > 10 && (
            <div className="p-2 border-b border-[var(--border-subtle)]">
              <input
                type="search"
                inputMode="search"
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                data-1p-ignore="true"
                data-lpignore="true"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={`Filter ${label.toLowerCase()}…`}
                className="hero-input w-full px-3 py-1.5 rounded-full text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
              />
            </div>
          )}
          <div className="thin-scrollbar overflow-y-auto max-h-56 p-1.5 space-y-0.5">
            {!query.trim() && (
              <button
                type="button"
                role="option"
                aria-selected={!value}
                onClick={() => {
                  onChange('');
                  setOpen(false);
                }}
                className={`hero-option w-full px-3 py-2 rounded-xl text-xs flex items-center justify-between gap-2 cursor-pointer ${
                  !value ? 'is-active font-semibold' : ''
                }`}
              >
                <span>{placeholder}</span>
              </button>
            )}
            {filtered.map((opt) => {
              const active = opt.value === value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="option"
                  aria-selected={active}
                  onClick={() => {
                    onChange(opt.value);
                    setOpen(false);
                  }}
                  className={`hero-option w-full px-3 py-2 rounded-xl text-xs flex items-center justify-between gap-2 cursor-pointer ${
                    active ? 'is-active font-semibold' : ''
                  }`}
                >
                  <span className="truncate">{opt.label}</span>
                  {opt.count != null && (
                    <span className="text-[11px] text-[var(--text-muted)] tabular shrink-0">
                      {fmtNum(opt.count)}
                    </span>
                  )}
                </button>
              );
            })}
            {filtered.length === 0 && (
              <div className="px-3 py-2.5 text-xs text-[var(--text-muted)]">No matches</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

const KIND_OPTIONS: { key: LocationKind; label: string }[] = [
  { key: 'exact_parcel', label: 'Exact parcel' },
  { key: 'portion', label: 'Portion' },
  { key: 'approximate', label: 'Approximate' },
  { key: 'village', label: 'Locality only' },
];

export function FilterModal() {
  const { filters, setFilters, resetFilters, filtersOpen, setFiltersOpen, rates, facets, facetsError, retryFacets } =
    useFilters();
  const { saved } = useSavedStore();
  const [matchCount, setMatchCount] = useState<number | null>(null);
  const [countError, setCountError] = useState<Failure | null>(null);
  const [countAttempt, setCountAttempt] = useState(0);

  const priceError = validateRange(filters.minPrice, filters.maxPrice, 'price');
  const areaError = validateRange(filters.minArea, filters.maxArea, 'area');
  const hasError = Boolean(priceError || areaError);

  useEffect(() => {
    if (!filtersOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFiltersOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [filtersOpen, setFiltersOpen]);

  useEffect(() => {
    setMatchCount(null);
    setCountError(null);
    if (!filtersOpen || hasError) return;
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => {
      fetchListings(filters, {
        page: 0,
        size: 1,
        savedIds: saved.map((s) => s.id),
        signal: ctrl.signal,
      })
        .then(res => { if (!ctrl.signal.aborted) setMatchCount(res.total); })
        .catch(e => { if (!ctrl.signal.aborted) setCountError(asFailure(e)); });
    }, 180);
    return () => {
      window.clearTimeout(timer);
      ctrl.abort();
    };
  }, [filtersOpen, filters, saved, hasError, countAttempt]);

  const districtOptions = useMemo<SelectOption[]>(
    () =>
      facets.districts.map((d) => ({
        value: d.name,
        label: d.name,
        count: Number(d.count),
      })),
    [facets.districts]
  );

  const communeOptions = useMemo<SelectOption[]>(() => {
    if (filters.district) {
      return facets.communes
        .filter((c) => c.district.toLowerCase() === filters.district.toLowerCase())
        .map((c) => ({ value: c.name, label: c.name, count: Number(c.count) }));
    }
    const merged = new Map<string, number>();
    for (const c of facets.communes) {
      merged.set(c.name, (merged.get(c.name) ?? 0) + Number(c.count));
    }
    return [...merged.entries()]
      .map(([name, count]) => ({ value: name, label: name, count }))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  }, [facets.communes, filters.district]);

  const terrainCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const t of facets.terrain_types) {
      map.set(t.key, Number(t.count));
    }
    return map;
  }, [facets.terrain_types]);

  if (!filtersOpen) return null;

  const unitLbl = filters.areaUnit === 'ari' ? 'ari' : 'm²';
  const curSym = currencySymbol(filters.currency) || filters.currency;

  const hasActiveFilters = Boolean(
    filters.district ||
      filters.commune ||
      filters.terrainTypes.length > 0 ||
      filters.minPrice ||
      filters.maxPrice ||
      filters.minArea ||
      filters.maxArea ||
      filters.currency !== 'EUR' ||
      filters.kinds.length !== ALL_KINDS.length ||
      filters.portals.length !== ALL_PORTALS.length ||
      filters.dropsOnly ||
      filters.dupsOnly ||
      filters.savedOnly
  );

  const switchCurrency = (nextCur: CurrencyFilter) => {
    if (nextCur === filters.currency) return;
    const convert = (raw: string) => {
      const n = parseNumericInput(raw);
      if (n == null) return '';
      const out = convertPrice(n, filters.currency, nextCur, rates);
      return out != null ? String(out) : raw;
    };
    setFilters((cur) => ({
      ...cur,
      currency: nextCur,
      minPrice: convert(cur.minPrice),
      maxPrice: convert(cur.maxPrice),
    }));
  };

  const switchAreaUnit = (nextUnit: AreaUnit) => {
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

  const toggleKind = (kind: LocationKind) => {
    setFilters((cur) => ({
      ...cur,
      kinds: cur.kinds.includes(kind)
        ? cur.kinds.filter((k) => k !== kind)
        : [...cur.kinds, kind],
    }));
  };

  const togglePortal = (portal: PortalKey) => {
    setFilters((cur) => ({
      ...cur,
      portals: cur.portals.includes(portal)
        ? cur.portals.filter((p) => p !== portal)
        : [...cur.portals, portal],
    }));
  };

  const toggleTerrain = (t: TerrainType) => {
    setFilters((cur) => ({
      ...cur,
      terrainTypes: cur.terrainTypes.includes(t)
        ? cur.terrainTypes.filter((x) => x !== t)
        : [...cur.terrainTypes, t],
    }));
  };

  const handleDistrictChange = (nextDistrict: string) => {
    setFilters((cur) => {
      let nextCommune = cur.commune;
      if (nextDistrict && nextCommune) {
        const stillValid = facets.communes.some(
          (c) =>
            c.district.toLowerCase() === nextDistrict.toLowerCase() &&
            c.name.toLowerCase() === nextCommune.toLowerCase()
        );
        if (!stillValid) nextCommune = '';
      }
      return { ...cur, district: nextDistrict, commune: nextCommune };
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 filter-backdrop flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) setFiltersOpen(false);
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="filters-title"
        className="filter-dialog w-full max-w-lg rounded-t-3xl sm:rounded-3xl flex flex-col max-h-[90dvh] overflow-hidden"
      >
        <div className="px-5 py-4 border-b border-[var(--border-subtle)] flex items-center justify-between gap-3">
          <h2 id="filters-title" className="text-lg tracking-tight font-bold text-[var(--text-primary)]">
            Filters
          </h2>
          <button
            type="button"
            aria-label="Close filters"
            onClick={() => setFiltersOpen(false)}
            className="w-8 h-8 rounded-full hover:bg-[var(--bg-muted)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer flex items-center justify-center transition-colors"
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" aria-hidden="true">
              <path d="M4 4l8 8M12 4l-8 8" />
            </svg>
          </button>
        </div>

        <div className="thin-scrollbar p-5 overflow-y-auto overscroll-contain space-y-5">
          {facetsError ? (
            <ErrorState variant="notice" failure={facetsError} context="Location filters are unavailable."
              retry={retryFacets} />
          ) : <section className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <FilterSelect
              label="District"
              value={filters.district}
              placeholder="All districts"
              options={districtOptions}
              searchable
              onChange={handleDistrictChange}
            />
            <FilterSelect
              label="City or village"
              value={filters.commune}
              placeholder="All localities"
              options={communeOptions}
              searchable
              onChange={(next) => setFilters((cur) => ({ ...cur, commune: next }))}
            />
          </section>}

          <section className="space-y-2.5 pt-4 border-t border-[var(--border-subtle)]">
            <h3 className="text-xs font-semibold text-[var(--text-secondary)]">Land use</h3>
            <div className="flex flex-wrap gap-2">
              {ALL_TERRAIN_TYPES.map((t) => {
                const active = filters.terrainTypes.includes(t);
                const count = terrainCounts.get(t);
                return (
                  <button
                    key={t}
                    type="button"
                    aria-pressed={active}
                    onClick={() => toggleTerrain(t)}
                    className="filter-pill"
                  >
                    <span>{terrainLabel(t)}</span>
                    {count != null && (
                      <span className="text-[11px] opacity-65 tabular">{fmtNum(count)}</span>
                    )}
                  </button>
                );
              })}
            </div>
          </section>

          <section className="space-y-2.5 pt-4 border-t border-[var(--border-subtle)]">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-[var(--text-secondary)]">Price</h3>
              <div className="view-switch inline-flex">
                {(['EUR', 'MDL', 'USD'] as CurrencyFilter[]).map((code) => (
                  <button
                    key={code}
                    type="button"
                    onClick={() => switchCurrency(code)}
                    aria-pressed={filters.currency === code}
                  >
                    {code}
                  </button>
                ))}
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <label className="relative block">
                <span className="sr-only">Min price ({curSym})</span>
                <input
                  type="text"
                  inputMode="numeric"
                  autoComplete="off"
                  data-1p-ignore="true"
                  value={filters.minPrice}
                  onChange={(e) =>
                    setFilters((cur) => ({ ...cur, minPrice: sanitizeIntInput(e.target.value) }))
                  }
                  placeholder="Min"
                  aria-invalid={Boolean(priceError)}
                  className={`hero-input w-full pl-3.5 pr-8 py-2.5 rounded-full text-sm tabular text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none ${
                    priceError ? 'hero-input-error' : ''
                  }`}
                />
                <span className="pointer-events-none absolute right-3.5 top-1/2 -translate-y-1/2 text-xs text-[var(--text-muted)]">
                  {curSym}
                </span>
              </label>
              <label className="relative block">
                <span className="sr-only">Max price ({curSym})</span>
                <input
                  type="text"
                  inputMode="numeric"
                  autoComplete="off"
                  data-1p-ignore="true"
                  value={filters.maxPrice}
                  onChange={(e) =>
                    setFilters((cur) => ({ ...cur, maxPrice: sanitizeIntInput(e.target.value) }))
                  }
                  placeholder="Max"
                  aria-invalid={Boolean(priceError)}
                  className={`hero-input w-full pl-3.5 pr-8 py-2.5 rounded-full text-sm tabular text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none ${
                    priceError ? 'hero-input-error' : ''
                  }`}
                />
                <span className="pointer-events-none absolute right-3.5 top-1/2 -translate-y-1/2 text-xs text-[var(--text-muted)]">
                  {curSym}
                </span>
              </label>
            </div>
            {priceError && (
              <p role="alert" className="text-xs text-[var(--text-danger)]">
                {priceError}
              </p>
            )}
          </section>

          <section className="space-y-2.5 pt-4 border-t border-[var(--border-subtle)]">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-[var(--text-secondary)]">Area</h3>
              <div className="view-switch inline-flex">
                <button
                  type="button"
                  onClick={() => switchAreaUnit('m2')}
                  aria-pressed={filters.areaUnit === 'm2'}
                >
                  m²
                </button>
                <button
                  type="button"
                  onClick={() => switchAreaUnit('ari')}
                  aria-pressed={filters.areaUnit === 'ari'}
                >
                  ari
                </button>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <label className="relative block">
                <span className="sr-only">Min area ({unitLbl})</span>
                <input
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  data-1p-ignore="true"
                  value={filters.minArea}
                  onChange={(e) =>
                    setFilters((cur) => ({ ...cur, minArea: sanitizeDecimalInput(e.target.value) }))
                  }
                  placeholder="Min"
                  aria-invalid={Boolean(areaError)}
                  className={`hero-input w-full pl-3.5 pr-10 py-2.5 rounded-full text-sm tabular text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none ${
                    areaError ? 'hero-input-error' : ''
                  }`}
                />
                <span className="pointer-events-none absolute right-3.5 top-1/2 -translate-y-1/2 text-xs text-[var(--text-muted)]">
                  {unitLbl}
                </span>
              </label>
              <label className="relative block">
                <span className="sr-only">Max area ({unitLbl})</span>
                <input
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  data-1p-ignore="true"
                  value={filters.maxArea}
                  onChange={(e) =>
                    setFilters((cur) => ({ ...cur, maxArea: sanitizeDecimalInput(e.target.value) }))
                  }
                  placeholder="Max"
                  aria-invalid={Boolean(areaError)}
                  className={`hero-input w-full pl-3.5 pr-10 py-2.5 rounded-full text-sm tabular text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none ${
                    areaError ? 'hero-input-error' : ''
                  }`}
                />
                <span className="pointer-events-none absolute right-3.5 top-1/2 -translate-y-1/2 text-xs text-[var(--text-muted)]">
                  {unitLbl}
                </span>
              </label>
            </div>
            {areaError && (
              <p role="alert" className="text-xs text-[var(--text-danger)]">
                {areaError}
              </p>
            )}
          </section>

          <section className="space-y-2.5 pt-4 border-t border-[var(--border-subtle)]">
            <h3 className="text-xs font-semibold text-[var(--text-secondary)]">Map accuracy</h3>
            <div className="flex flex-wrap gap-2">
              {KIND_OPTIONS.map((opt) => {
                const active = filters.kinds.includes(opt.key);
                return (
                  <button
                    key={opt.key}
                    type="button"
                    aria-pressed={active}
                    onClick={() => toggleKind(opt.key)}
                    className="filter-pill"
                  >
                    <KindDot kind={opt.key} />
                    <span>{opt.label}</span>
                  </button>
                );
              })}
            </div>
          </section>

          <section className="space-y-2.5 pt-4 border-t border-[var(--border-subtle)]">
            <h3 className="text-xs font-semibold text-[var(--text-secondary)]">Sources</h3>
            <div className="flex flex-wrap gap-2">
              {ALL_PORTALS.map((portal) => {
                const active = filters.portals.includes(portal);
                return (
                  <button
                    key={portal}
                    type="button"
                    aria-pressed={active}
                    onClick={() => togglePortal(portal)}
                    className="filter-pill"
                  >
                    <span>{portalLabel(portal)}</span>
                  </button>
                );
              })}
            </div>
          </section>

          <section className="space-y-2.5 pt-4 border-t border-[var(--border-subtle)]">
            <h3 className="text-xs font-semibold text-[var(--text-secondary)]">Options</h3>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                aria-pressed={filters.dropsOnly}
                onClick={() => setFilters((cur) => ({ ...cur, dropsOnly: !cur.dropsOnly }))}
                className="filter-pill"
              >
                Price drops
              </button>
              <button
                type="button"
                aria-pressed={filters.dupsOnly}
                onClick={() => setFilters((cur) => ({ ...cur, dupsOnly: !cur.dupsOnly }))}
                className="filter-pill"
              >
                Multiple sites
              </button>
              <button
                type="button"
                aria-pressed={filters.savedOnly}
                onClick={() => setFilters((cur) => ({ ...cur, savedOnly: !cur.savedOnly }))}
                className="filter-pill"
              >
                <span>Saved</span>
                {saved.length > 0 && (
                  <span className="text-[11px] opacity-65 tabular">{saved.length}</span>
                )}
              </button>
            </div>
          </section>
        </div>

        {countError && !facetsError && (
          <ErrorState variant="notice" failure={countError} context="Couldn’t count matching plots."
            retry={() => setCountAttempt(n => n + 1)} />
        )}
        <div className="px-5 py-3.5 border-t border-[var(--border-subtle)] flex items-center justify-between gap-3">
          <button
            type="button"
            disabled={!hasActiveFilters}
            onClick={() => resetFilters(true)}
            className="text-sm font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-35 disabled:cursor-default cursor-pointer transition-colors"
          >
            Reset
          </button>
          <button
            type="button"
            disabled={hasError}
            onClick={() => setFiltersOpen(false)}
            className="action-gold tabular"
          >
            {matchCount == null
              ? 'Show plots'
              : `Show ${matchCount.toLocaleString('en-US').replace(/,/g, ' ')} ${matchCount === 1 ? 'plot' : 'plots'}`}
          </button>
        </div>
      </div>
    </div>
  );
}
