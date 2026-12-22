import { memo, useEffect, useRef } from 'react';
import type {
  DataDrivenPropertyValueSpecification,
  GeoJSONSource,
  Map as MapLibreMap,
} from 'maplibre-gl';
import { CATEGORY_THEMES } from '../config/theme';
import type {
  StopLineShape,
  StopSelection,
  VehicleRecord,
  VehicleRouteDetails,
} from '../types';
import {
  ensureOverlayAnchors,
  OVERLAY_ANCHORS,
  safeRemoveLayer,
  safeRemoveSource,
} from '../utils/mapStyles';
import { resolveRoadmapColor } from '../utils/operatorLogos';
import { splitRouteAtVehicle } from '../utils/routeFormatting';

const ROUTE_LINES_SRC = 'route-lines-source';
const ROUTE_STOPS_SRC = 'route-stops-source';

const LAYER_STATION_CASING = 'route-station-casing-layer';
const LAYER_STATION_FILL = 'route-station-fill-layer';
const LAYER_PASSED_CASING = 'route-passed-casing-layer';
const LAYER_PASSED_FILL = 'route-passed-fill-layer';
const LAYER_REMAINING_CASING = 'route-remaining-casing-layer';
const LAYER_REMAINING_FILL = 'route-remaining-fill-layer';
const LAYER_PROJECTED = 'route-projected-layer';
const LAYER_STOPS = 'route-stops-layer';
const LAYER_STOP_LABELS = 'route-stop-labels-layer';

const ALL_ROUTE_LAYERS = [
  LAYER_STOP_LABELS,
  LAYER_STOPS,
  LAYER_REMAINING_FILL,
  LAYER_REMAINING_CASING,
  LAYER_PASSED_FILL,
  LAYER_PASSED_CASING,
  LAYER_PROJECTED,
  LAYER_STATION_FILL,
  LAYER_STATION_CASING,
];

interface RouteLayerProps {
  map: MapLibreMap;
  vehicle: VehicleRecord | null;
  route: VehicleRouteDetails | null;
  selectedStop?: StopSelection | null;
  highlightedLineShape?: Array<[number, number]> | null;
  stationRouteShapes?: StopLineShape[] | null;
  hasFocusedStopLine?: boolean;
}

function toLngLatLine(coords: Array<[number, number]>): Array<[number, number]> {
  return coords.map(([lat, lon]) => [lon, lat]);
}

function mixHexWithWhite(hex: string, whiteRatio: number): string {
  const r = Number.parseInt(hex.slice(1, 3), 16);
  const g = Number.parseInt(hex.slice(3, 5), 16);
  const b = Number.parseInt(hex.slice(5, 7), 16);
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) return hex;
  const nr = Math.round(r + (255 - r) * whiteRatio);
  const ng = Math.round(g + (255 - g) * whiteRatio);
  const nb = Math.round(b + (255 - b) * whiteRatio);
  return `#${nr.toString(16).padStart(2, '0')}${ng.toString(16).padStart(2, '0')}${nb.toString(16).padStart(2, '0')}`;
}

const EMPTY_FC: GeoJSON.FeatureCollection = {
  type: 'FeatureCollection',
  features: [],
};

function RouteLayerImpl({
  map,
  vehicle,
  route,
  selectedStop,
  highlightedLineShape,
  stationRouteShapes,
  hasFocusedStopLine = false,
}: RouteLayerProps) {
  const linesFcRef = useRef<GeoJSON.FeatureCollection>(EMPTY_FC);
  const stopsFcRef = useRef<GeoJSON.FeatureCollection>(EMPTY_FC);

  const vType = vehicle?.type ?? null;
  const vLat = vehicle?.lat ?? 0;
  const vLon = vehicle?.lon ?? 0;

  // Quantize to ~55m steps so sub-second interpolation ticks never churn route GeoJSON
  const quantizedLat = Math.round(vLat * 2000) / 2000;
  const quantizedLon = Math.round(vLon * 2000) / 2000;
  const vLatRef = useRef(vLat);
  const vLonRef = useRef(vLon);
  vLatRef.current = vLat;
  vLonRef.current = vLon;

  useEffect(() => {
    const lineFeatures: GeoJSON.Feature[] = [];
    const stopFeatures: GeoJSON.Feature[] = [];
    const seenStopIds = new Set<string>();

    // 1. Unified branching station/stop route network (shared white casing trunk + vivid branch fills)
    if (stationRouteShapes && stationRouteShapes.length > 0) {
      for (const item of stationRouteShapes) {
        if (item.shape.length < 2) continue;
        const baseHex = resolveRoadmapColor({
          vehicleType: item.vehicleType,
          line: item.line,
          feedId: item.feedId ?? selectedStop?.feedId,
          operator: item.operator,
          lat: item.shape[0]?.[0],
          lon: item.shape[0]?.[1],
        }).hex;
        const color =
          hasFocusedStopLine && baseHex === CATEGORY_THEMES[item.vehicleType]?.hex
            ? '#E11D48'
            : baseHex;

        lineFeatures.push({
          type: 'Feature',
          geometry: {
            type: 'LineString',
            coordinates: toLngLatLine(item.shape),
          },
          properties: {
            kind: 'station',
            color,
          },
        });

        if (item.stops && item.stops.length > 0) {
          for (const st of item.stops) {
            if (seenStopIds.has(st.id)) continue;
            seenStopIds.add(st.id);
            const pickId = `stop::${encodeURIComponent(st.id)}::${encodeURIComponent(st.name)}::::${encodeURIComponent(selectedStop?.feedId || '')}::${st.lat}::${st.lon}`;
            stopFeatures.push({
              type: 'Feature',
              geometry: {
                type: 'Point',
                coordinates: [st.lon, st.lat],
              },
              properties: {
                pickId,
                radius: st.isTerminus ? 5.8 : 4.0,
                fillColor: st.isTerminus ? color : '#FFFFFF',
                strokeColor: color,
                strokeWidth: st.isTerminus ? 2.4 : 1.8,
                label: st.isTerminus ? st.name : '',
              },
            });
          }
        }
      }
    }

    // Highlighted single line fallback (if no multi-branch station shapes covered it)
    if (
      highlightedLineShape &&
      highlightedLineShape.length >= 2 &&
      (!stationRouteShapes || stationRouteShapes.length === 0)
    ) {
      lineFeatures.push({
        type: 'Feature',
        geometry: {
          type: 'LineString',
          coordinates: toLngLatLine(highlightedLineShape),
        },
        properties: {
          kind: 'station',
          color: '#E11D48',
        },
      });
    }

    // Hub origin halo pin for selected station/stop
    if (
      selectedStop &&
      typeof selectedStop.lat === 'number' &&
      typeof selectedStop.lon === 'number' &&
      !seenStopIds.has(`hub:${selectedStop.stopId}`)
    ) {
      seenStopIds.add(`hub:${selectedStop.stopId}`);
      stopFeatures.push({
        type: 'Feature',
        geometry: {
          type: 'Point',
          coordinates: [selectedStop.lon, selectedStop.lat],
        },
        properties: {
          pickId: `stop::${encodeURIComponent(selectedStop.stopId)}::${encodeURIComponent(selectedStop.stopName)}::${encodeURIComponent(selectedStop.stopCode || '')}::${encodeURIComponent(selectedStop.feedId || '')}::${selectedStop.lat}::${selectedStop.lon}`,
          radius: 7.4,
          fillColor: '#171717',
          strokeColor: '#FFFFFF',
          strokeWidth: 2.6,
          label: selectedStop.stopName,
        },
      });
    }

    // 2. Active single-vehicle route geometry & stops
    if (vType && route) {
      const liveLat = vLatRef.current;
      const liveLon = vLonRef.current;
      const baseHex = resolveRoadmapColor({
        vehicleType: vType,
        operator: vehicle?.meta?.operator,
        callsign: vehicle?.callsign,
        line: route.routeShortName || vehicle?.meta?.routeId,
        routeId: vehicle?.meta?.rawRouteId,
        source: vehicle?.meta?.source,
        city: vehicle?.meta?.city,
        lat: liveLat,
        lon: liveLon,
      }).hex;
      const lightenedHex = mixHexWithWhite(baseHex, 0.56);

      if (route.source === 'flight') {
        if (route.shape.length >= 2) {
          lineFeatures.push({
            type: 'Feature',
            geometry: {
              type: 'LineString',
              coordinates: toLngLatLine(route.shape),
            },
            properties: { kind: 'remaining', color: baseHex },
          });
        }
        if (route.projectedPath && route.projectedPath.length >= 2) {
          lineFeatures.push({
            type: 'Feature',
            geometry: {
              type: 'LineString',
              coordinates: toLngLatLine(route.projectedPath),
            },
            properties: { kind: 'projected', color: baseHex },
          });
        }
        if (route.flightInfo) {
          const aps = [
            route.flightInfo.originAirport,
            route.flightInfo.destinationAirport,
          ].filter(Boolean);
          for (const ap of aps) {
            if (!ap) continue;
            const apCode = ap.iata || ap.icao || '';
            stopFeatures.push({
              type: 'Feature',
              geometry: {
                type: 'Point',
                coordinates: [ap.lon, ap.lat],
              },
              properties: {
                pickId: `airport::${encodeURIComponent(apCode)}::${encodeURIComponent(ap.name)}`,
                radius: 6.4,
                fillColor: baseHex,
                strokeColor: '#FFFFFF',
                strokeWidth: 2.4,
                label: apCode || ap.name,
              },
            });
          }
        }
      } else {
        if (route.shape.length >= 2) {
          const { passed, remaining } = splitRouteAtVehicle(route.shape, liveLat, liveLon);
          if (passed.length >= 2) {
            lineFeatures.push({
              type: 'Feature',
              geometry: {
                type: 'LineString',
                coordinates: toLngLatLine(passed),
              },
              properties: { kind: 'passed', color: lightenedHex },
            });
          }
          if (remaining.length >= 2) {
            lineFeatures.push({
              type: 'Feature',
              geometry: {
                type: 'LineString',
                coordinates: toLngLatLine(remaining),
              },
              properties: { kind: 'remaining', color: baseHex },
            });
          }
        } else {
          if (route.trail.length >= 2) {
            lineFeatures.push({
              type: 'Feature',
              geometry: {
                type: 'LineString',
                coordinates: toLngLatLine([...route.trail, [liveLat, liveLon]]),
              },
              properties: { kind: 'passed', color: lightenedHex },
            });
          }
          if (route.projectedPath && route.projectedPath.length >= 2) {
            lineFeatures.push({
              type: 'Feature',
              geometry: {
                type: 'LineString',
                coordinates: toLngLatLine(route.projectedPath),
              },
              properties: { kind: 'projected', color: baseHex },
            });
          }
        }

        const feedId = vehicle?.meta?.source || vehicle?.id.split(':')[0] || '';
        const total = route.allStops.length;
        route.allStops.forEach((stop, idx) => {
          const isTerminus = idx === total - 1;
          const isNext = Boolean(stop.isNext);
          const isPassed = Boolean(stop.isPassed);
          stopFeatures.push({
            type: 'Feature',
            geometry: {
              type: 'Point',
              coordinates: [stop.lon, stop.lat],
            },
            properties: {
              pickId: `stop::${encodeURIComponent(stop.id)}::${encodeURIComponent(stop.name)}::${encodeURIComponent(stop.code || '')}::${encodeURIComponent(feedId)}::${stop.lat}::${stop.lon}`,
              radius: isNext || isTerminus ? 6.0 : 4.0,
              fillColor: isNext || isTerminus ? baseHex : '#FFFFFF',
              strokeColor: isPassed ? lightenedHex : baseHex,
              strokeWidth: isNext || isTerminus ? 2.4 : 1.8,
              label: '',
            },
          });
        });
      }
    }

    linesFcRef.current = { type: 'FeatureCollection', features: lineFeatures };
    stopsFcRef.current = { type: 'FeatureCollection', features: stopFeatures };

    const linesSrc = map.getSource(ROUTE_LINES_SRC) as GeoJSONSource | undefined;
    const stopsSrc = map.getSource(ROUTE_STOPS_SRC) as GeoJSONSource | undefined;
    if (linesSrc) linesSrc.setData(linesFcRef.current);
    if (stopsSrc) stopsSrc.setData(stopsFcRef.current);
  }, [
    map,
    route,
    vType,
    quantizedLat,
    quantizedLon,
    selectedStop,
    highlightedLineShape,
    stationRouteShapes,
    hasFocusedStopLine,
    vehicle?.id,
    vehicle?.callsign,
    vehicle?.meta?.source,
    vehicle?.meta?.operator,
    vehicle?.meta?.routeId,
    vehicle?.meta?.rawRouteId,
    vehicle?.meta?.city,
  ]);

  useEffect(() => {
    const syncLayers = () => {
      ensureOverlayAnchors(map);

      if (!map.getSource(ROUTE_LINES_SRC)) {
        map.addSource(ROUTE_LINES_SRC, {
          type: 'geojson',
          data: linesFcRef.current,
        });
      }
      if (!map.getSource(ROUTE_STOPS_SRC)) {
        map.addSource(ROUTE_STOPS_SRC, {
          type: 'geojson',
          data: stopsFcRef.current,
        });
      }

      const addLine = (
        id: string,
        kind: string,
        width: number,
        colorExpr: DataDrivenPropertyValueSpecification<string>,
        opacity: number,
        dasharray?: number[],
      ) => {
        if (map.getLayer(id)) return;
        map.addLayer(
          {
            id,
            type: 'line',
            source: ROUTE_LINES_SRC,
            filter: ['==', ['get', 'kind'], kind],
            layout: {
              'line-cap': 'round',
              'line-join': 'round',
            },
            paint: {
              'line-width': width,
              'line-color': colorExpr,
              'line-opacity': opacity,
              ...(dasharray ? { 'line-dasharray': dasharray } : {}),
            },
          },
          OVERLAY_ANCHORS.ROUTES,
        );
      };

      // Unified branching station highlight: shared crisp white halo trunk underneath unified vibrant branch fills
      addLine(LAYER_STATION_CASING, 'station', 9.2, '#FFFFFF', 0.92);
      addLine(LAYER_STATION_FILL, 'station', 4.6, ['get', 'color'], 0.92);

      // Projected corridor
      addLine(LAYER_PROJECTED, 'projected', 2.5, ['get', 'color'], 0.5, [3, 2]);

      // Already-passed segment: equally thick but clearly lightened
      addLine(LAYER_PASSED_CASING, 'passed', 7.2, '#FFFFFF', 0.72);
      addLine(LAYER_PASSED_FILL, 'passed', 4.5, ['get', 'color'], 0.92);

      // Active remaining segment: vivid full color
      addLine(LAYER_REMAINING_CASING, 'remaining', 7.6, '#FFFFFF', 0.95);
      addLine(LAYER_REMAINING_FILL, 'remaining', 4.5, ['get', 'color'], 0.97);

      if (!map.getLayer(LAYER_STOPS)) {
        map.addLayer(
          {
            id: LAYER_STOPS,
            type: 'circle',
            source: ROUTE_STOPS_SRC,
            paint: {
              'circle-radius': ['get', 'radius'],
              'circle-color': ['get', 'fillColor'],
              'circle-stroke-color': ['get', 'strokeColor'],
              'circle-stroke-width': ['get', 'strokeWidth'],
            },
          },
          OVERLAY_ANCHORS.ROUTES,
        );
      }

      if (!map.getLayer(LAYER_STOP_LABELS)) {
        map.addLayer(
          {
            id: LAYER_STOP_LABELS,
            type: 'symbol',
            source: ROUTE_STOPS_SRC,
            filter: ['!=', ['get', 'label'], ''],
            layout: {
              'text-field': ['get', 'label'],
              'text-font': ['Noto Sans Bold'],
              'text-size': 11,
              'text-offset': [0, 1.15],
              'text-anchor': 'top',
              'text-optional': true,
              'text-allow-overlap': false,
            },
            paint: {
              'text-color': '#171717',
              'text-halo-color': 'rgba(255,255,255,0.96)',
              'text-halo-width': 2.0,
            },
          },
          OVERLAY_ANCHORS.ROUTES,
        );
      }
    };

    if (map.isStyleLoaded()) {
      syncLayers();
    }
    map.on('style.load', syncLayers);

    return () => {
      map.off('style.load', syncLayers);
      for (const layerId of ALL_ROUTE_LAYERS) {
        safeRemoveLayer(map, layerId);
      }
      safeRemoveSource(map, ROUTE_STOPS_SRC);
      safeRemoveSource(map, ROUTE_LINES_SRC);
    };
  }, [map]);

  return null;
}

export const RouteLayer = memo(RouteLayerImpl);
