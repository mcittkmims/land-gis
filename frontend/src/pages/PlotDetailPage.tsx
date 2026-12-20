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
        <div className="text-sm text-[#64748B]">Loading listing…</div>
      </div>
    );
  }

  if (error || !detail) {
    return (
      <div className="max-w-[1180px] mx-auto px-4 sm:px-8 pt-6 pb-16 space-y-4">
        <button
          type="button"
          onClick={() => navigate(prevBrowsePath || '/listings')}
          className="text-xs text-[#64748B] hover:text-[#0F172A] font-medium cursor-pointer"
        >
          ← Back
        </button>
        <div className="text-base font-semibold text-[#0F172A]">Listing not found</div>
        <p className="text-sm text-[#475569]">{error ?? 'This listing is no longer available.'}</p>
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
  if (primaryParcel?.land_use) {
    specItems.push({ label: 'Land use', node: primaryParcel.land_use });
  }
  specItems.push({
    label: 'Location',
    node: (
      <span className="inline-flex items-center gap-1.5 font-sans font-medium text-[#0F172A]">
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

  const tabBtn = (id: MediaTab, label: string) => (
    <button
      key={id}
      type="button"
      onClick={() => setTab(id)}
      className={`px-3 py-1.5 rounded-lg text-xs cursor-pointer transition-colors whitespace-nowrap ${
        activeTab === id
          ? 'bg-[#F1F5F9] text-[#0F172A] font-medium'
          : 'text-[#64748B] hover:text-[#0F172A] hover:bg-[#F8FAFC]'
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
          ? 'border-[#0F172A] bg-[#0F172A] text-[#FFFFFF]'
          : 'border-[#0F172A] bg-[#FFFFFF] text-[#0F172A] hover:bg-[#F8FAFC]'
      }`}
    >
      <BookmarkIcon filled={savedFlag} size={14} />
      <span>{savedFlag ? 'Saved' : 'Save'}</span>
    </button>
  );

  const detailDisp = fmtDisplayPrice(detail.price, detail.currency, filters.currency, rates);

  const priceBlock = (
    <div className="tabular">
      <div className="text-2xl font-mono font-semibold text-[#0F172A] leading-none whitespace-nowrap">
        {detailDisp.text}
      </div>
      <div className="text-xs font-mono text-[#64748B] mt-1.5 whitespace-nowrap">
        {fmtPerM2(detailDisp.value, detail.area_m2, filters.currency)}
        {delta != null && delta < 0 && (
          <span className="text-[#15803D] font-semibold ml-1">{fmtDelta(delta)}</span>
        )}
      </div>
      {detailDisp.originalText && (
        <div className="text-xs font-mono text-[#64748B] mt-1 whitespace-nowrap">
          Published: {detailDisp.originalText}
        </div>
      )}
    </div>
  );

  return (
    <div className="max-w-[1180px] mx-auto px-4 sm:px-8 pt-6 pb-16">
      <div className="pb-6">
        <button
          type="button"
          onClick={() => navigate(prevBrowsePath || '/listings')}
          className="text-xs text-[#64748B] hover:text-[#0F172A] font-medium cursor-pointer"
        >
          ← Back
        </button>
      </div>

      {hasStage ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-start">
          <div className="lg:col-span-7">
            <div className="w-full aspect-[4/3] rounded-xl overflow-hidden bg-[#F4F7FB] relative">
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
                    <div className="absolute bottom-3 right-3 inline-flex items-center gap-1.5 bg-[#FFFFFF] rounded-lg px-2 py-1 shadow-sm text-xs text-[#0F172A]">
                      <button
                        type="button"
                        onClick={() => setPhotoIdx((i) => (i - 1 + photos.length) % photos.length)}
                        aria-label="Previous photo"
                        className="px-1.5 py-0.5 hover:bg-[#F1F5F9] rounded cursor-pointer"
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
                        className="px-1.5 py-0.5 hover:bg-[#F1F5F9] rounded cursor-pointer"
                      >
                        ›
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1.5 pt-3 text-xs">
              {canMap && tabBtn('aerial', 'Aerial')}
              {canPhotos && tabBtn('photos', 'Photos')}
              {canOutline && tabBtn('outline', 'Parcel outline')}
              {canMap && tabBtn('map', 'Map')}
            </div>
          </div>

          <div className="lg:col-span-5">
            <div className="text-sm text-[#64748B]">{sub ? `${loc} · ${sub}` : loc}</div>
            <h1 className="text-2xl sm:text-[28px] font-semibold tracking-tight text-[#0F172A] leading-tight mt-1">
              {detail.title || loc}
            </h1>
            <div className="mt-5 flex items-center justify-between gap-4">
              {priceBlock}
              {saveBtn}
            </div>
            <div className="mt-7 grid grid-cols-2 gap-x-6 gap-y-4">
              {specItems.map((item) => (
                <div key={item.label} className="min-w-0">
                  <div className="text-xs text-[#64748B]">{item.label}</div>
                  <div
                    className={`text-sm mt-0.5 tabular break-words ${
                      item.mono ? 'font-mono text-[#0F172A]' : 'font-medium text-[#0F172A]'
                    }`}
                  >
                    {item.node}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      ) : (
        <div>
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-5">
            <div className="min-w-0">
              <div className="text-sm text-[#64748B]">{sub ? `${loc} · ${sub}` : loc}</div>
              <h1 className="text-2xl sm:text-[28px] font-semibold tracking-tight text-[#0F172A] leading-tight mt-1">
                {detail.title || loc}
              </h1>
            </div>
            <div className="flex items-end justify-between md:justify-end gap-5 shrink-0">
              {priceBlock}
              {saveBtn}
            </div>
          </div>
          <div className="mt-7 grid grid-cols-2 sm:grid-cols-3 gap-x-8 gap-y-4">
            {specItems.map((item) => (
              <div key={item.label} className="min-w-0">
                <div className="text-xs text-[#64748B]">{item.label}</div>
                <div
                  className={`text-sm mt-0.5 tabular break-words ${
                    item.mono ? 'font-mono text-[#0F172A]' : 'font-medium text-[#0F172A]'
                  }`}
                >
                  {item.node}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="mt-14 grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-14">
        <div className="lg:col-span-8">
          <PriceHistoryChart
            history={history}
            currency={detail.currency}
            areaM2={detail.area_m2}
            firstSeenAt={detail.first_seen_at}
            lastSeenAt={detail.last_seen_at}
          />
        </div>

        <aside className="lg:col-span-4 space-y-8">
          <div>
            <div className="flex items-baseline justify-between gap-2 mb-3">
              <h2 className="text-base font-semibold text-[#0F172A]">
                {portalOffers.length === 1
                  ? 'Listed on'
                  : `${portalOffers.length} active listings`}
              </h2>
              {spreadLabel && (
                <span className="text-xs font-mono font-semibold text-[#15803D] tabular whitespace-nowrap">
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
                  className="group px-3.5 py-2.5 rounded-lg bg-[#F8FAFC] hover:bg-[#EFF6FF] flex items-center justify-between gap-3 transition-colors"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-[#0F172A] group-hover:text-[#1D63DC] group-hover:underline truncate">
                      {portalLabel(offer.portal)}
                    </div>
                    <div className="text-xs text-[#64748B]">{fmtShortDate(offer.date)}</div>
                  </div>
                  <div className="text-right font-mono font-semibold text-sm text-[#0F172A] tabular whitespace-nowrap">
                    {fmtPrice(offer.price, offer.currency)}{' '}
                    <span className="text-[#64748B] group-hover:text-[#1D63DC] ml-0.5">↗</span>
                  </div>
                </a>
              ))}
            </div>
          </div>

          {savedFlag && (
            <div className="space-y-2.5">
              <label className="block space-y-1.5">
                <span className="text-sm font-semibold text-[#0F172A]">Personal note</span>
                <input
                  type="text"
                  value={getNote(detail.id)}
                  onChange={(e) => updateNote(detail.id, e.target.value)}
                  placeholder="Add a note..."
                  className="w-full px-3.5 py-2.5 rounded-lg bg-[#F8FAFC] border border-transparent focus:bg-[#FFFFFF] focus:border-[#CBD5E1] text-xs text-[#0F172A] focus:outline-none"
                />
              </label>
              {saved.length >= 2 && (
                <Link
                  to="/saved?mode=compare"
                  className="inline-block text-xs font-semibold text-[#1D63DC] hover:underline"
                >
                  Compare saved plots
                </Link>
              )}
            </div>
          )}
        </aside>
      </div>

      {detail.nearby.length > 0 && (
        <section className="mt-16 space-y-5">
          <h2 className="text-base font-semibold text-[#0F172A]">Nearby listings</h2>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-x-7 gap-y-8">
            {detail.nearby.map((n) => {
              const nLoc = displayLocality(n);
              const nDisp = fmtDisplayPrice(n.price, n.currency, filters.currency, rates);
              return (
                <Link key={n.id} to={`/plot/${n.id}`} className="group block min-w-0">
                  <div className="overflow-hidden rounded-lg bg-[#F4F7FB]">
                    <AerialParcelThumb
                      listing={n}
                      width={320}
                      height={240}
                      className="w-full aspect-[4/3] transition-transform duration-300 group-hover:scale-[1.02]"
                    />
                  </div>
                  <div className="pt-3 flex items-start justify-between gap-3 min-w-0">
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-semibold text-[#0F172A] group-hover:text-[#1D63DC] truncate">
                        {nLoc}
                      </div>
                      <div className="text-xs text-[#64748B] tabular mt-0.5 truncate">
                        {Number(n.distance_km).toFixed(1)} km away
                        {n.area_m2 != null ? ` · ${fmtNum(n.area_m2)} m²` : ''} ·{' '}
                        {kindShort(n.location_kind, n.approx_radius_m)}
                      </div>
                    </div>
                    <div className="text-right shrink-0 tabular">
                      <div
                        className="text-sm font-mono font-semibold text-[#0F172A] whitespace-nowrap"
                        title={nDisp.originalText ? `Published as ${nDisp.originalText}` : undefined}
                      >
                        {nDisp.text}
                      </div>
                      <div className="text-xs font-mono text-[#64748B] mt-0.5 whitespace-nowrap">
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
