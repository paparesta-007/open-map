import type { TransitFeedConfig } from '../config/transitFeeds.js';

export interface NormalizedVehicleEntity {
  rawVehicleId: string;
  rawLabel: string;
  rawRouteId: string;
  lat: number;
  lon: number;
  speed?: number;
  bearing?: number;
  tripId?: string;
  directionId?: number;
  stopId?: string;
  stopSequence?: number;
  currentStatus?: string;
  resolvedFromStop?: boolean;
  nextStopCoord?: { lat: number; lon: number };
}

export interface FeedParserContext {
  getFeedStopsMap: (
    feedCfg: TransitFeedConfig,
  ) => Promise<Map<string, { lat: number; lon: number }>>;
}

export interface FeedParser {
  readonly id: string;
  fetchAndParse(
    feedCfg: TransitFeedConfig,
    ctx: FeedParserContext,
  ): Promise<NormalizedVehicleEntity[]>;
}
