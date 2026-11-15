import { describe, expect, it } from 'vitest';
import type { LineTimetableDirection } from '../types';
import {
  baseStopPlaceKey,
  findMatchingStopIndices,
  findNearestGroupedStop,
  groupTimetableStops,
} from '../utils/timetableStops';

function makeDirection(
  headsign: string,
  stops: Array<{ stopId: string; stopCode?: string; stopName: string; lat: number; lon: number }>,
): LineTimetableDirection {
  return {
    directionId: 0,
    headsign,
    stops: stops.map((s, idx) => ({
      stopId: s.stopId,
      stopCode: s.stopCode,
      stopName: s.stopName,
      lat: s.lat,
      lon: s.lon,
      offsetMin: idx * 2,
    })),
    shape: [],
    trips: [],
  };
}

describe('timetableStops bidirectional grouping & vehicle snap', () => {
  it('collapses 15 outbound + 15 inbound opposite-side stops into 15 logical stops', () => {
    const baseStops = Array.from({ length: 15 }, (_, i) => ({
      name: i === 5 ? 'PORTA NUOVA' : `FERMATA TEST ${i + 1}`,
      lat: 45.06 + i * 0.002,
      lon: 7.67 + i * 0.001,
    }));

    const andata = makeDirection(
      'SAN SALVARIO',
      baseStops.map((s, i) => ({
        stopId: `out-${i}`,
        stopCode: String(100 + i),
        stopName: `Fermata ${100 + i} - ${s.name}`,
        lat: s.lat,
        lon: s.lon,
      })),
    );

    const ritorno = makeDirection(
      'STAMPALIA',
      [...baseStops].reverse().map((s, revIdx) => {
        const origIdx = 14 - revIdx;
        return {
          stopId: `in-${origIdx}`,
          stopCode: String(200 + origIdx),
          stopName: `Fermata ${200 + origIdx} - ${s.name}`,
          // Opposite side of the street (~25m away)
          lat: s.lat + 0.0002,
          lon: s.lon + 0.0001,
        };
      }),
    );

    const grouped = groupTimetableStops([andata, ritorno]);
    expect(grouped).toHaveLength(15);

    const portaNuova = grouped.find((g) => g.baseKey === baseStopPlaceKey('Fermata 39 - PORTA NUOVA'));
    expect(portaNuova).toBeDefined();
    expect(portaNuova!.displayName).toBe('PORTA NUOVA');
    expect(portaNuova!.stopIds.has('out-5')).toBe(true);
    expect(portaNuova!.stopIds.has('in-5')).toBe(true);

    // Matches both Andata and Ritorno stop lists
    expect(findMatchingStopIndices(andata.stops, portaNuova!)).toEqual([5]);
    expect(findMatchingStopIndices(ritorno.stops, portaNuova!)).toEqual([9]);
  });

  it('keeps distinct stops with identical base names apart when farther than 450m', () => {
    const dirA = makeDirection('NORD', [
      { stopId: 'a', stopName: 'Fermata 10 - GARIBALDI', lat: 45.07, lon: 7.68 },
    ]);
    const dirB = makeDirection('SUD', [
      // ~1.1 km away
      { stopId: 'b', stopName: 'Fermata 20 - GARIBALDI', lat: 45.08, lon: 7.68 },
    ]);

    const grouped = groupTimetableStops([dirA, dirB]);
    expect(grouped).toHaveLength(2);
  });

  it('snaps to the stop closest to vehicle coordinates', () => {
    const dirOut = makeDirection('CORSO D AZEGLIO', [
      { stopId: 's1', stopName: 'Fermata 185 - OSPEDALE AMEDEO DI SAVOIA', lat: 45.0885, lon: 7.6562 },
      { stopId: 's2', stopName: 'Fermata 39 - PORTA NUOVA', lat: 45.0631, lon: 7.6778 },
    ]);
    const dirIn = makeDirection('TORINO ESPOSIZIONI INV', [
      { stopId: 's3', stopName: 'Fermata 40 - PORTA NUOVA', lat: 45.0633, lon: 7.6776 },
      { stopId: 's4', stopName: 'Fermata 186 - OSPEDALE AMEDEO DI SAVOIA', lat: 45.0887, lon: 7.6564 },
    ]);

    const grouped = groupTimetableStops([dirOut, dirIn]);
    // Vehicle positioned near Porta Nuova
    const nearest = findNearestGroupedStop(grouped, 45.0635, 7.6775);
    expect(nearest).not.toBeNull();
    expect(nearest!.displayName).toBe('PORTA NUOVA');
    expect(findMatchingStopIndices(dirOut.stops, nearest!)).toEqual([1]);
    expect(findMatchingStopIndices(dirIn.stops, nearest!)).toEqual([0]);
  });
});
