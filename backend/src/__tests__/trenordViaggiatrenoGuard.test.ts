import { describe, expect, it } from 'vitest';
import { InMemorySpatialStore } from '../store/spatialStore.js';
import {
  extractRailTrainNumber,
  extractRailTrainNumberStructured,
  RouteService,
} from '../services/routeService.js';
import {
  ViaggiatrenoService,
  type ViaggiatrenoDetailedStatus,
} from '../services/viaggiatrenoService.js';

describe('Zero-hallucination rail train number extraction & ViaggiaTreno guards', () => {
  it('never extracts ISO dates, compact dates, UUIDs, hex chunks, station codes, or 6+ digit IDs', () => {
    expect(extractRailTrainNumber('124575-2026-12-13-2027-12-11')).toBeUndefined();
    expect(
      extractRailTrainNumber('Trenord S5', '124575-2026-12-13-2027-12-11', 'trenord-124575'),
    ).toBeUndefined();
    expect(extractRailTrainNumber('TRIP_20261229_124575')).toBeUndefined();
    expect(
      extractRailTrainNumberStructured({
        callsign: 'Trenord S5',
        line: 'S5',
        tripId: '124575-2026-12-13-2027-12-11',
      }),
    ).toBeUndefined();
    expect(
      extractRailTrainNumberStructured({
        callsign: 'Trenord RE 11',
        line: 'RE11',
        tripId: '102181-2026-12-13-2027-12-11',
      }),
    ).toBeUndefined();
    expect(
      extractRailTrainNumberStructured({
        callsign: 'Trenord RE 54',
        line: 'RE54',
        tripId: '1900387-2026-12-13-2027-12-11',
      }),
    ).toBeUndefined();
    expect(
      extractRailTrainNumberStructured({
        callsign: 'Trenord R 27',
        line: 'R27',
        tripId: '1902280-2026-12-14-2027-12-10',
      }),
    ).toBeUndefined();
    expect(extractRailTrainNumber('S01700')).toBeUndefined();
    expect(extractRailTrainNumber('0083')).toBeUndefined();
    expect(extractRailTrainNumber('a9514b')).toBeUndefined();
    expect(extractRailTrainNumber('2AB8')).toBeUndefined();
    expect(
      extractRailTrainNumber('550e8400-1234-41d4-a716-446655440000'),
    ).toBeUndefined();
  });

  it('extracts valid Trenitalia, Italo, SNCF, and high-speed 2-digit train numbers', () => {
    expect(
      extractRailTrainNumberStructured({
        callsign: 'REG 10240',
        line: 'REG',
        tripId: '10083_0_1-10240-2D24-0083',
      }),
    ).toBe('10240');
    expect(
      extractRailTrainNumberStructured({
        tripId: '10083_0_1-10240-2D24-0083',
      }),
    ).toBe('10240');
    expect(
      extractRailTrainNumberStructured({
        tripId: '_v_62-3231-2AB8-0083',
      }),
    ).toBe('3231');
    expect(
      extractRailTrainNumberStructured({
        tripId: 'OCESN9243F1187_F:2026-12-29',
      }),
    ).toBe('9243');
    expect(
      extractRailTrainNumberStructured({
        callsign: 'Italo 9958',
        line: 'Italo',
        tripId: 'NTV-9958-117f22ac',
      }),
    ).toBe('9958');
    expect(
      extractRailTrainNumberStructured({
        tripId: 'NTV-9958-117f22ac',
      }),
    ).toBe('9958');
    expect(extractRailTrainNumberStructured({ callsign: 'EC 34' })).toBe('34');
    expect(extractRailTrainNumberStructured({ callsign: 'FR 9514' })).toBe('9514');
    expect(extractRailTrainNumberStructured({ tripShortName: '9958' })).toBe('9958');
    expect(extractRailTrainNumber('_v_62-3231-2AB8-0083')).toBe('3231');
    expect(extractRailTrainNumber('OCESN9243F1187_F:2026-12-29')).toBe('9243');
    expect(extractRailTrainNumber('RV 2043')).toBe('2043');
    expect(extractRailTrainNumber('REG 26912')).toBe('26912');
  });

  it('rejects non-numeric train numbers and prefix-only autocomplete collisions in ViaggiatrenoService', async () => {
    let calls = 0;
    const vt = new ViaggiatrenoService({
      fetchFn: async () => {
        calls++;
        // Autocomplete returns only a prefix match (9510 for query 951)
        return new Response('9510 - ROMA TERMINI|9510-S08409-1798498800000\n', {
          status: 200,
        });
      },
    });

    // Must NOT concatenate "S5 2026" -> "52026"
    expect(await vt.getTrainStatusByNumber('S5 2026')).toBeNull();
    expect(calls).toBe(0);

    // Must NOT fall back to 9510 when querying 951
    expect(await vt.getTrainStatusByNumber('951')).toBeNull();
    expect(calls).toBe(1);
  });

  it('rejects mismatched ViaggiaTreno enrichment when stops belong to a different corridor', () => {
    const svc = new RouteService(new InMemorySpatialStore(), []);
    const apply = (
      svc as unknown as {
        applyViaggiatrenoEnrichment: (
          allStops: Array<{
            id: string;
            name: string;
            lat: number;
            lon: number;
            sequence: number;
            delaySec?: number;
          }>,
          shape: Array<[number, number]>,
          nextIdx: number,
          vtStatus: ViaggiatrenoDetailedStatus,
        ) => { nextIdx: number; reversed: boolean; matched: boolean };
      }
    ).applyViaggiatrenoEnrichment.bind(svc);

    const s5Stops = [
      { id: '1', name: 'Varese', lat: 45.81, lon: 8.83, sequence: 1, delaySec: 60 },
      { id: '2', name: 'Milano Forlanini', lat: 45.46, lon: 9.23, sequence: 2, delaySec: 60 },
      { id: '3', name: 'Segrate', lat: 45.49, lon: 9.29, sequence: 3, delaySec: 60 },
      { id: '4', name: 'Treviglio', lat: 45.51, lon: 9.59, sequence: 4, delaySec: 60 },
    ];

    const mismatchedTorinoVt: ViaggiatrenoDetailedStatus = {
      trainNumber: '2026',
      origin: 'MILANO CENTRALE',
      destination: 'TORINO PORTA NUOVA',
      delaySec: -360,
      lastDetectedStopName: 'TORINO PORTA NUOVA',
      lastDetectedTimeMs: Date.now() - 3600_000,
      cancelled: false,
      arrived: false,
      stops: [
        { name: 'NOVARA', delaySec: -180 },
        { name: 'VERCELLI', delaySec: -240 },
        { name: 'TORINO PORTA SUSA', delaySec: -300 },
        { name: 'TORINO PORTA NUOVA', delaySec: -360 },
      ],
    };

    const result = apply(s5Stops, [], 2, mismatchedTorinoVt);
    expect(result.matched).toBe(false);
    expect(result.reversed).toBe(false);
    expect(result.nextIdx).toBe(2);
    expect(s5Stops.every((s) => s.delaySec === 60)).toBe(true);
    expect(s5Stops[0].name).toBe('Varese');
  });

  it('rejects empty ViaggiaTreno stop lists so caller clears mismatched metadata', () => {
    const svc = new RouteService(new InMemorySpatialStore(), []);
    const apply = (
      svc as unknown as {
        applyViaggiatrenoEnrichment: (
          allStops: Array<{ id: string; name: string; lat: number; lon: number; sequence: number }>,
          shape: Array<[number, number]>,
          nextIdx: number,
          vtStatus: ViaggiatrenoDetailedStatus,
        ) => { nextIdx: number; reversed: boolean; matched: boolean };
      }
    ).applyViaggiatrenoEnrichment.bind(svc);

    const stops = [
      { id: '1', name: 'Varese', lat: 45.81, lon: 8.83, sequence: 1 },
      { id: '2', name: 'Treviglio', lat: 45.51, lon: 9.59, sequence: 2 },
    ];
    const emptyVt: ViaggiatrenoDetailedStatus = {
      trainNumber: '2026',
      destination: 'TORINO PORTA NUOVA',
      delaySec: -360,
      cancelled: false,
      arrived: false,
      stops: [],
    };
    expect(apply(stops, [], 0, emptyVt).matched).toBe(false);
  });
});
