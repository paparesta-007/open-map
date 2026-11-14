import { describe, expect, it } from 'vitest';
import {
  parseDigitrafficFeatures,
  parseKystdatahusetFeatures,
  parseOpenWatersFeatures,
} from '../workers/shipWorker.js';

describe('ShipWorker public AIS parsers', () => {
  it('parses OpenWaters GeoJSON Point features with knots->m/s conversion and destination', () => {
    const payload = {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          id: 248159000,
          geometry: { type: 'Point', coordinates: [8.9329, 43.9572] },
          properties: {
            mmsi: 248159000,
            name: 'ZAPPHIRE',
            sog: 10,
            cog: 167,
            heading: 173,
            destination: 'GENOVA',
          },
        },
        {
          type: 'Feature',
          id: 1,
          geometry: { type: 'Point', coordinates: [0, 0] },
          properties: { mmsi: 1 },
        },
      ],
    };

    const records = parseOpenWatersFeatures(payload, 1000);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      id: 'ship:248159000',
      type: 'ship',
      callsign: 'ZAPPHIRE',
      lat: 43.9572,
      lon: 8.9329,
      heading: 173,
      meta: {
        mmsi: '248159000',
        destination: 'GENOVA',
        source: 'openwaters',
      },
    });
    expect(records[0].speed).toBeCloseTo(5.14444, 4);
  });

  it('parses Digitraffic locations joined with vessel metadata', () => {
    const meta = new Map([
      ['230992000', { name: 'MEGASTAR', destination: 'HELSINKI', callSign: 'OJRI' }],
    ]);
    const payload = {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          mmsi: 230992000,
          geometry: { type: 'Point', coordinates: [24.92, 60.15] },
          properties: { mmsi: 230992000, sog: 18, cog: 12.5, heading: 511 },
        },
      ],
    };

    const records = parseDigitrafficFeatures(payload, meta, 2000);
    expect(records).toHaveLength(1);
    expect(records[0].callsign).toBe('MEGASTAR');
    expect(records[0].heading).toBe(12.5);
    expect(records[0].meta?.destination).toBe('HELSINKI');
    expect(records[0].meta?.source).toBe('digitraffic');
  });

  it('parses Kystdatahuset LineString features using the latest coordinate', () => {
    const payload = {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          geometry: {
            type: 'LineString',
            coordinates: [
              [6.78, 58.08],
              [6.82, 58.11],
            ],
          },
          properties: {
            mmsi: 258396000,
            ship_name: 'POLAR FRIGG',
            speed: 0,
            cog: 184.8,
            true_heading: 317,
            destination: 'FARSUND',
          },
        },
      ],
    };

    const records = parseKystdatahusetFeatures(payload, 3000);
    expect(records).toHaveLength(1);
    expect(records[0].lat).toBe(58.11);
    expect(records[0].lon).toBe(6.82);
    expect(records[0].heading).toBe(317);
    expect(records[0].meta?.destination).toBe('FARSUND');
  });
});
