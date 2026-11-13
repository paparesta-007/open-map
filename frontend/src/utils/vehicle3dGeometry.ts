import type { VehicleType } from '../types';

export const SURFACE_3D_ALTITUDE_M = 4_800;
export const SELECTED_3D_ALTITUDE_M = 12_000;
export const MAX_SURFACE_3D_MODELS = 80;

const METERS_PER_DEG_LAT = 111_320;

/**
 * Exclude metro systems because they run underground; render 3D rectangular models
 * only for above-ground rail/transit vehicles when in tilted 3D close-up view.
 */
export function supports3dExtrusionModel(type: VehicleType): boolean {
  return type === 'train' || type === 'tram' || type === 'bus';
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
  const rad = (headingDeg * Math.PI) / 180;
  // Local tangent unit vectors: forward (along heading) & right (+90 deg) in (east, north)
  const fx = Math.sin(rad);
  const fy = Math.cos(rad);
  const rx = Math.cos(rad);
  const ry = -Math.sin(rad);

  const cosLat = Math.max(0.15, Math.cos((lat * Math.PI) / 180));
  const metersPerDegLon = METERS_PER_DEG_LAT * cosLat;

  const project = (alongM: number, acrossM: number): [number, number] => {
    const eastM = fx * alongM + rx * acrossM;
    const northM = fy * alongM + ry * acrossM;
    return [lon + eastM / metersPerDegLon, lat + northM / METERS_PER_DEG_LAT];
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

export interface Vehicle3dBuildInput {
  id: string;
  type: VehicleType;
  lat: number;
  lon: number;
  heading: number;
  isSelected: boolean;
  isHovered: boolean;
}

export function buildVehicle3dFeatures(input: Vehicle3dBuildInput): GeoJSON.Feature[] {
  const { id, type, lat, lon, heading, isSelected, isHovered } = input;
  if (!supports3dExtrusionModel(type)) {
    return [];
  }

  if (type === 'train') {
    const cabBody = isSelected ? '#7C3AED' : isHovered ? '#6D28D9' : '#4C1D95';
    const coachBody = isSelected ? '#9333EA' : isHovered ? '#7C3AED' : '#6D28D9';
    const roofTint = isSelected ? '#DDD6FE' : '#C4B5FD';

    // Disjoint vertical tiers prevent Z-fighting while MapLibre shades stepped loco cab + 3 coaches
    const chassisRings = [
      buildChamferedBoxRing(lat, lon, heading, 26.2, 13.8, 1.38, 1.2, 0.3, 0.62, 0.9),
      buildOrientedBoxRing(lat, lon, heading, 12.2, -0.2, 1.32),
      buildOrientedBoxRing(lat, lon, heading, -1.7, -14.1, 1.32),
      buildOrientedBoxRing(lat, lon, heading, -15.6, -28.0, 1.32),
    ];

    const cabHullRing = buildChamferedBoxRing(lat, lon, heading, 27.4, 13.5, 1.65, 3.2, 0.25, 0.44, 0.95);
    const coachHullRings = [
      buildChamferedBoxRing(lat, lon, heading, 12.6, -0.4, 1.6, 0.4, 0.4, 0.88, 0.88),
      buildChamferedBoxRing(lat, lon, heading, -1.3, -14.3, 1.6, 0.4, 0.4, 0.88, 0.88),
      buildChamferedBoxRing(lat, lon, heading, -15.2, -28.2, 1.6, 0.4, 0.8, 0.88, 0.72),
    ];

    const roofPodRings = [
      buildChamferedBoxRing(lat, lon, heading, 23.4, 14.5, 1.05, 1.4, 0.3, 0.55, 0.92),
      buildOrientedBoxRing(lat, lon, heading, 10.6, 1.6, 0.95),
      buildOrientedBoxRing(lat, lon, heading, -3.3, -12.3, 0.95),
      buildOrientedBoxRing(lat, lon, heading, -17.2, -26.2, 0.95),
    ];

    return [
      {
        type: 'Feature',
        geometry: {
          type: 'MultiPolygon',
          coordinates: chassisRings.map((ring) => [ring]),
        },
        properties: { pickId: id, color: '#1E1B4B', height: 0.68, baseHeight: 0 },
      },
      {
        type: 'Feature',
        geometry: {
          type: 'Polygon',
          coordinates: [cabHullRing],
        },
        properties: { pickId: id, color: cabBody, height: 3.78, baseHeight: 0.68 },
      },
      {
        type: 'Feature',
        geometry: {
          type: 'MultiPolygon',
          coordinates: coachHullRings.map((ring) => [ring]),
        },
        properties: { pickId: id, color: coachBody, height: 3.6, baseHeight: 0.68 },
      },
      {
        type: 'Feature',
        geometry: {
          type: 'MultiPolygon',
          coordinates: roofPodRings.map((ring) => [ring]),
        },
        properties: { pickId: id, color: roofTint, height: 4.18, baseHeight: 3.6 },
      },
    ];
  }

  if (type === 'tram') {
    const tramBody = isSelected ? '#22C55E' : isHovered ? '#16A34A' : '#15803D';
    const bellowsRing = buildOrientedBoxRing(lat, lon, heading, 1.25, -1.25, 0.92);
    const carRings = [
      buildChamferedBoxRing(lat, lon, heading, 13.6, 1.1, 1.28, 1.6, 0.2, 0.56, 0.95),
      buildChamferedBoxRing(lat, lon, heading, -1.1, -13.6, 1.28, 0.2, 1.6, 0.95, 0.56),
    ];
    const roofRings = [
      buildOrientedBoxRing(lat, lon, heading, 9.8, 3.2, 0.72),
      buildOrientedBoxRing(lat, lon, heading, -3.2, -9.8, 0.72),
    ];

    return [
      {
        type: 'Feature',
        geometry: {
          type: 'Polygon',
          coordinates: [bellowsRing],
        },
        properties: { pickId: id, color: '#262626', height: 3.05, baseHeight: 0.3 },
      },
      {
        type: 'Feature',
        geometry: {
          type: 'MultiPolygon',
          coordinates: carRings.map((ring) => [ring]),
        },
        properties: { pickId: id, color: tramBody, height: 3.25, baseHeight: 0.4 },
      },
      {
        type: 'Feature',
        geometry: {
          type: 'MultiPolygon',
          coordinates: roofRings.map((ring) => [ring]),
        },
        properties: { pickId: id, color: '#BBF7D0', height: 3.72, baseHeight: 3.25 },
      },
    ];
  }

  // Bus: chamfered aerodynamic hull + dark chassis skirt + rooftop HVAC pod
  const busColor = isSelected ? '#FB923C' : isHovered ? '#F97316' : '#EA580C';
  return [
    {
      type: 'Feature',
      geometry: {
        type: 'Polygon',
        coordinates: [buildChamferedBoxRing(lat, lon, heading, 5.9, -5.9, 1.14, 0.7, 0.4, 0.72, 0.85)],
      },
      properties: { pickId: id, color: '#292524', height: 0.52, baseHeight: 0 },
    },
    {
      type: 'Feature',
      geometry: {
        type: 'Polygon',
        coordinates: [buildChamferedBoxRing(lat, lon, heading, 6.2, -6.2, 1.32, 0.95, 0.45, 0.68, 0.88)],
      },
      properties: { pickId: id, color: busColor, height: 2.86, baseHeight: 0.52 },
    },
    {
      type: 'Feature',
      geometry: {
        type: 'Polygon',
        coordinates: [buildOrientedBoxRing(lat, lon, heading, 2.8, -3.8, 0.86)],
      },
      properties: { pickId: id, color: '#FED7AA', height: 3.26, baseHeight: 2.86 },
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
