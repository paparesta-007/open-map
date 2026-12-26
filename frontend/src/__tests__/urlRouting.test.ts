import { describe, expect, it } from 'vitest';
import {
  buildMapUrl,
  parseCoordPair,
  parseDateTimeParam,
  parseMapSearchParams,
  resolveRouteView,
} from '../utils/urlRouting';

describe('urlRouting', () => {
  it('parses valid and invalid coordinate pairs', () => {
    expect(parseCoordPair('45.0622,7.6780')).toEqual({ lat: 45.0622, lon: 7.678 });
    expect(parseCoordPair('45.0622, 7.6780')).toEqual({ lat: 45.0622, lon: 7.678 });
    expect(parseCoordPair('0,0')).toBeNull();
    expect(parseCoordPair('95,7.6')).toBeNull();
    expect(parseCoordPair('45.0,190')).toBeNull();
    expect(parseCoordPair('abc,def')).toBeNull();
    expect(parseCoordPair(null)).toBeNull();
  });

  it('parses Italian /map?inizio=...&fine=... route links with optional names and timing', () => {
    const parsed = parseMapSearchParams(
      '?inizio=45.0622,7.6780&fine=45.0320,7.6630&inizioNome=Porta+Nuova&fineNome=Lingotto&parti=2027-02-15T09:30&modo=transit&ordina=fastest',
    );
    expect(parsed.from).toEqual({ lat: 45.0622, lon: 7.678, name: 'Porta Nuova' });
    expect(parsed.to).toEqual({ lat: 45.032, lon: 7.663, name: 'Lingotto' });
    expect(parsed.timingMode).toBe('depart_at');
    expect(parsed.targetDate).toBe('2027-02-15');
    expect(parsed.targetTime).toBe('09:30');
    expect(parsed.modeFilter).toBe('transit');
    expect(parsed.sortBy).toBe('fastest');
    expect(parsed.openPlanner).toBe(true);
    expect(parsed.hasLegacyOrMapQuery).toBe(true);
  });

  it('supports legacy fromLat/fromLon/toLat/toLon deep links and canonicalizes them to /map', () => {
    const qs = '?fromLat=41.9009&fromLon=12.5020&fromName=Termini&toLat=41.8902&toLon=12.4922&toName=Colosseo';
    const view = resolveRouteView('/', qs);
    expect(view).toEqual({ view: 'map', shouldCanonicalizeToMap: true });

    const parsed = parseMapSearchParams(qs);
    expect(parsed.from).toEqual({ lat: 41.9009, lon: 12.502, name: 'Termini' });
    expect(parsed.to).toEqual({ lat: 41.8902, lon: 12.4922, name: 'Colosseo' });
  });

  it('resolves landing vs map routes cleanly', () => {
    expect(resolveRouteView('/', '')).toEqual({ view: 'landing', shouldCanonicalizeToMap: false });
    expect(resolveRouteView('/map', '')).toEqual({ view: 'map', shouldCanonicalizeToMap: false });
    expect(resolveRouteView('/map/', '?centro=45.07,7.68&zoom=13')).toEqual({
      view: 'map',
      shouldCanonicalizeToMap: false,
    });
    expect(resolveRouteView('/', '?stop=123&lat=45.07&lon=7.68')).toEqual({
      view: 'map',
      shouldCanonicalizeToMap: true,
    });
  });

  it('builds canonical clean /map URLs', () => {
    expect(
      buildMapUrl({
        from: { lat: 45.0622, lon: 7.678, name: 'Porta Nuova' },
        to: { lat: 45.032, lon: 7.663, name: 'Lingotto' },
        timingMode: 'depart_at',
        targetDate: '2027-02-15',
        targetTime: '09:30',
        modeFilter: 'transit',
        sortBy: 'recommended',
      }),
    ).toBe(
      '/map?inizio=45.06220%2C7.67800&fine=45.03200%2C7.66300&inizioNome=Porta+Nuova&fineNome=Lingotto&parti=2027-02-15T09%3A30&modo=transit',
    );

    expect(buildMapUrl({ center: { lat: 45.4642, lon: 9.19, zoom: 13 } })).toBe(
      '/map?centro=45.4642%2C9.1900&zoom=13',
    );
    expect(buildMapUrl({})).toBe('/map');
  });

  it('rejects invalid dates and supports epoch ms in parseDateTimeParam', () => {
    expect(parseDateTimeParam('2027-02-30T09:00')).toBeNull();
    expect(parseDateTimeParam('0002-12-23T09:00')).toBeNull();
    expect(parseDateTimeParam('2026-12-25T25:00')).toBeNull();
    const ms = new Date(2027, 1, 15, 9, 30, 0, 0).getTime();
    const parsed = parseDateTimeParam(String(ms));
    expect(parsed?.date).toBe('2027-02-15');
    expect(parsed?.time).toBe('09:30');
  });
});
