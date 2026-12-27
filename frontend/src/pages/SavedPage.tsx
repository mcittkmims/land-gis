import { ErrorState } from '../components/ErrorState';
import { Failure, asFailure } from '../failures';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { PageLink, usePageNavigate } from '../navigation';
import { fetchListingsByIds } from '../api';
import { AerialParcelThumb } from '../components/AerialParcelThumb';
import { BookmarkIcon, KindDot } from '../components/BrandLogo';
import { PriceSparkline } from '../components/PriceHistoryChart';
import { defaultFilters, useFilters } from '../filterContext';
import {
  computeDeltaPct,
  displayLocality,
  displaySubarea,
  fmtDelta,
  fmtDisplayPrice,
  fmtNum,
  fmtPerM2,
  fmtShortPrice,
  formatPortalList,
  kindLabel,
  perM2Value,
} from '../format';
import { useSavedStore } from '../savedStore';
import type { ListingSummary } from '../types';

export function SavedPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const mode = searchParams.get('mode') === 'compare' ? 'compare' : 'list';
  const navigate = usePageNavigate();
  const { filters, setFilters, setPrevBrowsePath, rates } = useFilters();
  const { saved, removeSaved, updateNote, clearAll } = useSavedStore();

  const [attempt, setAttempt] = useState(0);
  const retry = () => setAttempt(n => n + 1);
  const [error, setError] = useState<Failure | null>(null);
  const [records, setRecords] = useState<ListingSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [excludedIds, setExcludedIds] = useState<number[]>([]);
  const [pickerOpen, setPickerOpen] = useState(false);
  const pickerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setPrevBrowsePath('/saved');
  }, [setPrevBrowsePath]);

  useEffect(() => {
    const savedSet = new Set(saved.map((s) => s.id));
    setExcludedIds((cur) => cur.filter((id) => savedSet.has(id)));
  }, [saved]);

  useEffect(() => {
    if (!pickerOpen) return;
    const onDown = (e: PointerEvent) => {
      if (!pickerRef.current?.contains(e.target as Node)) setPickerOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPickerOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [pickerOpen]);

  const savedIdsKey = useMemo(() => saved.map((s) => s.id).join(','), [saved]);

  useEffect(() => {
    setError(null);
    if (saved.length === 0) {
      setRecords([]);
      setExcludedIds([]);
      return;
    }
    const ctrl = new AbortController();
    setLoading(true);
    fetchListingsByIds(
      saved.map((s) => s.id),
      ctrl.signal,
      filters.currency
    )
      .then((res) => { if (!ctrl.signal.aborted) setRecords(res.items); })
      .catch((e) => { if (!ctrl.signal.aborted) setError(asFailure(e)); })
      .finally(() => {
        if (!ctrl.signal.aborted) setLoading(false);
      });
    return () => ctrl.abort();
  }, [savedIdsKey, filters.currency, attempt]);

  const items = useMemo(() => {
    const byId = new Map(records.map((r) => [r.id, r]));
    return saved
      .map((entry) => ({ entry, plot: byId.get(entry.id) }))
      .filter((x): x is { entry: (typeof saved)[number]; plot: ListingSummary } => Boolean(x.plot));
  }, [saved, records]);

  const setMode = (next: 'list' | 'compare') => {
    setPickerOpen(false);
    setSearchParams(next === 'compare' ? { mode: 'compare' } : {});
  };

  const toggleSelected = (id: number) => {
    setExcludedIds((cur) =>
      cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]
    );
  };

  const showOnMap = () => {
    const next = defaultFilters();
    next.savedOnly = true;
    setFilters(next);
    navigate('/explore');
  };

  const excludedSet = useMemo(() => new Set(excludedIds), [excludedIds]);
  const activeCompare = useMemo(
    () => items.filter((x) => !excludedSet.has(x.plot.id)),
    [items, excludedSet]
  );

  const compareStats = useMemo(() => {
    const prices = activeCompare
      .map((x) => fmtDisplayPrice(x.plot.price, x.plot.currency, filters.currency, rates).value)
      .filter((v): v is number => v != null && v > 0);
    const ppms = activeCompare
      .map((x) => {
        const d = fmtDisplayPrice(x.plot.price, x.plot.currency, filters.currency, rates);
        return perM2Value(d.value, x.plot.area_m2);
      })
      .filter((v): v is number => v != null);
    const areas = activeCompare
      .map((x) => x.plot.area_m2)
      .filter((v): v is number => v != null && v > 0);

    const bestPrice =
      prices.length >= 2 && new Set(prices).size > 1 ? Math.min(...prices) : null;
    const bestPpm =
      ppms.length >= 2 && new Set(ppms).size > 1 ? Math.min(...ppms) : null;
    const largestArea =
      areas.length >= 2 && new Set(areas).size > 1 ? Math.max(...areas) : null;
    return { bestPrice, bestPpm, largestArea };
  }, [activeCompare, filters.currency, rates]);

  if (saved.length === 0) {
    return (
      <div className="empty-saved">
        <div className="text-center px-4">
          <span className="inline-flex mb-5 rounded-full bg-[#ffce66] p-4 text-[#10243a]">
            <BookmarkIcon filled={false} size={29} />
          </span>
          <h1 className="text-3xl font-bold tracking-tight mb-6">No saved plots</h1>
          <PageLink to="/listings" className="action-gold">Browse listings</PageLink>
        </div>
        <div className="saved-landscape" aria-hidden="true" />
      </div>
    );
  }

  if (error && !items.length) return <ErrorState failure={error} retry={retry} />;

  const skeletonCount = Math.min(saved.length, 6);

  return (
    <div className="saved-page max-w-[1280px] mx-auto px-4 sm:px-8 py-5 sm:py-8">
      <div className="space-y-6">
        <div className="grid grid-cols-[1fr_auto] items-center gap-4 sm:grid-cols-[1fr_auto_auto]">
          <div className="flex items-baseline gap-2.5 sm:block">
            <h1 className="text-3xl tracking-tight font-bold text-[var(--text-primary)]">Saved</h1>
            <p className="text-sm text-[var(--text-secondary)] tabular">
              {saved.length} {saved.length === 1 ? 'plot' : 'plots'}
            </p>
          </div>
          <div className="col-span-2 row-start-2 flex items-center justify-between gap-2 sm:col-span-1 sm:row-start-auto">
            <div className="view-switch inline-flex">
              <button
                type="button"
                onClick={() => setMode('list')}
                aria-pressed={mode === 'list'}
              >
                List
              </button>
              <button
                type="button"
                onClick={() => setMode('compare')}
                aria-pressed={mode === 'compare'}
              >
                Compare
              </button>
            </div>
            <button
              type="button"
              onClick={showOnMap}
              className="action-gold"
            >
              Show on map
            </button>
          </div>
          <button
            type="button"
            onClick={() => {
              clearAll();
              setExcludedIds([]);
              setPickerOpen(false);
            }}
            className="px-2 py-1 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] underline underline-offset-2 cursor-pointer whitespace-nowrap"
          >
            Clear all
          </button>
        </div>

        {error && <ErrorState failure={error} retry={retry} variant="notice" context="Showing previously loaded plots." />}
        {loading && items.length === 0 ? (
          mode === 'compare' ? (
            <div
              role="status"
              aria-label="Loading comparison"
              className="compare-board rounded-3xl p-4 sm:p-6 space-y-5 overflow-hidden"
            >
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
                {Array.from({ length: Math.min(saved.length, 3) }, (_, i) => (
                  <div key={i} className="space-y-3">
                    <div className="shimmer aspect-[16/10] rounded-2xl" />
                    <div className="shimmer h-4 w-3/4 rounded-md" />
                    <div className="shimmer h-3.5 w-1/2 rounded-md" />
                    <div className="shimmer h-5 w-2/3 rounded-md" />
                    <div className="shimmer h-3.5 w-full rounded-md" />
                    <div className="shimmer h-3.5 w-5/6 rounded-md" />
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <div
              role="status"
              aria-label="Loading saved plots"
              className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5 sm:gap-6"
            >
              {Array.from({ length: skeletonCount }, (_, i) => (
                <div key={i} className="plot-card overflow-hidden">
                  <div className="shimmer w-full aspect-[4/3]" />
                  <div className="p-4 space-y-3">
                    <div className="flex items-center justify-between gap-3">
                      <div className="shimmer h-4 w-2/5 rounded-md" />
                      <div className="shimmer h-4 w-1/4 rounded-md" />
                    </div>
                    <div className="shimmer h-3 w-3/5 rounded-md" />
                    <div className="pt-2 space-y-2">
                      <div className="shimmer h-3 w-full rounded-md" />
                      <div className="shimmer h-3 w-4/5 rounded-md" />
                    </div>
                    <div className="shimmer h-8 w-full rounded-lg" />
                  </div>
                </div>
              ))}
            </div>
          )
        ) : mode === 'list' ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5 sm:gap-6">
            {items.map(({ entry, plot: p }) => {
              const loc = displayLocality(p);
              const delta = computeDeltaPct(p.price, p.initial_price);
              const disp = fmtDisplayPrice(p.price, p.currency, filters.currency, rates);
              return (
                <article
                  key={p.id}
                  className="plot-card"
                >
                  <div className="plot-cover">
                    <PageLink to={`/plot/${p.id}`} className="block" aria-label={loc}>
                      <AerialParcelThumb
                        listing={p}
                        width={320}
                        height={240}
                        className="w-full aspect-[4/3]"
                      />
                    </PageLink>
                    <button
                      type="button"
                      onClick={() => {
                        removeSaved(p.id);
                        setExcludedIds((cur) => cur.filter((x) => x !== p.id));
                      }}
                      aria-label="Remove from Saved"
                      title="Remove from Saved"
                      className="absolute top-3 right-3 w-9 h-9 rounded-full flex items-center justify-center shadow-sm cursor-pointer bg-[var(--bookmark-active-bg)] text-[var(--bookmark-active-text)]"
                    >
                      <BookmarkIcon filled size={17} />
                    </button>
                  </div>

                  <div className="p-4 flex-1 flex flex-col gap-3">
                    <div className="space-y-2">
                      <div>
                        <div className="flex items-baseline justify-between gap-2">
                          <PageLink
                            to={`/plot/${p.id}`}
                            className="text-[17px] font-bold tracking-tight text-[var(--text-primary)] hover:text-[var(--text-accent)] hover:underline truncate"
                          >
                            {loc}
                          </PageLink>
                          <span
                            className="plot-price text-[17px] font-bold tracking-tight tabular whitespace-nowrap"
                            title={disp.originalText ? `Published as ${disp.originalText}` : undefined}
                          >
                            {disp.text}
                          </span>
                        </div>
                        <div className="flex items-baseline justify-between gap-2 text-xs text-[var(--text-muted)] mt-0.5">
                          <span className="truncate tabular">{p.cadastral_code || displaySubarea(p)}</span>
                          <span className="tabular whitespace-nowrap">
                            {fmtPerM2(disp.value, p.area_m2, filters.currency)}
                            {delta != null && delta < 0 && (
                              <span className="text-[var(--text-positive)] font-semibold ml-1">
                                {fmtDelta(delta)}
                              </span>
                            )}
                          </span>
                        </div>
                      </div>

                      <div className="space-y-1 text-xs text-[var(--text-secondary)] border-t border-[var(--border-subtle)] pt-2">
                        <div className="flex justify-between gap-2">
                          <span>Area</span>
                          <span className="tabular text-[var(--text-primary)]">
                            {p.area_m2 != null ? `${fmtNum(p.area_m2)} m²` : '—'}
                            {p.area_original ? ` · ${p.area_original}` : ''}
                          </span>
                        </div>
                        <div className="flex justify-between gap-2">
                          <span>Map accuracy</span>
                          <span className="inline-flex items-center gap-1.5 text-[var(--text-primary)]">
                            <KindDot kind={p.location_kind} />
                            <span>{kindLabel(p.location_kind, p.approx_radius_m)}</span>
                          </span>
                        </div>
                        <div className="flex justify-between gap-2">
                          <span>Listed on</span>
                          <span className="text-[var(--text-primary)] text-right">
                            {formatPortalList(p.group_portals || p.portal)}
                          </span>
                        </div>
                      </div>

                      <input
                        type="text"
                        autoComplete="off"
                        data-1p-ignore="true"
                        data-lpignore="true"
                        value={entry.note}
                        onChange={(e) => updateNote(p.id, e.target.value)}
                        placeholder="Add a note"
                        aria-label={`Personal note for ${loc}`}
                        className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-subtle)] focus:bg-[var(--bg-surface)] focus:border-[var(--accent-solid)] text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
                      />
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        ) : items.length < 2 ? (
          <div className="compare-board rounded-3xl max-w-md mx-auto px-6 py-10 sm:py-12 text-center">
            <span className="inline-flex items-center justify-center w-12 h-12 rounded-2xl bg-[#fdbb30]/18 text-[#c98a09] dark:text-[#fdbb30] mb-4">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="3" y="4" width="7.5" height="16" rx="2" />
                <rect x="13.5" y="4" width="7.5" height="16" rx="2" />
              </svg>
            </span>
            <h2 className="text-lg font-bold tracking-tight text-[var(--text-primary)]">
              {items.length === 1 ? 'Save one more plot to compare' : 'No plots available to compare'}
            </h2>
            <p className="mt-1.5 text-sm text-[var(--text-secondary)]">
              Compare price per m², area, map accuracy, and price history side by side.
            </p>
            <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
              <PageLink to="/listings" className="action-gold">
                Browse listings
              </PageLink>
              {items.length === 1 && (
                <button
                  type="button"
                  onClick={() => setMode('list')}
                  className="px-4 py-2.5 rounded-full text-sm font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-muted)] cursor-pointer transition-colors"
                >
                  View saved plot
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="text-sm font-medium text-[var(--text-secondary)] tabular">
                Comparing{' '}
                <span className="font-semibold text-[var(--text-primary)]">
                  {activeCompare.length}
                </span>{' '}
                of {items.length} saved
              </div>

              <div ref={pickerRef} className="relative">
                <button
                  type="button"
                  aria-haspopup="listbox"
                  aria-expanded={pickerOpen}
                  onClick={() => setPickerOpen((o) => !o)}
                  className="inline-flex items-center gap-2 px-3.5 py-2 rounded-full border border-[var(--border-strong)] bg-[var(--plot-surface)] hover:border-[var(--border-hover)] text-xs sm:text-sm font-medium text-[var(--text-primary)] cursor-pointer transition-colors shadow-xs"
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M9 11l3 3L22 4" />
                    <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />
                  </svg>
                  <span>Choose plots</span>
                  <svg
                    width="12"
                    height="12"
                    viewBox="0 0 12 12"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                    className={`text-[var(--text-secondary)] transition-transform duration-150 ${pickerOpen ? 'rotate-180' : ''}`}
                  >
                    <path d="m2.5 4.25 3.5 3.5 3.5-3.5" />
                  </svg>
                </button>

                {pickerOpen && (
                  <div
                    role="listbox"
                    aria-multiselectable="true"
                    aria-label="Choose saved plots to compare"
                    className="hero-popover absolute right-0 top-full mt-2 z-40 w-[min(92vw,340px)] rounded-2xl overflow-hidden"
                  >
                    <div className="px-3.5 py-2.5 border-b border-[var(--border-subtle)] flex items-center justify-between gap-2 text-xs">
                      <span className="font-semibold text-[var(--text-primary)]">
                        Select plots
                      </span>
                      <div className="flex items-center gap-3">
                        {activeCompare.length < items.length && (
                          <button
                            type="button"
                            onClick={() => setExcludedIds([])}
                            className="text-[var(--text-accent)] hover:underline cursor-pointer font-medium"
                          >
                            Select all
                          </button>
                        )}
                        {activeCompare.length > 0 && (
                          <button
                            type="button"
                            onClick={() => setExcludedIds(items.map((x) => x.plot.id))}
                            className="text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                          >
                            Clear
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="thin-scrollbar overflow-y-auto max-h-72 p-1.5 space-y-0.5">
                      {items.map(({ plot: p }) => {
                        const checked = !excludedSet.has(p.id);
                        const priceVal = fmtDisplayPrice(p.price, p.currency, filters.currency, rates).value;
                        return (
                          <button
                            key={p.id}
                            type="button"
                            role="option"
                            aria-selected={checked}
                            onClick={() => toggleSelected(p.id)}
                            className={`hero-option w-full px-2.5 py-2 rounded-xl flex items-center gap-2.5 text-left cursor-pointer ${
                              checked ? 'is-active' : ''
                            }`}
                          >
                            <span
                              aria-hidden="true"
                              className={`w-4 h-4 rounded-[5px] shrink-0 flex items-center justify-center border transition-colors ${
                                checked
                                  ? 'bg-[#fdbb30] border-[#fdbb30] text-[#0f172a]'
                                  : 'border-[var(--border-strong)] bg-transparent'
                              }`}
                            >
                              {checked && (
                                <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
                                  <path d="M3.5 8.5 6.5 11.5 12.5 4.5" />
                                </svg>
                              )}
                            </span>
                            <span className="min-w-0 flex-1">
                              <span className="block text-xs font-semibold text-[var(--text-primary)] truncate">
                                {displayLocality(p)}
                              </span>
                              <span className="block text-[11px] text-[var(--text-muted)] truncate tabular">
                                {p.area_m2 != null ? `${fmtNum(p.area_m2)} m²` : 'Area n/a'}
                                {p.cadastral_code ? ` · ${p.cadastral_code}` : ''}
                              </span>
                            </span>
                            <span className="text-xs font-semibold text-[var(--text-primary)] tabular whitespace-nowrap shrink-0">
                              {fmtShortPrice(priceVal, filters.currency)}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            </div>

            {activeCompare.length < 2 ? (
              <div className="compare-board rounded-3xl px-6 py-10 text-center space-y-3">
                <div className="text-sm font-semibold text-[var(--text-primary)]">
                  {activeCompare.length === 0
                    ? 'No plots selected for comparison'
                    : 'Select one more plot to compare side by side'}
                </div>
                <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
                  <button
                    type="button"
                    onClick={() => setPickerOpen(true)}
                    className="action-gold"
                  >
                    Choose plots
                  </button>
                  <button
                    type="button"
                    onClick={() => setExcludedIds([])}
                    className="px-4 py-2.5 rounded-full text-sm font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-muted)] cursor-pointer transition-colors"
                  >
                    Compare all
                  </button>
                </div>
              </div>
            ) : (
              <div className="compare-board rounded-3xl overflow-hidden">
                <div className="thin-scrollbar overflow-x-auto">
                  <table
                    className="compare-table border-collapse text-left"
                    style={{ ['--compare-cols' as string]: activeCompare.length }}
                  >
                    <colgroup>
                      <col className="w-[78px] sm:w-[138px]" />
                      {activeCompare.map(({ plot: c }) => (
                        <col key={c.id} className="w-[151px] sm:w-[220px]" />
                      ))}
                    </colgroup>
                    <thead>
                      <tr className="border-b border-[var(--border-subtle)] align-top">
                        <th className="compare-sticky-col px-2.5 py-3 sm:p-4 text-[11px] sm:text-xs font-medium text-[var(--text-muted)]">
                          Plot
                        </th>
                        {activeCompare.map(({ plot: c }) => {
                          const loc = displayLocality(c);
                          return (
                            <th
                              key={c.id}
                              className="p-2.5 sm:p-4 font-normal border-l border-[var(--border-subtle)]"
                            >
                              <div className="relative rounded-2xl overflow-hidden mb-2.5">
                                <PageLink to={`/plot/${c.id}`} className="block" aria-label={loc}>
                                  <AerialParcelThumb
                                    listing={c}
                                    width={280}
                                    height={175}
                                    className="w-full aspect-[16/10]"
                                  />
                                </PageLink>
                                <button
                                  type="button"
                                  onClick={() => toggleSelected(c.id)}
                                  aria-label={`Remove ${loc} from comparison`}
                                  title="Remove from comparison"
                                  className="absolute top-2 right-2 w-7 h-7 rounded-full bg-[#070c16]/75 hover:bg-[#070c16]/90 text-white flex items-center justify-center cursor-pointer transition-colors"
                                >
                                  <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" aria-hidden="true">
                                    <path d="M4 4l8 8M12 4l-8 8" />
                                  </svg>
                                </button>
                              </div>
                              <PageLink
                                to={`/plot/${c.id}`}
                                className="block text-sm sm:text-[15px] font-bold tracking-tight text-[var(--text-primary)] hover:text-[var(--text-accent)] hover:underline truncate"
                              >
                                {loc}
                              </PageLink>
                              <div className="text-[11px] sm:text-xs text-[var(--text-muted)] truncate tabular mt-0.5">
                                {c.cadastral_code || displaySubarea(c) || '—'}
                              </div>
                            </th>
                          );
                        })}
                      </tr>
                    </thead>

                    <tbody className="divide-y divide-[var(--border-subtle)] text-xs sm:text-[13px]">
                      <tr>
                        <th scope="row" className="compare-sticky-col px-2.5 py-3 sm:p-4 font-medium text-[var(--text-secondary)]">
                          Price
                        </th>
                        {activeCompare.map(({ plot: c }) => {
                          const disp = fmtDisplayPrice(c.price, c.currency, filters.currency, rates);
                          const delta = computeDeltaPct(c.price, c.initial_price);
                          const isBest = compareStats.bestPrice != null && disp.value === compareStats.bestPrice;
                          return (
                            <td key={c.id} className="p-3 sm:p-4 border-l border-[var(--border-subtle)] align-top">
                              <div className="flex flex-wrap items-baseline gap-1.5">
                                <span className="plot-price text-base sm:text-lg font-bold tracking-tight tabular">
                                  {disp.text}
                                </span>
                                {isBest && (
                                  <span className="px-1.5 py-0.5 rounded-full bg-[var(--text-positive)]/14 text-[var(--text-positive)] text-[10px] font-semibold">
                                    Lowest
                                  </span>
                                )}
                              </div>
                              {delta != null && delta < 0 && (
                                <div className="text-[11px] font-semibold text-[var(--text-positive)] tabular mt-0.5">
                                  {fmtDelta(delta)} drop
                                </div>
                              )}
                              {disp.originalText && (
                                <div className="text-[11px] text-[var(--text-muted)] tabular mt-0.5">
                                  Listed {disp.originalText}
                                </div>
                              )}
                            </td>
                          );
                        })}
                      </tr>

                      <tr>
                        <th scope="row" className="compare-sticky-col px-2.5 py-3 sm:p-4 font-medium text-[var(--text-secondary)]">
                          Price / m²
                        </th>
                        {activeCompare.map(({ plot: c }) => {
                          const disp = fmtDisplayPrice(c.price, c.currency, filters.currency, rates);
                          const ppm = perM2Value(disp.value, c.area_m2);
                          const isBest = compareStats.bestPpm != null && ppm === compareStats.bestPpm;
                          return (
                            <td key={c.id} className="p-3 sm:p-4 border-l border-[var(--border-subtle)] align-middle">
                              <div className="flex flex-wrap items-center gap-1.5 tabular">
                                <span className={isBest ? 'font-semibold text-[var(--text-positive)]' : 'font-medium text-[var(--text-primary)]'}>
                                  {fmtPerM2(disp.value, c.area_m2, filters.currency)}
                                </span>
                                {isBest && (
                                  <span className="px-1.5 py-0.5 rounded-full bg-[var(--text-positive)]/14 text-[var(--text-positive)] text-[10px] font-semibold">
                                    Best
                                  </span>
                                )}
                              </div>
                            </td>
                          );
                        })}
                      </tr>

                      <tr>
                        <th scope="row" className="compare-sticky-col px-2.5 py-3 sm:p-4 font-medium text-[var(--text-secondary)]">
                          Area
                        </th>
                        {activeCompare.map(({ plot: c }) => {
                          const isLargest = compareStats.largestArea != null && c.area_m2 === compareStats.largestArea;
                          return (
                            <td key={c.id} className="p-3 sm:p-4 border-l border-[var(--border-subtle)] align-middle tabular">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-medium text-[var(--text-primary)]">
                                  {c.area_m2 != null ? `${fmtNum(c.area_m2)} m²` : '—'}
                                </span>
                                {isLargest && (
                                  <span className="px-1.5 py-0.5 rounded-full bg-[var(--bg-accent-soft)] text-[var(--text-accent)] text-[10px] font-semibold">
                                    Largest
                                  </span>
                                )}
                              </div>
                              {c.area_original && (
                                <div className="text-[11px] text-[var(--text-muted)] mt-0.5">
                                  {c.area_original}
                                </div>
                              )}
                            </td>
                          );
                        })}
                      </tr>

                      <tr>
                        <th scope="row" className="compare-sticky-col px-2.5 py-3 sm:p-4 font-medium text-[var(--text-secondary)]">
                          Accuracy
                        </th>
                        {activeCompare.map(({ plot: c }) => (
                          <td key={c.id} className="p-3 sm:p-4 border-l border-[var(--border-subtle)] align-middle">
                            <span className="inline-flex items-center gap-1.5 text-[var(--text-primary)]">
                              <KindDot kind={c.location_kind} />
                              <span>{kindLabel(c.location_kind, c.approx_radius_m)}</span>
                            </span>
                          </td>
                        ))}
                      </tr>

                      <tr>
                        <th scope="row" className="compare-sticky-col px-2.5 py-3 sm:p-4 font-medium text-[var(--text-secondary)]">
                          Sources
                        </th>
                        {activeCompare.map(({ plot: c }) => (
                          <td key={c.id} className="p-3 sm:p-4 border-l border-[var(--border-subtle)] align-middle text-[var(--text-primary)]">
                            {formatPortalList(c.group_portals || c.portal)}
                          </td>
                        ))}
                      </tr>

                      <tr>
                        <th scope="row" className="compare-sticky-col px-2.5 py-3 sm:p-4 font-medium text-[var(--text-secondary)]">
                          History
                        </th>
                        {activeCompare.map(({ plot: c }) => (
                          <td key={c.id} className="p-3 sm:p-4 border-l border-[var(--border-subtle)] align-middle">
                            <PriceSparkline
                              currentPrice={c.price}
                              initialPrice={c.initial_price}
                              currency={c.currency}
                              firstSeenAt={c.first_seen_at}
                            />
                          </td>
                        ))}
                      </tr>

                      <tr>
                        <th scope="row" className="compare-sticky-col px-2.5 py-3 sm:p-4 font-medium text-[var(--text-secondary)]">
                          Note
                        </th>
                        {activeCompare.map(({ entry, plot: c }) => (
                          <td key={c.id} className="p-3 sm:p-4 border-l border-[var(--border-subtle)] align-middle">
                            <input
                              type="text"
                              autoComplete="off"
                              data-1p-ignore="true"
                              data-lpignore="true"
                              value={entry.note}
                              onChange={(e) => updateNote(c.id, e.target.value)}
                              placeholder="Add a note"
                              aria-label={`Note for ${displayLocality(c)}`}
                              className="w-full px-2.5 py-1.5 rounded-lg border border-transparent hover:border-[var(--border-default)] focus:border-[var(--accent-solid)] bg-transparent focus:bg-[var(--bg-subtle)] text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none transition-colors"
                            />
                          </td>
                        ))}
                      </tr>

                      <tr>
                        <th scope="row" className="compare-sticky-col p-3 sm:p-4" />
                        {activeCompare.map(({ plot: c }) => (
                          <td key={c.id} className="p-3 sm:p-4 border-l border-[var(--border-subtle)]">
                            <PageLink
                              to={`/plot/${c.id}`}
                              className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--text-accent)] hover:text-[var(--text-accent-hover)] hover:underline"
                            >
                              <span>Open plot</span>
                              <span aria-hidden="true">→</span>
                            </PageLink>
                          </td>
                        ))}
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
