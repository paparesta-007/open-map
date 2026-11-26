import fs from 'node:fs';
import path from 'node:path';

const feedsDir = path.resolve('src/config/feeds');
const files = fs.readdirSync(feedsDir).filter(f => f.endsWith('.json')).sort();
const auditRaw = fs.readFileSync(path.resolve('scripts/audit_results.json'), 'utf-8');
const audit = JSON.parse(auditRaw);

const auditMap = new Map();
audit.feeds.forEach(f => auditMap.set(f.id, f));

const categories = {
  directGtfsRt: [], // Uses official direct GTFS-RT
  directSchedule: [], // Uses official direct GTFS static schedule
  directSpecial: [], // Uses official REST API (TfL, etc.)
  busoneWithDirectAlternative: [], // Uses busone but has a proven direct official GTFS-RT (e.g. Torino)
  busoneSiriOrProprietary: [] // Uses busone because agency has SIRI-VM/XML or no public GTFS-RT
};

for (const file of files) {
  const content = JSON.parse(fs.readFileSync(path.join(feedsDir, file), 'utf-8'));
  const a = auditMap.get(content.id);
  const isBusone = (content.url && content.url.includes('busone.app')) || content.headersPreset === 'busone';

  const entry = {
    id: content.id,
    operator: content.operator,
    city: content.city,
    providerType: content.providerType,
    url: content.url,
    fallbackUrl: content.fallbackUrl,
    staticGtfsUrl: content.staticGtfsUrl,
    status: a?.urlTest?.status ?? a?.staticTest?.status ?? 'N/A',
    latency: a?.urlTest?.latency ?? a?.staticTest?.latency ?? 'N/A',
    vehicles: a?.urlTest?.entityCount ?? null
  };

  if (!isBusone) {
    if (content.providerType === 'gtfs-rt') {
      categories.directGtfsRt.push(entry);
    } else if (content.providerType === 'gtfs-schedule') {
      categories.directSchedule.push(entry);
    } else {
      categories.directSpecial.push(entry);
    }
  } else {
    if (content.fallbackUrl && !content.fallbackUrl.includes('busone')) {
      categories.busoneWithDirectAlternative.push(entry);
    } else {
      categories.busoneSiriOrProprietary.push(entry);
    }
  }
}

console.log('=== CLASSIFICAZIONE ARCHITETTURALE FEEDS ===');
console.log(`1. Direct Official GTFS-RT: ${categories.directGtfsRt.length}`);
console.log(`2. Direct Official GTFS Schedule: ${categories.directSchedule.length}`);
console.log(`3. Direct Special APIs (TfL): ${categories.directSpecial.length}`);
console.log(`4. BusOne con Alternativa Diretta GTFS-RT già nota: ${categories.busoneWithDirectAlternative.length}`);
console.log(`5. BusOne per Agenzie con SIRI-VM / Scraper / Senza RT pubblico: ${categories.busoneSiriOrProprietary.length}`);

console.log('\n--- BusOne con Alternativa Diretta ---');
console.table(categories.busoneWithDirectAlternative);

console.log('\n--- Direct Official GTFS-RT ---');
console.table(categories.directGtfsRt);
