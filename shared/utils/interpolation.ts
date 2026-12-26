const EARTH_RADIUS_M = 6_371_000;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

/**
 * Extrapolates (lat, lon) on a spherical Earth along true heading (degrees clockwise from North)
 * at speedMs (meters/second) over dtSec seconds.
 */
export function extrapolatePosition(
  latDeg: number,
  lonDeg: number,
  speedMs: number,
  headingDeg: number,
  dtSec: number,
  maxDtSec = 18,
): { lat: number; lon: number } {
  if (speedMs <= 0.4 || dtSec <= 0) {
    return { lat: latDeg, lon: lonDeg };
  }

  // Soft ease-out damping past 4s so stale GPS snapshots never overshoot stops and jump back
  const rawDt = Math.min(dtSec, maxDtSec);
  const dampedDt = rawDt <= 4 ? rawDt : 4 + (rawDt - 4) * 0.42;
  const angularDistance = (speedMs * dampedDt) / EARTH_RADIUS_M;

  const lat1 = latDeg * DEG_TO_RAD;
  const lon1 = lonDeg * DEG_TO_RAD;
  const bearing = headingDeg * DEG_TO_RAD;

  const sinLat1 = Math.sin(lat1);
  const cosLat1 = Math.cos(lat1);
  const sinAd = Math.sin(angularDistance);
  const cosAd = Math.cos(angularDistance);

  const lat2 = Math.asin(sinLat1 * cosAd + cosLat1 * sinAd * Math.cos(bearing));
  const lon2 =
    lon1 +
    Math.atan2(
      Math.sin(bearing) * sinAd * cosLat1,
      cosAd - sinLat1 * Math.sin(lat2),
    );

  let wrappedLon = (((lon2 * RAD_TO_DEG + 180) % 360) + 360) % 360 - 180;
  if (wrappedLon === -180 && lon2 > 0) wrappedLon = 180;

  return {
    lat: Math.max(-89.999, Math.min(89.999, lat2 * RAD_TO_DEG)),
    lon: wrappedLon,
  };
}

/**
 * Smooth cubic ease-out decay from 1 -> 0 over durationMs.
 */
export function computeSmoothDecay(elapsedMs: number, durationMs: number): number {
  if (elapsedMs <= 0) return 1;
  if (elapsedMs >= durationMs) return 0;
  const t = elapsedMs / durationMs;
  const inv = 1 - t;
  return inv * inv * inv;
}

/**
 * Shortest-arc angular interpolation in degrees [0, 360).
 */
export function lerpHeadingDegrees(fromDeg: number, toDeg: number, alpha: number): number {
  const diff = ((((toDeg - fromDeg) % 360) + 540) % 360) - 180;
  return (((fromDeg + diff * alpha) % 360) + 360) % 360;
}

export function formatCardinalDirection(headingDeg: number): string {
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SO', 'O', 'NO'];
  const idx = Math.round((((headingDeg % 360) + 360) % 360) / 45) % 8;
  return dirs[idx];
}
