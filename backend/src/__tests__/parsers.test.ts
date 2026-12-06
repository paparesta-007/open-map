import { describe, expect, it } from 'vitest';
import { DEFAULT_TRANSIT_FEEDS } from '../config/transitFeeds.js';
import { buildHeadersForUrl } from '../parsers/httpHelper.js';
import { getFeedParser } from '../parsers/index.js';

describe('Modular Feed Parsers & Header Scoping', () => {
  it('selects GttDirectParser for torino-gtt and GtfsRtParser for standard feeds', () => {
    const torino = DEFAULT_TRANSIT_FEEDS.find((f) => f.id === 'torino-gtt');
    expect(torino).toBeDefined();
    expect(getFeedParser(torino!).id).toBe('gtt-direct');

    const trenitalia = DEFAULT_TRANSIT_FEEDS.find((f) => f.id === 'italia-trenitalia');
    expect(trenitalia).toBeDefined();
    expect(getFeedParser(trenitalia!).id).toBe('gtfs-rt');
  });

  it('scopes BusOne headers exclusively to busone.app URLs', () => {
    const configured = {
      'X-BusOne-Client': 'GlobalTransit3D/1.0',
      'X-BusOne-Use': 'non-commercial',
      'X-Custom-Header': 'keep-me',
    };

    const directHeaders = buildHeadersForUrl(
      'https://percorsieorari.gtt.to.it/das_gtfsrt/vehicle_position.aspx',
      configured,
    );
    expect(directHeaders['X-BusOne-Client']).toBeUndefined();
    expect(directHeaders['X-BusOne-Use']).toBeUndefined();
    expect(directHeaders['X-Custom-Header']).toBe('keep-me');

    const busoneHeaders = buildHeadersForUrl(
      'https://proxy.busone.app/gtt/gtfs-rt/vehicle-positions.pb',
      configured,
    );
    expect(busoneHeaders['X-BusOne-Client']).toBe('GlobalTransit3D/1.0');
    expect(busoneHeaders['X-BusOne-Use']).toBe('non-commercial');
  });
});
