import { describe, expect, it } from 'vitest';
import {
  InfomobilityService,
  loadInfomobilityConfig,
  matchAlertsToQuery,
  parseRssFeedXml,
  parseViaggiatrenoNewsJson,
} from '../services/infomobilityService.js';

describe('InfomobilityService unified parser', () => {
  it('loads backend/src/config/infomobility.json with major Italian transit feeds', () => {
    const cfg = loadInfomobilityConfig();
    expect(cfg.sources.length).toBeGreaterThanOrEqual(6);
    const ids = cfg.sources.map((s) => s.id);
    expect(ids).toContain('viaggiatreno-news');
    expect(ids).toContain('rfi-infomobilita');
    expect(ids).toContain('gtt-torino-gtfsrt-alerts');
    expect(ids).toContain('atac-roma-alerts');
  });

  it('parses RSS XML and extracts affected line numbers for GTT/urban services', () => {
    const sampleXml = `<?xml version="1.0" encoding="UTF-8"?>
      <rss version="2.0"><channel>
        <item>
          <title><![CDATA[Deviazione linee 4 e 15 per lavori in corso]]></title>
          <description>Dalle 09:00 alle 18:00 la linea 4 e la linea 15 deviano su corso Regina.</description>
          <link>https://www.gtt.to.it/cms/avvisi/123</link>
          <pubDate>Wed, 23 Dec 2026 07:30:00 GMT</pubDate>
        </item>
        <item>
          <title>Modifica linea 68</title>
          <description>Capolinea provvisorio per linea 68.</description>
          <link>https://www.gtt.to.it/cms/avvisi/124</link>
        </item>
      </channel></rss>`;

    const parsed = parseRssFeedXml(sampleXml, { id: 'gtt-torino-variazioni', name: 'GTT Torino' });
    expect(parsed).toHaveLength(2);
    expect(parsed[0].priority).toBe('high');
    expect(parsed[0].url).toBe('https://www.gtt.to.it/cms/avvisi/123');

    const matchedLine4 = matchAlertsToQuery(parsed, { line: '4' });
    expect(matchedLine4).toHaveLength(1);
    expect(matchedLine4[0].title).toContain('4 e 15');

    const matchedLine68 = matchAlertsToQuery(parsed, { line: '68' });
    expect(matchedLine68).toHaveLength(1);
    expect(matchedLine68[0].title).toContain('68');
  });

  it('parses ViaggiaTreno JSON news and skips empty boilerplate', () => {
    const payload = [
      { titolo: 'Trenitalia informa', testo: '', primoPiano: 'false' },
      {
        titolo: 'Nodo di Torino: circolazione rallentata',
        testo: 'Rallentamenti fino a 20 minuti per guasto alla linea, coinvolto treno 26973.',
        primoPiano: true,
        data: 1798007802000,
      },
    ];
    const parsed = parseViaggiatrenoNewsJson(payload, {
      id: 'viaggiatreno-news',
      name: 'Trenitalia Infomobilità',
    });
    expect(parsed).toHaveLength(1);
    expect(parsed[0].priority).toBe('high');

    const matched = matchAlertsToQuery(parsed, { line: 'REG 26973' });
    expect(matched).toHaveLength(1);
    expect(matched[0].source).toBe('Trenitalia Infomobilità');
  });

  it('fetches and caches alerts through InfomobilityService', async () => {
    let calls = 0;
    const svc = new InfomobilityService({
      enabled: true,
      config: {
        version: 1,
        cacheTtlMs: 60_000,
        sources: [
          {
            id: 'test-gtt',
            name: 'GTT Test',
            format: 'rss',
            url: 'https://example.test/gtt.rss',
            feedIds: ['torino-gtt'],
            vehicleTypes: ['tram'],
            enabled: true,
          },
        ],
      },
      fetchFn: (async () => {
        calls++;
        return new Response(
          `<rss><channel><item><title>Deviazione linea 9</title><description>Lavori</description></item></channel></rss>`,
          { status: 200 },
        );
      }) as typeof fetch,
    });

    const first = await svc.getAlertsForService({ feedId: 'torino-gtt', line: '9', vehicleType: 'tram' });
    const second = await svc.getAlertsForService({ feedId: 'torino-gtt', line: '9', vehicleType: 'tram' });
    expect(first).toHaveLength(1);
    expect(second).toHaveLength(1);
    expect(calls).toBe(1);
  });

  it('matches generic metro alerts against M1 when vehicleType is metro', () => {
    const sampleXml = `<?xml version="1.0" encoding="UTF-8"?>
      <rss version="2.0"><channel>
        <item>
          <title>Servizio Metropolitana: modifica orari serali</title>
          <description>La metropolitana chiude anticipatamente per lavori.</description>
          <link>https://www.gtt.to.it/cms/avvisi/metro-1</link>
        </item>
      </channel></rss>`;

    const parsed = parseRssFeedXml(sampleXml, { id: 'gtt-torino-avvisi', name: 'GTT Avvisi' });
    const metroAlerts = matchAlertsToQuery(parsed, { line: 'M1', vehicleType: 'metro' });
    expect(metroAlerts).toHaveLength(1);
    expect(metroAlerts[0].title).toContain('Metropolitana');

    const busAlerts = matchAlertsToQuery(parsed, { line: '4', vehicleType: 'bus' });
    expect(busAlerts).toHaveLength(0);
  });
});
