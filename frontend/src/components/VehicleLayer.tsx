import { memo, useEffect, useRef } from 'react';
import type { GeoJSONSource, Map as MapLibreMap } from 'maplibre-gl';
import { CATEGORY_THEMES } from '../config/theme';
import type { MapStyle, VehicleRecord, VehicleTrackingMode, VehicleType } from '../types';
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
  type SimPathProjection,
} from '../utils/liveSimulation';
import {
  ensureOverlayAnchors,
  OVERLAY_ANCHORS,
  safeRemoveLayer,
  safeRemoveSource,
} from '../utils/mapStyles';
import { VEHICLE_BADGE_STYLE } from '../utils/mapMarkerTheme';
import {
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
  normalizeSignedDegrees,
  sampleRouteCurveHeadings,
  SELECTED_3D_ALTITUDE_M,
  stepArticulatedHeading,
  SURFACE_3D_ALTITUDE_M,
  supports3dExtrusionModel,
} from '../utils/vehicle3dGeometry';
import {
  computeLongRangeOverlapScore,
  evaluateVehicleZoomVisibility,
  filterOverlappingLongRangeCandidates,
  isLongDistanceBusRecord,
  LONG_RANGE_CELL_PX,
  LONG_RANGE_ICON_ALTITUDE_M,
  LONG_RANGE_LABEL_ALTITUDE_M,
  type LongRangeCandidate,
  SHIP_ICON_ALTITUDE_M,
  TRAIN_ICON_ALTITUDE_M,
  URBAN_ICON_ALTITUDE_M,
  URBAN_LABEL_ALTITUDE_M,
} from '../utils/vehicleVisibility';
const MAX_VISIBLE_LABELS = 45;

/**
 * Parametri centralizzati per dimensione/densità pallini (modifica qui per testare):
 * - minRadius: raggio minimo nei centri affollati (es. Torino centro)
 * - maxRadiusFar: raggio massimo a zoom lontano (zoom <= 7)
 * - maxRadiusNear: raggio massimo a zoom regionale (zoom >= 11.5)
 * - zoomSlope: quanto velocemente cresce il raggio massimo zoomando
 * - distanceFactor: moltiplicatore sulla distanza in px dal mezzo più vicino (0.44 = zero sovrapposizioni)
 * - searchCellPx: raggio di ricerca vicini in px
 */
export const DOT_DENSITY_CONFIG = {
  minRadius: 1.3,
  maxRadiusFar: 3.6,
  maxRadiusNear: 3.9,   // ~15% in meno rispetto a 5.8
  zoomSlope: 0.42,      // tiene i pallini ~15% più piccoli anche a zoom 9.5–10
  distanceFactor: 0.35,
  searchCellPx: 20,
};

const SYNC_BLEND_MS = 850;
const FRAME_THROTTLE_MS = 120;
const WIDE_FRAME_THROTTLE_MS = 320;
const MOBILE_FRAME_THROTTLE_MS = 180;
const MOBILE_WIDE_THROTTLE_MS = 450;
const FAST_FRAME_THROTTLE_MS = 220;
const FAST_WIDE_THROTTLE_MS = 450;
const MOBILE_FAST_THROTTLE_MS = 300;
const MOBILE_FAST_WIDE_THROTTLE_MS = 600;

const VEHICLES_SRC = 'vehicles-source';
const CONES_SRC = 'vehicle-cones-source';
const MODELS_3D_SRC = 'vehicles-3d-source';

const LAYER_3D_MODELS = 'vehicles-3d-layer';
const LAYER_DOTS = 'vehicles-dots-layer';
const LAYER_SHADOWS = 'vehicles-shadows-layer';
const LAYER_CONES = 'vehicles-cones-layer';
const LAYER_BADGE_CIRCLES = 'vehicles-badge-circles-layer';
const LAYER_BADGE_TEXTS = 'vehicles-badge-texts-layer';
const LAYER_BADGE_TEXTS_SELECTED = 'vehicles-badge-texts-selected-layer';
const LAYER_CIRCLES = 'vehicles-circles-layer';
const LAYER_ICONS = 'vehicles-icons-layer';
const LAYER_LABELS = 'vehicles-labels-layer';

const ALL_VEHICLE_LAYERS = [
  LAYER_LABELS,
  LAYER_ICONS,
  LAYER_CIRCLES,
  LAYER_BADGE_TEXTS_SELECTED,
  LAYER_BADGE_TEXTS,
  LAYER_BADGE_CIRCLES,
  LAYER_CONES,
  LAYER_SHADOWS,
  LAYER_DOTS,
  LAYER_3D_MODELS,
];

interface TrackedVehicle {
  record: VehicleRecord;
  hash: number;
  metaKey: string;
  variant: IconVariant;
  badgeLabel: string;
  badgeColor: string;
  crownColor: string;
  spriteId: string;
  coneId: string;
  opBadge: OperatorLogoInfo | null;
  metroVisual: MetroLineVisual | null;
  cached3dFeatures?: GeoJSON.Feature[];
  cached3dLat?: number;
  cached3dLon?: number;
  cached3dHeading?: number;
  cached3dRearHeading?: number;
  cached3dSelected?: boolean;
  cached3dHovered?: boolean;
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
  cachedSimPath?: CompiledSimPath;
  cachedSimAnchorLat?: number;
  cachedSimAnchorLon?: number;
  cachedSimHeading?: number;
  cachedSimProj?: SimPathProjection | null;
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
}): { lat: number; lon: number; heading: number; isMoving: boolean } {
  const { item, nowMs, liveSimEnabled, simPath, nextStopEtaMs } = params;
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
  let proj: SimPathProjection | null = null;
  if (simPath) {
    if (
      item.cachedSimPath === simPath &&
      item.cachedSimAnchorLat === item.anchorLat &&
      item.cachedSimAnchorLon === item.anchorLon &&
      item.cachedSimHeading === rec.heading
    ) {
      proj = item.cachedSimProj ?? null;
    } else {
      const candidate = projectPointOntoSimPath(simPath, item.anchorLat, item.anchorLon, rec.heading);
      const alignedWithHeading =
        Math.abs(normalizeSignedDegrees(candidate.segBearing - rec.heading)) <= 75;
      proj = candidate.crossTrackMeters <= 450 && alignedWithHeading ? candidate : null;
      item.cachedSimPath = simPath;
      item.cachedSimAnchorLat = item.anchorLat;
      item.cachedSimAnchorLon = item.anchorLon;
      item.cachedSimHeading = rec.heading;
      item.cachedSimProj = proj;
    }
    if (proj) {
      distToNextStopMeters = Math.max(0, simPath.totalMeters - proj.distAlongMeters);
    }
  }

  const { speedMs, maxHorizonSec } = resolveLiveSimSpeedMs({
    record: rec,
    observedSpeedMs: item.observedSpeedMs,
    simDtSec: dtSec,
    nextStopEtaMs,
    distToNextStopMeters,
    nowEpochMs: Date.now(),
  });

  const clampedDt = Math.min(dtSec, maxHorizonSec);
  let simLat = item.anchorLat;
  let simLon = item.anchorLon;
  let movedOnPath = false;

  if (proj && simPath && speedMs > 0.4 && clampedDt > 0) {
    const travelMeters = speedMs * clampedDt;
    const projPt = advanceAlongSimPath(simPath, proj.distAlongMeters, 0);
    const stepped = advanceAlongSimPath(simPath, proj.distAlongMeters, travelMeters);
    simLat = item.anchorLat + (stepped.lat - projPt.lat);
    simLon = item.anchorLon + (stepped.lon - projPt.lon);
    if (Math.abs(normalizeSignedDegrees(stepped.heading - rec.heading)) <= 60) {
      heading = stepped.heading;
    }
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

const AGENCY_FALLBACK_PALETTE = [
  '#F59E0B',
  '#DC2626',
  '#2563EB',
  '#059669',
  '#7C3AED',
  '#EA580C',
  '#0891B2',
  '#DB2777',
];

function resolveAgencyBadgeColor(rec: VehicleRecord, metroColor?: string): string {
  if (metroColor) return metroColor;
  const op = resolveOperatorLogo({
    vehicleType: rec.type,
    operator: rec.meta?.operator,
    callsign: rec.callsign,
    line: rec.meta?.routeId,
    routeId: rec.meta?.rawRouteId,
    source: rec.meta?.source,
  });
  if (op?.ringColor) {
    return op.ringColor;
  }
  const key = (rec.meta?.source || rec.meta?.operator || rec.type).trim().toLowerCase();
  if (key && key !== rec.type) {
    let h = 0;
    for (let i = 0; i < key.length; i++) {
      h = (h * 31 + key.charCodeAt(i)) >>> 0;
    }
    return AGENCY_FALLBACK_PALETTE[h % AGENCY_FALLBACK_PALETTE.length];
  }
  return CATEGORY_THEMES[rec.type].hex;
}

function getContrastTextColor(hex: string): string {
  const clean = hex.trim().replace('#', '');
  if (clean.length !== 6) return '#FFFFFF';
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) return '#FFFFFF';
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.58 ? '#111827' : '#FFFFFF';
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
  trackingMode?: VehicleTrackingMode;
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

function VehicleLayerImpl({
  map,
  vehicles,
  mapStyle,
  selectedId,
  hoveredId,
  followSelected,
  show3dModels = true,
  showLabels = true,
  trackingMode,
  liveSimEnabled = true,
  apiHttpBase = '',
  whitelistVehicleIds,
  selectedRouteShape,
  onLiveTelemetry,
}: VehicleLayerProps) {
  const effectiveTrackingMode: VehicleTrackingMode =
    trackingMode ?? (liveSimEnabled ? 'livesim' : 'normal');
  const effectiveLiveSim = effectiveTrackingMode === 'livesim';
  const trackedRef = useRef<Map<string, TrackedVehicle>>(new Map());
  const simCacheRef = useRef<SimRouteCache>(new SimRouteCache());
  const selectedIdRef = useRef(selectedId);
  const hoveredIdRef = useRef(hoveredId);
  const followRef = useRef(followSelected);
  const mapStyleRef = useRef(mapStyle);
  const show3dModelsRef = useRef(show3dModels);
  const showLabelsRef = useRef(showLabels);
  const trackingModeRef = useRef<VehicleTrackingMode>(effectiveTrackingMode);
  const liveSimEnabledRef = useRef(effectiveLiveSim);
  const apiHttpBaseRef = useRef(apiHttpBase);
  const whitelistRef = useRef(whitelistVehicleIds);
  const selectedRouteShapeRef = useRef(selectedRouteShape);
  const onLiveTelemetryRef = useRef(onLiveTelemetry);
  const dirtyRef = useRef(true);
  const forceImmediateRef = useRef(false);
  const scheduleTickRef = useRef<() => void>(() => {});
  const hasPrimaryLongRangeRef = useRef(false);

  const markDirty = () => {
    dirtyRef.current = true;
    scheduleTickRef.current();
  };

  selectedIdRef.current = selectedId;
  hoveredIdRef.current = hoveredId;
  followRef.current = followSelected;
  mapStyleRef.current = mapStyle;
  show3dModelsRef.current = show3dModels;
  showLabelsRef.current = showLabels;
  trackingModeRef.current = effectiveTrackingMode;
  liveSimEnabledRef.current = effectiveLiveSim;
  apiHttpBaseRef.current = apiHttpBase;
  whitelistRef.current = whitelistVehicleIds;
  useEffect(() => {
    markDirty();
  }, [show3dModels, showLabels]);
  useEffect(() => {
    if (!effectiveLiveSim) {
      simCacheRef.current.abortAndClear();
    }
    markDirty();
  }, [effectiveTrackingMode, effectiveLiveSim]);
  useEffect(() => {
    if (effectiveLiveSim && selectedId && selectedRouteShape && selectedRouteShape.length >= 2) {
      const sel = trackedRef.current.get(selectedId);
      if (sel) {
        simCacheRef.current.setPath(sel.simRouteKey, selectedRouteShape);
      }
    }
    markDirty();
  }, [effectiveLiveSim, selectedId, selectedRouteShape]);
  selectedRouteShapeRef.current = selectedRouteShape;
  onLiveTelemetryRef.current = onLiveTelemetry;

  // Trigger an immediate frame update when selection/style/whitelist/shape changes (not on hover!)
  useEffect(() => {
    forceImmediateRef.current = true;
    markDirty();
  }, [selectedId, mapStyle, whitelistVehicleIds, selectedRouteShape]);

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
          maxzoom: 14,
          buffer: 32,
        });
      }
      if (!map.getSource(CONES_SRC)) {
        map.addSource(CONES_SRC, {
          type: 'geojson',
          data: EMPTY_FC,
          maxzoom: 14,
          buffer: 32,
        });
      }
      if (!map.getSource(MODELS_3D_SRC)) {
        map.addSource(MODELS_3D_SRC, {
          type: 'geojson',
          data: EMPTY_FC,
          maxzoom: 14,
          buffer: 32,
          tolerance: 0.5,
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
              'fill-extrusion-opacity': VEHICLE_BADGE_STYLE.extrusionOpacity,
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
              'circle-stroke-color': '#18181B',
              'circle-stroke-width': 1.0,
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

      if (!map.getLayer(LAYER_BADGE_CIRCLES)) {
        map.addLayer(
          {
            id: LAYER_BADGE_CIRCLES,
            type: 'circle',
            source: VEHICLES_SRC,
            filter: ['==', ['get', 'mode'], 'badge'],
            layout: {
              'circle-sort-key': ['*', -1, ['get', 'priority']],
            },
            paint: {
              'circle-radius': ['get', 'badgeRadius'],
              'circle-color': ['get', 'color'],
              'circle-stroke-color': VEHICLE_BADGE_STYLE.circleStrokeColor,
              'circle-stroke-width': VEHICLE_BADGE_STYLE.circleStrokeWidth,
            },
          },
          OVERLAY_ANCHORS.VEHICLES,
        );
      }

      if (!map.getLayer(LAYER_BADGE_TEXTS)) {
        map.addLayer(
          {
            id: LAYER_BADGE_TEXTS,
            type: 'symbol',
            source: VEHICLES_SRC,
            filter: ['all', ['==', ['get', 'mode'], 'badge'], ['!=', ['get', 'isSelected'], 1]],
            layout: {
              'text-field': ['get', 'badgeText'],
              'text-font': VEHICLE_BADGE_STYLE.textFont,
              'text-size': ['get', 'badgeTextSize'],
              'text-allow-overlap': false,
              'text-ignore-placement': false,
              'text-padding': 1,
              'symbol-sort-key': ['*', -1, ['get', 'priority']],
            },
            paint: {
              'text-color': ['get', 'badgeFgColor'],
            },
          },
          OVERLAY_ANCHORS.VEHICLES,
        );
      }

      if (!map.getLayer(LAYER_BADGE_TEXTS_SELECTED)) {
        map.addLayer(
          {
            id: LAYER_BADGE_TEXTS_SELECTED,
            type: 'symbol',
            source: VEHICLES_SRC,
            filter: ['all', ['==', ['get', 'mode'], 'badge'], ['==', ['get', 'isSelected'], 1]],
            layout: {
              'text-field': ['get', 'badgeText'],
              'text-font': VEHICLE_BADGE_STYLE.textFont,
              'text-size': ['get', 'badgeTextSize'],
              'text-allow-overlap': true,
              'text-ignore-placement': true,
            },
            paint: {
              'text-color': ['get', 'badgeFgColor'],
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

        markDirty();
      } catch {
        // Style JSON may still be initializing; style.load / styledata below will retry.
      }
    };

    interface IncrementalDiffState {
      initialized: boolean;
      sigs: Map<string, string>;
    }
    const vehicleDiffState: IncrementalDiffState = { initialized: false, sigs: new Map() };
    const coneDiffState: IncrementalDiffState = { initialized: false, sigs: new Map() };

    const resetDiffStates = () => {
      vehicleDiffState.initialized = false;
      vehicleDiffState.sigs.clear();
      coneDiffState.initialized = false;
      coneDiffState.sigs.clear();
    };

    const syncGeoJsonIncremental = (
      src: GeoJSONSource,
      features: GeoJSON.Feature[],
      state: IncrementalDiffState,
      makeSig: (f: GeoJSON.Feature) => string,
    ) => {
      const hasUpdateData =
        typeof (src as GeoJSONSource & { updateData?: unknown }).updateData === 'function';
      if (!state.initialized || !hasUpdateData) {
        state.sigs.clear();
        for (let i = 0; i < features.length; i++) {
          const f = features[i];
          const pid = String(f.properties?.pickId ?? '');
          if (pid) state.sigs.set(pid, makeSig(f));
        }
        state.initialized = true;
        src.setData({ type: 'FeatureCollection', features });
        return;
      }

      const seen = new Set<string>();
      const add: GeoJSON.Feature[] = [];
      const update: GeoJSON.Feature[] = [];

      for (let i = 0; i < features.length; i++) {
        const f = features[i];
        const pid = String(f.properties?.pickId ?? '');
        if (!pid) continue;
        seen.add(pid);
        const sig = makeSig(f);
        const prevSig = state.sigs.get(pid);
        if (prevSig === undefined) {
          add.push(f);
          state.sigs.set(pid, sig);
        } else if (prevSig !== sig) {
          // Use full-feature replacement via remove+add fallback-safe properties update?
          // MapLibre v5 GeoJSONSource.updateData accepts `update` with { id, newGeometry, addOrUpdateProperties }
          const geom = f.geometry as GeoJSON.Point;
          update.push({
            type: 'Feature',
            id: pid,
            geometry: geom,
            properties: f.properties,
          });
          state.sigs.set(pid, sig);
        }
      }

      const remove: string[] = [];
      for (const prevId of state.sigs.keys()) {
        if (!seen.has(prevId)) {
          remove.push(prevId);
        }
      }
      for (let i = 0; i < remove.length; i++) {
        state.sigs.delete(remove[i]);
      }

      if (add.length === 0 && update.length === 0 && remove.length === 0) {
        return;
      }

      try {
        (src as GeoJSONSource & {
          updateData: (diff: {
            add?: GeoJSON.Feature[];
            update?: Array<{
              id: string;
              newGeometry?: GeoJSON.Geometry;
              addOrUpdateProperties?: Array<{ key: string; value: unknown }>;
            }>;
            remove?: string[];
          }) => void;
        }).updateData({
          ...(add.length > 0 ? { add } : {}),
          ...(update.length > 0
            ? {
                update: update.map((u) => ({
                  id: String(u.id),
                  newGeometry: u.geometry,
                  addOrUpdateProperties: Object.entries(u.properties ?? {}).map(([key, value]) => ({
                    key,
                    value,
                  })),
                })),
              }
            : {}),
          ...(remove.length > 0 ? { remove } : {}),
        });
      } catch {
        // Safe fallback to full setData if MapLibre rejects a diff payload
        state.sigs.clear();
        for (let i = 0; i < features.length; i++) {
          const f = features[i];
          const pid = String(f.properties?.pickId ?? '');
          if (pid) state.sigs.set(pid, makeSig(f));
        }
        src.setData({ type: 'FeatureCollection', features });
      }
    };

    const handleStyleLoadForVehicles = () => {
      resetDiffStates();
      setupLayers();
    };

    const handleStyleDataForVehicles = () => {
      try {
        if (!map.getStyle()) return;
        if (
          map.getSource(VEHICLES_SRC) &&
          map.getSource(CONES_SRC) &&
          map.getSource(MODELS_3D_SRC) &&
          ALL_VEHICLE_LAYERS.every((l) => map.getLayer(l))
        ) {
          return;
        }
        resetDiffStates();
        setupLayers();
      } catch {
        // Ignore mid-destroy style calls
      }
    };

    setupLayers();
    map.on('style.load', handleStyleLoadForVehicles);
    map.on('styledata', handleStyleDataForVehicles);

    // Real-time GPU interpolation & GeoJSON push loop (on-demand when idle/fast)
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

    const scheduleTick = () => {
      if (rafId !== 0) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      rafId = window.requestAnimationFrame(tick);
    };
    scheduleTickRef.current = scheduleTick;

    const tick = (nowMs: number) => {
      rafId = 0;
      if (typeof document !== 'undefined' && document.hidden) {
        return;
      }

      if (isCameraInteracting && !map.isMoving() && nowMs - interactionStartMs > 250) {
        isCameraInteracting = false;
        dirtyRef.current = true;
      }

      const forceNow = forceImmediateRef.current;

      // Pause background GeoJSON rebuilds while actively panning/zooming, without spinning a 60Hz no-op rAF loop.
      // `endInteraction` calls `markDirty()` as soon as the gesture finishes.
      if (!forceNow && (isCameraInteracting || (!followRef.current && map.isMoving()))) {
        if (!isCameraInteracting && dirtyRef.current) scheduleTick();
        return;
      }
      if (!dirtyRef.current && !forceNow) return;

      const activeTrackingMode = trackingModeRef.current;
      const isFastMode = activeTrackingMode === 'fast';
      const simEnabled = activeTrackingMode === 'livesim';
      const center = map.getCenter();
      const zoom = map.getZoom();
      const altitude = zoomToAltitudeMeters(zoom, center.lat);
      const isWideZoom = altitude > 40_000;
      const baseIntervalMs = isFastMode
        ? isCoarseMobile
          ? isWideZoom
            ? MOBILE_FAST_WIDE_THROTTLE_MS
            : MOBILE_FAST_THROTTLE_MS
          : isWideZoom
            ? FAST_WIDE_THROTTLE_MS
            : FAST_FRAME_THROTTLE_MS
        : isCoarseMobile
          ? isWideZoom
            ? MOBILE_WIDE_THROTTLE_MS
            : MOBILE_FRAME_THROTTLE_MS
          : isWideZoom
            ? WIDE_FRAME_THROTTLE_MS
            : FRAME_THROTTLE_MS;
      const densityPenaltyMs =
        !isFastMode && trackedRef.current.size > 120
          ? Math.min(200, Math.floor((trackedRef.current.size - 120) / 3))
          : 0;
      const minIntervalMs = baseIntervalMs + densityPenaltyMs;
      if (!forceNow && lastPushMs !== 0 && nowMs - lastPushMs < minIntervalMs) {
        scheduleTick();
        return;
      }

      const vehiclesSrc = map.getSource(VEHICLES_SRC) as GeoJSONSource | undefined;
      const conesSrc = map.getSource(CONES_SRC) as GeoJSONSource | undefined;
      const models3dSrc = map.getSource(MODELS_3D_SRC) as GeoJSONSource | undefined;
      if (!vehiclesSrc || !conesSrc) return;

      forceImmediateRef.current = false;
      dirtyRef.current = false;
      lastPushMs = nowMs;

      const pitchDeg = map.getPitch();
      const isSatellite = mapStyleRef.current === 'satellite';
      const is3dPitch = !isSatellite && (pitchDeg > 8 || mapStyleRef.current === '3d');
      const show3dSurfaceModels =
        !isFastMode &&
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

      const hasPrimaryLongRange = hasPrimaryLongRangeRef.current;
      const worldPx = 512 * Math.pow(2, zoom);
      const pxPerLon = worldPx / 360;
      const pxPerLat = pxPerLon / Math.max(0.15, Math.cos((center.lat * Math.PI) / 180));

      const zoomFactor =
        altitude > 1_200_000
          ? 0.56
          : altitude > 350_000
            ? 0.66
            : altitude > 80_000
              ? 0.76
              : altitude > 22_000
                ? 0.86
                : altitude > 8_000
                  ? 0.98
                  : 1.12;

      let labelBudget = isCoarseMobile ? 22 : MAX_VISIBLE_LABELS;
      let surface3dBudget = isCoarseMobile ? 24 : MAX_SURFACE_3D_MODELS;
      const vehicleFeatures: GeoJSON.Feature[] = [];
      const coneFeatures: GeoJSON.Feature[] = [];
      const models3dFeatures: GeoJSON.Feature[] = [];
      const longRangeCandidates: Array<LongRangeCandidate<GeoJSON.Feature>> = [];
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

        const vis = evaluateVehicleZoomVisibility({
          record: rec,
          altitude,
          hasPrimaryLongRange,
          hash: item.hash,
          isSelected,
          isHovered,
          isExplicitlyWhitelisted,
        });
        if (!vis.visible) {
          continue;
        }

        const {
          isLongDistanceBus,
          isUrban,
          isTrain,
          isLongRangeSurface,
          isShip,
          showIcon,
          wantsLongRangeLabel,
        } = vis;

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

        const simEntry = simEnabled ? simCacheRef.current.get(item.simRouteKey) : undefined;
        if (
          simEnabled &&
          !simEntry &&
          apiHttpBaseRef.current &&
          (isSelected || altitude <= 30_000) &&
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

        // In normal & fast modes, snap directly to latest GPS coordinates without interpolation/extrapolation;
        // continuous movement animation is reserved exclusively for LiveSim.
        const evalPos = !simEnabled
          ? { lat: rec.lat, lon: rec.lon, heading: rec.heading, isMoving: false }
          : evaluateVehiclePosition({
              item,
              nowMs,
              liveSimEnabled: true,
              simPath: simEntry?.path,
              nextStopEtaMs: simEntry?.nextStopEtaMs,
            });
        const lat = evalPos.lat;
        const lon = evalPos.lon;
        if (evalPos.isMoving) {
          anyMoving = true;
        }
        let heading = evalPos.heading;

        // Articulated rear-car kinematics: animate curves in LiveSim, or align statically to selected route in normal 3D
        let rearHeading = heading;
        if (!isFastMode && (rec.type === 'tram' || rec.type === 'train')) {
          if (simEnabled) {
            const artDtSec = Math.max(0, Math.min(1, (nowMs - item.lastArticulationTimeMs) / 1000));
            item.lastArticulationTimeMs = nowMs;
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
          }

          if (
            isSelected &&
            selectedRouteShapeRef.current &&
            selectedRouteShapeRef.current.length >= 2
          ) {
            const curve = sampleRouteCurveHeadings(
              selectedRouteShapeRef.current,
              lat,
              lon,
              rec.type === 'train' ? 18 : 11,
              rec.type === 'train' ? 22 : 11,
              heading,
            );
            if (curve) {
              heading = curve.frontHeading;
              rearHeading = curve.rearHeading;
            }
          }
        }

        const opBadge = item.opBadge;
        const metroVisual = item.metroVisual;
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
            const canReuse3d =
              item.cached3dFeatures &&
              item.cached3dLat !== undefined &&
              item.cached3dLon !== undefined &&
              item.cached3dHeading !== undefined &&
              item.cached3dRearHeading !== undefined &&
              Math.abs(lat - item.cached3dLat) < 4e-6 &&
              Math.abs(lon - item.cached3dLon) < 4e-6 &&
              Math.abs(heading - item.cached3dHeading) < 1 &&
              Math.abs(rearHeading - item.cached3dRearHeading) < 1 &&
              item.cached3dSelected === isSelected &&
              item.cached3dHovered === isHovered;

            if (canReuse3d) {
              for (let k = 0; k < item.cached3dFeatures!.length; k++) {
                models3dFeatures.push(item.cached3dFeatures![k]);
              }
            } else {
              const built = buildVehicle3dFeatures({
                id,
                type: rec.type,
                lat,
                lon,
                heading,
                rearHeading,
                isSelected,
                isHovered,
                shipSize: rec.meta?.shipSize,
                mainColor: item.badgeColor,
                crownColor: item.crownColor,
              });
              item.cached3dFeatures = built;
              item.cached3dLat = lat;
              item.cached3dLon = lon;
              item.cached3dHeading = heading;
              item.cached3dRearHeading = rearHeading;
              item.cached3dSelected = isSelected;
              item.cached3dHovered = isHovered;
              for (let k = 0; k < built.length; k++) {
                models3dFeatures.push(built[k]);
              }
            }
          }
        }

        const highlightMult = isSelected ? 1.32 : isHovered ? 1.15 : 1.0;
        const isCircleType =
          isUprightCircleType(rec.type) ||
          Boolean(opBadge) ||
          (!is3dPitch && rec.type === 'train');

        let mode: 'dot' | 'circle' | 'badge' | 'dir' | 'none' = 'dot';
        if (showIcon) {
          if (wants3dBox && (rec.type === 'train' || rec.type === 'ship')) {
            mode = 'none';
          } else if (isCircleType) {
            mode = opBadge ? 'circle' : 'badge';
          } else {
            mode = 'dir';
          }
        }

        // Select cached badge color or default directional icon
        const badgeColor = item.badgeColor;
        let spriteId = item.spriteId;
        if (mode === 'circle' && opBadge && !map.hasImage(spriteId)) {
          spriteId = ensureOperatorSprite(map, opBadge.key);
          item.spriteId = spriteId;
        }

        const isRotatedSprite = mode === 'dir';
        const baseScale =
          zoomFactor *
          getVariantScaleMultiplier(item.variant) *
          highlightMult *
          (isCircleType ? 0.88 : 0.92);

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
            (wants3dBox && (rec.type === 'train' || rec.type === 'ship')) ||
            (wantsLongRangeLabel && labelBudget > 0) ||
            (!isCircleType &&
              (rec.type === 'aircraft' || rec.type === 'ship'
                ? isLongRangeLabelZoom
                : isUrbanLabelZoom) &&
              labelBudget > 0));
        if (
          wantsLabel &&
          !isSelected &&
          !isHovered &&
          !(wants3dBox && (rec.type === 'train' || rec.type === 'ship'))
        ) {
          labelBudget--;
        }

        const shouldDeoverlapLongRange =
          isLongRangeSurface &&
          showIcon &&
          !wants3dBox &&
          altitude > 14_000;

        let longRangePt: { x: number; y: number } | null = null;
        let longRangeScore = 0;
        if (shouldDeoverlapLongRange) {
          longRangePt = {
            x: (lon - center.lng) * pxPerLon,
            y: -(lat - center.lat) * pxPerLat,
          };
          longRangeScore = computeLongRangeOverlapScore({
            record: rec,
            isLongDistanceBus,
            hash: item.hash,
            isSelected,
            isHovered,
            isExplicitlyWhitelisted,
          });
        }

        let pushedCircleFeature: GeoJSON.Feature | undefined;
        {
          const cleanBadgeText =
            item.badgeLabel.trim().slice(0, 5) ||
            (rec.type === 'metro' ? 'M' : rec.type === 'tram' ? 'T' : rec.type === 'train' ? 'TR' : 'B');
          const baseFontSize =
            cleanBadgeText.length <= 2
              ? 9.0
              : cleanBadgeText.length === 3
                ? 7.8
                : cleanBadgeText.length === 4
                  ? 6.5
                  : 5.5;
          const badgeRadius = Math.max(5.5, Math.min(8.6, 12.2 * baseScale));
          const badgeTextSize = Math.max(6.2, Math.min(11.4, baseFontSize * (baseScale / 0.86)));
          const badgeFgColor = metroVisual?.fgHex || getContrastTextColor(badgeColor);

          let mapLabel = item.badgeLabel;
          if (wants3dBox && rec.type === 'train') {
            const numMatch = (rec.callsign || '').match(/\b(\d{2,5})\b/);
            if (numMatch && !item.badgeLabel.includes(numMatch[1])) {
              mapLabel = `${item.badgeLabel} ${numMatch[1]}`.trim();
            }
          }

          pushedCircleFeature = {
            type: 'Feature',
            geometry: {
              type: 'Point',
              coordinates: [lon, lat],
            },
            properties: {
              pickId: id,
              mode,
              isSelected: isSelected ? 1 : 0,
              spriteId,
              heading: isRotatedSprite ? heading : 0,
              iconScale: baseScale,
              iconOffset: liftPx !== 0 ? [0, liftPx] : [0, 0],
              badgeRadius,
              badgeText: cleanBadgeText,
              badgeTextSize,
              badgeFgColor,
              dotSize: isSelected ? 7.5 : isHovered ? 6 : isUrban && !showIcon ? 2.6 : 3.8,
              color: badgeColor,
              hasShadow: isAirborneAircraft && mode === 'dir' ? 1 : 0,
              shadowRadius: isSelected ? 6.5 : 4.6,
              label: wantsLabel && mode !== 'badge' ? mapLabel : '',
              priority: getCirclePriority(rec.type, isSelected, isHovered),
            },
          };
          if (!shouldDeoverlapLongRange || isSelected || isHovered || isExplicitlyWhitelisted) {
            vehicleFeatures.push(pushedCircleFeature);
          }
        }

        // Apple/iPhone-Maps-style radial heading fan cone: always visible for trains/long-distance coaches and close-up transit circles
        const showTrainCone =
          !isFastMode &&
          isLongRangeSurface &&
          showIcon &&
          !wants3dBox;
        const showUrbanCone =
          !isFastMode &&
          !isLongRangeSurface &&
          (mode === 'circle' || mode === 'badge') &&
          (isSelected || altitude <= 8_000);
        let pushedConeFeature: GeoJSON.Feature | undefined;
        if ((showTrainCone || showUrbanCone) && item.coneId) {
          pushedConeFeature = {
            type: 'Feature',
            geometry: {
              type: 'Point',
              coordinates: [lon, lat],
            },
            properties: {
              pickId: id,
              coneId: item.coneId,
              heading,
              coneScale: baseScale * (isSelected ? 1.48 : 1.32),
            },
          };
          if (!shouldDeoverlapLongRange || isSelected || isHovered || isExplicitlyWhitelisted) {
            coneFeatures.push(pushedConeFeature);
          }
        }

        if (shouldDeoverlapLongRange && longRangePt) {
          const isPinned = isSelected || isHovered || isExplicitlyWhitelisted;
          longRangeCandidates.push({
            x: longRangePt.x,
            y: longRangePt.y,
            score: longRangeScore,
            isPinned,
            feature: isPinned ? undefined : pushedCircleFeature,
            coneFeature: isPinned ? undefined : pushedConeFeature,
          });
        }

        if (
          (mode === 'circle' || mode === 'badge') &&
          !isLongDistanceBus &&
          pushedCircleFeature &&
          altitude > CIRCLE_UNIFORM_ALTITUDE_M
        ) {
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
        const buckets = new Map<number, typeof circleCandidates>();

        for (const c of circleCandidates) {
          const gy = Math.floor(c.lat / cellDegLat);
          const gx = Math.floor(c.lon / cellDegLon);
          const key = ((gy + 32768) << 16) | ((gx + 32768) & 0xffff);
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
            const props = c.feature.properties!;
            const demoteThreshold = altitude >= 4_200 ? 1 : 2;
            if (
              props.mode === 'badge' &&
              !c.isSelected &&
              !c.isHovered &&
              group.length > 1 &&
              rank >= demoteThreshold
            ) {
              props.mode = 'dot';
              props.dotSize = 3.6;
              if (c.coneFeature) {
                c.coneFeature.properties!.coneScale = 0;
              }
              continue;
            }
            const mult = computeDynamicCircleScale({
              altitudeM: altitude,
              cellCount: group.length,
              cellRank: rank,
              vehicleType: c.type,
              isSelected: c.isSelected,
              isHovered: c.isHovered,
            });
            if (mult !== 1) {
              props.iconScale = c.baseScale * mult;
              if (typeof props.badgeRadius === 'number') {
                props.badgeRadius = Math.max(5.0, Math.min(13.6, props.badgeRadius * mult));
              }
              if (typeof props.badgeTextSize === 'number') {
                props.badgeTextSize = Math.max(6.0, Math.min(11.4, props.badgeTextSize * mult));
              }
              if (c.coneFeature) {
                c.coneFeature.properties!.coneScale =
                  c.baseScale * mult * (c.isSelected ? 1.48 : 1.32);
              }
            }
            if (!c.isSelected && !c.isHovered && rank === 0 && group.length > 1) {
              props.priority = getCirclePriority(c.type, false, false) + 2;
            }
          }
        }
      }

      for (const entry of filterOverlappingLongRangeCandidates(
        longRangeCandidates,
        LONG_RANGE_CELL_PX,
      )) {
        if (entry.feature) vehicleFeatures.push(entry.feature);
        if (entry.coneFeature) coneFeatures.push(entry.coneFeature);
      }

      // Zoom + nearest-neighbor adaptive dot sizing (parametri in DOT_DENSITY_CONFIG in alto):
      const zoomDotMax = Math.max(
        DOT_DENSITY_CONFIG.maxRadiusFar,
        Math.min(
          DOT_DENSITY_CONFIG.maxRadiusNear,
          DOT_DENSITY_CONFIG.maxRadiusFar + (zoom - 7) * DOT_DENSITY_CONFIG.zoomSlope,
        ),
      );
      const DOT_MIN_R = DOT_DENSITY_CONFIG.minRadius;
      const DOT_CELL_PX = DOT_DENSITY_CONFIG.searchCellPx;
      type SpatialPt = {
        props: Record<string, unknown>;
        x: number;
        y: number;
        gx: number;
        gy: number;
        isDot: boolean;
        pinned: boolean;
      };
      const packGridKey = (gx: number, gy: number) => ((gx + 32768) << 16) | ((gy + 32768) & 0xffff);
      const ptBuckets = new Map<number, SpatialPt[]>();
      const dotEntries: SpatialPt[] = [];
      for (let i = 0; i < vehicleFeatures.length; i++) {
        const feat = vehicleFeatures[i];
        const props = feat.properties as Record<string, unknown> | null;
        if (!props || props.mode === 'none') continue;
        const coords = (feat.geometry as GeoJSON.Point).coordinates;
        const x = coords[0] * pxPerLon;
        const y = coords[1] * pxPerLat;
        const gx = Math.floor(x / DOT_CELL_PX);
        const gy = Math.floor(y / DOT_CELL_PX);
        const isDot = props.mode === 'dot';
        const entry: SpatialPt = {
          props,
          x,
          y,
          gx,
          gy,
          isDot,
          pinned: props.isSelected === 1 || props.pickId === activeHoveredId,
        };
        if (isDot) dotEntries.push(entry);
        const key = packGridKey(gx, gy);
        let bucket = ptBuckets.get(key);
        if (!bucket) {
          bucket = [];
          ptBuckets.set(key, bucket);
        }
        bucket.push(entry);
      }
      const maxSearchSq = DOT_CELL_PX * DOT_CELL_PX;
      for (let i = 0; i < dotEntries.length; i++) {
        const a = dotEntries[i];
        if (a.pinned) continue;
        let minDistSq = maxSearchSq;
        for (let dx = -1; dx <= 1; dx++) {
          for (let dy = -1; dy <= 1; dy++) {
            const bucket = ptBuckets.get(packGridKey(a.gx + dx, a.gy + dy));
            if (!bucket) continue;
            for (let j = 0; j < bucket.length; j++) {
              const b = bucket[j];
              if (b === a) continue;
              const rx = a.x - b.x;
              const ry = a.y - b.y;
              const dSq = rx * rx + ry * ry;
              if (dSq < minDistSq) minDistSq = dSq;
            }
          }
        }
        const nearestPx = Math.sqrt(minDistSq);
        const r = Math.max(
          DOT_MIN_R,
          Math.min(zoomDotMax, nearestPx * DOT_DENSITY_CONFIG.distanceFactor),
        );
        a.props.dotSize = Math.round(r * 10) / 10;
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
        scheduleTick();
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
      markDirty();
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
        markDirty();
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibility);
    }
    scheduleTick();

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
      map.off('style.load', handleStyleLoadForVehicles);
      map.off('styledata', handleStyleDataForVehicles);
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
    let anyPrimaryLongRange = false;

    for (const v of vehicles) {
      incomingIds.add(v.id);
      if (v.type === 'aircraft' || v.type === 'train' || isLongDistanceBusRecord(v)) {
        anyPrimaryLongRange = true;
      }
      const simRouteKey = buildVehicleSimRouteKey(v);
      activeSimKeys.add(simRouteKey);
      const existing = tracked.get(v.id);
      const metaKey = `${v.type}|${v.callsign}|${v.meta?.routeId || ''}|${v.meta?.rawRouteId || ''}|${v.meta?.operator || ''}|${v.meta?.source || ''}|${v.meta?.city || ''}`;
      const metaUnchanged = Boolean(
        existing &&
          existing.metaKey === metaKey &&
          (!existing.spriteId || map.hasImage(existing.spriteId)),
      );

      const nextVariant = metaUnchanged ? existing!.variant : resolveIconVariant(v);
      const nextBadgeLabel = metaUnchanged ? existing!.badgeLabel : extractVehicleBadgeLabel(v);
      const opBadge = metaUnchanged ? existing!.opBadge : resolveMapOperatorBadge(v);
      const metroVisual = metaUnchanged ? existing!.metroVisual : resolveMapMetroVisual(v);
      const nextBadgeColor = metaUnchanged
        ? existing!.badgeColor
        : resolveAgencyBadgeColor(v, metroVisual?.hex);
      const nextCrownColor = metaUnchanged
        ? existing!.crownColor
        : opBadge?.crownColor ||
          (!opBadge
            ? resolveOperatorLogo({
                vehicleType: v.type,
                operator: v.meta?.operator,
                callsign: v.callsign,
                line: v.meta?.routeId,
                routeId: v.meta?.rawRouteId,
                source: v.meta?.source,
              })?.crownColor
            : undefined) ||
          opBadge?.mainColor ||
          nextBadgeColor;
      const isCircle = isUprightCircleType(v.type) || Boolean(opBadge);
      const nextSpriteId = metaUnchanged
        ? existing!.spriteId
        : opBadge
          ? ensureOperatorSprite(map, opBadge.key)
          : isCircle
            ? ''
            : `veh:${nextVariant}`;
      const nextConeId =
        metaUnchanged && existing!.coneId && map.hasImage(existing!.coneId)
          ? existing!.coneId
          : v.type === 'bus' || v.type === 'tram' || v.type === 'metro' || v.type === 'train'
            ? ensureHeadingConeSprite(
                map,
                v.type,
                v.type === 'train' ? opBadge?.mainColor : nextBadgeColor,
              )
            : '';

      if (existing) {
        if (!metaUnchanged) {
          existing.cached3dFeatures = undefined;
        }
        existing.metaKey = metaKey;
        existing.variant = nextVariant;
        existing.badgeLabel = nextBadgeLabel;
        existing.badgeColor = nextBadgeColor;
        existing.crownColor = nextCrownColor;
        existing.spriteId = nextSpriteId;
        existing.coneId = nextConeId;
        existing.opBadge = opBadge;
        existing.metroVisual = metroVisual;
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
          if (trackingModeRef.current !== 'livesim') {
            existing.prevHeading = v.heading;
            existing.anchorLat = v.lat;
            existing.anchorLon = v.lon;
            existing.anchorTimeMs = nowMs;
            existing.offsetLat = 0;
            existing.offsetLon = 0;
            existing.rearHeading = v.heading;
          } else {
            const simEntry = liveSimEnabledRef.current ? simCache.get(simRouteKey) : undefined;
            const curPos = evaluateVehiclePosition({
              item: existing,
              nowMs,
              liveSimEnabled: liveSimEnabledRef.current,
              simPath: simEntry?.path,
              nextStopEtaMs: simEntry?.nextStopEtaMs,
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
        }
        existing.record = v;
      } else {
        tracked.set(v.id, {
          record: v,
          hash: computePriorityHash(v.id),
          metaKey,
          variant: nextVariant,
          badgeLabel: nextBadgeLabel,
          badgeColor: nextBadgeColor,
          crownColor: nextCrownColor,
          spriteId: nextSpriteId,
          coneId: nextConeId,
          opBadge,
          metroVisual,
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
    hasPrimaryLongRangeRef.current = anyPrimaryLongRange;
    simCache.pruneExcept(activeSimKeys);

    markDirty();
  }, [map, vehicles]);

  return null;
}

export const VehicleLayer = memo(VehicleLayerImpl);
