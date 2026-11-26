import type { TransitFeedConfig } from '../config/transitFeeds.js';
import { GtfsRtParser } from './gtfsRtParser.js';
import { GttDirectParser } from './gttDirectParser.js';
import type { FeedParser } from './types.js';

const gtfsRtParser = new GtfsRtParser();
const gttDirectParser = new GttDirectParser();

const PARSER_REGISTRY: Record<string, FeedParser> = {
  'gtfs-rt': gtfsRtParser,
  'gtt-direct': gttDirectParser,
};

export function getFeedParser(feedCfg: TransitFeedConfig): FeedParser {
  const key = feedCfg.parser || feedCfg.providerType || 'gtfs-rt';
  return PARSER_REGISTRY[key] ?? gtfsRtParser;
}

export type { FeedParser, FeedParserContext, NormalizedVehicleEntity } from './types.js';
