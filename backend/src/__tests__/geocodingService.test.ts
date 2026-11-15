import { afterEach, describe, expect, it, vi } from 'vitest';
import { GeocodingService } from '../services/geocodingService.js';

describe('GeocodingService shop & POI search', () => {
  const origFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = origFetch;
    vi.restoreAllMocks();
  });

  it('resolves shops and local POIs with Italian categories via Photon + Nominatim and skips redundant bus_stop entries', async () => {
    const svc = new GeocodingService();

    globalThis.fetch = vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.includes('photon.komoot.io')) {
        return new Response(
          JSON.stringify({
            features: [
              {
                geometry: { coordinates: [7.6754, 45.0598] },
                properties: {
                  osm_type: 'N',
                  osm_id: 9358622087,
                  osm_key: 'shop',
                  osm_value: 'supermarket',
                  name: 'Esselunga',
                  street: 'Via Paolo Sacchi',
                  housenumber: '1',
                  city: 'Torino',
                  country: 'Italia',
                },
              },
              {
                geometry: { coordinates: [7.675, 45.06] },
                properties: {
                  osm_type: 'N',
                  osm_id: 12345,
                  osm_key: 'highway',
                  osm_value: 'bus_stop',
                  name: 'Esselunga Fermata',
                  city: 'Torino',
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      // Duplicate Nominatim result ~10m away from Photon hit + an extra store farther south
      return new Response(
        JSON.stringify([
          {
            place_id: 991,
            lat: '45.05985',
            lon: '7.67542',
            display_name: 'Esselunga, 1, Via Paolo Sacchi, Torino, Italia',
            name: 'Esselunga',
            category: 'shop',
            type: 'supermarket',
            address: {
              road: 'Via Paolo Sacchi',
              house_number: '1',
              city: 'Torino',
              country: 'Italia',
            },
          },
          {
            place_id: 992,
            lat: '45.0462',
            lon: '7.6645',
            display_name: 'Esselunga, 21, Corso Bramante, Torino, Italia',
            name: 'Esselunga',
            category: 'shop',
            type: 'supermarket',
            address: {
              road: 'Corso Bramante',
              house_number: '21',
              city: 'Torino',
              country: 'Italia',
            },
          },
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const results = await svc.searchPlaces('esselunga', 45.062, 7.678, 8, { allowRemote: true });

    expect(results.length).toBe(2);
    expect(results[0].name).toBe('Esselunga');
    expect(results[0].kind).toBe('poi');
    expect(results[0].subtitle).toContain('Supermercato');
    expect(results[0].subtitle).toContain('Via Paolo Sacchi');
    expect(results.some((r) => r.name === 'Esselunga Fermata')).toBe(false);
    expect(results[1].subtitle).toContain('Corso Bramante');
  });
});
