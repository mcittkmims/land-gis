export interface GeoJsonGeom {
  type: string;
  coordinates: unknown;
}

function collectPoints(geom: GeoJsonGeom): [number, number][] {
  const pts: [number, number][] = [];
  const walk = (node: unknown): void => {
    if (!Array.isArray(node)) return;
    if (node.length >= 2 && typeof node[0] === 'number' && typeof node[1] === 'number') {
      pts.push([node[0], node[1]]);
      return;
    }
    for (const child of node) walk(child);
  };
  walk(geom.coordinates);
  return pts;
}

export function parseGeoJson(raw: string | null | undefined): GeoJsonGeom | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as GeoJsonGeom;
    if (!parsed || typeof parsed.type !== 'string' || !parsed.coordinates) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function makeApproxCirclePolygon(
  lon: number,
  lat: number,
  radiusM = 300,
  steps = 48
): { type: 'Polygon'; coordinates: [number, number][][] } {
  const earthR = 6378137;
  const latRad = (lat * Math.PI) / 180;
  const dLat = (radiusM / earthR) * (180 / Math.PI);
  const dLon = (radiusM / (earthR * Math.cos(latRad))) * (180 / Math.PI);
  const ring: [number, number][] = [];
  for (let i = 0; i <= steps; i++) {
    const theta = (i / steps) * Math.PI * 2;
    ring.push([lon + dLon * Math.cos(theta), lat + dLat * Math.sin(theta)]);
  }
  return { type: 'Polygon', coordinates: [ring] };
}

export function getGeoJsonBounds(
  geoms: GeoJsonGeom[]
): [[number, number], [number, number]] | null {
  let minLon = Infinity;
  let minLat = Infinity;
  let maxLon = -Infinity;
  let maxLat = -Infinity;
  for (const g of geoms) {
    for (const [lon, lat] of collectPoints(g)) {
      if (lon < minLon) minLon = lon;
      if (lat < minLat) minLat = lat;
      if (lon > maxLon) maxLon = lon;
      if (lat > maxLat) maxLat = lat;
    }
  }
  if (!Number.isFinite(minLon)) return null;
  return [
    [minLon, minLat],
    [maxLon, maxLat],
  ];
}

export function computeDimsFromGeoJson(rawList: string[]): string | null {
  const geoms = rawList.map(parseGeoJson).filter((g): g is GeoJsonGeom => g != null);
  const b = getGeoJsonBounds(geoms);
  if (!b) return null;
  const [[minLon, minLat], [maxLon, maxLat]] = b;
  const midLat = ((minLat + maxLat) / 2) * (Math.PI / 180);
  const widthM = Math.max(1, Math.round((maxLon - minLon) * 111320 * Math.cos(midLat)));
  const heightM = Math.max(1, Math.round((maxLat - minLat) * 110540));
  const major = Math.max(widthM, heightM);
  const minor = Math.min(widthM, heightM);
  return `~${major} × ${minor} m`;
}

export function geojsonToSvgPolygons(
  rawList: string[],
  width = 132,
  height = 100,
  pad = 12
): string[] {
  const geoms = rawList.map(parseGeoJson).filter((g): g is GeoJsonGeom => g != null);
  const rings: [number, number][][] = [];

  for (const g of geoms) {
    if (g.type === 'Polygon' && Array.isArray(g.coordinates)) {
      const outer = g.coordinates[0] as [number, number][] | undefined;
      if (outer && outer.length >= 3) rings.push(outer);
    } else if (g.type === 'MultiPolygon' && Array.isArray(g.coordinates)) {
      for (const poly of g.coordinates) {
        if (Array.isArray(poly) && Array.isArray(poly[0]) && poly[0].length >= 3) {
          rings.push(poly[0] as [number, number][]);
        }
      }
    }
  }

  if (rings.length === 0) return [];
  const allPts = rings.flat();
  const midLat = (allPts.reduce((acc, p) => acc + p[1], 0) / allPts.length) * (Math.PI / 180);
  const cosLat = Math.cos(midLat);

  const projected = rings.map((r) => r.map(([lon, lat]) => [lon * cosLat, -lat] as [number, number]));
  const flatProj = projected.flat();
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [x, y] of flatProj) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }

  const spanX = Math.max(maxX - minX, 1e-9);
  const spanY = Math.max(maxY - minY, 1e-9);
  const scale = Math.min((width - pad * 2) / spanX, (height - pad * 2) / spanY);
  const offX = (width - spanX * scale) / 2;
  const offY = (height - spanY * scale) / 2;

  return projected.map((ring) =>
    ring
      .map(([x, y]) => `${(offX + (x - minX) * scale).toFixed(1)},${(offY + (y - minY) * scale).toFixed(1)}`)
      .join(' ')
  );
}

export interface AerialTile {
  x: number;
  y: number;
  left: number;
  top: number;
  url: string;
}

export interface AerialTileSpec {
  zoom: number;
  width: number;
  height: number;
  tiles: AerialTile[];
  svgPaths: string[];
  centerX: number;
  centerY: number;
}

export function lonLatToWorldPx(lon: number, lat: number, zoom: number): [number, number] {
  const clampedLat = Math.max(-85.05112878, Math.min(85.05112878, lat));
  const scale = 256 * Math.pow(2, zoom);
  const x = ((lon + 180) / 360) * scale;
  const latRad = (clampedLat * Math.PI) / 180;
  const y = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * scale;
  return [x, y];
}

export function buildAerialTileSpec(
  geom: GeoJsonGeom,
  width = 180,
  height = 132
): AerialTileSpec | null {
  const polygons: [number, number][][][] = [];

  if (geom.type === 'Polygon' && Array.isArray(geom.coordinates)) {
    const rings = (geom.coordinates as unknown[]).filter(
      (r): r is [number, number][] => Array.isArray(r) && r.length >= 3
    );
    if (rings.length > 0) polygons.push(rings);
  } else if (geom.type === 'MultiPolygon' && Array.isArray(geom.coordinates)) {
    for (const poly of geom.coordinates as unknown[]) {
      if (!Array.isArray(poly)) continue;
      const rings = poly.filter(
        (r): r is [number, number][] => Array.isArray(r) && r.length >= 3
      );
      if (rings.length > 0) polygons.push(rings);
    }
  }

  if (polygons.length === 0) return null;

  const projectAtZoom = (z: number) => {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;

    const projected = polygons.map((rings) =>
      rings.map((ring) =>
        ring.map(([lon, lat]) => {
          const [px, py] = lonLatToWorldPx(lon, lat, z);
          if (px < minX) minX = px;
          if (px > maxX) maxX = px;
          if (py < minY) minY = py;
          if (py > maxY) maxY = py;
          return [px, py] as [number, number];
        })
      )
    );

    return {
      projected,
      minX,
      maxX,
      minY,
      maxY,
      spanX: maxX - minX,
      spanY: maxY - minY,
    };
  };

  let chosenZoom = 10;
  let proj = projectAtZoom(chosenZoom);
  for (let z = 17; z >= 10; z--) {
    const candidate = projectAtZoom(z);
    if (candidate.spanX <= width * 0.76 && candidate.spanY <= height * 0.76) {
      chosenZoom = z;
      proj = candidate;
      break;
    }
  }

  const minTargetPx = Math.min(width, height) * 0.25;
  if (chosenZoom === 17 && Math.max(proj.spanX, proj.spanY) < minTargetPx) {
    const z18 = projectAtZoom(18);
    if (z18.spanX <= width * 0.72 && z18.spanY <= height * 0.72) {
      chosenZoom = 18;
      proj = z18;
    }
  }

  const midX = (proj.minX + proj.maxX) / 2;
  const midY = (proj.minY + proj.maxY) / 2;
  const originX = midX - width / 2;
  const originY = midY - height / 2;

  const maxTileIndex = Math.pow(2, chosenZoom) - 1;
  const minTx = Math.max(0, Math.floor(originX / 256));
  const maxTx = Math.min(maxTileIndex, Math.floor((originX + width - 1) / 256));
  const minTy = Math.max(0, Math.floor(originY / 256));
  const maxTy = Math.min(maxTileIndex, Math.floor((originY + height - 1) / 256));

  const tiles: AerialTile[] = [];
  for (let ty = minTy; ty <= maxTy; ty++) {
    for (let tx = minTx; tx <= maxTx; tx++) {
      tiles.push({
        x: tx,
        y: ty,
        left: tx * 256 - originX,
        top: ty * 256 - originY,
        url: `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${chosenZoom}/${ty}/${tx}`,
      });
    }
  }

  const svgPaths = proj.projected.map((rings) =>
    rings
      .map((ring) => {
        const cmds = ring.map(([px, py], i) => {
          const sx = (px - originX).toFixed(1);
          const sy = (py - originY).toFixed(1);
          return `${i === 0 ? 'M' : 'L'}${sx},${sy}`;
        });
        return `${cmds.join(' ')} Z`;
      })
      .join(' ')
  );

  return {
    zoom: chosenZoom,
    width,
    height,
    tiles,
    svgPaths,
    centerX: width / 2,
    centerY: height / 2,
  };
}
