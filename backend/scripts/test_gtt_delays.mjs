import GtfsRealtimeBindings from 'gtfs-realtime-bindings';

async function run() {
  const tuRes = await fetch('https://percorsieorari.gtt.to.it/das_gtfsrt/trip_update.aspx');
  const tuBuf = await tuRes.arrayBuffer();
  const tuFeed = GtfsRealtimeBindings.transit_realtime.FeedMessage.decode(new Uint8Array(tuBuf));

  console.log('GTT Direct TripUpdates count:', tuFeed.entity.length);
  const sampleTu = tuFeed.entity.slice(0, 3);
  console.log('Sample TripUpdates:', JSON.stringify(sampleTu, null, 2));

  let withDelay = 0;
  let withTripId = 0;
  let withVehicleId = 0;
  let maxDelay = -9999;
  let minDelay = 9999;

  for (const e of tuFeed.entity) {
    const tu = e.tripUpdate;
    if (!tu) continue;
    if (tu.trip?.tripId) withTripId++;
    if (tu.vehicle?.id) withVehicleId++;
    const stopDelay = tu.stopTimeUpdate?.find((s) => s.arrival?.delay !== undefined || s.departure?.delay !== undefined);
    const d = tu.delay ?? stopDelay?.arrival?.delay ?? stopDelay?.departure?.delay;
    if (typeof d === 'number') {
      withDelay++;
      if (d > maxDelay) maxDelay = d;
      if (d < minDelay) minDelay = d;
    }
  }

  console.log({ withTripId, withVehicleId, withDelay, minDelay, maxDelay });
}

run().catch(console.error);
