import { ErrorState } from './ErrorState';
import { asFailure, Failure } from '../failures';
import 'maplibre-gl/dist/maplibre-gl.css';
import { useEffect, useRef, useState } from 'react';
import maplibregl, { type GeoJSONSource, type MapLayerMouseEvent } from 'maplibre-gl';
import { fetchMap } from '../api';
import { fmtShortPrice } from '../format';
import {
  getGeoJsonBounds,
  makeApproxCirclePolygon,
  parseGeoJson,
  type GeoJsonGeom,
} from '../geo';
import { getQualityProfile } from '../perf';
import type { FilterState, LocationKind, MapBounds, MapFeature } from '../types';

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
  previewPlot?: { lat: number | null; lon: number | null };
  focusTarget?: { lon: number; lat: number; zoom?: number; seq: number } | null;
  fitBoundsCommand?: { bounds: MapBounds; seq: number } | null;
  zoomCommand?: { zoom: number; seq: number } | null;
  onSelectFeature?: (feature: MapFeature) => void;
  onSelectCluster?: (features: MapFeature[]) => void;
  onZoomChange?: (zoom: number) => void;
  onBoundsChange?: (bounds: MapBounds) => void;
  onMapUnavailable?: (failed: boolean) => void;
  onEmptyChange?: (empty: boolean) => void;
  onAttributionHeight?: (height: number) => void;
  // Single plot mode (Plot Detail Aerial & Map tabs)
  singlePlot?: SinglePlotSpec;
}

const OPENFREEMAP_LIGHT_STYLE = 'https://tiles.openfreemap.org/styles/positron';
const OPENFREEMAP_DARK_STYLE = 'https://tiles.openfreemap.org/styles/dark';
const EMPTY_FC: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };

function extractApproxCoords(f: MapFeature): [number, number] | null {
  if (f.lon != null && f.lat != null) {
    return [f.lon, f.lat];
  }
  const pt = parseGeoJson(f.geojson);
  if (pt && pt.type === 'Point' && Array.isArray(pt.coordinates)) {
    const [lon, lat] = pt.coordinates as [number, number];
    if (typeof lon === 'number' && typeof lat === 'number') {
      return [lon, lat];
    }
  }
  return null;
}

export function PlotMap({
  baseMode,
  className = 'w-full h-[600px]',
  filters,
  savedIds,
  selectedId,
  previewPlot,
  focusTarget,
  fitBoundsCommand,
  zoomCommand,
  onSelectFeature,
  onSelectCluster,
  onZoomChange,
  onBoundsChange,
  onMapUnavailable,
  onEmptyChange,
  onAttributionHeight,
  singlePlot,
}: PlotMapProps) {
  const [startupFailure, setStartupFailure] = useState<Failure | null>(null);
  const [mapFailure, setMapFailure] = useState<Failure | null>(null);
  const [attempt, setAttempt] = useState(0);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const readyRef = useRef(false);
  const featuresByIdRef = useRef<Map<number, MapFeature>>(new Map());
  const rawFeaturesRef = useRef<MapFeature[]>([]);
  const baseModeRef = useRef(baseMode);
  const selectedIdRef = useRef<number | null>(selectedId ?? null);
  const hoveredApproxIdRef = useRef<number | null>(null);
  const filtersRef = useRef(filters);
  const savedIdsRef = useRef(savedIds);
  const onSelectRef = useRef(onSelectFeature);
  const onSelectClusterRef = useRef(onSelectCluster);
  const onZoomRef = useRef(onZoomChange);
  const onBoundsRef = useRef(onBoundsChange);
  const onEmptyRef = useRef(onEmptyChange);
  const pendingFitRef = useRef<{ bounds: MapBounds; seq: number } | null>(null);
  const singlePlotRef = useRef(singlePlot);
  const abortRef = useRef<AbortController | null>(null);
  const fetchTimerRef = useRef<number | null>(null);
  const viewRef = useRef<{ center: [number, number]; zoom: number } | null>(null);
  const [isDark, setIsDark] = useState<boolean>(() =>
    typeof window !== 'undefined' &&
    window.matchMedia('(prefers-color-scheme: dark)').matches
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (e: MediaQueryListEvent) => setIsDark(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  baseModeRef.current = baseMode;
  selectedIdRef.current = selectedId ?? null;
  filtersRef.current = filters;
  savedIdsRef.current = savedIds;
  onSelectRef.current = onSelectFeature;
  onSelectClusterRef.current = onSelectCluster;
  onZoomRef.current = onZoomChange;
  onBoundsRef.current = onBoundsChange;
  onEmptyRef.current = onEmptyChange;
  singlePlotRef.current = singlePlot;

  const paintApproxActive = () => {
    const map = mapRef.current;
    if (!map || !readyRef.current || singlePlotRef.current) return;
    const activeSrc = map.getSource('approx-active') as GeoJSONSource | undefined;
    if (!activeSrc) return;

    const activeFeatures: GeoJSON.Feature[] = [];
    const seen = new Set<number>();
    const candidates: { id: number | null; selected: number }[] = [
      { id: hoveredApproxIdRef.current, selected: 0 },
      { id: selectedIdRef.current, selected: 1 },
    ];

    for (const c of candidates) {
      if (c.id == null || seen.has(c.id)) continue;
      const f = featuresByIdRef.current.get(c.id);
      if (!f || f.location_kind !== 'approximate') continue;
      const coords = extractApproxCoords(f);
      if (!coords) continue;
      seen.add(c.id);
      activeFeatures.push({
        type: 'Feature',
        properties: {
          id: f.id,
          selected: c.selected,
        },
        geometry: makeApproxCirclePolygon(coords[0], coords[1], f.approx_radius_m ?? 300),
      });
    }

    activeSrc.setData({ type: 'FeatureCollection', features: activeFeatures });
  };

  const updateSelectionPaint = (selId: number | null) => {
    const map = mapRef.current;
    if (!map || !readyRef.current || singlePlotRef.current) return;
    const matchId = selId ?? -1;
    const isSel = ['==', ['get', 'id'], matchId];
    if (map.getLayer('approx-unclustered')) {
      map.setPaintProperty('approx-unclustered', 'circle-color', [
        'case',
        isSel,
        '#FEF3C7',
        isDark ? '#134E4A' : '#CCFBF1',
      ]);
      map.setPaintProperty('approx-unclustered', 'circle-stroke-color', [
        'case',
        isSel,
        '#D97706',
        isDark ? '#2DD4BF' : '#0D9488',
      ]);
      map.setPaintProperty('approx-unclustered', 'circle-radius', ['case', isSel, 8, 6]);
    }
    if (map.getLayer('plots-fill')) {
      map.setPaintProperty('plots-fill', 'fill-color', [
        'case',
        isSel,
        '#F59E0B',
        ['==', ['get', 'kind'], 'portion'],
        '#D97706',
        '#2563EB',
      ]);
      map.setPaintProperty('plots-fill', 'fill-opacity', ['case', isSel, 0.42, 0.34]);
    }
    if (map.getLayer('plots-line-exact')) {
      map.setPaintProperty('plots-line-exact', 'line-color', ['case', isSel, '#F59E0B', '#1D63DC']);
      map.setPaintProperty('plots-line-exact', 'line-width', ['case', isSel, 3, 2]);
    }
    if (map.getLayer('plots-line-portion')) {
      map.setPaintProperty('plots-line-portion', 'line-color', ['case', isSel, '#F59E0B', '#D97706']);
      map.setPaintProperty('plots-line-portion', 'line-width', ['case', isSel, 3, 2]);
    }
    paintApproxActive();
  };

  const paintExploreFeatures = (features: MapFeature[], selId: number | null) => {
    const map = mapRef.current;
    if (!map || !readyRef.current) return;
    const plotSrc = map.getSource('plots') as GeoJSONSource | undefined;
    const approxPtsSrc = map.getSource('approx-points') as GeoJSONSource | undefined;
    if (!plotSrc || !approxPtsSrc) return;

    const polyFeatures: GeoJSON.Feature[] = [];
    const approxPointFeatures: GeoJSON.Feature[] = [];

    for (const f of features) {
      if (f.location_kind === 'approximate') {
        const coords = extractApproxCoords(f);
        if (!coords) continue;
        approxPointFeatures.push({
          type: 'Feature',
          properties: {
            id: f.id,
            label: fmtShortPrice(f.price, f.currency),
          },
          geometry: { type: 'Point', coordinates: coords },
        });
        continue;
      }

      const geom = parseGeoJson(f.geojson);
      if (!geom || (geom.type !== 'Polygon' && geom.type !== 'MultiPolygon')) continue;

      polyFeatures.push({
        type: 'Feature',
        properties: {
          id: f.id,
          kind: f.location_kind,
          label: fmtShortPrice(f.price, f.currency),
        },
        geometry: geom as GeoJSON.Geometry,
      });
    }

    plotSrc.setData({ type: 'FeatureCollection', features: polyFeatures });
    approxPtsSrc.setData({ type: 'FeatureCollection', features: approxPointFeatures });
    updateSelectionPaint(selId);
  };

  const paintSinglePlot = (spec: SinglePlotSpec) => {
    const map = mapRef.current;
    if (!map || !readyRef.current) return;
    const plotSrc = map.getSource('plots') as GeoJSONSource | undefined;
    const approxActiveSrc = map.getSource('approx-active') as GeoJSONSource | undefined;
    const approxPtsSrc = map.getSource('approx-points') as GeoJSONSource | undefined;
    if (!plotSrc || !approxActiveSrc || !approxPtsSrc) return;

    const geoms: GeoJsonGeom[] = [];
    if (spec.kind !== 'approximate' && spec.parcelsGeoJson.length > 0) {
      const features: GeoJSON.Feature[] = [];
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
      plotSrc.setData({ type: 'FeatureCollection', features });
      approxActiveSrc.setData(EMPTY_FC);
      approxPtsSrc.setData(EMPTY_FC);
    } else if (spec.kind === 'approximate' && spec.lat != null && spec.lon != null) {
      const circle = makeApproxCirclePolygon(spec.lon, spec.lat, spec.approxRadiusM ?? 300);
      geoms.push(circle);
      plotSrc.setData(EMPTY_FC);
      approxActiveSrc.setData({
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            properties: { id: spec.id, selected: 0 },
            geometry: circle,
          },
        ],
      });
      approxPtsSrc.setData({
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            properties: { id: spec.id, selected: 0 },
            geometry: { type: 'Point', coordinates: [spec.lon, spec.lat] },
          },
        ],
      });
    } else {
      plotSrc.setData(EMPTY_FC);
      approxActiveSrc.setData(EMPTY_FC);
      approxPtsSrc.setData(EMPTY_FC);
    }

    const bounds = getGeoJsonBounds(geoms);
    if (bounds) {
      map.fitBounds(bounds, {
        padding: 48,
        maxZoom:
          spec.kind === 'approximate'
            ? spec.approxRadiusM && spec.approxRadiusM >= 2000
              ? 13
              : 15
            : 17.5,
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

    onBoundsRef.current?.({ minLon, minLat, maxLon, maxLat });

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
        setMapFailure(null);
        const clusterSrc = map.getSource('clusters') as GeoJSONSource | undefined;
        const plotSrc = map.getSource('plots') as GeoJSONSource | undefined;
        const approxPtsSrc = map.getSource('approx-points') as GeoJSONSource | undefined;
        const approxActiveSrc = map.getSource('approx-active') as GeoJSONSource | undefined;
        if (!clusterSrc || !plotSrc || !approxPtsSrc || !approxActiveSrc) return;

        if (res.mode === 'clusters') {
          const clusters = res.clusters ?? [];
          plotSrc.setData(EMPTY_FC);
          approxPtsSrc.setData(EMPTY_FC);
          approxActiveSrc.setData(EMPTY_FC);
          hoveredApproxIdRef.current = null;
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
          if (
            hoveredApproxIdRef.current != null &&
            !featuresByIdRef.current.has(hoveredApproxIdRef.current)
          ) {
            hoveredApproxIdRef.current = null;
          }
          paintExploreFeatures(features, selectedIdRef.current);
          onEmptyRef.current?.(features.length === 0);
        }
      })
      .catch((error) => {
        if (ctrl.signal.aborted) return;
        onEmptyRef.current?.(false);
        setMapFailure(asFailure(error));
      });
  };

  useEffect(() => {
    if (!containerRef.current) return;

    const savedView = viewRef.current;
    const initialCenter: [number, number] = savedView
      ? savedView.center
      : singlePlotRef.current &&
          singlePlotRef.current.lon != null &&
          singlePlotRef.current.lat != null
        ? [singlePlotRef.current.lon, singlePlotRef.current.lat]
        : [28.86, 47.01];
    const initialZoom = savedView ? savedView.zoom : singlePlotRef.current ? 15 : 10;

    const quality = getQualityProfile(window.matchMedia('(max-width: 767px)').matches);
    const unavailable = () => {
      setStartupFailure(new Failure('map'));
      onMapUnavailable?.(true);
    };
    setStartupFailure(null);
    setMapFailure(null);
    onMapUnavailable?.(false);
    let map: maplibregl.Map;
    try {
      map = new maplibregl.Map({
        container: containerRef.current,
        style: isDark ? OPENFREEMAP_DARK_STYLE : OPENFREEMAP_LIGHT_STYLE,
        center: initialCenter,
        zoom: initialZoom,
        pixelRatio: Math.min(window.devicePixelRatio || 1, quality.mapMaxDpr),
        fadeDuration: quality.mapFadeMs,
        attributionControl: { compact: true },
      });
    } catch {
      unavailable();
      return;
    }
    // A stalled style request can prevent MapLibre from ever emitting load.
    const startupTimer = window.setTimeout(unavailable, 18_000);
    const onMapError = () => {
      if (!readyRef.current && !map.getStyle()) unavailable();
    };
    map.on('error', onMapError);

    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-left');
    mapRef.current = map;

    // The imagery layer adds credits that can wrap to several lines on phones.
    const credits = containerRef.current.querySelector('.maplibregl-ctrl-bottom-right');
    const ro = new ResizeObserver(entries => {
      const entry = entries.find(item => item.target === credits);
      if (entry) onAttributionHeight?.(Math.ceil(entry.contentRect.height));
      if (!entries.some(item => item.target === containerRef.current)) return;
      try {
        map.resize();
      } catch {
        // ignore if map was torn down
      }
    });
    ro.observe(containerRef.current);
    if (credits && onAttributionHeight) ro.observe(credits);

    map.on('load', () => {
      window.clearTimeout(startupTimer);
      setStartupFailure(null);
      onMapUnavailable?.(false);
      readyRef.current = true;

      // Keep the base map's label, road and parcel conventions intact.
      if (!isDark) {
        const fills = {
          park: '#dce7cd',
          water: '#a8cedd',
          landcover_wood: '#b6ceab',
          landuse_residential: '#e9e5db',
        };
        if (map.getLayer('background')) map.setPaintProperty('background', 'background-color', '#f7f3e8');
        for (const [id, color] of Object.entries(fills)) {
          if (map.getLayer(id)) map.setPaintProperty(id, 'fill-color', color);
        }
      } else {
        // Replace OpenFreeMap's pitch-black dark basemap with a readable
        // midnight-navy palette matching the rest of the dark theme.
        const setPaint = (id: string, prop: string, val: unknown) => {
          if (map.getLayer(id)) map.setPaintProperty(id, prop, val);
        };
        setPaint('background', 'background-color', '#132038');
        setPaint('water', 'fill-color', '#0a162b');
        setPaint('waterway', 'line-color', '#0d1d38');
        setPaint('landuse_residential', 'fill-color', '#1a2a47');
        setPaint('landuse_residential', 'fill-opacity', 0.65);
        setPaint('landuse_park', 'fill-color', '#152c36');
        setPaint('landcover_wood', 'fill-pattern', undefined);
        setPaint('landcover_wood', 'fill-color', '#132833');
        setPaint('building', 'fill-color', '#1d2f4e');
        setPaint('building', 'fill-outline-color', '#2b4269');
        setPaint('aeroway-area', 'fill-color', '#182742');
        setPaint('aeroway-runway', 'line-color', '#293f66');
        setPaint('aeroway-runway-casing', 'line-color', '#101c33');
        setPaint('aeroway-taxiway', 'line-color', '#223557');
        setPaint('road_area_pier', 'fill-color', '#1a2a47');
        setPaint('road_pier', 'line-color', '#2a4066');
        setPaint('highway_path', 'line-color', '#283d60');
        setPaint('highway_minor', 'line-color', '#263b5e');
        setPaint('highway_major_subtle', 'line-color', '#314b75');
        setPaint('highway_major_casing', 'line-color', '#0f1a30');
        setPaint('highway_major_inner', 'line-color', '#35517d');
        setPaint('highway_motorway_subtle', 'line-color', '#3c5c8c');
        setPaint('highway_motorway_casing', 'line-color', '#0c1629');
        setPaint('highway_motorway_inner', 'line-color', '#45689c');
        for (const id of ['railway', 'railway_minor', 'railway_transit']) {
          setPaint(id, 'line-color', '#2f4569');
        }
        for (const id of ['railway_dashline', 'railway_minor_dashline', 'railway_transit_dashline']) {
          setPaint(id, 'line-color', '#132038');
        }
        for (const id of ['boundary_state', 'boundary_country_z0-4', 'boundary_country_z5-']) {
          setPaint(id, 'line-color', '#3e5780');
        }
        for (const id of ['place_other', 'place_suburb', 'place_village']) {
          setPaint(id, 'text-color', '#9bb3d6');
          setPaint(id, 'text-halo-color', 'rgba(11, 20, 38, 0.85)');
        }
        for (const id of ['place_town', 'place_city', 'place_city_large']) {
          setPaint(id, 'text-color', '#cbdcf4');
          setPaint(id, 'text-halo-color', 'rgba(11, 20, 38, 0.9)');
        }
        for (const id of ['place_state', 'place_country_other', 'place_country_minor', 'place_country_major']) {
          setPaint(id, 'text-color', '#8da7cc');
          setPaint(id, 'text-halo-color', 'rgba(11, 20, 38, 0.85)');
        }
        for (const id of ['highway_name_other', 'highway_name_motorway']) {
          setPaint(id, 'text-color', '#8fa8cc');
          setPaint(id, 'text-halo-color', 'rgba(11, 20, 38, 0.85)');
        }
        setPaint('water_name', 'text-color', '#6896cc');
        setPaint('water_name', 'text-halo-color', 'rgba(10, 22, 43, 0.85)');
      }

      map.addSource('esri', {
        type: 'raster',
        tiles: [
          'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
        ],
        tileSize: 256,
        maxzoom: 18,
        attribution: '© Esri, Maxar, Earthstar Geographics',
      });

      map.addLayer({
        id: 'basemap-ortho',
        type: 'raster',
        source: 'esri',
        layout: {
          visibility: baseModeRef.current === 'ortho' ? 'visible' : 'none',
        },
      });

      map.addSource('approx-active', { type: 'geojson', data: EMPTY_FC });
      map.addSource('approx-points', {
        type: 'geojson',
        data: EMPTY_FC,
        cluster: !singlePlotRef.current,
        clusterRadius: 32,
        clusterMaxZoom: 18,
      });
      map.addSource('plots', { type: 'geojson', data: EMPTY_FC });
      map.addSource('clusters', { type: 'geojson', data: EMPTY_FC });

      // 1. Active/hovered approximate radius circle (under markers & exact parcels)
      map.addLayer({
        id: 'approx-active-fill',
        type: 'fill',
        source: 'approx-active',
        paint: {
          'fill-color': ['case', ['==', ['get', 'selected'], 1], '#F59E0B', '#14B8A6'],
          'fill-opacity': 0.1,
        },
      });

      map.addLayer({
        id: 'approx-active-halo',
        type: 'line',
        source: 'approx-active',
        paint: {
          'line-color': '#FFFFFF',
          'line-width': 3.6,
          'line-opacity': 0.85,
        },
      });

      map.addLayer({
        id: 'approx-active-line',
        type: 'line',
        source: 'approx-active',
        paint: {
          'line-color': ['case', ['==', ['get', 'selected'], 1], '#D97706', '#0D9488'],
          'line-width': 2.2,
          'line-dasharray': [4, 3],
        },
      });

      // 2. Clustered approximate pins (teal ringed badges)
      map.addLayer({
        id: 'approx-clusters',
        type: 'circle',
        source: 'approx-points',
        filter: ['has', 'point_count'],
        paint: {
          'circle-color': isDark ? '#134E4A' : '#CCFBF1',
          'circle-stroke-color': isDark ? '#2DD4BF' : '#0D9488',
          'circle-stroke-width': 2,
          'circle-radius': ['interpolate', ['linear'], ['get', 'point_count'], 2, 13, 20, 17, 100, 21],
        },
      });

      map.addLayer({
        id: 'approx-cluster-count',
        type: 'symbol',
        source: 'approx-points',
        filter: ['has', 'point_count'],
        layout: {
          'text-field': ['get', 'point_count_abbreviated'],
          'text-font': ['Noto Sans Bold'],
          'text-size': 11,
          'text-allow-overlap': true,
        },
        paint: {
          'text-color': isDark ? '#CCFBF1' : '#0F766E',
        },
      });

      // 3. Individual approximate listing dots
      map.addLayer({
        id: 'approx-unclustered',
        type: 'circle',
        source: 'approx-points',
        filter: ['!', ['has', 'point_count']],
        paint: {
          'circle-color': [
            'case',
            ['==', ['get', 'selected'], 1],
            '#FEF3C7',
            isDark ? '#134E4A' : '#CCFBF1',
          ],
          'circle-stroke-color': [
            'case',
            ['==', ['get', 'selected'], 1],
            '#D97706',
            isDark ? '#2DD4BF' : '#0D9488',
          ],
          'circle-stroke-width': 2,
          'circle-radius': ['case', ['==', ['get', 'selected'], 1], 8, 6],
        },
      });

      // 4. Exact & portion parcel polygons (always on top of approximate dots/circles)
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
            '#2563EB',
          ],
          'fill-opacity': ['case', ['==', ['get', 'selected'], 1], 0.42, 0.34],
        },
      });

      map.addLayer({
        id: 'plots-halo',
        type: 'line',
        source: 'plots',
        paint: {
          'line-color': '#FFFFFF',
          'line-width': 4,
          'line-opacity': isDark ? 0.55 : 0.9,
        },
      });

      map.addLayer({
        id: 'plots-line-exact',
        type: 'line',
        source: 'plots',
        filter: ['==', ['get', 'kind'], 'exact_parcel'],
        paint: {
          'line-color': ['case', ['==', ['get', 'selected'], 1], '#F59E0B', '#1D63DC'],
          'line-width': ['case', ['==', ['get', 'selected'], 1], 3, 2],
        },
      });

      map.addLayer({
        id: 'plots-line-portion',
        type: 'line',
        source: 'plots',
        filter: ['==', ['get', 'kind'], 'portion'],
        paint: {
          'line-color': ['case', ['==', ['get', 'selected'], 1], '#F59E0B', '#D97706'],
          'line-width': ['case', ['==', ['get', 'selected'], 1], 3, 2],
          'line-dasharray': [4, 2],
        },
      });

      // 5. Zoomed-out server-side grid clusters
      map.addLayer({
        id: 'clusters-circle',
        type: 'circle',
        source: 'clusters',
        paint: {
          'circle-color': isDark ? '#ffca57' : '#183449',
          'circle-stroke-color': isDark ? '#10243a' : '#fffdf6',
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
          'text-font': ['Noto Sans Bold'],
          'text-allow-overlap': true,
        },
        paint: {
          'text-color': isDark ? '#10243a' : '#FFFFFF',
        },
      });

      if (!singlePlotRef.current) {
        const interactiveLayers = [
          'plots-fill',
          'approx-unclustered',
          'approx-clusters',
          'clusters-circle',
        ];

        map.on('click', (e: MapLayerMouseEvent) => {
          const hits = map.queryRenderedFeatures(e.point, { layers: interactiveLayers });
          if (hits.length === 0) return;

          const byLayer = (id: string) => hits.find((h) => h.layer.id === id);

          const plotHit = byLayer('plots-fill');
          if (plotHit && typeof plotHit.properties?.id === 'number') {
            const match = featuresByIdRef.current.get(plotHit.properties.id);
            if (match) onSelectRef.current?.(match);
            return;
          }

          const approxHit = byLayer('approx-unclustered');
          if (approxHit && typeof approxHit.properties?.id === 'number') {
            const match = featuresByIdRef.current.get(approxHit.properties.id);
            if (match) onSelectRef.current?.(match);
            return;
          }

          const approxClusterHit = byLayer('approx-clusters');
          if (
            approxClusterHit &&
            approxClusterHit.geometry.type === 'Point' &&
            typeof approxClusterHit.properties?.cluster_id === 'number'
          ) {
            const clusterId = approxClusterHit.properties.cluster_id;
            const center = approxClusterHit.geometry.coordinates as [number, number];
            const src = map.getSource('approx-points') as GeoJSONSource | undefined;
            if (!src) return;
            src
              .getClusterExpansionZoom(clusterId)
              .then((expansionZoom) => {
                if (expansionZoom > Math.ceil(map.getZoom()) && expansionZoom <= 17) {
                  map.easeTo({ center, zoom: expansionZoom });
                } else {
                  return src.getClusterLeaves(clusterId, 20, 0).then((leaves) => {
                    const matched = leaves
                      .map((leaf) => {
                        const leafId = leaf?.properties?.id;
                        return typeof leafId === 'number'
                          ? featuresByIdRef.current.get(leafId)
                          : undefined;
                      })
                      .filter((f): f is MapFeature => f != null);
                    if (matched.length > 1 && onSelectClusterRef.current) {
                      onSelectClusterRef.current(matched);
                    } else if (matched[0]) {
                      onSelectRef.current?.(matched[0]);
                    }
                  });
                }
              })
              .catch(() => {});
            return;
          }

          const clusterHit = byLayer('clusters-circle');
          if (clusterHit && clusterHit.geometry.type === 'Point') {
            const [lon, lat] = clusterHit.geometry.coordinates as [number, number];
            map.easeTo({ center: [lon, lat], zoom: Math.min(14, Math.floor(map.getZoom()) + 2) });
          }
        });

        const setPointer = () => {
          map.getCanvas().style.cursor = 'pointer';
        };
        const clearPointer = () => {
          map.getCanvas().style.cursor = '';
        };

        map.on('mouseenter', 'plots-fill', setPointer);
        map.on('mouseleave', 'plots-fill', clearPointer);
        map.on('mouseenter', 'approx-clusters', setPointer);
        map.on('mouseleave', 'approx-clusters', clearPointer);
        map.on('mouseenter', 'clusters-circle', setPointer);
        map.on('mouseleave', 'clusters-circle', clearPointer);

        const handleApproxHover = (e: MapLayerMouseEvent) => {
          map.getCanvas().style.cursor = 'pointer';
          const id = e.features?.[0]?.properties?.id;
          if (typeof id === 'number' && hoveredApproxIdRef.current !== id) {
            hoveredApproxIdRef.current = id;
            paintApproxActive();
          }
        };
        map.on('mouseenter', 'approx-unclustered', handleApproxHover);
        map.on('mousemove', 'approx-unclustered', handleApproxHover);
        map.on('mouseleave', 'approx-unclustered', () => {
          map.getCanvas().style.cursor = '';
          if (hoveredApproxIdRef.current != null) {
            hoveredApproxIdRef.current = null;
            paintApproxActive();
          }
        });

        map.on('moveend', () => {
          const c = map.getCenter();
          viewRef.current = { center: [c.lng, c.lat], zoom: map.getZoom() };
          if (fetchTimerRef.current) window.clearTimeout(fetchTimerRef.current);
          fetchTimerRef.current = window.setTimeout(loadExploreData, 220);
        });

        loadExploreData();
        if (pendingFitRef.current) {
          const { bounds } = pendingFitRef.current;
          pendingFitRef.current = null;
          if (bounds.maxLon - bounds.minLon < 0.002 && bounds.maxLat - bounds.minLat < 0.002) {
            map.easeTo({
              center: [(bounds.minLon + bounds.maxLon) / 2, (bounds.minLat + bounds.maxLat) / 2],
              zoom: 15,
              duration: 500,
            });
          } else {
            map.fitBounds(
              [
                [bounds.minLon, bounds.minLat],
                [bounds.maxLon, bounds.maxLat],
              ],
              { padding: 56, maxZoom: 15, duration: 500 }
            );
          }
        }
      } else {
        paintSinglePlot(singlePlotRef.current);
      }
    });

    return () => {
      window.clearTimeout(startupTimer);
      ro.disconnect();
      try {
        const c = map.getCenter();
        viewRef.current = { center: [c.lng, c.lat], zoom: map.getZoom() };
      } catch {
        // map may not be initialized
      }
      readyRef.current = false;
      if (fetchTimerRef.current) window.clearTimeout(fetchTimerRef.current);
      if (abortRef.current) abortRef.current.abort();
      map.off('error', onMapError);
      map.remove();
      mapRef.current = null;
    };
  }, [isDark, onAttributionHeight, onMapUnavailable, attempt]);

  // Switch basemap visibility (OpenFreeMap vector underneath, Esri Ortho overlay on top)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !readyRef.current || !map.getLayer('basemap-ortho')) return;
    map.setLayoutProperty('basemap-ortho', 'visibility', baseMode === 'ortho' ? 'visible' : 'none');
  }, [baseMode]);

  // Refetch explore data when filters or savedIds change
  useEffect(() => {
    if (singlePlot || !readyRef.current) return;
    loadExploreData();
  }, [filters, savedIds, singlePlot]);

  // Update selection highlight directly on GPU paint expressions (no GeoJSON re-parse or re-cluster)
  useEffect(() => {
    if (singlePlot || !readyRef.current) return;
    updateSelectionPaint(selectedId ?? null);
  }, [selectedId, singlePlot, isDark]);

  // The preview stays visible even when individual plots are clustered.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || previewPlot?.lat == null || previewPlot.lon == null) return;
    const ring = document.createElement('div');
    ring.className = 'plot-locator';
    ring.setAttribute('aria-hidden', 'true');
    const marker = new maplibregl.Marker({ element: ring })
      .setLngLat([previewPlot.lon, previewPlot.lat])
      .addTo(map);
    return () => { marker.remove(); };
  }, [previewPlot, isDark]);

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

  // External fitBounds jump (search / district / commune / saved filter)
  useEffect(() => {
    if (!fitBoundsCommand) return;
    const map = mapRef.current;
    if (!map || !readyRef.current) {
      pendingFitRef.current = fitBoundsCommand;
      return;
    }
    const { bounds } = fitBoundsCommand;
    if (bounds.maxLon - bounds.minLon < 0.002 && bounds.maxLat - bounds.minLat < 0.002) {
      map.easeTo({
        center: [(bounds.minLon + bounds.maxLon) / 2, (bounds.minLat + bounds.maxLat) / 2],
        zoom: 15,
        duration: 550,
      });
    } else {
      map.fitBounds(
        [
          [bounds.minLon, bounds.minLat],
          [bounds.maxLon, bounds.maxLat],
        ],
        { padding: 56, maxZoom: 15, duration: 550 }
      );
    }
  }, [fitBoundsCommand?.seq]);

  // External zoom command (Parcels | Clusters toggle)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !zoomCommand) return;
    map.easeTo({ zoom: zoomCommand.zoom });
  }, [zoomCommand?.seq]);

  return (
    <div className={`${className} relative bg-[var(--bg-thumb)]`}>
      <div ref={containerRef} className="w-full h-full" />
      {startupFailure ? (
        <div className="map-startup-failure">
          <ErrorState failure={startupFailure} variant="panel" retry={() => setAttempt(n => n + 1)} />
        </div>
      ) : mapFailure && (
        <div className="absolute top-14 inset-x-3 z-10">
          <ErrorState failure={mapFailure} variant="notice" context="Couldn’t update plots on the map."
            retry={() => { setMapFailure(null); loadExploreData(); }} />
        </div>
      )}
    </div>
  );
}
