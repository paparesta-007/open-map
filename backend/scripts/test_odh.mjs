const urls = [
  'https://mobility.api.opendatahub.com/v2/flat',
  'https://mobility.api.opendatahub.com/v2/flat/PublicTransportVehicle?limit=5',
  'https://mobility.api.opendatahub.com/v2/flat/Bus?limit=5',
  'https://mobility.api.opendatahub.com/v2/flat/Callbus?limit=5',
  'https://mobility.api.opendatahub.com/v2/tree/PublicTransport?limit=5',
  'https://siri.opendatahub.com/vm',
  'https://mobility.api.opendatahub.com/siri-lite/vm',
  'https://os.smartcommunitylab.it/core.mobility/gettrips/tt',
];

async function run() {
  for (const url of urls) {
    const start = performance.now();
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
      const ms = Math.round(performance.now() - start);
      const text = await res.text();
      console.log(`[${res.status}] ${url} -> ${ms}ms | len=${text.length} | preview=${text.slice(0, 120).replace(/\n/g, ' ')}`);
    } catch (e) {
      const ms = Math.round(performance.now() - start);
      console.log(`[ERR] ${url} -> ${ms}ms: ${e.message}`);
    }
  }
}

run();
