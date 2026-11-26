import GtfsRealtimeBindings from 'gtfs-realtime-bindings';

async function checkTorino() {
  const gttDirect = 'https://percorsieorari.gtt.to.it/das_gtfsrt/vehicle_position.aspx';
  const gttBusone = 'https://proxy.busone.app/gtt/gtfs-rt/vehicle-positions.pb';

  const resDirect = await fetch(gttDirect);
  const bufDirect = await resDirect.arrayBuffer();
  const feedDirect = GtfsRealtimeBindings.transit_realtime.FeedMessage.decode(new Uint8Array(bufDirect));

  const resBusone = await fetch(gttBusone, {
    headers: { 'X-BusOne-Client': 'GlobalTransit3D/1.0', 'X-BusOne-Use': 'non-commercial' }
  });
  const bufBusone = await resBusone.arrayBuffer();
  const feedBusone = GtfsRealtimeBindings.transit_realtime.FeedMessage.decode(new Uint8Array(bufBusone));

  console.log('GTT Direct vehicles:', feedDirect.entity.length, 'timestamp:', feedDirect.header.timestamp);
  console.log('GTT BusOne vehicles:', feedBusone.entity.length, 'timestamp:', feedBusone.header.timestamp);

  const sampleDirect = feedDirect.entity[0]?.vehicle;
  const sampleBusone = feedBusone.entity[0]?.vehicle;

  console.log('Sample Direct vehicle:', JSON.stringify(sampleDirect, null, 2));
  console.log('Sample Busone vehicle:', JSON.stringify(sampleBusone, null, 2));
}

checkTorino().catch(console.error);
