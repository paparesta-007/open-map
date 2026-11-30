const EARTH_CIRCUMFERENCE_M = 40_075_016.686;
const TILE_SIZE_PX = 512;
const VIEWPORT_ALTITUDE_FACTOR = 920;

export function clampNumber(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

export function normalizeLonDeg(lon: number): number {
  let w = (((lon + 180) % 360) + 360) % 360 - 180;
  if (w === -180 && lon > 0) w = 180;
  return w;
}

/**
 * Converts a Web Mercator zoom level + latitude into an equivalent ground camera altitude in meters.
 */
export function zoomToAltitudeMeters(zoom: number, latDeg: number): number {
  const safeLat = clampNumber(latDeg, -85, 85);
  const cosLat = Math.max(0.12, Math.cos((safeLat * Math.PI) / 180));
  const worldPx = TILE_SIZE_PX * Math.pow(2, zoom);
  const metersPerPx = (EARTH_CIRCUMFERENCE_M * cosLat) / Math.max(1, worldPx);
  return Math.round(clampNumber(metersPerPx * VIEWPORT_ALTITUDE_FACTOR, 120, 24_000_000));
}

/**
 * Converts a target camera altitude in meters + latitude into the corresponding Web Mercator zoom level.
 */
export function altitudeMetersToZoom(altitudeM: number, latDeg: number): number {
  const safeLat = clampNumber(latDeg, -85, 85);
  const cosLat = Math.max(0.12, Math.cos((safeLat * Math.PI) / 180));
  const safeAlt = Math.max(120, altitudeM);
  const worldPx = (EARTH_CIRCUMFERENCE_M * cosLat * VIEWPORT_ALTITUDE_FACTOR) / safeAlt;
  return clampNumber(Math.log2(worldPx / TILE_SIZE_PX), 1.1, 18.5);
}
