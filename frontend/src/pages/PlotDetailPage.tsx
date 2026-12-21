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

  const specItems: { label: string; node: React.ReactNode; mono?: boolean }[] = [];
  if (detail.area_m2 != null) {
    specItems.push({
      label: 'Area',
      node: `${fmtNum(detail.area_m2)} m²${areaOrigShort ? ` · ${areaOrigShort}` : ''}`,
      mono: true,
    });
  }
  if (
    parcelTotalArea > 0 &&
    detail.area_m2 != null &&
    Math.abs(parcelTotalArea - detail.area_m2) >= 50
  ) {
    specItems.push({
      label: 'Whole parcel',
      node: `${fmtNum(parcelTotalArea)} m² · ${Math.round(parcelTotalArea / 100)} ari`,
      mono: true,
    });
  }
  if (dims) {
    specItems.push({ label: 'Dimensions', node: dims, mono: true });
  }
  const rawLandUse = primaryParcel?.land_use?.trim() ?? '';
  const cleanLandUse =
    rawLandUse &&
    rawLandUse.toLowerCase() !== 'nu este indicat' &&
    rawLandUse.toUpperCase() !== 'NEDETERMINAT'
      ? rawLandUse
      : terrainLabel(detail.terrain_type);
  if (cleanLandUse) {
    specItems.push({ label: 'Land use', node: cleanLandUse });
  }
  specItems.push({
    label: 'Location',
    node: (
      <span className="inline-flex items-center gap-1.5 font-sans font-medium text-[var(--text-primary)]">
        <KindDot kind={detail.location_kind} />
        <span>{locationVal}</span>
      </span>
    ),
  });
  if (detail.parcels.length > 0) {
    specItems.push({
      label: detail.parcels.length === 1 ? 'Cadastral code' : 'Cadastral codes',
      node: detail.parcels.map((pr) => pr.cadastral_code).join(', '),
      mono: true,
    });
  }
  if (detail.lat != null && detail.lon != null) {
    specItems.push({
      label: 'Coordinates',
      node: `${detail.lat.toFixed(4)}, ${detail.lon.toFixed(4)}`,
      mono: true,
    });
  }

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

  const tabBtn = (id: MediaTab, label: string) => (
    <button
      key={id}
      type="button"
      onClick={() => setTab(id)}
      className={`px-3 py-1.5 rounded-lg text-xs cursor-pointer transition-colors whitespace-nowrap ${
        activeTab === id
          ? 'bg-[var(--seg-active-bg)] text-[var(--seg-active-text)] font-medium'
          : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]'
      }`}
    >
      {label}
    </button>
  );

  const saveBtn = (
    <button
      type="button"
      onClick={() => toggleSave(detail.id)}
      className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border text-xs sm:text-sm font-medium cursor-pointer transition-colors whitespace-nowrap shrink-0 ${
        savedFlag
          ? 'border-[var(--bookmark-active-bg)] bg-[var(--bookmark-active-bg)] text-[var(--bookmark-active-text)]'
          : 'border-[var(--btn-outline-border)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]'
      }`}
    >
      <BookmarkIcon filled={savedFlag} size={14} />
      <span>{savedFlag ? 'Saved' : 'Save'}</span>
    </button>
  );

  const detailDisp = fmtDisplayPrice(detail.price, detail.currency, filters.currency, rates);

  const priceBlock = (
    <div className="tabular min-w-0">
      <div className="text-2xl sm:text-[26px] font-mono font-semibold text-[var(--text-primary)] leading-none whitespace-nowrap">
        {detailDisp.text}
      </div>
      <div className="text-xs font-mono text-[var(--text-muted)] mt-1.5 whitespace-nowrap">
        {fmtPerM2(detailDisp.value, detail.area_m2, filters.currency)}
        {delta != null && delta < 0 && (
          <span className="text-[var(--text-positive)] font-semibold ml-1.5">{fmtDelta(delta)}</span>
        )}
      </div>
      {detailDisp.originalText && (
        <div className="text-xs font-mono text-[var(--text-muted)] mt-1 whitespace-nowrap">
          Published: {detailDisp.originalText}
        </div>
      )}
    </div>
  );

  return (
    <div className="max-w-[1160px] mx-auto px-4 sm:px-8 pt-4 pb-12 sm:pt-6 sm:pb-16">
      <div className="pb-4 sm:pb-5">
        <button
          type="button"
          onClick={() => navigate(prevBrowsePath || '/listings')}
          className="text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)] font-medium cursor-pointer"
        >
          ← Back
        </button>
      </div>

      <header className="pb-5 sm:pb-6 space-y-1">
        <div className="text-xs sm:text-sm text-[var(--text-muted)]">
          {sub ? `${loc} · ${sub}` : loc}
        </div>
        <h1 className="text-2xl sm:text-[30px] font-semibold tracking-tight text-[var(--text-primary)] leading-tight">
          {detail.title || loc}
        </h1>
      </header>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-x-10 lg:gap-y-8 items-start">
        {hasStage && (
          <div className="lg:col-span-7 lg:col-start-1 lg:row-start-1">
            <div className="w-full aspect-[4/3] rounded-xl overflow-hidden bg-[var(--bg-thumb)] relative border border-[var(--border-subtle)]">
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
              <div className="flex flex-wrap items-center gap-1.5 pt-3 text-xs">
                {availableTabs.map((t) => tabBtn(t.id, t.label))}
              </div>
            )}
          </div>
        )}

        <aside
          className={`lg:col-span-5 lg:col-start-8 lg:row-start-1 ${
            hasStage ? 'lg:row-span-2' : ''
          } lg:sticky lg:top-20 space-y-4`}
        >
          <div className="rounded-xl bg-[var(--bg-surface)] border border-[var(--border-default)] p-5 space-y-5">
            <div className="flex items-start justify-between gap-4">
              {priceBlock}
              {saveBtn}
            </div>

            <dl className="space-y-2.5 pt-4 border-t border-[var(--border-subtle)] text-sm">
              {specItems.map((item) => (
                <div key={item.label} className="flex items-baseline justify-between gap-4">
                  <dt className="text-xs text-[var(--text-muted)] shrink-0">{item.label}</dt>
                  <dd
                    className={`text-right tabular break-words min-w-0 ${
                      item.mono
                        ? 'font-mono text-[13px] text-[var(--text-primary)]'
                        : 'font-medium text-[13px] text-[var(--text-primary)]'
                    }`}
                  >
                    {item.node}
                  </dd>
                </div>
              ))}
            </dl>

            <div className="pt-4 border-t border-[var(--border-subtle)] space-y-2.5">
              <div className="flex items-baseline justify-between gap-2">
                <h2 className="text-xs font-semibold text-[var(--text-secondary)]">
                  {portalOffers.length === 1
                    ? 'Original listing'
                    : `${portalOffers.length} active listings`}
                </h2>
                {spreadLabel && (
                  <span className="text-xs font-mono font-semibold text-[var(--text-positive)] tabular whitespace-nowrap">
                    {spreadLabel}
                  </span>
                )}
              </div>
              <div className="space-y-2">
                {portalOffers.map((offer) => (
                  <a
                    key={offer.id}
                    href={offer.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="group px-3.5 py-2.5 rounded-lg bg-[var(--bg-subtle)] hover:bg-[var(--bg-accent-soft)] border border-[var(--border-subtle)] hover:border-[var(--border-accent)] flex items-center justify-between gap-3 transition-colors"
                  >
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-[var(--text-primary)] group-hover:text-[var(--text-accent)] truncate">
                        {portalLabel(offer.portal)}
                      </div>
                      <div className="text-xs text-[var(--text-muted)]">
                        Updated {fmtShortDate(offer.date)}
                      </div>
                    </div>
                    <div className="text-right font-mono font-semibold text-sm text-[var(--text-primary)] tabular whitespace-nowrap">
                      {fmtPrice(offer.price, offer.currency)}{' '}
                      <span className="text-[var(--text-muted)] group-hover:text-[var(--text-accent)] ml-0.5">
                        ↗
                      </span>
                    </div>
                  </a>
                ))}
              </div>
            </div>
          </div>

          {savedFlag && (
            <div className="rounded-xl bg-[var(--bg-surface)] border border-[var(--border-default)] p-4 space-y-2.5">
              <label className="block space-y-1.5">
                <span className="text-xs font-semibold text-[var(--text-secondary)]">Personal note</span>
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
                  className="inline-block text-xs font-semibold text-[var(--text-accent)] hover:underline"
                >
                  Compare saved plots →
                </Link>
              )}
            </div>
          )}
        </aside>

        <div
          className={`lg:col-span-7 lg:col-start-1 ${
            hasStage ? 'lg:row-start-2' : 'lg:row-start-1'
          } space-y-8`}
        >
          {cleanDescription && (
            <section className="space-y-2.5">
              <h2 className="text-base font-semibold text-[var(--text-primary)]">Description</h2>
              <p
                className={`text-sm text-[var(--text-body)] leading-relaxed whitespace-pre-line break-words ${
                  !descExpanded && isLongDesc ? 'line-clamp-5' : ''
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
                  {descExpanded ? 'Show less' : 'Show full description'}
                </button>
              )}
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
        <section className="mt-12 sm:mt-16 pt-8 border-t border-[var(--border-subtle)] space-y-5">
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
