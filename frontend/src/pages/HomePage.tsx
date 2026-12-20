import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { fetchHealth, fetchListings, fetchSuggestions } from '../api';
import { ListingThumb } from '../components/ListingThumb';
import { useFilters, defaultFilters } from '../filterContext';
import { areaSummary, displayLocality, fmtShortPrice } from '../format';
import type { AreaUnit, CurrencyFilter, ListingSummary, SuggestionItem } from '../types';

export function HomePage() {
  const { filters, setFilters, setPrevBrowsePath } = useFilters();
  const navigate = useNavigate();
  const [samples, setSamples] = useState<ListingSummary[]>([]);
  const [totalCount, setTotalCount] = useState<number>(6602);
  const [areaOpen, setAreaOpen] = useState(false);
  const [acOpen, setAcOpen] = useState(false);
  const [acItems, setAcItems] = useState<SuggestionItem[]>([]);
  const [acIndex, setAcIndex] = useState(-1);
  const blurTimer = useRef<number | null>(null);

  useEffect(() => {
    setPrevBrowsePath('/');
    const ctrl = new AbortController();
    fetchHealth(ctrl.signal)
      .then((h) => {
        if (h.active_listings > 0) setTotalCount(h.active_listings);
      })
      .catch(() => {});

    const sampleFilters = defaultFilters();
    sampleFilters.kinds = ['exact_parcel', 'portion', 'approximate'];
    fetchListings(sampleFilters, { page: 0, size: 6, signal: ctrl.signal })
      .then((res) => setSamples(res.items.slice(0, 6)))
      .catch(() => {});
    return () => ctrl.abort();
  }, [setPrevBrowsePath]);

  useEffect(() => {
    if (!acOpen) return;
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => {
      fetchSuggestions(filters.q, ctrl.signal)
        .then(setAcItems)
        .catch(() => {});
    }, 180);
    return () => {
      window.clearTimeout(timer);
      ctrl.abort();
    };
  }, [acOpen, filters.q]);

  const switchUnit = (nextUnit: AreaUnit) => {
    if (nextUnit === filters.areaUnit) return;
    const factor = nextUnit === 'm2' ? 100 : 0.01;
    const convert = (raw: string) => {
      const n = Number(raw.replace(/\s+/g, '').replace(',', '.'));
      if (!raw.trim() || !Number.isFinite(n)) return raw;
      return String(Math.round(n * factor * 100) / 100);
    };
    setFilters((cur) => ({
      ...cur,
      areaUnit: nextUnit,
      minArea: convert(cur.minArea),
      maxArea: convert(cur.maxArea),
    }));
  };

  const pickSuggestion = (s: SuggestionItem) => {
    setAcOpen(false);
    setAcIndex(-1);
    if (s.listingId) {
      navigate(`/plot/${s.listingId}`);
      return;
    }
    setFilters((cur) => ({ ...cur, q: s.query }));
    navigate('/explore');
  };

  const goSearch = () => {
    setAcOpen(false);
    setAreaOpen(false);
    navigate('/explore');
  };

  const areaText =
    areaSummary(filters.minArea, filters.maxArea, filters.areaUnit) ||
    `Min–max ${filters.areaUnit === 'ari' ? 'ari' : 'm²'}`;

  const renderPolaroid = (p: ListingSummary, rotCls: string) => {
    const cap = `${displayLocality(p)} · ${fmtShortPrice(p.price, p.currency)}`;
    return (
      <Link
        key={p.id}
        to={`/plot/${p.id}`}
        className={`polaroid ${rotCls} block w-full max-w-[198px] text-left`}
      >
        <ListingThumb src={p.thumbnail_url} alt={cap} className="w-full h-[132px]" />
        <div className="pt-2 text-center text-xs font-medium text-[#0F172A] truncate">{cap}</div>
      </Link>
    );
  };

  const leftItems = [samples[0], samples[2], samples[3]].filter(Boolean) as ListingSummary[];
  const rightItems = [samples[1], samples[4], samples[5]].filter(Boolean) as ListingSummary[];
  const leftRots = ['rot-l1', 'rot-l2', 'rot-l3'];
  const rightRots = ['rot-r1', 'rot-r2', 'rot-r3'];

  return (
    <section className="relative bg-[#F6F9FC] px-4 sm:px-8 py-10 lg:py-12 min-h-[calc(100vh-64px)] flex items-center">
      <div className="w-full max-w-[1360px] mx-auto grid grid-cols-1 lg:grid-cols-12 gap-6 items-center">
        <div className="hidden lg:flex lg:col-span-3 flex-col items-center gap-5">
          {leftItems.map((p, idx) => (
            <div key={p.id} className={idx === 1 ? 'self-start -mt-3' : idx === 2 ? 'self-end -mt-3' : 'self-end'}>
              {renderPolaroid(p, leftRots[idx])}
            </div>
          ))}
        </div>

        <div className="lg:col-span-6 text-center px-2 space-y-5">
          <h1 className="text-4xl sm:text-5xl font-bold tracking-tight text-[#0F172A] leading-[1.08]">
            Land for sale
            <br />
            in Moldova.
          </h1>
          <p className="text-sm sm:text-base text-[#475569] max-w-md mx-auto leading-relaxed">
            Listings from 999.md, Proimobil &amp; CasaMare on one map, with parcel boundaries and
            price history.
          </p>

          <div className="max-w-2xl mx-auto relative">
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center bg-[#FFFFFF] border border-[#DCE3EC] rounded-2xl sm:rounded-full p-1.5 pill-shadow">
              <div className="relative flex-1 min-w-0 flex items-center">
                <svg
                  width="15"
                  height="15"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="#64748B"
                  strokeWidth="2"
                  className="ml-3 shrink-0"
                  aria-hidden="true"
                >
                  <circle cx="11" cy="11" r="7" />
                  <path d="M20 20l-3.5-3.5" />
                </svg>
                <input
                  type="text"
                  autoComplete="off"
                  value={filters.q}
                  onChange={(e) => {
                    setFilters((cur) => ({ ...cur, q: e.target.value }));
                    setAcOpen(true);
                    setAcIndex(-1);
                  }}
                  onFocus={() => {
                    if (blurTimer.current) window.clearTimeout(blurTimer.current);
                    setAcOpen(true);
                    setAreaOpen(false);
                  }}
                  onBlur={() => {
                    blurTimer.current = window.setTimeout(() => setAcOpen(false), 140);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowDown') {
                      e.preventDefault();
                      setAcIndex((i) => Math.min(acItems.length - 1, i + 1));
                    } else if (e.key === 'ArrowUp') {
                      e.preventDefault();
                      setAcIndex((i) => Math.max(-1, i - 1));
                    } else if (e.key === 'Escape') {
                      setAcOpen(false);
                      setAcIndex(-1);
                    } else if (e.key === 'Enter') {
                      if (acIndex >= 0 && acItems[acIndex]) pickSuggestion(acItems[acIndex]);
                      else goSearch();
                    }
                  }}
                  placeholder="Address, village, or cadastral code"
                  className="w-full min-w-0 px-2.5 py-2.5 text-sm text-[#0F172A] bg-transparent focus:outline-none"
                />
              </div>

              <div className="hidden sm:block w-px h-6 bg-[#E2E8F0]" />

              <div className="relative sm:w-[144px] shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    setAreaOpen((o) => !o);
                    setAcOpen(false);
                  }}
                  className={`w-full px-3 py-2.5 text-xs sm:text-sm text-left sm:text-center cursor-pointer truncate ${
                    areaSummary(filters.minArea, filters.maxArea, filters.areaUnit)
                      ? 'text-[#0F172A] font-medium'
                      : 'text-[#475569]'
                  }`}
                >
                  {areaText}
                </button>
                {areaOpen && (
                  <div className="absolute left-0 sm:left-1/2 sm:-translate-x-1/2 top-full mt-2 z-50 w-64 bg-[#FFFFFF] border border-[#DCE3EC] rounded-xl map-card-shadow p-3.5 text-left space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-[#0F172A]">Area range</span>
                      <div className="inline-flex rounded-lg bg-[#F1F5F9] p-0.5 border border-[#E2E8F0] text-xs">
                        <button
                          type="button"
                          onClick={() => switchUnit('m2')}
                          className={`px-2 py-0.5 rounded-md cursor-pointer ${
                            filters.areaUnit === 'm2'
                              ? 'bg-[#FFFFFF] text-[#0F172A] font-semibold shadow-sm'
                              : 'text-[#475569]'
                          }`}
                        >
                          m²
                        </button>
                        <button
                          type="button"
                          onClick={() => switchUnit('ari')}
                          className={`px-2 py-0.5 rounded-md cursor-pointer ${
                            filters.areaUnit === 'ari'
                              ? 'bg-[#FFFFFF] text-[#0F172A] font-semibold shadow-sm'
                              : 'text-[#475569]'
                          }`}
                        >
                          ari
                        </button>
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <label className="text-xs text-[#475569] space-y-1">
                        <span>Min {filters.areaUnit === 'ari' ? 'ari' : 'm²'}</span>
                        <input
                          type="number"
                          min={0}
                          value={filters.minArea}
                          onChange={(e) =>
                            setFilters((cur) => ({ ...cur, minArea: e.target.value }))
                          }
                          placeholder="e.g. 5"
                          className="w-full px-2.5 py-1.5 rounded-lg border border-[#DCE3EC] text-xs font-mono text-[#0F172A] focus:outline-none focus:border-[#1D63DC]"
                        />
                      </label>
                      <label className="text-xs text-[#475569] space-y-1">
                        <span>Max {filters.areaUnit === 'ari' ? 'ari' : 'm²'}</span>
                        <input
                          type="number"
                          min={0}
                          value={filters.maxArea}
                          onChange={(e) =>
                            setFilters((cur) => ({ ...cur, maxArea: e.target.value }))
                          }
                          placeholder="e.g. 20"
                          className="w-full px-2.5 py-1.5 rounded-lg border border-[#DCE3EC] text-xs font-mono text-[#0F172A] focus:outline-none focus:border-[#1D63DC]"
                        />
                      </label>
                    </div>
                    <div className="flex items-center justify-between pt-1 text-xs">
                      <button
                        type="button"
                        onClick={() => setFilters((cur) => ({ ...cur, minArea: '', maxArea: '' }))}
                        className="text-[#475569] hover:text-[#0F172A] cursor-pointer"
                      >
                        Clear
                      </button>
                      <button
                        type="button"
                        onClick={() => setAreaOpen(false)}
                        className="px-3 py-1 rounded-lg bg-[#0F172A] text-[#FFFFFF] font-medium cursor-pointer"
                      >
                        Done
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <div className="hidden sm:block w-px h-6 bg-[#E2E8F0]" />

              <select
                aria-label="Currency"
                value={filters.currency}
                onChange={(e) =>
                  setFilters((cur) => ({ ...cur, currency: e.target.value as CurrencyFilter }))
                }
                className="px-3 py-2.5 text-xs sm:text-sm text-[#475569] bg-transparent focus:outline-none cursor-pointer shrink-0"
              >
                <option value="ALL">EUR / MDL</option>
                <option value="EUR">EUR</option>
                <option value="MDL">MDL</option>
                <option value="USD">USD</option>
              </select>

              <button
                type="button"
                onClick={goSearch}
                className="px-6 py-2.5 rounded-xl sm:rounded-full bg-[#FDBB30] hover:bg-[#F3B021] text-[#0F172A] text-sm font-semibold cursor-pointer whitespace-nowrap shrink-0"
              >
                Search
              </button>
            </div>

            {acOpen && (
              <div
                className="absolute left-0 right-0 top-full mt-2 z-50 bg-[#FFFFFF] border border-[#DCE3EC] rounded-xl map-card-shadow overflow-hidden py-1.5 text-left"
                role="listbox"
              >
                {acItems.length === 0 ? (
                  <div className="px-3.5 py-2 text-xs text-[#64748B]">
                    Press Enter to search &ldquo;{filters.q.trim()}&rdquo;
                  </div>
                ) : (
                  acItems.map((s, idx) => (
                    <button
                      key={`${s.query}-${s.listingId ?? 'q'}-${idx}`}
                      type="button"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        pickSuggestion(s);
                      }}
                      className={`w-full px-3.5 py-2 text-left flex items-center justify-between gap-3 cursor-pointer ${
                        idx === acIndex
                          ? 'bg-[#EFF6FF] text-[#1D63DC]'
                          : 'hover:bg-[#F6F9FC] text-[#0F172A]'
                      }`}
                    >
                      <span className="text-xs sm:text-sm font-medium truncate">{s.label}</span>
                      <span className="text-xs text-[#64748B] whitespace-nowrap shrink-0 tabular">
                        {s.meta}
                      </span>
                    </button>
                  ))
                )}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-center text-sm pt-1">
            <Link
              to="/listings"
              className="font-semibold text-[#1D63DC] hover:text-[#154EB5] hover:underline underline-offset-4 tabular"
            >
              Browse all {totalCount.toLocaleString('en-US').replace(/,/g, ' ')} listings →
            </Link>
          </div>
        </div>

        <div className="hidden lg:flex lg:col-span-3 flex-col items-center gap-5">
          {rightItems.map((p, idx) => (
            <div key={p.id} className={idx === 1 ? 'self-end -mt-3' : idx === 2 ? 'self-start -mt-3' : 'self-start'}>
              {renderPolaroid(p, rightRots[idx])}
            </div>
          ))}
        </div>

        {samples.length > 0 && (
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-4 lg:hidden pt-4">
            {samples.map((p, i) => renderPolaroid(p, i % 2 === 0 ? 'rot-l3' : 'rot-r3'))}
          </div>
        )}
      </div>
    </section>
  );
}
