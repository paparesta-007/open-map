import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServerApp, type AppContext } from '../app.js';
import {
  ParkingService,
  parseBolognaOdsJson,
  parseFirenzeGeoJson,
  parseOpenDataHubStations,
  parseTorino5tXml,
  parseVeronaAmt3Json,
} from '../services/parkingService.js';

describe('ParkingService parsers & spatial queries', () => {
  it('parses Torino 5T XML skipping offline stations without Free count', () => {
    const xml = `
      <traffic_data generation_time="2026-11-14T14:42:52Z">
        <PK_data Name="BODONI" ID="2" status="1" Total="460" Free="7" tendence="1" lat="45.063553" lng="7.683574"/>
        <PK_data Name="ROMA SAN CARLO" ID="10" status="1" Total="500" Free="320" lat="45.0672" lng="7.6819"/>
        <PK_data Name="OFFLINE_PK" ID="99" status="0" Total="200" lat="45.0700" lng="7.6900"/>
      </traffic_data>
    `;
    const rows = parseTorino5tXml(xml);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      id: 'torino:2',
      source: 'torino-5t',
      city: 'Torino',
      freeSpots: 7,
      occupiedSpots: 453,
      totalSpots: 460,
      occupancyPct: 98,
      availability: 'low',
    });
    expect(rows[1]).toMatchObject({
      id: 'torino:10',
      freeSpots: 320,
      occupiedSpots: 180,
      availability: 'ok',
    });
  });

  it('parses Firenze GeoJSON and clamps anomalous free > total counts', () => {
    const geojson = {
      type: 'FeatureCollection',
      features: [
        {
          geometry: { type: 'Point', coordinates: [11.249, 43.776] },
          properties: {
            id: '101',
            nome: 'S.M.N. - Stazione',
            indirizzo: 'Piazza della Stazione',
            citta: 'Firenze',
            posti_totali: '900',
            posti_liberi: '0',
            orario: '00:00 - 24:00',
            tariffe: '€ 3,80/ora',
            ultimo_aggiornamento: '14/11/2026 15:40',
          },
        },
        {
          geometry: { type: 'Point', coordinates: [11.22, 43.79] },
          properties: {
            id: '102',
            nome: 'Palazzo di Giustizia - Novoli',
            citta: 'Firenze',
            posti_totali: '242',
            posti_liberi: '279',
          },
        },
      ],
    };
    const rows = parseFirenzeGeoJson(geojson);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      id: 'firenze:101',
      freeSpots: 0,
      occupiedSpots: 900,
      totalSpots: 900,
      occupancyPct: 100,
      availability: 'full',
      schedule: '00:00 - 24:00',
    });
    expect(rows[1]).toMatchObject({
      id: 'firenze:102',
      freeSpots: 279,
      occupiedSpots: 0,
      totalSpots: 242,
      occupancyPct: 0,
      availability: 'ok',
    });
  });

  it('parses Bologna Opendatasoft JSON and Verona AMT3 JSON', () => {
    const bologna = parseBolognaOdsJson({
      results: [
        {
          guid: 'b1',
          parcheggio: 'Autostazione',
          posti_liberi: 120,
          posti_occupati: 380,
          posti_totali: 500,
          data: '2026-11-14T15:30:00+00:00',
          coordinate: { lat: 44.5048, lon: 11.3474 },
        },
      ],
    });
    expect(bologna).toHaveLength(1);
    expect(bologna[0]).toMatchObject({
      id: 'bologna:b1',
      city: 'Bologna',
      freeSpots: 120,
      occupiedSpots: 380,
      occupancyPct: 76,
      availability: 'ok',
    });

    const verona = parseVeronaAmt3Json({
      'Numeri Parcheggi': [
        {
          id: '217',
          ts: '1794667841',
          parcheggio: 'Centro',
          posti_totali: '429',
          posti_liberi: '3',
          parkingNumberOfOccupiedSpaces: '426',
        },
      ],
    });
    expect(verona).toHaveLength(1);
    expect(verona[0]).toMatchObject({
      id: 'verona:217',
      city: 'Verona',
      freeSpots: 3,
      occupiedSpots: 426,
      totalSpots: 429,
      occupancyPct: 99,
      availability: 'low',
    });
  });

  it('parses OpenDataHub South Tyrol excluding Swiss SBB entries and deriving totals when capacity=-1', () => {
    const stations = {
      data: [
        {
          scode: 'BZ01',
          sname: 'Walther',
          sorigin: 'COMUNE_BZ',
          scoordinate: { x: 11.354, y: 46.498 },
          smetadata: { capacity: 500, municipality: 'Bolzano', mainaddress: 'Piazza Walther' },
        },
        {
          scode: 'A1',
          sname: 'Airport',
          sorigin: 'ABD',
          scoordinate: { x: 11.326, y: 46.46 },
          smetadata: { capacity: -1, municipality: 'Bolzano' },
        },
        {
          scode: 'SBB1',
          sname: 'Zurich',
          sorigin: 'SBB',
          scoordinate: { x: 8.54, y: 47.37 },
          smetadata: { capacity: 100 },
        },
      ],
    };
    const latest = {
      data: [
        { scode: 'BZ01', sorigin: 'COMUNE_BZ', tname: 'free', mvalue: 140, mvalidtime: '2026-11-14T14:40:00Z' },
        { scode: 'A1', sorigin: 'ABD', tname: 'free', mvalue: 55, mvalidtime: '2026-11-14T14:41:00Z' },
        { scode: 'A1', sorigin: 'ABD', tname: 'occupied', mvalue: 45, mvalidtime: '2026-11-14T14:41:00Z' },
        { scode: 'SBB1', sorigin: 'SBB', tname: 'free', mvalue: 20, mvalidtime: '2026-11-14T14:41:00Z' },
      ],
    };
    const rows = parseOpenDataHubStations(stations, latest);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      id: 'odh:COMUNE_BZ:BZ01',
      city: 'Bolzano',
      freeSpots: 140,
      occupiedSpots: 360,
      totalSpots: 500,
    });
    expect(rows[1]).toMatchObject({
      id: 'odh:ABD:A1',
      freeSpots: 55,
      occupiedSpots: 45,
      totalSpots: 100,
      occupancyPct: 45,
    });
  });
});

describe('Parking API routes integration', () => {
  let ctx: AppContext;
  let baseUrl = '';

  beforeAll(async () => {
    const parkingService = new ParkingService();
    parkingService.setParkingsForTest([
      {
        id: 'torino:2',
        source: 'torino-5t',
        name: 'BODONI',
        city: 'Torino',
        operator: 'GTT / 5T Torino',
        lat: 45.0635,
        lon: 7.6835,
        freeSpots: 7,
        occupiedSpots: 453,
        totalSpots: 460,
        occupancyPct: 98,
        availability: 'low',
      },
      {
        id: 'bologna:b1',
        source: 'bologna-ods',
        name: 'Autostazione',
        city: 'Bologna',
        lat: 44.5048,
        lon: 11.3474,
        freeSpots: 120,
        occupiedSpots: 380,
        totalSpots: 500,
        occupancyPct: 76,
        availability: 'ok',
      },
    ]);
    ctx = await createServerApp({ ttlMs: 60_000, broadcastIntervalMs: 10_000, feeds: [], parkingService });
    await ctx.fastify.listen({ port: 0, host: '127.0.0.1' });
    baseUrl = `http://127.0.0.1:${(ctx.fastify.server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    ctx.gateway.stop();
    ctx.store.stopCleanup();
    await ctx.fastify.close();
  });

  it('serves /api/parkings/bbox, /api/parkings/search and /api/parkings/:id', async () => {
    const bboxRes = await fetch(`${baseUrl}/api/parkings/bbox?minLat=45&maxLat=45.2&minLon=7.5&maxLon=7.8`);
    expect(bboxRes.status).toBe(200);
    const bboxJson = (await bboxRes.json()) as { total: number; parkings: Array<{ id: string }> };
    expect(bboxJson.total).toBe(1);
    expect(bboxJson.parkings[0].id).toBe('torino:2');

    const searchRes = await fetch(`${baseUrl}/api/parkings/search?q=autostazione`);
    expect(searchRes.status).toBe(200);
    const searchJson = (await searchRes.json()) as { parkings: Array<{ id: string }> };
    expect(searchJson.parkings.map((p) => p.id)).toContain('bologna:b1');

    const detailRes = await fetch(`${baseUrl}/api/parkings/${encodeURIComponent('torino:2')}`);
    expect(detailRes.status).toBe(200);
    const detailJson = (await detailRes.json()) as { parking: { freeSpots: number } };
    expect(detailJson.parking.freeSpots).toBe(7);

    const notFoundRes = await fetch(`${baseUrl}/api/parkings/non-existent`);
    expect(notFoundRes.status).toBe(404);
  });
});
