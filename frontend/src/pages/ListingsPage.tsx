import { ErrorState } from '../components/ErrorState';
import { Failure, asFailure } from '../failures';
import { useEffect, useMemo, useState } from 'react';
import { PageLink } from '../navigation';
import { fetchListings } from '../api';
import { AerialParcelThumb } from '../components/AerialParcelThumb';
import { BookmarkIcon, KindDot } from '../components/BrandLogo';
import { PlotFacts } from '../components/PlotFacts';
import { SearchToolbar } from '../components/SearchToolbar';
import { useFilters } from '../filterContext';
import {
  computeDeltaPct,
  displayLocality,
  displaySubarea,
  fmtDelta,
  fmtDisplayPrice,
  fmtNum,
  fmtPerM2,
  formatPortalList,
  kindShort,
  terrainLabel,
} from '../format';
import { useSavedStore } from '../savedStore';
import type { ListingSummary } from '../types';

const PAGE_SIZE = 24;

export function ListingsPage() {
  const { filters, resetFilters, setFiltersOpen, setPrevBrowsePath, rates } = useFilters();
  const { saved, isSaved, toggleSave } = useSavedStore();
  const [view, setView] = useState<'grid' | 'table'>('grid');
  const [page, setPage] = useState(0);
  const [items, setItems] = useState<ListingSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const retry = () => setAttempt(n => n + 1);
  const [error, setError] = useState<Failure | null>(null);

  const savedIds = useMemo(() => saved.map((s) => s.id), [saved]);
  const savedKey = filters.savedOnly ? savedIds.join(',') : '';

  useEffect(() => {
    setPrevBrowsePath('/listings');
  }, [setPrevBrowsePath]);

  useEffect(() => {
    setPage(0);
  }, [filters, savedKey]);

  useEffect(() => {
    const ctrl = new AbortController();
    setLoading(true);
    setError(null);
    fetchListings(filters, { page, size: PAGE_SIZE, savedIds, signal: ctrl.signal })
      .then((res) => {
        if (ctrl.signal.aborted) return;
        setItems(res.items);
        setTotal(res.total);
      })
      .catch((e: Error) => {
        if (ctrl.signal.aborted) return;
        setError(asFailure(e));
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setLoading(false);
      });
    return () => ctrl.abort();
  }, [filters, savedKey, page, attempt]);

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div className={error && !items.length ? 'listings-failure' : 'pb-5'}>
      <SearchToolbar
        context="listings"
        listingsView={view}
        onListingsView={setView}
      />

      {error && (
        <ErrorState failure={error} variant={items.length ? 'notice' : 'page'}
          context={items.length ? 'Showing previous results.' : undefined}
          retry={retry} adjustFilters={() => setFiltersOpen(true)} />
      )}

      {!error && !loading && items.length === 0 && (
        <div className="max-w-[1280px] mx-auto px-4 sm:px-8 py-20 text-center space-y-3">
          <div className="text-base font-semibold text-[var(--text-primary)]">No matching listings</div>
          <button
            type="button"
            onClick={() => resetFilters(true)}
            className="action-gold mt-1"
          >
            Clear filters
          </button>
        </div>
      )}
      {(loading || items.length > 0) && (
        <div className="listings-results max-w-[1280px] mx-auto px-4 sm:px-8 pt-3 pb-4 sm:pb-5">
          <div className="results-count mb-3">
            {loading && items.length === 0 ? (
              <span className="shimmer inline-block h-4 w-28 rounded-full" role="status" aria-label="Loading listings" />
            ) : (
              <span>
                {`${total.toLocaleString('en-US').replace(/,/g, ' ')} ${
                  total === 1 ? 'listing' : 'listings'
                }`}
              </span>
            )}
            {loading && items.length > 0 && (
              <span className="spinner" role="status" aria-label="Updating listings" />
            )}
          </div>
          {view === 'grid' ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-6">
            {loading && items.length === 0 && Array.from({ length: 6 }, (_, i) => (
              <div key={i} aria-hidden="true" className="plot-card overflow-hidden">
                <div className="shimmer aspect-[10/7] w-full" />
                <div className="plot-summary space-y-2.5">
                  <div className="flex items-center justify-between gap-3">
                    <div className="shimmer h-4 w-2/5 rounded-md" />
                    <div className="shimmer h-4 w-1/4 rounded-md" />
                  </div>
                  <div className="shimmer h-3 w-3/5 rounded-md" />
                  <div className="shimmer h-3 w-2/5 rounded-md" />
                </div>
              </div>
            ))}
            {items.map((p) => {
              const savedFlag = isSaved(p.id);
              const loc = displayLocality(p);
              const sub = [displaySubarea(p), terrainLabel(p.terrain_type) || p.land_use]
                .filter(label => label && !/^(nu este indicat|nedeterminat)$/i.test(label))
                .join(' · ');
              const delta = computeDeltaPct(p.price, p.initial_price);
              const disp = fmtDisplayPrice(p.price, p.currency, filters.currency, rates);
              return (
                <article key={p.id} className="plot-card group">
                  <div className="plot-cover">
                    <PageLink to={`/plot/${p.id}`} className="block" aria-label={loc}>
                      <AerialParcelThumb
                        listing={p}
                        width={320}
                        height={224}
                        fallbackLabel="No photo"
                        className="w-full aspect-[10/7]"
                      />
                    </PageLink>
                    <button
                      type="button"
                      onClick={() => toggleSave(p.id)}
                      aria-pressed={savedFlag}
                      aria-label={savedFlag ? 'Saved' : 'Save'}
                      title={savedFlag ? 'Remove from Saved' : 'Save plot'}
                      className={`absolute top-3 right-3 w-9 h-9 rounded-full flex items-center justify-center shadow-sm cursor-pointer transition-colors ${
                        savedFlag
                          ? 'bg-[var(--bookmark-active-bg)] text-[var(--bookmark-active-text)]'
                          : 'bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]'
                      }`}
                    >
                      <BookmarkIcon filled={savedFlag} size={17} />
                    </button>
                  </div>

                  <div className="plot-summary">
                    <div className="flex items-baseline justify-between gap-2">
                      <PageLink
                        to={`/plot/${p.id}`}
                        className="text-lg font-bold tracking-[-.035em] text-[var(--text-primary)] group-hover:text-[var(--text-accent)] truncate block leading-snug"
                      >
                        {loc}
                      </PageLink>
                      <div
                        className="plot-price text-lg font-bold tracking-tight tabular whitespace-nowrap leading-snug"
                        title={disp.originalText ? `Published as ${disp.originalText}` : undefined}
                      >
                        {disp.text}
                      </div>
                    </div>
                    <div className="flex items-baseline justify-between gap-2 text-[13px] text-[var(--text-secondary)] mt-0.5">
                      <span className="truncate" title={sub}>{sub}</span>
                      <span className="whitespace-nowrap tabular">
                        {disp.value != null && p.area_m2 != null && p.area_m2 > 0 && fmtPerM2(disp.value, p.area_m2, filters.currency)}
                        {delta != null && delta < 0 && (
                          <span className="text-[var(--text-positive)] font-semibold ml-1">
                            {fmtDelta(delta)}
                          </span>
                        )}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 pt-1.5">
                      <PlotFacts plot={p} />
                      {p.group_size >= 2 && (
                        <div className="text-xs text-[var(--text-muted)] whitespace-nowrap">
                          {p.group_size} ads
                        </div>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
          ) : (
          <div className="overflow-x-auto">
          <table className="plot-panel w-full text-left border-collapse min-w-[760px] rounded-2xl overflow-hidden">
            <thead>
              <tr className="border-b border-[var(--border-default)] text-xs font-semibold text-[var(--text-primary)]">
                <th className="py-3 px-4">Plot</th>
                <th className="py-3 px-3">Cadastral</th>
                <th className="py-3 px-3 text-right">Area</th>
                <th className="py-3 px-3 text-right">Price</th>
                <th className="py-3 px-3 text-right">Price / m²</th>
                <th className="py-3 px-3">Location</th>
                <th className="py-3 px-3">Listed on</th>
                <th className="py-3 px-4 text-right">Save</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-default)] text-xs sm:text-sm">
              {loading && items.length === 0 && Array.from({ length: 6 }, (_, i) => (
                <tr key={i} aria-hidden="true">
                  <td className="py-3 px-4">
                    <div className="flex items-center gap-3.5">
                      <div className="shimmer w-[68px] h-[48px] rounded-md shrink-0" />
                      <div className="space-y-1.5 flex-1">
                        <div className="shimmer h-3.5 w-28 rounded-md" />
                        <div className="shimmer h-3 w-20 rounded-md" />
                      </div>
                    </div>
                  </td>
                  <td className="py-3 px-3"><div className="shimmer h-3 w-24 rounded-md" /></td>
                  <td className="py-3 px-3"><div className="shimmer h-3 w-16 rounded-md ml-auto" /></td>
                  <td className="py-3 px-3"><div className="shimmer h-3.5 w-20 rounded-md ml-auto" /></td>
                  <td className="py-3 px-3"><div className="shimmer h-3 w-14 rounded-md ml-auto" /></td>
                  <td className="py-3 px-3"><div className="shimmer h-3 w-20 rounded-md" /></td>
                  <td className="py-3 px-3"><div className="shimmer h-3 w-16 rounded-md" /></td>
                  <td className="py-3 px-4"><div className="shimmer h-8 w-8 rounded-full ml-auto" /></td>
                </tr>
              ))}
              {items.map((p) => {
                const savedFlag = isSaved(p.id);
                const loc = displayLocality(p);
                const sub = displaySubarea(p);
                const delta = computeDeltaPct(p.price, p.initial_price);
                const disp = fmtDisplayPrice(p.price, p.currency, filters.currency, rates);
                return (
                  <tr key={p.id} className="hover:bg-[var(--bg-subtle)]">
                    <td className="py-3 px-4">
                      <PageLink to={`/plot/${p.id}`} className="flex items-center gap-3.5 group">
                        <AerialParcelThumb
                          listing={p}
                          width={136}
                          height={96}
                          className="w-[68px] h-[48px] rounded-md shrink-0"
                        />
                        <div className="min-w-0">
                          <div className="font-semibold text-[var(--text-primary)] group-hover:text-[var(--text-accent)] truncate">
                            {loc}
                          </div>
                          {sub && (
                            <div className="text-xs text-[var(--text-muted)] truncate max-w-[220px]">{sub}</div>
                          )}
                        </div>
                      </PageLink>
                    </td>
                    <td className="py-3 px-3 font-mono text-xs text-[var(--text-secondary)] whitespace-nowrap">
                      {p.cadastral_code ?? '—'}
                    </td>
                    <td className="py-3 px-3 text-right tabular whitespace-nowrap">
                      <div className="text-[var(--text-primary)]">
                        {p.area_m2 != null ? `${fmtNum(p.area_m2)} m²` : '—'}
                      </div>
                      {p.area_original && (
                        <div className="text-xs text-[var(--text-muted)]">{p.area_original}</div>
                      )}
                    </td>
                    <td className="py-3 px-3 text-right font-semibold tabular whitespace-nowrap">
                      <div
                        className="plot-price"
                        title={disp.originalText ? `Published as ${disp.originalText}` : undefined}
                      >
                        {disp.text}
                      </div>
                      {delta != null && delta < 0 && (
                        <div className="text-xs text-[var(--text-positive)]">{fmtDelta(delta)}</div>
                      )}
                    </td>
                    <td className="py-3 px-3 text-right font-mono text-xs text-[var(--text-secondary)] tabular whitespace-nowrap">
                      {fmtPerM2(disp.value, p.area_m2, filters.currency)}
                    </td>
                    <td className="py-3 px-3 text-xs text-[var(--text-secondary)] whitespace-nowrap">
                      <span className="inline-flex items-center gap-1.5">
                        <KindDot kind={p.location_kind} />
                        <span>{kindShort(p.location_kind, p.approx_radius_m)}</span>
                      </span>
                    </td>
                    <td className="py-3 px-3 text-xs text-[var(--text-secondary)] whitespace-nowrap">
                      {formatPortalList(p.group_portals || p.portal)}
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => toggleSave(p.id)}
                        aria-label={savedFlag ? 'Saved' : 'Save'}
                        title={savedFlag ? 'Remove from Saved' : 'Save plot'}
                        className={`inline-flex items-center justify-center w-8 h-8 rounded-full border cursor-pointer transition-colors ${
                          savedFlag
                            ? 'bg-[var(--bookmark-active-bg)] border-[var(--bookmark-active-bg)] text-[var(--bookmark-active-text)]'
                            : 'bg-[var(--bg-surface)] border-[var(--border-strong)] text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]'
                        }`}
                      >
                        <BookmarkIcon filled={savedFlag} size={14} />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          </div>
          )}
        </div>
      )}

      {!error && totalPages > 1 && items.length > 0 && (
        <div className="max-w-[1280px] mx-auto px-4 sm:px-8 pt-2 pb-6 flex items-center justify-center gap-4 text-xs sm:text-sm">
          <button
            type="button"
            disabled={page === 0}
            onClick={() => {
              setPage((p) => Math.max(0, p - 1));
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            className="px-4 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] disabled:opacity-40 cursor-pointer disabled:cursor-default hover:bg-[var(--bg-subtle)]"
          >
            Previous
          </button>
          <span className="text-[var(--text-secondary)] tabular">
            Page {page + 1} of {totalPages}
          </span>
          <button
            type="button"
            disabled={page + 1 >= totalPages}
            onClick={() => {
              setPage((p) => p + 1);
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            className="px-4 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] disabled:opacity-40 cursor-pointer disabled:cursor-default hover:bg-[var(--bg-subtle)]"
          >
            Next
          </button>
        </div>
      )}
    </div>
  );
}
