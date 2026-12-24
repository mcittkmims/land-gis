import { fmtNum, kindLabel, kindShort } from '../format';
import type { ListingSummary, NearbyListing } from '../types';
import { KindDot } from './BrandLogo';

export function PlotFacts({ plot }: { plot: ListingSummary | NearbyListing }) {
  const area = plot.area_m2 == null ? plot.area_original : `${fmtNum(plot.area_m2)} m²`;
  const original = plot.area_original;
  const kind = kindShort(plot.location_kind, plot.approx_radius_m);
  return (
    <div className="plot-facts">
      {area && (
        <>
          <span className="truncate">
            {area}
            {original && original !== area && <span className="original-area"> · {original}</span>}
          </span>
          <span aria-hidden="true">·</span>
        </>
      )}
      <span
        className="inline-flex items-center gap-1 whitespace-nowrap"
        title={kindLabel(plot.location_kind, plot.approx_radius_m)}
      >
        <KindDot kind={plot.location_kind} />
        {kind}
      </span>
    </div>
  );
}
