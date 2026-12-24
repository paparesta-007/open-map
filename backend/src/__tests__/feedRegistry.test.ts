import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  ALL_FEED_DEFINITIONS,
  buildFeedClassifier,
  DEFAULT_TRANSIT_FEEDS,
  FEED_COVERAGE_BOXES,
  loadAllFeedDefinitions,
  SCHEDULE_TRANSIT_FEEDS,
} from '../config/transitFeeds.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FEEDS_DIR = path.resolve(__dirname, '../config/feeds');

describe('JSON feed registry', () => {
  it('loads all JSON feed files and exposes only enabled Piedmont + national feeds by default', () => {
    const jsonFiles = fs.readdirSync(FEEDS_DIR).filter((f) => f.endsWith('.json'));
    expect(jsonFiles.length).toBeGreaterThanOrEqual(30);

    const allDefs = loadAllFeedDefinitions({ includeDisabled: true });
    expect(allDefs.length).toBe(jsonFiles.length);

    const enabledDefs = loadAllFeedDefinitions();
    expect(ALL_FEED_DEFINITIONS.length).toBe(enabledDefs.length);

    const enabledIds = new Set(enabledDefs.map((d) => d.id));
    expect([...enabledIds].sort()).toEqual([
      'arriva-italia',
      'cuneo-grandabus',
      'europa-flixbus',
      'italia-italo',
      'italia-trenitalia',
      'lombardia-trenord',
      'piemonte-giachino',
      'torino-gtt',
      'torino-metro',
    ]);

    expect(DEFAULT_TRANSIT_FEEDS.some((f) => f.id === 'torino-gtt')).toBe(true);
    expect(DEFAULT_TRANSIT_FEEDS.some((f) => f.id === 'cuneo-grandabus')).toBe(true);
    expect(DEFAULT_TRANSIT_FEEDS.some((f) => f.id === 'piemonte-giachino')).toBe(true);
    expect(DEFAULT_TRANSIT_FEEDS.some((f) => f.id === 'arriva-italia')).toBe(true);
    expect(DEFAULT_TRANSIT_FEEDS.some((f) => f.id === 'italia-trenitalia')).toBe(true);
    expect(DEFAULT_TRANSIT_FEEDS.some((f) => f.id === 'europa-flixbus')).toBe(true);
    expect(DEFAULT_TRANSIT_FEEDS.some((f) => f.id === 'italia-italo')).toBe(true);
    expect(SCHEDULE_TRANSIT_FEEDS.some((f) => f.id === 'torino-metro')).toBe(true);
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
    const allDefs = loadAllFeedDefinitions({ includeDisabled: true });
    const romaDef = allDefs.find((f) => f.id === 'roma-atac')!;
    const romaClassify = buildFeedClassifier(romaDef);
    const mea = romaClassify('MEA', '101');
    expect(mea.type).toBe('metro');
    expect(mea.cleanRoute).toBe('A');
    expect(mea.callsign).toBe('Metro A · 101');

    const genovaDef = allDefs.find((f) => f.id === 'genova-amt')!;
    const genovaClassify = buildFeedClassifier(genovaDef);
    const mm = genovaClassify('MM', '');
    expect(mm.type).toBe('metro');

    const funicolare = genovaClassify('F1', '', 7);
    expect(funicolare.type).toBe('tram');
    expect(funicolare.callsign).toBe('Impianto F1');

    const bus = genovaClassify('1', '', 3);
    expect(bus.type).toBe('bus');
    expect(bus.callsign).toBe('AMT 1');
  });

  it('populates declarative coverage bounding boxes for enabled regional feeds', () => {
    const byId = new Map(FEED_COVERAGE_BOXES.map((entry) => [entry.feedId, entry.bbox]));
    expect(byId.has('torino-gtt')).toBe(true);
    expect(byId.has('cuneo-grandabus')).toBe(true);
    expect(byId.has('piemonte-giachino')).toBe(true);
    expect(byId.has('arriva-italia')).toBe(true);

    const gttBox = byId.get('torino-gtt')!;
    expect(gttBox.minLat).toBeLessThan(45.07);
    expect(gttBox.maxLat).toBeGreaterThan(45.07);
    expect(gttBox.minLon).toBeLessThan(7.68);
    expect(gttBox.maxLon).toBeGreaterThan(7.68);
  });

  it('classifies European rail RT labels and route codes accurately (Renfe & VR Finland)', () => {
    const allDefs = loadAllFeedDefinitions({ includeDisabled: true });
    const renfeDef = allDefs.find((f) => f.id === 'es-renfe')!;
    const renfeClassify = buildFeedClassifier(renfeDef);
    const c5 = renfeClassify('', 'C5-23721');
    expect(c5.type).toBe('train');
    expect(c5.cleanRoute).toBe('C5');
    expect(c5.callsign).toBe('Renfe C5');

    const vrDef = allDefs.find((f) => f.id === 'fi-vr')!;
    const vrClassify = buildFeedClassifier(vrDef);
    const ic = vrClassify('HKI_OL_63_IC_10', '63');
    expect(ic.type).toBe('train');
    expect(ic.cleanRoute).toBe('IC 63');
    expect(ic.callsign).toBe('VR IC 63');

    const commuter = vrClassify('LPV_HKI_A_HL_10', '8142');
    expect(commuter.type).toBe('train');
    expect(commuter.cleanRoute).toBe('A');
  });
});
