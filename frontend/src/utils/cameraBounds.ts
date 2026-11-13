import type maplibregl from 'maplibre-gl';
import type { BoundingBox } from '../types';

const GLOBAL_BBOX: BoundingBox = {
  minLat: -85,
  maxLat: 85,
  minLon: -180,
  maxLon: 180,
};

const EARTH_CIRCUMFERENCE_M = 40_075_016.686;
const TILE_SIZE_PX = 512;
const VIEWPORT_ALTITUDE_FACTOR = 920;

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function normalizeLon(lon: number): number {
  let w = (((lon + 180) % 360) + 360) % 360 - 180;
  if (w === -180 && lon > 0) w = 180;
  return w;
}

/**
 * Converts a MapLibre zoom level + latitude into an equivalent ground camera altitude in meters.
 */
export function zoomToAltitudeMeters(zoom: number, latDeg: number): number {
  const safeLat = clamp(latDeg, -85, 85);
  const cosLat = Math.max(0.12, Math.cos((safeLat * Math.PI) / 180));
  const worldPx = TILE_SIZE_PX * Math.pow(2, zoom);
  const metersPerPx = (EARTH_CIRCUMFERENCE_M * cosLat) / Math.max(1, worldPx);
  return Math.round(clamp(metersPerPx * VIEWPORT_ALTITUDE_FACTOR, 120, 24_000_000));
}

/**
 * Converts a target camera altitude in meters + latitude into the corresponding MapLibre zoom level.
 */
export function altitudeMetersToZoom(altitudeM: number, latDeg: number): number {
  const safeLat = clamp(latDeg, -85, 85);
  const cosLat = Math.max(0.12, Math.cos((safeLat * Math.PI) / 180));
  const safeAlt = Math.max(120, altitudeM);
  const worldPx = (EARTH_CIRCUMFERENCE_M * cosLat * VIEWPORT_ALTITUDE_FACTOR) / safeAlt;
  return clamp(Math.log2(worldPx / TILE_SIZE_PX), 1.1, 18.5);
}

/**
 * Computes a padded, horizon-safe geographic bounding box and equivalent altitude
 * for the active MapLibre camera (supports both Globe and Mercator projections).
 */
export function computeCameraBounds(map: maplibregl.Map): {
  bbox: BoundingBox;
  altitude: number;
} {
  const center = map.getCenter();
  const zoom = map.getZoom();
  const altitude = zoomToAltitudeMeters(zoom, center.lat);

  if (altitude > 6_500_000 || zoom < 2.2) {
    return { bbox: { ...GLOBAL_BBOX }, altitude };
  }

  const bounds = map.getBounds();
  if (bounds) {
    const south = bounds.getSouth();
    const north = bounds.getNorth();
    const west = bounds.getWest();
    const east = bounds.getEast();

    if (
      Number.isFinite(south) &&
      Number.isFinite(north) &&
      Number.isFinite(west) &&
      Number.isFinite(east)
    ) {
      // Pad by 20% (min 0.45 deg) so high-altitude aircraft near frustum edges remain visible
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

  const halfLatDeg = clamp((altitude / 111_000) * 2.4, 1.2, 42);
  const cosLat = Math.max(0.25, Math.cos((center.lat * Math.PI) / 180));
  const halfLonDeg = clamp(halfLatDeg / cosLat, 1.5, 65);

  return {
    bbox: {
      minLat: clamp(center.lat - halfLatDeg, -85, 85),
      maxLat: clamp(center.lat + halfLatDeg, -85, 85),
      minLon: normalizeLon(center.lng - halfLonDeg),
      maxLon: normalizeLon(center.lng + halfLonDeg),
    },
    altitude,
  };
}
