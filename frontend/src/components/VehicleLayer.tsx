import { useEffect, useRef } from 'react';
import type { GeoJSONSource, Map as MapLibreMap } from 'maplibre-gl';
import { CATEGORY_THEMES } from '../config/theme';
import type { MapStyle, VehicleRecord } from '../types';
import { zoomToAltitudeMeters } from '../utils/cameraBounds';
import {
  computeSmoothDecay,
  extrapolatePosition,
  lerpHeadingDegrees,
} from '../utils/interpolation';
import {
  ensureOverlayAnchors,
  OVERLAY_ANCHORS,
  safeRemoveLayer,
  safeRemoveSource,
} from '../utils/mapStyles';
import {
  ensureNumberedCircleSprite,
  ensureStaticMapSprites,
  extractVehicleBadgeLabel,
  resolveIconVariant,
  type IconVariant,
} from '../utils/vehicleIcons';
import {
  buildVehicle3dFeatures,
  isWithinViewportBounds,
  MAX_SURFACE_3D_MODELS,
  projectLatLonAlongHeading,
  sampleRouteCurveHeadings,
  SELECTED_3D_ALTITUDE_M,
  stepArticulatedHeading,
  SURFACE_3D_ALTITUDE_M,
  supports3dExtrusionModel,
} from '../utils/vehicle3dGeometry';

const LONG_RANGE_ICON_ALTITUDE_M = 2_400_000;
const URBAN_ICON_ALTITUDE_M = 120_000;
const TRAIN_ICON_ALTITUDE_M = 280_000;
const SURFACE_2D_VEHICLE_ALTITUDE_M = 2_200;
const LONG_RANGE_LABEL_ALTITUDE_M = 150_000;
const URBAN_LABEL_ALTITUDE_M = 36_000;
const MAX_VISIBLE_LABELS = 45;
const SYNC_BLEND_MS = 850;
const FRAME_THROTTLE_MS = 32;

const VEHICLES_SRC = 'vehicles-source';
const CONES_SRC = 'vehicle-cones-source';
const MODELS_3D_SRC = 'vehicles-3d-source';

const LAYER_3D_MODELS = 'vehicles-3d-layer';
const LAYER_DOTS = 'vehicles-dots-layer';
const LAYER_SHADOWS = 'vehicles-shadows-layer';
const LAYER_CONES = 'vehicles-cones-layer';
const LAYER_CIRCLES = 'vehicles-circles-layer';
const LAYER_ICONS = 'vehicles-icons-layer';
const LAYER_LABELS = 'vehicles-labels-layer';

const ALL_VEHICLE_LAYERS = [
  LAYER_LABELS,
  LAYER_ICONS,
  LAYER_CIRCLES,
  LAYER_CONES,
  LAYER_SHADOWS,
  LAYER_DOTS,
  LAYER_3D_MODELS,
];

interface TrackedVehicle {
  record: VehicleRecord;
  hash: number;
  variant: IconVariant;
  badgeLabel: string;
  spriteId: string;
  anchorLat: number;
  anchorLon: number;
  anchorTimeMs: number;
  offsetLat: number;
  offsetLon: number;
  prevHeading: number;
  rearHeading: number;
  lastArticulationTimeMs: number;
}

function getVariantScaleMultiplier(variant: IconVariant): number {
  switch (variant) {
    case 'aircraft_heavy':
      return 1.24;
    case 'aircraft':
    case 'aircraft_medium':
      return 1.04;
    case 'aircraft_regional':
      return 0.9;
    case 'aircraft_light':
      return 0.78;
    case 'helicopter':
      return 0.94;
    default:
      return 1.0;
  }
}

function isUprightCircleType(type: VehicleRecord['type']): boolean {
  return type === 'bus' || type === 'tram' || type === 'metro';
}

function computePriorityHash(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % 100;
}

interface VehicleLayerProps {
  map: MapLibreMap;
  vehicles: VehicleRecord[];
  mapStyle: MapStyle;
  selectedId: string | null;
  hoveredId: string | null;
  followSelected: boolean;
  whitelistVehicleIds?: Set<string> | null;
  selectedRouteShape?: Array<[number, number]> | null;
  onLiveTelemetry?: (vehicle: VehicleRecord | null) => void;
}

const EMPTY_FC: GeoJSON.FeatureCollection = {
  type: 'FeatureCollection',
  features: [],
};

export function VehicleLayer({
  map,
  vehicles,
  mapStyle,
  selectedId,
  hoveredId,
  followSelected,
  whitelistVehicleIds,
  selectedRouteShape,
  onLiveTelemetry,
}: VehicleLayerProps) {
  const trackedRef = useRef<Map<string, TrackedVehicle>>(new Map());
  const selectedIdRef = useRef(selectedId);
  const hoveredIdRef = useRef(hoveredId);
  const followRef = useRef(followSelected);
  const mapStyleRef = useRef(mapStyle);
  const whitelistRef = useRef(whitelistVehicleIds);
  const selectedRouteShapeRef = useRef(selectedRouteShape);
  const onLiveTelemetryRef = useRef(onLiveTelemetry);
  const dirtyRef = useRef(true);

  selectedIdRef.current = selectedId;
  hoveredIdRef.current = hoveredId;
  followRef.current = followSelected;
  mapStyleRef.current = mapStyle;
  whitelistRef.current = whitelistVehicleIds;
  selectedRouteShapeRef.current = selectedRouteShape;
  onLiveTelemetryRef.current = onLiveTelemetry;

  // Trigger an immediate frame update when selection/hover/style/whitelist/shape changes
  useEffect(() => {
    dirtyRef.current = true;
  }, [selectedId, hoveredId, mapStyle, whitelistVehicleIds, selectedRouteShape]);

  // Attach GeoJSON sources, crisp 3x sprites & MapLibre GPU layers (resilient across style swaps)
  useEffect(() => {
    const setupLayers = () => {
      ensureStaticMapSprites(map);
      ensureOverlayAnchors(map);

      if (!map.getSource(VEHICLES_SRC)) {
        map.addSource(VEHICLES_SRC, {
          type: 'geojson',
          data: EMPTY_FC,
        });
      }
      if (!map.getSource(CONES_SRC)) {
        map.addSource(CONES_SRC, {
          type: 'geojson',
          data: EMPTY_FC,
        });
      }
      if (!map.getSource(MODELS_3D_SRC)) {
        map.addSource(MODELS_3D_SRC, {
          type: 'geojson',
          data: EMPTY_FC,
        });
      }

      if (!map.getLayer(LAYER_3D_MODELS)) {
        map.addLayer(
          {
            id: LAYER_3D_MODELS,
            type: 'fill-extrusion',
            source: MODELS_3D_SRC,
            paint: {
              'fill-extrusion-color': ['get', 'color'],
              'fill-extrusion-height': ['get', 'height'],
              'fill-extrusion-base': ['get', 'baseHeight'],
              'fill-extrusion-opacity': 0.94,
            },
          },
          OVERLAY_ANCHORS.VEHICLES,
        );
      }

      if (!map.getLayer(LAYER_DOTS)) {
        map.addLayer(
          {
            id: LAYER_DOTS,
            type: 'circle',
            source: VEHICLES_SRC,
            filter: ['==', ['get', 'mode'], 'dot'],
            paint: {
              'circle-radius': ['get', 'dotSize'],
              'circle-color': ['get', 'color'],
              'circle-stroke-color': '#FFFFFF',
              'circle-stroke-width': 1.5,
            },
          },
          OVERLAY_ANCHORS.VEHICLES,
        );
      }

      if (!map.getLayer(LAYER_SHADOWS)) {
        map.addLayer(
          {
            id: LAYER_SHADOWS,
            type: 'circle',
            source: VEHICLES_SRC,
            filter: ['==', ['get', 'hasShadow'], 1],
            paint: {
              'circle-radius': ['get', 'shadowRadius'],
              'circle-color': 'rgba(23, 23, 23, 0.22)',
              'circle-blur': 0.55,
            },
          },
          OVERLAY_ANCHORS.VEHICLES,
        );
      }

      if (!map.getLayer(LAYER_CONES)) {
        map.addLayer(
          {
            id: LAYER_CONES,
            type: 'symbol',
            source: CONES_SRC,
            layout: {
              'icon-image': ['get', 'coneId'],
              'icon-size': ['get', 'coneScale'],
              'icon-rotate': ['get', 'heading'],
              'icon-rotation-alignment': 'map',
              'icon-pitch-alignment': 'map',
              'icon-allow-overlap': true,
              'icon-ignore-placement': true,
            },
          },
          OVERLAY_ANCHORS.VEHICLES,
        );
      }

      if (!map.getLayer(LAYER_CIRCLES)) {
        map.addLayer(
          {
            id: LAYER_CIRCLES,
            type: 'symbol',
            source: VEHICLES_SRC,
            filter: ['==', ['get', 'mode'], 'circle'],
            layout: {
              'icon-image': ['get', 'spriteId'],
              'icon-size': ['get', 'iconScale'],
              'icon-offset': ['get', 'iconOffset'],
              'icon-rotation-alignment': 'viewport',
              'icon-allow-overlap': true,
              'icon-ignore-placement': true,
              'symbol-sort-key': ['*', -1, ['get', 'priority']],
            },
          },
          OVERLAY_ANCHORS.VEHICLES,
        );
      }

      if (!map.getLayer(LAYER_ICONS)) {
        map.addLayer(
          {
            id: LAYER_ICONS,
            type: 'symbol',
            source: VEHICLES_SRC,
            filter: ['==', ['get', 'mode'], 'dir'],
            layout: {
              'icon-image': ['get', 'spriteId'],
              'icon-size': ['get', 'iconScale'],
              'icon-rotate': ['get', 'heading'],
              'icon-offset': ['get', 'iconOffset'],
              'icon-rotation-alignment': 'map',
              'icon-pitch-alignment': 'viewport',
              'icon-allow-overlap': true,
              'icon-ignore-placement': true,
              'symbol-sort-key': ['*', -1, ['get', 'priority']],
            },
          },
          OVERLAY_ANCHORS.VEHICLES,
        );
      }

      if (!map.getLayer(LAYER_LABELS)) {
        map.addLayer(
          {
            id: LAYER_LABELS,
            type: 'symbol',
            source: VEHICLES_SRC,
            filter: ['!=', ['get', 'label'], ''],
            layout: {
              'text-field': ['get', 'label'],
              'text-font': ['Noto Sans Bold'],
              'text-size': 10.5,
              'text-offset': [0, 1.55],
              'text-anchor': 'top',
              'text-allow-overlap': false,
              'text-optional': true,
              'text-padding': 4,
            },
            paint: {
              'text-color': '#171717',
              'text-halo-color': 'rgba(255,255,255,0.96)',
              'text-halo-width': 2.0,
              'text-halo-blur': 0.25,
            },
          },
          OVERLAY_ANCHORS.VEHICLES,
        );
      }

      dirtyRef.current = true;
    };

    if (map.isStyleLoaded()) {
      setupLayers();
    }
    map.on('style.load', setupLayers);

    // Real-time GPU interpolation & GeoJSON push loop
    let rafId = 0;
    let lastPushMs = 0;
    let lastTelemetryEmit = 0;
    let lastFollowMs = 0;

    const tick = (nowMs: number) => {
      rafId = window.requestAnimationFrame(tick);

      const shouldPush = dirtyRef.current || nowMs - lastPushMs >= FRAME_THROTTLE_MS;
      if (!shouldPush) return;

      const vehiclesSrc = map.getSource(VEHICLES_SRC) as GeoJSONSource | undefined;
      const conesSrc = map.getSource(CONES_SRC) as GeoJSONSource | undefined;
      const models3dSrc = map.getSource(MODELS_3D_SRC) as GeoJSONSource | undefined;
      if (!vehiclesSrc || !conesSrc) return;

      dirtyRef.current = false;
      lastPushMs = nowMs;

      const center = map.getCenter();
      const altitude = zoomToAltitudeMeters(map.getZoom(), center.lat);
      const pitchDeg = map.getPitch();
      const isSatellite = mapStyleRef.current === 'satellite';
      const is3dPitch = !isSatellite && (pitchDeg > 8 || mapStyleRef.current === '3d');
      const show3dSurfaceModels =
        Boolean(models3dSrc) && is3dPitch && altitude <= SELECTED_3D_ALTITUDE_M;
      const viewportBounds = show3dSurfaceModels ? map.getBounds() : null;

      const activeSelectedId = selectedIdRef.current;
      const activeHoveredId = hoveredIdRef.current;
      const activeWhitelist = whitelistRef.current;

      const isUrbanIconZoom = altitude <= URBAN_ICON_ALTITUDE_M;
      const isTrainIconZoom = altitude <= TRAIN_ICON_ALTITUDE_M;
      const isLongRangeIconZoom = altitude <= LONG_RANGE_ICON_ALTITUDE_M;
      const isLongRangeLabelZoom = altitude <= LONG_RANGE_LABEL_ALTITUDE_M;
      const isUrbanLabelZoom = altitude <= URBAN_LABEL_ALTITUDE_M;

      const zoomFactor =
        altitude > 1_200_000
          ? 0.56
          : altitude > 350_000
            ? 0.64
            : altitude > 80_000
              ? 0.72
              : altitude > 14_000
                ? 0.78
                : 0.84;

      let labelBudget = MAX_VISIBLE_LABELS;
      let surface3dBudget = MAX_SURFACE_3D_MODELS;
      const vehicleFeatures: GeoJSON.Feature[] = [];
      const coneFeatures: GeoJSON.Feature[] = [];
      const models3dFeatures: GeoJSON.Feature[] = [];
      let anyMoving = false;

      for (const [id, item] of trackedRef.current) {
        const rec = item.record;
        const isSelected = id === activeSelectedId;
        const isHovered = id === activeHoveredId;
        const isWhitelisted = activeWhitelist ? activeWhitelist.has(id) : true;

        if (!isSelected && activeWhitelist && !isWhitelisted) {
          continue;
        }

        const isUrban = rec.type === 'bus' || rec.type === 'tram' || rec.type === 'metro';
        const isTrain = rec.type === 'train';

        if (!isSelected) {
          if (isUrban && (!isUrbanIconZoom || (altitude > 24_000 && item.hash > 55))) {
            continue;
          }
          if (isTrain && !isTrainIconZoom) {
            continue;
          }
          if (!isUrban && !isTrain && altitude > 3_800_000 && item.hash > 60) {
            continue;
          }
        }

        const dtSec = Math.max(0, (nowMs - item.anchorTimeMs) / 1000);
        const maxHorizon = rec.type === 'aircraft' || rec.type === 'ship' ? 18 : 6.5;
        const extrap = extrapolatePosition(
          item.anchorLat,
          item.anchorLon,
          rec.speed,
          rec.heading,
          dtSec,
          maxHorizon,
        );
        if (rec.speed > 0.4 && dtSec <= maxHorizon) {
          anyMoving = true;
        }

        const elapsed = nowMs - item.anchorTimeMs;
        const decay = computeSmoothDecay(elapsed, SYNC_BLEND_MS);
        if (decay > 0.001) anyMoving = true;
        const blendFactor = elapsed < SYNC_BLEND_MS ? Math.min(1, elapsed / SYNC_BLEND_MS) : 1;

        const lat = extrap.lat + item.offsetLat * decay;
        const lon = extrap.lon + item.offsetLon * decay;
        let heading = lerpHeadingDegrees(item.prevHeading, rec.heading, blendFactor);

        // Articulated rear-car kinematics: follow road/rail curves smoothly instead of cutting corners
        const artDtSec = Math.max(0, Math.min(1, (nowMs - item.lastArticulationTimeMs) / 1000));
        item.lastArticulationTimeMs = nowMs;
        let rearHeading = heading;
        if (rec.type === 'tram' || rec.type === 'train') {
          const wheelbaseM = rec.type === 'train' ? 28 : 13.5;
          item.rearHeading = stepArticulatedHeading(
            item.rearHeading,
            heading,
            rec.speed * artDtSec,
            wheelbaseM,
            rec.type === 'train' ? 36 : 46,
          );
          rearHeading = item.rearHeading;

          if (isSelected && selectedRouteShapeRef.current && selectedRouteShapeRef.current.length >= 2) {
            const curve = sampleRouteCurveHeadings(
              selectedRouteShapeRef.current,
              lat,
              lon,
              rec.type === 'train' ? 18 : 11,
              rec.type === 'train' ? 22 : 11,
            );
            if (curve) {
              heading = curve.frontHeading;
              rearHeading = curve.rearHeading;
            }
          }
        }

        let wants3dBox = false;
        if (show3dSurfaceModels && supports3dExtrusionModel(rec.type)) {
          const withinZoom = isSelected
            ? altitude <= SELECTED_3D_ALTITUDE_M
            : altitude <= SURFACE_3D_ALTITUDE_M && surface3dBudget > 0;
          if (
            withinZoom &&
            viewportBounds &&
            isWithinViewportBounds(lat, lon, viewportBounds)
          ) {
            wants3dBox = true;
            if (!isSelected) surface3dBudget--;
            models3dFeatures.push(
              ...buildVehicle3dFeatures({
                id,
                type: rec.type,
                lat,
                lon,
                heading,
                rearHeading,
                isSelected,
                isHovered,
              }),
            );
          }
        }

        const highlightMult = isSelected ? 1.32 : isHovered ? 1.15 : 1.0;
        const isCircleType = isUprightCircleType(rec.type);
        const is2dStreetZoom =
          !is3dPitch &&
          (altitude <= SURFACE_2D_VEHICLE_ALTITUDE_M || (isSelected && altitude <= 4_500));
        const has2dSprite = rec.type === 'bus' || rec.type === 'tram' || rec.type === 'train';
        const use2dTopDownSprite =
          !wants3dBox && is2dStreetZoom && has2dSprite && rec.type !== 'metro';

        // When zoomed far out, aircraft & ships render as crisp lightweight dots unless selected/medium zoom
        const showIcon =
          isSelected ||
          isHovered ||
          (isUrban ? isUrbanIconZoom : isTrain ? isTrainIconZoom : isLongRangeIconZoom);

        let mode: 'dot' | 'circle' | 'dir' | 'none' = 'dot';
        if (showIcon) {
          if (wants3dBox && rec.type === 'train') {
            mode = 'none';
          } else if (use2dTopDownSprite) {
            mode = 'dir';
          } else {
            mode = isCircleType ? 'circle' : 'dir';
          }
        }

        // Select numbered circle badge, close-up 2D sprite, or default directional icon
        let spriteId = item.spriteId;
        if (use2dTopDownSprite && mode === 'dir') {
          spriteId = `veh2d:${rec.type}`;
        } else if (mode === 'circle' && !map.hasImage(spriteId)) {
          spriteId = ensureNumberedCircleSprite(
            map,
            rec.type as 'bus' | 'tram' | 'metro',
            item.badgeLabel,
          );
          item.spriteId = spriteId;
        }

        const isRotatedSprite = mode === 'dir';
        const baseScale =
          zoomFactor *
          getVariantScaleMultiplier(item.variant) *
          highlightMult *
          (use2dTopDownSprite ? 0.96 : isCircleType ? 0.88 : 0.92);

        // Aircraft airborne parallax lift & surface 3D badge clearance
        const isAirborneAircraft = rec.type === 'aircraft' && rec.altitude > 120;
        const pitchRatio = is3dPitch ? Math.min(1, Math.max(0.25, pitchDeg / 55)) : 0.2;
        const liftPx = isAirborneAircraft
          ? -Math.round(Math.min(34, (rec.altitude / 12_000) * 28 * pitchRatio))
          : wants3dBox && mode === 'circle'
            ? -18
            : 0;

        const wantsLabel =
          isSelected ||
          isHovered ||
          use2dTopDownSprite ||
          (wants3dBox && rec.type === 'train') ||
          (!isCircleType &&
            (rec.type === 'aircraft' || rec.type === 'ship'
              ? isLongRangeLabelZoom
              : isUrbanLabelZoom) &&
            labelBudget > 0);
        if (
          wantsLabel &&
          !isSelected &&
          !isHovered &&
          !use2dTopDownSprite &&
          !(wants3dBox && rec.type === 'train')
        ) {
          labelBudget--;
        }

        if (use2dTopDownSprite && mode === 'dir' && rec.type === 'tram') {
          // Render two separate pivoted tram car sprites in 2D street close-up so bends follow intersections
          const [fLat, fLon] = projectLatLonAlongHeading(lat, lon, heading, 6.2);
          const [rLat, rLon] = projectLatLonAlongHeading(lat, lon, rearHeading, -6.2);
          const carScale = baseScale * 0.82;
          vehicleFeatures.push(
            {
              type: 'Feature',
              geometry: { type: 'Point', coordinates: [rLon, rLat] },
              properties: {
                pickId: id,
                mode: 'dir',
                spriteId: 'veh2d:tram_rear',
                heading: rearHeading,
                iconScale: carScale,
                iconOffset: [0, 0],
                dotSize: 4.2,
                color: CATEGORY_THEMES.tram.hex,
                hasShadow: 0,
                shadowRadius: 0,
                label: '',
                priority: isSelected ? 100 : isHovered ? 50 : 0,
              },
            },
            {
              type: 'Feature',
              geometry: { type: 'Point', coordinates: [fLon, fLat] },
              properties: {
                pickId: id,
                mode: 'dir',
                spriteId: 'veh2d:tram_front',
                heading,
                iconScale: carScale,
                iconOffset: [0, 0],
                dotSize: 4.2,
                color: CATEGORY_THEMES.tram.hex,
                hasShadow: 0,
                shadowRadius: 0,
                label: wantsLabel ? item.badgeLabel : '',
                priority: isSelected ? 101 : isHovered ? 51 : 1,
              },
            },
          );
        } else {
          vehicleFeatures.push({
            type: 'Feature',
            geometry: {
              type: 'Point',
              coordinates: [lon, lat],
            },
            properties: {
              pickId: id,
              mode,
              spriteId,
              heading: isRotatedSprite ? heading : 0,
              iconScale: baseScale,
              iconOffset: liftPx !== 0 ? [0, liftPx] : [0, 0],
              dotSize: isSelected ? 7.5 : isHovered ? 6 : 4.2,
              color: CATEGORY_THEMES[rec.type].hex,
              hasShadow: isAirborneAircraft && mode === 'dir' ? 1 : 0,
              shadowRadius: isSelected ? 6.5 : 4.6,
              label: wantsLabel ? item.badgeLabel : '',
              priority: isSelected ? 100 : isHovered ? 50 : 0,
            },
          });
        }

        // Apple/iPhone-Maps-style radial heading fan cone behind moving circular bus/tram/metro badges
        if (mode === 'circle' && (isSelected || altitude <= 8_000)) {
          coneFeatures.push({
            type: 'Feature',
            geometry: {
              type: 'Point',
              coordinates: [lon, lat],
            },
            properties: {
              coneId: `cone:${rec.type}`,
              heading,
              coneScale: baseScale * (isSelected ? 1.48 : 1.32),
            },
          });
        }

        if (isSelected) {
          if (nowMs - lastTelemetryEmit > 160) {
            lastTelemetryEmit = nowMs;
            onLiveTelemetryRef.current?.({
              ...rec,
              lat,
              lon,
              heading,
            });
          }

          if (followRef.current && nowMs - lastFollowMs > 180) {
            lastFollowMs = nowMs;
            map.easeTo({
              center: [lon, lat],
              duration: 180,
              easing: (t) => t,
            });
          }
        }
      }

      if (!activeSelectedId && nowMs - lastTelemetryEmit > 300) {
        lastTelemetryEmit = nowMs;
        onLiveTelemetryRef.current?.(null);
      }

      vehiclesSrc.setData({ type: 'FeatureCollection', features: vehicleFeatures });
      conesSrc.setData({ type: 'FeatureCollection', features: coneFeatures });
      models3dSrc?.setData({ type: 'FeatureCollection', features: models3dFeatures });

      // Keep running only when vehicles need smooth animation frames
      if (anyMoving) {
        dirtyRef.current = true;
      }
    };

    const wakeLoop = () => {
      dirtyRef.current = true;
    };
    map.on('move', wakeLoop);
    map.on('zoom', wakeLoop);
    map.on('pitch', wakeLoop);
    rafId = window.requestAnimationFrame(tick);

    return () => {
      window.cancelAnimationFrame(rafId);
      map.off('move', wakeLoop);
      map.off('zoom', wakeLoop);
      map.off('pitch', wakeLoop);
      map.off('style.load', setupLayers);
      for (const layerId of ALL_VEHICLE_LAYERS) {
        safeRemoveLayer(map, layerId);
      }
      safeRemoveSource(map, CONES_SRC);
      safeRemoveSource(map, VEHICLES_SRC);
      safeRemoveSource(map, MODELS_3D_SRC);
    };
  }, [map]);

  // Reconcile incoming WebSocket snapshot cleanly (anti-jitter positionUnchanged guard preserved)
  useEffect(() => {
    const tracked = trackedRef.current;
    const nowMs = performance.now();
    const incomingIds = new Set<string>();

    for (const v of vehicles) {
      incomingIds.add(v.id);
      const existing = tracked.get(v.id);
      const nextVariant = resolveIconVariant(v);
      const nextBadgeLabel = extractVehicleBadgeLabel(v);
      const isCircle = isUprightCircleType(v.type);
      const nextSpriteId = isCircle
        ? ensureNumberedCircleSprite(map, v.type as 'bus' | 'tram' | 'metro', nextBadgeLabel)
        : `veh:${nextVariant}`;

      if (existing) {
        existing.variant = nextVariant;
        existing.badgeLabel = nextBadgeLabel;
        existing.spriteId = nextSpriteId;

        const positionUnchanged =
          Math.abs(v.lat - existing.anchorLat) < 1e-6 &&
          Math.abs(v.lon - existing.anchorLon) < 1e-6 &&
          Math.abs(v.heading - existing.record.heading) < 0.8;

        if (!positionUnchanged) {
          const dtSec = Math.max(0, (nowMs - existing.anchorTimeMs) / 1000);
          const maxHorizon = v.type === 'aircraft' || v.type === 'ship' ? 18 : 6.5;
          const prevExtrap = extrapolatePosition(
            existing.anchorLat,
            existing.anchorLon,
            existing.record.speed,
            existing.record.heading,
            dtSec,
            maxHorizon,
          );
          const prevDecay = computeSmoothDecay(nowMs - existing.anchorTimeMs, SYNC_BLEND_MS);
          const curLat = prevExtrap.lat + existing.offsetLat * prevDecay;
          const curLon = prevExtrap.lon + existing.offsetLon * prevDecay;

          const jumpLat = Math.abs(curLat - v.lat);
          const jumpLon = Math.abs(curLon - v.lon);
          const snapImmediately = jumpLat > 0.2 || jumpLon > 0.2;

          existing.prevHeading = existing.record.heading;
          existing.anchorLat = v.lat;
          existing.anchorLon = v.lon;
          existing.anchorTimeMs = nowMs;
          existing.offsetLat = snapImmediately ? 0 : curLat - v.lat;
          existing.offsetLon = snapImmediately ? 0 : curLon - v.lon;
          if (snapImmediately) {
            existing.rearHeading = v.heading;
          }
        }
        existing.record = v;
      } else {
        tracked.set(v.id, {
          record: v,
          hash: computePriorityHash(v.id),
          variant: nextVariant,
          badgeLabel: nextBadgeLabel,
          spriteId: nextSpriteId,
          anchorLat: v.lat,
          anchorLon: v.lon,
          anchorTimeMs: nowMs,
          offsetLat: 0,
          offsetLon: 0,
          prevHeading: v.heading,
          rearHeading: v.heading,
          lastArticulationTimeMs: nowMs,
        });
      }
    }

    for (const id of tracked.keys()) {
      if (!incomingIds.has(id)) {
        tracked.delete(id);
      }
    }

    dirtyRef.current = true;
  }, [map, vehicles]);

  return null;
}
