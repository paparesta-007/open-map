import GtfsRealtimeBindings from 'gtfs-realtime-bindings';
import type { TransitFeedConfig } from '../config/transitFeeds.js';
import { fetchBufferWithFallback } from './httpHelper.js';
import type { FeedParser, FeedParserContext, NormalizedVehicleEntity } from './types.js';

export async function decodeGtfsRtBuffer(
  buffer: ArrayBuffer,
  feedCfg: TransitFeedConfig,
  ctx: FeedParserContext,
): Promise<NormalizedVehicleEntity[]> {
  const feed = GtfsRealtimeBindings.transit_realtime.FeedMessage.decode(new Uint8Array(buffer));

  // Collect next stops from TripUpdates in the same feed (used when VehiclePosition omits GPS lat/lon, e.g. NYC MTA Subway)
  const nextStopsByTrip = new Map<string, string[]>();
  let needsStopLookup = false;
  for (const entity of feed.entity) {
    if (entity.tripUpdate?.trip?.tripId && entity.tripUpdate.stopTimeUpdate?.length) {
      nextStopsByTrip.set(
        entity.tripUpdate.trip.tripId,
        entity.tripUpdate.stopTimeUpdate.map((s) => s.stopId || '').filter(Boolean),
      );
    }
    if (entity.vehicle && !entity.vehicle.position && entity.vehicle.stopId) {
      needsStopLookup = true;
    }
  }

  const stopCoords = needsStopLookup ? await ctx.getFeedStopsMap(feedCfg) : null;
  const out: NormalizedVehicleEntity[] = [];

  for (const entity of feed.entity) {
    const vp = entity.vehicle;
    if (!vp) continue;

    let lat = vp.position?.latitude;
    let lon = vp.position?.longitude;
    let resolvedFromStop = false;

    if (
      (typeof lat !== 'number' || typeof lon !== 'number' || (lat === 0 && lon === 0)) &&
      vp.stopId &&
      stopCoords
    ) {
      const st = stopCoords.get(vp.stopId);
      if (st) {
        lat = st.lat;
        lon = st.lon;
        resolvedFromStop = true;
      }
    }

    if (typeof lat !== 'number' || typeof lon !== 'number') continue;
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
    if (lat === 0 && lon === 0) continue;

    const rawVehicleId = String(vp.vehicle?.id || entity.id || out.length);
    const rawLabel = (vp.vehicle?.label || '').trim();
    const rawRouteId = (vp.trip?.routeId || '').trim();
    const tripId = vp.trip?.tripId || undefined;
    const directionId = typeof vp.trip?.directionId === 'number' ? vp.trip.directionId : undefined;

    let nextStopCoord: { lat: number; lon: number } | undefined;
    if (resolvedFromStop && tripId && stopCoords && vp.stopId) {
      const tripStops = nextStopsByTrip.get(tripId);
      if (tripStops && tripStops.length >= 2) {
        const idx = tripStops.indexOf(vp.stopId);
        const nextId = idx >= 0 && idx + 1 < tripStops.length ? tripStops[idx + 1] : tripStops[1];
        if (nextId) {
          nextStopCoord = stopCoords.get(nextId);
        }
      }
    }

    out.push({
      rawVehicleId,
      rawLabel,
      rawRouteId,
      lat,
      lon,
      speed: typeof vp.position?.speed === 'number' && vp.position.speed > 0 ? vp.position.speed : undefined,
      bearing:
        typeof vp.position?.bearing === 'number' && vp.position.bearing > 0
          ? vp.position.bearing
          : undefined,
      tripId,
      directionId,
      stopId: vp.stopId || undefined,
      stopSequence:
        typeof vp.currentStopSequence === 'number' && vp.currentStopSequence > 0
          ? vp.currentStopSequence
          : undefined,
      currentStatus:
        vp.currentStatus !== undefined && vp.currentStatus !== null
          ? String(vp.currentStatus)
          : undefined,
      resolvedFromStop,
      nextStopCoord,
    });
  }

  return out;
}

export class GtfsRtParser implements FeedParser {
  readonly id = 'gtfs-rt';

  async fetchAndParse(
    feedCfg: TransitFeedConfig,
    ctx: FeedParserContext,
  ): Promise<NormalizedVehicleEntity[]> {
    const { buffer } = await fetchBufferWithFallback(feedCfg);
    return decodeGtfsRtBuffer(buffer, feedCfg, ctx);
  }
}
