import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BoundingBox, VehicleType } from '../types.js';

export interface ClassificationRuleJson {
  routes?: string[];
  routePrefix?: string;
  routeRegex?: string;
  gtfsRouteTypes?: number[];
  type: VehicleType;
  stripPrefixRegex?: string;
  fixedCleanRoute?: string;
  callsignPrefix?: string;
}

export interface FeedClassificationJson {
  stripSuffixRegex?: string;
  stripPrefixRegex?: string;
  cleanRouteRegex?: string;
  cleanRouteReplacement?: string;
  routeFromLabelRegex?: string;
  fixedCleanRoute?: string;
  fixedFallbackRoute?: string;
  defaultCallsignPrefix?: string;
  useRawLabelAsCallsign?: boolean;
  firstTokenAsCleanRoute?: boolean;
  rules?: ClassificationRuleJson[];
}

export interface FeedScheduleJson {
  mode?: 'full' | 'metro-only';
  overlayFeedId?: string;
  maxSurfaceVehicles?: number;
  loadPriority?: number;
}

export interface FeedDefinitionJson {
  id: string;
  enabled?: boolean;
  operator: string;
  city: string;
  country?: string;
  providerType: 'gtfs-rt' | 'gtfs-schedule' | 'tfl-tube';
  parser?: string;
  url?: string;
  fallbackUrl?: string;
  staticGtfsUrl?: string;
  tripUpdatesUrl?: string;
  headersPreset?: 'busone';
  headers?: Record<string, string>;
  defaultType: VehicleType;
  coverageBbox?: BoundingBox;
  agencyByRoutePrefix?: Record<string, string>;
  classification?: FeedClassificationJson;
  schedule?: FeedScheduleJson;
  tflLines?: string[];
}

export interface TransitFeedConfig {
  id: string;
  operator: string;
  city: string;
  country?: string;
  providerType?: 'gtfs-rt' | 'gtfs-schedule' | 'tfl-tube';
  parser?: string;
  url: string;
  fallbackUrl?: string;
  staticGtfsUrl?: string;
  tripUpdatesUrl?: string;
  headers?: Record<string, string>;
  defaultType: VehicleType;
  coverageBbox?: BoundingBox;
  agencyByRoutePrefix?: Record<string, string>;
  schedule?: FeedScheduleJson;
  tflLines?: string[];
  classification?: FeedClassificationJson;
  classify?: (
    rawRouteId: string,
    rawLabel: string,
    gtfsRouteType?: number,
  ) => {
    type: VehicleType;
    cleanRoute?: string;
    callsign: string;
  };
}

const BUSONE_HEADERS: Record<string, string> = {
  'X-BusOne-Client': 'GlobalTransit3D/1.0',
  'X-BusOne-Use': 'non-commercial',
};

export function mapGtfsRouteTypeToVehicleType(gtfsRouteType?: number): VehicleType | undefined {
  if (typeof gtfsRouteType !== 'number' || !Number.isFinite(gtfsRouteType)) return undefined;
  if (gtfsRouteType === 1 || (gtfsRouteType >= 400 && gtfsRouteType < 500)) return 'metro';
  if (gtfsRouteType === 0 || (gtfsRouteType >= 900 && gtfsRouteType < 1000)) return 'tram';
  if (gtfsRouteType === 2 || (gtfsRouteType >= 100 && gtfsRouteType < 200)) return 'train';
  if (gtfsRouteType === 4 || (gtfsRouteType >= 1000 && gtfsRouteType < 1300)) return 'ship';
  if (gtfsRouteType === 3 || (gtfsRouteType >= 700 && gtfsRouteType < 800)) return 'bus';
  return undefined;
}

export function buildFeedClassifier(
  def: Pick<FeedDefinitionJson, 'operator' | 'defaultType' | 'classification'>,
): NonNullable<TransitFeedConfig['classify']> {
  const cfg = def.classification;
  const stripSuffixRe = cfg?.stripSuffixRegex ? new RegExp(cfg.stripSuffixRegex, 'i') : null;
  const stripPrefixRe = cfg?.stripPrefixRegex ? new RegExp(cfg.stripPrefixRegex, 'i') : null;
  const cleanRouteRe = cfg?.cleanRouteRegex ? new RegExp(cfg.cleanRouteRegex, 'i') : null;
  const routeFromLabelRe = cfg?.routeFromLabelRegex ? new RegExp(cfg.routeFromLabelRegex, 'i') : null;

  const compiledRules = (cfg?.rules ?? []).map((rule) => ({
    ...rule,
    routesUpper: rule.routes ? new Set(rule.routes.map((r) => r.trim().toUpperCase())) : null,
    routeRegexObj: rule.routeRegex ? new RegExp(rule.routeRegex, 'i') : null,
    stripPrefixObj: rule.stripPrefixRegex ? new RegExp(rule.stripPrefixRegex, 'i') : null,
    gtfsTypes: rule.gtfsRouteTypes ? new Set(rule.gtfsRouteTypes) : null,
  }));

  return (rawRouteId: string, rawLabel: string, gtfsRouteType?: number) => {
    let clean = rawRouteId.trim();
    const labelTrimmed = rawLabel.trim();
    if (!clean && routeFromLabelRe && labelTrimmed) {
      const m = routeFromLabelRe.exec(labelTrimmed);
      if (m?.[1]) clean = m[1].trim();
    }
    if (clean && cleanRouteRe && cfg?.cleanRouteReplacement !== undefined) {
      const m = cleanRouteRe.exec(clean);
      if (m) {
        clean = clean.replace(cleanRouteRe, cfg.cleanRouteReplacement).trim();
      }
    }
    if (stripSuffixRe) clean = clean.replace(stripSuffixRe, '').trim();
    if (stripPrefixRe) clean = clean.replace(stripPrefixRe, '').trim();

    const upper = clean.toUpperCase();

    if (cfg?.useRawLabelAsCallsign) {
      const cleanRoute = cfg.fixedCleanRoute
        ? cfg.fixedCleanRoute
        : clean && clean.length <= 6 && !/^\d{4,}$/.test(clean)
          ? clean
          : cfg.firstTokenAsCleanRoute
            ? labelTrimmed.split(/\s+/)[0] || clean || undefined
            : clean || undefined;
      return {
        type: def.defaultType,
        cleanRoute,
        callsign: labelTrimmed || def.operator,
      };
    }

    for (const rule of compiledRules) {
      const matchedRoute =
        (rule.routesUpper && rule.routesUpper.has(upper)) ||
        (rule.routePrefix && upper.startsWith(rule.routePrefix.toUpperCase())) ||
        (rule.routeRegexObj && rule.routeRegexObj.test(clean)) ||
        (rule.gtfsTypes && gtfsRouteType !== undefined && rule.gtfsTypes.has(gtfsRouteType));

      if (!matchedRoute) continue;

      let ruleClean = clean;
      if (rule.stripPrefixObj) {
        ruleClean = ruleClean.replace(rule.stripPrefixObj, '').trim();
      }
      const lineOut = rule.fixedCleanRoute || ruleClean || clean || undefined;
      const prefix = rule.callsignPrefix ? `${rule.callsignPrefix} ` : '';
      const baseTitle = `${prefix}${lineOut || labelTrimmed || def.operator}`.trim();
      const needsLabelSuffix =
        rule.type === 'metro' || rule.type === 'tram'
          ? labelTrimmed && labelTrimmed !== lineOut
            ? ` · ${labelTrimmed}`
            : ''
          : '';
      return {
        type: rule.type,
        cleanRoute: lineOut,
        callsign: `${baseTitle}${needsLabelSuffix}`,
      };
    }

    const mappedFromGtfs = mapGtfsRouteTypeToVehicleType(gtfsRouteType);
    const resolvedType = mappedFromGtfs ?? def.defaultType;
    const outClean = clean || cfg?.fixedFallbackRoute || undefined;
    const prefix =
      resolvedType === 'metro'
        ? 'Metro'
        : resolvedType === 'tram'
          ? 'Tram'
          : cfg?.defaultCallsignPrefix ?? def.operator;

    const callsign = outClean
      ? `${prefix} ${outClean}`
      : labelTrimmed || def.operator;

    return {
      type: resolvedType,
      cleanRoute: outClean,
      callsign,
    };
  };
}

function resolveFeedsDirectory(): string | null {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(__dirname, 'feeds'),
    path.resolve(__dirname, '../../src/config/feeds'),
    path.resolve(process.cwd(), 'src/config/feeds'),
    path.resolve(process.cwd(), 'backend/src/config/feeds'),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) {
      return dir;
    }
  }
  return null;
}

export function loadAllFeedDefinitions(options?: { includeDisabled?: boolean }): FeedDefinitionJson[] {
  const dir = resolveFeedsDirectory();
  if (!dir) return [];

  const includeDisabled =
    options?.includeDisabled ?? process.env.GTFS_ENABLE_ALL_FEEDS === 'true';
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort((a, b) => a.localeCompare(b));

  const defs: FeedDefinitionJson[] = [];
  for (const file of files) {
    try {
      const raw = fs.readFileSync(path.join(dir, file), 'utf8');
      const parsed = JSON.parse(raw) as FeedDefinitionJson;
      if (!parsed.id) continue;
      if (!includeDisabled && parsed.enabled === false) continue;
      defs.push(parsed);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[FeedRegistry] Errore nel parsing di ${file}: ${msg}`);
    }
  }
  return defs;
}

function toTransitFeedConfig(def: FeedDefinitionJson): TransitFeedConfig {
  const headers: Record<string, string> | undefined =
    def.headersPreset === 'busone' || def.headers
      ? {
          ...(def.headersPreset === 'busone' ? BUSONE_HEADERS : {}),
          ...(def.headers ?? {}),
        }
      : undefined;

  return {
    id: def.id,
    operator: def.operator,
    city: def.city,
    country: def.country,
    providerType: def.providerType,
    parser: def.parser,
    url: def.url || def.staticGtfsUrl || '',
    fallbackUrl: def.fallbackUrl,
    staticGtfsUrl: def.staticGtfsUrl,
    tripUpdatesUrl: def.tripUpdatesUrl,
    headers,
    defaultType: def.defaultType,
    coverageBbox: def.coverageBbox,
    agencyByRoutePrefix: def.agencyByRoutePrefix,
    schedule: def.schedule,
    tflLines: def.tflLines,
    classification: def.classification,
    classify: buildFeedClassifier(def),
  };
}

export const ALL_FEED_DEFINITIONS: FeedDefinitionJson[] = loadAllFeedDefinitions();

/** All realtime GTFS-RT transit feeds polled by TransitWorker */
export const DEFAULT_TRANSIT_FEEDS: TransitFeedConfig[] = ALL_FEED_DEFINITIONS
  .filter((d) => d.providerType === 'gtfs-rt' && Boolean(d.url))
  .map(toTransitFeedConfig);

/** Schedule & metro feeds synthesized by ScheduleWorker */
export const SCHEDULE_TRANSIT_FEEDS: TransitFeedConfig[] = ALL_FEED_DEFINITIONS
  .filter((d) => d.providerType === 'gtfs-schedule' && Boolean(d.staticGtfsUrl))
  .map(toTransitFeedConfig);

/** Special API feeds (e.g. TfL London Underground) */
export const TFL_FEED_CONFIGS: TransitFeedConfig[] = ALL_FEED_DEFINITIONS
  .filter((d) => d.providerType === 'tfl-tube')
  .map(toTransitFeedConfig);

/**
 * Resolves the real sub-operator name for consortium feeds (e.g. Consorzio GrandaBus)
 * where GTFS route_id/trip_id carries an `<agency_id>:` prefix.
 */
export function resolveFeedOperator(
  feed: Pick<TransitFeedConfig, 'operator' | 'agencyByRoutePrefix'>,
  rawRouteId?: string,
  tripId?: string,
): string {
  const map = feed.agencyByRoutePrefix;
  if (!map) return feed.operator;
  const route = rawRouteId?.trim() || '';
  const trip = tripId?.trim() || '';
  if (route) {
    for (const [prefix, name] of Object.entries(map)) {
      if (route.startsWith(prefix)) return name;
    }
  }
  if (trip) {
    for (const [prefix, name] of Object.entries(map)) {
      if (trip.startsWith(prefix)) return name;
    }
  }
  return feed.operator;
}

/** Coverage bounding boxes built declaratively from JSON definitions */
export const FEED_COVERAGE_BOXES: Array<{ feedId: string; bbox: BoundingBox }> = ALL_FEED_DEFINITIONS
  .filter((d): d is FeedDefinitionJson & { coverageBbox: BoundingBox } => Boolean(d.coverageBbox))
  .map((d) => ({ feedId: d.id, bbox: d.coverageBbox }));
