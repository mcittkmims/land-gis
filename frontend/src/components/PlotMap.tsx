import { useEffect, useRef } from 'react';
import maplibregl, { type GeoJSONSource, type MapLayerMouseEvent } from 'maplibre-gl';
import { fetchMap } from '../api';
import { fmtShortPrice } from '../format';
import {
  getGeoJsonBounds,
  makeApproxCirclePolygon,
  parseGeoJson,
  type GeoJsonGeom,
} from '../geo';
import type { FilterState, LocationKind, MapFeature } from '../types';

export interface SinglePlotSpec {
  id: number;
  kind: LocationKind;
  lat: number | null;
  lon: number | null;
  approxRadiusM?: number | null;
  parcelsGeoJson: string[];
}

interface PlotMapProps {
  baseMode: 'vector' | 'ortho';
  className?: string;
  // Explore mode props
  filters?: FilterState;
  savedIds?: number[];
  selectedId?: number | null;
  focusTarget?: { lon: number; lat: number; zoom?: number; seq: number } | null;
  zoomCommand?: { zoom: number; seq: number } | null;
  onSelectFeature?: (feature: MapFeature) => void;
  onZoomChange?: (zoom: number) => void;
  onEmptyChange?: (empty: boolean) => void;
  // Single plot mode (Plot Detail Aerial & Map tabs)
  singlePlot?: SinglePlotSpec;
}

const BASE_STYLE: maplibregl.StyleSpecification = {
  version: 8,
  sources: {
    carto: {
      type: 'raster',
      tiles: [
        'https://a.basemaps.cartocdn.com/light_all/{z}/{x}/{y}@2x.png',
        'https://b.basemaps.cartocdn.com/light_all/{z}/{x}/{y}@2x.png',
        'https://c.basemaps.cartocdn.com/light_all/{z}/{x}/{y}@2x.png',
      ],
      tileSize: 256,
      attribution: '© OpenStreetMap contributors © CARTO',
    },
    esri: {
      type: 'raster',
      tiles: [
        'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      ],
      tileSize: 256,
      attribution: '© Esri, Maxar, Earthstar Geographics',
    },
  },
  layers: [
    { id: 'basemap-vector', type: 'raster', source: 'carto', layout: { visibility: 'visible' } },
    { id: 'basemap-ortho', type: 'raster', source: 'esri', layout: { visibility: 'none' } },
  ],
};

const EMPTY_FC = { type: 'FeatureCollection' as const, features: [] };

export function PlotMap({
  baseMode,
  className = 'w-full h-[600px]',
  filters,
  savedIds,
  selectedId,
  focusTarget,
  zoomCommand,
  onSelectFeature,
  onZoomChange,
  onEmptyChange,
  singlePlot,
}: PlotMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const readyRef = useRef(false);
  const featuresByIdRef = useRef<Map<number, MapFeature>>(new Map());
  const rawFeaturesRef = useRef<MapFeature[]>([]);
  const baseModeRef = useRef(baseMode);
  const selectedIdRef = useRef<number | null>(selectedId ?? null);
  const filtersRef = useRef(filters);
  const savedIdsRef = useRef(savedIds);
  const onSelectRef = useRef(onSelectFeature);
  const onZoomRef = useRef(onZoomChange);
  const onEmptyRef = useRef(onEmptyChange);
  const singlePlotRef = useRef(singlePlot);
  const abortRef = useRef<AbortController | null>(null);
  const fetchTimerRef = useRef<number | null>(null);

  baseModeRef.current = baseMode;
  selectedIdRef.current = selectedId ?? null;
  filtersRef.current = filters;
  savedIdsRef.current = savedIds;
  onSelectRef.current = onSelectFeature;
  onZoomRef.current = onZoomChange;
  onEmptyRef.current = onEmptyChange;
  singlePlotRef.current = singlePlot;

  const paintExploreFeatures = (features: MapFeature[], selId: number | null) => {
    const map = mapRef.current;
    if (!map || !readyRef.current) return;
    const src = map.getSource('plots') as GeoJSONSource | undefined;
    if (!src) return;

    const polyFeatures: GeoJSON.Feature[] = [];
    for (const f of features) {
      let geom: GeoJsonGeom | null = null;
      if (f.location_kind === 'approximate') {
        if (f.lat != null && f.lon != null) {
          geom = makeApproxCirclePolygon(f.lon, f.lat, f.approx_radius_m ?? 300);
        } else {
          const pt = parseGeoJson(f.geojson);
          if (pt && pt.type === 'Point' && Array.isArray(pt.coordinates)) {
            const [lon, lat] = pt.coordinates as [number, number];
            geom = makeApproxCirclePolygon(lon, lat, f.approx_radius_m ?? 300);
          }
        }
      } else {
        geom = parseGeoJson(f.geojson);
      }
      if (!geom) continue;
      if (geom.type !== 'Polygon' && geom.type !== 'MultiPolygon') continue;

      polyFeatures.push({
        type: 'Feature',
        properties: {
          id: f.id,
          kind: f.location_kind,
          selected: f.id === selId ? 1 : 0,
          label: fmtShortPrice(f.price, f.currency),
        },
        geometry: geom as GeoJSON.Geometry,
      });
    }

    src.setData({ type: 'FeatureCollection', features: polyFeatures });
  };

  const paintSinglePlot = (spec: SinglePlotSpec) => {
    const map = mapRef.current;
    if (!map || !readyRef.current) return;
    const src = map.getSource('plots') as GeoJSONSource | undefined;
    if (!src) return;

    const geoms: GeoJsonGeom[] = [];
    const features: GeoJSON.Feature[] = [];
    if (spec.kind !== 'approximate' && spec.parcelsGeoJson.length > 0) {
      for (const raw of spec.parcelsGeoJson) {
        const g = parseGeoJson(raw);
        if (g && (g.type === 'Polygon' || g.type === 'MultiPolygon')) {
          geoms.push(g);
          features.push({
            type: 'Feature',
            properties: { id: spec.id, kind: spec.kind, selected: 0, label: '' },
            geometry: g as GeoJSON.Geometry,
          });
        }
      }
    } else if (spec.kind === 'approximate' && spec.lat != null && spec.lon != null) {
      const circle = makeApproxCirclePolygon(spec.lon, spec.lat, spec.approxRadiusM ?? 300);
      geoms.push(circle);
      features.push({
        type: 'Feature',
        properties: { id: spec.id, kind: 'approximate', selected: 0, label: '' },
        geometry: circle,
      });
    }

    src.setData({ type: 'FeatureCollection', features });
    const bounds = getGeoJsonBounds(geoms);
    if (bounds) {
      map.fitBounds(bounds, {
        padding: 48,
        maxZoom: spec.kind === 'approximate' ? 15 : 17.5,
        duration: 0,
      });
    } else if (spec.lat != null && spec.lon != null) {
      map.jumpTo({ center: [spec.lon, spec.lat], zoom: 14 });
    }
  };

  const loadExploreData = () => {
    const map = mapRef.current;
    const curFilters = filtersRef.current;
    if (!map || !readyRef.current || !curFilters || singlePlotRef.current) return;

    const z = Math.floor(map.getZoom());
    onZoomRef.current?.(z);
    const b = map.getBounds();
    const minLon = Math.max(-180, b.getWest());
    const minLat = Math.max(-90, b.getSouth());
    const maxLon = Math.min(180, b.getEast());
    const maxLat = Math.min(90, b.getNorth());
    if (minLon >= maxLon || minLat >= maxLat) return;

    const effectiveZoom =
      z >= 13 && (maxLon - minLon > 0.45 || maxLat - minLat > 0.45) ? 12 : z;

    if (abortRef.current) abortRef.current.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;

    fetchMap(
      { minLon, minLat, maxLon, maxLat },
      effectiveZoom,
      curFilters,
      { savedIds: savedIdsRef.current, signal: ctrl.signal }
    )
      .then((res) => {
        if (ctrl.signal.aborted) return;
        const clusterSrc = map.getSource('clusters') as GeoJSONSource | undefined;
        const plotSrc = map.getSource('plots') as GeoJSONSource | undefined;
        if (!clusterSrc || !plotSrc) return;

        if (res.mode === 'clusters') {
          const clusters = res.clusters ?? [];
          plotSrc.setData(EMPTY_FC);
          rawFeaturesRef.current = [];
          featuresByIdRef.current.clear();
          clusterSrc.setData({
            type: 'FeatureCollection',
            features: clusters.map((c) => ({
              type: 'Feature',
              properties: { count: c.count },
              geometry: { type: 'Point', coordinates: [c.lon, c.lat] },
            })),
          });
          onEmptyRef.current?.(clusters.length === 0);
        } else {
          const features = res.features ?? [];
          clusterSrc.setData(EMPTY_FC);
          rawFeaturesRef.current = features;
          featuresByIdRef.current.clear();
          for (const f of features) featuresByIdRef.current.set(f.id, f);
          paintExploreFeatures(features, selectedIdRef.current);
          onEmptyRef.current?.(features.length === 0);
        }
      })
      .catch(() => {
        // ignore aborted or transient errors
      });
  };

  useEffect(() => {
    if (!containerRef.current) return;

    const initialStyle: maplibregl.StyleSpecification = {
      ...BASE_STYLE,
      layers: BASE_STYLE.layers.map((layer) => ({
        ...layer,
        layout: {
          visibility:
            layer.id === (baseModeRef.current === 'ortho' ? 'basemap-ortho' : 'basemap-vector')
              ? 'visible'
              : 'none',
        },
      })),
    };

    const map = new maplibregl.Map({
      container: containerRef.current,
      style: initialStyle,
      center: singlePlotRef.current && singlePlotRef.current.lon != null && singlePlotRef.current.lat != null
        ? [singlePlotRef.current.lon, singlePlotRef.current.lat]
        : [28.86, 47.01],
      zoom: singlePlotRef.current ? 15 : 10,
      attributionControl: { compact: true },
    });

    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-left');
    mapRef.current = map;

    map.on('load', () => {
      readyRef.current = true;
      map.addSource('plots', { type: 'geojson', data: EMPTY_FC });
      map.addSource('clusters', { type: 'geojson', data: EMPTY_FC });

      map.addLayer({
        id: 'plots-fill',
        type: 'fill',
        source: 'plots',
        paint: {
          'fill-color': [
            'case',
            ['==', ['get', 'selected'], 1],
            '#F59E0B',
            ['==', ['get', 'kind'], 'portion'],
            '#D97706',
            ['==', ['get', 'kind'], 'approximate'],
            '#0D9488',
            '#1D63DC',
          ],
          'fill-opacity': [
            'case',
            ['==', ['get', 'selected'], 1],
            0.38,
            ['==', ['get', 'kind'], 'approximate'],
            0.18,
            0.3,
          ],
        },
      });

      map.addLayer({
        id: 'plots-line-solid',
        type: 'line',
        source: 'plots',
        filter: ['!=', ['get', 'kind'], 'approximate'],
        paint: {
          'line-color': [
            'case',
            ['==', ['get', 'selected'], 1],
            '#F59E0B',
            ['==', ['get', 'kind'], 'portion'],
            '#D97706',
            '#1D63DC',
          ],
          'line-width': ['case', ['==', ['get', 'selected'], 1], 3, 2],
        },
      });

      map.addLayer({
        id: 'plots-line-dashed',
        type: 'line',
        source: 'plots',
        filter: ['==', ['get', 'kind'], 'approximate'],
        paint: {
          'line-color': ['case', ['==', ['get', 'selected'], 1], '#F59E0B', '#0D9488'],
          'line-width': ['case', ['==', ['get', 'selected'], 1], 2.8, 2],
          'line-dasharray': [3, 2],
        },
      });

      map.addLayer({
        id: 'clusters-circle',
        type: 'circle',
        source: 'clusters',
        paint: {
          'circle-color': '#1D63DC',
          'circle-stroke-color': '#FFFFFF',
          'circle-stroke-width': 2,
          'circle-radius': ['interpolate', ['linear'], ['get', 'count'], 1, 16, 50, 22, 500, 30],
        },
      });

      map.addLayer({
        id: 'clusters-count',
        type: 'symbol',
        source: 'clusters',
        layout: {
          'text-field': ['to-string', ['get', 'count']],
          'text-size': 12,
          'text-font': ['Open Sans Semibold', 'Arial Unicode MS Regular'],
          'text-allow-overlap': true,
        },
        paint: {
          'text-color': '#FFFFFF',
        },
      });

      if (!singlePlotRef.current) {
        map.on('click', 'clusters-circle', (e: MapLayerMouseEvent) => {
          const feat = e.features?.[0];
          if (!feat || feat.geometry.type !== 'Point') return;
          const [lon, lat] = feat.geometry.coordinates as [number, number];
          map.easeTo({ center: [lon, lat], zoom: Math.min(14, Math.floor(map.getZoom()) + 2) });
        });

        map.on('click', 'plots-fill', (e: MapLayerMouseEvent) => {
          const feat = e.features?.[0];
          const id = feat?.properties?.id;
          if (typeof id === 'number') {
            const match = featuresByIdRef.current.get(id);
            if (match) onSelectRef.current?.(match);
          }
        });

        map.on('mouseenter', 'clusters-circle', () => {
          map.getCanvas().style.cursor = 'pointer';
        });
        map.on('mouseleave', 'clusters-circle', () => {
          map.getCanvas().style.cursor = '';
        });
        map.on('mouseenter', 'plots-fill', () => {
          map.getCanvas().style.cursor = 'pointer';
        });
        map.on('mouseleave', 'plots-fill', () => {
          map.getCanvas().style.cursor = '';
        });

        map.on('moveend', () => {
          if (fetchTimerRef.current) window.clearTimeout(fetchTimerRef.current);
          fetchTimerRef.current = window.setTimeout(loadExploreData, 220);
        });

        loadExploreData();
      } else {
        paintSinglePlot(singlePlotRef.current);
      }
    });

    return () => {
      readyRef.current = false;
      if (fetchTimerRef.current) window.clearTimeout(fetchTimerRef.current);
      if (abortRef.current) abortRef.current.abort();
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // Switch basemap visibility
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !readyRef.current) return;
    map.setLayoutProperty('basemap-vector', 'visibility', baseMode === 'vector' ? 'visible' : 'none');
    map.setLayoutProperty('basemap-ortho', 'visibility', baseMode === 'ortho' ? 'visible' : 'none');
  }, [baseMode]);

  // Refetch explore data when filters or savedIds change
  useEffect(() => {
    if (singlePlot || !readyRef.current) return;
    loadExploreData();
  }, [filters, savedIds, singlePlot]);

  // Re-paint selection highlight without refetching
  useEffect(() => {
    if (singlePlot || !readyRef.current) return;
    paintExploreFeatures(rawFeaturesRef.current, selectedId ?? null);
  }, [selectedId, singlePlot]);

  // Update single-plot overlay
  useEffect(() => {
    if (!singlePlot || !readyRef.current) return;
    paintSinglePlot(singlePlot);
  }, [singlePlot]);

  // External focus jump
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !focusTarget) return;
    map.easeTo({
      center: [focusTarget.lon, focusTarget.lat],
      zoom: focusTarget.zoom ?? Math.max(map.getZoom(), 14),
    });
  }, [focusTarget?.seq]);

  // External zoom command (Parcels | Clusters toggle)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !zoomCommand) return;
    map.easeTo({ zoom: zoomCommand.zoom });
  }, [zoomCommand?.seq]);

  return <div ref={containerRef} className={`${className} bg-[#F4F7FB]`} />;
}
