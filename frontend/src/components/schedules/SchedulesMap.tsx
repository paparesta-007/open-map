import { useEffect, useRef, useState } from 'react';
import { runWhenMapReady } from '../../utils/mapReady';
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import type { MapStopPin, SiblingStopInfo, StopLineShape, VehicleType } from '../../types';
import { API_HTTP_BASE } from '../../hooks/useStopArrivals';
import {
  ensureOperatorSprite,
  ensureStaticMapSprites,
} from '../../utils/vehicleIcons';
import {
  buildVehicle3dFeatures,
  supports3dExtrusionModel,
} from '../../utils/vehicle3dGeometry';
import {
  cleanVehicleBadgeText,
  formatStopMapLabel,
  getContrastTextColor,
  resolveStopMarkerIconId,
  STOP_PIN_STYLE,
  VEHICLE_BADGE_STYLE,
} from '../../utils/mapMarkerTheme';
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
  onSelectMapStop: (pin: MapStopPin) => void;
  onSelectVehicle?: (info: { id: string; line?: string }) => void;
  onSelectLine?: (line: string) => void;
  onClearSelection?: () => void;
  onViewportChange?: (bbox: { minLat: number; maxLat: number; minLon: number; maxLon: number }) => void;
  lineShapes: StopLineShape[];
  vehicles: LiveApproachingVehicle[];
  highlightedVehicleId: string | null;
  focusVehicleTs?: number;
  hideStops?: boolean;
  fitLineKey?: string | null;
}

const ROUTES_SOURCE_ID = 'sched-routes-src';
const ROUTES_CASING_LAYER_ID = 'sched-routes-casing';
const ROUTES_LAYER_ID = 'sched-routes-layer';
const VIEWPORT_STOPS_SOURCE_ID = 'sched-viewport-stops-src';
const VIEWPORT_STOPS_ICONS_ID = 'sched-viewport-stops-icons';
const VIEWPORT_STOPS_LABELS_ID = 'sched-viewport-stops-labels';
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

function inferSiblingVehicleType(sib: SiblingStopInfo, fallback: VehicleType): VehicleType {
  const name = (sib.stopName || '').toUpperCase();
  const isTorino = (sib.feedId || '').toLowerCase().includes('torino');
  if (/\bMETRO\b|\bM[1-5]\b/.test(name)) return 'metro';
  if (/\bSTAZIONE\b|\bFS\b|\bRFI\b/.test(name)) return 'train';
  if (sib.lines?.some((l) => /^(M\d+|METRO)$/i.test(l.trim()))) return 'metro';
  if (isTorino && sib.lines?.some((l) => /^(3|4|7|9|10|13|15|16CD|16CS)$/i.test(l.trim()))) return 'tram';
  if (fallback === 'metro') return 'bus';
  return fallback;
}

function buildStopCodeNameLabel(code: string | undefined, name: string): string {
  const cleanName = formatStopMapLabel(name);
  const cleanCode = (code || '').trim();
  if (cleanCode && !cleanName.includes(cleanCode)) {
    return `${cleanCode} · ${cleanName}`;
  }
  return cleanName || cleanCode;
}

const SHAPE_COLORS = ['#1959ee', '#008065', '#d97706', '#754ccf', '#c52840', '#0284c7'];

export default function SchedulesMap({
  center,
  selectedStop,
  siblingStops,
  activeStopFilterId,
  onSelectPlatform,
  onSelectMapStop,
  onSelectVehicle,
  onSelectLine,
  onClearSelection,
  onViewportChange,
  lineShapes,
  vehicles,
  highlightedVehicleId,
  focusVehicleTs,
  hideStops = false,
  fitLineKey = null,
}: SchedulesMapProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const onSelectPlatformRef = useRef(onSelectPlatform);
  onSelectPlatformRef.current = onSelectPlatform;
  const onSelectMapStopRef = useRef(onSelectMapStop);
  onSelectMapStopRef.current = onSelectMapStop;
  const onSelectVehicleRef = useRef(onSelectVehicle);
  onSelectVehicleRef.current = onSelectVehicle;
  const onClearSelectionRef = useRef(onClearSelection);
  onClearSelectionRef.current = onClearSelection;
  const onViewportChangeRef = useRef(onViewportChange);
  onViewportChangeRef.current = onViewportChange;

  // Refs used by one-shot focus effects so live polling NEVER snaps the user's camera back
  const vehiclesRef = useRef(vehicles);
  vehiclesRef.current = vehicles;
  const is3dRef = useRef(false);
  const hideStopsRef = useRef(hideStops);
  hideStopsRef.current = hideStops;
  const lastFitLineKeyRef = useRef<string | null>(null);
  const viewportStopsByKeyRef = useRef<Map<string, MapStopPin>>(new Map());
  const stopsFetchAbortRef = useRef<AbortController | null>(null);
  const lastCityCenterRef = useRef<{ lat: number; lon: number } | null>(null);
  const lastSelectedStopIdRef = useRef<string | null>(null);

  const [is3d, setIs3d] = useState(false);
  is3dRef.current = is3d;

  // Initialize MapLibre once with full-map sprites + interactive viewport stops (identical to /map)
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = new maplibregl.Map({
      container: containerRef.current,
      style: 'https://tiles.openfreemap.org/styles/liberty',
      center: [center.lon, center.lat],
      zoom: selectedStop ? 15.2 : 14.2,
      pitch: 0,
      attributionControl: false,
    });

    map.addControl(new maplibregl.NavigationControl({ showCompass: true }), 'top-right');

    const loadViewportStops = () => {
      if (!map.isStyleLoaded()) return;
      const z = map.getZoom();
      if (z < STOP_PIN_STYLE.minZoomViewportStops) {
        const src = map.getSource(VIEWPORT_STOPS_SOURCE_ID) as maplibregl.GeoJSONSource | undefined;
        if (src) src.setData({ type: 'FeatureCollection', features: [] });
        return;
      }

      const b = map.getBounds();
      const sp = new URLSearchParams({
        minLat: b.getSouth().toFixed(5),
        maxLat: b.getNorth().toFixed(5),
        minLon: b.getWest().toFixed(5),
        maxLon: b.getEast().toFixed(5),
      });

      stopsFetchAbortRef.current?.abort();
      const ac = new AbortController();
      stopsFetchAbortRef.current = ac;

      fetch(`${API_HTTP_BASE}/api/stops/bbox?${sp.toString()}`, { signal: ac.signal })
        .then((r) => (r.ok ? (r.json() as Promise<{ stops?: MapStopPin[] }>) : Promise.reject()))
        .then((json) => {
          if (ac.signal.aborted) return;
          ensureStaticMapSprites(map);
          const pins = (json.stops || []).slice(0, 260);
          const lookup = new Map<string, MapStopPin>();
          const features = pins.map((s) => {
            const key = `${s.feedId}::${s.stopId}`;
            lookup.set(key, s);
            const iconId = resolveStopMarkerIconId(
              map,
              s.vehicleType,
              s.vehicleTypes,
              s.lat,
              s.lon,
            );
            return {
              type: 'Feature' as const,
              properties: {
                stopKey: key,
                iconId,
                iconScale: STOP_PIN_STYLE.defaultScale,
                label: z >= 15.0 ? formatStopMapLabel(s.stopName) : '',
              },
              geometry: { type: 'Point' as const, coordinates: [s.lon, s.lat] },
            };
          });
          viewportStopsByKeyRef.current = lookup;

          const data = { type: 'FeatureCollection' as const, features };
          const existing = map.getSource(VIEWPORT_STOPS_SOURCE_ID) as maplibregl.GeoJSONSource | undefined;
          if (existing) {
            existing.setData(data);
            return;
          }

          map.addSource(VIEWPORT_STOPS_SOURCE_ID, { type: 'geojson', data, maxzoom: 15, buffer: 32 });
          const beforeLayer = map.getLayer(STOPS_ICONS_LAYER_ID)
            ? STOPS_ICONS_LAYER_ID
            : map.getLayer(VEHICLES_BADGE_CIRCLES_ID)
              ? VEHICLES_BADGE_CIRCLES_ID
              : undefined;

          map.addLayer(
            {
              id: VIEWPORT_STOPS_ICONS_ID,
              type: 'symbol',
              source: VIEWPORT_STOPS_SOURCE_ID,
              minzoom: STOP_PIN_STYLE.minZoomViewportStops,
              layout: {
                visibility: hideStopsRef.current ? 'none' : 'visible',
                'icon-image': ['get', 'iconId'],
                'icon-anchor': 'center',
                'icon-size': [
                  'interpolate',
                  ['linear'],
                  ['zoom'],
                  10.5,
                  ['*', STOP_PIN_STYLE.iconSizeStops.z10_5, ['get', 'iconScale']],
                  13.5,
                  ['*', STOP_PIN_STYLE.iconSizeStops.z13_5, ['get', 'iconScale']],
                  15.5,
                  ['*', STOP_PIN_STYLE.iconSizeStops.z15_5, ['get', 'iconScale']],
                ],
                'icon-allow-overlap': true,
                'icon-ignore-placement': true,
                'icon-padding': 2,
              },
            },
            beforeLayer,
          );

          map.addLayer(
            {
              id: VIEWPORT_STOPS_LABELS_ID,
              type: 'symbol',
              source: VIEWPORT_STOPS_SOURCE_ID,
              minzoom: 15.0,
              filter: ['!=', ['get', 'label'], ''],
              layout: {
                visibility: hideStopsRef.current ? 'none' : 'visible',
                'text-field': ['get', 'label'],
                'text-font': STOP_PIN_STYLE.labelFont,
                'text-size': STOP_PIN_STYLE.labelSize,
                'text-offset': STOP_PIN_STYLE.labelOffset,
                'text-anchor': 'top',
                'text-max-width': STOP_PIN_STYLE.labelMaxWidth,
                'text-optional': true,
                'text-allow-overlap': false,
              },
              paint: {
                'text-color': STOP_PIN_STYLE.labelColor,
                'text-halo-color': STOP_PIN_STYLE.labelHaloColor,
                'text-halo-width': STOP_PIN_STYLE.labelHaloWidth,
                'text-halo-blur': STOP_PIN_STYLE.labelHaloBlur,
              },
            },
            beforeLayer,
          );

          map.on('mouseenter', VIEWPORT_STOPS_ICONS_ID, () => {
            map.getCanvas().style.cursor = 'pointer';
          });
          map.on('mouseleave', VIEWPORT_STOPS_ICONS_ID, () => {
            map.getCanvas().style.cursor = '';
          });
        })
        .catch(() => {
          // Ignore abort / transient error
        });
    };

    let moveTimer: number | null = null;
    const emitViewport = () => {
      const b = map.getBounds();
      onViewportChangeRef.current?.({
        minLat: b.getSouth(),
        maxLat: b.getNorth(),
        minLon: b.getWest(),
        maxLon: b.getEast(),
      });
    };
    const scheduleStops = () => {
      emitViewport();
      if (moveTimer !== null) window.clearTimeout(moveTimer);
      moveTimer = window.setTimeout(loadViewportStops, 240);
    };

    map.on('load', () => {
      ensureStaticMapSprites(map);
      // Hide non-essential shop/POI/business icons so stops & vehicles stand out cleanly
      try {
        for (const layer of map.getStyle()?.layers ?? []) {
          if (
            layer.type === 'symbol' &&
            /poi|shop|store|food|restaurant|cafe|retail|business|amenity|leisure|tourism/i.test(layer.id) &&
            !/transit|rail|station|bus|tram|metro|stop|subway/i.test(layer.id)
          ) {
            map.setLayoutProperty(layer.id, 'visibility', 'none');
          }
        }
      } catch {
        // ignore style mutation errors
      }
      emitViewport();
      loadViewportStops();
    });
    map.on('moveend', scheduleStops);
    // Single prioritized click handler: Vehicles -> Selected/Sibling Stops -> Viewport Stops -> Clear
    map.on('click', (e) => {
      const vehLayers = [VEHICLES_BADGE_CIRCLES_ID, VEHICLES_OP_CIRCLES_ID].filter((id) =>
        Boolean(map.getLayer(id)),
      );
      if (vehLayers.length > 0) {
        const vehHits = map.queryRenderedFeatures(e.point, { layers: vehLayers });
        if (vehHits.length > 0) {
          const props = vehHits[0].properties;
          const vid = typeof props?.id === 'string' ? props.id : '';
          const line =
            typeof props?.badgeText === 'string' && props.badgeText
              ? props.badgeText
              : typeof props?.opLabel === 'string' && props.opLabel
                ? props.opLabel
                : undefined;
          if (vid) {
            onSelectVehicleRef.current?.({ id: vid, line });
            return;
          }
        }
      }

      if (!hideStopsRef.current) {
        if (map.getLayer(STOPS_ICONS_LAYER_ID)) {
          const stopHits = map.queryRenderedFeatures(e.point, { layers: [STOPS_ICONS_LAYER_ID] });
          const stopId = stopHits[0]?.properties?.stopId;
          if (typeof stopId === 'string' && stopId) {
            onSelectPlatformRef.current(stopId);
            return;
          }
        }
        if (map.getLayer(VIEWPORT_STOPS_ICONS_ID)) {
          const vpHits = map.queryRenderedFeatures(e.point, { layers: [VIEWPORT_STOPS_ICONS_ID] });
          const key = vpHits[0]?.properties?.stopKey;
          if (typeof key === 'string') {
            const pin = viewportStopsByKeyRef.current.get(key);
            if (pin) {
              onSelectMapStopRef.current(pin);
              return;
            }
          }
        }
      }

      onClearSelectionRef.current?.();
    });
    mapRef.current = map;

    return () => {
      if (moveTimer !== null) window.clearTimeout(moveTimer);
      stopsFetchAbortRef.current?.abort();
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

  // Recenter ONLY when the user picks a different city or a different stop (never on 3D toggle or polling)
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (selectedStop) {
      if (lastSelectedStopIdRef.current !== selectedStop.stopId) {
        lastSelectedStopIdRef.current = selectedStop.stopId;
        map.flyTo({
          center: [selectedStop.lon, selectedStop.lat],
          zoom: Math.max(map.getZoom(), 15.2),
          duration: 600,
        });
      }
    } else {
      lastSelectedStopIdRef.current = null;
      const prev = lastCityCenterRef.current;
      if (!prev || prev.lat !== center.lat || prev.lon !== center.lon) {
        lastCityCenterRef.current = { lat: center.lat, lon: center.lon };
        map.flyTo({
          center: [center.lon, center.lat],
          zoom: 14.2,
          duration: 600,
        });
      }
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

    const data = { type: 'FeatureCollection' as const, features };

    // Fast path: if source already exists, push updated route geometry immediately without waiting for idle
    const existingNow = map.getSource(ROUTES_SOURCE_ID) as maplibregl.GeoJSONSource | undefined;
    if (existingNow) {
      existingNow.setData(data);
      if (map.getLayer(ROUTES_CASING_LAYER_ID)) {
        map.setLayoutProperty(ROUTES_CASING_LAYER_ID, 'visibility', 'visible');
      }
      if (map.getLayer(ROUTES_LAYER_ID)) {
        map.setLayoutProperty(ROUTES_LAYER_ID, 'visibility', 'visible');
      }
      return;
    }

    const apply = () => {
      const existing = map.getSource(ROUTES_SOURCE_ID) as maplibregl.GeoJSONSource | undefined;
      if (existing) {
        existing.setData(data);
        return;
      }
      map.addSource(ROUTES_SOURCE_ID, { type: 'geojson', data });
      const beforeLayer = map.getLayer(VIEWPORT_STOPS_ICONS_ID)
        ? VIEWPORT_STOPS_ICONS_ID
        : map.getLayer(STOPS_ICONS_LAYER_ID)
          ? STOPS_ICONS_LAYER_ID
          : map.getLayer(VEHICLES_BADGE_CIRCLES_ID)
            ? VEHICLES_BADGE_CIRCLES_ID
            : undefined;
      map.addLayer(
        {
          id: ROUTES_CASING_LAYER_ID,
          type: 'line',
          source: ROUTES_SOURCE_ID,
          layout: { visibility: 'visible', 'line-join': 'round', 'line-cap': 'round' },
          paint: {
            'line-color': '#ffffff',
            'line-width': 7.5,
            'line-opacity': 0.85,
          },
        },
        beforeLayer,
      );
      map.addLayer(
        {
          id: ROUTES_LAYER_ID,
          type: 'line',
          source: ROUTES_SOURCE_ID,
          layout: { visibility: 'visible', 'line-join': 'round', 'line-cap': 'round' },
          paint: {
            'line-color': ['get', 'color'],
            'line-width': 4.5,
            'line-opacity': 0.9,
          },
        },
        beforeLayer,
      );
    };

    runWhenMapReady(map, 'routes', apply);
  }, [lineShapes]);

  // Render selected stop & clickable sibling platforms using exact shared STOP_PIN_STYLE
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
          isSelected: number;
        };
        geometry: { type: 'Point'; coordinates: [number, number] };
      }> = [];

      if (selectedStop) {
        const seen = new Set<string>();
        const isAllMode = activeStopFilterId === 'ALL';
        const isPrimaryActive = isAllMode || activeStopFilterId === selectedStop.stopId;
        const primaryType = selectedStop.vehicleType || 'bus';
        seen.add(selectedStop.stopId);
        features.push({
          type: 'Feature',
          properties: {
            stopId: selectedStop.stopId,
            iconId: resolveStopMarkerIconId(
              map,
              primaryType,
              selectedStop.vehicleTypes,
              selectedStop.lat,
              selectedStop.lon,
            ),
            iconScale: isPrimaryActive ? 1.24 : 0.92,
            label: buildStopCodeNameLabel(selectedStop.stopCode, selectedStop.stopName),
            sortKey: isPrimaryActive ? 1 : 2,
            isSelected: isPrimaryActive ? 1 : 0,
          },
          geometry: { type: 'Point', coordinates: [selectedStop.lon, selectedStop.lat] },
        });

        for (const sib of siblingStops) {
          if (seen.has(sib.stopId)) continue;
          if (!Number.isFinite(sib.lat) || !Number.isFinite(sib.lon)) continue;
          seen.add(sib.stopId);
          const isActive = isAllMode || activeStopFilterId === sib.stopId;
          const sibType = inferSiblingVehicleType(sib, primaryType);
          features.push({
            type: 'Feature',
            properties: {
              stopId: sib.stopId,
              iconId: resolveStopMarkerIconId(map, sibType, undefined, sib.lat, sib.lon),
              iconScale: isActive ? 1.2 : 0.92,
              label: buildStopCodeNameLabel(sib.stopCode, sib.stopName),
              sortKey: isActive ? 1 : 3,
              isSelected: isActive ? 1 : 0,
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
          visibility: hideStopsRef.current ? 'none' : 'visible',
          'icon-image': ['get', 'iconId'],
          'icon-anchor': 'center',
          'icon-size': [
            'interpolate',
            ['linear'],
            ['zoom'],
            10.5,
            ['*', STOP_PIN_STYLE.iconSizeStops.z10_5, ['get', 'iconScale']],
            13.5,
            ['*', STOP_PIN_STYLE.iconSizeStops.z13_5, ['get', 'iconScale']],
            15.5,
            ['*', STOP_PIN_STYLE.iconSizeStops.z15_5, ['get', 'iconScale']],
          ],
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
          'symbol-sort-key': ['get', 'sortKey'],
        },
        paint: {
          'icon-opacity': ['case', ['==', ['get', 'isSelected'], 1], 1.0, 0.55],
        },
      });
      map.addLayer({
        id: STOPS_LABELS_LAYER_ID,
        type: 'symbol',
        source: STOPS_SOURCE_ID,
        layout: {
          visibility: hideStopsRef.current ? 'none' : 'visible',
          'text-field': ['get', 'label'],
          'text-font': STOP_PIN_STYLE.labelFont,
          'text-size': ['case', ['==', ['get', 'isSelected'], 1], 11.4, 10.0],
          'text-offset': [0, 1.7],
          'text-anchor': 'top',
          'text-max-width': 12,
          'text-allow-overlap': true,
          'text-ignore-placement': true,
          'symbol-sort-key': ['get', 'sortKey'],
        },
        paint: {
          'text-color': ['case', ['==', ['get', 'isSelected'], 1], '#0b1220', '#525866'],
          'text-halo-color': 'rgba(255,255,255,0.98)',
          'text-halo-width': ['case', ['==', ['get', 'isSelected'], 1], 2.8, 2.0],
          'text-halo-blur': 0.2,
        },
      });

      map.on('mouseenter', STOPS_ICONS_LAYER_ID, () => {
        map.getCanvas().style.cursor = 'pointer';
      });
      map.on('mouseleave', STOPS_ICONS_LAYER_ID, () => {
        map.getCanvas().style.cursor = '';
      });
    };

    runWhenMapReady(map, 'stops', apply);
  }, [selectedStop, siblingStops, activeStopFilterId]);

  // Render live vehicles using the exact shared VEHICLE_BADGE_STYLE (identical to /map)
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
            ? VEHICLE_BADGE_STYLE.fallbackColors.metro
            : op?.roadmapColor || VEHICLE_BADGE_STYLE.fallbackColors[vt] || '#2563EB';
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
              coneScale: isHi
                ? VEHICLE_BADGE_STYLE.coneScaleSelected
                : VEHICLE_BADGE_STYLE.coneScaleDefault,
              heading: v.heading,
            },
            geometry: { type: 'Point', coordinates: [v.lon, v.lat] },
          });
        }

        const useOpMedallion = Boolean(op && (op.isRailOrCoach || vt === 'train' || vt === 'ship'));
        const mode = useOpMedallion ? 'circle' : 'badge';
        const spriteId = useOpMedallion && op ? ensureOperatorSprite(map, op.key) : '';
        const badgeText = cleanVehicleBadgeText(v.line, vt, v.source);
        const badgeRadius = isHi
          ? VEHICLE_BADGE_STYLE.circleRadiusSelected
          : VEHICLE_BADGE_STYLE.circleRadiusDefault;
        const badgeTextSize =
          badgeText.length >= 4
            ? isHi
              ? VEHICLE_BADGE_STYLE.textSizeSelectedLong
              : VEHICLE_BADGE_STYLE.textSizeLong
            : isHi
              ? VEHICLE_BADGE_STYLE.textSizeSelectedShort
              : VEHICLE_BADGE_STYLE.textSizeShort;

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
            iconScale: isHi
              ? VEHICLE_BADGE_STYLE.opIconScaleSelected
              : VEHICLE_BADGE_STYLE.opIconScaleDefault,
            opLabel: useOpMedallion ? v.line || op?.shortCode || '' : '',
            isSelected: isHi ? 1 : 0,
            priority: isHi ? 100 : 10,
          },
          geometry: { type: 'Point', coordinates: [v.lon, v.lat] },
        });
      }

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
            'fill-extrusion-opacity': VEHICLE_BADGE_STYLE.extrusionOpacity,
          },
        });
      }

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
          'circle-stroke-color': [
            'case',
            ['==', ['get', 'isSelected'], 1],
            VEHICLE_BADGE_STYLE.circleSelectedStrokeColor,
            VEHICLE_BADGE_STYLE.circleStrokeColor,
          ],
          'circle-stroke-width': [
            'case',
            ['==', ['get', 'isSelected'], 1],
            VEHICLE_BADGE_STYLE.circleSelectedStrokeWidth,
            VEHICLE_BADGE_STYLE.circleStrokeWidth,
          ],
        },
      });
      map.addLayer({
        id: VEHICLES_BADGE_TEXTS_ID,
        type: 'symbol',
        source: VEHICLES_SOURCE_ID,
        filter: ['==', ['get', 'mode'], 'badge'],
        layout: {
          'text-field': ['get', 'badgeText'],
          'text-font': VEHICLE_BADGE_STYLE.textFont,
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
          'text-font': VEHICLE_BADGE_STYLE.textFont,
          'text-size': 10,
          'text-offset': [0, 1.75],
          'text-anchor': 'top',
          'text-allow-overlap': false,
          'text-optional': true,
        },
        paint: {
          'text-color': VEHICLE_BADGE_STYLE.labelColor,
          'text-halo-color': VEHICLE_BADGE_STYLE.labelHaloColor,
          'text-halo-width': VEHICLE_BADGE_STYLE.labelHaloWidth,
        },
      });

      map.on('mouseenter', VEHICLES_BADGE_CIRCLES_ID, () => {
        map.getCanvas().style.cursor = 'pointer';
      });
      map.on('mouseleave', VEHICLES_BADGE_CIRCLES_ID, () => {
        map.getCanvas().style.cursor = '';
      });
      map.on('mouseenter', VEHICLES_OP_CIRCLES_ID, () => {
        map.getCanvas().style.cursor = 'pointer';
      });
      map.on('mouseleave', VEHICLES_OP_CIRCLES_ID, () => {
        map.getCanvas().style.cursor = '';
      });
    };

    runWhenMapReady(map, 'vehicles', apply);
  }, [vehicles, highlightedVehicleId, is3d]);

  // Show/hide stop layers when isolating a line (so ONLY the route and its live vehicles show)
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const vis = hideStops ? 'none' : 'visible';
    runWhenMapReady(map, 'hideStops', () => {
      for (const id of [
        VIEWPORT_STOPS_ICONS_ID,
        STOPS_ICONS_LAYER_ID,
      ]) {
        if (map.getLayer(id)) {
          map.setLayoutProperty(id, 'visibility', vis);
        }
      }
    });
  }, [hideStops]);

  // One-shot fitBounds to the isolated line's route (or fallback to its vehicles)
  useEffect(() => {
    if (!fitLineKey) {
      lastFitLineKeyRef.current = null;
      return;
    }
    const map = mapRef.current;
    const hasShape = lineShapes.some((ls) => Array.isArray(ls.shape) && ls.shape.length >= 2);
    const fitToken = `${fitLineKey}:${hasShape ? 'shape' : 'veh'}`;
    if (!map || lastFitLineKeyRef.current === fitToken) return;

    const coords: Array<[number, number]> = [];
    for (const ls of lineShapes) {
      if (Array.isArray(ls.shape)) {
        for (const [lat, lon] of ls.shape) {
          if (Number.isFinite(lat) && Number.isFinite(lon)) coords.push([lon, lat]);
        }
      }
    }
    if (coords.length < 2) {
      for (const v of vehiclesRef.current) {
        if (Number.isFinite(v.lat) && Number.isFinite(v.lon)) coords.push([v.lon, v.lat]);
      }
    }
    if (coords.length === 0) return;

    // Wait for actual route shape if only 1 vehicle exists, otherwise fit immediately and refit once shape arrives
    if (!hasShape && coords.length === 1) return;
    lastFitLineKeyRef.current = fitToken;

    if (coords.length === 1) {
      map.flyTo({ center: coords[0], zoom: 14.5, duration: 550 });
      return;
    }
    const bounds = new maplibregl.LngLatBounds(coords[0], coords[0]);
    for (const c of coords) bounds.extend(c);
    map.fitBounds(bounds, {
      padding: { top: 64, bottom: 56, left: 48, right: 48 },
      maxZoom: 15,
      duration: 600,
    });
  }, [fitLineKey, lineShapes]);

  // One-shot flyTo ONLY when user explicitly clicks a vehicle on the left (focusVehicleTs changes).
  // Moving/panning the map afterwards will NEVER snap back on polling updates.
  useEffect(() => {
    if (!focusVehicleTs || !highlightedVehicleId || !mapRef.current) return;
    const found = vehiclesRef.current.find((v) => v.id === highlightedVehicleId);
    if (!found) return;
    mapRef.current.flyTo({
      center: [found.lon, found.lat],
      zoom: Math.max(mapRef.current.getZoom(), is3dRef.current ? 16 : 15),
      duration: 550,
    });
    // Intentionally depend ONLY on focusVehicleTs and highlightedVehicleId
  }, [focusVehicleTs, highlightedVehicleId]);

  const legendShapes = lineShapes
    .filter((ls) => Array.isArray(ls.shape) && ls.shape.length >= 2)
    .slice(0, 8);

  return (
    <div>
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
            Clicca una fermata per gli orari
          </span>
          <span className="sched-legend-item">
            <span className="sched-legend-dot" style={{ background: '#34d399' }} />
            Mezzi live ({vehicles.length})
          </span>
        </div>
      </div>

      {legendShapes.length > 0 && (
        <div className="sched-routes-legend" aria-label="Legenda linee">
          {legendShapes.map((ls, idx) => (
            <button
              key={`${ls.line}-${ls.branchId || idx}`}
              type="button"
              className="sched-route-chip"
              onClick={() => onSelectLine?.(ls.line)}
            >
              <span
                className="sched-route-swatch"
                style={{ background: SHAPE_COLORS[idx % SHAPE_COLORS.length] }}
                aria-hidden="true"
              />
              <span className="sched-route-code">{ls.line}</span>
              {ls.headsign && (
                <span className="sched-route-dir" title={ls.headsign}>
                  → {ls.headsign}
                </span>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
