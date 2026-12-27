import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { fetchFacets, fetchRates } from './api';
import { asFailure, type Failure } from './failures';
import { DEFAULT_RATES } from './format';
import { ALL_KINDS, ALL_PORTALS, type ExchangeRates, type FilterState, type ListingFacets } from './types';

const EMPTY_FACETS: ListingFacets = { districts: [], communes: [], terrain_types: [] };

export function defaultFilters(): FilterState {
  return {
    q: '',
    district: '',
    commune: '',
    terrainTypes: [],
    currency: 'EUR',
    minPrice: '',
    maxPrice: '',
    areaUnit: 'ari',
    minArea: '',
    maxArea: '',
    kinds: [...ALL_KINDS],
    portals: [...ALL_PORTALS],
    dropsOnly: false,
    dupsOnly: false,
    savedOnly: false,
    sort: 'newest',
  };
}

export function countActiveFilters(f: FilterState): number {
  let c = 0;
  if (f.q.trim()) c++;
  if (f.district.trim()) c++;
  if (f.commune.trim()) c++;
  if (f.terrainTypes.length > 0) c++;
  if (f.currency !== 'EUR') c++;
  if (f.minPrice.trim() || f.maxPrice.trim()) c++;
  if (f.minArea.trim() || f.maxArea.trim()) c++;
  if (f.kinds.length !== ALL_KINDS.length) c++;
  if (f.portals.length !== ALL_PORTALS.length) c++;
  if (f.dropsOnly) c++;
  if (f.dupsOnly) c++;
  if (f.savedOnly) c++;
  return c;
}

interface FilterContextValue {
  filters: FilterState;
  setFilters: React.Dispatch<React.SetStateAction<FilterState>>;
  resetFilters: (keepSort?: boolean) => void;
  filtersOpen: boolean;
  setFiltersOpen: (open: boolean) => void;
  activeFilterCount: number;
  prevBrowsePath: string;
  setPrevBrowsePath: (path: string) => void;
  rates: ExchangeRates;
  facets: ListingFacets;
  facetsError: Failure | null;
  retryFacets: () => void;
}

const FilterContext = createContext<FilterContextValue | null>(null);

export function FilterProvider({ children }: { children: ReactNode }) {
  const [filters, setFilters] = useState<FilterState>(() => defaultFilters());
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [prevBrowsePath, setPrevBrowsePath] = useState('/listings');
  const [rates, setRates] = useState<ExchangeRates>(DEFAULT_RATES);
  const [facets, setFacets] = useState<ListingFacets>(EMPTY_FACETS);
  const [facetsError, setFacetsError] = useState<Failure | null>(null);
  const [facetsAttempt, setFacetsAttempt] = useState(0);
  const retryFacets = useCallback(() => setFacetsAttempt(n => n + 1), []);

  useEffect(() => {
    const ctrl = new AbortController();
    fetchRates(ctrl.signal)
      .then((r) => {
        if (r?.mdl_per_unit?.EUR > 0 && r?.mdl_per_unit?.USD > 0) {
          setRates(r);
        }
      })
      .catch(() => {});
    return () => ctrl.abort();
  }, []);

  useEffect(() => {
    const ctrl = new AbortController();
    setFacetsError(null);
    fetchFacets(ctrl.signal)
      .then((f) => {
        if (ctrl.signal.aborted) return;
        if (!Array.isArray(f?.districts) || !Array.isArray(f.communes) || !Array.isArray(f.terrain_types)) {
          setFacetsError(asFailure(null));
          return;
        }
        setFacets(f);
      })
      .catch(e => { if (!ctrl.signal.aborted) setFacetsError(asFailure(e)); });
    return () => ctrl.abort();
  }, [facetsAttempt]);

  const resetFilters = useCallback((keepSort = true) => {
    setFilters((cur) => {
      const next = defaultFilters();
      if (keepSort) next.sort = cur.sort;
      return next;
    });
  }, []);

  const activeFilterCount = useMemo(() => countActiveFilters(filters), [filters]);

  const value = useMemo(
    () => ({
      filters,
      setFilters,
      resetFilters,
      filtersOpen,
      setFiltersOpen,
      activeFilterCount,
      prevBrowsePath,
      setPrevBrowsePath,
      rates,
      facets,
      facetsError,
      retryFacets,
    }),
    [filters, resetFilters, filtersOpen, activeFilterCount, prevBrowsePath, rates, facets, facetsError, retryFacets]
  );

  return <FilterContext.Provider value={value}>{children}</FilterContext.Provider>;
}

export function useFilters(): FilterContextValue {
  const ctx = useContext(FilterContext);
  if (!ctx) {
    throw new Error('useFilters must be used inside FilterProvider');
  }
  return ctx;
}
