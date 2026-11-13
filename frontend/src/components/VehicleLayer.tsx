import { useEffect, useRef } from 'react';
import * as Cesium from 'cesium';
import type { MapStyle, VehicleRecord } from '../types';
import {
  computeSmoothDecay,
  extrapolatePosition,
  lerpHeadingDegrees,
} from '../utils/interpolation';
import { getVehicleModelUrlMap } from '../utils/proceduralModels';
import {
  CESIUM_STROKE_COLORS,
  CESIUM_VEHICLE_COLORS,
  extractVehicleBadgeLabel,
  getVehicleIconMap,
  resolveIconVariant,
  type IconVariant,
} from '../utils/vehicleIcons';

/** Regional/continental threshold for aircraft and ships */
const LONG_RANGE_ICON_ALTITUDE_M = 2_400_000;
/** City/metropolitan threshold for dense urban buses, trams, metro, and trains */
const URBAN_ICON_ALTITUDE_M = 120_000;
const TRAIN_ICON_ALTITUDE_M = 280_000;
/** Threshold below which vehicle name/line labels appear */
const LONG_RANGE_LABEL_ALTITUDE_M = 150_000;
const URBAN_LABEL_ALTITUDE_M = 36_000;
const MAX_VISIBLE_LABELS = 90;
/** Thresholds for 3D procedural vehicle models in '3d' map mode */
const AIRCRAFT_3D_ALTITUDE_M = 350_000;
const LONG_RANGE_3D_ALTITUDE_M = 55_000;
const URBAN_3D_ALTITUDE_M = 16_000;
const MAX_ACTIVE_3D_AIRCRAFT = 30;
const MAX_ACTIVE_3D_GROUND = 35;
/** Smooth position & heading blend duration in ms after each snapshot */
const SYNC_BLEND_MS = 850;
/** Occlude vehicles on the opposite side of Earth (>2,500 km), never clip nearby vehicles */
const DEPTH_TEST_BYPASS_DISTANCE_M = 2_500_000;

interface TrackedVehicle {
  record: VehicleRecord;
  hash: number;
  variant: IconVariant;
  badgeLabel: string;
  anchorLat: number;
  anchorLon: number;
  anchorTimeMs: number;
  offsetLat: number;
  offsetLon: number;
  prevHeading: number;
  point: Cesium.PointPrimitive;
  billboard: Cesium.Billboard;
  label: Cesium.Label;
  model: Cesium.Model | null;
  modelVariant: IconVariant | null;
  modelRequested: boolean;
  disposed: boolean;
}

interface VehicleLayerProps {
  viewer: Cesium.Viewer;
  vehicles: VehicleRecord[];
  mapStyle: MapStyle;
  selectedId: string | null;
  hoveredId: string | null;
  followSelected: boolean;
  onLiveTelemetry?: (vehicle: VehicleRecord | null) => void;
}

function hashVehicleId(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Deterministic altitude-based density thinning:
 * when zoomed far out, hide trains and urban transit completely and show only larger aircraft and ships.
 */
function shouldKeepAtAltitude(hash: number, type: VehicleRecord['type'], camAlt: number): boolean {
  if (type === 'bus' || type === 'tram' || type === 'metro') {
    if (camAlt > 140_000) return false;
    if (camAlt > 65_000) return hash % 4 === 0;
    if (camAlt > 35_000) return hash % 2 === 0;
    return true;
  }
  if (type === 'train') {
    if (camAlt > 320_000) return false;
    if (camAlt > 160_000) return hash % 2 === 0;
    return true;
  }
  // Aircraft & ships remain visible at high altitude with gentle thinning at global scale
  if (camAlt > 5_000_000) return hash % 5 === 0;
  if (camAlt > 2_200_000) return hash % 3 === 0;
  if (camAlt > 900_000) return hash % 2 === 0;
  return true;
}

function shouldShowDetailedIcon(record: VehicleRecord, cameraAltitude: number): boolean {
  if (record.type === 'aircraft' || record.type === 'ship') {
    return cameraAltitude < LONG_RANGE_ICON_ALTITUDE_M;
  }
  if (record.type === 'train') {
    return cameraAltitude < TRAIN_ICON_ALTITUDE_M;
  }
  return cameraAltitude < URBAN_ICON_ALTITUDE_M;
}

function shouldShowBadgeLabel(record: VehicleRecord, cameraAltitude: number): boolean {
  if (record.type === 'aircraft' || record.type === 'ship' || record.type === 'train') {
    return cameraAltitude < LONG_RANGE_LABEL_ALTITUDE_M;
  }
  return cameraAltitude < URBAN_LABEL_ALTITUDE_M;
}

function shouldShow3DModel(
  record: VehicleRecord,
  cameraAltitude: number,
  mapStyle: MapStyle,
): boolean {
  if (mapStyle !== '3d') return false;
  if (record.type === 'aircraft') {
    return cameraAltitude < AIRCRAFT_3D_ALTITUDE_M;
  }
  if (record.type === 'ship' || record.type === 'train') {
    return cameraAltitude < LONG_RANGE_3D_ALTITUDE_M;
  }
  return cameraAltitude < URBAN_3D_ALTITUDE_M;
}

export function VehicleLayer({
  viewer,
  vehicles,
  mapStyle,
  selectedId,
  hoveredId,
  followSelected,
  onLiveTelemetry,
}: VehicleLayerProps) {
  const pointsRef = useRef<Cesium.PointPrimitiveCollection | null>(null);
  const billboardsRef = useRef<Cesium.BillboardCollection | null>(null);
  const labelsRef = useRef<Cesium.LabelCollection | null>(null);
  const trackedRef = useRef<Map<string, TrackedVehicle>>(new Map());

  const mapStyleRef = useRef(mapStyle);
  const selectedIdRef = useRef(selectedId);
  const hoveredIdRef = useRef(hoveredId);
  const followSelectedRef = useRef(followSelected);
  const onLiveTelemetryRef = useRef(onLiveTelemetry);

  mapStyleRef.current = mapStyle;
  selectedIdRef.current = selectedId;
  hoveredIdRef.current = hoveredId;
  followSelectedRef.current = followSelected;
  onLiveTelemetryRef.current = onLiveTelemetry;

  useEffect(() => {
    if (viewer.isDestroyed()) return;

    const points = new Cesium.PointPrimitiveCollection();
    const billboards = new Cesium.BillboardCollection({ scene: viewer.scene });
    const labels = new Cesium.LabelCollection({ scene: viewer.scene });

    viewer.scene.primitives.add(points);
    viewer.scene.primitives.add(billboards);
    viewer.scene.primitives.add(labels);

    pointsRef.current = points;
    billboardsRef.current = billboards;
    labelsRef.current = labels;

    const tracked = trackedRef.current;
    const modelUrls = getVehicleModelUrlMap();
    const scratchCartesian = new Cesium.Cartesian3();
    const scratchCarto = new Cesium.Cartographic();
    const scratchHpr = new Cesium.HeadingPitchRoll();
    const scratchMatrix = new Cesium.Matrix4();
    let lastTelemetryEmit = 0;

    const removePreUpdate = viewer.scene.preUpdate.addEventListener(() => {
      if (viewer.isDestroyed()) return;

      const camAlt = viewer.camera.positionCartographic.height;
      const camHeading = viewer.camera.heading;
      const camPos = viewer.camera.positionWC;
      const nowMs = performance.now();
      const activeMapStyle = mapStyleRef.current;
      const activeSelectedId = selectedIdRef.current;
      const activeHoveredId = hoveredIdRef.current;

      // 80x80 crisp icons rendered near 1:2 HiDPI pixel ratio to eliminate WebGL minification jaggedness
      const baseScale =
        camAlt < 12_000
          ? 0.54
          : camAlt < 60_000
            ? 0.48
            : camAlt < 400_000
              ? 0.44
              : 0.4;

      let activeLabels = 0;
      let activeAircraft3D = 0;
      let activeGround3D = 0;

      for (const item of tracked.values()) {
        const elapsedMs = Math.max(0, nowMs - item.anchorTimeMs);
        const dtSec = elapsedMs / 1000;

        const extrapolated = extrapolatePosition(
          item.anchorLat,
          item.anchorLon,
          item.record.speed,
          item.record.heading,
          dtSec,
        );

        const decay = computeSmoothDecay(elapsedMs, SYNC_BLEND_MS);
        const lat = extrapolated.lat + item.offsetLat * decay;
        const lon = extrapolated.lon + item.offsetLon * decay;
        const heading = lerpHeadingDegrees(
          item.prevHeading,
          item.record.heading,
          1 - decay,
        );

        let terrainOffset = 0;
        if (camAlt < 350_000) {
          Cesium.Cartographic.fromDegrees(lon, lat, 0, scratchCarto);
          terrainOffset = Math.max(0, viewer.scene.globe.getHeight(scratchCarto) ?? 0);
        }

        const visualAlt =
          item.record.type === 'aircraft'
            ? Math.max(terrainOffset + 80, item.record.altitude)
            : terrainOffset + 10;

        Cesium.Cartesian3.fromDegrees(lon, lat, visualAlt, undefined, scratchCartesian);

        const isSelected = item.record.id === activeSelectedId;
        const isHovered = item.record.id === activeHoveredId;
        const visibleByZoom =
          isSelected ||
          isHovered ||
          shouldKeepAtAltitude(item.hash, item.record.type, camAlt);

        if (!visibleByZoom) {
          if (item.model) item.model.show = false;
          item.billboard.show = false;
          item.point.show = false;
          item.label.show = false;
          continue;
        }

        const distToCam = Cesium.Cartesian3.distance(camPos, scratchCartesian);
        const isNearCamera = distToCam < Math.max(camAlt * 2.4, 22_000);

        const isAir = item.record.type === 'aircraft';
        const has3DQuota = isAir
          ? activeAircraft3D < MAX_ACTIVE_3D_AIRCRAFT
          : activeGround3D < MAX_ACTIVE_3D_GROUND;

        const wants3D =
          shouldShow3DModel(item.record, camAlt, activeMapStyle) &&
          (isSelected || isHovered || (isNearCamera && has3DQuota));

        if (wants3D) {
          if (isAir) activeAircraft3D += 1;
          else activeGround3D += 1;

          // If variant changed (e.g. helicopter flag resolved), drop stale model
          if (item.model && item.modelVariant !== item.variant) {
            viewer.scene.primitives.remove(item.model);
            item.model = null;
            item.modelVariant = null;
            item.modelRequested = false;
          }

          if (!item.model && !item.modelRequested) {
            item.modelRequested = true;
            const requestedVariant = item.variant;
            Cesium.Model.fromGltfAsync({
              url: modelUrls[requestedVariant],
              id: item.record.id,
              minimumPixelSize: isAir ? 42 : 28,
              maximumScale: isAir ? 380 : 6,
              scale: isSelected ? 1.35 : 1.0,
            })
              .then((loadedModel) => {
                if (item.disposed || viewer.isDestroyed()) {
                  loadedModel.destroy();
                  return;
                }
                loadedModel.show = mapStyleRef.current === '3d';
                viewer.scene.primitives.add(loadedModel);
                item.model = loadedModel;
                item.modelVariant = requestedVariant;
              })
              .catch(() => {
                item.modelRequested = false;
              });
          }
        } else if (item.model) {
          viewer.scene.primitives.remove(item.model);
          item.model = null;
          item.modelVariant = null;
          item.modelRequested = false;
        }

        const showing3D = Boolean(wants3D && item.model && item.model.ready);

        if (showing3D && item.model) {
          scratchHpr.heading = Cesium.Math.toRadians(heading) - Cesium.Math.PI_OVER_TWO;
          scratchHpr.pitch = 0;
          scratchHpr.roll = 0;
          Cesium.Transforms.headingPitchRollToFixedFrame(
            scratchCartesian,
            scratchHpr,
            undefined,
            undefined,
            scratchMatrix,
          );
          Cesium.Matrix4.clone(scratchMatrix, item.model.modelMatrix);
          item.model.scale = isSelected ? 1.35 : isHovered ? 1.18 : 1.0;
          item.model.show = true;

          item.billboard.show = false;
          item.point.show = false;
        } else {
          if (item.model) {
            item.model.show = false;
          }
          const useBillboard =
            isSelected || isHovered || shouldShowDetailedIcon(item.record, camAlt);

          if (useBillboard) {
            item.point.show = false;
            item.billboard.show = true;
            item.billboard.position = scratchCartesian;
            item.billboard.rotation = camHeading - Cesium.Math.toRadians(heading);
            item.billboard.scale = isSelected
              ? baseScale * 1.38
              : isHovered
                ? baseScale * 1.2
                : item.record.type === 'aircraft'
                  ? baseScale * 1.08
                  : baseScale;
          } else {
            item.billboard.show = false;
            item.point.show = true;
            item.point.position = scratchCartesian;
            item.point.pixelSize =
              camAlt > 320_000
                ? item.record.type === 'aircraft'
                  ? 7.5
                  : 6.5
                : item.record.type === 'aircraft'
                  ? 5.8
                  : 4.4;
            item.point.outlineWidth = 1.4;
          }
        }

        const showLabel =
          Boolean(item.badgeLabel) &&
          (isSelected ||
            isHovered ||
            (shouldShowBadgeLabel(item.record, camAlt) &&
              isNearCamera &&
              activeLabels < MAX_VISIBLE_LABELS));

        if (showLabel) {
          activeLabels += 1;
          item.label.show = true;
          item.label.position = scratchCartesian;
        } else {
          item.label.show = false;
        }

        if (isSelected) {
          if (followSelectedRef.current) {
            const followAlt = Math.min(Math.max(camAlt, 1_800), 180_000);
            viewer.camera.setView({
              destination: Cesium.Cartesian3.fromDegrees(lon, lat, followAlt),
              orientation: {
                heading: viewer.camera.heading,
                pitch: Cesium.Math.toRadians(-90),
                roll: 0,
              },
            });
          }

          if (nowMs - lastTelemetryEmit > 100) {
            lastTelemetryEmit = nowMs;
            onLiveTelemetryRef.current?.({
              ...item.record,
              lat,
              lon,
              heading,
            });
          }
        }
      }

      if (!activeSelectedId && nowMs - lastTelemetryEmit > 250) {
        lastTelemetryEmit = nowMs;
        onLiveTelemetryRef.current?.(null);
      }
    });

    return () => {
      removePreUpdate();
      for (const item of tracked.values()) {
        item.disposed = true;
        if (item.model && !viewer.isDestroyed()) {
          viewer.scene.primitives.remove(item.model);
        }
      }
      tracked.clear();
      if (!viewer.isDestroyed()) {
        viewer.scene.primitives.remove(points);
        viewer.scene.primitives.remove(billboards);
        viewer.scene.primitives.remove(labels);
      }
      pointsRef.current = null;
      billboardsRef.current = null;
      labelsRef.current = null;
    };
  }, [viewer]);

  useEffect(() => {
    const points = pointsRef.current;
    const billboards = billboardsRef.current;
    const labels = labelsRef.current;
    if (!points || !billboards || !labels) return;

    const icons = getVehicleIconMap();
    const tracked = trackedRef.current;
    const nowMs = performance.now();
    const incomingIds = new Set<string>();

    for (const v of vehicles) {
      incomingIds.add(v.id);
      const existing = tracked.get(v.id);
      const nextVariant = resolveIconVariant(v);
      const nextBadgeLabel = extractVehicleBadgeLabel(v);

      if (existing) {
        const elapsedMs = Math.max(0, nowMs - existing.anchorTimeMs);
        const dtSec = elapsedMs / 1000;
        const currentPos = extrapolatePosition(
          existing.anchorLat,
          existing.anchorLon,
          existing.record.speed,
          existing.record.heading,
          dtSec,
        );
        const prevDecay = computeSmoothDecay(elapsedMs, SYNC_BLEND_MS);
        const renderedLat = currentPos.lat + existing.offsetLat * prevDecay;
        const renderedLon = currentPos.lon + existing.offsetLon * prevDecay;
        const renderedHeading = lerpHeadingDegrees(
          existing.prevHeading,
          existing.record.heading,
          1 - prevDecay,
        );

        const dLat = renderedLat - v.lat;
        const dLon = renderedLon - v.lon;
        const isSmoothable = Math.abs(dLat) < 0.35 && Math.abs(dLon) < 0.35;

        if (existing.variant !== nextVariant) {
          existing.variant = nextVariant;
          existing.billboard.image = icons[nextVariant];
        }
        if (existing.badgeLabel !== nextBadgeLabel) {
          existing.badgeLabel = nextBadgeLabel;
          existing.label.text = nextBadgeLabel;
        }

        existing.record = v;
        existing.anchorLat = v.lat;
        existing.anchorLon = v.lon;
        existing.anchorTimeMs = nowMs;
        existing.offsetLat = isSmoothable ? dLat : 0;
        existing.offsetLon = isSmoothable ? dLon : 0;
        existing.prevHeading = renderedHeading;
      } else {
        const visualAlt = v.type === 'aircraft' ? Math.max(35, v.altitude) : 14;
        const position = Cesium.Cartesian3.fromDegrees(v.lon, v.lat, visualAlt);

        const point = points.add({
          id: v.id,
          position,
          color: CESIUM_VEHICLE_COLORS[v.type],
          pixelSize: v.type === 'aircraft' ? 5.5 : 4.2,
          outlineColor: CESIUM_STROKE_COLORS[v.type],
          outlineWidth: 1.2,
          disableDepthTestDistance: DEPTH_TEST_BYPASS_DISTANCE_M,
          show: false,
        });

        const billboard = billboards.add({
          id: v.id,
          position,
          image: icons[nextVariant],
          scale: 0.46,
          rotation: viewer.camera.heading - Cesium.Math.toRadians(v.heading),
          verticalOrigin: Cesium.VerticalOrigin.CENTER,
          horizontalOrigin: Cesium.HorizontalOrigin.CENTER,
          disableDepthTestDistance: DEPTH_TEST_BYPASS_DISTANCE_M,
          show: true,
        });

        const label = labels.add({
          id: v.id,
          position,
          text: nextBadgeLabel,
          font: '600 11px Inter, system-ui, -apple-system, sans-serif',
          style: Cesium.LabelStyle.FILL,
          fillColor: Cesium.Color.fromCssColorString('#171717'),
          showBackground: true,
          backgroundColor: Cesium.Color.fromCssColorString('rgba(255, 255, 255, 0.94)'),
          backgroundPadding: new Cesium.Cartesian2(5, 2.5),
          pixelOffset: new Cesium.Cartesian2(0, 18),
          verticalOrigin: Cesium.VerticalOrigin.TOP,
          horizontalOrigin: Cesium.HorizontalOrigin.CENTER,
          disableDepthTestDistance: DEPTH_TEST_BYPASS_DISTANCE_M,
          show: false,
        });

        tracked.set(v.id, {
          record: v,
          hash: hashVehicleId(v.id),
          variant: nextVariant,
          badgeLabel: nextBadgeLabel,
          anchorLat: v.lat,
          anchorLon: v.lon,
          anchorTimeMs: nowMs,
          offsetLat: 0,
          offsetLon: 0,
          prevHeading: v.heading,
          point,
          billboard,
          label,
          model: null,
          modelVariant: null,
          modelRequested: false,
          disposed: false,
        });
      }
    }

    for (const [id, item] of tracked) {
      if (!incomingIds.has(id)) {
        item.disposed = true;
        if (item.model && !viewer.isDestroyed()) {
          viewer.scene.primitives.remove(item.model);
        }
        points.remove(item.point);
        billboards.remove(item.billboard);
        labels.remove(item.label);
        tracked.delete(id);
      }
    }
  }, [viewer, vehicles]);

  return null;
}
