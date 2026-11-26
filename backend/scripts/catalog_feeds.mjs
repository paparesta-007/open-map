import fs from 'node:fs';
import path from 'node:path';

const feedsDir = path.resolve('backend/src/config/feeds');
const files = fs.readdirSync(feedsDir).filter(f => f.endsWith('.json')).sort();

console.log(`Found ${files.length} feed definition files.`);

const feeds = [];
for (const f of files) {
  const content = JSON.parse(fs.readFileSync(path.join(feedsDir, f), 'utf-8'));
  feeds.push(content);
}

const busoneFeeds = feeds.filter(f => 
  (f.url && f.url.includes('busone.app')) || 
  (f.staticGtfsUrl && f.staticGtfsUrl.includes('busone.app')) ||
  f.headersPreset === 'busone'
);

const nonBusoneFeeds = feeds.filter(f => 
  !((f.url && f.url.includes('busone.app')) || 
    (f.staticGtfsUrl && f.staticGtfsUrl.includes('busone.app')) ||
    f.headersPreset === 'busone')
);

console.log(`Total feeds: ${feeds.length}`);
console.log(`Feeds using BusOne proxy: ${busoneFeeds.length}`);
console.log(`Feeds using Direct/Proprietary/Other: ${nonBusoneFeeds.length}`);

console.log('\n--- BusOne Feeds Sample ---');
busoneFeeds.slice(0, 10).forEach(f => {
  console.log(`- [${f.id}] ${f.operator} (${f.city}): ${f.url || f.staticGtfsUrl}`);
});

console.log('\n--- Non-BusOne Feeds Sample ---');
nonBusoneFeeds.forEach(f => {
  console.log(`- [${f.id}] ${f.operator} (${f.city}): ${f.url || f.staticGtfsUrl}`);
});
