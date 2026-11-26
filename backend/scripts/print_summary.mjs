import fs from 'node:fs';
import path from 'node:path';

const raw = fs.readFileSync(path.resolve('scripts/audit_results.json'), 'utf-8');
const data = JSON.parse(raw);

console.log('========================================================================');
console.log('              LIVE AUDIT RESULTS: GTFS & PROPRIETARY FEEDS             ');
console.log('========================================================================\n');

const busoneFeeds = data.feeds.filter(f => f.isBusone);
const nonBusoneFeeds = data.feeds.filter(f => !f.isBusone);

function summarizeGroup(name, feeds) {
  let tested = 0;
  let ok = 0;
  let totalLatency = 0;
  let totalVehicles = 0;
  let errors = [];

  for (const f of feeds) {
    if (f.urlTest) {
      tested++;
      if (f.urlTest.ok) {
        ok++;
        totalLatency += f.urlTest.latency;
        totalVehicles += (f.urlTest.entityCount || 0);
      } else {
        errors.push({ id: f.id, operator: f.operator, status: f.urlTest.status, error: f.urlTest.error || f.urlTest.decodeError });
      }
    }
  }

  const avgLatency = ok > 0 ? Math.round(totalLatency / ok) : 0;
  console.log(`### ${name}`);
  console.log(`- Total Feeds: ${feeds.length}`);
  console.log(`- RT Endpoints Tested: ${tested}`);
  console.log(`- Successful: ${ok} / ${tested} (${Math.round((ok / tested) * 100)}%)`);
  console.log(`- Average Latency: ${avgLatency} ms`);
  console.log(`- Total Live Vehicles Detected: ${totalVehicles}`);
  if (errors.length > 0) {
    console.log(`- Failed/Error Feeds (${errors.length}):`);
    errors.forEach(e => console.log(`  * [${e.id}] ${e.operator}: status=${e.status}, err=${e.error}`));
  }
  console.log('');
}

summarizeGroup('BUSONE PROXY FEEDS (proxy.busone.app)', busoneFeeds);
summarizeGroup('OFFICIAL / DIRECT / PROPRIETARY FEEDS', nonBusoneFeeds);

console.log('### DETAILED BUSONE FEEDS (Top Italian Cities & Regions):');
console.table(busoneFeeds.map(f => ({
  id: f.id,
  operator: f.operator.slice(0, 24),
  status: f.urlTest ? f.urlTest.status : 'N/A',
  latency_ms: f.urlTest ? f.urlTest.latency : 'N/A',
  vehicles: f.urlTest ? f.urlTest.entityCount : 'N/A',
  size_kb: f.urlTest && f.urlTest.size ? Math.round(f.urlTest.size / 1024) : 0,
  server: f.urlTest ? f.urlTest.server : '',
  rateLimit: f.urlTest ? f.urlTest.rateLimit : ''
})));

console.log('\n### DIRECT / OFFICIAL PROPRIETARY TEST ENDPOINTS:');
console.table(data.proprietary.map(p => ({
  name: p.name.slice(0, 36),
  status: p.status,
  latency_ms: p.latency,
  vehicles: p.entityCount !== null ? p.entityCount : '(JSON/Static)',
  size_kb: Math.round(p.size / 1024),
  server: p.server,
  error: p.error || (p.decodeError ? 'PB decode err' : 'OK')
})));
