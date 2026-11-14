import { describe, expect, it, vi } from 'vitest';
import type { Map as MapLibreMap } from 'maplibre-gl';
import { buildSelectedPlaceGeoJson } from '../components/SelectedPlaceLayer';
import { ensureOverlayAnchors, OVERLAY_ANCHORS } from '../utils/mapStyles';
import type { PlaceSearchResult } from '../types';

describe('buildSelectedPlaceGeoJson', () => {
  it('returns empty feature collection when place is null or a transit stop', () => {
    expect(buildSelectedPlaceGeoJson(null).features).toHaveLength(0);

    const stopPlace: PlaceSearchResult = {
      id: 'stop:123',
      name: 'Fermata Garibaldi',
      kind: 'station',
      lat: 45.073,
      lon: 7.679,
      stopId: '123',
      feedId: 'torino-gtt',
    };
    expect(buildSelectedPlaceGeoJson(stopPlace).features).toHaveLength(0);
  });

  it('builds a point pin feature for streets, POIs, and coordinates', () => {
    const street: PlaceSearchResult = {
      id: 'osm:999',
      name: 'Via Po, 14',
      subtitle: 'Torino, Italia',
      kind: 'address',
      lat: 45.0695,
      lon: 7.6889,
    };
    const fc = buildSelectedPlaceGeoJson(street);
    expect(fc.features).toHaveLength(1);
    expect(fc.features[0]?.geometry).toEqual({
      type: 'Point',
      coordinates: [7.6889, 45.0695],
    });
    expect(fc.features[0]?.properties?.name).toBe('Via Po, 14');
  });
});

describe('ensureOverlayAnchors', () => {
  it('returns false without throwing when style JSON is not ready yet', () => {
    const mapWithoutStyle = {
      getStyle: () => undefined,
      getSource: vi.fn(),
      getLayer: vi.fn(),
      addSource: vi.fn(),
      addLayer: vi.fn(),
    } as unknown as MapLibreMap;

    expect(ensureOverlayAnchors(mapWithoutStyle)).toBe(false);

    const throwingMap = {
      getStyle: () => ({ layers: [] }),
      getSource: () => undefined,
      getLayer: () => undefined,
      addSource: () => {
        throw new Error('Style is not done loading.');
      },
      addLayer: vi.fn(),
    } as unknown as MapLibreMap;

    expect(() => ensureOverlayAnchors(throwingMap)).not.toThrow();
    expect(ensureOverlayAnchors(throwingMap)).toBe(false);
  });

  it('adds anchor source and all ordered anchor layers on style.load even while tiles still stream (isStyleLoaded() === false)', () => {
    const sources = new Set<string>();
    const layers = new Set<string>();
    const addSource = vi.fn((id: string) => {
      sources.add(id);
    });
    const addLayer = vi.fn((layer: { id: string }) => {
      layers.add(layer.id);
    });
    const map = {
      isStyleLoaded: () => false,
      getStyle: () => ({ layers: [] }),
      getSource: (id: string) => (sources.has(id) ? {} : undefined),
      getLayer: (id: string) => (layers.has(id) ? {} : undefined),
      addSource,
      addLayer,
    } as unknown as MapLibreMap;

    expect(ensureOverlayAnchors(map)).toBe(true);
    expect(sources.has('overlay-anchor-src')).toBe(true);
    for (const anchorId of Object.values(OVERLAY_ANCHORS)) {
      expect(layers.has(anchorId)).toBe(true);
    }
  });
});
