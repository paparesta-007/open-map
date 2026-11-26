const candidates = [
  // Torino GTT JSON / REST / GTFS-RT
  { name: 'Torino GTT GTFS-RT', url: 'https://percorsieorari.gtt.to.it/das_gtfsrt/vehicle_position.aspx' },
  { name: 'Torino GTT TripUpdates', url: 'https://percorsieorari.gtt.to.it/das_gtfsrt/trip_update.aspx' },
  // 5T Torino
  { name: '5T Torino Traffic/Transit', url: 'http://opendata.5t.torino.it/get_fdt' },
  // Trentino Trasporti OpenData (MIT / SmartCommunityLab / OpenMove)
  { name: 'Trentino OpenData GTFS', url: 'https://www.trentinotrasporti.it/opendata/google_transit_urbano.zip', method: 'HEAD' },
  // Genova AMT
  { name: 'Genova AMT OpenData', url: 'http://opendatagoogletransit.comune.genova.it/downloads/google_transit.zip', method: 'HEAD' },
  // Bari AMTAB
  { name: 'Bari AMTAB OpenData', url: 'https://opendata.comune.bari.it/dataset/gtfs', method: 'HEAD' },
  // Firenze / Toscana Regione Toscana OpenData
  { name: 'Regione Toscana GTFS', url: 'https://dati.toscana.it/dataset/rt-orari-e-percorsi-tpl-gtfs', method: 'HEAD' },
  // Palermo AMAT
  { name: 'Palermo AMAT OpenData', url: 'https://opendata.comune.palermo.it/ws/gtfs.zip', method: 'HEAD' },
  // Sardegna / Cagliari CTM
  { name: 'Cagliari CTM GTFS', url: 'https://www.ctmcagliari.it/wp-content/uploads/opendata/google_transit.zip', method: 'HEAD' },
];

async function run() {
  for (const c of candidates) {
    const start = performance.now();
    try {
      const res = await fetch(c.url, {
        method: c.method || 'GET',
        headers: { 'User-Agent': 'GlobalTransit3D/1.0' },
        signal: AbortSignal.timeout(5000)
      });
      const ms = Math.round(performance.now() - start);
      console.log(`[${res.status}] ${c.name} -> ${ms}ms (${res.headers.get('content-type') || ''})`);
    } catch (e) {
      const ms = Math.round(performance.now() - start);
      console.log(`[ERR] ${c.name} -> ${ms}ms: ${e.message}`);
    }
  }
}

run();
