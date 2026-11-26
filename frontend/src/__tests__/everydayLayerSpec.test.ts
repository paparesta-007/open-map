import { describe, expect, it } from 'vitest';
import { validateStyleMin } from '@maplibre/maplibre-gl-style-spec';
import { buildEverydayPoiPinLayerSpec } from '../components/EverydayPoiLayer';

describe('EverydayPoiLayer MapLibre style validity', () => {
  it('produces a pin layer spec accepted by MapLibre style validator with zero errors', () => {
    const style = {
      version: 8,
      sources: {
        'everyday-poi-src': {
          type: 'geojson',
          data: { type: 'FeatureCollection', features: [] },
        },
      },
      layers: [buildEverydayPoiPinLayerSpec()],
    };

    const errors = validateStyleMin(style as any);
    expect(errors).toEqual([]);
  });
});
