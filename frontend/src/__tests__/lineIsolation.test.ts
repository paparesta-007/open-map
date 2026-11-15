import { describe, expect, it } from 'vitest';
import type { VehicleRecord } from '../types';
import { buildLineWhitelistVehicleIds } from '../utils/lineIsolation';

function makeVehicle(
  id: string,
  callsign: string,
  source: string,
  routeId: string,
  destination: string,
): VehicleRecord {
  return {
    id,
    type: 'tram',
    callsign,
    lat: 45.06,
    lon: 7.67,
    speed: 22,
    heading: 90,
    altitude: 0,
    updatedAt: Date.now(),
    meta: { source, routeId, destination },
  };
}

describe('buildLineWhitelistVehicleIds', () => {
  const vehicles: VehicleRecord[] = [
    makeVehicle('torino-gtt:v9a', '9', 'torino-gtt', '9', 'TORINO ESPOSIZIONI'),
    makeVehicle('torino-gtt:v9b', '9', 'torino-gtt', '9', 'STAMPALIA'),
    makeVehicle('torino-gtt:v4', '4', 'torino-gtt', '4', 'FALCHERA'),
    makeVehicle('italia-trenitalia:RV2127', 'RV 2127', 'italia-trenitalia', 'RV', 'GENOVA BRIGNOLE'),
    makeVehicle('air:AZ123', 'AZ123', 'opensky', 'AZ123', 'ROM'),
  ];

  it('shows BOTH Verso A and Verso B of focused line while excluding every other line', () => {
    const whitelist = buildLineWhitelistVehicleIds(
      { feedId: 'torino-gtt', line: '9' },
      {
        feedId: 'torino-gtt',
        line: '9',
        vehicleType: 'tram',
        shapes: [],
        vehicleIds: ['torino-gtt:v9a'],
        activeDirectionFilter: 'ALL',
      },
      vehicles,
    );

    expect(whitelist).not.toBeNull();
    expect(whitelist!.has('torino-gtt:v9a')).toBe(true);
    expect(whitelist!.has('torino-gtt:v9b')).toBe(true);
    expect(whitelist!.has('torino-gtt:v4')).toBe(false);
    expect(whitelist!.has('italia-trenitalia:RV2127')).toBe(false);
    expect(whitelist!.has('air:AZ123')).toBe(false);
  });

  it('isolates ONLY the chosen direction (Caso A) when a specific destination filter is active', () => {
    const whitelist = buildLineWhitelistVehicleIds(
      { feedId: 'torino-gtt', line: '9' },
      {
        feedId: 'torino-gtt',
        line: '9',
        vehicleType: 'tram',
        shapes: [],
        vehicleIds: ['torino-gtt:v9a'],
        activeDirectionFilter: 'TORINO ESPOSIZIONI',
      },
      vehicles,
    );

    expect(whitelist).not.toBeNull();
    expect(whitelist!.has('torino-gtt:v9a')).toBe(true);
    expect(whitelist!.has('torino-gtt:v9b')).toBe(false);
    expect(whitelist!.has('torino-gtt:v4')).toBe(false);
  });

  it('returns null when no timetable line target is active', () => {
    expect(buildLineWhitelistVehicleIds(null, null, vehicles)).toBeNull();
  });
});
