import { useEffect, useRef, useState } from 'react';
import maplibregl from 'maplibre-gl';

const API_BASE = import.meta.env.VITE_API_BASE_URL ?? 'http://localhost:8080';

interface HealthResponse {
  status: string;
  postgis: string;
  listings: number;
  parcels: number;
}

export default function App() {
  const mapEl = useRef<HTMLDivElement | null>(null);
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch(`${API_BASE}/api/health`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then(setHealth)
      .catch((e: Error) => setError(e.message));
  }, []);

  useEffect(() => {
    if (!mapEl.current) return;
    const map = new maplibregl.Map({
      container: mapEl.current,
      style: {
        version: 8,
        sources: {
          osm: {
            type: 'raster',
            tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
            tileSize: 256,
            attribution: '© OpenStreetMap contributors',
          },
        },
        layers: [{ id: 'osm', type: 'raster', source: 'osm' }],
      },
      center: [28.86, 47.01], // Chișinău, Moldova
      zoom: 8,
    });
    map.addControl(new maplibregl.NavigationControl(), 'top-right');
    return () => map.remove();
  }, []);

  return (
    <div className="layout">
      <header className="topbar">
        <strong>Land GIS Moldova</strong>
        <span className="status">
          {health
            ? `API ok · ${health.listings.toLocaleString()} listings · ${health.parcels.toLocaleString()} parcels`
            : error
              ? `API offline (${error})`
              : 'Connecting to API…'}
        </span>
      </header>
      <div ref={mapEl} className="map-container" />
    </div>
  );
}
