import { describe, expect, it } from 'vitest';
import { validateStyleMin } from '@maplibre/maplibre-gl-style-spec';
import {
  buildMicromobilityFeatures,
  buildMicromobilityLayerSpec,
} from '../components/MicromobilityLayer';
import type { MicromobilityRecord } from '../types';

describe('MicromobilityLayer MapLibre style validity', () => {
  it('produces a MapLibre style accepted with zero validation errors', () => {
    const style = {
      version: 8,
      sources: {
        'micromobility-pins-src': {
          type: 'geojson',
          data: { type: 'FeatureCollection', features: [] },
        },
      },
      layers: [buildMicromobilityLayerSpec()],
    };

    const errors = validateStyleMin(style as any);
    expect(errors).toEqual([]);
  });

  it('builds GeoJSON features for scooters, e-bikes, mopeds and stations', () => {
    const sample: MicromobilityRecord[] = [
      {
        id: 'bird-rome::v::1',
        systemId: 'bird-rome',
        operator: 'Bird',
        brandKey: 'bird',
        city: 'Roma',
        category: 'scooter',
        lat: 41.9028,
        lon: 12.4964,
        batteryPct: 82,
        rangeMeters: 19400,
        freeBikes: null,
        freeDocks: null,
        capacity: null,
      },
      {
        id: 'milan-bikemi::s::10',
        systemId: 'milan-bikemi',
        operator: 'BikeMi',
        brandKey: 'bikemi',
        city: 'Milano',
        category: 'station',
        name: 'Duomo',
        lat: 45.4641,
        lon: 9.1919,
        batteryPct: null,
        rangeMeters: null,
        freeBikes: 9,
        freeDocks: 15,
        capacity: 24,
      },
    ];

    const features = buildMicromobilityFeatures(
      sample,
      'bird-rome::v::1',
      (r) => `micro:${r.brandKey}:${r.category}`,
    );

    expect(features).toHaveLength(2);
    expect(features[0].properties.iconScale).toBe(0.92);
    expect(features[0].properties.pickId).toContain('micro::');
    expect(features[0].properties.pickId).toContain('Monopattino');
    expect(features[0].properties.pickId).toContain('82%25');
    expect(features[1].properties.label).toBe('9');
    expect(features[1].properties.pickId).toContain('9%20bici');
  });
});
