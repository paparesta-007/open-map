async function testViaggiatrenoRaw() {
  const url = 'http://www.viaggiatreno.it/viaggiatrenonew/resteasy/viaggiatreno/datiArrivoContestuale/S01700/0';
  const res = await fetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
      'Accept': 'application/json'
    }
  });
  console.log('Status:', res.status, 'Type:', res.headers.get('content-type'));
  const text = await res.text();
  console.log('Body preview:', text.slice(0, 300));
}

testViaggiatrenoRaw().catch(console.error);
