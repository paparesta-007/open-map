import { describe, expect, it } from 'vitest';
import { validateStyleMin } from '@maplibre/maplibre-gl-style-spec';
import { buildStopIconLayerSpec, buildStopLabelLayerSpec } from '../components/StopLayer';

describe('StopLayer MapLibre style validity and visibility rules', () => {
  it('produces valid icon and label layer specs accepted by MapLibre style validator', () => {
    const iconSpec = buildStopIconLayerSpec();
    const labelSpec = buildStopLabelLayerSpec();
    const style = {
      version: 8,
      glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
      sources: {
        'stops-source': {
          type: 'geojson',
          data: { type: 'FeatureCollection', features: [] },
        },
      },
      layers: [labelSpec, iconSpec],
    };

    const errors = validateStyleMin(style as any);
    expect(errors).toEqual([]);
  });

  it('never hides stop icons via text/symbol collision and enforces minzoom + crisp HiDPI scaling', () => {
    const iconSpec = buildStopIconLayerSpec() as any;
    expect(iconSpec.minzoom).toBeGreaterThanOrEqual(10);
    expect(iconSpec.layout['icon-allow-overlap']).toBe(true);
    expect(iconSpec.layout['icon-ignore-placement']).toBe(true);

    // Ensure lowest zoom stop multiplier stays crisp (>= 0.6, i.e. >= 19px on 32px base) rather than shrinking into tiny specks
    const iconSize = iconSpec.layout['icon-size'];
    expect(Array.isArray(iconSize)).toBe(true);
    expect(iconSize[0]).toBe('interpolate');
    const lowestStopExpr = iconSize[4];
    expect(lowestStopExpr[0]).toBe('*');
    expect(lowestStopExpr[1]).toBeGreaterThanOrEqual(0.6);
  });
});
