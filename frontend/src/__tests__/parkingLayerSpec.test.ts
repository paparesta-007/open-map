import { validateStyleMin } from '@maplibre/maplibre-gl-style-spec';
import { describe, expect, it } from 'vitest';
import {
  buildParkingFeatures,
  buildParkingLayerSpec,
  PARKING_PINS_LAYER_ID,
} from '../components/ParkingLayer';

function containsZoomExpression(expr: unknown): boolean {
  if (!Array.isArray(expr)) return false;
  if (expr[0] === 'zoom') return true;
  return expr.some((item) => containsZoomExpression(item));
}

describe('ParkingLayer MapLibre style spec & features', () => {
  it('passes official MapLibre style-spec validation with zero errors', () => {
    const spec = buildParkingLayerSpec();
    expect(spec.id).toBe(PARKING_PINS_LAYER_ID);
    expect(spec.type).toBe('symbol');

    const layout = spec.layout;
    expect(layout).toBeDefined();
    if (!layout) return;

    expect(layout['icon-image']).toEqual(['get', 'sprite']);
    expect(layout['icon-size']).toEqual(['get', 'iconScale']);
    expect(layout['text-field']).toEqual(['get', 'labelText']);
    expect(layout['text-font']).toEqual(['Noto Sans Bold']);

    for (const val of Object.values(layout)) {
      if (Array.isArray(val) && val[0] !== 'interpolate' && val[0] !== 'step') {
        expect(containsZoomExpression(val)).toBe(false);
      }
    }

    const errors = validateStyleMin({
      version: 8,
      glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
      sources: {
        'parking-source': {
          type: 'geojson',
          data: { type: 'FeatureCollection', features: [] },
        },
      },
      layers: [spec],
    });
    expect(errors).toEqual([]);
  });

  it('builds GeoJSON features with status sprite, free-spot labels and pickId', () => {
    const fc = buildParkingFeatures(
      [
        {
          id: 'torino:7',
          source: 'torino-5t',
          name: 'LINGOTTO',
          city: 'Torino',
          lat: 45.0316,
          lon: 7.6626,
          freeSpots: 2312,
          occupiedSpots: 788,
          totalSpots: 3100,
          occupancyPct: 25,
          availability: 'ok',
        },
        {
          id: 'torino:51',
          source: 'torino-5t',
          name: 'PORTA NUOVA FS',
          city: 'Torino',
          lat: 45.0629,
          lon: 7.6777,
          freeSpots: 0,
          occupiedSpots: 242,
          totalSpots: 242,
          occupancyPct: 100,
          availability: 'full',
        },
      ],
      2_200,
      'torino:51',
    );

    expect(fc.features).toHaveLength(2);
    expect(fc.features[0].properties).toMatchObject({
      sprite: 'parking:ok',
      iconScale: 0.84,
      isSelected: 0,
      labelText: 'LINGOTTO (2312 lib.)',
    });
    expect(fc.features[1].properties).toMatchObject({
      sprite: 'parking:full',
      iconScale: 0.96,
      isSelected: 1,
      labelText: 'PORTA NUOVA FS (Pieno)',
    });

    const cityFc = buildParkingFeatures(
      [
        {
          id: 'torino:7',
          source: 'torino-5t',
          name: 'LINGOTTO',
          city: 'Torino',
          lat: 45.0316,
          lon: 7.6626,
          freeSpots: 2312,
          occupiedSpots: 788,
          totalSpots: 3100,
          occupancyPct: 25,
          availability: 'ok',
        },
      ],
      8_000,
      null,
    );
    expect(cityFc.features[0].properties?.labelText).toBe('');
  });
});
