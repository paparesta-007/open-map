import { useEffect, useRef } from 'react';
import type { GeoJSONSource, Map as MapLibreMap } from 'maplibre-gl';
import { CATEGORY_THEMES } from '../config/theme';
import type { MapStyle, VehicleRecord, VehicleType } from '../types';
import { zoomToAltitudeMeters } from '../utils/cameraBounds';
import {
  CIRCLE_UNIFORM_ALTITUDE_M,
  computeDynamicCircleScale,
  getCircleHierarchyScore,
  getCirclePriority,
} from '../utils/circleSizing';
import {
  computeSmoothDecay,
  extrapolatePosition,
  lerpHeadingDegrees,
} from '../utils/interpolation';
import {
  advanceAlongSimPath,
  buildVehicleSimRouteKey,
  getMaxRealisticSpeedMs,
  projectPointOntoSimPath,
  resolveLiveSimSpeedMs,
  SimRouteCache,
  type CompiledSimPath,
} from '../utils/liveSimulation';
import {
  ensureOverlayAnchors,
  OVERLAY_ANCHORS,
  safeRemoveLayer,
  safeRemoveSource,
} from '../utils/mapStyles';
import {
  ensureCustom2dSprite,
  ensureCustom2dTrainCarSprite,
  ensureHeadingConeSprite,
  ensureNumberedCircleSprite,
  ensureOperatorSprite,
  ensureStaticMapSprites,
  extractVehicleBadgeLabel,
  resolveIconVariant,
  type IconVariant,
} from '../utils/vehicleIcons';
import { resolveMetroLineVisual, type MetroLineVisual } from '../utils/metroIcons';
import { resolveOperatorLogo, type OperatorLogoInfo } from '../utils/operatorLogos';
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
const URBAN_ICON_ALTITUDE_M = 22_000;
const SHIP_ICON_ALTITUDE_M = 22_000;
const TRAIN_ICON_ALTITUDE_M = 1_600_000;
const SURFACE_2D_VEHICLE_ALTITUDE_M = 2_200;
const LONG_RANGE_LABEL_ALTITUDE_M = 150_000;
const URBAN_LABEL_ALTITUDE_M = 36_000;
const MAX_VISIBLE_LABELS = 45;
const SYNC_BLEND_MS = 850;
const FRAME_THROTTLE_MS = 75;
const WIDE_FRAME_THROTTLE_MS = 180;
const MOBILE_FRAME_THROTTLE_MS = 105;
const MOBILE_WIDE_THROTTLE_MS = 240;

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
  /** Observed empirical velocity (m/s) derived between consecutive real GPS snapshots */
  observedSpeedMs: number;
  prevRealLat: number;
  prevRealLon: number;
  prevRealTimeMs: number;
  simRouteKey: string;
}

function fastHaversineMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLon = (lon2 - lon1) * rad;
  const cosMid = Math.cos(((lat1 + lat2) * 0.5) * rad);
  return Math.hypot(dLon * cosMid * 6_371_000, dLat * 6_371_000);
}

/**
 * Shared LiveSim + GPS-blend position evaluator used both by render ticks
 * and by GPS snapshot reconciliation so real fixes re-anchor seamlessly.
 */
function evaluateVehiclePosition(params: {
  item: TrackedVehicle;
  nowMs: number;
  liveSimEnabled: boolean;
  simPath?: CompiledSimPath | null;
  nextStopEtaMs?: number;
  nextStopDistMeters?: number;
}): { lat: number; lon: number; heading: number; isMoving: boolean } {
  const { item, nowMs, liveSimEnabled, simPath, nextStopEtaMs, nextStopDistMeters } = params;
  const rec = item.record;
  const dtSec = Math.max(0, (nowMs - item.anchorTimeMs) / 1000);
  const elapsed = nowMs - item.anchorTimeMs;
  const decay = computeSmoothDecay(elapsed, SYNC_BLEND_MS);
  const blendFactor = elapsed < SYNC_BLEND_MS ? Math.min(1, elapsed / SYNC_BLEND_MS) : 1;
  let heading = lerpHeadingDegrees(item.prevHeading, rec.heading, blendFactor);

  if (!liveSimEnabled) {
    const maxHorizon = rec.type === 'aircraft' || rec.type === 'ship' ? 18 : 6.5;
    const extrap = extrapolatePosition(
      item.anchorLat,
      item.anchorLon,
      rec.speed,
      rec.heading,
      dtSec,
      maxHorizon,
    );
    return {
      lat: extrap.lat + item.offsetLat * decay,
      lon: extrap.lon + item.offsetLon * decay,
      heading,
      isMoving: (rec.speed > 0.4 && dtSec <= maxHorizon) || decay > 0.001,
    };
  }

  let distToNextStopMeters: number | undefined;
  let proj: ReturnType<typeof projectPointOntoSimPath> | null = null;
  if (simPath) {
    proj = projectPointOntoSimPath(simPath, item.anchorLat, item.anchorLon, rec.heading);
    if (proj.crossTrackMeters <= 450) {
      distToNextStopMeters =
        nextStopDistMeters !== undefined
          ? Math.max(0, nextStopDistMeters - proj.distAlongMeters)
          : Math.max(0, simPath.totalMeters - proj.distAlongMeters);
    } else {
      proj = null;
    }
  }

  const { speedMs, maxHorizonSec } = resolveLiveSimSpeedMs({
    record: rec,
    observedSpeedMs: item.observedSpeedMs,
    simDtSec: dtSec,
    nextStopEtaMs,
    distToNextStopMeters,
    nowEpochMs: nowMs,
  });

  const clampedDt = Math.min(dtSec, maxHorizonSec);
  let simLat = item.anchorLat;
  let simLon = item.anchorLon;
  let movedOnPath = false;

  if (proj && simPath && speedMs > 0.4 && clampedDt > 0) {
    const travelMeters = speedMs * clampedDt;
    const stepped = advanceAlongSimPath(simPath, proj.distAlongMeters, travelMeters);
    simLat = stepped.lat;
    simLon = stepped.lon;
    heading = stepped.heading;
    movedOnPath = !stepped.reachedEnd;
  } else if (speedMs > 0.4 && clampedDt > 0) {
    const extrap = extrapolatePosition(
      item.anchorLat,
      item.anchorLon,
      speedMs,
      rec.heading,
      clampedDt,
      maxHorizonSec,
    );
    simLat = extrap.lat;
    simLon = extrap.lon;
    movedOnPath = dtSec <= maxHorizonSec;
  }

  return {
    lat: simLat + item.offsetLat * decay,
    lon: simLon + item.offsetLon * decay,
    heading,
    isMoving: movedOnPath || decay > 0.001,
  };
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

function resolveMapMetroVisual(v: VehicleRecord): MetroLineVisual | null {
  if (v.type !== 'metro') return null;
  return resolveMetroLineVisual({
    vehicleType: 'metro',
    line: v.meta?.routeId || v.callsign,
    operator: v.meta?.operator,
    source: v.meta?.source,
    feedId: v.meta?.source,
    city: v.meta?.city,
    lat: v.lat,
    lon: v.lon,
  });
}

function resolveMapOperatorBadge(v: VehicleRecord): OperatorLogoInfo | null {
  if (v.type !== 'train' && !/flixbus|europa-flixbus/i.test(`${v.meta?.operator || ''} ${v.meta?.source || ''}`)) {
    return null;
  }
  return resolveOperatorLogo({
    vehicleType: v.type,
    operator: v.meta?.operator,
    callsign: v.callsign,
    line: v.meta?.routeId,
    routeId: v.meta?.rawRouteId,
    source: v.meta?.source,
  });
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
  show3dModels?: boolean;
  showLabels?: boolean;
  liveSimEnabled?: boolean;
  apiHttpBase?: string;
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
  show3dModels = true,
  showLabels = true,
  liveSimEnabled = true,
  apiHttpBase = '',
  whitelistVehicleIds,
  selectedRouteShape,
  onLiveTelemetry,
}: VehicleLayerProps) {
  const trackedRef = useRef<Map<string, TrackedVehicle>>(new Map());
  const simCacheRef = useRef<SimRouteCache>(new SimRouteCache());
  const selectedIdRef = useRef(selectedId);
  const hoveredIdRef = useRef(hoveredId);
  const followRef = useRef(followSelected);
  const mapStyleRef = useRef(mapStyle);
  const show3dModelsRef = useRef(show3dModels);
  const showLabelsRef = useRef(showLabels);
  const liveSimEnabledRef = useRef(liveSimEnabled);
  const apiHttpBaseRef = useRef(apiHttpBase);
  const whitelistRef = useRef(whitelistVehicleIds);
  const selectedRouteShapeRef = useRef(selectedRouteShape);
  const onLiveTelemetryRef = useRef(onLiveTelemetry);
  const dirtyRef = useRef(true);

  selectedIdRef.current = selectedId;
  hoveredIdRef.current = hoveredId;
  followRef.current = followSelected;
  mapStyleRef.current = mapStyle;
  show3dModelsRef.current = show3dModels;
  showLabelsRef.current = showLabels;
  liveSimEnabledRef.current = liveSimEnabled;
  apiHttpBaseRef.current = apiHttpBase;
  whitelistRef.current = whitelistVehicleIds;
  useEffect(() => {
    dirtyRef.current = true;
  }, [show3dModels, showLabels]);
  useEffect(() => {
    if (!liveSimEnabled) {
      simCacheRef.current.abortAndClear();
    }
    dirtyRef.current = true;
  }, [liveSimEnabled]);
  useEffect(() => {
    if (liveSimEnabled && selectedId && selectedRouteShape && selectedRouteShape.length >= 2) {
      const sel = trackedRef.current.get(selectedId);
      if (sel) {
        simCacheRef.current.setPath(sel.simRouteKey, selectedRouteShape);
      }
    }
    dirtyRef.current = true;
  }, [liveSimEnabled, selectedId, selectedRouteShape]);
  selectedRouteShapeRef.current = selectedRouteShape;
  onLiveTelemetryRef.current = onLiveTelemetry;

  // Trigger an immediate frame update when selection/hover/style/whitelist/shape changes
  useEffect(() => {
    dirtyRef.current = true;
  }, [selectedId, hoveredId, mapStyle, whitelistVehicleIds, selectedRouteShape]);

  // Attach GeoJSON sources, crisp 3x sprites & MapLibre GPU layers (resilient across style swaps)
  useEffect(() => {
    const setupLayers = () => {
      try {
        if (
          map.getSource(VEHICLES_SRC) &&
          map.getSource(CONES_SRC) &&
          map.getSource(MODELS_3D_SRC) &&
          map.getLayer(LAYER_LABELS)
        ) {
          return;
        }
        ensureStaticMapSprites(map);
        if (!ensureOverlayAnchors(map)) return;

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
              'text-size': 10,
              'text-offset': [0, 1.55],
              'text-anchor': 'top',
              'text-allow-overlap': false,
              'text-optional': true,
              'text-padding': 8,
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
      } catch {
        // Style JSON may still be initializing; style.load / styledata below will retry.
      }
    };

    setupLayers();
    map.on('style.load', setupLayers);
    map.on('styledata', setupLayers);

    // Real-time GPU interpolation & GeoJSON push loop
    let rafId = 0;
    let lastPushMs = 0;
    let lastTelemetryEmit = 0;
    let lastFollowMs = 0;
    let isCameraInteracting = false;
    let interactionStartMs = 0;
    let hadCones = false;
    let had3dModels = false;

    const isCoarseMobile =
      typeof window !== 'undefined' && Boolean(window.matchMedia?.('(pointer: coarse)')?.matches);

    const tick = (nowMs: number) => {
      if (typeof document !== 'undefined' && document.hidden) {
        rafId = 0;
        return;
      }
      rafId = window.requestAnimationFrame(tick);

      if (isCameraInteracting && !map.isMoving() && nowMs - interactionStartMs > 250) {
        isCameraInteracting = false;
        dirtyRef.current = true;
      }

      // Pause GeoJSON worker rebuilds while the user is actively panning/zooming so GPU frames stay smooth
      if (isCameraInteracting || !dirtyRef.current) return;

      const center = map.getCenter();
      const altitude = zoomToAltitudeMeters(map.getZoom(), center.lat);
      const minIntervalMs = isCoarseMobile
        ? altitude > 40_000
          ? MOBILE_WIDE_THROTTLE_MS
          : MOBILE_FRAME_THROTTLE_MS
        : altitude > 40_000
          ? WIDE_FRAME_THROTTLE_MS
          : FRAME_THROTTLE_MS;
      if (lastPushMs !== 0 && nowMs - lastPushMs < minIntervalMs) return;

      const vehiclesSrc = map.getSource(VEHICLES_SRC) as GeoJSONSource | undefined;
      const conesSrc = map.getSource(CONES_SRC) as GeoJSONSource | undefined;
      const models3dSrc = map.getSource(MODELS_3D_SRC) as GeoJSONSource | undefined;
      if (!vehiclesSrc || !conesSrc) return;

      dirtyRef.current = false;
      lastPushMs = nowMs;

      const pitchDeg = map.getPitch();
      const isSatellite = mapStyleRef.current === 'satellite';
      const is3dPitch = !isSatellite && (pitchDeg > 8 || mapStyleRef.current === '3d');
      const show3dSurfaceModels =
        show3dModelsRef.current &&
        Boolean(models3dSrc) &&
        is3dPitch &&
        altitude <= SELECTED_3D_ALTITUDE_M;
      const viewportBounds = altitude < 350_000 ? map.getBounds() : null;
      let cullMinLat = -90;
      let cullMaxLat = 90;
      let cullMinLon = -180;
      let cullMaxLon = 180;
      const usePaddedCull =
        viewportBounds !== null &&
        viewportBounds.getEast() > viewportBounds.getWest() &&
        viewportBounds.getNorth() - viewportBounds.getSouth() < 25;
      if (usePaddedCull && viewportBounds) {
        const latSpan = viewportBounds.getNorth() - viewportBounds.getSouth();
        const lonSpan = viewportBounds.getEast() - viewportBounds.getWest();
        const padLat = Math.max(0.015, latSpan * 0.35);
        const padLon = Math.max(0.02, lonSpan * 0.35);
        cullMinLat = viewportBounds.getSouth() - padLat;
        cullMaxLat = viewportBounds.getNorth() + padLat;
        cullMinLon = viewportBounds.getWest() - padLon;
        cullMaxLon = viewportBounds.getEast() + padLon;
      }

      const activeSelectedId = selectedIdRef.current;
      const activeHoveredId = hoveredIdRef.current;
      const activeWhitelist = whitelistRef.current;

      const isUrbanIconZoom = altitude <= URBAN_ICON_ALTITUDE_M;
      const isShipIconZoom = altitude <= SHIP_ICON_ALTITUDE_M;
      const isTrainIconZoom = altitude <= TRAIN_ICON_ALTITUDE_M;
      const isLongRangeIconZoom = altitude <= LONG_RANGE_ICON_ALTITUDE_M;
      const isLongRangeLabelZoom = altitude <= LONG_RANGE_LABEL_ALTITUDE_M;
      const isUrbanLabelZoom = altitude <= URBAN_LABEL_ALTITUDE_M;

      let hasPrimaryLongRange = false;
      for (const [, it] of trackedRef.current) {
        if (it.record.type === 'aircraft' || it.record.type === 'train') {
          hasPrimaryLongRange = true;
          break;
        }
      }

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
      const circleCandidates: Array<{
        feature: GeoJSON.Feature;
        coneFeature?: GeoJSON.Feature;
        lat: number;
        lon: number;
        type: VehicleType;
        hash: number;
        isSelected: boolean;
        isHovered: boolean;
        baseScale: number;
      }> = [];
      let anyMoving = false;

      for (const [id, item] of trackedRef.current) {
        const rec = item.record;
        const isSelected = id === activeSelectedId;
        const isHovered = id === activeHoveredId;
        const isWhitelisted = activeWhitelist ? activeWhitelist.has(id) : true;
        const isExplicitlyWhitelisted = activeWhitelist !== null && isWhitelisted;

        if (!isSelected && activeWhitelist && !isWhitelisted) {
          continue;
        }

        const isUrban = rec.type === 'bus' || rec.type === 'tram' || rec.type === 'metro';
        const isTrain = rec.type === 'train';
        const isShip = rec.type === 'ship';

        if (!isSelected && !isHovered && !isExplicitlyWhitelisted) {
          // Medium/wide view keeps only trains & aircraft when either is active; zoom in reveals urban & ships
          if ((isUrban || (isShip && hasPrimaryLongRange)) && altitude > URBAN_ICON_ALTITUDE_M) {
            continue;
          }
          if (isUrban && !isUrbanIconZoom) {
            continue;
          }
          if (isTrain && !isTrainIconZoom) {
            continue;
          }
          if (!isUrban && !isTrain && altitude > 3_800_000 && item.hash > 60) {
            continue;
          }
        }

        if (
          usePaddedCull &&
          !isSelected &&
          !isHovered &&
          !isExplicitlyWhitelisted &&
          (item.anchorLat < cullMinLat ||
            item.anchorLat > cullMaxLat ||
            item.anchorLon < cullMinLon ||
            item.anchorLon > cullMaxLon)
        ) {
          continue;
        }

        const simEnabled = liveSimEnabledRef.current;
        const simEntry = simEnabled ? simCacheRef.current.get(item.simRouteKey) : undefined;
        if (
          simEnabled &&
          !simEntry &&
          apiHttpBaseRef.current &&
          (altitude <= 24_000 || isSelected) &&
          (rec.type === 'bus' || rec.type === 'tram' || rec.type === 'train') &&
          (isSelected ||
            rec.speed > 0.5 ||
            item.observedSpeedMs > 0.5 ||
            /flixbus|europa-flixbus|itabus/i.test(`${rec.meta?.operator || ''} ${rec.meta?.source || ''}`))
        ) {
          simCacheRef.current.requestBackgroundRoute(rec, apiHttpBaseRef.current, () => {
            dirtyRef.current = true;
          });
        }

        const evalPos = evaluateVehiclePosition({
          item,
          nowMs,
          liveSimEnabled: simEnabled,
          simPath: simEntry?.path,
          nextStopEtaMs: simEntry?.nextStopEtaMs,
          nextStopDistMeters: simEntry?.nextStopDistMeters,
        });
        const lat = evalPos.lat;
        const lon = evalPos.lon;
        if (evalPos.isMoving) {
          anyMoving = true;
        }
        let heading = evalPos.heading;

        // Articulated rear-car kinematics: follow road/rail curves smoothly instead of cutting corners
        const artDtSec = Math.max(0, Math.min(1, (nowMs - item.lastArticulationTimeMs) / 1000));
        item.lastArticulationTimeMs = nowMs;
        let rearHeading = heading;
        if (rec.type === 'tram' || rec.type === 'train') {
          const effSpeed = rec.speed > 0.4 ? rec.speed : item.observedSpeedMs;
          const wheelbaseM = rec.type === 'train' ? 22 : 8.0;
          item.rearHeading = stepArticulatedHeading(
            item.rearHeading,
            heading,
            effSpeed * artDtSec,
            wheelbaseM,
            rec.type === 'train' ? 16 : 22,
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

        const opBadge = resolveMapOperatorBadge(rec);
        const metroVisual = resolveMapMetroVisual(rec);
        let wants3dBox = false;
        if (show3dSurfaceModels && supports3dExtrusionModel(rec.type)) {
          const maxSelectedAlt = rec.type === 'ship' ? 28_000 : SELECTED_3D_ALTITUDE_M;
          const maxSurfaceAlt = rec.type === 'ship' ? 12_000 : SURFACE_3D_ALTITUDE_M;
          const withinZoom = isSelected
            ? altitude <= maxSelectedAlt
            : altitude <= maxSurfaceAlt && surface3dBudget > 0;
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
                shipSize: rec.meta?.shipSize,
                mainColor: opBadge?.mainColor,
                crownColor: opBadge?.crownColor,
              }),
            );
          }
        }

        const highlightMult = isSelected ? 1.32 : isHovered ? 1.15 : 1.0;
        const isCircleType = isUprightCircleType(rec.type) || Boolean(opBadge);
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
          (isUrban
            ? isUrbanIconZoom
            : rec.type === 'ship'
              ? isShipIconZoom
              : isTrain
                ? isTrainIconZoom
                : isLongRangeIconZoom);

        let mode: 'dot' | 'circle' | 'dir' | 'none' = 'dot';
        if (showIcon) {
          if (wants3dBox && (rec.type === 'train' || rec.type === 'ship')) {
            mode = 'none';
          } else if (use2dTopDownSprite) {
            mode = 'dir';
          } else {
            mode = isCircleType ? 'circle' : 'dir';
          }
        }

        // Select operator logo, Italian Metro icon, numbered circle badge, close-up 2D sprite, or default directional icon
        let spriteId = item.spriteId;
        if (use2dTopDownSprite && mode === 'dir') {
          spriteId =
            rec.type === 'bus' || rec.type === 'train'
              ? ensureCustom2dSprite(map, rec.type, opBadge?.mainColor)
              : `veh2d:${rec.type}`;
        } else if (mode === 'circle' && !map.hasImage(spriteId)) {
          spriteId = opBadge
            ? ensureOperatorSprite(map, opBadge.key)
            : ensureNumberedCircleSprite(
                map,
                rec.type as 'bus' | 'tram' | 'metro',
                item.badgeLabel,
                metroVisual?.hex,
                metroVisual?.fgHex,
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
          showLabelsRef.current &&
          (isSelected ||
            isHovered ||
            use2dTopDownSprite ||
            (wants3dBox && (rec.type === 'train' || rec.type === 'ship')) ||
            (!isCircleType &&
              (rec.type === 'aircraft' || rec.type === 'ship'
                ? isLongRangeLabelZoom
                : isUrbanLabelZoom) &&
              labelBudget > 0));
        if (
          wantsLabel &&
          !isSelected &&
          !isHovered &&
          !use2dTopDownSprite &&
          !(wants3dBox && (rec.type === 'train' || rec.type === 'ship'))
        ) {
          labelBudget--;
        }

        let pushedCircleFeature: GeoJSON.Feature | undefined;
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
        } else if (use2dTopDownSprite && mode === 'dir' && rec.type === 'train') {
          // Render 4 articulated 2D train cars matching the 3D consist geometry along heading/rearHeading
          const diffRear = ((rearHeading - heading + 540) % 360) - 180;
          const h0 = heading;
          const h1 = (heading + diffRear * 0.33 + 360) % 360;
          const h2 = (heading + diffRear * 0.67 + 360) % 360;
          const h3 = rearHeading;
          const stepM = Math.max(12.2, altitude * 0.0125);
          const carScale = baseScale * 0.78;
          const trainColor = opBadge?.mainColor;
          const cars: Array<{
            part: 'front' | 'mid' | 'rear';
            along: number;
            hdg: number;
            isLead?: boolean;
          }> = [
            { part: 'rear', along: -1.5 * stepM, hdg: h3 },
            { part: 'mid', along: -0.5 * stepM, hdg: h2 },
            { part: 'mid', along: 0.5 * stepM, hdg: h1 },
            { part: 'front', along: 1.5 * stepM, hdg: h0, isLead: true },
          ];
          for (const car of cars) {
            const [cLat, cLon] = projectLatLonAlongHeading(lat, lon, car.hdg, car.along);
            vehicleFeatures.push({
              type: 'Feature',
              geometry: { type: 'Point', coordinates: [cLon, cLat] },
              properties: {
                pickId: id,
                mode: 'dir',
                spriteId: ensureCustom2dTrainCarSprite(map, car.part, trainColor),
                heading: car.hdg,
                iconScale: carScale,
                iconOffset: [0, 0],
                dotSize: 4.2,
                color: trainColor || CATEGORY_THEMES.train.hex,
                hasShadow: 0,
                shadowRadius: 0,
                label: car.isLead && wantsLabel ? item.badgeLabel : '',
                priority: car.isLead
                  ? isSelected
                    ? 101
                    : isHovered
                      ? 51
                      : 1
                  : isSelected
                    ? 100
                    : isHovered
                      ? 50
                      : 0,
              },
            });
          }
        } else {
          pushedCircleFeature = {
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
              color: metroVisual?.hex || CATEGORY_THEMES[rec.type].hex,
              hasShadow: isAirborneAircraft && mode === 'dir' ? 1 : 0,
              shadowRadius: isSelected ? 6.5 : 4.6,
              label: wantsLabel ? item.badgeLabel : '',
              priority: getCirclePriority(rec.type, isSelected, isHovered),
            },
          };
          vehicleFeatures.push(pushedCircleFeature);
        }

        // Apple/iPhone-Maps-style radial heading fan cone: always visible for trains and close-up transit circles
        const showTrainCone =
          rec.type === 'train' &&
          showIcon &&
          !wants3dBox &&
          !use2dTopDownSprite;
        const showUrbanCone =
          rec.type !== 'train' &&
          mode === 'circle' &&
          (isSelected || altitude <= 8_000);
        let pushedConeFeature: GeoJSON.Feature | undefined;
        if (showTrainCone || showUrbanCone) {
          pushedConeFeature = {
            type: 'Feature',
            geometry: {
              type: 'Point',
              coordinates: [lon, lat],
            },
            properties: {
              coneId: ensureHeadingConeSprite(
                map,
                rec.type as 'bus' | 'tram' | 'metro' | 'train',
                metroVisual?.hex || (rec.type === 'train' ? opBadge?.mainColor : undefined),
              ),
              heading,
              coneScale: baseScale * (isSelected ? 1.48 : 1.32),
            },
          };
          coneFeatures.push(pushedConeFeature);
        }

        if (mode === 'circle' && pushedCircleFeature && altitude > CIRCLE_UNIFORM_ALTITUDE_M) {
          circleCandidates.push({
            feature: pushedCircleFeature,
            coneFeature: pushedConeFeature,
            lat,
            lon,
            type: rec.type,
            hash: item.hash,
            isSelected,
            isHovered,
            baseScale,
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

      if (altitude > CIRCLE_UNIFORM_ALTITUDE_M && circleCandidates.length > 0) {
        const spanLat = viewportBounds
          ? Math.max(0.01, viewportBounds.getNorth() - viewportBounds.getSouth())
          : 0.16;
        const spanLon = viewportBounds
          ? Math.max(0.01, viewportBounds.getEast() - viewportBounds.getWest())
          : 0.22;
        const cellDegLat = Math.max(0.002, spanLat / 18);
        const cellDegLon = Math.max(0.0025, spanLon / 22);
        const buckets = new Map<string, typeof circleCandidates>();

        for (const c of circleCandidates) {
          const gy = Math.floor(c.lat / cellDegLat);
          const gx = Math.floor(c.lon / cellDegLon);
          const key = `${gy}:${gx}`;
          let arr = buckets.get(key);
          if (!arr) {
            arr = [];
            buckets.set(key, arr);
          }
          arr.push(c);
        }

        for (const group of buckets.values()) {
          if (group.length > 1) {
            group.sort(
              (a, b) =>
                getCircleHierarchyScore(b.type, b.hash, b.isSelected, b.isHovered) -
                getCircleHierarchyScore(a.type, a.hash, a.isSelected, a.isHovered),
            );
          }
          for (let rank = 0; rank < group.length; rank++) {
            const c = group[rank];
            const mult = computeDynamicCircleScale({
              altitudeM: altitude,
              cellCount: group.length,
              cellRank: rank,
              vehicleType: c.type,
              isSelected: c.isSelected,
              isHovered: c.isHovered,
            });
            if (mult !== 1) {
              c.feature.properties!.iconScale = c.baseScale * mult;
              if (c.coneFeature) {
                c.coneFeature.properties!.coneScale =
                  c.baseScale * mult * (c.isSelected ? 1.48 : 1.32);
              }
            }
            if (!c.isSelected && !c.isHovered && rank === 0 && group.length > 1) {
              c.feature.properties!.priority = getCirclePriority(c.type, false, false) + 2;
            }
          }
        }
      }

      if (!activeSelectedId && nowMs - lastTelemetryEmit > 300) {
        lastTelemetryEmit = nowMs;
        onLiveTelemetryRef.current?.(null);
      }

      vehiclesSrc.setData({ type: 'FeatureCollection', features: vehicleFeatures });
      if (coneFeatures.length > 0 || hadCones) {
        hadCones = coneFeatures.length > 0;
        conesSrc.setData({ type: 'FeatureCollection', features: coneFeatures });
      }
      if (models3dSrc && (models3dFeatures.length > 0 || had3dModels)) {
        had3dModels = models3dFeatures.length > 0;
        models3dSrc.setData({ type: 'FeatureCollection', features: models3dFeatures });
      }

      // Keep running only when visible vehicles need smooth animation frames
      if (anyMoving && !isCameraInteracting) {
        dirtyRef.current = true;
      }
    };

    const startInteraction = () => {
      if (!followRef.current) {
        isCameraInteracting = true;
        interactionStartMs = performance.now();
      }
    };
    const endInteraction = () => {
      isCameraInteracting = false;
      dirtyRef.current = true;
    };
    map.on('movestart', startInteraction);
    map.on('dragstart', startInteraction);
    map.on('zoomstart', startInteraction);
    map.on('moveend', endInteraction);
    map.on('dragend', endInteraction);
    map.on('zoomend', endInteraction);
    map.on('pitchend', endInteraction);
    const handleVisibility = () => {
      if (typeof document === 'undefined') return;
      if (document.hidden) {
        if (rafId) {
          window.cancelAnimationFrame(rafId);
          rafId = 0;
        }
      } else {
        dirtyRef.current = true;
        if (!rafId) {
          rafId = window.requestAnimationFrame(tick);
        }
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibility);
    }
    rafId = window.requestAnimationFrame(tick);

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibility);
      }
      simCacheRef.current.abortAndClear();
      map.off('movestart', startInteraction);
      map.off('dragstart', startInteraction);
      map.off('zoomstart', startInteraction);
      map.off('moveend', endInteraction);
      map.off('dragend', endInteraction);
      map.off('zoomend', endInteraction);
      map.off('pitchend', endInteraction);
      map.off('style.load', setupLayers);
      map.off('styledata', setupLayers);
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

    const simCache = simCacheRef.current;
    const activeSimKeys = new Set<string>();

    for (const v of vehicles) {
      incomingIds.add(v.id);
      const simRouteKey = buildVehicleSimRouteKey(v);
      activeSimKeys.add(simRouteKey);
      const existing = tracked.get(v.id);
      const nextVariant = resolveIconVariant(v);
      const nextBadgeLabel = extractVehicleBadgeLabel(v);
      const opBadge = resolveMapOperatorBadge(v);
      const metroVisual = resolveMapMetroVisual(v);
      const isCircle = isUprightCircleType(v.type) || Boolean(opBadge);
      const nextSpriteId = opBadge
        ? ensureOperatorSprite(map, opBadge.key)
        : isCircle
          ? ensureNumberedCircleSprite(
              map,
              v.type as 'bus' | 'tram' | 'metro',
              nextBadgeLabel,
              metroVisual?.hex,
              metroVisual?.fgHex,
            )
          : `veh:${nextVariant}`;

      if (existing) {
        existing.variant = nextVariant;
        existing.badgeLabel = nextBadgeLabel;
        existing.spriteId = nextSpriteId;
        existing.simRouteKey = simRouteKey;

        const gpsMoved =
          Math.abs(v.lat - existing.prevRealLat) > 1.5e-5 ||
          Math.abs(v.lon - existing.prevRealLon) > 1.5e-5;
        if (gpsMoved) {
          const gpsDtSec = Math.max(1, (nowMs - existing.prevRealTimeMs) / 1000);
          const movedMeters = fastHaversineMeters(
            existing.prevRealLat,
            existing.prevRealLon,
            v.lat,
            v.lon,
          );
          const instSpeed = movedMeters / gpsDtSec;
          const cap = getMaxRealisticSpeedMs(v);
          if (instSpeed <= cap * 1.15) {
            existing.observedSpeedMs =
              existing.observedSpeedMs > 0.5
                ? existing.observedSpeedMs * 0.4 + instSpeed * 0.6
                : instSpeed;
          }
          existing.prevRealLat = v.lat;
          existing.prevRealLon = v.lon;
          existing.prevRealTimeMs = nowMs;
        } else if (nowMs - existing.prevRealTimeMs > 65_000) {
          // Vehicle truly stopped across > 65s of identical GPS updates
          existing.observedSpeedMs = 0;
        }

        const positionUnchanged =
          Math.abs(v.lat - existing.anchorLat) < 1e-6 &&
          Math.abs(v.lon - existing.anchorLon) < 1e-6 &&
          Math.abs(v.heading - existing.record.heading) < 0.8;

        if (!positionUnchanged) {
          const simEntry = liveSimEnabledRef.current ? simCache.get(simRouteKey) : undefined;
          const curPos = evaluateVehiclePosition({
            item: existing,
            nowMs,
            liveSimEnabled: liveSimEnabledRef.current,
            simPath: simEntry?.path,
            nextStopEtaMs: simEntry?.nextStopEtaMs,
            nextStopDistMeters: simEntry?.nextStopDistMeters,
          });
          const curLat = curPos.lat;
          const curLon = curPos.lon;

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
          observedSpeedMs: v.speed > 0.5 ? v.speed : 0,
          prevRealLat: v.lat,
          prevRealLon: v.lon,
          prevRealTimeMs: nowMs,
          simRouteKey,
        });
      }
    }

    for (const id of tracked.keys()) {
      if (!incomingIds.has(id)) {
        tracked.delete(id);
      }
    }
    simCache.pruneExcept(activeSimKeys);

    dirtyRef.current = true;
  }, [map, vehicles]);

  return null;
}
