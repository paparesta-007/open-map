import GtfsRealtimeBindings from 'gtfs-realtime-bindings';
import { performance } from 'node:perf_hooks';

const GTT_DIRECT_URL = 'https://percorsieorari.gtt.to.it/das_gtfsrt/vehicle_position.aspx';
const GTT_BUSONE_URL = 'https://proxy.busone.app/gtt/gtfs-rt/vehicle-positions.pb';
const BUSONE_HEADERS = {
  'X-BusOne-Client': 'GlobalTransit3D/1.0',
  'X-BusOne-Use': 'non-commercial',
  'User-Agent': 'GlobalTransit3D/1.0',
};

function haversineMeters(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

async function fetchFeed(url, headers = {}) {
  const t0 = performance.now();
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(10000) });
  const buf = await res.arrayBuffer();
  const tFetch = performance.now() - t0;

  const t1 = performance.now();
  const msg = GtfsRealtimeBindings.transit_realtime.FeedMessage.decode(new Uint8Array(buf));
  const tDecode = performance.now() - t1;

  return {
    status: res.status,
    fetchMs: Math.round(tFetch),
    decodeMs: Math.round(tDecode * 100) / 100,
    totalMs: Math.round(tFetch + tDecode),
    sizeKb: Math.round((buf.byteLength / 1024) * 10) / 10,
    feed: msg,
  };
}

function toNumberTs(ts) {
  if (!ts) return 0;
  if (typeof ts === 'number') return ts;
  if (typeof ts.toNumber === 'function') return ts.toNumber();
  return Number(ts) || 0;
}

async function run() {
  console.log('=== BENCHMARK: GTT PROPRIETARY DIRECT PARSER vs BUSONE PROXY (5 Rounds) ===\n');

  const directLatencies = [];
  const busoneLatencies = [];
  let lastDirect = null;
  let lastBusone = null;

  for (let i = 1; i <= 5; i++) {
    const [d, b] = await Promise.all([
      fetchFeed(GTT_DIRECT_URL, { 'User-Agent': 'GlobalTransit3D/1.0' }),
      fetchFeed(GTT_BUSONE_URL, BUSONE_HEADERS),
    ]);
    directLatencies.push(d.totalMs);
    busoneLatencies.push(b.totalMs);
    lastDirect = d;
    lastBusone = b;
    console.log(
      `Round ${i}: Direct=${d.totalMs}ms (${d.sizeKb}KB, ${d.feed.entity.length} vec) | BusOne=${b.totalMs}ms (${b.sizeKb}KB, ${b.feed.entity.length} vec)`,
    );
  }

  const avgDirect = Math.round(directLatencies.reduce((a, b) => a + b, 0) / directLatencies.length);
  const avgBusone = Math.round(busoneLatencies.reduce((a, b) => a + b, 0) / busoneLatencies.length);

  console.log(`\nMedia 5 round: Direct = ${avgDirect} ms | BusOne = ${avgBusone} ms\n`);

  // Build map by normalized vehicle ID (strip trailing U)
  const busoneByVehicle = new Map();
  for (const e of lastBusone.feed.entity) {
    const vp = e.vehicle;
    if (!vp?.position) continue;
    const key = String(vp.vehicle?.id || e.id).replace(/U$/i, '');
    busoneByVehicle.set(key, vp);
  }

  const matched = [];
  for (const e of lastDirect.feed.entity) {
    const vp = e.vehicle;
    if (!vp?.position) continue;
    const key = String(vp.vehicle?.id || e.id).replace(/U$/i, '');
    const bVp = busoneByVehicle.get(key);
    if (bVp) {
      matched.push({ key, direct: vp, busone: bVp });
    }
  }

  // Shuffle and pick 8 random vehicles across different routes
  for (let i = matched.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [matched[i], matched[j]] = [matched[j], matched[i]];
  }

  const seenRoutes = new Set();
  const sample = [];
  for (const m of matched) {
    const route = m.direct.trip?.routeId || '?';
    if (!seenRoutes.has(route) || sample.length < 8) {
      seenRoutes.add(route);
      sample.push(m);
    }
    if (sample.length >= 8) break;
  }

  const nowSec = Math.floor(Date.now() / 1000);
  console.log('=== CONFRONTO SU 8 MEZZI SCELTI CASUALMENTE ===');
  const rows = sample.map(({ key, direct, busone }) => {
    const dTs = toNumberTs(direct.timestamp);
    const bTs = toNumberTs(busone.timestamp);
    const dAgeSec = dTs > 0 ? nowSec - dTs : null;
    const bAgeSec = bTs > 0 ? nowSec - bTs : null;
    const distDiffM = Math.round(
      haversineMeters(
        direct.position.latitude,
        direct.position.longitude,
        busone.position.latitude,
        busone.position.longitude,
      ),
    );
    return {
      mezzo_id: key,
      linea: (direct.trip?.routeId || '').replace(/U$/i, ''),
      eta_dato_direct_sec: dAgeSec !== null ? `${dAgeSec}s fa` : 'N/A',
      eta_dato_busone_sec: bAgeSec !== null ? `${bAgeSec}s fa` : 'N/A',
      differenza_gps_metri: `${distDiffM} m`,
      direct_lat_lon: `${direct.position.latitude.toFixed(5)}, ${direct.position.longitude.toFixed(5)}`,
      busone_lat_lon: `${busone.position.latitude.toFixed(5)}, ${busone.position.longitude.toFixed(5)}`,
    };
  });

  console.table(rows);
}

run().catch(console.error);
