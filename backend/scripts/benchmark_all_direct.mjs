import GtfsRealtimeBindings from 'gtfs-realtime-bindings';
import { performance } from 'node:perf_hooks';

const tests = [
  { name: 'Roma Atac Direct RT', url: 'https://romamobilita.it/sites/default/files/rome_rtgtfs_vehicle_positions_feed.pb', rt: true },
  { name: 'Renfe Spain Direct RT', url: 'https://gtfsrt.renfe.com/vehicle_positions.pb', rt: true },
  { name: 'Finland VR Direct RT', url: 'https://rata.digitraffic.fi/api/v1/trains/gtfs-rt-locations', rt: true },
  { name: 'Helsinki HSL Direct RT', url: 'https://realtime.hsl.fi/realtime/vehicle-positions/v2/hsl', rt: true },
  { name: 'Boston MBTA Direct RT', url: 'https://cdn.mbta.com/realtime/VehiclePositions.pb', rt: true },
  { name: 'Torino GTT Direct RT', url: 'https://percorsieorari.gtt.to.it/das_gtfsrt/vehicle_position.aspx', rt: true },
];

async function run() {
  console.log('=== BENCHMARK VELOCITÀ ENDPOINT DIRETTI (3 Round) ===');
  for (const t of tests) {
    const times = [];
    let count = 0;
    let sizeKb = 0;
    let ageSec = '?';
    for (let i = 0; i < 3; i++) {
      const t0 = performance.now();
      const res = await fetch(t.url, { headers: { 'User-Agent': 'GlobalTransit3D/1.0' }, signal: AbortSignal.timeout(8000) });
      const buf = await res.arrayBuffer();
      const feed = GtfsRealtimeBindings.transit_realtime.FeedMessage.decode(new Uint8Array(buf));
      times.push(Math.round(performance.now() - t0));
      count = feed.entity.length;
      sizeKb = Math.round(buf.byteLength / 1024);
      const headerTs = feed.header?.timestamp?.toNumber ? feed.header.timestamp.toNumber() : Number(feed.header?.timestamp || 0);
      if (headerTs > 0) {
        ageSec = `${Math.floor(Date.now() / 1000) - headerTs}s`;
      }
    }
    const avg = Math.round(times.reduce((a, b) => a + b, 0) / times.length);
    console.log(`- ${t.name}: avg=${avg}ms (${times.join('/')}ms) | ${count} veicoli | ${sizeKb}KB | età dato=${ageSec}`);
  }
}

run().catch(console.error);
