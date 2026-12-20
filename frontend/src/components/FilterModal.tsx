import { useEffect, useMemo, useState } from 'react';
import { fetchListings } from '../api';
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
  ALL_PORTALS,
  ALL_TERRAIN_TYPES,
  type AreaUnit,
  type CurrencyFilter,
  type LocationKind,
  type PortalKey,
  type TerrainType,
} from '../types';

export function FilterModal() {
  const { filters, setFilters, resetFilters, filtersOpen, setFiltersOpen, rates, facets } =
    useFilters();
  const { saved } = useSavedStore();
  const [matchCount, setMatchCount] = useState<number | null>(null);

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
    if (!filtersOpen) return;
    if (hasError) {
      setMatchCount(null);
      return;
    }
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => {
      fetchListings(filters, {
        page: 0,
        size: 1,
        savedIds: saved.map((s) => s.id),
        signal: ctrl.signal,
      })
        .then((res) => setMatchCount(res.total))
        .catch(() => {
          // ignore aborted requests
        });
    }, 180);
    return () => {
      window.clearTimeout(timer);
      ctrl.abort();
    };
  }, [filtersOpen, filters, saved, hasError]);

  const availableCommunes = useMemo(() => {
    if (filters.district) {
      return facets.communes
        .filter((c) => c.district.toLowerCase() === filters.district.toLowerCase())
        .map((c) => ({ name: c.name, count: c.count }));
    }
    const merged = new Map<string, number>();
    for (const c of facets.communes) {
      merged.set(c.name, (merged.get(c.name) ?? 0) + Number(c.count));
    }
    return [...merged.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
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

  const curBtn = (val: CurrencyFilter, label: string) => (
    <button
      key={val}
      type="button"
      onClick={() => switchCurrency(val)}
      className={`px-3.5 py-1.5 rounded-lg text-xs font-medium cursor-pointer border transition-colors ${
        filters.currency === val
          ? 'bg-[var(--seg-active-bg)] border-[var(--seg-active-border)] text-[var(--seg-active-text)]'
          : 'bg-[var(--bg-surface)] border-[var(--border-strong)] text-[var(--text-body)] hover:bg-[var(--bg-subtle)]'
      }`}
    >
      {label}
    </button>
  );

  const kindOptions: { key: LocationKind; label: string; desc: string }[] = [
    { key: 'exact_parcel', label: 'Exact parcel', desc: 'Confirmed cadastral outline' },
    { key: 'portion', label: 'Portion', desc: 'Part of a larger parcel' },
    { key: 'approximate', label: 'Approximate', desc: 'Radius around ad pin' },
    { key: 'village', label: 'Locality only', desc: 'No map pin provided' },
  ];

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
        className="w-full max-w-xl bg-[var(--bg-surface)] border-t sm:border border-[var(--border-strong)] rounded-t-2xl sm:rounded-xl map-card-shadow flex flex-col max-h-[92dvh] sm:max-h-[90vh] overflow-hidden"
      >
        <div className="px-4 sm:px-5 py-3.5 sm:py-4 border-b border-[var(--border-default)] flex items-center justify-between">
          <h2 id="filters-title" className="text-base font-bold text-[var(--text-primary)]">
            Filters
          </h2>
          <button
            type="button"
            aria-label="Close filters"
            onClick={() => setFiltersOpen(false)}
            className="w-8 h-8 rounded-full hover:bg-[var(--bg-muted)] text-[var(--text-secondary)] text-lg cursor-pointer flex items-center justify-center"
          >
            ×
          </button>
        </div>

        <div className="p-4 sm:p-5 overflow-y-auto space-y-5">
          <section className="space-y-2.5">
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">Place</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="text-xs text-[var(--text-secondary)] space-y-1">
                <span>District</span>
                <select
                  value={filters.district}
                  onChange={(e) => handleDistrictChange(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-sm text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent-solid)] cursor-pointer"
                >
                  <option value="">All districts</option>
                  {facets.districts.map((d) => (
                    <option key={d.name} value={d.name}>
                      {d.name} ({fmtNum(Number(d.count))})
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-xs text-[var(--text-secondary)] space-y-1">
                <span>City / village</span>
                <select
                  value={filters.commune}
                  onChange={(e) => setFilters((cur) => ({ ...cur, commune: e.target.value }))}
                  className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-sm text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent-solid)] cursor-pointer"
                >
                  <option value="">All cities &amp; villages</option>
                  {availableCommunes.map((c) => (
                    <option key={c.name} value={c.name}>
                      {c.name} ({fmtNum(c.count)})
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </section>

          <section className="space-y-2.5 pt-4 border-t border-[var(--border-subtle)]">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">Terrain type</h3>
              <span className="text-xs text-[var(--text-muted)]">
                {filters.terrainTypes.length === 0 ? 'All types' : `${filters.terrainTypes.length} selected`}
              </span>
            </div>
            <div className="flex flex-wrap gap-2">
              {ALL_TERRAIN_TYPES.map((t) => {
                const active = filters.terrainTypes.includes(t);
                const count = terrainCounts.get(t);
                return (
                  <button
                    key={t}
                    type="button"
                    onClick={() => toggleTerrain(t)}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer transition-colors ${
                      active
                        ? 'border-[var(--accent-solid)] bg-[var(--bg-accent-soft)] text-[var(--text-accent)]'
                        : 'border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-body)] hover:bg-[var(--bg-subtle)]'
                    }`}
                  >
                    <span>{terrainLabel(t)}</span>
                    {count != null && (
                      <span className="text-[11px] font-mono text-[var(--text-muted)] tabular">
                        {fmtNum(count)}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </section>

          <section className="space-y-2.5 pt-4 border-t border-[var(--border-subtle)]">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">Price &amp; currency</h3>
              <span className="text-xs text-[var(--text-muted)] tabular">
                All ads normalized · 1 € = {rates.mdl_per_unit.EUR.toFixed(2)} MDL
              </span>
            </div>
            <div className="flex flex-wrap gap-2">
              {curBtn('EUR', 'EUR')}
              {curBtn('MDL', 'MDL')}
              {curBtn('USD', 'USD')}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <label className="text-xs text-[var(--text-secondary)] space-y-1">
                <span>Min price ({curSym})</span>
                <input
                  type="text"
                  inputMode="numeric"
                  autoComplete="off"
                  value={filters.minPrice}
                  onChange={(e) =>
                    setFilters((cur) => ({ ...cur, minPrice: sanitizeIntInput(e.target.value) }))
                  }
                  placeholder="Any"
                  aria-invalid={Boolean(priceError)}
                  className={`w-full px-3 py-2 rounded-lg border bg-[var(--bg-surface)] text-sm font-mono text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none ${
                    priceError
                      ? 'border-[var(--text-danger)] focus:border-[var(--text-danger)]'
                      : 'border-[var(--border-strong)] focus:border-[var(--accent-solid)]'
                  }`}
                />
              </label>
              <label className="text-xs text-[var(--text-secondary)] space-y-1">
                <span>Max price ({curSym})</span>
                <input
                  type="text"
                  inputMode="numeric"
                  autoComplete="off"
                  value={filters.maxPrice}
                  onChange={(e) =>
                    setFilters((cur) => ({ ...cur, maxPrice: sanitizeIntInput(e.target.value) }))
                  }
                  placeholder="Any"
                  aria-invalid={Boolean(priceError)}
                  className={`w-full px-3 py-2 rounded-lg border bg-[var(--bg-surface)] text-sm font-mono text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none ${
                    priceError
                      ? 'border-[var(--text-danger)] focus:border-[var(--text-danger)]'
                      : 'border-[var(--border-strong)] focus:border-[var(--accent-solid)]'
                  }`}
                />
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
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">Area range</h3>
              <div className="inline-flex rounded-lg bg-[var(--pill-track-bg)] p-0.5 border border-[var(--border-default)] text-xs">
                <button
                  type="button"
                  onClick={() => switchAreaUnit('m2')}
                  className={`px-3 py-1 rounded-md cursor-pointer ${
                    filters.areaUnit === 'm2'
                      ? 'bg-[var(--pill-knob-bg)] text-[var(--text-primary)] font-semibold shadow-sm'
                      : 'text-[var(--text-secondary)]'
                  }`}
                >
                  m²
                </button>
                <button
                  type="button"
                  onClick={() => switchAreaUnit('ari')}
                  className={`px-3 py-1 rounded-md cursor-pointer ${
                    filters.areaUnit === 'ari'
                      ? 'bg-[var(--pill-knob-bg)] text-[var(--text-primary)] font-semibold shadow-sm'
                      : 'text-[var(--text-secondary)]'
                  }`}
                >
                  ari
                </button>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <label className="text-xs text-[var(--text-secondary)] space-y-1">
                <span>Min {unitLbl}</span>
                <input
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  value={filters.minArea}
                  onChange={(e) =>
                    setFilters((cur) => ({ ...cur, minArea: sanitizeDecimalInput(e.target.value) }))
                  }
                  placeholder="Any"
                  aria-invalid={Boolean(areaError)}
                  className={`w-full px-3 py-2 rounded-lg border bg-[var(--bg-surface)] text-sm font-mono text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none ${
                    areaError
                      ? 'border-[var(--text-danger)] focus:border-[var(--text-danger)]'
                      : 'border-[var(--border-strong)] focus:border-[var(--accent-solid)]'
                  }`}
                />
              </label>
              <label className="text-xs text-[var(--text-secondary)] space-y-1">
                <span>Max {unitLbl}</span>
                <input
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  value={filters.maxArea}
                  onChange={(e) =>
                    setFilters((cur) => ({ ...cur, maxArea: sanitizeDecimalInput(e.target.value) }))
                  }
                  placeholder="Any"
                  aria-invalid={Boolean(areaError)}
                  className={`w-full px-3 py-2 rounded-lg border bg-[var(--bg-surface)] text-sm font-mono text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none ${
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
          </section>

          <section className="space-y-2.5 pt-4 border-t border-[var(--border-subtle)]">
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">Location</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {kindOptions.map((opt) => {
                const checked = filters.kinds.includes(opt.key);
                return (
                  <label
                    key={opt.key}
                    className={`flex items-start gap-2.5 p-2.5 rounded-lg border cursor-pointer ${
                      checked
                        ? 'border-[var(--accent-solid)] bg-[var(--bg-accent-soft)]'
                        : 'border-[var(--border-default)] bg-[var(--bg-surface)] hover:bg-[var(--bg-subtle)]'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleKind(opt.key)}
                      className="mt-0.5 accent-[var(--accent-solid)]"
                    />
                    <span className="min-w-0">
                      <span className="block text-xs font-semibold text-[var(--text-primary)]">{opt.label}</span>
                      <span className="block text-xs text-[var(--text-muted)]">{opt.desc}</span>
                    </span>
                  </label>
                );
              })}
            </div>
          </section>

          <section className="space-y-2.5 pt-4 border-t border-[var(--border-subtle)]">
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">Portals</h3>
            <div className="flex flex-wrap gap-2">
              {ALL_PORTALS.map((portal) => {
                const checked = filters.portals.includes(portal);
                return (
                  <label
                    key={portal}
                    className={`inline-flex items-center gap-2 px-3 py-2 rounded-lg border text-xs font-medium cursor-pointer ${
                      checked
                        ? 'border-[var(--accent-solid)] bg-[var(--bg-accent-soft)] text-[var(--text-accent)]'
                        : 'border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-body)] hover:bg-[var(--bg-subtle)]'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => togglePortal(portal)}
                      className="accent-[var(--accent-solid)]"
                    />
                    <span>{portalLabel(portal)}</span>
                  </label>
                );
              })}
            </div>
          </section>

          <section className="space-y-2.5 pt-4 border-t border-[var(--border-subtle)]">
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">Only show</h3>
            <div className="flex flex-wrap gap-x-5 gap-y-2 text-xs text-[var(--text-body)]">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={filters.dropsOnly}
                  onChange={(e) => setFilters((cur) => ({ ...cur, dropsOnly: e.target.checked }))}
                  className="accent-[var(--accent-solid)]"
                />
                <span>Price drops</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={filters.dupsOnly}
                  onChange={(e) => setFilters((cur) => ({ ...cur, dupsOnly: e.target.checked }))}
                  className="accent-[var(--accent-solid)]"
                />
                <span>Multiple portals</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={filters.savedOnly}
                  onChange={(e) => setFilters((cur) => ({ ...cur, savedOnly: e.target.checked }))}
                  className="accent-[var(--accent-solid)]"
                />
                <span>Saved only ({saved.length})</span>
              </label>
            </div>
          </section>
        </div>

        <div className="px-4 sm:px-5 py-3.5 sm:py-4 border-t border-[var(--border-default)] flex items-center justify-between gap-3 bg-[var(--bg-surface)]">
          <button
            type="button"
            onClick={() => resetFilters(true)}
            className="text-xs sm:text-sm font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] underline underline-offset-2 cursor-pointer"
          >
            Reset
          </button>
          <button
            type="button"
            disabled={hasError}
            onClick={() => setFiltersOpen(false)}
            className="px-5 py-2.5 rounded-lg bg-[var(--btn-dark-bg)] hover:bg-[var(--btn-dark-hover)] disabled:opacity-45 disabled:cursor-not-allowed text-[var(--btn-dark-text)] text-xs sm:text-sm font-semibold cursor-pointer tabular"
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
