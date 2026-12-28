import { useEffect, useRef, useState } from 'react';
import maplibregl, { type GeoJSONSource } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { API_HTTP_BASE } from '../../hooks/useStopArrivals';
import { CATEGORY_THEMES } from '../../config/theme';
import type { VehicleRecord, VehicleType } from '../../types';

const TORINO_BBOX = {
  minLat: 45.01,
  maxLat: 45.13,
  minLon: 7.58,
  maxLon: 7.77,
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

const MODE_LEGEND: Array<{ type: VehicleType; label: string; letter: string }> = [
  { type: 'metro', label: 'Metro', letter: 'M' },
  { type: 'tram', label: 'Tram', letter: 'T' },
  { type: 'bus', label: 'Bus', letter: 'B' },
  { type: 'train', label: 'Treno', letter: 'R' },
];

function createMiniModeSprite(color: string, letter: string): ImageData | null {
  const size = 44;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  if (!ctx) return null;

  const r = size / 2 - 3;
  ctx.beginPath();
  ctx.arc(size / 2, size / 2, r, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = '#ffffff';
  ctx.stroke();

  ctx.fillStyle = '#ffffff';
  ctx.font = '800 20px "Inter Variable", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(letter, size / 2, size / 2 + 1);

  return ctx.getImageData(0, 0, size, size);
}

/**
 * Non-interactive ("castrata") live Torino mini-map for the landing page.
 * Displays real live vehicles with clear mode badges (M/T/B/R) and hover-only tooltip.
 */
export function MoviaMiniMap() {
  const containerRef = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<HoverBadge | null>(null);
  const [count, setCount] = useState<number | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const isTouchDevice =
      typeof window !== 'undefined' && Boolean(window.matchMedia?.('(pointer: coarse)').matches);
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;

    const map = new maplibregl.Map({
      container,
      style: 'https://tiles.openfreemap.org/styles/positron',
      center: [7.6869, 45.0703],
      zoom: 12.6,
      interactive: false,
      pixelRatio: Math.min(dpr, isTouchDevice ? 1.5 : 2),
      attributionControl: false,
      fadeDuration: 0,
      renderWorldCopies: false,
    });

    let alive = true;
    let inViewport = true;
    let activeAbort: AbortController | null = null;
    const SRC_ID = 'movia-mini-vehicles';
    const LAYER_ID = 'movia-mini-vehicles-layer';

    const toGeoJson = (vehicles: VehicleRecord[]): GeoJSON.FeatureCollection => ({
      type: 'FeatureCollection',
      features: vehicles.map((v) => {
        const theme = CATEGORY_THEMES[v.type] ?? CATEGORY_THEMES.bus;
        const iconId =
          v.type === 'metro'
            ? 'mini:metro'
            : v.type === 'tram'
              ? 'mini:tram'
              : v.type === 'train'
                ? 'mini:train'
                : 'mini:bus';
        return {
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [v.lon, v.lat] },
          properties: {
            iconId,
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
      if (!alive || !inViewport || (typeof document !== 'undefined' && document.hidden)) return;
      activeAbort?.abort();
      const ac = new AbortController();
      activeAbort = ac;
      try {
        const params = new URLSearchParams({
          minLat: String(TORINO_BBOX.minLat),
          maxLat: String(TORINO_BBOX.maxLat),
          minLon: String(TORINO_BBOX.minLon),
          maxLon: String(TORINO_BBOX.maxLon),
          limit: '180',
        });
        const res = await fetch(`${API_HTTP_BASE}/api/vehicles/bbox?${params.toString()}`, {
          signal: ac.signal,
        });
        if (!res.ok || !alive) return;
        const json = (await res.json()) as { vehicles?: VehicleRecord[] };
        const list = (json.vehicles ?? []).filter((v) => v.type !== 'aircraft');
        if (!alive) return;
        setCount(list.length);
        const src = map.getSource(SRC_ID) as GeoJSONSource | undefined;
        if (src) src.setData(toGeoJson(list));
      } catch {
        // Silent fallback when backend is offline or aborted
      }
    };

    map.on('load', () => {
      if (!alive) return;
      for (const m of MODE_LEGEND) {
        const id = `mini:${m.type}`;
        if (!map.hasImage(id)) {
          const img = createMiniModeSprite(CATEGORY_THEMES[m.type].hex, m.letter);
          if (img) map.addImage(id, img, { pixelRatio: 2 });
        }
      }
      map.addSource(SRC_ID, {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });
      map.addLayer({
        id: LAYER_ID,
        type: 'symbol',
        source: SRC_ID,
        layout: {
          'icon-image': ['get', 'iconId'],
          'icon-size': 0.95,
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
        },
      });
      void loadVehicles();
    });

    const observer =
      typeof IntersectionObserver !== 'undefined'
        ? new IntersectionObserver(
            (entries) => {
              inViewport = entries.some((e) => e.isIntersecting);
              if (inViewport) void loadVehicles();
            },
            { threshold: 0.05 },
          )
        : null;
    observer?.observe(container);

    const interval = window.setInterval(() => {
      void loadVehicles();
    }, 8_000);

    let lastHoverMs = 0;
    const onMouseMove = (e: MouseEvent) => {
      if (isTouchDevice) return;
      const now = performance.now();
      if (now - lastHoverMs < 80) return;
      lastHoverMs = now;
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
    if (!isTouchDevice) {
      container.addEventListener('mousemove', onMouseMove);
      container.addEventListener('mouseleave', onMouseLeave);
    }

    return () => {
      alive = false;
      activeAbort?.abort();
      observer?.disconnect();
      window.clearInterval(interval);
      if (!isTouchDevice) {
        container.removeEventListener('mousemove', onMouseMove);
        container.removeEventListener('mouseleave', onMouseLeave);
      }
      map.remove();
    };
  }, []);

  return (
    <section id="live-torino" className="wrap section">
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <span className="label">Torino · Diretta</span>
          <h2 className="!mb-0 !mt-3">La rete in movimento</h2>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2 text-[12px] font-semibold text-[#56585e]">
            {MODE_LEGEND.map((m) => (
              <span key={m.type} className="inline-flex items-center gap-1">
                <span
                  className="inline-flex h-5 w-5 items-center justify-center rounded-full text-[10px] font-extrabold text-white"
                  style={{ backgroundColor: CATEGORY_THEMES[m.type].hex }}
                >
                  {m.letter}
                </span>
                {m.label}
              </span>
            ))}
          </div>
          {count !== null && count > 0 && (
            <span className="inline-flex items-center gap-2 rounded-full border border-[#15803D]/20 bg-[#15803D]/8 px-3 py-1 text-[12.5px] font-semibold text-[#15803D]">
              <span className="h-2 w-2 rounded-full bg-[#15803D] animate-pulse" />
              {count} live
            </span>
          )}
        </div>
      </div>

      <div className="relative h-[340px] sm:h-[420px] w-full overflow-hidden rounded-[26px] border border-[#e5e7eb] bg-[#f4f6f9] shadow-[0_14px_40px_rgba(15,23,42,0.08)]">
        <div ref={containerRef} className="h-full w-full cursor-default" />
        {hover && (
          <div
            className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-[calc(100%+12px)] rounded-xl border border-[#e5e7eb] bg-white px-3 py-2 text-[12px] shadow-[0_10px_28px_rgba(15,23,42,0.16)] whitespace-nowrap"
            style={{
              left: Math.min(
                Math.max(hover.x, 76),
                Math.max(120, (containerRef.current?.clientWidth || 360) - 76),
              ),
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
            <div className="mt-0.5 text-[11px] text-[#56585e]">
              {hover.type}
              {hover.operator ? ` · ${hover.operator}` : ''}
            </div>
          </div>
        )}
      </div>
      <p className="!mt-3 !max-w-none text-[13px] text-[#56585e]">
        Passa il cursore su un mezzo per vederne linea, tipo e velocità. Per esplorare e pianificare percorsi apri la mappa completa.
      </p>
    </section>
  );
}
