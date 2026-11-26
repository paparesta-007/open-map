import { describe, expect, it } from 'vitest';
import { createServerApp } from '../app.js';
import { aggregateSensorCommunityReadings } from '../services/airQualityWeatherService.js';
import { parseEarthquakeFeatures, parseEonetEvents, parseGdacsFeatures } from '../services/alertsService.js';
import { parseOpenAedFeatures } from '../services/essentialsService.js';
import { mapOsmEvToPoi } from '../services/evChargerService.js';
import { boundsToGridCells, interleaveRoundRobin } from '../services/everydayPoiUtils.js';
import { parseInPostPoints } from '../services/lockerService.js';
import { parse5tTrafficXml, parse5tZtlXml } from '../services/trafficZtlService.js';

describe('Everyday open-data parsers & routes', () => {
  it('parses OSM charging stations cleanly with CCS/Type2 badges', () => {
    const poi = mapOsmEvToPoi('ev:osm:node:123', 45.07, 7.68, {
      operator: 'Be Charge',
      capacity: '2',
      'socket:type2_combo': '2',
      'socket:type2_combo:output': '110 kW',
      'addr:street': 'Via Roma',
      'addr:housenumber': '10',
    });
    expect(poi.layer).toBe('ev');
    expect(poi.title).toBe('Be Charge');
    expect(poi.badge).toContain('110kW');
    expect(poi.badge).toContain('2p');
    expect(poi.address).toBe('Via Roma 10');
  });

  it('aggregates Sensor.Community outdoor readings per location and ignores indoor sensors', () => {
    const pins = aggregateSensorCommunityReadings([
      {
        location: { id: 101, latitude: '45.07', longitude: '7.68', indoor: 0 },
        sensordatavalues: [
          { value_type: 'P2', value: '18.5' },
          { value_type: 'P1', value: '32.0' },
        ],
        timestamp: '2026-11-18 19:00:00',
      },
      {
        location: { id: 101, latitude: '45.07', longitude: '7.68', indoor: 0 },
        sensordatavalues: [{ value_type: 'temperature', value: '12.4' }],
      },
      {
        location: { id: 202, latitude: '45.08', longitude: '7.69', indoor: 1 },
        sensordatavalues: [{ value_type: 'P2', value: '90.0' }],
      },
    ]);
    expect(pins).toHaveLength(1);
    expect(pins[0].id).toBe('air:sc:101');
    expect(pins[0].status).toBe('warn');
    expect(pins[0].metrics?.temperatureC).toBe(12.4);
  });

  it('parses 5T Torino traffic XML and ZTL polygons with closed rings', () => {
    const trafficXml = `
      <traffic_data generation_time="2026-11-18T19:10:00Z">
        <FDT_data lcd1="40121" Road_name="Corso Regina" direction="positive" lat="45.09" lng="7.62"><speedflow flow="480" speed="15"/></FDT_data>
        <FDT_data lcd1="40122" Road_name="Corso Zero" direction="negative" lat="45.08" lng="7.63"><speedflow flow="0" speed="0"/></FDT_data>
      </traffic_data>`;
    const sensors = parse5tTrafficXml(trafficXml);
    expect(sensors).toHaveLength(1);
    expect(sensors[0].status).toBe('critical');
    expect(sensors[0].badge).toBe('15 km/h');

    const ztlXml = `
      <access_control_info>
        <ztl id="1" name="ZTL Centrale">
          <polyline>
            <point lat="45.06" lng="7.66"/>
            <point lat="45.07" lng="7.67"/>
            <point lat="45.08" lng="7.68"/>
          </polyline>
        </ztl>
      </access_control_info>`;
    const zones = parse5tZtlXml(ztlXml);
    expect(zones).toHaveLength(1);
    expect(zones[0].geometry.type).toBe('Polygon');
    const ring = zones[0].geometry.coordinates[0] as number[][];
    expect(ring[0]).toEqual(ring[ring.length - 1]);
  });

  it('parses InPost lockers, INGV earthquakes, NASA EONET and OpenAEDMap items', () => {
    const lockers = parseInPostPoints([
      {
        name: 'ITTO01',
        display_name: 'Locker Centro',
        type: ['parcel_locker'],
        status: 'Operating',
        location: { latitude: 45.07, longitude: 7.68 },
        opening_hours: '24/7',
      },
    ]);
    expect(lockers[0].badge).toBe('Locker 24/7');

    const quakes = parseEarthquakeFeatures(
      [
        {
          id: 'eq1',
          properties: { eventId: 42, mag: 4.3, place: 'Appennino' },
          geometry: { coordinates: [10.7, 44.2, 12] },
        },
      ],
      'INGV',
    );
    expect(quakes[0].status).toBe('critical');
    expect(quakes[0].badge).toBe('M4.3');

    const events = parseEonetEvents([
      {
        id: 'E1',
        title: 'Wildfire Etna',
        categories: [{ title: 'Wildfires' }],
        geometry: [{ type: 'Point', coordinates: [15.0, 37.7], date: '2026-11-18T12:00:00Z' }],
      },
    ]);
    expect(events[0].layer).toBe('alerts');

    const aeds = parseOpenAedFeatures([
      {
        geometry: { type: 'Point', coordinates: [11.72, 46.55] },
        properties: { '@osm_id': 99, indoor: 'no', name: 'Piazza DAE' },
      },
    ]);
    expect(aeds[0].category).toBe('aed');
    expect(aeds[0].badge).toBe('DAE 24h');

    const gdacs = parseGdacsFeatures([
      {
        geometry: { type: 'Point', coordinates: [12.5, 41.9] },
        properties: { eventtype: 'FL', eventid: 77, name: 'Flood Lazio', alertlevel: 'Orange' },
      },
    ]);
    expect(gdacs[0].status).toBe('warn');
    expect(gdacs[0].badge).toContain('FL');

    const interleaved = interleaveRoundRobin([['a1', 'a2', 'a3'], ['b1'], ['c1', 'c2']], 5);
    expect(interleaved).toEqual(['a1', 'b1', 'c1', 'a2', 'c2']);
  });

  it('boundsToGridCells skips massive continent zooms and returns capped grid keys', () => {
    expect(boundsToGridCells({ minLat: 35, maxLat: 47, minLon: 6, maxLon: 18 })).toEqual([]);
    const cells = boundsToGridCells({ minLat: 45.0, maxLat: 45.15, minLon: 7.6, maxLon: 7.75 }, 0.14, 3);
    expect(cells.length).toBeGreaterThan(0);
    expect(cells.length).toBeLessThanOrEqual(3);
  });

  it('serves /api/everyday/bbox and /api/everyday/:id from injected everydayService', async () => {
    const ctx = await createServerApp();
    try {
      const resEmpty = await ctx.fastify.inject({
        method: 'GET',
        url: '/api/everyday/bbox?minLat=45.0&maxLat=45.1&minLon=7.6&maxLon=7.7&layers=',
      });
      expect(resEmpty.statusCode).toBe(200);
      expect(resEmpty.json().total).toBe(0);

      const badEnv = await ctx.fastify.inject({
        method: 'GET',
        url: '/api/environment/point?lat=abc&lon=7.6',
      });
      expect(badEnv.statusCode).toBe(400);
    } finally {
      await ctx.fastify.close();
    }
  });
});
