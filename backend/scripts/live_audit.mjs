import fs from 'node:fs';
import path from 'node:path';
import GtfsRealtimeBindings from 'gtfs-realtime-bindings';

const feedsDir = path.resolve('src/config/feeds');
const files = fs.readdirSync(feedsDir).filter(f => f.endsWith('.json')).sort();

const BUSONE_HEADERS = {
  'X-BusOne-Client': 'GlobalTransit3D/1.0',
  'X-BusOne-Use': 'non-commercial',
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
};

const GENERIC_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
};

async function testEndpoint(url, headers = {}, isProtobuf = true, method = 'GET') {
  const start = performance.now();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);

  try {
    const res = await fetch(url, {
      method,
      headers,
      signal: controller.signal
    });
    const latency = Math.round(performance.now() - start);
    clearTimeout(timeout);

    const status = res.status;
    const contentType = res.headers.get('content-type') || '';
    const server = res.headers.get('server') || '';
    const cacheControl = res.headers.get('cache-control') || '';
    const rateLimitLimit = res.headers.get('x-ratelimit-limit') || res.headers.get('ratelimit-limit') || '';
    const rateLimitRemaining = res.headers.get('x-ratelimit-remaining') || res.headers.get('ratelimit-remaining') || '';
    const cloudflare = res.headers.get('cf-ray') ? 'Cloudflare' : '';

    let size = 0;
    let entityCount = null;
    let decodeError = null;

    if (method === 'GET') {
      const buffer = await res.arrayBuffer();
      size = buffer.byteLength;

      if (isProtobuf && status === 200 && size > 0) {
        try {
          const feed = GtfsRealtimeBindings.transit_realtime.FeedMessage.decode(new Uint8Array(buffer));
          entityCount = feed.entity ? feed.entity.length : 0;
        } catch (err) {
          decodeError = err.message;
        }
      }
    } else {
      const cl = res.headers.get('content-length');
      if (cl) size = parseInt(cl, 10);
    }

    return {
      ok: res.ok,
      status,
      latency,
      size,
      contentType,
      server: cloudflare ? `${server} (${cloudflare})` : server,
      cacheControl,
      rateLimit: rateLimitLimit ? `${rateLimitRemaining}/${rateLimitLimit}` : 'none reported',
      entityCount,
      decodeError,
      error: null
    };
  } catch (err) {
    clearTimeout(timeout);
    const latency = Math.round(performance.now() - start);
    return {
      ok: false,
      status: err.name === 'AbortError' ? 408 : 0,
      latency,
      size: 0,
      contentType: '',
      server: '',
      cacheControl: '',
      rateLimit: '',
      entityCount: null,
      decodeError: null,
      error: err.name === 'AbortError' ? 'TIMEOUT (12s)' : err.message
    };
  }
}

async function run() {
  console.log(`Starting Live GTFS & Proprietary Audit across ${files.length} feeds...`);

  const results = [];
  
  // Test in batches of 5 to avoid socket saturation
  const batchSize = 6;
  for (let i = 0; i < files.length; i += batchSize) {
    const batch = files.slice(i, i + batchSize);
    const batchPromises = batch.map(async (f) => {
      const raw = fs.readFileSync(path.join(feedsDir, f), 'utf-8');
      const feed = JSON.parse(raw);
      const isBusone = (feed.url && feed.url.includes('busone.app')) || feed.headersPreset === 'busone';
      const headers = isBusone ? BUSONE_HEADERS : GENERIC_HEADERS;

      const feedRes = {
        id: feed.id,
        operator: feed.operator,
        city: feed.city,
        type: feed.providerType,
        isBusone,
        url: feed.url,
        fallbackUrl: feed.fallbackUrl,
        staticGtfsUrl: feed.staticGtfsUrl,
        urlTest: null,
        fallbackTest: null,
        staticTest: null
      };

      if (feed.url) {
        feedRes.urlTest = await testEndpoint(feed.url, headers, true, 'GET');
      }

      if (feed.fallbackUrl) {
        feedRes.fallbackTest = await testEndpoint(feed.fallbackUrl, GENERIC_HEADERS, true, 'GET');
      }

      if (feed.staticGtfsUrl) {
        feedRes.staticTest = await testEndpoint(feed.staticGtfsUrl, headers, false, 'HEAD');
      }

      return feedRes;
    });

    const batchResults = await Promise.all(batchPromises);
    results.push(...batchResults);
    process.stdout.write(`Tested ${Math.min(i + batchSize, files.length)}/${files.length} feeds...\n`);
  }

  // Also test specific proprietary endpoints
  console.log('\n--- Testing Proprietary / Official Endpoints ---');
  const proprietaryTests = [
    {
      name: 'Torino GTT Official GTFS-RT (5T / Percorsi e Orari)',
      url: 'https://percorsieorari.gtt.to.it/das_gtfsrt/vehicle_position.aspx',
      isProtobuf: true
    },
    {
      name: 'Roma Mobilità Official GTFS-RT',
      url: 'https://romamobilita.it/sites/default/files/rome_rtgtfs_vehicle_positions_feed.pb',
      isProtobuf: true
    },
    {
      name: 'Trenitalia ViaggiaTreno REST (Stazione Torino PN)',
      url: 'http://www.viaggiatreno.it/viaggiatrenonew/resteasy/viaggiatreno/datiArrivoContestuale/S01700/0',
      isProtobuf: false
    },
    {
      name: 'Trenitalia ViaggiaTreno REST (Stazione Milano Centrale)',
      url: 'http://www.viaggiatreno.it/viaggiatrenonew/resteasy/viaggiatreno/datiArrivoContestuale/S01700/0',
      isProtobuf: false
    },
    {
      name: 'Trenitalia ViaggiaTreno REST Elenco Stazioni',
      url: 'http://www.viaggiatreno.it/viaggiatrenonew/resteasy/viaggiatreno/elencoStazioni/Lombardia',
      isProtobuf: false
    },
    {
      name: 'Milano Open Data ATM GTFS Static (Comune di Milano)',
      url: 'https://dati.comune.milano.it/dataset/ae3f3db9-de61-45b7-94e7-9395c0e3ef53/resource/6251f156-4c74-4a0b-904e-01bcb701a686/download/gtfs.zip',
      isProtobuf: false,
      method: 'HEAD'
    },
    {
      name: 'Bologna TPER OpenData SIRI/GTFS',
      url: 'https://solweb.tper.it/opendata/gtfs.zip',
      isProtobuf: false,
      method: 'HEAD'
    },
    {
      name: 'Cagliari CTM OpenData GTFS',
      url: 'http://ctmcagliari.it/opendata/google_transit.zip',
      isProtobuf: false,
      method: 'HEAD'
    },
    {
      name: 'TfL London API (Tube Line Status JSON)',
      url: 'https://api.tfl.gov.uk/Line/Mode/tube/Status',
      isProtobuf: false
    },
    {
      name: 'MBTA Boston GTFS-RT Official',
      url: 'https://cdn.mbta.com/realtime/VehiclePositions.pb',
      isProtobuf: true
    },
    {
      name: 'Renfe Spain GTFS-RT Official',
      url: 'https://gtfsrt.renfe.com/vehicle_positions.pb',
      isProtobuf: true
    },
    {
      name: 'Finland VR Digitraffic GTFS-RT Official',
      url: 'https://rata.digitraffic.fi/api/v1/trains/gtfs-rt-locations',
      isProtobuf: true
    }
  ];

  const propResults = [];
  for (const pt of proprietaryTests) {
    const res = await testEndpoint(pt.url, GENERIC_HEADERS, pt.isProtobuf, pt.method || 'GET');
    propResults.push({
      name: pt.name,
      url: pt.url,
      ...res
    });
  }

  // Save audit data
  const outPath = path.resolve('scripts/audit_results.json');
  fs.writeFileSync(outPath, JSON.stringify({ feeds: results, proprietary: propResults }, null, 2));
  console.log(`\nAudit completed! Results saved to ${outPath}`);
}

run().catch(console.error);
