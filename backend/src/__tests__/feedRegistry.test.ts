import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  ALL_FEED_DEFINITIONS,
  DEFAULT_TRANSIT_FEEDS,
  FEED_COVERAGE_BOXES,
  loadAllFeedDefinitions,
  SCHEDULE_TRANSIT_FEEDS,
  TFL_FEED_CONFIGS,
} from '../config/transitFeeds.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FEEDS_DIR = path.resolve(__dirname, '../config/feeds');

describe('JSON feed registry', () => {
  it('loads all enabled JSON feed files from config/feeds cleanly', () => {
    const jsonFiles = fs.readdirSync(FEEDS_DIR).filter((f) => f.endsWith('.json'));
    expect(jsonFiles.length).toBeGreaterThanOrEqual(30);

    const defs = loadAllFeedDefinitions();
    expect(defs.length).toBe(jsonFiles.length);
    expect(ALL_FEED_DEFINITIONS.length).toBe(defs.length);

    const ids = new Set(defs.map((d) => d.id));
    for (const expectedId of [
      'torino-gtt',
      'torino-metro',
      'genova-amt',
      'milano-atm',
      'roma-atac',
      'roma-metro',
      'lazio-cotral',
      'fvg-tplfvg',
      'trentino-trasporti',
      'altoadige-sta',
      'veneto-busitalia',
      'catania-amts',
      'cagliari-ctm',
      'london-tfl',
    ]) {
      expect(ids.has(expectedId)).toBe(true);
    }

    expect(DEFAULT_TRANSIT_FEEDS.some((f) => f.id === 'torino-gtt')).toBe(true);
    expect(DEFAULT_TRANSIT_FEEDS.some((f) => f.id === 'lazio-cotral')).toBe(true);
    expect(DEFAULT_TRANSIT_FEEDS.some((f) => f.id === 'es-renfe')).toBe(true);
    expect(DEFAULT_TRANSIT_FEEDS.some((f) => f.id === 'fi-vr')).toBe(true);
    expect(SCHEDULE_TRANSIT_FEEDS.some((f) => f.id === 'genova-amt')).toBe(true);
    expect(SCHEDULE_TRANSIT_FEEDS.some((f) => f.id === 'milano-atm')).toBe(true);
    expect(SCHEDULE_TRANSIT_FEEDS.some((f) => f.id === 'fr-sncf')).toBe(true);
    expect(SCHEDULE_TRANSIT_FEEDS.some((f) => f.id === 'fr-transilien')).toBe(true);
    expect(SCHEDULE_TRANSIT_FEEDS.some((f) => f.id === 'eu-eurostar')).toBe(true);
    expect(SCHEDULE_TRANSIT_FEEDS.some((f) => f.id === 'fr-trenitalia')).toBe(true);
    expect(SCHEDULE_TRANSIT_FEEDS.some((f) => f.id === 'de-db-fv')).toBe(true);
    expect(SCHEDULE_TRANSIT_FEEDS.some((f) => f.id === 'be-sncb')).toBe(true);
    expect(TFL_FEED_CONFIGS.some((f) => f.id === 'london-tfl')).toBe(true);
  });

  it('classifies Torino GTT trams, metro, and buses from JSON rules', () => {
    const torino = DEFAULT_TRANSIT_FEEDS.find((f) => f.id === 'torino-gtt');
    expect(torino?.classify).toBeTypeOf('function');

    const tram = torino!.classify!('9U', '6012');
    expect(tram.type).toBe('tram');
    expect(tram.cleanRoute).toBe('9');
    expect(tram.callsign).toBe('Tram 9 · 6012');

    const metro = torino!.classify!('METROU', '101');
    expect(metro.type).toBe('metro');
    expect(metro.cleanRoute).toBe('M1');
    expect(metro.callsign).toBe('Metro M1 · 101');

    const bus = torino!.classify!('68U', '');
    expect(bus.type).toBe('bus');
    expect(bus.cleanRoute).toBe('68');
    expect(bus.callsign).toBe('Linea 68');
  });

  it('classifies Roma ATAC metro and Genova AMT routes including GTFS route types', () => {
    const roma = DEFAULT_TRANSIT_FEEDS.find((f) => f.id === 'roma-atac');
    expect(roma?.classify).toBeTypeOf('function');
    const mea = roma!.classify!('MEA', '101');
    expect(mea.type).toBe('metro');
    expect(mea.cleanRoute).toBe('A');
    expect(mea.callsign).toBe('Metro A · 101');

    const genova = SCHEDULE_TRANSIT_FEEDS.find((f) => f.id === 'genova-amt');
    expect(genova?.classify).toBeTypeOf('function');
    const mm = genova!.classify!('MM', '');
    expect(mm.type).toBe('metro');

    const funicolare = genova!.classify!('F1', '', 7);
    expect(funicolare.type).toBe('tram');
    expect(funicolare.callsign).toBe('Impianto F1');

    const bus = genova!.classify!('1', '', 3);
    expect(bus.type).toBe('bus');
    expect(bus.callsign).toBe('AMT 1');
  });

  it('populates declarative coverage bounding boxes for regional feeds', () => {
    const byId = new Map(FEED_COVERAGE_BOXES.map((entry) => [entry.feedId, entry.bbox]));
    expect(byId.has('torino-gtt')).toBe(true);
    expect(byId.has('genova-amt')).toBe(true);
    expect(byId.has('lazio-cotral')).toBe(true);

    const genovaBox = byId.get('genova-amt')!;
    expect(genovaBox.minLat).toBeLessThan(44.41);
    expect(genovaBox.maxLat).toBeGreaterThan(44.41);
    expect(genovaBox.minLon).toBeLessThan(8.94);
    expect(genovaBox.maxLon).toBeGreaterThan(8.94);
  });

  it('classifies European rail RT labels and route codes accurately (Renfe & VR Finland)', () => {
    const renfe = DEFAULT_TRANSIT_FEEDS.find((f) => f.id === 'es-renfe');
    expect(renfe?.classify).toBeTypeOf('function');
    const c5 = renfe!.classify!('', 'C5-23721');
    expect(c5.type).toBe('train');
    expect(c5.cleanRoute).toBe('C5');
    expect(c5.callsign).toBe('Renfe C5');

    const vr = DEFAULT_TRANSIT_FEEDS.find((f) => f.id === 'fi-vr');
    expect(vr?.classify).toBeTypeOf('function');
    const ic = vr!.classify!('HKI_OL_63_IC_10', '63');
    expect(ic.type).toBe('train');
    expect(ic.cleanRoute).toBe('IC 63');
    expect(ic.callsign).toBe('VR IC 63');

    const commuter = vr!.classify!('LPV_HKI_A_HL_10', '8142');
    expect(commuter.type).toBe('train');
    expect(commuter.cleanRoute).toBe('A');
  });
});
