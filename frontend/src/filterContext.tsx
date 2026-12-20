import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { ALL_KINDS, ALL_PORTALS, type FilterState } from './types';

export function defaultFilters(): FilterState {
  return {
    q: '',
    currency: 'ALL',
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
  if (f.currency !== 'ALL') c++;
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
}

const FilterContext = createContext<FilterContextValue | null>(null);

export function FilterProvider({ children }: { children: ReactNode }) {
  const [filters, setFilters] = useState<FilterState>(() => defaultFilters());
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [prevBrowsePath, setPrevBrowsePath] = useState('/listings');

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
    }),
    [filters, resetFilters, filtersOpen, activeFilterCount, prevBrowsePath]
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
