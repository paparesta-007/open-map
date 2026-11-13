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

  const frontLeft = project(frontM, -halfWidthM);
  const frontRight = project(frontM, halfWidthM);
  const backRight = project(backM, halfWidthM);
  const backLeft = project(backM, -halfWidthM);

  return [frontLeft, frontRight, backRight, backLeft, frontLeft];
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
    const cabColor = isSelected ? '#9333EA' : isHovered ? '#7C3AED' : '#4C1D95';
    const coachColor = isSelected ? '#A855F7' : isHovered ? '#8B5CF6' : '#6D28D9';

    // Lead locomotive rectangular box + 3 coupled passenger car rectangular boxes
    const cabRing = buildOrientedBoxRing(lat, lon, heading, 26.5, 13.5, 1.65);
    const coachRings = [
      buildOrientedBoxRing(lat, lon, heading, 12.4, -0.4, 1.55),
      buildOrientedBoxRing(lat, lon, heading, -1.5, -14.3, 1.55),
      buildOrientedBoxRing(lat, lon, heading, -15.4, -28.2, 1.55),
    ];

    return [
      {
        type: 'Feature',
        geometry: {
          type: 'Polygon',
          coordinates: [cabRing],
        },
        properties: {
          pickId: id,
          color: cabColor,
          height: 4.4,
          baseHeight: 0,
        },
      },
      {
        type: 'Feature',
        geometry: {
          type: 'MultiPolygon',
          coordinates: coachRings.map((ring) => [ring]),
        },
        properties: {
          pickId: id,
          color: coachColor,
          height: 3.9,
          baseHeight: 0,
        },
      },
    ];
  }

  if (type === 'tram') {
    const tramColor = isSelected ? '#22C55E' : isHovered ? '#16A34A' : '#15803D';
    const cars = [
      buildOrientedBoxRing(lat, lon, heading, 13.2, 0.5, 1.25),
      buildOrientedBoxRing(lat, lon, heading, -0.5, -13.2, 1.25),
    ];
    return [
      {
        type: 'Feature',
        geometry: {
          type: 'MultiPolygon',
          coordinates: cars.map((ring) => [ring]),
        },
        properties: {
          pickId: id,
          color: tramColor,
          height: 3.45,
          baseHeight: 0,
        },
      },
    ];
  }

  // Bus: single rectangular coach
  const busColor = isSelected ? '#FB923C' : isHovered ? '#F97316' : '#EA580C';
  return [
    {
      type: 'Feature',
      geometry: {
        type: 'Polygon',
        coordinates: [buildOrientedBoxRing(lat, lon, heading, 6.2, -6.2, 1.3)],
      },
      properties: {
        pickId: id,
        color: busColor,
        height: 3.15,
        baseHeight: 0,
      },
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
