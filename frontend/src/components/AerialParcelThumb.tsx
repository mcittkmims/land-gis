import { useId, useMemo } from 'react';
import { displayLocality } from '../format';
import { buildAerialTileSpec, makeApproxCirclePolygon, parseGeoJson } from '../geo';
import type { ListingSummary } from '../types';
import { ListingThumb } from './ListingThumb';

const CANVAS_W = 180;
const CANVAS_H = 132;

interface AerialParcelThumbProps {
  listing: ListingSummary;
  className?: string;
}

export function AerialParcelThumb({
  listing,
  className = 'w-full aspect-[15/11]',
}: AerialParcelThumbProps) {
  const hatchId = useId();

  const spec = useMemo(() => {
    if (listing.location_kind === 'exact_parcel' || listing.location_kind === 'portion') {
      const geom = parseGeoJson(listing.parcel_geojson);
      return geom ? buildAerialTileSpec(geom, CANVAS_W, CANVAS_H) : null;
    }
    if (
      listing.location_kind === 'approximate' &&
      listing.lat != null &&
      listing.lon != null
    ) {
      const circle = makeApproxCirclePolygon(
        listing.lon,
        listing.lat,
        listing.approx_radius_m ?? 300
      );
      return buildAerialTileSpec(circle, CANVAS_W, CANVAS_H);
    }
    return null;
  }, [
    listing.location_kind,
    listing.parcel_geojson,
    listing.lat,
    listing.lon,
    listing.approx_radius_m,
  ]);

  if (!spec) {
    return (
      <ListingThumb
        src={listing.thumbnail_url}
        alt={displayLocality(listing)}
        className={className}
      />
    );
  }

  return (
    <div
      className={`relative overflow-hidden bg-[#2B372F] select-none ${className}`}
      aria-hidden="true"
    >
      {spec.tiles.map((tile) => (
        <img
          key={`${spec.zoom}-${tile.x}-${tile.y}`}
          src={tile.url}
          alt=""
          draggable={false}
          decoding="async"
          className="absolute block pointer-events-none max-w-none"
          style={{
            left: `${(tile.left / CANVAS_W) * 100}%`,
            top: `${(tile.top / CANVAS_H) * 100}%`,
            width: `${(256 / CANVAS_W) * 100}%`,
            height: `${(256 / CANVAS_H) * 100}%`,
            maxWidth: 'none',
          }}
        />
      ))}

      <svg
        viewBox={`0 0 ${CANVAS_W} ${CANVAS_H}`}
        preserveAspectRatio="none"
        className="absolute inset-0 w-full h-full pointer-events-none"
      >
        {listing.location_kind === 'portion' && (
          <defs>
            <pattern
              id={hatchId}
              width="7"
              height="7"
              patternUnits="userSpaceOnUse"
              patternTransform="rotate(45)"
            >
              <rect width="7" height="7" fill="#FBBF24" fillOpacity="0.30" />
              <line
                x1="0"
                y1="0"
                x2="0"
                y2="7"
                stroke="#F59E0B"
                strokeWidth="2.2"
                strokeOpacity="0.62"
              />
            </pattern>
          </defs>
        )}

        {listing.location_kind === 'exact_parcel' && (
          <>
            {spec.svgPaths.map((d, i) => (
              <path
                key={`fill-${i}`}
                d={d}
                fill="#2563EB"
                fillOpacity="0.34"
                fillRule="evenodd"
              />
            ))}
            {spec.svgPaths.map((d, i) => (
              <path
                key={`halo-${i}`}
                d={d}
                fill="none"
                stroke="#FFFFFF"
                strokeWidth="4.2"
                strokeOpacity="0.92"
                strokeLinejoin="round"
              />
            ))}
            {spec.svgPaths.map((d, i) => (
              <path
                key={`stroke-${i}`}
                d={d}
                fill="none"
                stroke="#1D63DC"
                strokeWidth="2.2"
                strokeLinejoin="round"
              />
            ))}
          </>
        )}

        {listing.location_kind === 'portion' && (
          <>
            {spec.svgPaths.map((d, i) => (
              <path
                key={`fill-${i}`}
                d={d}
                fill={`url(#${hatchId})`}
                fillRule="evenodd"
              />
            ))}
            {spec.svgPaths.map((d, i) => (
              <path
                key={`halo-${i}`}
                d={d}
                fill="none"
                stroke="#FFFFFF"
                strokeWidth="4.2"
                strokeOpacity="0.92"
                strokeLinejoin="round"
              />
            ))}
            {spec.svgPaths.map((d, i) => (
              <path
                key={`stroke-${i}`}
                d={d}
                fill="none"
                stroke="#D97706"
                strokeWidth="2.2"
                strokeDasharray="5,3"
                strokeLinejoin="round"
              />
            ))}
          </>
        )}

        {listing.location_kind === 'approximate' && (
          <>
            {spec.svgPaths.map((d, i) => (
              <path
                key={`fill-${i}`}
                d={d}
                fill="#14B8A6"
                fillOpacity="0.22"
              />
            ))}
            {spec.svgPaths.map((d, i) => (
              <path
                key={`halo-${i}`}
                d={d}
                fill="none"
                stroke="#FFFFFF"
                strokeWidth="3.8"
                strokeOpacity="0.88"
              />
            ))}
            {spec.svgPaths.map((d, i) => (
              <path
                key={`stroke-${i}`}
                d={d}
                fill="none"
                stroke="#0D9488"
                strokeWidth="2"
                strokeDasharray="5,3.5"
              />
            ))}
            <circle
              cx={spec.centerX}
              cy={spec.centerY}
              r="3.2"
              fill="#0D9488"
              stroke="#FFFFFF"
              strokeWidth="1.6"
            />
          </>
        )}
      </svg>
    </div>
  );
}
