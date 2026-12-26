import type maplibregl from 'maplibre-gl';
import type { BoundingBox } from '../types';
import {
  altitudeMetersToZoom,
  clampNumber,
  normalizeLonDeg,
  zoomToAltitudeMeters,
} from '../../../shared/utils/cameraMath';

export { zoomToAltitudeMeters, altitudeMetersToZoom };

const GLOBAL_BBOX: BoundingBox = {
  minLat: -85,
  maxLat: 85,
  minLon: -180,
  maxLon: 180,
};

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
            minLat: clampNumber(south - latPad, -85, 85),
            maxLat: clampNumber(north + latPad, -85, 85),
            minLon: -180,
            maxLon: 180,
          },
          altitude,
        };
      }

      return {
        bbox: {
          minLat: clampNumber(south - latPad, -85, 85),
          maxLat: clampNumber(north + latPad, -85, 85),
          minLon: normalizeLonDeg(west - lonPad),
          maxLon: normalizeLonDeg(east + lonPad),
        },
        altitude,
      };
    }
  }

  const halfLatDeg = clampNumber((altitude / 111_000) * 2.4, 1.2, 42);
  const cosLat = Math.max(0.25, Math.cos((center.lat * Math.PI) / 180));
  const halfLonDeg = clampNumber(halfLatDeg / cosLat, 1.5, 65);

  return {
    bbox: {
      minLat: clampNumber(center.lat - halfLatDeg, -85, 85),
      maxLat: clampNumber(center.lat + halfLatDeg, -85, 85),
      minLon: normalizeLonDeg(center.lng - halfLonDeg),
      maxLon: normalizeLonDeg(center.lng + halfLonDeg),
    },
    altitude,
  };
}

/**
 * Returns tight viewport bounds (+padRatio margin, no 0.45° aviation minimum)
 * for urban POI / parking / fuel / micromobility layers so offscreen data is not fetched.
 */
export function getTightViewportBounds(
  map: maplibregl.Map | null | undefined,
  fallbackBBox: BoundingBox,
  padRatio = 0.2,
): BoundingBox {
  if (!map) return fallbackBBox;
  try {
    const b = map.getBounds();
    if (!b) return fallbackBBox;
    const south = b.getSouth();
    const north = b.getNorth();
    const west = b.getWest();
    const east = b.getEast();
    if (
      !Number.isFinite(south) ||
      !Number.isFinite(north) ||
      !Number.isFinite(west) ||
      !Number.isFinite(east)
    ) {
      return fallbackBBox;
    }
    const latPad = Math.max(0.005, (north - south) * padRatio);
    const rawLonSpan = west <= east ? east - west : 360 - west + east;
    const lonPad = Math.max(0.006, rawLonSpan * padRatio);
    if (rawLonSpan + lonPad * 2 >= 340) {
      return {
        minLat: clampNumber(south - latPad, -85, 85),
        maxLat: clampNumber(north + latPad, -85, 85),
        minLon: -180,
        maxLon: 180,
      };
    }
    return {
      minLat: clampNumber(south - latPad, -85, 85),
      maxLat: clampNumber(north + latPad, -85, 85),
      minLon: normalizeLonDeg(west - lonPad),
      maxLon: normalizeLonDeg(east + lonPad),
    };
  } catch {
    return fallbackBBox;
  }
}
