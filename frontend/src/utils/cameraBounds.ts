import * as Cesium from 'cesium';
import type { BoundingBox } from '../types';

const GLOBAL_BBOX: BoundingBox = {
  minLat: -85,
  maxLat: 85,
  minLon: -180,
  maxLon: 180,
};

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function normalizeLon(lon: number): number {
  let w = (((lon + 180) % 360) + 360) % 360 - 180;
  if (w === -180 && lon > 0) w = 180;
  return w;
}

/**
 * Computes a padded, horizon-safe geographic bounding box for the active camera.
 * Prevents high-altitude aircraft or tilted camera angles from collapsing to a global query.
 */
export function computeCameraBounds(viewer: Cesium.Viewer): {
  bbox: BoundingBox;
  altitude: number;
} {
  const carto = viewer.camera.positionCartographic;
  const altitude = Math.max(0, carto.height);

  if (altitude > 6_500_000) {
    return { bbox: { ...GLOBAL_BBOX }, altitude };
  }

  const rect = viewer.camera.computeViewRectangle(viewer.scene.globe.ellipsoid);
  if (rect) {
    const south = Cesium.Math.toDegrees(rect.south);
    const north = Cesium.Math.toDegrees(rect.north);
    const west = Cesium.Math.toDegrees(rect.west);
    const east = Cesium.Math.toDegrees(rect.east);

    if (
      Number.isFinite(south) &&
      Number.isFinite(north) &&
      Number.isFinite(west) &&
      Number.isFinite(east)
    ) {
      // Pad by 20% (min 0.45 deg) so aircraft at 11-13 km altitude near frustum edges remain visible
      const latPad = Math.max(0.45, (north - south) * 0.2);
      const rawLonSpan = west <= east ? east - west : 360 - west + east;
      const lonPad = Math.max(0.55, rawLonSpan * 0.2);

      if (rawLonSpan + lonPad * 2 >= 340) {
        return {
          bbox: {
            minLat: clamp(south - latPad, -85, 85),
            maxLat: clamp(north + latPad, -85, 85),
            minLon: -180,
            maxLon: 180,
          },
          altitude,
        };
      }

      return {
        bbox: {
          minLat: clamp(south - latPad, -85, 85),
          maxLat: clamp(north + latPad, -85, 85),
          minLon: normalizeLon(west - lonPad),
          maxLon: normalizeLon(east + lonPad),
        },
        altitude,
      };
    }
  }

  // Fallback when camera is tilted toward the horizon (computeViewRectangle === undefined):
  // Build a regional box around the camera's ground position proportional to camera height
  const centerLat = Cesium.Math.toDegrees(carto.latitude);
  const centerLon = Cesium.Math.toDegrees(carto.longitude);
  const halfLatDeg = clamp((altitude / 111_000) * 2.4, 1.2, 42);
  const cosLat = Math.max(0.25, Math.cos(carto.latitude));
  const halfLonDeg = clamp(halfLatDeg / cosLat, 1.5, 65);

  return {
    bbox: {
      minLat: clamp(centerLat - halfLatDeg, -85, 85),
      maxLat: clamp(centerLat + halfLatDeg, -85, 85),
      minLon: normalizeLon(centerLon - halfLonDeg),
      maxLon: normalizeLon(centerLon + halfLonDeg),
    },
    altitude,
  };
}
