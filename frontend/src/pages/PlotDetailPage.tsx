import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { fetchListingDetail } from '../api';
import { AerialParcelThumb } from '../components/AerialParcelThumb';
import { BookmarkIcon, KindDot } from '../components/BrandLogo';
import { ParcelOutlineSvg } from '../components/ParcelOutlineSvg';
import { PlotMap, type SinglePlotSpec } from '../components/PlotMap';
import { PriceHistoryChart } from '../components/PriceHistoryChart';
import { useFilters } from '../filterContext';
import {
  buildPriceHistory,
  computeDeltaPct,
  displayLocality,
  displaySubarea,
  fmtDelta,
  fmtDisplayPrice,
  fmtNum,
  fmtPerM2,
  fmtPrice,
  fmtShortDate,
  kindShort,
  parsePhotosJson,
  portalLabel,
  terrainLabel,
} from '../format';
import { computeDimsFromGeoJson } from '../geo';
import { useSavedStore } from '../savedStore';
import type { ListingDetail } from '../types';

type MediaTab = 'aerial' | 'photos' | 'outline' | 'map';

export function PlotDetailPage() {
  const { id } = useParams();
  const plotId = Number(id);
  const navigate = useNavigate();
  const { prevBrowsePath, filters, rates } = useFilters();
  const { saved, isSaved, getNote, toggleSave, updateNote } = useSavedStore();

  const [detail, setDetail] = useState<ListingDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<MediaTab>('aerial');
  const [photoIdx, setPhotoIdx] = useState(0);
  const [descExpanded, setDescExpanded] = useState(false);

  useEffect(() => {
    if (!Number.isInteger(plotId) || plotId <= 0) {
      setError('Invalid listing id');
      setLoading(false);
      return;
    }
    const ctrl = new AbortController();
    setLoading(true);
    setError(null);
    setPhotoIdx(0);
    setDescExpanded(false);
    fetchListingDetail(plotId, ctrl.signal)
      .then((d) => {
        setDetail(d);
        const photos = parsePhotosJson(d.photos_json);
        const mappable = d.lat != null && d.lon != null;
        setTab(mappable ? 'aerial' : photos.length > 0 ? 'photos' : 'aerial');
      })
      .catch((e: Error) => {
        if (ctrl.signal.aborted) return;
        setError(e.message);
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setLoading(false);
      });
    return () => ctrl.abort();
  }, [plotId]);

  const photos = useMemo(() => parsePhotosJson(detail?.photos_json), [detail?.photos_json]);
  const parcelGeoJsons = useMemo(
    () => (detail?.parcels ?? []).map((pr) => pr.geojson).filter(Boolean),
    [detail?.parcels]
  );

  const history = useMemo(() => {
    if (!detail) return [];
    return buildPriceHistory(
      detail.changes,
      detail.first_seen_at,
      detail.last_seen_at,
      detail.price
    );
  }, [detail]);

  const singlePlotSpec: SinglePlotSpec | null = useMemo(() => {
    if (!detail || (detail.lat == null && parcelGeoJsons.length === 0)) return null;
    return {
      id: detail.id,
      kind: detail.location_kind,
      lat: detail.lat,
      lon: detail.lon,
      approxRadiusM: detail.approx_radius_m,
      parcelsGeoJson: parcelGeoJsons,
    };
  }, [detail, parcelGeoJsons]);

  const portalOffers = useMemo(() => {
    if (!detail) return [];
    const seen = new Set<number>();
    const list = [
      {
        id: detail.id,
        portal: detail.portal,
        url: detail.url,
        price: detail.price,
        currency: detail.currency,
        date: detail.last_seen_at,
      },
      ...(detail.duplicates ?? []).map((d) => ({
        id: d.id,
        portal: d.portal,
        url: d.url,
        price: d.price,
        currency: d.currency,
        date: d.last_seen_at,
      })),
    ].filter((item) => {
      if (seen.has(item.id)) return false;
      seen.add(item.id);
      return true;
    });
    list.sort((a, b) => (Number(a.price ?? Infinity) - Number(b.price ?? Infinity)));
    return list;
  }, [detail]);

  const spreadLabel = useMemo(() => {
    if (portalOffers.length < 2) return null;
    const currencies = new Set(portalOffers.map((o) => o.currency).filter(Boolean));
    if (currencies.size !== 1) return null;
    const prices = portalOffers.map((o) => Number(o.price)).filter((n) => Number.isFinite(n) && n > 0);
    if (prices.length < 2) return null;
    const diff = Math.max(...prices) - Math.min(...prices);
    if (diff <= 0) return null;
    const cur = [...currencies][0];
    return `${fmtPrice(diff, cur)} spread`;
  }, [portalOffers]);

  if (loading) {
    return (
      <div className="max-w-[1180px] mx-auto px-4 sm:px-8 pt-6 pb-16">
        <div className="text-sm text-[var(--text-muted)]">Loading listing…</div>
      </div>
    );
  }

  if (error || !detail) {
    return (
      <div className="max-w-[1180px] mx-auto px-4 sm:px-8 pt-6 pb-16 space-y-4">
        <button
          type="button"
          onClick={() => navigate(prevBrowsePath || '/listings')}
          className="text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)] font-medium cursor-pointer"
        >
          ← Back
        </button>
        <div className="text-base font-semibold text-[var(--text-primary)]">Listing not found</div>
        <p className="text-sm text-[var(--text-secondary)]">{error ?? 'This listing is no longer available.'}</p>
      </div>
    );
  }

  const savedFlag = isSaved(detail.id);
  const canMap = singlePlotSpec != null;
  const canOutline = parcelGeoJsons.length > 0;
  const canPhotos = photos.length > 0;
  const hasStage = canMap || canPhotos || canOutline;

  const activeTab: MediaTab =
    tab === 'outline' && canOutline
      ? 'outline'
      : tab === 'map' && canMap
        ? 'map'
        : tab === 'photos' && canPhotos
          ? 'photos'
          : canMap
            ? 'aerial'
            : canPhotos
              ? 'photos'
              : 'outline';

  const loc = displayLocality(detail);
  const sub = displaySubarea(detail);
  const primaryParcel = detail.parcels[0] ?? null;
  const parcelTotalArea = detail.parcels.reduce((sum, pr) => sum + (pr.area_m2 ?? 0), 0);
  const dims = canOutline ? computeDimsFromGeoJson(parcelGeoJsons) : null;
  const initPrice = history.length >= 2 ? history[0].value : null;
  const delta = computeDeltaPct(detail.price, initPrice);

  const areaOrigShort =
    detail.location_kind === 'portion' && detail.area_m2 != null
      ? `${Math.round(detail.area_m2 / 100)} ari`
      : detail.area_original;

  const locationVal =
    detail.location_kind === 'exact_parcel'
      ? 'Exact parcel'
      : detail.location_kind === 'portion'
        ? 'Portion of parcel'
        : detail.location_kind === 'approximate'
          ? `Within ~${detail.approx_radius_m ?? 300} m of pin`
          : 'Locality only';

  const rawLandUse = primaryParcel?.land_use?.trim() ?? '';
  const cleanLandUse =
    rawLandUse &&
    rawLandUse.toLowerCase() !== 'nu este indicat' &&
    rawLandUse.toUpperCase() !== 'NEDETERMINAT'
      ? rawLandUse
      : terrainLabel(detail.terrain_type);

  const areaHeadline =
    detail.area_m2 != null
      ? `${fmtNum(detail.area_m2)} m²${areaOrigShort ? ` (${areaOrigShort})` : ''}`
      : null;

  // Technical cadastral specs — only shown when matched to a confirmed cadastral parcel
  const techSpecs: { label: string; value: string }[] = [];
  if (detail.parcels.length > 0) {
    techSpecs.push({
      label: detail.parcels.length === 1 ? 'Cadastral code' : 'Cadastral codes',
      value: detail.parcels.map((pr) => pr.cadastral_code).join(', '),
    });
    if (dims) {
      techSpecs.push({ label: 'Dimensions', value: dims });
    }
    if (
      parcelTotalArea > 0 &&
      detail.area_m2 != null &&
      Math.abs(parcelTotalArea - detail.area_m2) >= 50
    ) {
      techSpecs.push({
        label: 'Whole parcel',
        value: `${fmtNum(parcelTotalArea)} m² (${Math.round(parcelTotalArea / 100)} ari)`,
      });
    }
    if (detail.lat != null && detail.lon != null) {
      techSpecs.push({
        label: 'Coordinates',
        value: `${detail.lat.toFixed(4)}, ${detail.lon.toFixed(4)}`,
      });
    }
  }

  const distinctPortalCount = new Set(portalOffers.map((o) => o.portal.toLowerCase())).size;
  const offersHeading =
    distinctPortalCount === 1
      ? `${portalOffers.length} listings on ${portalLabel(portalOffers[0].portal)}`
      : distinctPortalCount === portalOffers.length
        ? `Listed on ${distinctPortalCount} portals`
        : `${portalOffers.length} listings across ${distinctPortalCount} portals`;

  const availableTabs: { id: MediaTab; label: string }[] = [];
  if (canMap) availableTabs.push({ id: 'aerial', label: 'Aerial' });
  if (canPhotos) {
    availableTabs.push({
      id: 'photos',
      label: photos.length > 1 ? `Photos (${photos.length})` : 'Photos',
    });
  }
  if (canOutline) availableTabs.push({ id: 'outline', label: 'Parcel outline' });
  if (canMap) availableTabs.push({ id: 'map', label: 'Map' });

  const cleanDescription = (detail.description ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  const isLongDesc = cleanDescription.length > 340 || cleanDescription.split('\n').length > 5;

  const detailDisp = fmtDisplayPrice(detail.price, detail.currency, filters.currency, rates);

  const saveBtn = (
    <button
      type="button"
      onClick={() => toggleSave(detail.id)}
      className={`w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg border text-sm font-medium cursor-pointer transition-colors ${
        savedFlag
          ? 'border-[var(--bookmark-active-bg)] bg-[var(--bookmark-active-bg)] text-[var(--bookmark-active-text)]'
          : 'border-[var(--btn-outline-border)] bg-transparent text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]'
      }`}
    >
      <BookmarkIcon filled={savedFlag} size={15} />
      <span>{savedFlag ? 'Saved' : 'Save plot'}</span>
    </button>
  );

  return (
    <div className="max-w-[1040px] mx-auto px-4 sm:px-8 pt-4 pb-16 sm:pt-6 sm:pb-20">
      <div className="pb-4 sm:pb-5">
        <button
          type="button"
          onClick={() => navigate(prevBrowsePath || '/listings')}
          className="text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)] font-medium cursor-pointer"
        >
          ← Back
        </button>
      </div>

      {hasStage && (
        <div className="mb-7 sm:mb-9">
          <div className="w-full aspect-[4/3] sm:aspect-[16/9] max-h-[480px] rounded-xl overflow-hidden bg-[var(--bg-thumb)] relative">
            {activeTab === 'outline' && (
              <ParcelOutlineSvg geojsonList={parcelGeoJsons} kind={detail.location_kind} />
            )}
            {(activeTab === 'aerial' || activeTab === 'map') && singlePlotSpec && (
              <PlotMap
                baseMode={activeTab === 'aerial' ? 'ortho' : 'vector'}
                singlePlot={singlePlotSpec}
                className="w-full h-full"
              />
            )}
            {activeTab === 'photos' && canPhotos && (
              <>
                <img
                  src={photos[photoIdx] ?? photos[0]}
                  alt={`${loc} photo ${photoIdx + 1}`}
                  className="w-full h-full object-cover block"
                />
                {photos.length > 1 && (
                  <div className="absolute bottom-3 right-3 inline-flex items-center gap-1.5 bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-lg px-2 py-1 shadow-sm text-xs text-[var(--text-primary)]">
                    <button
                      type="button"
                      onClick={() => setPhotoIdx((i) => (i - 1 + photos.length) % photos.length)}
                      aria-label="Previous photo"
                      className="px-1.5 py-0.5 hover:bg-[var(--bg-muted)] rounded cursor-pointer"
                    >
                      ‹
                    </button>
                    <span className="font-mono tabular">
                      {photoIdx + 1} / {photos.length}
                    </span>
                    <button
                      type="button"
                      onClick={() => setPhotoIdx((i) => (i + 1) % photos.length)}
                      aria-label="Next photo"
                      className="px-1.5 py-0.5 hover:bg-[var(--bg-muted)] rounded cursor-pointer"
                    >
                      ›
                    </button>
                  </div>
                )}
              </>
            )}
          </div>

          {availableTabs.length > 1 && (
            <div className="flex items-center gap-6 pt-3.5 border-b border-[var(--border-subtle)] overflow-x-auto no-scrollbar text-sm">
              {availableTabs.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setTab(t.id)}
                  className={`pb-2.5 -mb-px whitespace-nowrap cursor-pointer transition-colors ${
                    activeTab === t.id
                      ? 'border-b-2 border-[var(--text-primary)] text-[var(--text-primary)] font-medium'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-x-12 lg:gap-y-8 items-start">
        <header className="lg:col-span-7 lg:col-start-1 lg:row-start-1 space-y-2">
          <div className="text-sm text-[var(--text-muted)]">
            {sub ? `${loc} · ${sub}` : loc}
          </div>
          <h1 className="text-2xl sm:text-[32px] font-bold tracking-tight text-[var(--text-primary)] leading-[1.15]">
            {detail.title || loc}
          </h1>
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 pt-1 text-sm text-[var(--text-secondary)] tabular">
            {areaHeadline && <span className="text-[var(--text-primary)] font-medium">{areaHeadline}</span>}
            {areaHeadline && cleanLandUse && <span className="text-[var(--border-hover)]">·</span>}
            {cleanLandUse && <span>{cleanLandUse}</span>}
            {(areaHeadline || cleanLandUse) && <span className="text-[var(--border-hover)]">·</span>}
            <span className="inline-flex items-center gap-1.5">
              <KindDot kind={detail.location_kind} />
              <span>{locationVal}</span>
            </span>
          </div>
        </header>

        <aside className="lg:col-span-4 lg:col-start-9 lg:row-start-1 lg:row-span-2 lg:sticky lg:top-24 space-y-6">
          <div className="tabular">
            <div className="text-3xl font-mono font-bold text-[var(--text-primary)] leading-none whitespace-nowrap">
              {detailDisp.text}
            </div>
            <div className="text-sm font-mono text-[var(--text-muted)] mt-2 whitespace-nowrap">
              {fmtPerM2(detailDisp.value, detail.area_m2, filters.currency)}
              {delta != null && delta < 0 && (
                <span className="text-[var(--text-positive)] font-semibold ml-2">{fmtDelta(delta)}</span>
              )}
            </div>
            {detailDisp.originalText && (
              <div className="text-xs font-mono text-[var(--text-muted)] mt-1 whitespace-nowrap">
                Published: {detailDisp.originalText}
              </div>
            )}
          </div>

          {portalOffers.length === 1 ? (
            <div className="space-y-2.5">
              <a
                href={portalOffers[0].url}
                target="_blank"
                rel="noopener noreferrer"
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-[var(--btn-dark-bg)] hover:bg-[var(--btn-dark-hover)] text-[var(--btn-dark-text)] text-sm font-semibold transition-colors"
              >
                <span>View on {portalLabel(portalOffers[0].portal)}</span>
                <span aria-hidden="true">↗</span>
              </a>
              {saveBtn}
              <div className="text-xs text-[var(--text-muted)] pt-0.5">
                Last seen {fmtShortDate(portalOffers[0].date)}
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              {saveBtn}
              <div className="space-y-1 pt-1">
                <div className="flex items-baseline justify-between gap-2 pb-1">
                  <span className="text-xs font-medium text-[var(--text-muted)]">
                    {offersHeading}
                  </span>
                  {spreadLabel && (
                    <span className="text-xs font-mono font-semibold text-[var(--text-positive)] tabular whitespace-nowrap">
                      {spreadLabel}
                    </span>
                  )}
                </div>
                {portalOffers.map((offer) => (
                  <a
                    key={offer.id}
                    href={offer.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="group py-2.5 border-b border-[var(--border-subtle)] flex items-baseline justify-between gap-3 transition-colors"
                  >
                    <span className="min-w-0 flex items-baseline gap-2">
                      <span className="text-sm font-medium text-[var(--text-primary)] group-hover:text-[var(--text-accent)] group-hover:underline truncate">
                        {portalLabel(offer.portal)}
                      </span>
                      <span className="text-xs text-[var(--text-muted)] whitespace-nowrap">
                        {fmtShortDate(offer.date)}
                      </span>
                    </span>
                    <span className="font-mono font-semibold text-sm text-[var(--text-primary)] tabular whitespace-nowrap">
                      {fmtPrice(offer.price, offer.currency)}{' '}
                      <span className="text-[var(--text-muted)] group-hover:text-[var(--text-accent)]">
                        ↗
                      </span>
                    </span>
                  </a>
                ))}
              </div>
            </div>
          )}

          {savedFlag && (
            <div className="space-y-2 pt-1">
              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-[var(--text-muted)]">Personal note</span>
                <input
                  type="text"
                  value={getNote(detail.id)}
                  onChange={(e) => updateNote(detail.id, e.target.value)}
                  placeholder="Add a note for this plot..."
                  className="w-full px-3 py-2 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-default)] focus:bg-[var(--bg-surface)] focus:border-[var(--accent-solid)] text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
                />
              </label>
              {saved.length >= 2 && (
                <Link
                  to="/saved?mode=compare"
                  className="inline-block text-xs font-medium text-[var(--text-accent)] hover:underline"
                >
                  Compare saved plots →
                </Link>
              )}
            </div>
          )}
        </aside>

        <div className="lg:col-span-7 lg:col-start-1 lg:row-start-2 space-y-9">
          {cleanDescription && (
            <section className="space-y-2.5">
              <h2 className="text-base font-semibold text-[var(--text-primary)]">About this plot</h2>
              <p
                className={`text-sm text-[var(--text-body)] leading-relaxed whitespace-pre-line break-words ${
                  !descExpanded && isLongDesc ? 'line-clamp-6' : ''
                }`}
              >
                {cleanDescription}
              </p>
              {isLongDesc && (
                <button
                  type="button"
                  onClick={() => setDescExpanded((v) => !v)}
                  className="text-xs font-medium text-[var(--text-accent)] hover:underline cursor-pointer"
                >
                  {descExpanded ? 'Show less' : 'Read more'}
                </button>
              )}
            </section>
          )}

          {techSpecs.length > 0 && (
            <section className="space-y-3">
              <h2 className="text-base font-semibold text-[var(--text-primary)]">Cadastral details</h2>
              <dl className="grid grid-cols-2 gap-x-8 gap-y-4">
                {techSpecs.map((item) => (
                  <div key={item.label} className="min-w-0">
                    <dt className="text-xs text-[var(--text-muted)]">{item.label}</dt>
                    <dd className="text-sm font-mono text-[var(--text-primary)] mt-0.5 tabular break-words">
                      {item.value}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          )}

          <PriceHistoryChart
            history={history}
            currency={detail.currency}
            areaM2={detail.area_m2}
            firstSeenAt={detail.first_seen_at}
            lastSeenAt={detail.last_seen_at}
          />
        </div>
      </div>

      {detail.nearby.length > 0 && (
        <section className="mt-14 sm:mt-16 pt-8 border-t border-[var(--border-subtle)] space-y-5">
          <h2 className="text-base font-semibold text-[var(--text-primary)]">Nearby listings</h2>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-x-7 gap-y-8">
            {detail.nearby.map((n) => {
              const nLoc = displayLocality(n);
              const nDisp = fmtDisplayPrice(n.price, n.currency, filters.currency, rates);
              return (
                <Link key={n.id} to={`/plot/${n.id}`} className="group block min-w-0">
                  <div className="overflow-hidden rounded-lg bg-[var(--bg-thumb)]">
                    <AerialParcelThumb
                      listing={n}
                      width={320}
                      height={240}
                      className="w-full aspect-[4/3] transition-transform duration-300 group-hover:scale-[1.02]"
                    />
                  </div>
                  <div className="pt-3 flex items-start justify-between gap-3 min-w-0">
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-semibold text-[var(--text-primary)] group-hover:text-[var(--text-accent)] truncate">
                        {nLoc}
                      </div>
                      <div className="text-xs text-[var(--text-muted)] tabular mt-0.5 truncate">
                        {Number(n.distance_km).toFixed(1)} km away
                        {n.area_m2 != null ? ` · ${fmtNum(n.area_m2)} m²` : ''} ·{' '}
                        {kindShort(n.location_kind, n.approx_radius_m)}
                      </div>
                    </div>
                    <div className="text-right shrink-0 tabular">
                      <div
                        className="text-sm font-mono font-semibold text-[var(--text-primary)] whitespace-nowrap"
                        title={nDisp.originalText ? `Published as ${nDisp.originalText}` : undefined}
                      >
                        {nDisp.text}
                      </div>
                      <div className="text-xs font-mono text-[var(--text-muted)] mt-0.5 whitespace-nowrap">
                        {fmtPerM2(nDisp.value, n.area_m2, filters.currency)}
                      </div>
                    </div>
                  </div>
                </Link>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
