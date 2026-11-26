import type { VehicleType } from '../types';

export const SURFACE_3D_ALTITUDE_M = 4_800;
export const SELECTED_3D_ALTITUDE_M = 12_000;
export const MAX_SURFACE_3D_MODELS = 80;

const METERS_PER_DEG_LAT = 111_320;

/**
 * Exclude metro systems because they run underground; render 3D models
 * for above-ground transit vehicles and marine vessels in tilted 3D view.
 */
export function supports3dExtrusionModel(type: VehicleType): boolean {
  return type === 'train' || type === 'tram' || type === 'bus' || type === 'ship';
}

export function normalizeSignedDegrees(deg: number): number {
  let d = ((deg % 360) + 540) % 360 - 180;
  if (d >= 180) d -= 360;
  return d;
}

export function wrap360Degrees(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

/**
 * Articulated vehicle kinematic model: rear car tracks behind front car along distance traveled,
 * clamping maximum hinge bend so stationary vehicles stopped mid-intersection stay bent along the curve.
 */
export function stepArticulatedHeading(
  currentRearHeading: number,
  frontHeading: number,
  distanceTraveledM: number,
  wheelbaseM = 8.0,
  maxBendDeg = 22,
): number {
  const diff = normalizeSignedDegrees(frontHeading - currentRearHeading);
  if (Math.abs(diff) < 0.25) return wrap360Degrees(frontHeading);

  // Relax slowly toward frontHeading even when stopped at a station/light so GPS jitter
  // doesn't leave a tram stuck crooked on a straight track.
  const chase = distanceTraveledM > 0.05 ? Math.min(1, distanceTraveledM / wheelbaseM) : 0.08;
  let nextRear = wrap360Degrees(currentRearHeading + diff * chase);

  const clampedDiff = normalizeSignedDegrees(frontHeading - nextRear);
  if (Math.abs(clampedDiff) > maxBendDeg) {
    nextRear = wrap360Degrees(frontHeading - Math.sign(clampedDiff) * maxBendDeg);
  }
  return nextRear;
}

export function projectLatLonAlongHeading(
  lat: number,
  lon: number,
  headingDeg: number,
  alongM: number,
  acrossM = 0,
): [number, number] {
  const rad = (headingDeg * Math.PI) / 180;
  const fx = Math.sin(rad);
  const fy = Math.cos(rad);
  const rx = Math.cos(rad);
  const ry = -Math.sin(rad);

  const cosLat = Math.max(0.15, Math.cos((lat * Math.PI) / 180));
  const metersPerDegLon = METERS_PER_DEG_LAT * cosLat;

  const eastM = fx * alongM + rx * acrossM;
  const northM = fy * alongM + ry * acrossM;
  return [lat + northM / METERS_PER_DEG_LAT, lon + eastM / metersPerDegLon];
}

function bearingMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const midLatRad = (((lat1 + lat2) * 0.5) * Math.PI) / 180;
  const northM = (lat2 - lat1) * METERS_PER_DEG_LAT;
  const eastM = (lon2 - lon1) * METERS_PER_DEG_LAT * Math.max(0.15, Math.cos(midLatRad));
  return Math.hypot(eastM, northM);
}

function walkPolylinePoint(
  shape: Array<[number, number]>,
  segIdx: number,
  segT: number,
  distanceM: number,
): [number, number] {
  const dir = distanceM >= 0 ? 1 : -1;
  let remaining = Math.abs(distanceM);
  let i = segIdx;
  let curLat = shape[i][0] + (shape[i + 1][0] - shape[i][0]) * segT;
  let curLon = shape[i][1] + (shape[i + 1][1] - shape[i][1]) * segT;

  while (remaining > 0) {
    const targetPt = dir > 0 ? shape[i + 1] : shape[i];
    const d = bearingMeters(curLat, curLon, targetPt[0], targetPt[1]);
    if (d >= remaining && d > 0.01) {
      const f = remaining / d;
      return [curLat + (targetPt[0] - curLat) * f, curLon + (targetPt[1] - curLon) * f];
    }
    remaining -= d;
    curLat = targetPt[0];
    curLon = targetPt[1];
    if (dir > 0) {
      if (i + 1 >= shape.length - 1) break;
      i++;
    } else {
      if (i - 1 < 0) break;
      i--;
    }
  }
  return [curLat, curLon];
}

function computeLocalBearingDeg(lat1: number, lon1: number, lat2: number, lon2: number): number | null {
  const midLatRad = (((lat1 + lat2) * 0.5) * Math.PI) / 180;
  const dy = (lat2 - lat1) * METERS_PER_DEG_LAT;
  const dx = (lon2 - lon1) * METERS_PER_DEG_LAT * Math.max(0.15, Math.cos(midLatRad));
  if (Math.hypot(dx, dy) < 0.2) return null;
  return wrap360Degrees((Math.atan2(dx, dy) * 180) / Math.PI);
}

/**
 * Samples true road/rail curve headings ahead & behind a vehicle along its route polyline shape.
 * When `headingHintDeg` is provided, rejects shapes that diverge strongly (> 60°) from the
 * vehicle's actual heading (e.g. reversed terminus shapes or coarse stop-to-stop polylines).
 */
export function sampleRouteCurveHeadings(
  shape: Array<[number, number]>,
  lat: number,
  lon: number,
  frontSpanM = 12,
  rearSpanM = 12,
  headingHintDeg?: number,
): { frontHeading: number; rearHeading: number } | null {
  if (shape.length < 2) return null;

  const hasHint = headingHintDeg !== undefined && Number.isFinite(headingHintDeg);
  const cosLat = Math.max(0.15, Math.cos((lat * Math.PI) / 180));
  let bestIdx = 0;
  let bestT = 0;
  let bestScoreM = Infinity;
  let bestDistM = Infinity;

  for (let i = 0; i < shape.length - 1; i++) {
    const ax = shape[i][1] * cosLat;
    const ay = shape[i][0];
    const bx = shape[i + 1][1] * cosLat;
    const by = shape[i + 1][0];
    const px = lon * cosLat;
    const py = lat;

    const abx = bx - ax;
    const aby = by - ay;
    const lenSq = abx * abx + aby * aby;
    const t = lenSq > 1e-12 ? Math.max(0, Math.min(1, ((px - ax) * abx + (py - ay) * aby) / lenSq)) : 0;
    const cx = ax + abx * t;
    const cy = ay + aby * t;
    const distM = Math.hypot(px - cx, py - cy) * METERS_PER_DEG_LAT;

    let scoreM = distM;
    if (hasHint) {
      const segBearing = computeLocalBearingDeg(shape[i][0], shape[i][1], shape[i + 1][0], shape[i + 1][1]);
      if (segBearing !== null && Math.abs(normalizeSignedDegrees(segBearing - headingHintDeg!)) > 90) {
        scoreM += 140;
      }
    }

    if (scoreM < bestScoreM) {
      bestScoreM = scoreM;
      bestDistM = distM;
      bestIdx = i;
      bestT = t;
    }
  }

  // Only bind to curve headings when vehicle lies within ~75m of the snapped shape
  if (bestDistM > 75) {
    return null;
  }

  const centerPt = walkPolylinePoint(shape, bestIdx, bestT, 0);
  const aheadPt = walkPolylinePoint(shape, bestIdx, bestT, frontSpanM);
  const behindPt = walkPolylinePoint(shape, bestIdx, bestT, -rearSpanM);

  const frontHeading = computeLocalBearingDeg(centerPt[0], centerPt[1], aheadPt[0], aheadPt[1]);
  const rearHeading = computeLocalBearingDeg(behindPt[0], behindPt[1], centerPt[0], centerPt[1]);
  if (frontHeading === null && rearHeading === null) return null;

  const resolvedFront = frontHeading ?? rearHeading!;
  const resolvedRear = rearHeading ?? frontHeading!;

  if (hasHint && Math.abs(normalizeSignedDegrees(resolvedFront - headingHintDeg!)) > 60) {
    return null;
  }

  return {
    frontHeading: resolvedFront,
    rearHeading: resolvedRear,
  };
}

export function buildOrientedBoxRing(
  lat: number,
  lon: number,
  headingDeg: number,
  frontM: number,
  backM: number,
  halfWidthM: number,
): Array<[number, number]> {
  return buildChamferedBoxRing(lat, lon, headingDeg, frontM, backM, halfWidthM, 0, 0, 1, 1);
}

/**
 * Builds an oriented 3D footprint polygon with optional chamfered / tapered nose and tail corners
 * in local metric tangent coordinates (no latitude distortion).
 */
export function buildChamferedBoxRing(
  lat: number,
  lon: number,
  headingDeg: number,
  frontM: number,
  backM: number,
  halfWidthM: number,
  frontChamferM = 0.6,
  backChamferM = 0.35,
  frontTaper = 0.58,
  backTaper = 0.78,
): Array<[number, number]> {
  const project = (alongM: number, acrossM: number): [number, number] => {
    const [pLat, pLon] = projectLatLonAlongHeading(lat, lon, headingDeg, alongM, acrossM);
    return [pLon, pLat];
  };

  if (frontChamferM <= 0 && backChamferM <= 0) {
    const fl = project(frontM, -halfWidthM);
    const fr = project(frontM, halfWidthM);
    const br = project(backM, halfWidthM);
    const bl = project(backM, -halfWidthM);
    return [fl, fr, br, bl, fl];
  }

  const fInner = frontM - Math.max(0, frontChamferM);
  const bInner = backM + Math.max(0, backChamferM);
  const fw = halfWidthM * frontTaper;
  const bw = halfWidthM * backTaper;

  const pts: Array<[number, number]> = [
    project(frontM, -fw),
    project(frontM, fw),
    project(fInner, halfWidthM),
    project(bInner, halfWidthM),
    project(backM, bw),
    project(backM, -bw),
    project(bInner, -halfWidthM),
    project(fInner, -halfWidthM),
  ];
  pts.push(pts[0]);
  return pts;
}

function buildPivotJointRing(lat: number, lon: number, radiusM = 0.92): Array<[number, number]> {
  const cosLat = Math.max(0.15, Math.cos((lat * Math.PI) / 180));
  const metersPerDegLon = METERS_PER_DEG_LAT * cosLat;
  const pts: Array<[number, number]> = [];
  for (let i = 0; i < 8; i++) {
    const ang = (i * Math.PI) / 4;
    pts.push([
      lon + (Math.cos(ang) * radiusM) / metersPerDegLon,
      lat + (Math.sin(ang) * radiusM) / METERS_PER_DEG_LAT,
    ]);
  }
  pts.push(pts[0]);
  return pts;
}

export interface Vehicle3dBuildInput {
  id: string;
  type: VehicleType;
  lat: number;
  lon: number;
  heading: number;
  rearHeading?: number;
  isSelected: boolean;
  isHovered: boolean;
  shipSize?: 'small' | 'yacht' | 'large';
  mainColor?: string;
  crownColor?: string;
}

function lerpDeg(a: number, b: number, t: number): number {
  const diff = normalizeSignedDegrees(b - a);
  return wrap360Degrees(a + diff * t);
}

export function buildVehicle3dFeatures(input: Vehicle3dBuildInput): GeoJSON.Feature[] {
  const { id, type, lat, lon, heading, isSelected, isHovered } = input;
  if (!supports3dExtrusionModel(type)) {
    return [];
  }

  const rearHeading = input.rearHeading ?? heading;

  if (type === 'ship') {
    const shipSize = input.shipSize ?? 'yacht';

    if (shipSize === 'small') {
      // Small boat / tender / fishing / tug (~12m): compact hull + teak foredeck + cabin + mast
      const hullColor = isSelected ? '#14B8A6' : isHovered ? '#0D9488' : '#0F766E';
      const keelRing = buildChamferedBoxRing(lat, lon, heading, 6.2, -5.6, 2.05, 3.6, 0.7, 0.08, 0.8);
      const hullRing = buildChamferedBoxRing(lat, lon, heading, 6.8, -5.8, 2.35, 4.1, 0.8, 0.06, 0.82);
      const deckRing = buildChamferedBoxRing(lat, lon, heading, 5.7, -5.2, 1.95, 3.4, 0.6, 0.1, 0.82);
      const cabinRing = buildChamferedBoxRing(lat, lon, heading, 1.4, -3.4, 1.45, 0.7, 0.4, 0.82, 0.92);
      const glassRing = buildChamferedBoxRing(lat, lon, heading, 1.6, -1.6, 1.52, 0.5, 0.25, 0.84, 0.96);
      const roofRing = buildChamferedBoxRing(lat, lon, heading, 1.5, -3.6, 1.58, 0.6, 0.3, 0.84, 0.94);
      const mastRing = buildOrientedBoxRing(lat, lon, heading, -0.2, -1.2, 0.35);

      return [
        { type: 'Feature', geometry: { type: 'Polygon', coordinates: [keelRing] }, properties: { pickId: id, color: '#0F172A', height: 0.65, baseHeight: 0 } },
        { type: 'Feature', geometry: { type: 'Polygon', coordinates: [hullRing] }, properties: { pickId: id, color: hullColor, height: 1.75, baseHeight: 0.65 } },
        { type: 'Feature', geometry: { type: 'Polygon', coordinates: [deckRing] }, properties: { pickId: id, color: '#FDE68A', height: 2.05, baseHeight: 1.75 } },
        { type: 'Feature', geometry: { type: 'Polygon', coordinates: [cabinRing] }, properties: { pickId: id, color: '#FFFFFF', height: 3.1, baseHeight: 2.05 } },
        { type: 'Feature', geometry: { type: 'Polygon', coordinates: [glassRing] }, properties: { pickId: id, color: '#18181B', height: 3.55, baseHeight: 3.1 } },
        { type: 'Feature', geometry: { type: 'Polygon', coordinates: [roofRing] }, properties: { pickId: id, color: '#F8FAFC', height: 3.85, baseHeight: 3.55 } },
        { type: 'Feature', geometry: { type: 'Polygon', coordinates: [mastRing] }, properties: { pickId: id, color: '#94A3B8', height: 5.2, baseHeight: 3.85 } },
      ];
    }

    if (shipSize === 'large') {
      // Large ferry / cargo / cruise ship (~58m): bulbous bow, multi-tier superstructure, bridge wings & twin-band funnel
      const hullLower = isSelected ? '#0F766E' : isHovered ? '#115E59' : '#134E4A';
      const hullUpper = isSelected ? '#14B8A6' : isHovered ? '#0D9488' : '#0F766E';
      const funnelColor = isSelected ? '#EF4444' : '#DC2626';

      const keelRing = buildChamferedBoxRing(lat, lon, heading, 28.5, -27.5, 6.8, 13.5, 2.8, 0.08, 0.78);
      const hullRing = buildChamferedBoxRing(lat, lon, heading, 30.2, -28.0, 7.4, 15.0, 3.0, 0.06, 0.8);
      const mainDeckRing = buildChamferedBoxRing(lat, lon, heading, 27.5, -26.5, 6.6, 13.2, 2.5, 0.08, 0.8);
      const cargoOrLowerDeck = buildChamferedBoxRing(lat, lon, heading, 16.0, -22.5, 5.8, 2.4, 1.4, 0.76, 0.9);
      const upperDeckRing = buildChamferedBoxRing(lat, lon, heading, 12.5, -21.0, 5.4, 2.0, 1.2, 0.82, 0.9);
      const bridgeRing = buildChamferedBoxRing(lat, lon, heading, 13.8, 6.2, 6.3, 1.4, 0.5, 0.88, 0.96);
      const wheelhouseTop = buildChamferedBoxRing(lat, lon, heading, 14.4, 4.5, 6.4, 1.4, 0.6, 0.88, 0.96);
      const funnelRing = buildChamferedBoxRing(lat, lon, heading, -11.5, -18.5, 2.1, 1.0, 1.0, 0.78, 0.78);
      const funnelCap = buildChamferedBoxRing(lat, lon, heading, -11.8, -18.2, 1.9, 0.8, 0.8, 0.78, 0.78);

      return [
        { type: 'Feature', geometry: { type: 'Polygon', coordinates: [keelRing] }, properties: { pickId: id, color: '#0F172A', height: 1.4, baseHeight: 0 } },
        { type: 'Feature', geometry: { type: 'Polygon', coordinates: [hullRing] }, properties: { pickId: id, color: hullLower, height: 3.6, baseHeight: 1.4 } },
        { type: 'Feature', geometry: { type: 'Polygon', coordinates: [hullRing] }, properties: { pickId: id, color: hullUpper, height: 5.2, baseHeight: 3.6 } },
        { type: 'Feature', geometry: { type: 'Polygon', coordinates: [mainDeckRing] }, properties: { pickId: id, color: '#E2E8F0', height: 5.9, baseHeight: 5.2 } },
        { type: 'Feature', geometry: { type: 'Polygon', coordinates: [cargoOrLowerDeck] }, properties: { pickId: id, color: '#F8FAFC', height: 8.6, baseHeight: 5.9 } },
        { type: 'Feature', geometry: { type: 'Polygon', coordinates: [upperDeckRing] }, properties: { pickId: id, color: '#FFFFFF', height: 10.9, baseHeight: 8.6 } },
        { type: 'Feature', geometry: { type: 'Polygon', coordinates: [bridgeRing] }, properties: { pickId: id, color: '#18181B', height: 12.2, baseHeight: 10.9 } },
        { type: 'Feature', geometry: { type: 'Polygon', coordinates: [wheelhouseTop] }, properties: { pickId: id, color: '#FFFFFF', height: 13.0, baseHeight: 12.2 } },
        { type: 'Feature', geometry: { type: 'Polygon', coordinates: [funnelRing] }, properties: { pickId: id, color: funnelColor, height: 15.2, baseHeight: 10.9 } },
        { type: 'Feature', geometry: { type: 'Polygon', coordinates: [funnelCap] }, properties: { pickId: id, color: '#18181B', height: 16.0, baseHeight: 15.2 } },
      ];
    }

    // Yacht / medium pleasure craft (~28m): sleek white hull, teak deck, wrap-around glass & flybridge
    const accentStripe = isSelected ? '#14B8A6' : isHovered ? '#0D9488' : '#0F766E';
    const keelRing = buildChamferedBoxRing(lat, lon, heading, 14.5, -13.0, 3.6, 8.8, 1.4, 0.06, 0.8);
    const hullRing = buildChamferedBoxRing(lat, lon, heading, 15.6, -13.4, 4.0, 9.5, 1.6, 0.05, 0.82);
    const foredeckRing = buildChamferedBoxRing(lat, lon, heading, 13.8, -12.6, 3.4, 8.2, 1.2, 0.08, 0.82);
    const saloonRing = buildChamferedBoxRing(lat, lon, heading, 3.8, -9.8, 2.9, 2.2, 0.9, 0.72, 0.9);
    const saloonGlassRing = buildChamferedBoxRing(lat, lon, heading, 4.6, -7.8, 2.8, 2.1, 0.6, 0.74, 0.92);
    const flybridgeRing = buildChamferedBoxRing(lat, lon, heading, 2.5, -8.5, 2.5, 1.6, 0.7, 0.78, 0.92);
    const radarArchRing = buildOrientedBoxRing(lat, lon, heading, -1.8, -3.8, 2.3);

    return [
      { type: 'Feature', geometry: { type: 'Polygon', coordinates: [keelRing] }, properties: { pickId: id, color: '#0F172A', height: 0.9, baseHeight: 0 } },
      { type: 'Feature', geometry: { type: 'Polygon', coordinates: [hullRing] }, properties: { pickId: id, color: accentStripe, height: 1.7, baseHeight: 0.9 } },
      { type: 'Feature', geometry: { type: 'Polygon', coordinates: [hullRing] }, properties: { pickId: id, color: '#FFFFFF', height: 3.1, baseHeight: 1.7 } },
      { type: 'Feature', geometry: { type: 'Polygon', coordinates: [foredeckRing] }, properties: { pickId: id, color: '#FDE68A', height: 3.45, baseHeight: 3.1 } },
      { type: 'Feature', geometry: { type: 'Polygon', coordinates: [saloonRing] }, properties: { pickId: id, color: '#F8FAFC', height: 5.0, baseHeight: 3.45 } },
      { type: 'Feature', geometry: { type: 'Polygon', coordinates: [saloonGlassRing] }, properties: { pickId: id, color: '#18181B', height: 5.9, baseHeight: 5.0 } },
      { type: 'Feature', geometry: { type: 'Polygon', coordinates: [flybridgeRing] }, properties: { pickId: id, color: '#FFFFFF', height: 6.7, baseHeight: 5.9 } },
      { type: 'Feature', geometry: { type: 'Polygon', coordinates: [radarArchRing] }, properties: { pickId: id, color: '#E2E8F0', height: 7.9, baseHeight: 6.7 } },
    ];
  }

  if (type === 'train') {
    const cabBody = input.mainColor || (isSelected ? '#DC2626' : isHovered ? '#B91C1C' : '#991B1B');
    const isWhiteLivery = /^#(fff|ffffff|f8fafc)$/i.test(cabBody);
    const coachBody = isWhiteLivery
      ? '#F8FAFC'
      : input.mainColor || (isSelected ? '#EF4444' : isHovered ? '#DC2626' : '#B91C1C');
    const crownColor = input.crownColor || (isSelected ? '#FCA5A5' : '#991B1B');
    const crownLayerColor = isWhiteLivery ? '#FFFFFF' : crownColor;
    const roofPodColor = isWhiteLivery ? crownColor : isSelected ? '#FEF2F2' : '#E5E5E5';

    // 8-car articulated consist: lead loco (car 0) + 6 intermediate passenger coaches (cars 1-6) + rear cab car (car 7)
    const CAR_COUNT = 8;
    const COACH_STEP_M = 13.6;
    const positions: Array<[number, number]> = [[lat, lon]];
    const headings: number[] = [heading];

    for (let i = 1; i < CAR_COUNT; i++) {
      const t = i / (CAR_COUNT - 1);
      const carH = lerpDeg(heading, rearHeading, t);
      headings.push(carH);
      const prevP = positions[i - 1];
      const prevH = headings[i - 1];
      const nextP = projectLatLonAlongHeading(prevP[0], prevP[1], prevH, -COACH_STEP_M);
      positions.push(nextP);
    }

    const chassisRings: Array<Array<[number, number]>> = [];
    const coachHullRings: Array<Array<[number, number]>> = [];
    const glassRings: Array<Array<[number, number]>> = [];
    const crownRings: Array<Array<[number, number]>> = [];
    const roofPodRings: Array<Array<[number, number]>> = [];

    // Lead loco (index 0)
    chassisRings.push(buildChamferedBoxRing(positions[0][0], positions[0][1], headings[0], 13.0, 0.4, 1.24, 1.2, 0.25, 0.58, 0.9));
    const locoHullRing = buildChamferedBoxRing(positions[0][0], positions[0][1], headings[0], 13.8, 0.2, 1.44, 3.0, 0.2, 0.42, 0.96);
    glassRings.push(buildChamferedBoxRing(positions[0][0], positions[0][1], headings[0], 12.9, 0.45, 1.38, 2.2, 0.2, 0.44, 0.96));
    crownRings.push(buildChamferedBoxRing(positions[0][0], positions[0][1], headings[0], 11.4, 0.35, 1.28, 1.6, 0.2, 0.5, 0.95));
    roofPodRings.push(buildOrientedBoxRing(positions[0][0], positions[0][1], headings[0], 9.2, 2.4, 0.74));

    // Intermediate coaches & rear cab (indices 1 to 7)
    for (let i = 1; i < CAR_COUNT; i++) {
      const p = positions[i];
      const h = headings[i];
      const isRear = i === CAR_COUNT - 1;

      if (isRear) {
        chassisRings.push(buildChamferedBoxRing(p[0], p[1], h, 13.0, 0.4, 1.22, 0.25, 0.7, 0.9, 0.72));
        coachHullRings.push(buildChamferedBoxRing(p[0], p[1], h, 13.2, 0.2, 1.42, 0.35, 0.9, 0.9, 0.7));
        glassRings.push(buildOrientedBoxRing(p[0], p[1], h, 12.7, 0.85, 1.37));
        crownRings.push(buildChamferedBoxRing(p[0], p[1], h, 12.8, 0.5, 1.28, 0.3, 0.7, 0.92, 0.78));
        roofPodRings.push(buildOrientedBoxRing(p[0], p[1], h, 10.6, 2.8, 0.72));
      } else {
        chassisRings.push(buildOrientedBoxRing(p[0], p[1], h, 13.0, 0.4, 1.22));
        coachHullRings.push(buildChamferedBoxRing(p[0], p[1], h, 13.2, 0.2, 1.42, 0.35, 0.35, 0.9, 0.9));
        glassRings.push(buildOrientedBoxRing(p[0], p[1], h, 12.7, 0.65, 1.37));
        crownRings.push(buildChamferedBoxRing(p[0], p[1], h, 12.8, 0.35, 1.28, 0.3, 0.3, 0.92, 0.92));
        roofPodRings.push(buildOrientedBoxRing(p[0], p[1], h, 10.6, 2.8, 0.72));
      }
    }

    return [
      {
        type: 'Feature',
        geometry: { type: 'MultiPolygon', coordinates: chassisRings.map((r) => [r]) },
        properties: { pickId: id, color: '#18181B', height: 0.52, baseHeight: 0 },
      },
      {
        type: 'Feature',
        geometry: { type: 'Polygon', coordinates: [locoHullRing] },
        properties: { pickId: id, color: cabBody, height: 1.85, baseHeight: 0.52 },
      },
      {
        type: 'Feature',
        geometry: { type: 'MultiPolygon', coordinates: coachHullRings.map((r) => [r]) },
        properties: { pickId: id, color: coachBody, height: 1.85, baseHeight: 0.52 },
      },
      {
        type: 'Feature',
        geometry: { type: 'MultiPolygon', coordinates: glassRings.map((r) => [r]) },
        properties: { pickId: id, color: '#18181B', height: 2.65, baseHeight: 1.85 },
      },
      {
        type: 'Feature',
        geometry: { type: 'MultiPolygon', coordinates: crownRings.map((r) => [r]) },
        properties: { pickId: id, color: crownLayerColor, height: 3.35, baseHeight: 2.65 },
      },
      {
        type: 'Feature',
        geometry: { type: 'MultiPolygon', coordinates: roofPodRings.map((r) => [r]) },
        properties: { pickId: id, color: roofPodColor, height: 3.74, baseHeight: 3.35 },
      },
    ];
  }

  if (type === 'tram') {
    const tramLower = input.mainColor || (isSelected ? '#16A34A' : isHovered ? '#15803D' : '#15803D');
    const tramCrown = input.crownColor || (isSelected ? '#4ADE80' : '#22C55E');
    const tramSkirt = input.mainColor ? '#18181B' : '#14532D';

    // Center articulation joint sits at (lat, lon): front car extends ahead at `heading`,
    // rear car pivots backward along `rearHeading` so curves bend smoothly instead of cutting corners!
    const pivotJoint = buildPivotJointRing(lat, lon, 0.94);

    const skirtRings = [
      buildChamferedBoxRing(lat, lon, heading, 12.2, 0.9, 0.98, 1.3, 0.2, 0.56, 0.94),
      buildChamferedBoxRing(lat, lon, rearHeading, -0.9, -12.2, 0.98, 0.2, 1.3, 0.94, 0.56),
    ];
    const bodyRings = [
      buildChamferedBoxRing(lat, lon, heading, 12.6, 0.85, 1.12, 1.65, 0.15, 0.54, 0.95),
      buildChamferedBoxRing(lat, lon, rearHeading, -0.85, -12.6, 1.12, 0.15, 1.65, 0.95, 0.54),
    ];
    const windowRings = [
      buildChamferedBoxRing(lat, lon, heading, 12.2, 1.0, 1.07, 1.5, 0.1, 0.56, 0.95),
      buildChamferedBoxRing(lat, lon, rearHeading, -1.0, -12.2, 1.07, 0.1, 1.5, 0.95, 0.56),
    ];
    const roofRings = [
      buildChamferedBoxRing(lat, lon, heading, 11.4, 1.05, 0.98, 1.2, 0.1, 0.6, 0.95),
      buildChamferedBoxRing(lat, lon, rearHeading, -1.05, -11.4, 0.98, 0.1, 1.2, 0.95, 0.6),
    ];
    const hvacAndPantographRings = [
      buildOrientedBoxRing(lat, lon, heading, 8.8, 4.4, 0.56),
      buildOrientedBoxRing(lat, lon, rearHeading, -4.4, -8.8, 0.56),
    ];

    return [
      {
        type: 'Feature',
        geometry: { type: 'Polygon', coordinates: [pivotJoint] },
        properties: { pickId: id, color: '#262626', height: 3.05, baseHeight: 0.26 },
      },
      {
        type: 'Feature',
        geometry: { type: 'MultiPolygon', coordinates: skirtRings.map((r) => [r]) },
        properties: { pickId: id, color: tramSkirt, height: 0.42, baseHeight: 0 },
      },
      {
        type: 'Feature',
        geometry: { type: 'MultiPolygon', coordinates: bodyRings.map((r) => [r]) },
        properties: { pickId: id, color: tramLower, height: 1.72, baseHeight: 0.42 },
      },
      {
        type: 'Feature',
        geometry: { type: 'MultiPolygon', coordinates: windowRings.map((r) => [r]) },
        properties: { pickId: id, color: '#18181B', height: 2.58, baseHeight: 1.72 },
      },
      {
        type: 'Feature',
        geometry: { type: 'MultiPolygon', coordinates: roofRings.map((r) => [r]) },
        properties: { pickId: id, color: tramCrown, height: 3.16, baseHeight: 2.58 },
      },
      {
        type: 'Feature',
        geometry: { type: 'MultiPolygon', coordinates: hvacAndPantographRings.map((r) => [r]) },
        properties: { pickId: id, color: '#E5E5E5', height: 3.56, baseHeight: 3.16 },
      },
    ];
  }

  // Bus: sleeker lane-accurate width + dark tinted window belt + cream rooftop HVAC pod
  const busLower = input.mainColor || (isSelected ? '#F97316' : isHovered ? '#FB923C' : '#EA580C');
  const busCrown = input.crownColor || (isSelected ? '#FB923C' : '#F97316');
  return [
    {
      type: 'Feature',
      geometry: {
        type: 'Polygon',
        coordinates: [buildChamferedBoxRing(lat, lon, heading, 5.7, -5.7, 1.02, 0.65, 0.4, 0.72, 0.85)],
      },
      properties: { pickId: id, color: '#1C1917', height: 0.42, baseHeight: 0 },
    },
    {
      type: 'Feature',
      geometry: {
        type: 'Polygon',
        coordinates: [buildChamferedBoxRing(lat, lon, heading, 6.0, -6.0, 1.18, 0.9, 0.45, 0.68, 0.88)],
      },
      properties: { pickId: id, color: busLower, height: 1.62, baseHeight: 0.42 },
    },
    {
      type: 'Feature',
      geometry: {
        type: 'Polygon',
        coordinates: [buildChamferedBoxRing(lat, lon, heading, 5.85, -5.85, 1.13, 0.85, 0.35, 0.68, 0.9)],
      },
      properties: { pickId: id, color: '#18181B', height: 2.42, baseHeight: 1.62 },
    },
    {
      type: 'Feature',
      geometry: {
        type: 'Polygon',
        coordinates: [buildChamferedBoxRing(lat, lon, heading, 5.55, -5.65, 1.09, 0.75, 0.35, 0.72, 0.9)],
      },
      properties: { pickId: id, color: busCrown, height: 2.86, baseHeight: 2.42 },
    },
    {
      type: 'Feature',
      geometry: {
        type: 'Polygon',
        coordinates: [buildOrientedBoxRing(lat, lon, heading, 2.4, -3.4, 0.72)],
      },
      properties: { pickId: id, color: '#FFEDD5', height: 3.22, baseHeight: 2.86 },
    },
  ];
}

export function isWithinViewportBounds(
  lat: number,
  lon: number,
  bounds: { getWest(): number; getEast(): number; getSouth(): number; getNorth(): number },
): boolean {
  return (
    lat >= bounds.getSouth() &&
    lat <= bounds.getNorth() &&
    lon >= bounds.getWest() &&
    lon <= bounds.getEast()
  );
}
