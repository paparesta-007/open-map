const staticCandidates = [
  { id: 'trentino-trasporti', name: 'Trentino Urbano', url: 'https://www.trentinotrasporti.it/opendata/google_transit_urbano.zip' },
  { id: 'lazio-cotral', name: 'Cotral OpenData', url: 'https://www.cotralspa.it/opendata/cotral_gtfs.zip' },
  { id: 'bologna-tper', name: 'TPER OpenData', url: 'https://solweb.tper.it/web/tools/open-data/open-data-download.aspx?source=tper-gtfs' },
  { id: 'firenze-toscana', name: 'Toscana AT GTFS', url: 'https://dati.toscana.it/dataset/8754471a-3151-40d9-9075-30d897c0c15e/resource/8d18c78d-e984-420c-852c-d335c504f181/download/autolinee_toscane.gtfs.zip' },
  { id: 'napoli-anm', name: 'ANM OpenData', url: 'https://www.anm.it/opendata/gtfs.zip' },
  { id: 'verona-atv', name: 'ATV Verona', url: 'https://www.atv.verona.it/flex/cm/pages/ServeBLOB.php/L/IT/IDPagina/1428' },
];

async function run() {
  for (const c of staticCandidates) {
    const t0 = performance.now();
    try {
      const res = await fetch(c.url, { method: 'HEAD', headers: { 'User-Agent': 'GlobalTransit3D/1.0' }, signal: AbortSignal.timeout(5000) });
      const ms = Math.round(performance.now() - t0);
      console.log(`[${res.status}] ${c.name} -> ${ms}ms | type=${res.headers.get('content-type')} | len=${res.headers.get('content-length')}`);
    } catch (e) {
      const ms = Math.round(performance.now() - t0);
      console.log(`[ERR] ${c.name} -> ${ms}ms: ${e.message}`);
    }
  }
}

run();
