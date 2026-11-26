async function testViaggiatreno() {
  // Let's test a couple of ViaggiaTreno endpoints
  const stazPN = 'http://www.viaggiatreno.it/viaggiatrenonew/resteasy/viaggiatreno/partenze/S01700/Mon%20Nov%2023%202026%2010:00:00%20GMT+0100';
  const res = await fetch(stazPN);
  const json = await res.json();
  console.log('ViaggiaTreno Partenze Torino PN length:', json.length);
  if (json.length > 0) {
    const t = json[0];
    console.log('Sample train:', {
      numeroTreno: t.numeroTreno,
      categoria: t.categoria,
      destinazione: t.destinazione,
      orarioPartenza: t.orarioPartenza,
      ritardo: t.ritardo,
      binarioEffettivoPartenzaDescrizione: t.binarioEffettivoPartenzaDescrizione,
      provvedimento: t.provvedimento
    });
  }
}

testViaggiatreno().catch(console.error);
