import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { fetchListingsByIds } from '../api';
import { AerialParcelThumb } from '../components/AerialParcelThumb';
import { KindDot } from '../components/BrandLogo';
import { PriceSparkline } from '../components/PriceHistoryChart';
import { defaultFilters, useFilters } from '../filterContext';
import {
  computeDeltaPct,
  currencyPerM2Unit,
  displayLocality,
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
  const navigate = useNavigate();
  const { filters, setFilters, setPrevBrowsePath, rates } = useFilters();
  const { saved, removeSaved, updateNote, clearAll } = useSavedStore();

  const [records, setRecords] = useState<ListingSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [excluded, setExcluded] = useState<number[]>([]);

  useEffect(() => {
    setPrevBrowsePath('/saved');
  }, [setPrevBrowsePath]);

  const savedIdsKey = useMemo(() => saved.map((s) => s.id).join(','), [saved]);

  useEffect(() => {
    if (saved.length === 0) {
      setRecords([]);
      setExcluded([]);
      return;
    }
    const ctrl = new AbortController();
    setLoading(true);
    fetchListingsByIds(
      saved.map((s) => s.id),
      ctrl.signal,
      filters.currency
    )
      .then((res) => setRecords(res.items))
      .catch(() => {})
      .finally(() => {
        if (!ctrl.signal.aborted) setLoading(false);
      });
    return () => ctrl.abort();
  }, [savedIdsKey, filters.currency]);

  const items = useMemo(() => {
    const byId = new Map(records.map((r) => [r.id, r]));
    return saved
      .map((entry) => ({ entry, plot: byId.get(entry.id) }))
      .filter((x): x is { entry: (typeof saved)[number]; plot: ListingSummary } => Boolean(x.plot));
  }, [saved, records]);

  const setMode = (next: 'list' | 'compare') => {
    setSearchParams(next === 'compare' ? { mode: 'compare' } : {});
  };

  const toggleExcluded = (id: number) => {
    setExcluded((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
  };

  const showOnMap = () => {
    const next = defaultFilters();
    next.savedOnly = true;
    setFilters(next);
    navigate('/explore');
  };

  const subtitle =
    saved.length > 0 ? `${saved.length} ${saved.length === 1 ? 'plot' : 'plots'}` : '';

  const activeCompare = items.filter((x) => !excluded.includes(x.plot.id));
  const normalizedPpms = activeCompare
    .map((x) => {
      const d = fmtDisplayPrice(x.plot.price, x.plot.currency, filters.currency, rates);
      return perM2Value(d.value, x.plot.area_m2);
    })
    .filter((v): v is number => v != null);
  const bestPpm = normalizedPpms.length >= 2 ? Math.min(...normalizedPpms) : null;
  const bestUnitLabel = currencyPerM2Unit(filters.currency).trim();

  return (
    <div className="bg-[var(--bg-canvas)] min-h-[calc(100vh-56px)] sm:min-h-[calc(100vh-64px)] px-4 sm:px-8 py-5 sm:py-8">
      <div className="max-w-6xl mx-auto space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-0.5">
            <h1 className="text-2xl font-bold text-[var(--text-primary)]">Saved</h1>
            {subtitle && <p className="text-sm text-[var(--text-secondary)] tabular">{subtitle}</p>}
          </div>

          {saved.length > 0 && (
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="inline-flex rounded-lg bg-[var(--bg-surface)] p-0.5 border border-[var(--border-strong)] text-xs sm:text-sm">
                <button
                  type="button"
                  onClick={() => setMode('list')}
                  className={`px-4 py-1.5 rounded-md cursor-pointer transition-colors ${
                    mode === 'list'
                      ? 'bg-[var(--seg-active-bg)] text-[var(--seg-active-text)] font-semibold'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  List
                </button>
                <button
                  type="button"
                  onClick={() => setMode('compare')}
                  className={`px-4 py-1.5 rounded-md cursor-pointer transition-colors ${
                    mode === 'compare'
                      ? 'bg-[var(--seg-active-bg)] text-[var(--seg-active-text)] font-semibold'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  Compare
                </button>
              </div>
              <button
                type="button"
                onClick={showOnMap}
                className="px-3.5 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] hover:bg-[var(--bg-subtle)] text-xs sm:text-sm font-medium text-[var(--text-primary)] cursor-pointer whitespace-nowrap"
              >
                Show on map
              </button>
              <button
                type="button"
                onClick={() => {
                  clearAll();
                  setExcluded([]);
                }}
                className="px-2 py-1 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] underline underline-offset-2 cursor-pointer whitespace-nowrap"
              >
                Clear all
              </button>
            </div>
          )}
        </div>

        {saved.length === 0 ? (
          <div className="rounded-lg bg-[var(--bg-surface)] border border-[var(--border-default)] p-12 text-center space-y-2">
            <div className="text-base font-semibold text-[var(--text-primary)]">No saved plots yet</div>
            <p className="text-sm text-[var(--text-secondary)] max-w-md mx-auto">
              Save plots while browsing to revisit or compare them here.
            </p>
          </div>
        ) : loading && items.length === 0 ? (
          <div className="text-sm text-[var(--text-muted)]">Loading saved plots…</div>
        ) : mode === 'list' ? (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
            {items.map(({ entry, plot: p }) => {
              const loc = displayLocality(p);
              const delta = computeDeltaPct(p.price, p.initial_price);
              const disp = fmtDisplayPrice(p.price, p.currency, filters.currency, rates);
              return (
                <article
                  key={p.id}
                  className="bg-[var(--bg-surface)] rounded-lg border border-[var(--border-default)] overflow-hidden flex flex-col"
                >
                  <div className="relative">
                    <Link to={`/plot/${p.id}`} className="block">
                      <AerialParcelThumb
                        listing={p}
                        width={320}
                        height={240}
                        className="w-full aspect-[4/3]"
                      />
                    </Link>
                    <button
                      type="button"
                      onClick={() => {
                        removeSaved(p.id);
                        setExcluded((cur) => cur.filter((x) => x !== p.id));
                      }}
                      className="absolute top-2.5 right-2.5 px-2.5 py-1 rounded-md bg-[var(--bg-surface)] border border-[var(--border-strong)] text-xs font-medium text-[var(--text-primary)] shadow-sm cursor-pointer hover:bg-[var(--bg-subtle)]"
                    >
                      Remove
                    </button>
                  </div>

                  <div className="p-4 flex-1 flex flex-col gap-3">
                    <div className="space-y-2">
                      <div>
                        <div className="flex items-baseline justify-between gap-2">
                          <Link
                            to={`/plot/${p.id}`}
                            className="text-base font-semibold text-[var(--text-primary)] hover:text-[var(--text-accent)] hover:underline truncate"
                          >
                            {loc}
                          </Link>
                          <span
                            className="text-base font-mono font-semibold text-[var(--text-primary)] tabular whitespace-nowrap"
                            title={disp.originalText ? `Published as ${disp.originalText}` : undefined}
                          >
                            {disp.text}
                          </span>
                        </div>
                        <div className="flex items-baseline justify-between gap-2 text-xs text-[var(--text-muted)] mt-0.5">
                          <span className="font-mono truncate">{p.cadastral_code ?? '—'}</span>
                          <span className="font-mono whitespace-nowrap">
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
                          <span className="font-mono text-[var(--text-primary)]">
                            {p.area_m2 != null ? `${fmtNum(p.area_m2)} m²` : '—'}
                            {p.area_original ? ` · ${p.area_original}` : ''}
                          </span>
                        </div>
                        <div className="flex justify-between gap-2">
                          <span>Location</span>
                          <span className="inline-flex items-center gap-1.5 text-[var(--text-primary)]">
                            <KindDot kind={p.location_kind} />
                            <span>{kindLabel(p.location_kind, p.approx_radius_m)}</span>
                          </span>
                        </div>
                        <div className="flex justify-between gap-2">
                          <span>Portals</span>
                          <span className="text-[var(--text-primary)] text-right">
                            {formatPortalList(p.group_portals || p.portal)}
                          </span>
                        </div>
                      </div>

                      <input
                        type="text"
                        value={entry.note}
                        onChange={(e) => updateNote(p.id, e.target.value)}
                        placeholder="Add a note..."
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
          <div className="rounded-lg bg-[var(--bg-surface)] border border-[var(--border-default)] p-12 text-center">
            <div className="text-base font-semibold text-[var(--text-primary)]">
              Save at least 2 plots to compare.
            </div>
          </div>
        ) : (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="font-medium text-[var(--text-secondary)] mr-1">Comparing:</span>
              {items.map(({ plot: p }) => {
                const shown = !excluded.includes(p.id);
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => toggleExcluded(p.id)}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border font-medium cursor-pointer transition-colors ${
                      shown
                        ? 'border-[var(--accent-solid)] bg-[var(--bg-accent-soft)] text-[var(--text-accent)]'
                        : 'border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <span>
                      {displayLocality(p)} · {fmtShortPrice(fmtDisplayPrice(p.price, p.currency, filters.currency, rates).value, filters.currency)}
                    </span>
                  </button>
                );
              })}
              {activeCompare.length < items.length && (
                <button
                  type="button"
                  onClick={() => setExcluded([])}
                  className="px-2 py-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)] underline underline-offset-2 cursor-pointer"
                >
                  Show all
                </button>
              )}
            </div>

            {activeCompare.length === 0 ? (
              <div className="rounded-lg bg-[var(--bg-surface)] border border-[var(--border-default)] p-10 text-center space-y-3">
                <div className="text-sm font-semibold text-[var(--text-primary)]">
                  All saved plots are hidden from this comparison
                </div>
                <button
                  type="button"
                  onClick={() => setExcluded([])}
                  className="px-4 py-2 rounded-lg bg-[var(--btn-dark-bg)] text-[var(--btn-dark-text)] text-xs font-semibold cursor-pointer"
                >
                  Show all saved plots
                </button>
              </div>
            ) : (
              <div
                className={`grid gap-5 ${
                  activeCompare.length >= 4
                    ? 'grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4'
                    : 'grid-cols-1 md:grid-cols-2 lg:grid-cols-3'
                }`}
              >
                {activeCompare.map(({ entry, plot: c }) => {
                  const loc = displayLocality(c);
                  const disp = fmtDisplayPrice(c.price, c.currency, filters.currency, rates);
                  const ppm = perM2Value(disp.value, c.area_m2);
                  const isBest = bestPpm != null && ppm === bestPpm;
                  const delta = computeDeltaPct(c.price, c.initial_price);
                  return (
                    <div key={c.id} className="polaroid flex flex-col gap-3 rounded-sm">
                      <div className="relative">
                        <Link to={`/plot/${c.id}`} className="block">
                          <AerialParcelThumb
                            listing={c}
                            width={320}
                            height={240}
                            className="w-full aspect-[4/3]"
                          />
                        </Link>
                        <button
                          type="button"
                          onClick={() => toggleExcluded(c.id)}
                          className="absolute top-2 right-2 px-2.5 py-1 rounded-md bg-[var(--bg-surface)] border border-[var(--border-strong)] text-xs font-medium text-[var(--text-primary)] shadow-sm cursor-pointer hover:bg-[var(--bg-subtle)]"
                        >
                          Hide
                        </button>
                      </div>

                      <div className="px-1 space-y-2.5 flex-1 flex flex-col">
                        <Link to={`/plot/${c.id}`} className="block">
                          <div className="text-base font-bold text-[var(--text-primary)] hover:text-[var(--text-accent)] hover:underline">
                            {loc}
                          </div>
                          <div className="text-xs font-mono text-[var(--text-secondary)]">
                            {c.cadastral_code ?? '—'}
                          </div>
                        </Link>

                        <div className="flex items-baseline justify-between gap-2">
                          <span className="text-xl font-mono font-bold tabular text-[var(--text-primary)]">
                            {disp.text}
                          </span>
                          {delta != null && delta < 0 && (
                            <span className="text-xs font-mono font-semibold text-[var(--text-positive)]">
                              {fmtDelta(delta)}
                            </span>
                          )}
                        </div>
                        {disp.originalText && (
                          <div className="text-xs text-[var(--text-muted)] font-mono -mt-1.5">
                            Published: {disp.originalText}
                          </div>
                        )}

                        <div className="space-y-1.5 text-xs border-t border-[var(--border-subtle)] pt-2.5 text-[var(--text-secondary)]">
                          <div className="flex justify-between items-baseline gap-2">
                            <span>Price / m²</span>
                            <span
                              className={`font-mono text-right ${
                                isBest ? 'text-[var(--text-positive)] font-semibold' : 'text-[var(--text-primary)]'
                              }`}
                            >
                              {fmtPerM2(disp.value, c.area_m2, filters.currency)}
                              {isBest ? ` · Lowest ${bestUnitLabel}` : ''}
                            </span>
                          </div>
                          <div className="flex justify-between gap-2">
                            <span>Area</span>
                            <span className="font-mono text-[var(--text-primary)] text-right">
                              {c.area_m2 != null ? `${fmtNum(c.area_m2)} m²` : '—'}
                              {c.area_original ? ` · ${c.area_original}` : ''}
                            </span>
                          </div>
                          <div className="flex justify-between items-center gap-2">
                            <span>Location</span>
                            <span className="inline-flex items-center gap-1.5 text-[var(--text-primary)] text-right">
                              <KindDot kind={c.location_kind} />
                              <span>{kindLabel(c.location_kind, c.approx_radius_m)}</span>
                            </span>
                          </div>
                          <div className="flex justify-between gap-2">
                            <span>Portals</span>
                            <span className="text-right text-[var(--text-primary)]">
                              {formatPortalList(c.group_portals || c.portal)}
                            </span>
                          </div>
                        </div>

                        <div className="pt-2 border-t border-[var(--border-subtle)]">
                          <div className="text-xs text-[var(--text-muted)] mb-1">Price history</div>
                          <PriceSparkline
                            currentPrice={c.price}
                            initialPrice={c.initial_price}
                            currency={c.currency}
                            firstSeenAt={c.first_seen_at}
                          />
                        </div>

                        {entry.note.trim() && (
                          <div className="pt-2 border-t border-[var(--border-subtle)] text-xs mt-auto">
                            <span className="text-[var(--text-muted)]">Note: </span>
                            <span className="text-[var(--text-primary)]">{entry.note.trim()}</span>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
