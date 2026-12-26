import { useEffect, useRef } from 'react';
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { ArrowUpRight, Navigation } from 'lucide-react';

export interface IsolatedTrainVehicle {
  id: string;
  lat: number;
  lon: number;
  line: string;
  callsign?: string;
  operator?: string;
  speedKmh?: number;
  heading?: number;
}

export interface IsolatedRouteStop {
  id: string;
  name: string;
  lat: number;
  lon: number;
  arrivalTimeMs?: number;
  scheduledTimeMs?: number;
  realTimeMs?: number;
  scheduledArrivalMs?: number;
  realArrivalMs?: number;
  scheduledDepartureMs?: number;
  realDepartureMs?: number;
  delaySec?: number;
  isPassed?: boolean;
  isNext?: boolean;
  platformLabel?: string;
}

export interface IsolatedTrainRoute {
  shape?: Array<[number, number]>;
  allStops?: IsolatedRouteStop[];
  delaySec?: number;
  lastDetectedStopName?: string;
  lastDetectedTimeMs?: number;
  viaggiatrenoUrl?: string;
}

interface IsolatedTrainMapProps {
  vehicle: IsolatedTrainVehicle;
  route: IsolatedTrainRoute | null;
  onOpenMap: (url: string) => void;
}

export function IsolatedTrainMap({ vehicle, route, onOpenMap }: IsolatedTrainMapProps) {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const map = new maplibregl.Map({
      container: el,
      style: 'https://tiles.openfreemap.org/styles/liberty',
      center: [vehicle.lon, vehicle.lat],
      zoom: 9,
      attributionControl: false,
      pitchWithRotate: false,
    });

    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');

    map.on('load', () => {
      const shapeCoords: Array<[number, number]> =
        route?.shape && route.shape.length > 1
          ? route.shape.map(([lat, lon]) => [lon, lat])
          : (route?.allStops || [])
              .filter((s) => Number.isFinite(s.lat) && Number.isFinite(s.lon))
              .map((s) => [s.lon, s.lat]);

      if (shapeCoords.length > 1) {
        map.addSource('isolated-route', {
          type: 'geojson',
          data: {
            type: 'Feature',
            properties: {},
            geometry: {
              type: 'LineString',
              coordinates: shapeCoords,
            },
          },
        });

        map.addLayer({
          id: 'isolated-route-casing',
          type: 'line',
          source: 'isolated-route',
          paint: {
            'line-color': '#ffffff',
            'line-width': 7,
            'line-opacity': 0.9,
          },
          layout: {
            'line-cap': 'round',
            'line-join': 'round',
          },
        });

        map.addLayer({
          id: 'isolated-route-line',
          type: 'line',
          source: 'isolated-route',
          paint: {
            'line-color': '#1959ee',
            'line-width': 4,
          },
          layout: {
            'line-cap': 'round',
            'line-join': 'round',
          },
        });
      }

      const stopFeatures = (route?.allStops || [])
        .filter((s) => Number.isFinite(s.lat) && Number.isFinite(s.lon))
        .map((s) => ({
          type: 'Feature' as const,
          properties: {
            name: s.name || '',
            passed: Boolean(s.isPassed),
            isNext: Boolean(s.isNext),
          },
          geometry: {
            type: 'Point' as const,
            coordinates: [s.lon, s.lat],
          },
        }));

      if (stopFeatures.length > 0) {
        map.addSource('isolated-stops', {
          type: 'geojson',
          data: {
            type: 'FeatureCollection',
            features: stopFeatures,
          },
        });

        map.addLayer({
          id: 'isolated-stops-dots',
          type: 'circle',
          source: 'isolated-stops',
          paint: {
            'circle-radius': ['case', ['get', 'isNext'], 6, 4.5],
            'circle-color': '#ffffff',
            'circle-stroke-width': 2.5,
            'circle-stroke-color': ['case', ['get', 'passed'], '#8a909e', '#1959ee'],
          },
        });

        map.addLayer({
          id: 'isolated-stops-labels',
          type: 'symbol',
          source: 'isolated-stops',
          layout: {
            'text-field': ['get', 'name'],
            'text-size': 11,
            'text-offset': [0.75, 0],
            'text-anchor': 'left',
            'text-allow-overlap': false,
            'text-optional': true,
            'text-padding': 4,
          },
          paint: {
            'text-color': ['case', ['get', 'passed'], '#64748b', '#111111'],
            'text-halo-color': '#ffffff',
            'text-halo-width': 2,
          },
        });
      }

      // Isolated single train live marker
      map.addSource('isolated-vehicle', {
        type: 'geojson',
        data: {
          type: 'Feature',
          properties: { label: vehicle.line || vehicle.callsign || '' },
          geometry: {
            type: 'Point',
            coordinates: [vehicle.lon, vehicle.lat],
          },
        },
      });

      map.addLayer({
        id: 'isolated-vehicle-halo',
        type: 'circle',
        source: 'isolated-vehicle',
        paint: {
          'circle-radius': 16,
          'circle-color': '#1959ee',
          'circle-opacity': 0.24,
        },
      });

      map.addLayer({
        id: 'isolated-vehicle-dot',
        type: 'circle',
        source: 'isolated-vehicle',
        paint: {
          'circle-radius': 8.5,
          'circle-color': '#1959ee',
          'circle-stroke-width': 3,
          'circle-stroke-color': '#ffffff',
        },
      });

      // Fit bounds around route + vehicle
      const bounds = new maplibregl.LngLatBounds([vehicle.lon, vehicle.lat], [vehicle.lon, vehicle.lat]);
      for (const coord of shapeCoords) {
        bounds.extend(coord);
      }
      if (!bounds.isEmpty() && (shapeCoords.length > 1 || stopFeatures.length > 1)) {
        map.fitBounds(bounds, { padding: 44, maxZoom: 12, duration: 400 });
      }
    });

    return () => {
      map.remove();
    };
  }, [vehicle.id, vehicle.lat, vehicle.lon, route]);

  const mapUrl = `/map?vehicle=${encodeURIComponent(vehicle.id)}&lat=${vehicle.lat}&lon=${vehicle.lon}`;
  const delayMin =
    typeof route?.delaySec === 'number' && Number.isFinite(route.delaySec)
      ? Math.round(route.delaySec / 60)
      : null;

  return (
    <div className="flex flex-col overflow-hidden rounded-[14px] border border-[#d6dae2] bg-white">
      <div className="flex items-center justify-between gap-2 border-b border-[#e8e8e8] bg-[#f8fafc] px-3.5 py-2.5">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-[#16a34a] animate-pulse" />
          <span className="truncate text-[13px] font-bold text-[#111111]">
            {vehicle.line || vehicle.callsign}
          </span>
          {typeof vehicle.speedKmh === 'number' && vehicle.speedKmh > 0 && (
            <span className="inline-flex items-center gap-1 rounded-md bg-[#eff5ff] px-2 py-0.5 text-[11px] font-bold text-[#1959ee] tabular-nums">
              <Navigation size={11} />
              {Math.round(vehicle.speedKmh)} km/h
            </span>
          )}
          {delayMin !== null && delayMin !== 0 && (
            <span
              className={`text-[12px] font-extrabold tabular-nums ${
                delayMin > 0 ? 'text-[#dc2626]' : 'text-[#1959ee]'
              }`}
            >
              {delayMin > 0 ? `+${delayMin}'` : `${delayMin}'`}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onOpenMap(mapUrl);
          }}
          className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[#121212] px-2.5 py-1 text-[12px] font-semibold text-white hover:bg-[#1959ee] transition-colors cursor-pointer"
        >
          <span>Mappa</span>
          <ArrowUpRight size={13} />
        </button>
      </div>
      <div ref={containerRef} className="h-[300px] sm:h-[360px] w-full" />
    </div>
  );
}
