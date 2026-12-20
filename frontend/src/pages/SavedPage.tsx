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
    <div className="bg-[#F6F9FC] min-h-[calc(100vh-64px)] px-4 sm:px-8 py-8">
      <div className="max-w-6xl mx-auto space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-0.5">
            <h1 className="text-2xl font-bold text-[#0F172A]">Saved</h1>
            {subtitle && <p className="text-sm text-[#475569] tabular">{subtitle}</p>}
          </div>

          {saved.length > 0 && (
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="inline-flex rounded-lg bg-[#FFFFFF] p-0.5 border border-[#DCE3EC] text-xs sm:text-sm">
                <button
                  type="button"
                  onClick={() => setMode('list')}
                  className={`px-4 py-1.5 rounded-md cursor-pointer ${
                    mode === 'list'
                      ? 'bg-[#0F172A] text-[#FFFFFF] font-semibold'
                      : 'text-[#475569] hover:text-[#0F172A]'
                  }`}
                >
                  List
                </button>
                <button
                  type="button"
                  onClick={() => setMode('compare')}
                  className={`px-4 py-1.5 rounded-md cursor-pointer ${
                    mode === 'compare'
                      ? 'bg-[#0F172A] text-[#FFFFFF] font-semibold'
                      : 'text-[#475569] hover:text-[#0F172A]'
                  }`}
                >
                  Compare
                </button>
              </div>
              <button
                type="button"
                onClick={showOnMap}
                className="px-3.5 py-2 rounded-lg border border-[#DCE3EC] bg-[#FFFFFF] hover:bg-[#F8FAFC] text-xs sm:text-sm font-medium text-[#0F172A] cursor-pointer whitespace-nowrap"
              >
                Show on map
              </button>
              <button
                type="button"
                onClick={() => {
                  clearAll();
                  setExcluded([]);
                }}
                className="px-2 py-1 text-xs font-medium text-[#475569] hover:text-[#0F172A] underline underline-offset-2 cursor-pointer whitespace-nowrap"
              >
                Clear all
              </button>
            </div>
          )}
        </div>

        {saved.length === 0 ? (
          <div className="rounded-lg bg-[#FFFFFF] border border-[#E7EDF4] p-12 text-center space-y-2">
            <div className="text-base font-semibold text-[#0F172A]">No saved plots yet</div>
            <p className="text-sm text-[#475569] max-w-md mx-auto">
              Save plots while browsing to revisit or compare them here.
            </p>
          </div>
        ) : loading && items.length === 0 ? (
          <div className="text-sm text-[#64748B]">Loading saved plots…</div>
        ) : mode === 'list' ? (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
            {items.map(({ entry, plot: p }) => {
              const loc = displayLocality(p);
              const delta = computeDeltaPct(p.price, p.initial_price);
              const disp = fmtDisplayPrice(p.price, p.currency, filters.currency, rates);
              return (
                <article
                  key={p.id}
                  className="bg-[#FFFFFF] rounded-lg border border-[#E7EDF4] overflow-hidden flex flex-col"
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
                      className="absolute top-2.5 right-2.5 px-2.5 py-1 rounded-md bg-[#FFFFFF] border border-[#DCE3EC] text-xs font-medium text-[#0F172A] shadow-sm cursor-pointer hover:bg-[#F8FAFC]"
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
                            className="text-base font-semibold text-[#0F172A] hover:text-[#1D63DC] hover:underline truncate"
                          >
                            {loc}
                          </Link>
                          <span
                            className="text-base font-mono font-semibold text-[#0F172A] tabular whitespace-nowrap"
                            title={disp.originalText ? `Published as ${disp.originalText}` : undefined}
                          >
                            {disp.text}
                          </span>
                        </div>
                        <div className="flex items-baseline justify-between gap-2 text-xs text-[#64748B] mt-0.5">
                          <span className="font-mono truncate">{p.cadastral_code ?? '—'}</span>
                          <span className="font-mono whitespace-nowrap">
                            {fmtPerM2(disp.value, p.area_m2, filters.currency)}
                            {delta != null && delta < 0 && (
                              <span className="text-[#15803D] font-semibold ml-1">
                                {fmtDelta(delta)}
                              </span>
                            )}
                          </span>
                        </div>
                      </div>

                      <div className="space-y-1 text-xs text-[#475569] border-t border-[#EEF2F6] pt-2">
                        <div className="flex justify-between gap-2">
                          <span>Area</span>
                          <span className="font-mono text-[#0F172A]">
                            {p.area_m2 != null ? `${fmtNum(p.area_m2)} m²` : '—'}
                            {p.area_original ? ` · ${p.area_original}` : ''}
                          </span>
                        </div>
                        <div className="flex justify-between gap-2">
                          <span>Location</span>
                          <span className="inline-flex items-center gap-1.5 text-[#0F172A]">
                            <KindDot kind={p.location_kind} />
                            <span>{kindLabel(p.location_kind, p.approx_radius_m)}</span>
                          </span>
                        </div>
                        <div className="flex justify-between gap-2">
                          <span>Portals</span>
                          <span className="text-[#0F172A] text-right">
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
                        className="w-full px-3 py-2 rounded-lg border border-[#DCE3EC] bg-[#F8FAFC] focus:bg-[#FFFFFF] focus:border-[#1D63DC] text-xs text-[#0F172A] focus:outline-none"
                      />
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        ) : items.length < 2 ? (
          <div className="rounded-lg bg-[#FFFFFF] border border-[#E7EDF4] p-12 text-center">
            <div className="text-base font-semibold text-[#0F172A]">
              Save at least 2 plots to compare.
            </div>
          </div>
        ) : (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="font-medium text-[#475569] mr-1">Comparing:</span>
              {items.map(({ plot: p }) => {
                const shown = !excluded.includes(p.id);
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => toggleExcluded(p.id)}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border font-medium cursor-pointer transition-colors ${
                      shown
                        ? 'border-[#1D63DC] bg-[#EFF6FF] text-[#1D63DC]'
                        : 'border-[#DCE3EC] bg-[#FFFFFF] text-[#64748B] hover:text-[#0F172A]'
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
                  className="px-2 py-1 text-[#475569] hover:text-[#0F172A] underline underline-offset-2 cursor-pointer"
                >
                  Show all
                </button>
              )}
            </div>

            {activeCompare.length === 0 ? (
              <div className="rounded-lg bg-[#FFFFFF] border border-[#E7EDF4] p-10 text-center space-y-3">
                <div className="text-sm font-semibold text-[#0F172A]">
                  All saved plots are hidden from this comparison
                </div>
                <button
                  type="button"
                  onClick={() => setExcluded([])}
                  className="px-4 py-2 rounded-lg bg-[#0F172A] text-[#FFFFFF] text-xs font-semibold cursor-pointer"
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
                          className="absolute top-2 right-2 px-2.5 py-1 rounded-md bg-[#FFFFFF] border border-[#DCE3EC] text-xs font-medium text-[#0F172A] shadow-sm cursor-pointer hover:bg-[#F8FAFC]"
                        >
                          Hide
                        </button>
                      </div>

                      <div className="px-1 space-y-2.5 flex-1 flex flex-col">
                        <Link to={`/plot/${c.id}`} className="block">
                          <div className="text-base font-bold text-[#0F172A] hover:text-[#1D63DC] hover:underline">
                            {loc}
                          </div>
                          <div className="text-xs font-mono text-[#475569]">
                            {c.cadastral_code ?? '—'}
                          </div>
                        </Link>

                        <div className="flex items-baseline justify-between gap-2">
                          <span className="text-xl font-mono font-bold tabular text-[#0F172A]">
                            {disp.text}
                          </span>
                          {delta != null && delta < 0 && (
                            <span className="text-xs font-mono font-semibold text-[#15803D]">
                              {fmtDelta(delta)}
                            </span>
                          )}
                        </div>
                        {disp.originalText && (
                          <div className="text-xs text-[#64748B] font-mono -mt-1.5">
                            Published: {disp.originalText}
                          </div>
                        )}

                        <div className="space-y-1.5 text-xs border-t border-[#EEF2F6] pt-2.5 text-[#475569]">
                          <div className="flex justify-between items-baseline gap-2">
                            <span>Price / m²</span>
                            <span
                              className={`font-mono text-right ${
                                isBest ? 'text-[#15803D] font-semibold' : 'text-[#0F172A]'
                              }`}
                            >
                              {fmtPerM2(disp.value, c.area_m2, filters.currency)}
                              {isBest ? ` · Lowest ${bestUnitLabel}` : ''}
                            </span>
                          </div>
                          <div className="flex justify-between gap-2">
                            <span>Area</span>
                            <span className="font-mono text-[#0F172A] text-right">
                              {c.area_m2 != null ? `${fmtNum(c.area_m2)} m²` : '—'}
                              {c.area_original ? ` · ${c.area_original}` : ''}
                            </span>
                          </div>
                          <div className="flex justify-between items-center gap-2">
                            <span>Location</span>
                            <span className="inline-flex items-center gap-1.5 text-[#0F172A] text-right">
                              <KindDot kind={c.location_kind} />
                              <span>{kindLabel(c.location_kind, c.approx_radius_m)}</span>
                            </span>
                          </div>
                          <div className="flex justify-between gap-2">
                            <span>Portals</span>
                            <span className="text-right text-[#0F172A]">
                              {formatPortalList(c.group_portals || c.portal)}
                            </span>
                          </div>
                        </div>

                        <div className="pt-2 border-t border-[#EEF2F6]">
                          <div className="text-xs text-[#64748B] mb-1">Price history</div>
                          <PriceSparkline
                            currentPrice={c.price}
                            initialPrice={c.initial_price}
                            currency={c.currency}
                            firstSeenAt={c.first_seen_at}
                          />
                        </div>

                        {entry.note.trim() && (
                          <div className="pt-2 border-t border-[#EEF2F6] text-xs mt-auto">
                            <span className="text-[#64748B]">Note: </span>
                            <span className="text-[#0F172A]">{entry.note.trim()}</span>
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
