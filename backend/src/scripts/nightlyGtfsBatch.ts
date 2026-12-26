import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { DEFAULT_TRANSIT_FEEDS, SCHEDULE_TRANSIT_FEEDS } from '../config/transitFeeds.js';
import { RouteService } from '../services/routeService.js';
import { InMemorySpatialStore } from '../store/spatialStore.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../../.env') });

async function main(): Promise<void> {
  const startedAt = Date.now();
  const store = new InMemorySpatialStore(60_000);
  const allFeeds = [...DEFAULT_TRANSIT_FEEDS, ...SCHEDULE_TRANSIT_FEEDS];
  const routeService = new RouteService(store, allFeeds, { maxStaticFeeds: 2 });

  const argIds = process.argv[2]
    ?.split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  console.log(
    `[NightlyGtfsBatch] Avvio CLI isolato (feeds: ${argIds?.length ? argIds.join(',') : 'IT + priority'})`,
  );

  const res = await routeService.runNightlyGtfsBatch(argIds);
  const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
  const rssMb = Math.round(process.memoryUsage().rss / 1_048_576);

  console.log(
    `[NightlyGtfsBatch] Completato in ${elapsedSec}s — refreshed=${res.refreshed}, failed=${res.failed}, cleaned=${res.cleanedFiles}, peakRss=${rssMb}MB`,
  );
  store.stopCleanup();
  process.exit(0);
}

main().catch((err) => {
  console.error('[NightlyGtfsBatch] Errore fatale:', err);
  process.exit(1);
});
