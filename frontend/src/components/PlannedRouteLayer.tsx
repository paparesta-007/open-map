import { memo, useEffect, useRef } from 'react';
import type {
  DataDrivenPropertyValueSpecification,
  GeoJSONSource,
  Map as MapLibreMap,
} from 'maplibre-gl';
import type { TripOption, TripPlannerPoint } from '../types';
import {
  ensureOverlayAnchors,
  OVERLAY_ANCHORS,
  safeRemoveLayer,
  safeRemoveSource,
} from '../utils/mapStyles';
import { resolveTripLegVisual } from '../utils/operatorLogos';

const PLAN_LINES_SRC = 'planned-route-lines-src';
const PLAN_POINTS_SRC = 'planned-route-points-src';

const LAYER_WALK = 'planned-route-walk-layer';
const LAYER_MAIN_CASING = 'planned-route-main-casing';
const LAYER_MAIN_FILL = 'planned-route-main-fill';
const LAYER_POINTS = 'planned-route-points-layer';
const LAYER_POINT_LABELS = 'planned-route-point-labels';

const EMPTY_FC: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };

function colorForLeg(leg: TripOption['legs'][number]): string {
  if (leg.mode === 'transit' || leg.mode === 'micromobility') {
    return resolveTripLegVisual(leg).lineBg;
  }
  if (leg.mode === 'car') return '#2563EB';
  if (leg.mode === 'bike') return '#059669';
  if (leg.mode === 'flight') return '#E11D48';
  return '#475569';
}

interface PlannedRouteLayerProps {
  map: MapLibreMap;
  from: TripPlannerPoint | null;
  to: TripPlannerPoint | null;
  option: TripOption | null;
}

export function buildPlannedRouteGeoJson(
  from: TripPlannerPoint | null,
  to: TripPlannerPoint | null,
  option: TripOption | null,
): {
  lines: GeoJSON.FeatureCollection;
  points: GeoJSON.FeatureCollection;
} {
  const lineFeatures: GeoJSON.Feature[] = [];
  const pointFeatures: GeoJSON.Feature[] = [];

  if (from) {
    pointFeatures.push({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [from.lon, from.lat] },
      properties: {
        radius: 7.5,
        fill: '#10B981',
        stroke: '#FFFFFF',
        strokeWidth: 2.5,
        label: from.name || 'Partenza',
      },
    });
  }

  if (to) {
    pointFeatures.push({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [to.lon, to.lat] },
      properties: {
        radius: 7.5,
        fill: '#DC2626',
        stroke: '#FFFFFF',
        strokeWidth: 2.5,
        label: to.name || 'Destinazione',
      },
    });
  }

  if (option) {
    for (let i = 0; i < option.legs.length; i++) {
      const leg = option.legs[i];
      if (leg.shape.length < 2) continue;
      const coords = leg.shape.map(([lat, lon]) => [lon, lat]);
      const isWalk = leg.mode === 'walk';
      const color = colorForLeg(leg);

      lineFeatures.push({
        type: 'Feature',
        geometry: { type: 'LineString', coordinates: coords },
        properties: {
          kind: isWalk ? 'walk' : 'main',
          color,
          dashed: leg.mode === 'flight' ? 1 : 0,
        },
      });

      if (leg.mode === 'transit' || leg.mode === 'micromobility' || leg.mode === 'flight') {
        pointFeatures.push({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [leg.fromLon, leg.fromLat] },
          properties: {
            radius: 5.5,
            fill: '#FFFFFF',
            stroke: color,
            strokeWidth: 2.4,
            label: leg.line ? `${leg.line} · ${leg.fromName}` : leg.fromName,
          },
        });
        pointFeatures.push({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [leg.toLon, leg.toLat] },
          properties: {
            radius: 5.0,
            fill: '#FFFFFF',
            stroke: color,
            strokeWidth: 2.2,
            label: leg.toName,
          },
        });

        if (leg.intermediateStops && leg.intermediateStops.length > 2) {
          for (const mid of leg.intermediateStops.slice(1, -1)) {
            pointFeatures.push({
              type: 'Feature',
              geometry: { type: 'Point', coordinates: [mid.lon, mid.lat] },
              properties: {
                radius: 3.0,
                fill: '#FFFFFF',
                stroke: color,
                strokeWidth: 1.5,
                label: '',
              },
            });
          }
        }
      }
    }

    if (option.parkingSuggestions && option.parkingSuggestions.length > 0) {
      const pk = option.parkingSuggestions[0];
      pointFeatures.push({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [pk.lon, pk.lat] },
        properties: {
          radius: 6.0,
          fill: '#2563EB',
          stroke: '#FFFFFF',
          strokeWidth: 2.2,
          label: `P ${pk.name}${pk.freeSpots !== null ? ` (${pk.freeSpots})` : ''}`,
        },
      });
    }
  }

  return {
    lines: { type: 'FeatureCollection', features: lineFeatures },
    points: { type: 'FeatureCollection', features: pointFeatures },
  };
}

function PlannedRouteLayerImpl({ map, from, to, option }: PlannedRouteLayerProps) {
  const linesRef = useRef<GeoJSON.FeatureCollection>(EMPTY_FC);
  const pointsRef = useRef<GeoJSON.FeatureCollection>(EMPTY_FC);

  const ensureLayers = () => {
    try {
      if (!map.getStyle()) return;
      ensureOverlayAnchors(map);

      if (!map.getSource(PLAN_LINES_SRC)) {
        map.addSource(PLAN_LINES_SRC, { type: 'geojson', data: linesRef.current });
      }
      if (!map.getSource(PLAN_POINTS_SRC)) {
        map.addSource(PLAN_POINTS_SRC, { type: 'geojson', data: pointsRef.current });
      }

      if (!map.getLayer(LAYER_WALK)) {
        map.addLayer(
          {
            id: LAYER_WALK,
            type: 'line',
            source: PLAN_LINES_SRC,
            filter: ['==', ['get', 'kind'], 'walk'],
            layout: { 'line-cap': 'round', 'line-join': 'round' },
            paint: {
              'line-color': '#475569',
              'line-width': 3.5,
              'line-dasharray': [1.6, 1.8],
              'line-opacity': 0.9,
            },
          },
          OVERLAY_ANCHORS.ROUTES,
        );
      }

      if (!map.getLayer(LAYER_MAIN_CASING)) {
        map.addLayer(
          {
            id: LAYER_MAIN_CASING,
            type: 'line',
            source: PLAN_LINES_SRC,
            filter: ['==', ['get', 'kind'], 'main'],
            layout: { 'line-cap': 'round', 'line-join': 'round' },
            paint: {
              'line-color': '#FFFFFF',
              'line-width': 7.5,
              'line-opacity': 0.94,
            },
          },
          OVERLAY_ANCHORS.ROUTES,
        );
      }

      if (!map.getLayer(LAYER_MAIN_FILL)) {
        map.addLayer(
          {
            id: LAYER_MAIN_FILL,
            type: 'line',
            source: PLAN_LINES_SRC,
            filter: ['==', ['get', 'kind'], 'main'],
            layout: { 'line-cap': 'round', 'line-join': 'round' },
            paint: {
              'line-color': ['get', 'color'] as DataDrivenPropertyValueSpecification<string>,
              'line-width': 4.6,
              'line-opacity': 0.98,
            },
          },
          OVERLAY_ANCHORS.ROUTES,
        );
      }

      if (!map.getLayer(LAYER_POINTS)) {
        map.addLayer(
          {
            id: LAYER_POINTS,
            type: 'circle',
            source: PLAN_POINTS_SRC,
            paint: {
              'circle-radius': ['get', 'radius'] as DataDrivenPropertyValueSpecification<number>,
              'circle-color': ['get', 'fill'] as DataDrivenPropertyValueSpecification<string>,
              'circle-stroke-color': ['get', 'stroke'] as DataDrivenPropertyValueSpecification<string>,
              'circle-stroke-width': ['get', 'strokeWidth'] as DataDrivenPropertyValueSpecification<number>,
            },
          },
          OVERLAY_ANCHORS.ROUTES,
        );
      }

      if (!map.getLayer(LAYER_POINT_LABELS)) {
        map.addLayer(
          {
            id: LAYER_POINT_LABELS,
            type: 'symbol',
            source: PLAN_POINTS_SRC,
            filter: ['!=', ['get', 'label'], ''],
            layout: {
              'text-field': ['get', 'label'],
              'text-size': 11,
              'text-font': ['Noto Sans Bold'],
              'text-anchor': 'bottom',
              'text-offset': [0, -0.8],
              'text-allow-overlap': true,
            },
            paint: {
              'text-color': '#0F172A',
              'text-halo-color': '#FFFFFF',
              'text-halo-width': 2.0,
            },
          },
          OVERLAY_ANCHORS.ROUTES,
        );
      }

      const lSrc = map.getSource(PLAN_LINES_SRC) as GeoJSONSource | undefined;
      if (lSrc) lSrc.setData(linesRef.current);
      const pSrc = map.getSource(PLAN_POINTS_SRC) as GeoJSONSource | undefined;
      if (pSrc) pSrc.setData(pointsRef.current);
    } catch {
      // Style may still be initializing; listeners below handle it
    }
  };

  useEffect(() => {
    const { lines: lFc, points: pFc } = buildPlannedRouteGeoJson(from, to, option);
    linesRef.current = lFc;
    pointsRef.current = pFc;

    if ((from || to || option) && map.getStyle() && !map.getLayer(LAYER_MAIN_FILL)) {
      ensureLayers();
    } else {
      const lSrc = map.getSource(PLAN_LINES_SRC) as GeoJSONSource | undefined;
      if (lSrc) lSrc.setData(lFc);
      const pSrc = map.getSource(PLAN_POINTS_SRC) as GeoJSONSource | undefined;
      if (pSrc) pSrc.setData(pFc);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, from, to, option]);

  useEffect(() => {
    const setup = () => {
      ensureLayers();
    };
    const handleStyleData = () => {
      try {
        if (!map.getStyle()) return;
        if (
          map.getSource(PLAN_LINES_SRC) &&
          map.getSource(PLAN_POINTS_SRC) &&
          map.getLayer(LAYER_WALK) &&
          map.getLayer(LAYER_MAIN_CASING) &&
          map.getLayer(LAYER_MAIN_FILL) &&
          map.getLayer(LAYER_POINTS) &&
          map.getLayer(LAYER_POINT_LABELS)
        ) {
          return;
        }
        ensureLayers();
      } catch {
        // Ignore mid-teardown style calls
      }
    };
    const onIdleEnsure = () => {
      if (!map.getLayer(LAYER_MAIN_FILL) || !map.getSource(PLAN_LINES_SRC)) {
        ensureLayers();
      }
    };

    if (map.getStyle()) {
      ensureLayers();
    }
    map.on('style.load', setup);
    map.on('styledata', handleStyleData);
    map.on('load', setup);
    map.on('idle', onIdleEnsure);

    return () => {
      map.off('style.load', setup);
      map.off('styledata', handleStyleData);
      map.off('load', setup);
      map.off('idle', onIdleEnsure);
      safeRemoveLayer(map, LAYER_POINT_LABELS);
      safeRemoveLayer(map, LAYER_POINTS);
      safeRemoveLayer(map, LAYER_MAIN_FILL);
      safeRemoveLayer(map, LAYER_MAIN_CASING);
      safeRemoveLayer(map, LAYER_WALK);
      safeRemoveSource(map, PLAN_POINTS_SRC);
      safeRemoveSource(map, PLAN_LINES_SRC);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map]);

  return null;
}

export const PlannedRouteLayer = memo(PlannedRouteLayerImpl);
