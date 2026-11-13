import { useEffect, useRef } from 'react';
import * as Cesium from 'cesium';
import { CATEGORY_THEMES } from '../config/theme';
import type { StopLineShape, VehicleRecord, VehicleRouteDetails } from '../types';
import { splitRouteAtVehicle } from '../utils/routeFormatting';

const DEPTH_BYPASS_M = 2_500_000;

interface RouteLayerProps {
  viewer: Cesium.Viewer;
  vehicle: VehicleRecord | null;
  route: VehicleRouteDetails | null;
  highlightedLineShape?: Array<[number, number]> | null;
  stationRouteShapes?: StopLineShape[] | null;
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

export function RouteLayer({
  viewer,
  vehicle,
  route,
  highlightedLineShape,
  stationRouteShapes,
}: RouteLayerProps) {
  const polylinesRef = useRef<Cesium.PolylineCollection | null>(null);
  const stopPointsRef = useRef<Cesium.PointPrimitiveCollection | null>(null);

  useEffect(() => {
    if (viewer.isDestroyed()) return;

    const polylines = new Cesium.PolylineCollection();
    const stopPoints = new Cesium.PointPrimitiveCollection();

    viewer.scene.primitives.add(polylines);
    viewer.scene.primitives.add(stopPoints);

    polylinesRef.current = polylines;
    stopPointsRef.current = stopPoints;

    return () => {
      if (!viewer.isDestroyed()) {
        viewer.scene.primitives.remove(polylines);
        viewer.scene.primitives.remove(stopPoints);
      }
      polylinesRef.current = null;
      stopPointsRef.current = null;
    };
  }, [viewer]);

  const vType = vehicle?.type ?? null;
  const vLat = vehicle?.lat ?? 0;
  const vLon = vehicle?.lon ?? 0;
  const vAlt = vehicle?.altitude ?? 0;

  // Quantize live vehicle position to ~55m steps so sub-second GPS jitter never wipes/flickers the route polyline
  const quantizedLat = Math.round(vLat * 2000) / 2000;
  const quantizedLon = Math.round(vLon * 2000) / 2000;
  const vLatRef = useRef(vLat);
  const vLonRef = useRef(vLon);
  const vAltRef = useRef(vAlt);
  vLatRef.current = vLat;
  vLonRef.current = vLon;
  vAltRef.current = vAlt;

  // Render polylines smoothly when route, highlighted shape, or ~55m vehicle progress changes
  useEffect(() => {
    const polylines = polylinesRef.current;
    if (!polylines || viewer.isDestroyed()) return;

    const hasHighlightedLine = Boolean(highlightedLineShape && highlightedLineShape.length >= 2);
    const hasStationShapes = Boolean(stationRouteShapes && stationRouteShapes.length > 0);
    if ((!vType || !route) && !hasHighlightedLine && !hasStationShapes) {
      polylines.removeAll();
      return;
    }

    const baseColor = vType
      ? Cesium.Color.fromCssColorString(CATEGORY_THEMES[vType].hex)
      : Cesium.Color.fromCssColorString('#EA580C');
    const fixedAlt = vType === 'aircraft' ? Math.max(40, vAltRef.current) : null;
    const liveLat = vLatRef.current;
    const liveLon = vLonRef.current;

    const colorMaterial = (color: Cesium.Color) =>
      Cesium.Material.fromType('Color', { color });

    const renderPolylines = () => {
      if (viewer.isDestroyed() || !polylinesRef.current) return;
      polylines.removeAll();

      // Multi-route overlay when a railway station or bus/tram stop is selected (crisp thin/standard width, never over-thickened)
      if (stationRouteShapes && stationRouteShapes.length > 0) {
        for (const item of stationRouteShapes) {
          if (item.shape.length < 2) continue;
          const itemPos = buildTerrainAwarePositions(viewer, item.shape, null);
          const lineColor = Cesium.Color.fromCssColorString(
            CATEGORY_THEMES[item.vehicleType]?.hex || '#7C3AED',
          );
          polylines.add({
            positions: itemPos,
            width: 4.8,
            material: colorMaterial(Cesium.Color.WHITE.withAlpha(0.82)),
          });
          polylines.add({
            positions: itemPos,
            width: 2.8,
            material: colorMaterial(lineColor.withAlpha(0.88)),
          });
        }
      }

      if (highlightedLineShape && highlightedLineShape.length >= 2) {
        const hlPos = buildTerrainAwarePositions(viewer, highlightedLineShape, null);
        polylines.add({
          positions: hlPos,
          width: 5.4,
          material: colorMaterial(Cesium.Color.WHITE.withAlpha(0.9)),
        });
        polylines.add({
          positions: hlPos,
          width: 3.2,
          material: colorMaterial(Cesium.Color.fromCssColorString('#E11D48').withAlpha(0.92)),
        });
      }

      if (!vType || !route) return;

      if (route.source === 'flight') {
        if (route.shape.length >= 2) {
          const flownPos = buildTerrainAwarePositions(viewer, route.shape, fixedAlt);
          polylines.add({
            positions: flownPos,
            width: 5.5,
            material: colorMaterial(Cesium.Color.WHITE.withAlpha(0.85)),
          });
          polylines.add({
            positions: flownPos,
            width: 3.2,
            material: colorMaterial(baseColor.withAlpha(0.95)),
          });
        }
        if (route.projectedPath && route.projectedPath.length >= 2) {
          polylines.add({
            positions: buildTerrainAwarePositions(viewer, route.projectedPath, fixedAlt),
            width: 2.5,
            material: colorMaterial(baseColor.withAlpha(0.45)),
          });
        }
        return;
      }

      if (route.shape.length >= 2) {
        const { passed, remaining } = splitRouteAtVehicle(route.shape, liveLat, liveLon);

        // Already-passed segment: equally thick but clearly lightened vs upcoming vivid segment
        if (passed.length >= 2) {
          const passedPos = buildTerrainAwarePositions(viewer, passed, fixedAlt);
          const lightenedColor = Cesium.Color.lerp(
            baseColor,
            Cesium.Color.WHITE,
            0.58,
            new Cesium.Color(),
          );
          polylines.add({
            positions: passedPos,
            width: 6.4,
            material: colorMaterial(Cesium.Color.WHITE.withAlpha(0.68)),
          });
          polylines.add({
            positions: passedPos,
            width: 4.0,
            material: colorMaterial(lightenedColor.withAlpha(0.88)),
          });
        }

        if (remaining.length >= 2) {
          const remPos = buildTerrainAwarePositions(viewer, remaining, fixedAlt);
          polylines.add({
            positions: remPos,
            width: 6.8,
            material: colorMaterial(Cesium.Color.WHITE.withAlpha(0.92)),
          });
          polylines.add({
            positions: remPos,
            width: 4.0,
            material: colorMaterial(baseColor.withAlpha(0.95)),
          });
        }
      } else {
        if (route.trail.length >= 2) {
          const trailCoords: Array<[number, number]> = [...route.trail, [liveLat, liveLon]];
          const trailPos = buildTerrainAwarePositions(viewer, trailCoords, fixedAlt);
          polylines.add({
            positions: trailPos,
            width: 5.2,
            material: colorMaterial(Cesium.Color.WHITE.withAlpha(0.88)),
          });
          polylines.add({
            positions: trailPos,
            width: 3.0,
            material: colorMaterial(baseColor.withAlpha(0.92)),
          });
        }

        if (route.projectedPath && route.projectedPath.length >= 2) {
          polylines.add({
            positions: buildTerrainAwarePositions(viewer, route.projectedPath, fixedAlt),
            width: 2.2,
            material: colorMaterial(baseColor.withAlpha(0.45)),
          });
        }
      }
    };

    renderPolylines();
  }, [viewer, route, vType, quantizedLat, quantizedLon, highlightedLineShape, stationRouteShapes]);

  // Render route stop markers & airport pins (updates only when route data changes, not every GPS tick)
  useEffect(() => {
    const stopPoints = stopPointsRef.current;
    if (!stopPoints || viewer.isDestroyed()) return;

    stopPoints.removeAll();
    if (!vType || !route) return;

    const baseColor = Cesium.Color.fromCssColorString(CATEGORY_THEMES[vType].hex);
    const feedId = vehicle?.meta?.source || vehicle?.id.split(':')[0] || '';

    const renderStops = () => {
      if (viewer.isDestroyed() || !stopPointsRef.current) return;
      stopPoints.removeAll();

      const scratchCarto = new Cesium.Cartographic();

      if (route.source === 'flight' && route.flightInfo) {
        const airports = [
          route.flightInfo.originAirport,
          route.flightInfo.destinationAirport,
        ].filter(Boolean);
        for (const ap of airports) {
          if (!ap) continue;
          const apCode = ap.iata || ap.icao || '';
          const pos = Cesium.Cartesian3.fromDegrees(ap.lon, ap.lat, 80);
          stopPoints.add({
            id: `airport::${encodeURIComponent(apCode)}::${encodeURIComponent(ap.name)}`,
            position: pos,
            pixelSize: 10,
            color: baseColor,
            outlineColor: Cesium.Color.WHITE,
            outlineWidth: 2.5,
            disableDepthTestDistance: DEPTH_BYPASS_M,
          });
        }
        return;
      }

      if (route.allStops.length === 0) return;
      const totalStops = route.allStops.length;

      route.allStops.forEach((stop, idx) => {
        Cesium.Cartographic.fromDegrees(stop.lon, stop.lat, 0, scratchCarto);
        const ground = Math.max(0, viewer.scene.globe.getHeight(scratchCarto) ?? 0);
        const pos = Cesium.Cartesian3.fromDegrees(stop.lon, stop.lat, ground + 20);

        const isTerminus = idx === totalStops - 1;
        const isNext = Boolean(stop.isNext);
        const isPassed = Boolean(stop.isPassed);

        stopPoints.add({
          id: `stop::${encodeURIComponent(stop.id)}::${encodeURIComponent(stop.name)}::${encodeURIComponent(stop.code || '')}::${encodeURIComponent(feedId)}::${stop.lat}::${stop.lon}`,
          position: pos,
          pixelSize: isNext || isTerminus ? 9 : 6.2,
          color: isNext || isTerminus ? baseColor : Cesium.Color.WHITE,
          outlineColor: isPassed ? baseColor.withAlpha(0.45) : baseColor,
          outlineWidth: isNext || isTerminus ? 2.4 : 1.9,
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
