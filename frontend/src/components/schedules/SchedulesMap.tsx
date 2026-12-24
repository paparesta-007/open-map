import { useEffect, useRef } from 'react';
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import type { SiblingStopInfo, StopLineShape, VehicleType } from '../../types';
import {
  ensureNumberedCircleSprite,
  ensureOperatorSprite,
  ensureStaticMapSprites,
} from '../../utils/vehicleIcons';
import { resolveOperatorLogo } from '../../../../shared/utils/operatorLogos';

export interface LiveApproachingVehicle {
  id: string;
  lat: number;
  lon: number;
  line?: string;
  speedKmh?: number;
  heading?: number;
  vehicleType?: VehicleType;
  operator?: string;
  source?: string;
}

interface SchedulesMapProps {
  center: { lat: number; lon: number };
  selectedStop: {
    stopId: string;
    stopName: string;
    lat: number;
    lon: number;
    stopCode?: string;
    vehicleType?: VehicleType;
    feedId?: string;
  } | null;
  siblingStops: SiblingStopInfo[];
  activeStopFilterId: string; // 'ALL' or specific stopId
  onSelectPlatform: (stopId: string) => void;
  lineShapes: StopLineShape[];
  vehicles: LiveApproachingVehicle[];
  highlightedVehicleId: string | null;
}

const ROUTES_SOURCE_ID = 'sched-routes-src';
const ROUTES_LAYER_ID = 'sched-routes-layer';
const STOPS_SOURCE_ID = 'sched-stops-src';
const STOPS_ICONS_LAYER_ID = 'sched-stops-icons';
const STOPS_LABELS_LAYER_ID = 'sched-stops-labels';
const VEHICLES_SOURCE_ID = 'sched-vehicles-src';
const VEHICLES_ICONS_LAYER_ID = 'sched-vehicles-icons';
const VEHICLES_LABELS_LAYER_ID = 'sched-vehicles-labels';

const SHAPE_COLORS = ['#1959ee', '#008065', '#d97706', '#754ccf', '#c52840', '#0284c7'];

function resolveStopIconId(
  vehicleType: VehicleType | undefined,
  lat: number,
  lon: number,
): string {
  const valid = vehicleType && vehicleType in { aircraft: 1, train: 1, tram: 1, metro: 1, bus: 1, ship: 1 };
  const isItalianMetro =
    vehicleType === 'metro' && lat >= 36.4 && lat <= 47.2 && lon >= 6.5 && lon <= 18.8;
  if (isItalianMetro) return 'stop:metro_it';
  return `stop:${valid ? vehicleType : 'bus'}`;
}

function resolveVehicleSpriteId(
  map: maplibregl.Map,
  v: LiveApproachingVehicle,
): string {
  const vType = v.vehicleType || 'bus';
  const op = resolveOperatorLogo({
    vehicleType: vType,
    operator: v.operator,
    line: v.line,
    source: v.source,
  });
  if (op && (vType === 'train' || vType === 'metro' || vType === 'ship' || op.key === 'flixbus' || op.key === 'italo' || op.key === 'frecciarossa')) {
    return ensureOperatorSprite(map, op.key);
  }
  if ((vType === 'bus' || vType === 'tram' || vType === 'metro') && v.line) {
    const clean = v.line.trim().slice(0, 5);
    if (clean) {
      return ensureNumberedCircleSprite(map, vType, clean, op?.roadmapColor, op?.roadmapTextColor);
    }
  }
  if (op) {
    return ensureOperatorSprite(map, op.key);
  }
  return `veh:${vType in { train: 1, tram: 1, metro: 1, bus: 1, ship: 1, aircraft: 1 } ? vType : 'bus'}`;
}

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
  const onSelectRef = useRef(onSelectPlatform);
  onSelectRef.current = onSelectPlatform;

  // Initialize MapLibre once with full-map sprites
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
    map.on('load', () => {
      ensureStaticMapSprites(map);
    });
    mapRef.current = map;

    return () => {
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

  // Render selected stop & clickable sibling platforms using exact full-map StopLayer sprites
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const apply = () => {
      ensureStaticMapSprites(map);
      const features: Array<{
        type: 'Feature';
        properties: {
          stopId: string;
          iconId: string;
          iconScale: number;
          label: string;
          sortKey: number;
        };
        geometry: { type: 'Point'; coordinates: [number, number] };
      }> = [];

      if (selectedStop) {
        const seen = new Set<string>();
        const isPrimaryActive =
          activeStopFilterId === 'ALL' || activeStopFilterId === selectedStop.stopId;
        const primaryType = selectedStop.vehicleType || 'bus';
        seen.add(selectedStop.stopId);
        features.push({
          type: 'Feature',
          properties: {
            stopId: selectedStop.stopId,
            iconId: resolveStopIconId(primaryType, selectedStop.lat, selectedStop.lon),
            iconScale: isPrimaryActive ? 1.18 : 0.96,
            label: selectedStop.stopCode || selectedStop.stopName,
            sortKey: isPrimaryActive ? 1 : 2,
          },
          geometry: {
            type: 'Point',
            coordinates: [selectedStop.lon, selectedStop.lat],
          },
        });

        for (const sib of siblingStops) {
          if (seen.has(sib.stopId)) continue;
          if (!Number.isFinite(sib.lat) || !Number.isFinite(sib.lon)) continue;
          seen.add(sib.stopId);
          const isActive = activeStopFilterId === sib.stopId;
          const shortLabel =
            sib.stopCode ||
            sib.directionLabel ||
            (sib.headsigns[0] ? sib.headsigns[0].slice(0, 14) : sib.stopName);
          features.push({
            type: 'Feature',
            properties: {
              stopId: sib.stopId,
              iconId: resolveStopIconId(primaryType, sib.lat, sib.lon),
              iconScale: isActive ? 1.18 : 0.96,
              label: shortLabel,
              sortKey: isActive ? 1 : 3,
            },
            geometry: {
              type: 'Point',
              coordinates: [sib.lon, sib.lat],
            },
          });
        }
      }

      const data = { type: 'FeatureCollection' as const, features };
      const existing = map.getSource(STOPS_SOURCE_ID) as maplibregl.GeoJSONSource | undefined;
      if (existing) {
        existing.setData(data);
        return;
      }

      map.addSource(STOPS_SOURCE_ID, { type: 'geojson', data });
      map.addLayer({
        id: STOPS_ICONS_LAYER_ID,
        type: 'symbol',
        source: STOPS_SOURCE_ID,
        layout: {
          'icon-image': ['get', 'iconId'],
          'icon-anchor': 'center',
          'icon-size': [
            'interpolate',
            ['linear'],
            ['zoom'],
            10.5,
            ['*', 0.625, ['get', 'iconScale']],
            13.5,
            ['*', 0.6875, ['get', 'iconScale']],
            15.5,
            ['*', 0.78, ['get', 'iconScale']],
          ],
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
          'symbol-sort-key': ['get', 'sortKey'],
        },
      });
      map.addLayer({
        id: STOPS_LABELS_LAYER_ID,
        type: 'symbol',
        source: STOPS_SOURCE_ID,
        layout: {
          'text-field': ['get', 'label'],
          'text-font': ['Noto Sans Bold'],
          'text-size': 10.5,
          'text-offset': [0, 1.55],
          'text-anchor': 'top',
          'text-max-width': 10,
          'text-allow-overlap': false,
          'text-optional': true,
          'symbol-sort-key': ['get', 'sortKey'],
        },
        paint: {
          'text-color': '#171717',
          'text-halo-color': 'rgba(255,255,255,0.95)',
          'text-halo-width': 2.0,
          'text-halo-blur': 0.3,
        },
      });

      map.on('click', STOPS_ICONS_LAYER_ID, (e) => {
        const stopId = e.features?.[0]?.properties?.stopId;
        if (typeof stopId === 'string' && stopId) {
          onSelectRef.current(stopId);
        }
      });
      map.on('mouseenter', STOPS_ICONS_LAYER_ID, () => {
        map.getCanvas().style.cursor = 'pointer';
      });
      map.on('mouseleave', STOPS_ICONS_LAYER_ID, () => {
        map.getCanvas().style.cursor = '';
      });
    };

    if (map.isStyleLoaded()) {
      apply();
    } else {
      map.once('load', apply);
    }
  }, [selectedStop, siblingStops, activeStopFilterId]);

  // Render live approaching vehicles using exact full-map operator/numbered-circle sprites
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const apply = () => {
      ensureStaticMapSprites(map);
      const features = vehicles
        .filter((v) => Number.isFinite(v.lat) && Number.isFinite(v.lon))
        .map((v) => {
          const isHi = highlightedVehicleId === v.id;
          const iconId = resolveVehicleSpriteId(map, v);
          const label = v.line
            ? v.speedKmh
              ? `${v.line} · ${v.speedKmh} km/h`
              : v.line
            : '';
          return {
            type: 'Feature' as const,
            properties: {
              id: v.id,
              iconId,
              iconScale: isHi ? 1.18 : 0.96,
              label,
              sortKey: isHi ? 1 : 2,
            },
            geometry: {
              type: 'Point' as const,
              coordinates: [v.lon, v.lat],
            },
          };
        });

      const data = { type: 'FeatureCollection' as const, features };
      const existing = map.getSource(VEHICLES_SOURCE_ID) as maplibregl.GeoJSONSource | undefined;
      if (existing) {
        existing.setData(data);
        return;
      }

      map.addSource(VEHICLES_SOURCE_ID, { type: 'geojson', data });
      map.addLayer({
        id: VEHICLES_ICONS_LAYER_ID,
        type: 'symbol',
        source: VEHICLES_SOURCE_ID,
        layout: {
          'icon-image': ['get', 'iconId'],
          'icon-anchor': 'center',
          'icon-size': ['*', 0.72, ['get', 'iconScale']],
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
          'symbol-sort-key': ['get', 'sortKey'],
        },
      });
      map.addLayer({
        id: VEHICLES_LABELS_LAYER_ID,
        type: 'symbol',
        source: VEHICLES_SOURCE_ID,
        filter: ['!=', ['get', 'label'], ''],
        layout: {
          'text-field': ['get', 'label'],
          'text-font': ['Noto Sans Bold'],
          'text-size': 10,
          'text-offset': [0, 1.75],
          'text-anchor': 'top',
          'text-allow-overlap': false,
          'text-optional': true,
        },
        paint: {
          'text-color': '#111111',
          'text-halo-color': 'rgba(255,255,255,0.95)',
          'text-halo-width': 2,
        },
      });
    };

    if (map.isStyleLoaded()) {
      apply();
    } else {
      map.once('load', apply);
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
