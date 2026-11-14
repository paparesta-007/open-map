import { describe, expect, it } from 'vitest';
import { buildSelectedPlaceGeoJson } from '../components/SelectedPlaceLayer';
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
