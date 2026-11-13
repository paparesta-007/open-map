import { useEffect, useRef } from 'react';
import * as Cesium from 'cesium';
import type { VehicleRecord } from '../types';
import {
  computeSmoothDecay,
  extrapolatePosition,
  lerpHeadingDegrees,
} from '../utils/interpolation';
import {
  CESIUM_STROKE_COLORS,
  CESIUM_VEHICLE_COLORS,
  getVehicleIconMap,
  resolveIconVariant,
  type IconVariant,
} from '../utils/vehicleIcons';

/** Regional/continental threshold for aircraft, ships, and intercity trains */
const LONG_RANGE_ICON_ALTITUDE_M = 2_600_000;
/** City/metropolitan threshold for dense urban buses, trams, and metro */
const URBAN_ICON_ALTITUDE_M = 240_000;
/** Smooth position & heading blend duration in ms after each snapshot */
const SYNC_BLEND_MS = 850;
/** Occlude vehicles on the opposite side of Earth (>2,500 km), never clip nearby vehicles */
const DEPTH_TEST_BYPASS_DISTANCE_M = 2_500_000;

interface TrackedVehicle {
  record: VehicleRecord;
  variant: IconVariant;
  anchorLat: number;
  anchorLon: number;
  anchorTimeMs: number;
  offsetLat: number;
  offsetLon: number;
  prevHeading: number;
  point: Cesium.PointPrimitive;
  billboard: Cesium.Billboard;
}

interface VehicleLayerProps {
  viewer: Cesium.Viewer;
  vehicles: VehicleRecord[];
  selectedId: string | null;
  hoveredId: string | null;
  followSelected: boolean;
  onLiveTelemetry?: (vehicle: VehicleRecord | null) => void;
}

function shouldShowDetailedIcon(record: VehicleRecord, cameraAltitude: number): boolean {
  if (record.type === 'aircraft' || record.type === 'ship' || record.type === 'train') {
    return cameraAltitude < LONG_RANGE_ICON_ALTITUDE_M;
  }
  return cameraAltitude < URBAN_ICON_ALTITUDE_M;
}

export function VehicleLayer({
  viewer,
  vehicles,
  selectedId,
  hoveredId,
  followSelected,
  onLiveTelemetry,
}: VehicleLayerProps) {
  const pointsRef = useRef<Cesium.PointPrimitiveCollection | null>(null);
  const billboardsRef = useRef<Cesium.BillboardCollection | null>(null);
  const trackedRef = useRef<Map<string, TrackedVehicle>>(new Map());

  const selectedIdRef = useRef(selectedId);
  const hoveredIdRef = useRef(hoveredId);
  const followSelectedRef = useRef(followSelected);
  const onLiveTelemetryRef = useRef(onLiveTelemetry);

  selectedIdRef.current = selectedId;
  hoveredIdRef.current = hoveredId;
  followSelectedRef.current = followSelected;
  onLiveTelemetryRef.current = onLiveTelemetry;

  useEffect(() => {
    if (viewer.isDestroyed()) return;

    const points = new Cesium.PointPrimitiveCollection();
    const billboards = new Cesium.BillboardCollection({ scene: viewer.scene });

    viewer.scene.primitives.add(points);
    viewer.scene.primitives.add(billboards);

    pointsRef.current = points;
    billboardsRef.current = billboards;

    const tracked = trackedRef.current;
    const scratchCartesian = new Cesium.Cartesian3();
    const scratchCarto = new Cesium.Cartographic();
    let lastTelemetryEmit = 0;

    const removePreUpdate = viewer.scene.preUpdate.addEventListener(() => {
      if (viewer.isDestroyed()) return;

      const camAlt = viewer.camera.positionCartographic.height;
      const camHeading = viewer.camera.heading;
      const nowMs = performance.now();
      const activeSelectedId = selectedIdRef.current;
      const activeHoveredId = hoveredIdRef.current;

      // Subtle zoom-adaptive icon scale so city maps never feel overcrowded
      const baseScale =
        camAlt < 12_000
          ? 0.56
          : camAlt < 60_000
            ? 0.48
            : camAlt < 400_000
              ? 0.44
              : 0.39;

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
            ? Math.max(terrainOffset + 30, item.record.altitude)
            : terrainOffset + 10;

        Cesium.Cartesian3.fromDegrees(lon, lat, visualAlt, undefined, scratchCartesian);

        const isSelected = item.record.id === activeSelectedId;
        const isHovered = item.record.id === activeHoveredId;
        const useBillboard = isSelected || isHovered || shouldShowDetailedIcon(item.record, camAlt);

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
          item.point.pixelSize = item.record.type === 'aircraft' ? 5.5 : 4.2;
          item.point.outlineWidth = 1.2;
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
      tracked.clear();
      if (!viewer.isDestroyed()) {
        viewer.scene.primitives.remove(points);
        viewer.scene.primitives.remove(billboards);
      }
      pointsRef.current = null;
      billboardsRef.current = null;
    };
  }, [viewer]);

  useEffect(() => {
    const points = pointsRef.current;
    const billboards = billboardsRef.current;
    if (!points || !billboards) return;

    const icons = getVehicleIconMap();
    const tracked = trackedRef.current;
    const nowMs = performance.now();
    const incomingIds = new Set<string>();

    for (const v of vehicles) {
      incomingIds.add(v.id);
      const existing = tracked.get(v.id);
      const nextVariant = resolveIconVariant(v);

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

        tracked.set(v.id, {
          record: v,
          variant: nextVariant,
          anchorLat: v.lat,
          anchorLon: v.lon,
          anchorTimeMs: nowMs,
          offsetLat: 0,
          offsetLon: 0,
          prevHeading: v.heading,
          point,
          billboard,
        });
      }
    }

    for (const [id, item] of tracked) {
      if (!incomingIds.has(id)) {
        points.remove(item.point);
        billboards.remove(item.billboard);
        tracked.delete(id);
      }
    }
  }, [viewer, vehicles]);

  return null;
}
