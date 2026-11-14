import { describe, expect, it } from 'vitest';
import { createServerApp } from '../app.js';
import {
  GbfsService,
  parseGbfsDiscovery,
  parseGbfsFreeVehicles,
  parseGbfsStations,
  parseGbfsVehicleTypes,
} from '../services/gbfsService.js';
import type { GbfsSystemConfig } from '../types.js';

const ROME_BIRD: GbfsSystemConfig = {
  id: 'bird-rome',
  operator: 'Bird',
  brandKey: 'bird',
  city: 'Roma',
  country: 'IT',
  discoveryUrl: 'https://mds.bird.co/gbfs/v2/public/rome/gbfs.json',
  centerLat: 41.9028,
  centerLon: 12.4964,
  radiusKm: 25,
};

const TURIN_COOLTRA: GbfsSystemConfig = {
  id: 'cooltra-turin',
  operator: 'Cooltra',
  brandKey: 'cooltra',
  city: 'Torino',
  country: 'IT',
  discoveryUrl: 'https://maas.zeus.cooltra.com/gbfs/turin/3.0/en/gbfs.json',
  centerLat: 45.0703,
  centerLon: 7.6869,
  radiusKm: 18,
};

describe('gbfsService parsers and API', () => {
  it('parses both GBFS v2 (language-nested) and GBFS v3 (flat) discovery payloads', () => {
    const v2Feeds = parseGbfsDiscovery({
      data: {
        en: {
          feeds: [
            { name: 'free_bike_status', url: 'https://example.com/free_bike_status.json' },
            { name: 'vehicle_types', url: 'https://example.com/vehicle_types.json' },
          ],
        },
      },
    });
    expect(v2Feeds.free_bike_status).toBe('https://example.com/free_bike_status.json');

    const v3Feeds = parseGbfsDiscovery({
      version: '3.0',
      data: {
        feeds: [
          { name: 'vehicle_status', url: 'https://example.com/v3/vehicle_status.json' },
          { name: 'station_information', url: 'https://example.com/v3/station_information.json' },
        ],
      },
    });
    expect(v3Feeds.vehicle_status).toBe('https://example.com/v3/vehicle_status.json');
    expect(v3Feeds.station_information).toBe('https://example.com/v3/station_information.json');
  });

  it('parses GBFS v2 free_bike_status and v3 vehicle_status while filtering disabled/reserved vehicles', () => {
    const types = parseGbfsVehicleTypes(
      {
        data: {
          vehicle_types: [
            {
              vehicle_type_id: 'scooter_1',
              form_factor: 'scooter_standing',
              propulsion_type: 'electric',
              name: 'Monopattino Lime Gen4',
            },
            {
              vehicle_type_id: 'ebike_1',
              form_factor: 'bicycle',
              propulsion_type: 'electric_assist',
              name: [{ language: 'it', text: 'E-Bike Assistita' }],
            },
          ],
        },
      },
      'bird',
    );

    const v2Items = parseGbfsFreeVehicles(
      ROME_BIRD,
      {
        last_updated: 1760000000,
        data: {
          bikes: [
            {
              bike_id: 'b-active',
              lat: 41.901,
              lon: 12.495,
              is_reserved: false,
              is_disabled: false,
              vehicle_type_id: 'scooter_1',
              current_fuel_percent: 0.78,
              current_range_meters: 21400,
              rental_uris: { web: 'https://ride.bird.co/unlock/b-active' },
            },
            {
              bike_id: 'b-disabled',
              lat: 41.902,
              lon: 12.496,
              is_reserved: false,
              is_disabled: true,
            },
            {
              bike_id: 'b-reserved',
              lat: 41.903,
              lon: 12.497,
              is_reserved: true,
              is_disabled: false,
            },
          ],
        },
      },
      types,
    );

    expect(v2Items).toHaveLength(1);
    expect(v2Items[0]).toMatchObject({
      id: 'bird-rome::v::b-active',
      operator: 'Bird',
      brandKey: 'bird',
      category: 'scooter',
      batteryPct: 78,
      rangeMeters: 21400,
      rentalUrl: 'https://ride.bird.co/unlock/b-active',
    });

    const v3Items = parseGbfsFreeVehicles(
      TURIN_COOLTRA,
      {
        last_updated: '2026-11-14T15:00:00Z',
        data: {
          vehicles: [
            {
              vehicle_id: 'cool-99',
              lat: 45.069,
              lon: 7.685,
              is_reserved: false,
              is_disabled: false,
              vehicle_type_id: 'ebike_1',
              current_fuel_percent: 64,
              current_range_meters: 31000,
            },
          ],
        },
      },
      types,
    );

    expect(v3Items).toHaveLength(1);
    expect(v3Items[0]).toMatchObject({
      id: 'cooltra-turin::v::cool-99',
      category: 'ebike',
      name: 'E-Bike Assistita',
      batteryPct: 64,
      rangeMeters: 31000,
    });
  });

  it('joins station_information and station_status across GBFS v2 and v3 schemas', () => {
    const stations = parseGbfsStations(
      {
        id: 'milan-bikemi',
        operator: 'BikeMi',
        brandKey: 'bikemi',
        city: 'Milano',
        country: 'IT',
        discoveryUrl: 'https://gbfs.urbansharing.com/bikemi.com/gbfs.json',
        centerLat: 45.4642,
        centerLon: 9.19,
        radiusKm: 18,
      },
      {
        data: {
          stations: [
            { station_id: '101', name: 'Duomo', lat: 45.4641, lon: 9.1919, capacity: 36 },
            { station_id: '102', name: [{ language: 'it', text: 'Garibaldi' }], lat: 45.485, lon: 9.187 },
          ],
        },
      },
      {
        last_updated: 1760000100,
        data: {
          stations: [
            { station_id: '101', num_bikes_available: 14, num_docks_available: 22, is_renting: true },
            { station_id: '102', num_vehicles_available: 6, num_docks_available: 10, is_installed: true, is_renting: true },
          ],
        },
      },
    );

    expect(stations).toHaveLength(2);
    expect(stations[0]).toMatchObject({
      id: 'milan-bikemi::s::101',
      category: 'station',
      name: 'Duomo',
      freeBikes: 14,
      freeDocks: 22,
      capacity: 36,
    });
    expect(stations[1]).toMatchObject({
      id: 'milan-bikemi::s::102',
      category: 'station',
      name: 'Garibaldi',
      freeBikes: 6,
      freeDocks: 10,
      capacity: 16,
    });
  });

  it('serves /api/micromobility/bbox and /api/micromobility/:id with round-robin operator fairness', async () => {
    const gbfsService = new GbfsService([ROME_BIRD, TURIN_COOLTRA]);
    gbfsService.seedForTest(
      'bird-rome',
      Array.from({ length: 12 }, (_, idx) => ({
        id: `bird-rome::v::${idx}`,
        systemId: 'bird-rome',
        operator: 'Bird',
        brandKey: 'bird',
        city: 'Roma',
        category: 'scooter',
        lat: 41.9028 + idx * 0.0001,
        lon: 12.4964,
        batteryPct: 85,
        rangeMeters: 18000,
        freeBikes: null,
        freeDocks: null,
        capacity: null,
      })),
    );
    gbfsService.seedForTest('cooltra-turin', []);

    const { fastify } = await createServerApp({ gbfsService });
    try {
      const bboxRes = await fastify.inject({
        method: 'GET',
        url: '/api/micromobility/bbox?minLat=41.89&maxLat=41.92&minLon=12.48&maxLon=12.51&max=10',
      });
      expect(bboxRes.statusCode).toBe(200);
      const body = bboxRes.json();
      expect(body.total).toBe(12);
      expect(body.items).toHaveLength(10);
      expect(body.systems[0].operator).toBe('Bird');

      const detailRes = await fastify.inject({
        method: 'GET',
        url: `/api/micromobility/${encodeURIComponent('bird-rome::v::0')}`,
      });
      expect(detailRes.statusCode).toBe(200);
      expect(detailRes.json().item.batteryPct).toBe(85);
    } finally {
      await fastify.close();
    }
  });
});
