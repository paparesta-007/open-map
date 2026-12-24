import { useEffect, useRef } from 'react';
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import type { SiblingStopInfo, StopLineShape } from '../../types';

export interface LiveApproachingVehicle {
  id: string;
  lat: number;
  lon: number;
  line?: string;
  speedKmh?: number;
  heading?: number;
}

interface SchedulesMapProps {
  center: { lat: number; lon: number };
  selectedStop: { stopId: string; stopName: string; lat: number; lon: number; stopCode?: string } | null;
  siblingStops: SiblingStopInfo[];
  activeStopFilterId: string; // 'ALL' or specific stopId
  onSelectPlatform: (stopId: string) => void;
  lineShapes: StopLineShape[];
  vehicles: LiveApproachingVehicle[];
  highlightedVehicleId: string | null;
}

const ROUTES_SOURCE_ID = 'sched-routes-src';
const ROUTES_LAYER_ID = 'sched-routes-layer';

const SHAPE_COLORS = ['#1959ee', '#008065', '#d97706', '#754ccf', '#c52840', '#0284c7'];

export default function SchedulesMap({
  center,
  selectedStop,
  siblingStops,
  activeStopFilterId,
  onSelectPlatform,
  lineShapes,
  vehicles,
  highlightedVehicleId,
}: SchedulesMapProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const stopMarkersRef = useRef<maplibregl.Marker[]>([]);
  const vehMarkersRef = useRef<maplibregl.Marker[]>([]);
  const onSelectRef = useRef(onSelectPlatform);
  onSelectRef.current = onSelectPlatform;

  // Initialize MapLibre once
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = new maplibregl.Map({
      container: containerRef.current,
      style: 'https://tiles.openfreemap.org/styles/liberty',
      center: [center.lon, center.lat],
      zoom: selectedStop ? 15.2 : 12.5,
      attributionControl: false,
    });

    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
    mapRef.current = map;

    return () => {
      stopMarkersRef.current.forEach((m) => m.remove());
      stopMarkersRef.current = [];
      vehMarkersRef.current.forEach((m) => m.remove());
      vehMarkersRef.current = [];
      map.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Recenter when city or selected stop changes
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (selectedStop) {
      map.flyTo({
        center: [selectedStop.lon, selectedStop.lat],
        zoom: Math.max(map.getZoom(), 15.2),
        duration: 650,
      });
    } else {
      map.flyTo({
        center: [center.lon, center.lat],
        zoom: 12.5,
        duration: 650,
      });
    }
  }, [center.lat, center.lon, selectedStop?.stopId, selectedStop?.lat, selectedStop?.lon]);

  // Draw route polylines from lineShapes
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const features = lineShapes
      .filter((ls) => Array.isArray(ls.shape) && ls.shape.length >= 2)
      .slice(0, 8)
      .map((ls, idx) => ({
        type: 'Feature' as const,
        properties: {
          color: SHAPE_COLORS[idx % SHAPE_COLORS.length],
          line: ls.line,
        },
        geometry: {
          type: 'LineString' as const,
          coordinates: ls.shape.map(([lat, lon]) => [lon, lat]),
        },
      }));

    const data = {
      type: 'FeatureCollection' as const,
      features,
    };

    const apply = () => {
      const existing = map.getSource(ROUTES_SOURCE_ID) as maplibregl.GeoJSONSource | undefined;
      if (existing) {
        existing.setData(data);
        return;
      }
      map.addSource(ROUTES_SOURCE_ID, { type: 'geojson', data });
      map.addLayer({
        id: ROUTES_LAYER_ID,
        type: 'line',
        source: ROUTES_SOURCE_ID,
        layout: {
          'line-join': 'round',
          'line-cap': 'round',
        },
        paint: {
          'line-color': ['get', 'color'],
          'line-width': 3.5,
          'line-opacity': 0.55,
        },
      });
    };

    if (map.isStyleLoaded()) {
      apply();
    } else {
      map.once('load', apply);
    }
  }, [lineShapes]);

  // Render selected stop & clickable sibling platforms
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    stopMarkersRef.current.forEach((m) => m.remove());
    stopMarkersRef.current = [];

    if (!selectedStop) return;

    // Sibling / opposite platforms (clickable!)
    const seen = new Set<string>();
    const allPlatforms: Array<{
      stopId: string;
      lat: number;
      lon: number;
      label: string;
      title: string;
    }> = [];

    // Primary stop
    seen.add(selectedStop.stopId);
    allPlatforms.push({
      stopId: selectedStop.stopId,
      lat: selectedStop.lat,
      lon: selectedStop.lon,
      label: selectedStop.stopCode || 'A',
      title: selectedStop.stopName,
    });

    for (const sib of siblingStops) {
      if (seen.has(sib.stopId)) continue;
      if (!Number.isFinite(sib.lat) || !Number.isFinite(sib.lon)) continue;
      seen.add(sib.stopId);
      const shortDir = sib.stopCode || sib.directionLabel || (sib.headsigns[0] ? sib.headsigns[0].slice(0, 12) : 'Banchina');
      allPlatforms.push({
        stopId: sib.stopId,
        lat: sib.lat,
        lon: sib.lon,
        label: shortDir,
        title: `${sib.stopName}${sib.directionLabel ? ` · Dir. ${sib.directionLabel}` : sib.headsigns[0] ? ` · Dir. ${sib.headsigns[0]}` : ''}`,
      });
    }

    if (allPlatforms.length === 1) {
      const el = document.createElement('div');
      el.className = 'sched-stop-pin';
      el.title = selectedStop.stopName;
      stopMarkersRef.current.push(
        new maplibregl.Marker({ element: el, anchor: 'center' })
          .setLngLat([selectedStop.lon, selectedStop.lat])
          .addTo(map),
      );
      return;
    }

    for (const plat of allPlatforms) {
      const btn = document.createElement('button');
      btn.type = 'button';
      const isActive = activeStopFilterId === plat.stopId || (activeStopFilterId === 'ALL' && plat.stopId === selectedStop.stopId);
      btn.className = `sched-sibling-pin${isActive ? ' is-active' : ''}`;
      btn.textContent = plat.label;
      btn.title = plat.title;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        onSelectRef.current(plat.stopId);
      });
      stopMarkersRef.current.push(
        new maplibregl.Marker({ element: btn, anchor: 'center' })
          .setLngLat([plat.lon, plat.lat])
          .addTo(map),
      );
    }
  }, [selectedStop, siblingStops, activeStopFilterId]);

  // Render live approaching vehicles
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    vehMarkersRef.current.forEach((m) => m.remove());
    vehMarkersRef.current = [];

    for (const v of vehicles) {
      if (!Number.isFinite(v.lat) || !Number.isFinite(v.lon)) continue;
      const el = document.createElement('div');
      const isHi = highlightedVehicleId === v.id;
      el.className = `sched-veh-pin${isHi ? ' is-highlighted' : ''}`;

      const dot = document.createElement('span');
      dot.style.width = '7px';
      dot.style.height = '7px';
      dot.style.borderRadius = '999px';
      dot.style.background = isHi ? '#86efac' : '#34d399';
      el.appendChild(dot);

      const label = document.createElement('span');
      label.textContent = v.line
        ? v.speedKmh
          ? `${v.line} · ${v.speedKmh} km/h`
          : v.line
        : 'Live';
      el.appendChild(label);

      const marker = new maplibregl.Marker({ element: el, anchor: 'center' })
        .setLngLat([v.lon, v.lat])
        .addTo(map);
      vehMarkersRef.current.push(marker);
    }
  }, [vehicles, highlightedVehicleId]);

  // Pan slightly to highlighted vehicle
  useEffect(() => {
    if (!highlightedVehicleId || !mapRef.current) return;
    const found = vehicles.find((v) => v.id === highlightedVehicleId);
    if (!found) return;
    mapRef.current.flyTo({
      center: [found.lon, found.lat],
      zoom: Math.max(mapRef.current.getZoom(), 14),
      duration: 500,
    });
  }, [highlightedVehicleId, vehicles]);

  return (
    <div className="sched-map-frame">
      <div ref={containerRef} style={{ width: '100%', height: '100%' }} />
      <div className="sched-map-legend" aria-hidden="true">
        <span className="sched-legend-item">
          <span className="sched-legend-dot" style={{ background: '#1959ee' }} />
          Fermata / banchina
        </span>
        <span className="sched-legend-item">
          <span className="sched-legend-dot" style={{ background: '#34d399' }} />
          Mezzo live ({vehicles.length})
        </span>
      </div>
    </div>
  );
}
