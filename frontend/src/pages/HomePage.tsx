import '../terrain/horizon.css';
import { useEffect, useRef, useState } from 'react';
import { SearchSuggestions } from '../components/SearchSuggestions';
import { PageLink, usePageNavigate } from '../navigation';
import { fetchHealth, fetchSuggestions } from '../api';
import { useFilters } from '../filterContext';
import { areaSummary, parseNumericInput, sanitizeDecimalInput, validateRange } from '../format';
import type { AreaUnit, CurrencyFilter, SuggestionItem } from '../types';

const CURRENCIES: { code: CurrencyFilter; symbol: string }[] = [
  { code: 'EUR', symbol: '€' },
  { code: 'MDL', symbol: 'L' },
  { code: 'USD', symbol: '$' },
];

export function HomePage() {
  const { filters, setFilters, setPrevBrowsePath } = useFilters();
  const navigate = usePageNavigate();
  const areaWrap = useRef<HTMLDivElement>(null);
  const currencyWrap = useRef<HTMLDivElement>(null);
  const [totalCount, setTotalCount] = useState<number>();
  const [areaOpen, setAreaOpen] = useState(false);
  const [currencyOpen, setCurrencyOpen] = useState(false);
  const [acOpen, setAcOpen] = useState(false);
  const [acItems, setAcItems] = useState<SuggestionItem[]>([]);
  const [acIndex, setAcIndex] = useState(-1);
  const blurTimer = useRef<number | null>(null);
  const areaError = validateRange(filters.minArea, filters.maxArea, 'area');

  useEffect(() => {
    setPrevBrowsePath('/');
    const ctrl = new AbortController();
    fetchHealth(ctrl.signal)
      .then((h) => {
        if (h.active_listings > 0) setTotalCount(h.active_listings);
      })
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

  const pickSuggestion = (s: SuggestionItem) => {
    setAcOpen(false);
    setAcIndex(-1);
    if (s.listingId) {
      navigate(`/plot/${s.listingId}`);
      return;
    }
    if (s.bounds) {
      setFilters((cur) => ({ ...cur, q: '', commune: '', district: '' }));
      try {
        window.sessionStorage.setItem('landgis_pending_bounds', JSON.stringify(s.bounds));
      } catch {
        // ignore storage errors
      }
      navigate('/explore');
      return;
    }
    setFilters((cur) => ({ ...cur, q: s.query, commune: '', district: '' }));
    navigate('/explore');
  };

  useEffect(() => {
    if (!areaOpen && !currencyOpen) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (areaOpen && !areaWrap.current?.contains(target)) setAreaOpen(false);
      if (currencyOpen && !currencyWrap.current?.contains(target)) setCurrencyOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setAreaOpen(false);
        setCurrencyOpen(false);
      }
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [areaOpen, currencyOpen]);

  const goSearch = () => {
    if (areaError) {
      setAreaOpen(true);
      setCurrencyOpen(false);
      setAcOpen(false);
      return;
    }
    setAcOpen(false);
    setAreaOpen(false);
    setCurrencyOpen(false);
    navigate('/explore');
  };

  const handleQueryKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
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
  };

  const areaText =
    areaSummary(filters.minArea, filters.maxArea, filters.areaUnit) ||
    `Area (${filters.areaUnit === 'ari' ? 'ari' : 'm²'})`;

  const renderAreaPopover = () => (
    <div className="hero-popover absolute left-0 top-full mt-2.5 z-50 w-72 max-w-[calc(100vw-2rem)] rounded-3xl p-4 text-left space-y-3.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold tracking-tight text-[var(--text-primary)]">Area range</span>
        <div className="hero-seg inline-flex rounded-full p-0.5 text-xs">
          <button
            type="button"
            onClick={() => switchUnit('m2')}
            className={`px-2.5 py-0.5 rounded-full cursor-pointer transition-colors ${
              filters.areaUnit === 'm2'
                ? 'bg-[#fdbb30] text-[#0f172a] font-semibold shadow-xs'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            m²
          </button>
          <button
            type="button"
            onClick={() => switchUnit('ari')}
            className={`px-2.5 py-0.5 rounded-full cursor-pointer transition-colors ${
              filters.areaUnit === 'ari'
                ? 'bg-[#fdbb30] text-[#0f172a] font-semibold shadow-xs'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            ari
          </button>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-2.5">
        <label className="text-[11px] font-medium text-[var(--text-secondary)] space-y-1.5">
          <span className="pl-2">Min {filters.areaUnit === 'ari' ? 'ari' : 'm²'}</span>
          <input
            type="text"
            inputMode="decimal"
            autoComplete="off"
            value={filters.minArea}
            onChange={(e) =>
              setFilters((cur) => ({
                ...cur,
                minArea: sanitizeDecimalInput(e.target.value),
              }))
            }
            placeholder={filters.areaUnit === 'ari' ? 'e.g. 5' : 'e.g. 500'}
            aria-invalid={Boolean(areaError)}
            className={`hero-input w-full px-3.5 py-2 rounded-full text-xs font-mono text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none ${
              areaError ? 'hero-input-error' : ''
            }`}
          />
        </label>
        <label className="text-[11px] font-medium text-[var(--text-secondary)] space-y-1.5">
          <span className="pl-2">Max {filters.areaUnit === 'ari' ? 'ari' : 'm²'}</span>
          <input
            type="text"
            inputMode="decimal"
            autoComplete="off"
            value={filters.maxArea}
            onChange={(e) =>
              setFilters((cur) => ({
                ...cur,
                maxArea: sanitizeDecimalInput(e.target.value),
              }))
            }
            placeholder={filters.areaUnit === 'ari' ? 'e.g. 20' : 'e.g. 2000'}
            aria-invalid={Boolean(areaError)}
            className={`hero-input w-full px-3.5 py-2 rounded-full text-xs font-mono text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none ${
              areaError ? 'hero-input-error' : ''
            }`}
          />
        </label>
      </div>
      {areaError && (
        <p role="alert" className="text-xs text-[var(--text-danger)] pl-1">
          {areaError}
        </p>
      )}
      <div className="flex items-center justify-between pt-0.5 text-xs">
        <button
          type="button"
          onClick={() => setFilters((cur) => ({ ...cur, minArea: '', maxArea: '' }))}
          className="px-2 py-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
        >
          Clear
        </button>
        <button
          type="button"
          disabled={Boolean(areaError)}
          onClick={() => setAreaOpen(false)}
          className="px-4 py-1.5 rounded-full bg-[#fdbb30] hover:bg-[#f3b021] disabled:opacity-45 disabled:cursor-not-allowed text-[#0f172a] font-semibold cursor-pointer transition-colors"
        >
          Done
        </button>
      </div>
    </div>
  );

  const browseLabel = totalCount
    ? `Browse ${totalCount.toLocaleString('en-US').replace(/,/g, ' ')} ${totalCount === 1 ? 'listing' : 'listings'}`
    : 'Browse listings';

  return (
    <div className="landing skyline">
      {/* Mobile and tablet */}
      <section className="lg:hidden relative min-h-[calc(100dvh-56px)] sm:min-h-[calc(100dvh-64px)] px-5 pb-5 flex flex-col items-center overflow-x-clip">
        <div className="flex-[1.15] min-h-8" aria-hidden="true" />

        <div className="relative z-10 w-full max-w-[460px] mx-auto text-center">
          <h1 className="text-[40px] sm:text-5xl font-bold tracking-tight text-[var(--text-primary)] leading-[1.08]">
            Land for sale
            <br />
            in <span>Moldova</span>
          </h1>

          <div className="mt-7 relative">
            <form
              role="search"
              autoComplete="off"
              onSubmit={(e) => {
                e.preventDefault();
                goSearch();
              }}
              className="flex items-center bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-full p-1.5 pill-shadow"
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                className="ml-3 shrink-0 text-[var(--text-muted)]"
                aria-hidden="true"
              >
                <circle cx="11" cy="11" r="7" />
                <path d="M20 20l-3.5-3.5" />
              </svg>
              <input
                type="search"
                name="search"
                inputMode="search"
                enterKeyHint="search"
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                data-1p-ignore="true"
                data-lpignore="true"
                data-bwignore="true"
                data-form-type="search"
                value={filters.q}
                onChange={(e) => {
                  setFilters((cur) => ({ ...cur, q: e.target.value }));
                  setAcOpen(true);
                  setAcIndex(-1);
                }}
                onFocus={() => {
                  if (blurTimer.current) window.clearTimeout(blurTimer.current);
                  setAcOpen(true);
                }}
                onBlur={() => {
                  blurTimer.current = window.setTimeout(() => setAcOpen(false), 140);
                }}
                onKeyDown={handleQueryKeyDown}
                aria-label="Search plots by locality or parcel"
                placeholder="Location or parcel"
                className="w-full min-w-0 px-2.5 py-2.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] bg-transparent focus:outline-none"
              />
              <button
                type="submit"
                className="action-gold"
              >
                Search
              </button>
            </form>
            {acOpen && <SearchSuggestions items={acItems} activeIndex={acIndex} onPick={pickSuggestion} />}
          </div>

          <div className={`mt-2.5 text-sm transition-opacity duration-150 ${acOpen && acItems.length > 0 ? 'opacity-0 pointer-events-none' : ''}`}>
            <PageLink
              to="/listings"
              className="font-semibold text-[var(--text-accent)] hover:text-[var(--text-accent-hover)] hover:underline underline-offset-4 tabular"
            >
              {browseLabel} <span aria-hidden="true">→</span>
            </PageLink>
          </div>
        </div>

        <div className="flex-[0.75] min-h-7" aria-hidden="true" />

      </section>

      {/* Desktop */}
      <section className="hidden lg:flex relative px-8 py-14 min-h-[calc(100dvh-64px)] flex-col justify-center overflow-x-clip">
        <div className="w-full max-w-[1360px] mx-auto grid grid-cols-12 gap-6 items-center">
          <div className="col-span-6 relative z-10 text-center xl:px-2 space-y-3">
            <h1 className="text-5xl xl:text-[56px] font-bold tracking-[-0.045em] text-[var(--text-primary)] leading-[1.08]">
              Land for sale{' '}
              <br />
              in <span>Moldova</span>
            </h1>

            <div className="max-w-2xl mx-auto relative">
              <form
                role="search"
                autoComplete="off"
                onSubmit={(e) => {
                  e.preventDefault();
                  goSearch();
                }}
                className="flex flex-row items-center bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-full p-1.5 pill-shadow"
              >
                <div className="relative flex-1 min-w-0 flex items-center">
                  <svg
                    width="15"
                    height="15"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    className="ml-3 shrink-0 text-[var(--text-muted)]"
                    aria-hidden="true"
                  >
                    <circle cx="11" cy="11" r="7" />
                    <path d="M20 20l-3.5-3.5" />
                  </svg>
                  <input
                    type="search"
                    name="search"
                    inputMode="search"
                    enterKeyHint="search"
                    autoComplete="off"
                    autoCorrect="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    data-1p-ignore="true"
                    data-lpignore="true"
                    data-bwignore="true"
                    data-form-type="search"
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
                      setCurrencyOpen(false);
                    }}
                    onBlur={() => {
                      blurTimer.current = window.setTimeout(() => setAcOpen(false), 140);
                    }}
                    onKeyDown={handleQueryKeyDown}
                    aria-label="Search plots by locality or parcel"
                    placeholder="Location or parcel"
                    className="w-full min-w-0 px-2.5 py-2.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] bg-transparent focus:outline-none"
                  />
                </div>

                <div className="w-px h-6 bg-[var(--border-default)]" />

                <div className="relative w-[104px] xl:w-[132px] shrink-0" ref={areaWrap}>
                  <button
                    type="button"
                    aria-expanded={areaOpen}
                    onClick={() => {
                      setAreaOpen((o) => !o);
                      setCurrencyOpen(false);
                      setAcOpen(false);
                    }}
                    className={`w-full px-3 py-2.5 text-sm text-center cursor-pointer truncate transition-colors ${
                      areaOpen || areaSummary(filters.minArea, filters.maxArea, filters.areaUnit)
                        ? 'text-[var(--text-primary)] font-medium'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {areaText}
                  </button>
                  {areaOpen && renderAreaPopover()}
                </div>

                <div className="w-px h-6 bg-[var(--border-default)]" />

                <div className="relative shrink-0" ref={currencyWrap}>
                  <button
                    type="button"
                    aria-label="Currency"
                    aria-haspopup="listbox"
                    aria-expanded={currencyOpen}
                    onClick={() => {
                      setCurrencyOpen((o) => !o);
                      setAreaOpen(false);
                      setAcOpen(false);
                    }}
                    className={`inline-flex items-center gap-1.5 px-3 py-2.5 text-sm font-medium focus:outline-none cursor-pointer transition-colors ${
                      currencyOpen
                        ? 'text-[var(--text-primary)]'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <span>{filters.currency}</span>
                    <svg
                      width="12"
                      height="12"
                      viewBox="0 0 12 12"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.7"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                      className={`opacity-75 transition-transform duration-150 ${currencyOpen ? 'rotate-180' : ''}`}
                    >
                      <path d="m2.5 4.25 3.5 3.5 3.5-3.5" />
                    </svg>
                  </button>
                  {currencyOpen && (
                    <div
                      role="listbox"
                      aria-label="Currency"
                      className="hero-popover absolute right-0 top-full mt-2.5 z-50 w-32 rounded-3xl p-1.5 text-left space-y-0.5"
                    >
                      {CURRENCIES.map((c) => {
                        const active = filters.currency === c.code;
                        return (
                          <button
                            key={c.code}
                            type="button"
                            role="option"
                            aria-selected={active}
                            onClick={() => {
                              setFilters((cur) => ({ ...cur, currency: c.code }));
                              setCurrencyOpen(false);
                            }}
                            className={`hero-option w-full px-2.5 py-2 rounded-2xl text-sm flex items-center justify-between gap-2 cursor-pointer ${
                              active ? 'is-active font-semibold' : ''
                            }`}
                          >
                            <span className="inline-flex items-center gap-2">
                              <span className={`w-6 h-6 rounded-full inline-flex items-center justify-center font-mono text-xs ${
                                active
                                  ? 'bg-[#fdbb30] text-[#0f172a] font-bold'
                                  : 'hero-badge text-[var(--text-secondary)]'
                              }`}>
                                {c.symbol}
                              </span>
                              <span>{c.code}</span>
                            </span>
                            {active && (
                              <svg
                                width="12"
                                height="12"
                                viewBox="0 0 16 16"
                                fill="none"
                                stroke="#fdbb30"
                                strokeWidth="2.4"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                aria-hidden="true"
                              >
                                <path d="M3.5 8.5 6.5 11.5 12.5 4.5" />
                              </svg>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                <button
                  type="submit"
                  disabled={Boolean(areaError)}
                  className="action-gold"
                >
                  Search
                </button>
              </form>

              {acOpen && <SearchSuggestions items={acItems} activeIndex={acIndex} onPick={pickSuggestion} />}
            </div>

            <div className={`flex flex-wrap items-center justify-center text-sm transition-opacity duration-150 ${acOpen && acItems.length > 0 ? 'opacity-0 pointer-events-none' : ''}`}>
              <PageLink
                to="/listings"
                className="font-semibold text-[var(--text-accent)] hover:text-[var(--text-accent-hover)] hover:underline underline-offset-4 tabular"
              >
                {browseLabel} <span aria-hidden="true">→</span>
              </PageLink>
            </div>
          </div>

        </div>
      </section>
      <footer className="scene-footer">
        <PageLink to="/privacy" className="hover:underline">Privacy policy</PageLink>
        <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer"
          title="Road and building data from OpenStreetMap" className="hover:underline">
          © OpenStreetMap contributors
        </a>
      </footer>
    </div>
  );
}
