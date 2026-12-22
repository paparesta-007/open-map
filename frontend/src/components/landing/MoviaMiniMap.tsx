import { useEffect, useRef, useState } from 'react';
import maplibregl, { type GeoJSONSource } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { API_HTTP_BASE } from '../../hooks/useStopArrivals';
import { CATEGORY_THEMES } from '../../config/theme';
import type { VehicleRecord } from '../../types';

const MILANO_BBOX = {
  minLat: 45.41,
  maxLat: 45.52,
  minLon: 9.10,
  maxLon: 9.28,
};

interface HoverBadge {
  line: string;
  operator: string;
  type: string;
  speedKmh: number;
  color: string;
  x: number;
  y: number;
}

/**
 * Non-interactive ("castrata") live Milano mini-map for the landing page.
 * Displays real live vehicles with hover-only tooltip — zero pan, zoom, or click.
 */
export function MoviaMiniMap() {
  const containerRef = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<HoverBadge | null>(null);
  const [count, setCount] = useState<number | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const map = new maplibregl.Map({
      container,
      style: 'https://tiles.openfreemap.org/styles/positron',
      center: [9.19, 45.4642],
      zoom: 12.4,
      interactive: false,
      attributionControl: false,
      fadeDuration: 0,
      renderWorldCopies: false,
    });

    let alive = true;
    const SRC_ID = 'movia-mini-vehicles';
    const LAYER_ID = 'movia-mini-vehicles-layer';

    const toGeoJson = (vehicles: VehicleRecord[]): GeoJSON.FeatureCollection => ({
      type: 'FeatureCollection',
      features: vehicles.map((v) => {
        const theme = CATEGORY_THEMES[v.type] ?? CATEGORY_THEMES.bus;
        return {
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [v.lon, v.lat] },
          properties: {
            line: (v.meta?.routeId || v.callsign || v.type).trim(),
            operator: v.meta?.operator || '',
            type: theme.label,
            speedKmh: Math.max(0, Math.round((v.speed || 0) * 3.6)),
            color: theme.hex,
          },
        };
      }),
    });

    const loadVehicles = async () => {
      try {
        const params = new URLSearchParams({
          minLat: String(MILANO_BBOX.minLat),
          maxLat: String(MILANO_BBOX.maxLat),
          minLon: String(MILANO_BBOX.minLon),
          maxLon: String(MILANO_BBOX.maxLon),
          limit: '180',
        });
        const res = await fetch(`${API_HTTP_BASE}/api/vehicles/bbox?${params.toString()}`);
        if (!res.ok || !alive) return;
        const json = (await res.json()) as { vehicles?: VehicleRecord[] };
        const list = (json.vehicles ?? []).filter((v) => v.type !== 'aircraft');
        if (!alive) return;
        setCount(list.length);
        const src = map.getSource(SRC_ID) as GeoJSONSource | undefined;
        if (src) src.setData(toGeoJson(list));
      } catch {
        // Silent fallback when backend is offline
      }
    };

    map.on('load', () => {
      if (!alive) return;
      map.addSource(SRC_ID, {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });
      map.addLayer({
        id: LAYER_ID,
        type: 'circle',
        source: SRC_ID,
        paint: {
          'circle-radius': 5.5,
          'circle-color': ['get', 'color'],
          'circle-stroke-width': 1.8,
          'circle-stroke-color': '#ffffff',
          'circle-opacity': 0.94,
        },
      });
      void loadVehicles();
    });

    const interval = window.setInterval(() => {
      void loadVehicles();
    }, 8_000);

    const onMouseMove = (e: MouseEvent) => {
      const rect = container.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      try {
        const hits = map.queryRenderedFeatures([px, py], { layers: [LAYER_ID] });
        if (hits.length > 0) {
          const p = hits[0].properties ?? {};
          setHover({
            line: String(p.line || ''),
            operator: String(p.operator || ''),
            type: String(p.type || ''),
            speedKmh: Number(p.speedKmh || 0),
            color: String(p.color || '#1959EE'),
            x: px,
            y: py,
          });
        } else {
          setHover(null);
        }
      } catch {
        setHover(null);
      }
    };

    const onMouseLeave = () => setHover(null);
    container.addEventListener('mousemove', onMouseMove);
    container.addEventListener('mouseleave', onMouseLeave);

    return () => {
      alive = false;
      window.clearInterval(interval);
      container.removeEventListener('mousemove', onMouseMove);
      container.removeEventListener('mouseleave', onMouseLeave);
      map.remove();
    };
  }, []);

  return (
    <section id="live-milano" className="wrap section">
      <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div>
          <span className="label">Milano · Diretta</span>
          <h2 className="!mb-0 !mt-3">La rete in movimento</h2>
        </div>
        {count !== null && count > 0 && (
          <span className="inline-flex items-center gap-2 rounded-full border border-[#15803D]/20 bg-[#15803D]/8 px-3.5 py-1.5 text-[13px] font-semibold text-[#15803D]">
            <span className="h-2 w-2 rounded-full bg-[#15803D] animate-pulse" />
            {count} mezzi attivi ora
          </span>
        )}
      </div>

      <div className="relative h-[340px] sm:h-[420px] w-full overflow-hidden rounded-[26px] border border-[#e5e7eb] bg-[#f4f6f9] shadow-[0_14px_40px_rgba(15,23,42,0.08)]">
        <div ref={containerRef} className="h-full w-full cursor-default" />
        {hover && (
          <div
            className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-[calc(100%+12px)] rounded-xl border border-[#e5e7eb] bg-white px-3 py-2 text-[12px] shadow-[0_10px_28px_rgba(15,23,42,0.16)] whitespace-nowrap"
            style={{
              left: Math.min(Math.max(hover.x, 70), 900),
              top: Math.max(hover.y, 48),
            }}
          >
            <div className="flex items-center gap-2 font-bold text-[#111]">
              <span
                className="h-2.5 w-2.5 rounded-full"
                style={{ backgroundColor: hover.color }}
              />
              <span>{hover.line}</span>
              {hover.speedKmh > 0 && (
                <span className="tnum font-medium text-[#56585e]">· {hover.speedKmh} km/h</span>
              )}
            </div>
            {hover.operator && (
              <div className="mt-0.5 text-[11px] text-[#56585e]">
                {hover.type} · {hover.operator}
              </div>
            )}
          </div>
        )}
      </div>
      <p className="!mt-3 !max-w-none text-[13px] text-[#56585e]">
        Passa il cursore su un mezzo per vederne linea e velocità. Per esplorare e pianificare percorsi apri la mappa completa.
      </p>
    </section>
  );
}
