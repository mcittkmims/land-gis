import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { fetchListings } from '../api';
import { AerialParcelThumb } from '../components/AerialParcelThumb';
import { BookmarkIcon, KindDot } from '../components/BrandLogo';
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
  const { filters, resetFilters, setPrevBrowsePath, rates } = useFilters();
  const { saved, isSaved, toggleSave } = useSavedStore();
  const [view, setView] = useState<'grid' | 'table'>('grid');
  const [page, setPage] = useState(0);
  const [items, setItems] = useState<ListingSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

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
        setItems(res.items);
        setTotal(res.total);
      })
      .catch((e: Error) => {
        if (ctrl.signal.aborted) return;
        setError(e.message);
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setLoading(false);
      });
    return () => ctrl.abort();
  }, [filters, savedKey, page]);

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div className="bg-[var(--bg-page)] min-h-[600px] pb-28">
      <SearchToolbar
        context="listings"
        resultCount={total}
        listingsView={view}
        onListingsView={setView}
      />

      {error && (
        <div className="max-w-[1280px] mx-auto px-4 sm:px-8 pt-6">
          <div className="rounded-lg bg-[var(--bg-danger-soft)] border border-[var(--border-danger)] px-4 py-3 text-sm text-[var(--text-danger-deep)]">
            Could not load listings ({error}).
          </div>
        </div>
      )}

      {!loading && items.length === 0 && !error ? (
        <div className="max-w-[1280px] mx-auto px-4 sm:px-8 py-20 text-center space-y-3">
          <div className="text-base font-semibold text-[var(--text-primary)]">No listings match your filters</div>
          <p className="text-sm text-[var(--text-secondary)]">Try adjusting or clearing your filters.</p>
          <button
            type="button"
            onClick={() => resetFilters(true)}
            className="mt-1 px-5 py-2.5 rounded-lg bg-[var(--btn-dark-bg)] hover:bg-[var(--btn-dark-hover)] text-[var(--btn-dark-text)] text-sm font-medium cursor-pointer"
          >
            Clear all filters
          </button>
        </div>
      ) : view === 'grid' ? (
        <div className="max-w-[1280px] mx-auto px-4 sm:px-8 py-5 sm:py-8">
          {!loading && total > 0 && (
            <div className="sm:hidden text-xs text-[var(--text-muted)] pb-4 tabular">
              {total.toLocaleString('en-US').replace(/,/g, ' ')}{' '}
              {total === 1 ? 'listing' : 'listings'}
            </div>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-7 gap-y-8 sm:gap-y-11">
            {items.map((p) => {
              const savedFlag = isSaved(p.id);
              const loc = displayLocality(p);
              const sub = displaySubarea(p);
              const delta = computeDeltaPct(p.price, p.initial_price);
              const disp = fmtDisplayPrice(p.price, p.currency, filters.currency, rates);
              return (
                <article key={p.id} className="group flex flex-col min-w-0">
                  <div className="relative overflow-hidden rounded-lg bg-[var(--bg-thumb)]">
                    <Link to={`/plot/${p.id}`} className="block">
                      <AerialParcelThumb
                        listing={p}
                        width={320}
                        height={240}
                        className="w-full aspect-[4/3] transition-transform duration-300 group-hover:scale-[1.02]"
                      />
                    </Link>
                    <button
                      type="button"
                      onClick={() => toggleSave(p.id)}
                      aria-label={savedFlag ? 'Saved' : 'Save'}
                      title={savedFlag ? 'Remove from Saved' : 'Save plot'}
                      className={`absolute top-2.5 right-2.5 w-8 h-8 rounded-full flex items-center justify-center shadow-sm cursor-pointer transition-colors ${
                        savedFlag
                          ? 'bg-[var(--bookmark-active-bg)] text-[var(--bookmark-active-text)]'
                          : 'bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]'
                      }`}
                    >
                      <BookmarkIcon filled={savedFlag} size={14} />
                    </button>
                  </div>

                  <div className="pt-3.5 flex items-start justify-between gap-4 min-w-0">
                    <div className="min-w-0 flex-1">
                      <Link
                        to={`/plot/${p.id}`}
                        className="text-[15px] font-semibold text-[var(--text-primary)] group-hover:text-[var(--text-accent)] truncate block leading-snug"
                      >
                        {loc}
                      </Link>
                      {(sub || p.land_use || p.terrain_type) && (
                        <div className="text-xs text-[var(--text-muted)] truncate mt-0.5">
                          {[sub, p.land_use || terrainLabel(p.terrain_type)].filter(Boolean).join(' · ')}
                        </div>
                      )}
                      <div className="flex items-center gap-1.5 text-xs text-[var(--text-secondary)] mt-1.5 tabular min-w-0">
                        <span className="truncate">
                          {p.area_m2 != null ? `${fmtNum(p.area_m2)} m²` : '—'}
                          {p.area_original ? ` · ${p.area_original}` : ''}
                        </span>
                        <span className="text-[var(--border-hover)]">·</span>
                        <span className="inline-flex items-center gap-1 whitespace-nowrap shrink-0">
                          <KindDot kind={p.location_kind} />
                          <span>{kindShort(p.location_kind, p.approx_radius_m)}</span>
                        </span>
                      </div>
                    </div>

                    <div className="text-right shrink-0 tabular">
                      <div
                        className="text-[15px] font-mono font-semibold text-[var(--text-primary)] whitespace-nowrap leading-snug"
                        title={disp.originalText ? `Published as ${disp.originalText}` : undefined}
                      >
                        {disp.text}
                      </div>
                      <div className="text-xs font-mono text-[var(--text-muted)] mt-0.5 whitespace-nowrap">
                        {fmtPerM2(disp.value, p.area_m2, filters.currency)}
                        {delta != null && delta < 0 && (
                          <span className="text-[var(--text-positive)] font-semibold ml-1">
                            {fmtDelta(delta)}
                          </span>
                        )}
                      </div>
                      {p.group_size >= 2 && (
                        <div className="text-xs text-[var(--text-muted)] mt-1.5 whitespace-nowrap">
                          {p.group_size} ads
                        </div>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="max-w-[1280px] mx-auto px-4 sm:px-8 py-6 overflow-x-auto">
          <table className="w-full text-left border-collapse min-w-[760px]">
            <thead>
              <tr className="border-b-2 border-[var(--divider-ink)] text-xs font-semibold text-[var(--text-primary)]">
                <th className="py-3 pr-4">Plot</th>
                <th className="py-3 px-3">Cadastral</th>
                <th className="py-3 px-3 text-right">Area</th>
                <th className="py-3 px-3 text-right">Price</th>
                <th className="py-3 px-3 text-right">Price / m²</th>
                <th className="py-3 px-3">Location</th>
                <th className="py-3 px-3">Portals</th>
                <th className="py-3 pl-3 text-right">Save</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-default)] text-xs sm:text-sm">
              {items.map((p) => {
                const savedFlag = isSaved(p.id);
                const loc = displayLocality(p);
                const sub = displaySubarea(p);
                const delta = computeDeltaPct(p.price, p.initial_price);
                const disp = fmtDisplayPrice(p.price, p.currency, filters.currency, rates);
                return (
                  <tr key={p.id} className="hover:bg-[var(--bg-subtle)]">
                    <td className="py-3 pr-4">
                      <Link to={`/plot/${p.id}`} className="flex items-center gap-3.5 group">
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
                      </Link>
                    </td>
                    <td className="py-3 px-3 font-mono text-xs text-[var(--text-secondary)] whitespace-nowrap">
                      {p.cadastral_code ?? '—'}
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular whitespace-nowrap">
                      <div className="text-[var(--text-primary)]">
                        {p.area_m2 != null ? `${fmtNum(p.area_m2)} m²` : '—'}
                      </div>
                      {p.area_original && (
                        <div className="text-xs text-[var(--text-muted)]">{p.area_original}</div>
                      )}
                    </td>
                    <td className="py-3 px-3 text-right font-mono font-semibold tabular whitespace-nowrap">
                      <div
                        className="text-[var(--text-primary)]"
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
                    <td className="py-3 pl-3 text-right whitespace-nowrap">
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

      {totalPages > 1 && items.length > 0 && (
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

      <div className="fixed bottom-5 left-1/2 -translate-x-1/2 z-20">
        <Link
          to="/explore"
          className="inline-flex items-center gap-2 px-5 py-2.5 rounded-full bg-[var(--floating-bg)] hover:bg-[var(--floating-hover)] text-[var(--floating-text)] border border-[var(--floating-border)] text-sm font-medium map-card-shadow whitespace-nowrap transition-colors"
        >
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            aria-hidden="true"
          >
            <polygon points="1 6 1 22 8 18 16 22 23 18 23 2 16 6 8 2 1 6" />
            <line x1="8" y1="2" x2="8" y2="18" />
            <line x1="16" y1="6" x2="16" y2="22" />
          </svg>
          <span>Show on map</span>
        </Link>
      </div>
    </div>
  );
}
