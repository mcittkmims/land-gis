import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { fetchListings, fetchMapBounds } from '../api';
import { AerialParcelThumb, type AerialParcelInput } from '../components/AerialParcelThumb';
import { BookmarkIcon } from '../components/BrandLogo';
import { PlotMap } from '../components/PlotMap';
import { SearchToolbar } from '../components/SearchToolbar';
import { useFilters } from '../filterContext';
import {
  computeDeltaPct,
  displayLocality,
  displaySubarea,
  fmtDelta,
  fmtDisplayPrice,
  fmtNum,
  kindLabel,
  kindShort,
} from '../format';
import { useSavedStore } from '../savedStore';
import type { ListingSummary, MapBounds, MapFeature } from '../types';

interface SelectedPeek {
  id: number;
  locality: string;
  priceStr: string;
  areaStr: string;
  kindStr: string;
  thumbListing: AerialParcelInput;
}

export function ExplorePage() {
  const { filters, resetFilters, activeFilterCount, setPrevBrowsePath, rates } = useFilters();
  const { saved, isSaved, toggleSave } = useSavedStore();
  const navigate = useNavigate();

  const [mapOnly, setMapOnly] = useState(false);
  const [mobileView, setMobileView] = useState<'map' | 'list'>('map');
  const [mapBase, setMapBase] = useState<'vector' | 'ortho'>('vector');
  const [mapZoom, setMapZoom] = useState(10);
  const [mapBounds, setMapBounds] = useState<MapBounds | null>(null);
  const [zoomCmd, setZoomCmd] = useState<{ zoom: number; seq: number } | null>(null);
  const [focusTarget, setFocusTarget] = useState<{ lon: number; lat: number; zoom?: number; seq: number } | null>(null);
  const [fitBoundsCmd, setFitBoundsCmd] = useState<{ bounds: MapBounds; seq: number } | null>(null);
  const seqRef = useRef(0);

  const [items, setItems] = useState<ListingSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [mapPeek, setMapPeek] = useState<SelectedPeek | null>(null);
  const [clusterStack, setClusterStack] = useState<MapFeature[]>([]);
  const [clusterIdx, setClusterIdx] = useState(0);
  const [mapEmpty, setMapEmpty] = useState(false);

  const savedIds = useMemo(() => saved.map((s) => s.id), [saved]);
  const savedKey = filters.savedOnly ? savedIds.join(',') : '';

  const boundsKey = mapBounds
    ? `${mapBounds.minLon.toFixed(4)},${mapBounds.minLat.toFixed(4)},${mapBounds.maxLon.toFixed(4)},${mapBounds.maxLat.toFixed(4)}`
    : '';

  const handleBoundsChange = useCallback((next: MapBounds) => {
    setMapBounds((prev) => {
      if (
        prev &&
        prev.minLon.toFixed(4) === next.minLon.toFixed(4) &&
        prev.minLat.toFixed(4) === next.minLat.toFixed(4) &&
        prev.maxLon.toFixed(4) === next.maxLon.toFixed(4) &&
        prev.maxLat.toFixed(4) === next.maxLat.toFixed(4)
      ) {
        return prev;
      }
      return next;
    });
  }, []);

  useEffect(() => {
    setPrevBrowsePath('/explore');
  }, [setPrevBrowsePath]);

  // Auto-fit map when the user filters by search text, district, commune, or Saved only
  const placeIntentKey = `${filters.q.trim()}|${filters.district.trim()}|${filters.commune.trim()}|${
    filters.savedOnly ? savedKey : ''
  }`;
  useEffect(() => {
    const hasPlaceIntent =
      Boolean(filters.q.trim()) ||
      Boolean(filters.district.trim()) ||
      Boolean(filters.commune.trim()) ||
      filters.savedOnly;
    if (!hasPlaceIntent) return;

    const ctrl = new AbortController();
    const timer = window.setTimeout(() => {
      fetchMapBounds(filters, { savedIds, signal: ctrl.signal })
        .then((res) => {
          if (
            ctrl.signal.aborted ||
            res.count <= 0 ||
            res.minLon == null ||
            res.minLat == null ||
            res.maxLon == null ||
            res.maxLat == null
          ) {
            return;
          }
          seqRef.current += 1;
          setFitBoundsCmd({
            bounds: {
              minLon: res.minLon,
              minLat: res.minLat,
              maxLon: res.maxLon,
              maxLat: res.maxLat,
            },
            seq: seqRef.current,
          });
        })
        .catch(() => {});
    }, 320);
    return () => {
      window.clearTimeout(timer);
      ctrl.abort();
    };
  }, [placeIntentKey]);

  useEffect(() => {
    if (!mapBounds) return;
    const ctrl = new AbortController();
    setLoading(true);
    setError(null);
    fetchListings(filters, {
      page: 0,
      size: 24,
      savedIds,
      bounds: mapBounds,
      signal: ctrl.signal,
    })
      .then((res) => {
        setItems(res.items);
        setTotal(res.total);
        setPage(0);
        const firstMapped = res.items.find((x) => x.lat != null && x.lon != null) ?? null;
        if (firstMapped) {
          setSelectedId((cur) => cur ?? firstMapped.id);
        }
      })
      .catch((e: Error) => {
        if (ctrl.signal.aborted) return;
        setError(e.message);
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setLoading(false);
      });
    return () => ctrl.abort();
  }, [filters, savedKey, boundsKey]);

  useEffect(() => {
    setClusterStack([]);
    setClusterIdx(0);
  }, [filters, savedKey]);

  const loadMore = () => {
    if (!mapBounds) return;
    const nextPage = page + 1;
    fetchListings(filters, { page: nextPage, size: 24, savedIds, bounds: mapBounds })
      .then((res) => {
        setItems((cur) => {
          const seen = new Set(cur.map((x) => x.id));
          return [...cur, ...res.items.filter((x) => !seen.has(x.id))];
        });
        setPage(nextPage);
        setTotal(res.total);
      })
      .catch(() => {});
  };

  const selectedFromList = items.find((p) => p.id === selectedId) ?? null;
  const activePeek: SelectedPeek | null =
    mapPeek && mapPeek.id === selectedId
      ? mapPeek
      : selectedFromList
        ? {
            id: selectedFromList.id,
            locality: displayLocality(selectedFromList),
            priceStr: fmtDisplayPrice(
              selectedFromList.price,
              selectedFromList.currency,
              filters.currency,
              rates
            ).text,
            areaStr: selectedFromList.area_m2 != null ? `${fmtNum(selectedFromList.area_m2)} m²` : '',
            kindStr: kindLabel(selectedFromList.location_kind, selectedFromList.approx_radius_m),
            thumbListing: selectedFromList,
          }
        : null;

  const featureToPeek = (f: MapFeature): SelectedPeek => ({
    id: f.id,
    locality: displayLocality(f),
    priceStr: fmtDisplayPrice(f.price, f.currency, filters.currency, rates).text,
    areaStr: f.area_m2 != null ? `${fmtNum(f.area_m2)} m²` : '',
    kindStr: kindLabel(f.location_kind, f.approx_radius_m),
    thumbListing: f,
  });

  const handleSelectFeature = (f: MapFeature) => {
    setClusterStack([]);
    setClusterIdx(0);
    setSelectedId(f.id);
    setMapPeek(featureToPeek(f));
  };

  const handleSelectCluster = (features: MapFeature[]) => {
    if (features.length === 0) return;
    setClusterStack(features);
    setClusterIdx(0);
    setSelectedId(features[0].id);
    setMapPeek(featureToPeek(features[0]));
  };

  const stepCluster = (delta: number) => {
    if (clusterStack.length < 2) return;
    const nextIdx = (clusterIdx + delta + clusterStack.length) % clusterStack.length;
    const nextFeat = clusterStack[nextIdx];
    setClusterIdx(nextIdx);
    setSelectedId(nextFeat.id);
    setMapPeek(featureToPeek(nextFeat));
  };

  const handleSelectCard = (p: ListingSummary) => {
    if (p.lat != null && p.lon != null) {
      setClusterStack([]);
      setClusterIdx(0);
      setSelectedId(p.id);
      setMapPeek({
        id: p.id,
        locality: displayLocality(p),
        priceStr: fmtDisplayPrice(p.price, p.currency, filters.currency, rates).text,
        areaStr: p.area_m2 != null ? `${fmtNum(p.area_m2)} m²` : '',
        kindStr: kindLabel(p.location_kind, p.approx_radius_m),
        thumbListing: p,
      });
      const focusZoom =
        p.location_kind === 'exact_parcel' || p.location_kind === 'portion'
          ? 16
          : (p.approx_radius_m ?? 300) >= 2000
            ? 13
            : 14.5;
      seqRef.current += 1;
      setFocusTarget({ lon: p.lon, lat: p.lat, zoom: focusZoom, seq: seqRef.current });
      setMobileView('map');
    } else {
      navigate(`/plot/${p.id}`);
    }
  };

  const setZoom = (zoom: number) => {
    seqRef.current += 1;
    setZoomCmd({ zoom, seq: seqRef.current });
  };

  const canLoadMore = items.length < total;

  return (
    <div className="flex flex-col">
      <SearchToolbar
        context="explore"
        exploreMapOnly={mapOnly}
        onExploreMapOnly={setMapOnly}
        mobileExploreView={mobileView}
        onMobileExploreView={setMobileView}
      />

      <div className="grid grid-cols-1 lg:grid-cols-12">
        {!mapOnly && (
          <div
            className={`${
              mobileView === 'list' ? 'block' : 'hidden'
            } lg:block lg:col-span-5 lg:border-r border-[var(--border-default)] bg-[var(--bg-subtle)] lg:max-h-[calc(100vh-132px)] overflow-y-auto p-3.5 sm:p-4 space-y-2.5 sm:space-y-3`}
          >
            <div className="flex items-center justify-between gap-2 text-xs text-[var(--text-muted)] px-1 tabular">
              <span>
                {!mapBounds || (loading && items.length === 0)
                  ? 'Loading…'
                  : `${total.toLocaleString('en-US').replace(/,/g, ' ')} ${
                      total === 1 ? 'listing' : 'listings'
                    } in map area`}
              </span>
              {loading && items.length > 0 && (
                <span className="text-[11px] text-[var(--text-muted)]">Updating…</span>
              )}
            </div>

            {error && (
              <div className="rounded-xl bg-[var(--bg-danger-soft)] border border-[var(--border-danger)] p-4 text-xs text-[var(--text-danger-deep)]">
                Could not load listings ({error}).
              </div>
            )}

            {mapBounds && !loading && items.length === 0 && !error && (
              <div className="rounded-xl bg-[var(--bg-surface)] border border-[var(--border-strong)] p-8 text-center space-y-3">
                <div className="text-sm font-semibold text-[var(--text-primary)]">
                  No mapped plots in this area
                </div>
                <p className="text-xs text-[var(--text-secondary)]">
                  Pan or zoom out on the map, or adjust your filters.
                </p>
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => setZoom(Math.max(8, mapZoom - 2))}
                    className="px-4 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] hover:bg-[var(--bg-subtle)] text-[var(--text-primary)] text-xs font-semibold cursor-pointer"
                  >
                    Zoom out
                  </button>
                  {activeFilterCount > 0 && (
                    <button
                      type="button"
                      onClick={() => resetFilters(true)}
                      className="px-4 py-2 rounded-lg bg-[var(--btn-dark-bg)] hover:bg-[var(--btn-dark-hover)] text-[var(--btn-dark-text)] text-xs font-semibold cursor-pointer"
                    >
                      Clear filters
                    </button>
                  )}
                </div>
              </div>
            )}

            {items.map((p) => {
              const isSel = p.id === selectedId;
              const savedFlag = isSaved(p.id);
              const delta = computeDeltaPct(p.price, p.initial_price);
              const loc = displayLocality(p);
              const sub = displaySubarea(p);
              const disp = fmtDisplayPrice(p.price, p.currency, filters.currency, rates);
              return (
                <article
                  key={p.id}
                  onClick={() => handleSelectCard(p)}
                  className={`flex gap-3 p-2.5 rounded-xl border cursor-pointer transition-colors ${
                    isSel
                      ? 'bg-[var(--bg-surface)] border-[var(--accent-solid)] shadow-sm'
                      : 'bg-[var(--bg-surface)] border-[var(--border-default)] hover:border-[var(--border-hover)]'
                  }`}
                >
                  <div className="shrink-0">
                    <AerialParcelThumb
                      listing={p}
                      width={160}
                      height={124}
                      className="w-[108px] h-[84px] rounded-lg"
                    />
                  </div>
                  <div className="min-w-0 flex-1 flex flex-col justify-between">
                    <div>
                      <div className="flex items-baseline justify-between gap-2">
                        <Link
                          to={`/plot/${p.id}`}
                          onClick={(e) => e.stopPropagation()}
                          className="text-sm font-semibold text-[var(--text-primary)] hover:text-[var(--text-accent)] hover:underline text-left truncate"
                        >
                          {loc}
                        </Link>
                        <span
                          className="text-sm font-mono font-semibold text-[var(--text-primary)] tabular whitespace-nowrap"
                          title={disp.originalText ? `Published as ${disp.originalText}` : undefined}
                        >
                          {disp.text}
                          {delta != null && delta < 0 && (
                            <span className="text-xs text-[var(--text-positive)] ml-1">{fmtDelta(delta)}</span>
                          )}
                        </span>
                      </div>
                      {sub && <div className="text-xs text-[var(--text-secondary)] truncate mt-0.5">{sub}</div>}
                    </div>
                    <div className="flex items-center justify-between gap-2 text-xs pt-1">
                      <span className="text-[var(--text-secondary)] truncate tabular">
                        {p.area_m2 != null ? `${fmtNum(p.area_m2)} m²` : '—'}
                        {p.area_original && (
                          <span className="hidden sm:inline">{` · ${p.area_original}`}</span>
                        )}{' '}
                        · {kindShort(p.location_kind, p.approx_radius_m)}
                      </span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleSave(p.id);
                        }}
                        className={`inline-flex items-center gap-1 font-medium cursor-pointer whitespace-nowrap ${
                          savedFlag ? 'text-[var(--text-primary)]' : 'text-[var(--text-accent)]'
                        }`}
                      >
                        <BookmarkIcon filled={savedFlag} size={12} />
                        <span>{savedFlag ? 'Saved' : 'Save'}</span>
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}

            {canLoadMore && (
              <div className="pt-2 pb-4 text-center">
                <button
                  type="button"
                  onClick={loadMore}
                  className="px-4 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] hover:bg-[var(--bg-muted)] text-xs font-medium text-[var(--text-primary)] cursor-pointer"
                >
                  Load more ({items.length} of {total.toLocaleString('en-US').replace(/,/g, ' ')})
                </button>
              </div>
            )}
          </div>
        )}

        <div
          className={`explore-map-wrap ${mapOnly ? 'lg:col-span-12' : 'lg:col-span-7'} ${
            mobileView === 'map' ? 'block' : 'hidden'
          } lg:block relative`}
        >
          <PlotMap
            baseMode={mapBase}
            filters={filters}
            savedIds={filters.savedOnly ? savedIds : undefined}
            selectedId={selectedId}
            focusTarget={focusTarget}
            fitBoundsCommand={fitBoundsCmd}
            zoomCommand={zoomCmd}
            onSelectFeature={handleSelectFeature}
            onSelectCluster={handleSelectCluster}
            onZoomChange={setMapZoom}
            onBoundsChange={handleBoundsChange}
            onEmptyChange={setMapEmpty}
            className="w-full h-[calc(100dvh-166px)] min-h-[420px] lg:h-[calc(100vh-132px)] lg:min-h-[560px]"
          />

          <div className="absolute top-3 left-3 hidden sm:flex items-center gap-3 px-3 py-1.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-strong)] shadow-sm text-xs text-[var(--text-secondary)]">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm bg-[var(--accent-solid)]" />
              Exact
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm bg-[#D97706]" />
              Portion
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full border-2 border-[var(--approx-dot-border)] bg-[var(--approx-dot-bg)]" />
              Approx.
            </span>
          </div>

          <div className="absolute top-2.5 right-2.5 sm:top-3 sm:right-3 flex items-center gap-1.5 sm:gap-2 text-[11px] sm:text-xs">
            <div className="inline-flex rounded-full bg-[var(--bg-surface)] border border-[var(--border-strong)] shadow-sm p-0.5">
              <button
                type="button"
                onClick={() => setZoom(14)}
                className={`px-2.5 sm:px-3 py-1 rounded-full cursor-pointer transition-colors ${
                  mapZoom >= 13
                    ? 'bg-[var(--seg-active-bg)] text-[var(--seg-active-text)] font-medium'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                Parcels
              </button>
              <button
                type="button"
                onClick={() => setZoom(10)}
                className={`px-2.5 sm:px-3 py-1 rounded-full cursor-pointer transition-colors ${
                  mapZoom < 13
                    ? 'bg-[var(--seg-active-bg)] text-[var(--seg-active-text)] font-medium'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                Clusters
              </button>
            </div>
            <div className="inline-flex rounded-full bg-[var(--bg-surface)] border border-[var(--border-strong)] shadow-sm p-0.5">
              <button
                type="button"
                onClick={() => setMapBase('vector')}
                className={`px-2.5 sm:px-3 py-1 rounded-full cursor-pointer transition-colors ${
                  mapBase === 'vector'
                    ? 'bg-[var(--accent-solid)] text-[var(--accent-solid-text)] font-medium'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                Map
              </button>
              <button
                type="button"
                onClick={() => setMapBase('ortho')}
                className={`px-2.5 sm:px-3 py-1 rounded-full cursor-pointer transition-colors ${
                  mapBase === 'ortho'
                    ? 'bg-[var(--accent-solid)] text-[var(--accent-solid-text)] font-medium'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                Ortho
              </button>
            </div>
          </div>

          {activePeek ? (
            <div className="absolute bottom-9 left-2.5 right-2.5 sm:left-auto sm:right-3 sm:w-[368px] bg-[var(--bg-surface)] rounded-xl border border-[var(--border-strong)] map-card-shadow p-2.5 flex items-center gap-3">
              <AerialParcelThumb
                listing={activePeek.thumbListing}
                width={160}
                height={120}
                eager
                className="w-[96px] h-[72px] rounded-lg shrink-0"
              />
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-sm font-semibold text-[var(--text-primary)] truncate">
                    {activePeek.locality}
                  </span>
                  <span className="text-sm font-mono font-semibold text-[var(--text-primary)] whitespace-nowrap">
                    {activePeek.priceStr}
                  </span>
                </div>
                <div className="text-xs text-[var(--text-secondary)] truncate">
                  {[activePeek.areaStr, activePeek.kindStr].filter(Boolean).join(' · ')}
                </div>
                <div className="flex items-center justify-between gap-2 pt-0.5 text-xs">
                  <div className="flex items-center gap-2.5">
                    <Link
                      to={`/plot/${activePeek.id}`}
                      className="font-medium text-[var(--text-accent)] hover:underline whitespace-nowrap"
                    >
                      View plot
                    </Link>
                    {clusterStack.length > 1 && (
                      <div className="inline-flex items-center gap-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-subtle)] px-1 py-0.5 font-mono text-[11px] text-[var(--text-body)] tabular">
                        <button
                          type="button"
                          onClick={() => stepCluster(-1)}
                          aria-label="Previous listing at this location"
                          className="px-1 rounded hover:bg-[var(--bg-muted)] cursor-pointer"
                        >
                          ‹
                        </button>
                        <span>
                          {clusterIdx + 1} / {clusterStack.length}
                        </span>
                        <button
                          type="button"
                          onClick={() => stepCluster(1)}
                          aria-label="Next listing at this location"
                          className="px-1 rounded hover:bg-[var(--bg-muted)] cursor-pointer"
                        >
                          ›
                        </button>
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => toggleSave(activePeek.id)}
                    className={`${
                      mapOnly ? 'inline-flex' : 'inline-flex lg:hidden'
                    } items-center gap-1 px-2 py-0.5 rounded-lg border font-medium cursor-pointer whitespace-nowrap transition-colors ${
                      isSaved(activePeek.id)
                        ? 'bg-[var(--bookmark-active-bg)] border-[var(--bookmark-active-bg)] text-[var(--bookmark-active-text)]'
                        : 'bg-[var(--bg-surface)] border-[var(--border-strong)] text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]'
                    }`}
                  >
                    <BookmarkIcon filled={isSaved(activePeek.id)} size={12} />
                    <span>{isSaved(activePeek.id) ? 'Saved' : 'Save'}</span>
                  </button>
                </div>
              </div>
            </div>
          ) : (
            mapEmpty && (
              <div className="absolute bottom-9 left-1/2 -translate-x-1/2 bg-[var(--bg-surface)] rounded-full border border-[var(--border-strong)] map-card-shadow px-4 py-2 text-xs text-[var(--text-secondary)] whitespace-nowrap">
                No mapped plots in this view
              </div>
            )
          )}
        </div>
      </div>
    </div>
  );
}
