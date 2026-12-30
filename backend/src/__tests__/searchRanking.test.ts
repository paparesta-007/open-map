import { describe, expect, it } from 'vitest';
import {
  isDuplicateStationPlace,
  scoreUnifiedSearchCandidate,
} from '../../../shared/utils/searchRanking.js';
import { GeocodingService } from '../services/geocodingService.js';

describe('Unified search ranking (shops, addresses, streets vs stops)', () => {
  it('ranks La Feltrinelli above Torino stations for "torino feltrinelli"', () => {
    const q = 'torino feltrinelli';
    const feltrinelli = scoreUnifiedSearchCandidate(q, {
      kind: 'place',
      name: 'La Feltrinelli',
      subtitle: 'Libreria · Piazza C.L.N., 251 · Torino · Italia',
      placeKind: 'poi',
      originalIndex: 0,
    });
    const lingotto = scoreUnifiedSearchCandidate(q, {
      kind: 'stop',
      name: 'TORINO LINGOTTO',
      subtitle: 'Rete Nazionale · Trenitalia',
      vehicleType: 'train',
      originalIndex: 0,
    });
    const grosseto = scoreUnifiedSearchCandidate(q, {
      kind: 'stop',
      name: 'Torino Grosseto',
      subtitle: 'Rete Nazionale · Trenitalia',
      vehicleType: 'train',
      originalIndex: 1,
    });
    expect(feltrinelli).toBeGreaterThan(lingotto);
    expect(feltrinelli).toBeGreaterThan(grosseto);
  });

  it('ranks Via Po, 10a above Porta Nuova and shops at Via Po, 10b for "via po 10 torino"', () => {
    const q = 'via po 10 torino';
    const viaPo10a = scoreUnifiedSearchCandidate(q, {
      kind: 'place',
      name: 'Via Po, 10a',
      subtitle: 'Torino · Italia',
      placeKind: 'address',
      originalIndex: 0,
    });
    const focacceria = scoreUnifiedSearchCandidate(q, {
      kind: 'place',
      name: 'Focacceria Tipica Ligure',
      subtitle: 'Ristorante · Via Po, 10b · Torino · Italia',
      placeKind: 'poi',
      originalIndex: 1,
    });
    const portaNuova = scoreUnifiedSearchCandidate(q, {
      kind: 'stop',
      name: 'TORINO PORTA NUOVA',
      subtitle: 'Rete Nazionale · Trenitalia',
      vehicleType: 'train',
      originalIndex: 0,
    });
    expect(viaPo10a).toBeGreaterThan(focacceria);
    expect(viaPo10a).toBeGreaterThan(portaNuova);
  });

  it('ranks Via Roma (Torino) above Rubiana bus stop for "via roma torino"', () => {
    const q = 'via roma torino';
    const viaRoma = scoreUnifiedSearchCandidate(q, {
      kind: 'place',
      name: 'Via Roma',
      subtitle: 'Torino · Italia',
      placeKind: 'address',
      originalIndex: 0,
    });
    const rubiana = scoreUnifiedSearchCandidate(q, {
      kind: 'stop',
      name: 'Fermata 23389 - RUBIANA (VIA ROMA - DEPOSITO GTT)',
      subtitle: 'Torino · GTT Torino',
      vehicleType: 'bus',
      originalIndex: 0,
    });
    expect(viaRoma).toBeGreaterThan(rubiana);
  });

  it('keeps Milano Centrale train station #1 and deduplicates matching station place', () => {
    const q = 'milano centrale';
    const station = scoreUnifiedSearchCandidate(q, {
      kind: 'stop',
      name: 'MILANO CENTRALE',
      subtitle: 'Rete Nazionale · Trenitalia',
      vehicleType: 'train',
      originalIndex: 0,
    });
    const metro = scoreUnifiedSearchCandidate(q, {
      kind: 'stop',
      name: 'CENTRALE FS',
      subtitle: 'Milano · ATM Milano',
      vehicleType: 'metro',
      originalIndex: 1,
    });
    expect(station).toBeGreaterThan(metro);

    expect(
      isDuplicateStationPlace(
        { kind: 'station', name: 'Milano Centrale', lat: 45.4859, lon: 9.2043 },
        [{ stopName: 'MILANO CENTRALE', lat: 45.4863, lon: 9.2045 }],
      ),
    ).toBe(true);
    expect(
      isDuplicateStationPlace(
        { kind: 'poi', name: 'La Feltrinelli', lat: 45.486, lon: 9.204 },
        [{ stopName: 'MILANO CENTRALE', lat: 45.4863, lon: 9.2045 }],
      ),
    ).toBe(false);
  });

  it('keeps Metro Bernini stop above generic street for "bernini"', () => {
    const q = 'bernini';
    const metro = scoreUnifiedSearchCandidate(q, {
      kind: 'stop',
      name: 'METRO BERNINI',
      subtitle: 'Torino · GTT Torino',
      vehicleType: 'metro',
      originalIndex: 0,
    });
    const genericStreet = scoreUnifiedSearchCandidate(q, {
      kind: 'place',
      name: 'Corso Bernini',
      subtitle: 'Torino · Italia',
      placeKind: 'address',
      originalIndex: 0,
    });
    expect(metro).toBeGreaterThan(genericStreet);
  });

  it('ranks exact address above unrelated POI name in GeocodingService.rankAndDedupePlaces', () => {
    const geo = new GeocodingService();
    const rank = (
      geo as unknown as {
        rankAndDedupePlaces: (
          places: Array<{
            id: string;
            name: string;
            subtitle?: string;
            kind: 'poi' | 'address' | 'city' | 'station' | 'coordinate' | 'point';
            lat: number;
            lon: number;
          }>,
          clean: string,
          refLat?: number,
          refLon?: number,
          limit?: number,
        ) => Array<{ name: string }>;
      }
    ).rankAndDedupePlaces.bind(geo);

    const ranked = rank(
      [
        {
          id: '1',
          name: 'Focacceria Tipica Ligure',
          subtitle: 'Ristorante · Via Po, 10b · Torino · Italia',
          kind: 'poi',
          lat: 45.0702,
          lon: 7.6881,
        },
        {
          id: '2',
          name: 'Via Po, 10a',
          subtitle: 'Torino · Italia',
          kind: 'address',
          lat: 45.0702,
          lon: 7.688,
        },
      ],
      'via po 10 torino',
      45.0703,
      7.6869,
      10,
    );
    expect(ranked[0].name).toBe('Via Po, 10a');
  });
});
