import { useEffect, useRef, useState } from 'react';
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import type { SiblingStopInfo, StopLineShape, VehicleType } from '../../types';
import {
  ensureMultiModeStopSprite,
  ensureOperatorSprite,
  ensureStaticMapSprites,
} from '../../utils/vehicleIcons';
import {
  buildVehicle3dFeatures,
  supports3dExtrusionModel,
} from '../../utils/vehicle3dGeometry';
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
    vehicleTypes?: VehicleType[];
    feedId?: string;
  } | null;
  siblingStops: SiblingStopInfo[];
  activeStopFilterId: string; // 'ALL' or specific stopId
  onSelectPlatform: (stopId: string) => void;
  lineShapes: StopLineShape[];
  vehicles: LiveApproachingVehicle[];
  highlightedVehicleId: string | null;
  focusVehicleTs?: number;
}

const ROUTES_SOURCE_ID = 'sched-routes-src';
const ROUTES_LAYER_ID = 'sched-routes-layer';
const STOPS_SOURCE_ID = 'sched-stops-src';
const STOPS_ICONS_LAYER_ID = 'sched-stops-icons';
const STOPS_LABELS_LAYER_ID = 'sched-stops-labels';
const MODELS_3D_SOURCE_ID = 'sched-vehicles-3d-src';
const MODELS_3D_LAYER_ID = 'sched-vehicles-3d-layer';
const CONES_SOURCE_ID = 'sched-vehicles-cones-src';
const CONES_LAYER_ID = 'sched-vehicles-cones-layer';
const VEHICLES_SOURCE_ID = 'sched-vehicles-src';
const VEHICLES_BADGE_CIRCLES_ID = 'sched-vehicles-badge-circles';
const VEHICLES_BADGE_TEXTS_ID = 'sched-vehicles-badge-texts';
const VEHICLES_OP_CIRCLES_ID = 'sched-vehicles-op-circles';
const VEHICLES_OP_LABELS_ID = 'sched-vehicles-op-labels';

const SHAPE_COLORS = ['#1959ee', '#008065', '#d97706', '#754ccf', '#c52840', '#0284c7'];

const FALLBACK_TYPE_COLORS: Record<string, string> = {
  bus: '#2563EB',
  tram: '#D97706',
  metro: '#E30613',
  train: '#008065',
  ship: '#0284C7',
  aircraft: '#0EA5E9',
};

function getContrastTextColor(hex: string): string {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return '#FFFFFF';
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  const yiq = (r * 299 + g * 587 + b * 114) / 1000;
  return yiq >= 155 ? '#111111' : '#FFFFFF';
}

function resolveStopIconId(
  map: maplibregl.Map,
  vehicleType: VehicleType | undefined,
  vehicleTypes: VehicleType[] | undefined,
  lat: number,
  lon: number,
): string {
  const validMulti = (vehicleTypes || []).filter(
    (t) => t in { aircraft: 1, train: 1, tram: 1, metro: 1, bus: 1, ship: 1 },
  );
  if (validMulti.length >= 2) {
    return ensureMultiModeStopSprite(map, validMulti);
  }
  const valid = vehicleType && vehicleType in { aircraft: 1, train: 1, tram: 1, metro: 1, bus: 1, ship: 1 };
  const isItalianMetro =
    vehicleType === 'metro' && lat >= 36.4 && lat <= 47.2 && lon >= 6.5 && lon <= 18.8;
  if (isItalianMetro) return 'stop:metro_it';
  return `stop:${valid ? vehicleType : 'bus'}`;
}

function cleanBadgeLine(raw?: string, vType?: VehicleType, source?: string): string {
  const trimmed = (raw || '').trim();
  if (vType === 'metro') {
    if (!trimmed || /^metro$/i.test(trimmed)) {
      if ((source || '').toLowerCase().includes('torino') || (source || '').toLowerCase().includes('gtt')) {
        return 'M1';
      }
      return 'M';
    }
    const mMatch = trimmed.match(/\b(M\d+[A-Z]?)\b/i);
    if (mMatch) return mMatch[1].toUpperCase();
  }
  if (!trimmed) {
    if (vType === 'tram') return 'T';
    if (vType === 'train') return 'R';
    return 'B';
  }
  const noPrefix = trimmed.replace(/^(linea|line|bus|tram)\s+/i, '').trim();
  return noPrefix.slice(0, 5);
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
  focusVehicleTs,
}: SchedulesMapProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const onSelectRef = useRef(onSelectPlatform);
  onSelectRef.current = onSelectPlatform;
  const [is3d, setIs3d] = useState(false);

  // Initialize MapLibre once with full-map sprites
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = new maplibregl.Map({
      container: containerRef.current,
      style: 'https://tiles.openfreemap.org/styles/liberty',
      center: [center.lon, center.lat],
      zoom: selectedStop ? 15.2 : 13.0,
      pitch: 0,
      attributionControl: false,
    });

    map.addControl(new maplibregl.NavigationControl({ showCompass: true }), 'top-right');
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

  // Toggle 3D pitch cleanly
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    map.easeTo({
      pitch: is3d ? 54 : 0,
      bearing: is3d ? -12 : 0,
      duration: 550,
    });
  }, [is3d]);

  // Recenter when city or selected stop changes
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (selectedStop) {
      map.flyTo({
        center: [selectedStop.lon, selectedStop.lat],
        zoom: Math.max(map.getZoom(), is3d ? 16 : 15.2),
        duration: 650,
      });
    } else {
      map.flyTo({
        center: [center.lon, center.lat],
        zoom: 13.0,
        duration: 650,
      });
    }
  }, [center.lat, center.lon, selectedStop?.stopId, selectedStop?.lat, selectedStop?.lon, is3d]);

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

    const data = { type: 'FeatureCollection' as const, features };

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
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': ['get', 'color'],
          'line-width': 3.5,
          'line-opacity': 0.55,
        },
      });
    };

    if (map.isStyleLoaded()) apply();
    else map.once('load', apply);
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
            iconId: resolveStopIconId(
              map,
              primaryType,
              selectedStop.vehicleTypes,
              selectedStop.lat,
              selectedStop.lon,
            ),
            iconScale: isPrimaryActive ? 1.18 : 0.96,
            label: selectedStop.stopCode || selectedStop.stopName,
            sortKey: isPrimaryActive ? 1 : 2,
          },
          geometry: { type: 'Point', coordinates: [selectedStop.lon, selectedStop.lat] },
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
              iconId: resolveStopIconId(map, primaryType, undefined, sib.lat, sib.lon),
              iconScale: isActive ? 1.18 : 0.96,
              label: shortLabel,
              sortKey: isActive ? 1 : 3,
            },
            geometry: { type: 'Point', coordinates: [sib.lon, sib.lat] },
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
        if (typeof stopId === 'string' && stopId) onSelectRef.current(stopId);
      });
      map.on('mouseenter', STOPS_ICONS_LAYER_ID, () => {
        map.getCanvas().style.cursor = 'pointer';
      });
      map.on('mouseleave', STOPS_ICONS_LAYER_ID, () => {
        map.getCanvas().style.cursor = '';
      });
    };

    if (map.isStyleLoaded()) apply();
    else map.once('load', apply);
  }, [selectedStop, siblingStops, activeStopFilterId]);

  // Render live vehicles using the EXACT same MapLibre layers as /map (VehicleLayer.tsx):
  // - 3D fill-extrusion models (when 3D active)
  // - Heading cones (`cone:*`)
  // - Native vector circle + centered SDF line number (`badge`) for bus/tram/metro
  // - Operator medallion (`op:*`) + train number label for rail/FlixBus/ship
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const apply = () => {
      ensureStaticMapSprites(map);
      const validVehicles = vehicles.filter((v) => Number.isFinite(v.lat) && Number.isFinite(v.lon));

      const extrusions: GeoJSON.Feature[] = [];
      const coneFeatures: GeoJSON.Feature[] = [];
      const vehFeatures: GeoJSON.Feature[] = [];

      for (const v of validVehicles) {
        const vt: VehicleType = v.vehicleType || 'bus';
        const isHi = highlightedVehicleId === v.id;
        const op = resolveOperatorLogo({
          vehicleType: vt,
          operator: v.operator,
          line: v.line,
          source: v.source,
        });

        const badgeColor =
          vt === 'metro'
            ? '#E30613'
            : op?.roadmapColor || FALLBACK_TYPE_COLORS[vt] || '#2563EB';
        const badgeFgColor =
          vt === 'metro' ? '#FFFFFF' : op?.roadmapTextColor || getContrastTextColor(badgeColor);

        if (is3d && supports3dExtrusionModel(vt)) {
          extrusions.push(
            ...buildVehicle3dFeatures({
              id: v.id,
              type: vt,
              lat: v.lat,
              lon: v.lon,
              heading: v.heading ?? 0,
              isSelected: isHi,
              isHovered: false,
              mainColor: op?.mainColor || badgeColor,
              crownColor: op?.crownColor,
            }),
          );
        }

        if (typeof v.heading === 'number' && Number.isFinite(v.heading)) {
          const coneType = vt in { train: 1, tram: 1, metro: 1, bus: 1, ship: 1 } ? vt : 'bus';
          coneFeatures.push({
            type: 'Feature',
            properties: {
              coneId: `cone:${coneType}`,
              coneScale: isHi ? 0.92 : 0.72,
              heading: v.heading,
            },
            geometry: { type: 'Point', coordinates: [v.lon, v.lat] },
          });
        }

        // Exact VehicleLayer rule: rail / FlixBus / ship with operator logo -> medallion (`circle`),
        // urban bus / tram / metro -> native vector circle with number inside (`badge`)!
        const useOpMedallion = Boolean(op && (op.isRailOrCoach || vt === 'train' || vt === 'ship'));
        const mode = useOpMedallion ? 'circle' : 'badge';
        const spriteId = useOpMedallion && op ? ensureOperatorSprite(map, op.key) : '';
        const badgeText = cleanBadgeLine(v.line, vt, v.source);
        const badgeRadius = isHi ? 12.8 : 10.2;
        const badgeTextSize = badgeText.length >= 4 ? (isHi ? 8.5 : 7.5) : isHi ? 10.0 : 8.8;

        vehFeatures.push({
          type: 'Feature',
          properties: {
            id: v.id,
            mode,
            color: badgeColor,
            badgeRadius,
            badgeText,
            badgeTextSize,
            badgeFgColor,
            spriteId,
            iconScale: isHi ? 0.92 : 0.72,
            opLabel: useOpMedallion ? (v.line || op?.shortCode || '') : '',
            isSelected: isHi ? 1 : 0,
            priority: isHi ? 100 : 10,
          },
          geometry: { type: 'Point', coordinates: [v.lon, v.lat] },
        });
      }

      // 1. 3D Models
      const extData: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: extrusions };
      const existing3d = map.getSource(MODELS_3D_SOURCE_ID) as maplibregl.GeoJSONSource | undefined;
      if (existing3d) existing3d.setData(extData);
      else {
        map.addSource(MODELS_3D_SOURCE_ID, { type: 'geojson', data: extData, maxzoom: 14, buffer: 32 });
        map.addLayer({
          id: MODELS_3D_LAYER_ID,
          type: 'fill-extrusion',
          source: MODELS_3D_SOURCE_ID,
          paint: {
            'fill-extrusion-color': ['get', 'color'],
            'fill-extrusion-height': ['get', 'height'],
            'fill-extrusion-base': ['get', 'baseHeight'],
            'fill-extrusion-opacity': 0.94,
          },
        });
      }

      // 2. Heading Cones
      const coneData: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: coneFeatures };
      const existingCones = map.getSource(CONES_SOURCE_ID) as maplibregl.GeoJSONSource | undefined;
      if (existingCones) existingCones.setData(coneData);
      else {
        map.addSource(CONES_SOURCE_ID, { type: 'geojson', data: coneData, maxzoom: 14, buffer: 32 });
        map.addLayer({
          id: CONES_LAYER_ID,
          type: 'symbol',
          source: CONES_SOURCE_ID,
          layout: {
            'icon-image': ['get', 'coneId'],
            'icon-size': ['get', 'coneScale'],
            'icon-rotate': ['get', 'heading'],
            'icon-rotation-alignment': 'map',
            'icon-pitch-alignment': 'map',
            'icon-allow-overlap': true,
            'icon-ignore-placement': true,
          },
        });
      }

      // 3. Vehicles (native circles + SDF text + operator medallions)
      const vehData: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: vehFeatures };
      const existingVeh = map.getSource(VEHICLES_SOURCE_ID) as maplibregl.GeoJSONSource | undefined;
      if (existingVeh) {
        existingVeh.setData(vehData);
        return;
      }

      map.addSource(VEHICLES_SOURCE_ID, { type: 'geojson', data: vehData, maxzoom: 14, buffer: 32 });
      map.addLayer({
        id: VEHICLES_BADGE_CIRCLES_ID,
        type: 'circle',
        source: VEHICLES_SOURCE_ID,
        filter: ['==', ['get', 'mode'], 'badge'],
        layout: { 'circle-sort-key': ['get', 'priority'] },
        paint: {
          'circle-radius': ['get', 'badgeRadius'],
          'circle-color': ['get', 'color'],
          'circle-stroke-color': ['case', ['==', ['get', 'isSelected'], 1], '#FFFFFF', '#18181B'],
          'circle-stroke-width': ['case', ['==', ['get', 'isSelected'], 1], 2.5, 1.35],
        },
      });
      map.addLayer({
        id: VEHICLES_BADGE_TEXTS_ID,
        type: 'symbol',
        source: VEHICLES_SOURCE_ID,
        filter: ['==', ['get', 'mode'], 'badge'],
        layout: {
          'text-field': ['get', 'badgeText'],
          'text-font': ['Noto Sans Bold'],
          'text-size': ['get', 'badgeTextSize'],
          'text-allow-overlap': true,
          'text-ignore-placement': true,
          'symbol-sort-key': ['get', 'priority'],
        },
        paint: {
          'text-color': ['get', 'badgeFgColor'],
        },
      });
      map.addLayer({
        id: VEHICLES_OP_CIRCLES_ID,
        type: 'symbol',
        source: VEHICLES_SOURCE_ID,
        filter: ['==', ['get', 'mode'], 'circle'],
        layout: {
          'icon-image': ['get', 'spriteId'],
          'icon-size': ['get', 'iconScale'],
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
          'symbol-sort-key': ['get', 'priority'],
        },
      });
      map.addLayer({
        id: VEHICLES_OP_LABELS_ID,
        type: 'symbol',
        source: VEHICLES_SOURCE_ID,
        filter: [
          'all',
          ['==', ['get', 'mode'], 'circle'],
          ['==', ['get', 'isSelected'], 1],
          ['!=', ['get', 'opLabel'], ''],
        ],
        layout: {
          'text-field': ['get', 'opLabel'],
          'text-font': ['Noto Sans Bold'],
          'text-size': 10,
          'text-offset': [0, 1.75],
          'text-anchor': 'top',
          'text-allow-overlap': false,
          'text-optional': true,
        },
        paint: {
          'text-color': '#111111',
          'text-halo-color': 'rgba(255,255,255,0.96)',
          'text-halo-width': 2,
        },
      });
    };

    if (map.isStyleLoaded()) apply();
    else map.once('load', apply);
  }, [vehicles, highlightedVehicleId, is3d]);

  // Smoothly fly to highlighted vehicle whenever clicked on the left
  useEffect(() => {
    if (!highlightedVehicleId || !mapRef.current) return;
    const found = vehicles.find((v) => v.id === highlightedVehicleId);
    if (!found) return;
    mapRef.current.flyTo({
      center: [found.lon, found.lat],
      zoom: Math.max(mapRef.current.getZoom(), is3d ? 16 : 15),
      duration: 550,
    });
  }, [highlightedVehicleId, focusVehicleTs, vehicles, is3d]);

  return (
    <div className="sched-map-frame">
      <div ref={containerRef} style={{ width: '100%', height: '100%' }} />
      <button
        type="button"
        onClick={() => setIs3d((v) => !v)}
        aria-pressed={is3d}
        className={`absolute left-3 top-3 z-10 inline-flex h-9 items-center gap-1.5 rounded-lg border px-3 text-[12.5px] font-bold shadow-sm transition-colors cursor-pointer ${
          is3d
            ? 'border-[#1959ee] bg-[#1959ee] text-white'
            : 'border-[#d6dae2] bg-white/95 text-[#111111] hover:border-[#1959ee] hover:text-[#1959ee]'
        }`}
      >
        {is3d ? '3D attivo' : 'Vista 3D'}
      </button>
      <div className="sched-map-legend" aria-hidden="true">
        <span className="sched-legend-item">
          <span className="sched-legend-dot" style={{ background: '#1959ee' }} />
          Fermata / banchina
        </span>
        <span className="sched-legend-item">
          <span className="sched-legend-dot" style={{ background: '#34d399' }} />
          Mezzi live ({vehicles.length})
        </span>
      </div>
    </div>
  );
}
