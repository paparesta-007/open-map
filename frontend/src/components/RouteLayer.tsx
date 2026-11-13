import { useEffect, useRef } from 'react';
import * as Cesium from 'cesium';
import { CATEGORY_THEMES } from '../config/theme';
import type { VehicleRecord, VehicleRouteDetails } from '../types';
import { formatEtaLabel, splitRouteAtVehicle } from '../utils/routeFormatting';

const DEPTH_BYPASS_M = 2_500_000;

interface RouteLayerProps {
  viewer: Cesium.Viewer;
  vehicle: VehicleRecord | null;
  route: VehicleRouteDetails | null;
}

function buildTerrainAwarePositions(
  viewer: Cesium.Viewer,
  coords: Array<[number, number]>,
  fixedAltitude: number | null,
): Cesium.Cartesian3[] {
  const scratchCarto = new Cesium.Cartographic();
  return coords.map(([lat, lon]) => {
    if (fixedAltitude !== null) {
      return Cesium.Cartesian3.fromDegrees(lon, lat, Math.max(35, fixedAltitude));
    }
    Cesium.Cartographic.fromDegrees(lon, lat, 0, scratchCarto);
    const ground = Math.max(0, viewer.scene.globe.getHeight(scratchCarto) ?? 0);
    return Cesium.Cartesian3.fromDegrees(lon, lat, ground + 18);
  });
}

interface RouteMaterials {
  passed: Cesium.Material;
  active: Cesium.Material;
  casing: Cesium.Material;
  projected: Cesium.Material;
}

export function RouteLayer({ viewer, vehicle, route }: RouteLayerProps) {
  const polylinesRef = useRef<Cesium.PolylineCollection | null>(null);
  const stopPointsRef = useRef<Cesium.PointPrimitiveCollection | null>(null);
  const materialsRef = useRef<RouteMaterials | null>(null);

  useEffect(() => {
    if (viewer.isDestroyed()) return;

    const polylines = new Cesium.PolylineCollection();
    const stopPoints = new Cesium.PointPrimitiveCollection();
    const materials: RouteMaterials = {
      passed: Cesium.Material.fromType('Color', { color: Cesium.Color.WHITE }),
      active: Cesium.Material.fromType('Color', { color: Cesium.Color.WHITE }),
      casing: Cesium.Material.fromType('Color', { color: Cesium.Color.WHITE.withAlpha(0.88) }),
      projected: Cesium.Material.fromType('Color', { color: Cesium.Color.WHITE }),
    };

    viewer.scene.primitives.add(polylines);
    viewer.scene.primitives.add(stopPoints);

    polylinesRef.current = polylines;
    stopPointsRef.current = stopPoints;
    materialsRef.current = materials;

    return () => {
      if (!viewer.isDestroyed()) {
        viewer.scene.primitives.remove(polylines);
        viewer.scene.primitives.remove(stopPoints);
      }
      materials.passed.destroy();
      materials.active.destroy();
      materials.casing.destroy();
      materials.projected.destroy();
      polylinesRef.current = null;
      stopPointsRef.current = null;
      materialsRef.current = null;
    };
  }, [viewer]);

  const vType = vehicle?.type ?? null;
  const vLat = vehicle?.lat ?? 0;
  const vLon = vehicle?.lon ?? 0;
  const vAlt = vehicle?.altitude ?? 0;

  // Render polylines (updates smoothly when route or live vehicle position updates)
  useEffect(() => {
    const polylines = polylinesRef.current;
    const mats = materialsRef.current;
    if (!polylines || !mats || viewer.isDestroyed()) return;

    polylines.removeAll();
    if (!vType || !route) return;

    const baseColor = Cesium.Color.fromCssColorString(CATEGORY_THEMES[vType].hex);
    mats.passed.uniforms.color = baseColor.withAlpha(0.32);
    mats.active.uniforms.color = baseColor.withAlpha(0.92);
    mats.casing.uniforms.color = Cesium.Color.WHITE.withAlpha(0.88);
    mats.projected.uniforms.color = baseColor.withAlpha(0.45);

    const fixedAlt = vType === 'aircraft' ? Math.max(40, vAlt) : null;

    const renderPolylines = () => {
      if (viewer.isDestroyed() || !polylinesRef.current || !materialsRef.current) return;
      polylines.removeAll();

      if (route.shape.length >= 2) {
        const { passed, remaining } = splitRouteAtVehicle(route.shape, vLat, vLon);

        if (passed.length >= 2) {
          polylines.add({
            positions: buildTerrainAwarePositions(viewer, passed, fixedAlt),
            width: 3.2,
            material: mats.passed,
          });
        }

        if (remaining.length >= 2) {
          const remPos = buildTerrainAwarePositions(viewer, remaining, fixedAlt);
          polylines.add({
            positions: remPos,
            width: 6.8,
            material: mats.casing,
          });
          polylines.add({
            positions: remPos,
            width: 4.0,
            material: mats.active,
          });
        }
      } else {
        if (route.trail.length >= 2) {
          const trailCoords: Array<[number, number]> = [...route.trail, [vLat, vLon]];
          const trailPos = buildTerrainAwarePositions(viewer, trailCoords, fixedAlt);
          polylines.add({
            positions: trailPos,
            width: 5.2,
            material: mats.casing,
          });
          polylines.add({
            positions: trailPos,
            width: 3.0,
            material: mats.active,
          });
        }

        if (route.projectedPath && route.projectedPath.length >= 2) {
          polylines.add({
            positions: buildTerrainAwarePositions(viewer, route.projectedPath, fixedAlt),
            width: 2.2,
            material: mats.projected,
          });
        }
      }
    };

    renderPolylines();
    const settleTimer = window.setTimeout(renderPolylines, 1100);
    return () => window.clearTimeout(settleTimer);
  }, [viewer, route, vType, vLat, vLon, vAlt]);

  // Render route stop markers (updates only when route data changes, not every GPS tick)
  useEffect(() => {
    const stopPoints = stopPointsRef.current;
    if (!stopPoints || viewer.isDestroyed()) return;

    stopPoints.removeAll();
    if (!vType || !route || route.allStops.length === 0) return;

    const baseColor = Cesium.Color.fromCssColorString(CATEGORY_THEMES[vType].hex);

    const renderStops = () => {
      if (viewer.isDestroyed() || !stopPointsRef.current) return;
      stopPoints.removeAll();

      const scratchCarto = new Cesium.Cartographic();
      const totalStops = route.allStops.length;

      route.allStops.forEach((stop, idx) => {
        Cesium.Cartographic.fromDegrees(stop.lon, stop.lat, 0, scratchCarto);
        const ground = Math.max(0, viewer.scene.globe.getHeight(scratchCarto) ?? 0);
        const pos = Cesium.Cartesian3.fromDegrees(stop.lon, stop.lat, ground + 20);

        const isTerminus = idx === totalStops - 1;
        const isNext = Boolean(stop.isNext);
        const isPassed = Boolean(stop.isPassed);
        const eta = formatEtaLabel(stop.arrivalTimeMs) ?? '';

        stopPoints.add({
          id: `stop::${stop.name}::${eta}`,
          position: pos,
          pixelSize: isNext || isTerminus ? 8.5 : 5.5,
          color: isNext || isTerminus ? baseColor : Cesium.Color.WHITE,
          outlineColor: isPassed ? baseColor.withAlpha(0.35) : baseColor,
          outlineWidth: isNext || isTerminus ? 2.4 : 1.8,
          disableDepthTestDistance: DEPTH_BYPASS_M,
        });
      });
    };

    renderStops();
    const settleTimer = window.setTimeout(renderStops, 1100);
    return () => window.clearTimeout(settleTimer);
  }, [viewer, route, vType]);

  return null;
}
