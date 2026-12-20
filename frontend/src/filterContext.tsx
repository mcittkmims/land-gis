import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { fetchFacets, fetchRates } from './api';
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
}

const FilterContext = createContext<FilterContextValue | null>(null);

export function FilterProvider({ children }: { children: ReactNode }) {
  const [filters, setFilters] = useState<FilterState>(() => defaultFilters());
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [prevBrowsePath, setPrevBrowsePath] = useState('/listings');
  const [rates, setRates] = useState<ExchangeRates>(DEFAULT_RATES);
  const [facets, setFacets] = useState<ListingFacets>(EMPTY_FACETS);

  useEffect(() => {
    const ctrl = new AbortController();
    fetchRates(ctrl.signal)
      .then((r) => {
        if (r?.mdl_per_unit?.EUR > 0 && r?.mdl_per_unit?.USD > 0) {
          setRates(r);
        }
      })
      .catch(() => {});
    fetchFacets(ctrl.signal)
      .then((f) => {
        if (f && Array.isArray(f.districts)) {
          setFacets(f);
        }
      })
      .catch(() => {});
    return () => ctrl.abort();
  }, []);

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
    }),
    [filters, resetFilters, filtersOpen, activeFilterCount, prevBrowsePath, rates, facets]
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
