import GtfsRealtimeBindings from 'gtfs-realtime-bindings';
import type { TransitFeedConfig } from '../config/transitFeeds.js';
import { decodeGtfsRtBuffer } from './gtfsRtParser.js';
import { buildHeadersForUrl, fetchBufferWithFallback } from './httpHelper.js';
import type { FeedParser, FeedParserContext, NormalizedVehicleEntity } from './types.js';

interface GttTripHint {
  tripId?: string;
  stopSequence?: number;
}

async function fetchGttTripHints(tripUpdatesUrl?: string): Promise<Map<string, GttTripHint>> {
  const hints = new Map<string, GttTripHint>();
  if (!tripUpdatesUrl) return hints;

  try {
    const res = await fetch(tripUpdatesUrl, {
      headers: buildHeadersForUrl(tripUpdatesUrl, undefined, 'application/octet-stream'),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return hints;

    const buf = await res.arrayBuffer();
    const feed = GtfsRealtimeBindings.transit_realtime.FeedMessage.decode(new Uint8Array(buf));

    for (const entity of feed.entity) {
      const tu = entity.tripUpdate;
      const vehId = tu?.vehicle?.id?.trim();
      if (!tu || !vehId) continue;

      const firstStu = tu.stopTimeUpdate?.[0];
      const seq =
        typeof firstStu?.stopSequence === 'number' && firstStu.stopSequence > 0
          ? firstStu.stopSequence
          : undefined;

      hints.set(vehId, {
        tripId: tu.trip?.tripId || undefined,
        stopSequence: seq,
      });
    }
  } catch {
    // Non-fatal: vehicle positions still work even if trip_update.aspx times out
  }

  return hints;
}

/**
 * Proprietary/Direct parser for GTT Torino (5T / percorsieorari.gtt.to.it).
 * Fetches live vehicle_position.aspx and trip_update.aspx in parallel,
 * joining tripId and stopSequence by vehicle.id so real-time delays and stop
 * progress match 100% accurately without BusOne's 3-minute cache lag.
 */
export class GttDirectParser implements FeedParser {
  readonly id = 'gtt-direct';

  async fetchAndParse(
    feedCfg: TransitFeedConfig,
    ctx: FeedParserContext,
  ): Promise<NormalizedVehicleEntity[]> {
    const [{ buffer }, tripHints] = await Promise.all([
      fetchBufferWithFallback(feedCfg, 'application/octet-stream', 8000),
      fetchGttTripHints(feedCfg.tripUpdatesUrl),
    ]);

    const entities = await decodeGtfsRtBuffer(buffer, feedCfg, ctx);

    return entities.map((v) => {
      const cleanLabel = v.rawLabel || v.rawVehicleId.replace(/U$/i, '').trim();
      const hint = tripHints.get(v.rawVehicleId);

      return {
        ...v,
        rawLabel: cleanLabel,
        tripId: v.tripId ?? hint?.tripId,
        stopSequence: v.stopSequence ?? hint?.stopSequence,
      };
    });
  }
}
