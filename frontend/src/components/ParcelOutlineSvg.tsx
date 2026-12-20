import { kindColor } from '../format';
import { geojsonToSvgPolygons } from '../geo';
import type { LocationKind } from '../types';

interface ParcelOutlineSvgProps {
  geojsonList: string[];
  kind: LocationKind;
  className?: string;
}

export function ParcelOutlineSvg({
  geojsonList,
  kind,
  className = 'w-full h-full block',
}: ParcelOutlineSvgProps) {
  const stroke = kindColor(kind);
  const polygons = geojsonToSvgPolygons(geojsonList, 132, 100, 12);

  return (
    <svg viewBox="0 0 132 100" className={className} style={{ background: 'var(--outline-bg)' }}>
      <g stroke="var(--outline-grid)" strokeWidth="0.6">
        <line x1="16" y1="0" x2="16" y2="100" />
        <line x1="41" y1="0" x2="41" y2="100" />
        <line x1="66" y1="0" x2="66" y2="100" />
        <line x1="91" y1="0" x2="91" y2="100" />
        <line x1="116" y1="0" x2="116" y2="100" />
        <line x1="0" y1="25" x2="132" y2="25" />
        <line x1="0" y1="50" x2="132" y2="50" />
        <line x1="0" y1="75" x2="132" y2="75" />
      </g>
      {polygons.length > 0 ? (
        polygons.map((pts, idx) => (
          <polygon
            key={idx}
            points={pts}
            fill={stroke}
            fillOpacity={0.16}
            stroke={stroke}
            strokeWidth={2}
            strokeDasharray={kind === 'portion' ? '4,2' : undefined}
          />
        ))
      ) : (
        <text
          x="66"
          y="54"
          textAnchor="middle"
          fontSize="12"
          fill="var(--text-muted)"
          fontFamily="system-ui,sans-serif"
        >
          No polygon
        </text>
      )}
    </svg>
  );
}
