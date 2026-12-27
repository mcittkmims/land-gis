import { ErrorState } from '../components/ErrorState';
import { Failure, asFailure } from '../failures';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PageLink, usePageNavigate } from '../navigation';
import { fetchListings, fetchMapBounds } from '../api';
import { AerialParcelThumb, type AerialParcelInput } from '../components/AerialParcelThumb';
import { BookmarkIcon } from '../components/BrandLogo';
import { PlotMap } from '../components/PlotMap';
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
  kindLabel,
  terrainLabel,
} from '../format';
import { useSavedStore } from '../savedStore';
import type { ListingSummary, MapBounds, MapFeature } from '../types';

const pageSize = 24;

interface SelectedPeek {
  id: number;
  locality: string;
  priceStr: string;
  areaStr: string;
  kindStr: string;
  thumbListing: AerialParcelInput;
}

export function ExplorePage() {
  const { filters, resetFilters, setFiltersOpen, activeFilterCount, setPrevBrowsePath, rates } = useFilters();
  const { saved, isSaved, toggleSave } = useSavedStore();
  const navigate = usePageNavigate();

  const [boundsError, setBoundsError] = useState<Failure | null>(null);
  const [boundsAttempt, setBoundsAttempt] = useState(0);
  const [mapUnavailable, setMapUnavailable] = useState(false);
  const [mapOnly, setMapOnly] = useState(false);
  const [mobileView, setMobileView] = useState<'map' | 'list'>('map');
  const [mapBase, setMapBase] = useState<'vector' | 'ortho'>('vector');
  const [attributionHeight, setAttributionHeight] = useState(34);
  const [mapZoom, setMapZoom] = useState(10);
  const [mapBounds, setMapBounds] = useState<MapBounds | null>(null);
  const [zoomCmd, setZoomCmd] = useState<{ zoom: number; seq: number } | null>(null);
  const [focusTarget, setFocusTarget] = useState<{ lon: number; lat: number; zoom?: number; seq: number } | null>(null);
  const [fitBoundsCmd, setFitBoundsCmd] = useState<{ bounds: MapBounds; seq: number } | null>(null);
  const seqRef = useRef(0);

  const [items, setItems] = useState<ListingSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const [appendFailed, setAppendFailed] = useState<Failure | null>(null);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const retry = () => setAttempt(n => n + 1);
  const [error, setError] = useState<Failure | null>(null);
  const [previewId, setPreviewId] = useState<number | null>(null);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [mapPeek, setMapPeek] = useState<SelectedPeek | null>(null);
  const [clusterStack, setClusterStack] = useState<MapFeature[]>([]);
  const [clusterIdx, setClusterIdx] = useState(0);
  const [mapEmpty, setMapEmpty] = useState(false);

  const savedIds = useMemo(() => saved.map((s) => s.id), [saved]);
  const savedKey = filters.savedOnly ? savedIds.join(',') : '';

  // Wait for the first viewport unless the map failed. In that case the list
  // can still show matching plots across Moldova.
  const canLoadList = Boolean(mapBounds) || mapUnavailable;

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

  const jumpToBounds = useCallback((bounds: MapBounds) => {
    seqRef.current += 1;
    setFitBoundsCmd({ bounds, seq: seqRef.current });
  }, []);

  // Apply any pending map-place jump triggered from /listings or Home search bar.
  useEffect(() => {
    try {
      const raw = window.sessionStorage.getItem('landgis_pending_bounds');
      if (!raw) return;
      window.sessionStorage.removeItem('landgis_pending_bounds');
      const parsed = JSON.parse(raw) as MapBounds;
      if (
        parsed &&
        [parsed.minLon, parsed.minLat, parsed.maxLon, parsed.maxLat].every(
          (v) => typeof v === 'number' && Number.isFinite(v)
        )
      ) {
        jumpToBounds(parsed);
      }
    } catch {
      // ignore invalid session payload
    }
  }, [jumpToBounds]);

  // Fit the map to the selected location, terrain category, or saved plots.
  const placeIntentKey = `${filters.q.trim()}|${filters.district.trim()}|${filters.commune.trim()}|${filters.terrainTypes.join(',')}|${
    filters.savedOnly ? savedKey : ''
  }`;
  useEffect(() => {
    const hasPlaceIntent =
      Boolean(filters.q.trim()) ||
      Boolean(filters.district.trim()) ||
      Boolean(filters.commune.trim()) ||
      filters.terrainTypes.length > 0 ||
      filters.savedOnly;
    setBoundsError(null);
    if (!hasPlaceIntent || mapUnavailable) return;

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
        .catch((error) => { if (!ctrl.signal.aborted) setBoundsError(asFailure(error)); });
    }, 320);
    return () => {
      window.clearTimeout(timer);
      ctrl.abort();
    };
  }, [placeIntentKey, boundsAttempt, mapUnavailable]);

  useEffect(() => {
    if (!canLoadList) return;
    const ctrl = new AbortController();
    setLoading(true);
    setError(null);
    setAppendFailed(null);
    listRef.current?.scrollTo(0, 0);
    fetchListings(filters, {
      page: 0,
      size: pageSize,
      savedIds,
      bounds: mapBounds,
      signal: ctrl.signal,
    })
      .then((res) => {
        if (ctrl.signal.aborted) return;
        setItems(res.items);
        setTotal(res.total);
        setPage(0);
        const firstMapped = res.items.find((x) => x.lat != null && x.lon != null) ?? null;
        if (firstMapped && mapBounds) {
          setSelectedId((cur) => cur ?? firstMapped.id);
        }
      })
      .catch((e: Error) => {
        if (ctrl.signal.aborted) return;
        setError(asFailure(e));
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setLoading(false);
      });
    return () => ctrl.abort();
  }, [filters, savedKey, mapBounds, canLoadList, attempt]);

  useEffect(() => {
    setClusterStack([]);
    setClusterIdx(0);
  }, [filters, savedKey]);

  const hasNextPage = canLoadList && !loading && !error && (page + 1) * pageSize < total;
  useEffect(() => {
    const root = listRef.current;
    const end = endRef.current;
    if (!root || !end || !hasNextPage || appendFailed) return;
    const ctrl = new AbortController();
    const nextPage = page + 1;
    // Observe once per page inside the results pane, including mobile List.
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting || ctrl.signal.aborted) return;
      observer.disconnect();
      fetchListings(filters, {
        page: nextPage, size: pageSize, savedIds, bounds: mapBounds, signal: ctrl.signal,
      })
        .then((res) => {
          if (ctrl.signal.aborted) return;
          setItems((cur) => {
            const seen = new Set(cur.map((x) => x.id));
            return [...cur, ...res.items.filter((x) => !seen.has(x.id))];
          });
          setPage(nextPage);
          setTotal(res.total);
        })
        .catch((e) => {
          if (!ctrl.signal.aborted) setAppendFailed(asFailure(e));
        });
    }, { root, rootMargin: '0px 0px 320px' });
    observer.observe(end);
    return () => {
      observer.disconnect();
      ctrl.abort();
    };
  }, [filters, savedKey, mapBounds, page, hasNextPage, appendFailed, mobileView, mapOnly]);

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
    if (!mapUnavailable && mapBounds && p.lat != null && p.lon != null) {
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

  return (
    <div className="flex flex-col h-[calc(100dvh-var(--nav-height))]">
      <SearchToolbar
        context="explore"
        exploreMapOnly={mapOnly}
        onExploreMapOnly={setMapOnly}
        mobileExploreView={mobileView}
        onMobileExploreView={setMobileView}
        onJumpToBounds={jumpToBounds}
      />

      {boundsError && !error && (
        <ErrorState variant="notice" failure={boundsError} context="Couldn’t center the map on your search."
          retry={() => setBoundsAttempt(n => n + 1)} adjustFilters={() => setFiltersOpen(true)} />
      )}
      <div className="grid flex-1 min-h-[min(310px,65dvh)] grid-rows-1 grid-cols-1 lg:grid-cols-12">
        {(!mapOnly || mobileView === 'list') && (
          <div
            ref={listRef}
            className={`max-lg:col-start-1 max-lg:row-start-1 ${
              mobileView === 'list' ? 'block' : 'hidden'
            } ${mapOnly ? 'lg:hidden' : 'lg:block'} lg:col-span-5 overflow-y-auto px-2 pt-3 pb-4 sm:px-4`}
          >
            {!error && (
              <div className="results-count px-1 mb-3">
                {!items.length && (!canLoadList || loading) ? (
                  <span className="shimmer inline-block h-4 w-36 rounded-full" role="status" aria-label="Loading listings" />
                ) : (
                  <span>
                    {`${total.toLocaleString('en-US').replace(/,/g, ' ')} ${
                      total === 1 ? 'listing' : 'listings'
                    }${mapBounds ? ' in view' : ' across Moldova'}`}
                  </span>
                )}
                {loading && items.length > 0 && (
                  <span className="spinner" role="status" aria-label="Updating listings" />
                )}
              </div>
            )}

            {error && (
              <ErrorState failure={error} retry={retry} adjustFilters={() => setFiltersOpen(true)} variant={items.length ? 'notice' : 'panel'}
                context={items.length ? 'Showing previous results.' : undefined} />
            )}

            {canLoadList && !loading && items.length === 0 && !error && (
              <div className="py-10 text-center space-y-3">
                <div className="text-sm font-semibold text-[var(--text-primary)]">
                  {mapBounds ? 'No plots in view' : 'No matching listings'}
                </div>
                <div className="flex flex-wrap items-center justify-center gap-2">
                  {mapBounds && !mapUnavailable && <button
                    type="button"
                    onClick={() => setZoom(Math.max(8, mapZoom - 2))}
                    className="px-4 py-2 rounded-full border border-[var(--border-strong)] bg-[var(--bg-surface)] hover:bg-[var(--bg-subtle)] text-[var(--text-primary)] text-xs font-semibold cursor-pointer"
                  >
                    Zoom out
                  </button>}
                  {activeFilterCount > 0 && (
                    <button
                      type="button"
                      onClick={() => resetFilters(true)}
                      className="action-gold"
                    >
                      Clear filters
                    </button>
                  )}
                </div>
              </div>
            )}

            {(!canLoadList || loading) && items.length === 0 && !error && (
              <div aria-hidden="true" className="space-y-2">
                {Array.from({ length: 6 }, (_, i) => (
                  <div key={i} className="explore-row pointer-events-none">
                    <div className="shimmer shrink-0 w-[92px] sm:w-[122px] xl:w-[136px] aspect-[40/31] rounded-xl" />
                    <div className="min-w-0 flex-1 flex flex-col justify-between py-0.5">
                      <div className="space-y-2">
                        <div className="flex items-center justify-between gap-3">
                          <div className="shimmer h-4 w-2/5 rounded-md" />
                          <div className="shimmer h-4 w-1/4 rounded-md" />
                        </div>
                        <div className="shimmer h-3 w-3/5 rounded-md" />
                      </div>
                      <div className="flex items-center justify-between gap-2 pt-2">
                        <div className="shimmer h-3 w-2/5 rounded-md" />
                        <div className="shimmer h-7 w-16 rounded-full" />
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {items.map((p) => {
              const isSel = p.id === selectedId;
              const savedFlag = isSaved(p.id);
              const delta = computeDeltaPct(p.price, p.initial_price);
              const loc = displayLocality(p);
              const sub = [displaySubarea(p), terrainLabel(p.terrain_type)].filter(Boolean).join(' · ');
              const disp = fmtDisplayPrice(p.price, p.currency, filters.currency, rates);
              return (
                <article
                  key={p.id}
                  onPointerEnter={e => { if (e.pointerType === 'mouse') setPreviewId(p.id); }}
                  onPointerLeave={() => setPreviewId(null)}
                  onFocus={() => setPreviewId(p.id)}
                  onBlur={() => setPreviewId(null)}
                  onClick={() => handleSelectCard(p)}
                  className="explore-row"
                  data-selected={isSel || undefined}
                >
                  <div className="shrink-0">
                    <AerialParcelThumb
                      listing={p}
                      width={160}
                      height={124}
                      className="w-[92px] sm:w-[122px] xl:w-[136px] aspect-[40/31] rounded-xl"
                    />
                  </div>
                  <div className="explore-info min-w-0 flex-1 flex flex-col justify-between">
                    <div>
                      <div className="flex items-baseline justify-between gap-2">
                        <PageLink
                          to={`/plot/${p.id}`}
                          onClick={(e) => e.stopPropagation()}
                          className="text-sm sm:text-[17px] font-bold tracking-[-.035em] text-[var(--text-primary)] hover:underline text-left truncate"
                        >
                          {loc}
                        </PageLink>
                        <span
                          className="plot-price text-sm sm:text-[17px] font-bold tracking-[-.035em] tabular whitespace-nowrap"
                          title={disp.originalText ? `Published as ${disp.originalText}` : undefined}
                        >
                          {disp.text}
                        </span>
                      </div>
                      <div className="flex justify-between gap-2 text-xs sm:text-[13px] text-[var(--text-secondary)] mt-0.5">
                        <span className="truncate">{sub}</span>
                        <span className="whitespace-nowrap tabular">
                          {p.area_m2 != null && p.area_m2 > 0 && disp.value != null && (
                            <span className="hidden sm:inline">{fmtPerM2(disp.value, p.area_m2, filters.currency)}</span>
                          )}
                          {delta != null && delta < 0 && (
                            <span className="text-xs text-[var(--text-positive)] ml-1">{fmtDelta(delta)}</span>
                          )}
                        </span>
                      </div>
                    </div>
                    <div className="flex items-center justify-between gap-2 text-xs sm:text-[13px] pt-1">
                      <PlotFacts plot={p} />
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleSave(p.id);
                        }}
                        className="row-save"
                        title={savedFlag ? 'Remove from Saved' : 'Save plot'}
                        aria-pressed={savedFlag}
                        aria-label={`Save ${loc}`}
                      >
                        <BookmarkIcon filled={savedFlag} size={16} />
                        <span>{savedFlag ? 'Saved' : 'Save'}</span>
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}

            {hasNextPage && (appendFailed ? (
              <ErrorState failure={appendFailed} variant="notice"
                retry={() => setAppendFailed(null)} adjustFilters={() => setFiltersOpen(true)} />
            ) : (
              <div ref={endRef} className="h-1" aria-hidden="true" />
            ))}
          </div>
        )}

        {/* Keep the same map extent when the phone list covers the map. */}
        <div
          className={`explore-map-wrap relative max-lg:col-start-1 max-lg:row-start-1 ${mapOnly ? 'lg:col-span-12' : 'lg:col-span-7'} ${
            mobileView === 'list' ? 'max-lg:invisible max-lg:[&_.maplibregl-control-container]:hidden' : ''
          }`}
        >
          <PlotMap
            baseMode={mapBase}
            filters={filters}
            savedIds={filters.savedOnly ? savedIds : undefined}
            selectedId={selectedId}
            previewPlot={mapOnly ? undefined : items.find(item => item.id === previewId)}
            focusTarget={focusTarget}
            fitBoundsCommand={fitBoundsCmd}
            zoomCommand={zoomCmd}
            onSelectFeature={handleSelectFeature}
            onSelectCluster={handleSelectCluster}
            onZoomChange={setMapZoom}
            onBoundsChange={handleBoundsChange}
            onAttributionHeight={setAttributionHeight}
            onMapUnavailable={setMapUnavailable}
            onEmptyChange={setMapEmpty}
            className="w-full h-full"
          />

          <div className="map-legend absolute top-3 left-3 hidden sm:flex items-center gap-3 px-3 py-1.5 rounded-full text-xs text-[var(--text-secondary)]">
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
            <div className="view-switch inline-flex">
              <button type="button" aria-pressed={mapZoom >= 13} onClick={() => setZoom(14)}>
                Parcels
              </button>
              <button type="button" aria-pressed={mapZoom < 13} onClick={() => setZoom(10)}>
                Clusters
              </button>
            </div>
            <div className="view-switch inline-flex">
              <button type="button" aria-pressed={mapBase === 'vector'} onClick={() => setMapBase('vector')}>
                Map
              </button>
              <button type="button" aria-pressed={mapBase === 'ortho'} onClick={() => setMapBase('ortho')}>
                Ortho
              </button>
            </div>
          </div>

          {activePeek ? (
            <div
              className="map-peek absolute left-2.5 right-2.5 sm:left-auto sm:right-3 sm:w-[368px] rounded-2xl p-2.5 flex items-center gap-3"
              style={{ bottom: attributionHeight + 8 }}
            >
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
                  <span className="plot-price text-sm font-bold tracking-tight tabular whitespace-nowrap">
                    {activePeek.priceStr}
                  </span>
                </div>
                <div className="text-xs text-[var(--text-secondary)] truncate">
                  {[activePeek.areaStr, activePeek.kindStr].filter(Boolean).join(' · ')}
                </div>
                <div className="flex items-center justify-between gap-2 pt-0.5 text-xs">
                  <div className="flex items-center gap-2.5">
                    <PageLink
                      to={`/plot/${activePeek.id}`}
                      className="font-medium text-[var(--text-accent)] hover:underline whitespace-nowrap"
                    >
                      View plot
                    </PageLink>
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
                    } items-center gap-1 px-2.5 py-1 rounded-full border font-medium cursor-pointer whitespace-nowrap transition-colors ${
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
              <div
                className="map-legend absolute left-1/2 -translate-x-1/2 rounded-full px-4 py-2 text-xs text-[var(--text-secondary)] whitespace-nowrap"
                style={{ bottom: attributionHeight + 8 }}
              >
                No plots in view
              </div>
            )
          )}
        </div>
      </div>
    </div>
  );
}
