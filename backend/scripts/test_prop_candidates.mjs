const endpoints = [
  { name: 'GTT trip_update.aspx', url: 'https://percorsieorari.gtt.to.it/das_gtfsrt/trip_update.aspx', method: 'GET' },
  { name: 'GTT static gtt_gtfs.zip', url: 'https://www.gtt.to.it/open_data/gtt_gtfs.zip', method: 'HEAD' },
  { name: 'ACTV Venezia static aut', url: 'https://actv.avmspa.it/sites/default/files/attachments/opendata/automobilistico/actv_aut.zip', method: 'HEAD' },
  { name: 'ACTV Venezia static nav', url: 'https://actv.avmspa.it/sites/default/files/attachments/opendata/navigazione/actv_nav.zip', method: 'HEAD' },
  { name: 'AltoAdige OpenDataHub Stations/Vehicles', url: 'https://mobility.api.opendatahub.com/v2/flat/EChargingStation?limit=1', method: 'GET' },
  { name: 'Bologna TPER Hellobus SOAP/REST', url: 'https://hellobusws.tper.it/web-services/hello-bus.asmx/QueryHellobus?fermata=101&linea=&oraHHMM=', method: 'GET' },
  { name: 'Bologna OpenData', url: 'https://opendata.comune.bologna.it/api/explore/v2.1/catalog/datasets/tper-fermate-autobus/records?limit=1', method: 'GET' }
];

async function run() {
  for (const ep of endpoints) {
    const start = performance.now();
    try {
      const res = await fetch(ep.url, {
        method: ep.method,
        headers: { 'User-Agent': 'GlobalTransit3D/1.0' },
        signal: AbortSignal.timeout(6000)
      });
      const ms = Math.round(performance.now() - start);
      const cl = res.headers.get('content-length') || '?';
      console.log(`[${res.status}] ${ep.name} -> ${ms}ms (size: ${cl})`);
    } catch (e) {
      const ms = Math.round(performance.now() - start);
      console.log(`[ERR] ${ep.name} -> ${ms}ms: ${e.message}`);
    }
  }
}

run();
