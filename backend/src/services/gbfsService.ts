import type {
  GbfsBrandKey,
  GbfsSystemConfig,
  MicromobilityRecord,
  MicromobilityResponse,
  MicromobilityVehicleCategory,
} from '../types.js';
import { haversineDistanceMeters } from '../utils/geo.js';
import { isSafeExternalHttpUrl } from './everydayPoiUtils.js';

export const GBFS_SYSTEMS: GbfsSystemConfig[] = [
  // ── Italia ────────────────────────────────────────────────────────────────
  {
    id: 'bird-rome',
    operator: 'Bird',
    brandKey: 'bird',
    city: 'Roma',
    country: 'IT',
    discoveryUrl: 'https://mds.bird.co/gbfs/v2/public/rome/gbfs.json',
    centerLat: 41.9028,
    centerLon: 12.4964,
    radiusKm: 25,
  },
  {
    id: 'cooltra-turin',
    operator: 'Cooltra',
    brandKey: 'cooltra',
    city: 'Torino',
    country: 'IT',
    discoveryUrl: 'https://maas.zeus.cooltra.com/gbfs/turin/3.0/en/gbfs.json',
    centerLat: 45.0703,
    centerLon: 7.6869,
    radiusKm: 18,
  },
  {
    id: 'milan-bikemi',
    operator: 'BikeMi',
    brandKey: 'bikemi',
    city: 'Milano',
    country: 'IT',
    discoveryUrl: 'https://gbfs.urbansharing.com/bikemi.com/gbfs.json',
    centerLat: 45.4642,
    centerLon: 9.19,
    radiusKm: 18,
  },
  {
    id: 'nextbike-bergamo',
    operator: 'La BiGi (nextbike)',
    brandKey: 'nextbike',
    city: 'Bergamo',
    country: 'IT',
    discoveryUrl: 'https://gbfs.nextbike.net/maps/gbfs/v2/nextbike_ib/gbfs.json',
    centerLat: 45.6983,
    centerLon: 9.6773,
    radiusKm: 16,
  },
  {
    id: 'verona-bike',
    operator: 'Verona Bike',
    brandKey: 'veronabike',
    city: 'Verona',
    country: 'IT',
    discoveryUrl: 'https://gbfs.urbansharing.com/bikeverona.it/gbfs.json',
    centerLat: 45.4384,
    centerLon: 10.9916,
    radiusKm: 15,
  },
  {
    id: 'nextbike-senigallia',
    operator: 'Fa.Mo.Se (nextbike)',
    brandKey: 'nextbike',
    city: 'Senigallia',
    country: 'IT',
    discoveryUrl: 'https://gbfs.nextbike.net/maps/gbfs/v2/nextbike_fa/gbfs.json',
    centerLat: 43.7145,
    centerLon: 13.218,
    radiusKm: 14,
  },
  {
    id: 'zeus-anzio',
    operator: 'Zeus',
    brandKey: 'zeus',
    city: 'Anzio',
    country: 'IT',
    discoveryUrl: 'https://zeus.city/api/v1/mds/gbfs/anzio/gbfs.json',
    centerLat: 41.448,
    centerLon: 12.6285,
    radiusKm: 12,
  },
  {
    id: 'zeus-augusta',
    operator: 'Zeus',
    brandKey: 'zeus',
    city: 'Augusta',
    country: 'IT',
    discoveryUrl: 'https://zeus.city/api/v1/mds/gbfs/augusta/gbfs.json',
    centerLat: 37.2306,
    centerLon: 15.219,
    radiusKm: 12,
  },
  {
    id: 'zeus-mazara',
    operator: 'Zeus',
    brandKey: 'zeus',
    city: 'Mazara del Vallo',
    country: 'IT',
    discoveryUrl: 'https://zeus.city/api/v1/mds/gbfs/mazara/gbfs.json',
    centerLat: 37.651,
    centerLon: 12.591,
    radiusKm: 12,
  },

  // ── Europa (Lime, Dott, Bird, nextbike) ──────────────────────────────────
  {
    id: 'lime-paris',
    operator: 'Lime',
    brandKey: 'lime',
    city: 'Parigi',
    country: 'FR',
    discoveryUrl: 'https://data.lime.bike/api/partners/v2/gbfs/paris/gbfs.json',
    centerLat: 48.8566,
    centerLon: 2.3522,
    radiusKm: 22,
  },
  {
    id: 'dott-paris',
    operator: 'Dott',
    brandKey: 'dott',
    city: 'Parigi',
    country: 'FR',
    discoveryUrl: 'https://gbfs.api.ridedott.com/public/v2/paris/gbfs.json',
    centerLat: 48.8566,
    centerLon: 2.3522,
    radiusKm: 22,
  },
  {
    id: 'dott-brussels',
    operator: 'Dott',
    brandKey: 'dott',
    city: 'Bruxelles',
    country: 'BE',
    discoveryUrl: 'https://gbfs.api.ridedott.com/public/v2/brussels/gbfs.json',
    centerLat: 50.8503,
    centerLon: 4.3517,
    radiusKm: 18,
  },
  {
    id: 'dott-berlin',
    operator: 'Dott',
    brandKey: 'dott',
    city: 'Berlino',
    country: 'DE',
    discoveryUrl: 'https://gbfs.api.ridedott.com/public/v2/berlin/gbfs.json',
    centerLat: 52.52,
    centerLon: 13.405,
    radiusKm: 25,
  },
  {
    id: 'nextbike-berlin',
    operator: 'nextbike',
    brandKey: 'nextbike',
    city: 'Berlino',
    country: 'DE',
    discoveryUrl: 'https://gbfs.nextbike.net/maps/gbfs/v2/nextbike_bn/gbfs.json',
    centerLat: 52.52,
    centerLon: 13.405,
    radiusKm: 25,
  },
  {
    id: 'lime-zurich',
    operator: 'Lime',
    brandKey: 'lime',
    city: 'Zurigo',
    country: 'CH',
    discoveryUrl: 'https://api.mobidata-bw.de/sharing/gbfs/v3/lime_zurich/gbfs',
    centerLat: 47.3769,
    centerLon: 8.5417,
    radiusKm: 18,
  },
  {
    id: 'dott-zurich',
    operator: 'Dott',
    brandKey: 'dott',
    city: 'Zurigo',
    country: 'CH',
    discoveryUrl: 'https://gbfs.api.ridedott.com/public/v2/zurich/gbfs.json',
    centerLat: 47.3769,
    centerLon: 8.5417,
    radiusKm: 18,
  },
  {
    id: 'bird-zurich',
    operator: 'Bird',
    brandKey: 'bird',
    city: 'Zurigo',
    country: 'CH',
    discoveryUrl: 'https://mds.bird.co/gbfs/v2/public/zurich/gbfs.json',
    centerLat: 47.3769,
    centerLon: 8.5417,
    radiusKm: 18,
  },
  {
    id: 'bird-barcelona',
    operator: 'Bird',
    brandKey: 'bird',
    city: 'Barcellona',
    country: 'ES',
    discoveryUrl: 'https://mds.bird.co/gbfs/v2/public/barcelona/gbfs.json',
    centerLat: 41.3874,
    centerLon: 2.1686,
    radiusKm: 18,
  },
  {
    id: 'bird-madrid',
    operator: 'Bird',
    brandKey: 'bird',
    city: 'Madrid',
    country: 'ES',
    discoveryUrl: 'https://mds.bird.co/gbfs/v2/public/madrid/gbfs.json',
    centerLat: 40.4168,
    centerLon: -3.7038,
    radiusKm: 22,
  },
  {
    id: 'bird-milan',
    operator: 'Bird',
    brandKey: 'bird',
    city: 'Milano',
    country: 'IT',
    discoveryUrl: 'https://mds.bird.co/gbfs/v2/public/milan/gbfs.json',
    centerLat: 45.4642,
    centerLon: 9.19,
    radiusKm: 18,
  },
  {
    id: 'bird-florence',
    operator: 'Bird',
    brandKey: 'bird',
    city: 'Firenze',
    country: 'IT',
    discoveryUrl: 'https://mds.bird.co/gbfs/v2/public/florence/gbfs.json',
    centerLat: 43.7696,
    centerLon: 11.2558,
    radiusKm: 15,
  },
  {
    id: 'cooltra-milan',
    operator: 'Cooltra',
    brandKey: 'cooltra',
    city: 'Milano',
    country: 'IT',
    discoveryUrl: 'https://maas.zeus.cooltra.com/gbfs/milan/3.0/en/gbfs.json',
    centerLat: 45.4642,
    centerLon: 9.19,
    radiusKm: 18,
  },
  {
    id: 'cooltra-rome',
    operator: 'Cooltra',
    brandKey: 'cooltra',
    city: 'Roma',
    country: 'IT',
    discoveryUrl: 'https://maas.zeus.cooltra.com/gbfs/rome/3.0/en/gbfs.json',
    centerLat: 41.9028,
    centerLon: 12.4964,
    radiusKm: 22,
  },
  {
    id: 'lime-naples',
    operator: 'Lime',
    brandKey: 'lime',
    city: 'Napoli',
    country: 'IT',
    discoveryUrl: 'https://data.lime.bike/api/partners/v2/gbfs/naples/gbfs.json',
    centerLat: 40.8518,
    centerLon: 14.2681,
    radiusKm: 16,
  },
  {
    id: 'lime-bari',
    operator: 'Lime',
    brandKey: 'lime',
    city: 'Bari',
    country: 'IT',
    discoveryUrl: 'https://data.lime.bike/api/partners/v2/gbfs/bari/gbfs.json',
    centerLat: 41.1171,
    centerLon: 16.8719,
    radiusKm: 15,
  },
  {
    id: 'amicarnapoli',
    operator: 'Amicarnapoli',
    brandKey: 'amicar',
    city: 'Napoli',
    country: 'IT',
    discoveryUrl: 'https://www.amicarnapoli.it/gbfs/gbfs.json',
    centerLat: 40.8518,
    centerLon: 14.2681,
    radiusKm: 20,
  },
];

export interface GbfsVehicleTypeInfo {
  id: string;
  category: MicromobilityVehicleCategory;
  name?: string;
  maxRangeMeters?: number;
}

const CACHE_TTL_MS = 60_000;
const STATIC_CACHE_TTL_MS = 6 * 3600_000;
const STALE_FALLBACK_MAX_MS = 10 * 60_000;
const FETCH_TIMEOUT_MS = 12_000;
const MAX_ITEMS_PER_SYSTEM_CACHE = 12_000;
const MAX_ITEM_BY_ID = 25_000;

function isGbfsTrue(v: unknown): boolean {
  return v === true || v === 1 || v === '1';
}

function isGbfsFalse(v: unknown): boolean {
  return v === false || v === 0 || v === '0';
}

function parseTimestampToIso(val: unknown): string | undefined {
  if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
    // Handle ms vs seconds
    const ms = val > 10_000_000_000 ? val : val * 1000;
    return new Date(ms).toISOString();
  }
  if (typeof val === 'string' && val.trim()) {
    const parsed = Date.parse(val);
    if (Number.isFinite(parsed)) return new Date(parsed).toISOString();
  }
  return undefined;
}

function normalizeFuelPercent(val: unknown): number | null {
  if (val === null || val === undefined) return null;
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0) return null;
  if (n <= 1) return Math.round(n * 100);
  return Math.round(Math.min(100, n));
}

function extractLocalizedText(rawName: unknown): string | undefined {
  if (typeof rawName === 'string' && rawName.trim()) return rawName.trim();
  if (Array.isArray(rawName)) {
    const en = rawName.find((item) => item && typeof item === 'object' && item.language === 'en');
    const it = rawName.find((item) => item && typeof item === 'object' && item.language === 'it');
    const chosen = it ?? en ?? rawName[0];
    if (chosen && typeof chosen.text === 'string' && chosen.text.trim()) {
      return chosen.text.trim();
    }
  }
  return undefined;
}

export function classifyGbfsVehicleCategory(
  formFactor?: string,
  propulsionType?: string,
  typeName?: string,
  brandKey?: GbfsBrandKey,
): MicromobilityVehicleCategory {
  const ff = (formFactor || '').toLowerCase();
  const pt = (propulsionType || '').toLowerCase();
  const tn = (typeName || '').toLowerCase();

  if (ff.includes('car') || tn.includes('auto') || brandKey === 'amicar') return 'car';
  if (ff.includes('moped') || ff === 'scooter_seated') return 'moped';
  if (ff.includes('scooter') || tn.includes('monopattino') || tn.includes('scooter')) return 'scooter';
  if (ff.includes('bicycle') || ff.includes('cargo')) {
    if (pt.includes('electric') || tn.includes('ebike') || tn.includes('e-bike')) return 'ebike';
    return 'bike';
  }
  if (brandKey === 'cooltra' && !ff) return 'moped';
  if (brandKey === 'bikemi' || brandKey === 'veronabike' || brandKey === 'nextbike') return 'bike';
  return 'scooter';
}

export function parseGbfsDiscovery(payload: any): Record<string, string> {
  const result: Record<string, string> = {};
  const data = payload?.data;
  if (!data || typeof data !== 'object') return result;

  let feeds: any[] | undefined;
  if (Array.isArray(data.feeds)) {
    // GBFS v3.0
    feeds = data.feeds;
  } else {
    // GBFS v2.x: data.<lang>.feeds
    const langCandidate = data.en ?? data.it ?? Object.values(data).find((v: any) => v && Array.isArray(v.feeds));
    if (langCandidate && Array.isArray((langCandidate as any).feeds)) {
      feeds = (langCandidate as any).feeds;
    }
  }

  if (!feeds) return result;
  for (const feed of feeds) {
    if (feed && typeof feed.name === 'string' && typeof feed.url === 'string') {
      result[feed.name] = feed.url;
    }
  }
  return result;
}

export function parseGbfsVehicleTypes(
  payload: any,
  brandKey?: GbfsBrandKey,
): Map<string, GbfsVehicleTypeInfo> {
  const map = new Map<string, GbfsVehicleTypeInfo>();
  const list = payload?.data?.vehicle_types;
  if (!Array.isArray(list)) return map;

  for (const raw of list) {
    if (!raw || typeof raw.vehicle_type_id !== 'string') continue;
    const name = extractLocalizedText(raw.name);
    const maxRangeMeters =
      typeof raw.max_range_meters === 'number' && Number.isFinite(raw.max_range_meters)
        ? Math.round(raw.max_range_meters)
        : undefined;
    map.set(raw.vehicle_type_id, {
      id: raw.vehicle_type_id,
      category: classifyGbfsVehicleCategory(raw.form_factor, raw.propulsion_type, name, brandKey),
      name,
      maxRangeMeters,
    });
  }
  return map;
}

export function parseGbfsFreeVehicles(
  system: GbfsSystemConfig,
  payload: any,
  vehicleTypes?: Map<string, GbfsVehicleTypeInfo>,
): MicromobilityRecord[] {
  // GBFS v2 uses data.bikes; GBFS v3 uses data.vehicles
  const list = Array.isArray(payload?.data?.vehicles)
    ? payload.data.vehicles
    : Array.isArray(payload?.data?.bikes)
      ? payload.data.bikes
      : null;
  if (!list) return [];

  const feedUpdatedIso = parseTimestampToIso(payload?.last_updated);
  const items: MicromobilityRecord[] = [];

  for (const raw of list) {
    if (!raw || isGbfsTrue(raw.is_disabled) || isGbfsTrue(raw.is_reserved)) continue;
    const lat = Number(raw.lat);
    const lon = Number(raw.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || (lat === 0 && lon === 0)) continue;

    const rawId = raw.vehicle_id ?? raw.bike_id;
    if (!rawId) continue;

    const vt =
      typeof raw.vehicle_type_id === 'string' && vehicleTypes
        ? vehicleTypes.get(raw.vehicle_type_id)
        : undefined;
    const rawLegacyType = typeof raw.vehicle_type === 'string' ? raw.vehicle_type : undefined;
    const category =
      vt?.category ??
      classifyGbfsVehicleCategory(rawLegacyType, undefined, rawLegacyType, system.brandKey);

    const batteryPct = normalizeFuelPercent(raw.current_fuel_percent);
    const rangeRaw = Number(raw.current_range_meters);
    const rangeMeters = Number.isFinite(rangeRaw) && rangeRaw > 0 ? Math.round(rangeRaw) : null;

    const rentalUrl =
      raw.rental_uris?.web ||
      raw.rental_uris?.android ||
      raw.rental_uris?.ios ||
      undefined;

    items.push({
      id: `${system.id}::v::${String(rawId)}`,
      systemId: system.id,
      operator: system.operator,
      brandKey: system.brandKey,
      city: system.city,
      category,
      name: vt?.name,
      lat,
      lon,
      batteryPct,
      rangeMeters,
      freeBikes: null,
      freeDocks: null,
      capacity: null,
      rentalUrl: typeof rentalUrl === 'string' ? rentalUrl : undefined,
      updatedAt: parseTimestampToIso(raw.last_reported) ?? feedUpdatedIso,
    });

    if (items.length >= MAX_ITEMS_PER_SYSTEM_CACHE) break;
  }

  return items;
}

export function parseGbfsStations(
  system: GbfsSystemConfig,
  infoPayload: any,
  statusPayload: any,
): MicromobilityRecord[] {
  const infos = infoPayload?.data?.stations;
  const statuses = statusPayload?.data?.stations;
  if (!Array.isArray(infos) || !Array.isArray(statuses)) return [];

  const statusById = new Map<string, any>();
  for (const st of statuses) {
    if (st && st.station_id !== undefined) {
      statusById.set(String(st.station_id), st);
    }
  }

  const feedUpdatedIso = parseTimestampToIso(statusPayload?.last_updated ?? infoPayload?.last_updated);
  const items: MicromobilityRecord[] = [];

  for (const info of infos) {
    if (!info || info.station_id === undefined) continue;
    const lat = Number(info.lat);
    const lon = Number(info.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || (lat === 0 && lon === 0)) continue;

    const st = statusById.get(String(info.station_id));
    if (!st) continue;
    if (isGbfsFalse(st.is_installed)) continue;

    const rawBikes = st.num_bikes_available ?? st.num_vehicles_available;
    const rawDocks = st.num_docks_available;
    const freeBikes = Number.isFinite(Number(rawBikes)) ? Math.max(0, Math.round(Number(rawBikes))) : null;
    const freeDocks = Number.isFinite(Number(rawDocks)) ? Math.max(0, Math.round(Number(rawDocks))) : null;
    const rawCap = Number(info.capacity);
    const capacity = Number.isFinite(rawCap) && rawCap > 0
      ? Math.round(rawCap)
      : freeBikes !== null && freeDocks !== null
        ? freeBikes + freeDocks
        : null;

    const name = extractLocalizedText(info.name) ?? `Stazione ${info.station_id}`;
    const rentalUrl =
      info.rental_uris?.web ||
      info.rental_uris?.android ||
      info.rental_uris?.ios ||
      undefined;

    items.push({
      id: `${system.id}::s::${String(info.station_id)}`,
      systemId: system.id,
      operator: system.operator,
      brandKey: system.brandKey,
      city: system.city,
      category: 'station',
      name,
      lat,
      lon,
      batteryPct: null,
      rangeMeters: null,
      freeBikes,
      freeDocks,
      capacity,
      isRenting: !isGbfsFalse(st.is_renting),
      rentalUrl: typeof rentalUrl === 'string' ? rentalUrl : undefined,
      updatedAt: parseTimestampToIso(st.last_reported) ?? feedUpdatedIso,
    });
  }

  return items;
}

function systemIntersectsBbox(
  system: GbfsSystemConfig,
  bbox: { minLat: number; maxLat: number; minLon: number; maxLon: number },
): boolean {
  const latPad = system.radiusKm / 111;
  const cosLat = Math.max(0.2, Math.cos((system.centerLat * Math.PI) / 180));
  const lonPad = system.radiusKm / (111 * cosLat);

  return (
    system.centerLat + latPad >= bbox.minLat &&
    system.centerLat - latPad <= bbox.maxLat &&
    system.centerLon + lonPad >= bbox.minLon &&
    system.centerLon - lonPad <= bbox.maxLon
  );
}

interface SystemCacheEntry {
  items: MicromobilityRecord[];
  fetchedAtMs: number;
}

export class GbfsService {
  private readonly systems: GbfsSystemConfig[];
  private readonly cache = new Map<string, SystemCacheEntry>();
  private readonly staticCache = new Map<
    string,
    {
      feeds: Record<string, string>;
      vehicleTypes?: Map<string, GbfsVehicleTypeInfo>;
      stationInfo?: any;
      fetchedAtMs: number;
    }
  >();
  private readonly inFlight = new Map<string, Promise<MicromobilityRecord[]>>();
  private readonly itemById = new Map<string, MicromobilityRecord>();

  constructor(systems: GbfsSystemConfig[] = GBFS_SYSTEMS) {
    this.systems = systems;
  }

  getItemById(id: string): MicromobilityRecord | undefined {
    return this.itemById.get(id);
  }

  searchItems(query: string, lat?: number, lon?: number, limit = 6): MicromobilityRecord[] {
    const q = query.trim().toLowerCase();
    if (q.length < 2) return [];
    const tokens = q.split(/\s+/).filter(Boolean);
    const hits: Array<{ item: MicromobilityRecord; score: number }> = [];
    for (const item of this.itemById.values()) {
      const hay = `${item.operator} ${item.city} ${item.name || ''} ${item.category}`.toLowerCase();
      if (!tokens.every((t) => hay.includes(t))) continue;
      let score = item.operator.toLowerCase().includes(tokens[0]) ? 40 : 20;
      if (item.category === 'station' && (item.freeBikes ?? 0) > 0) score += 10;
      if (lat !== undefined && lon !== undefined) {
        const dKm = haversineDistanceMeters(lat, lon, item.lat, item.lon) / 1000;
        score -= Math.min(20, dKm * 0.5);
      }
      hits.push({ item, score });
    }
    hits.sort((a, b) => b.score - a.score);
    return hits.slice(0, limit).map((h) => h.item);
  }

  private async fetchJson(url: string): Promise<any> {
    if (!isSafeExternalHttpUrl(url)) {
      throw new Error(`Blocked unsafe external URL: ${url}`);
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await fetch(url, {
        signal: controller.signal,
        headers: {
          Accept: 'application/json',
          'User-Agent': 'LiveTracking/1.0 (+gbfs)',
        },
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} from ${url}`);
      }
      return await res.json();
    } finally {
      clearTimeout(timer);
    }
  }

  private async loadSystem(system: GbfsSystemConfig): Promise<MicromobilityRecord[]> {
    const now = Date.now();
    const cached = this.cache.get(system.id);
    if (cached && now - cached.fetchedAtMs < CACHE_TTL_MS) {
      return cached.items;
    }

    const pending = this.inFlight.get(system.id);
    if (pending) return pending;

    const promise = (async () => {
      try {
        let staticEntry = this.staticCache.get(system.id);
        if (!staticEntry || now - staticEntry.fetchedAtMs >= STATIC_CACHE_TTL_MS) {
          const discovery = await this.fetchJson(system.discoveryUrl);
          const feeds = parseGbfsDiscovery(discovery);
          const vehicleTypesUrl = feeds.vehicle_types;
          const stationInfoUrl = feeds.station_information;
          const stationStatusUrl = feeds.station_status;
          const [vtRes, stInfoRes] = await Promise.all([
            vehicleTypesUrl ? this.fetchJson(vehicleTypesUrl).catch(() => null) : Promise.resolve(null),
            stationInfoUrl && stationStatusUrl
              ? this.fetchJson(stationInfoUrl).catch(() => null)
              : Promise.resolve(null),
          ]);
          const vehicleTypes = vtRes ? parseGbfsVehicleTypes(vtRes, system.brandKey) : undefined;
          staticEntry = {
            feeds,
            vehicleTypes,
            stationInfo: stInfoRes,
            fetchedAtMs: Date.now(),
          };
          this.staticCache.set(system.id, staticEntry);
        }

        const feeds = staticEntry.feeds;
        const freeVehiclesUrl = feeds.vehicle_status ?? feeds.free_bike_status;
        const stationStatusUrl = feeds.station_status;

        const [freeRes, stStatusRes] = await Promise.all([
          freeVehiclesUrl ? this.fetchJson(freeVehiclesUrl).catch(() => null) : Promise.resolve(null),
          staticEntry.stationInfo && stationStatusUrl
            ? this.fetchJson(stationStatusUrl).catch(() => null)
            : Promise.resolve(null),
        ]);

        const vehicleTypes = staticEntry.vehicleTypes;
        const freeItems = freeRes ? parseGbfsFreeVehicles(system, freeRes, vehicleTypes) : [];
        const stationItems =
          staticEntry.stationInfo && stStatusRes
            ? parseGbfsStations(system, staticEntry.stationInfo, stStatusRes)
            : [];

        const combined = [...stationItems, ...freeItems];
        // Refresh cache and lookup index only if upstream returned usable structure
        if (freeRes || (staticEntry.stationInfo && stStatusRes)) {
          const nextIds = new Set<string>();
          for (const rec of combined) {
            nextIds.add(rec.id);
          }
          if (cached) {
            for (const prev of cached.items) {
              if (!nextIds.has(prev.id)) {
                this.itemById.delete(prev.id);
              }
            }
          }
          this.cache.set(system.id, { items: combined, fetchedAtMs: Date.now() });
          for (const rec of combined) {
            this.itemById.delete(rec.id);
            this.itemById.set(rec.id, rec);
          }
          while (this.itemById.size > MAX_ITEM_BY_ID) {
            const oldestKey = this.itemById.keys().next().value;
            if (oldestKey === undefined) break;
            this.itemById.delete(oldestKey);
          }
          return combined;
        }
        return cached && now - cached.fetchedAtMs < STALE_FALLBACK_MAX_MS ? cached.items : [];
      } catch {
        return cached && now - cached.fetchedAtMs < STALE_FALLBACK_MAX_MS ? cached.items : [];
      } finally {
        this.inFlight.delete(system.id);
      }
    })();

    this.inFlight.set(system.id, promise);
    return promise;
  }

  /**
   * Pre-seed items in unit tests without hitting live network feeds.
   */
  seedForTest(systemId: string, items: MicromobilityRecord[]): void {
    const prev = this.cache.get(systemId);
    if (prev) {
      const nextIds = new Set(items.map((item) => item.id));
      for (const oldItem of prev.items) {
        if (!nextIds.has(oldItem.id)) {
          this.itemById.delete(oldItem.id);
        }
      }
    }
    this.cache.set(systemId, { items, fetchedAtMs: Date.now() });
    for (const item of items) {
      this.itemById.delete(item.id);
      this.itemById.set(item.id, item);
    }
    while (this.itemById.size > MAX_ITEM_BY_ID) {
      const oldestKey = this.itemById.keys().next().value;
      if (oldestKey === undefined) break;
      this.itemById.delete(oldestKey);
    }
  }

  async getMicromobilityInBounds(
    bbox: { minLat: number; maxLat: number; minLon: number; maxLon: number },
    max = 220,
  ): Promise<MicromobilityResponse> {
    if (bbox.maxLat - bbox.minLat > 2.0 || bbox.maxLon - bbox.minLon > 2.5) {
      return { total: 0, systems: [], items: [] };
    }
    const intersecting = this.systems.filter((sys) => systemIntersectsBbox(sys, bbox));
    if (intersecting.length === 0) {
      return { total: 0, systems: [], items: [] };
    }

    const perSystemResults = await Promise.all(
      intersecting.map(async (sys) => {
        const all = await this.loadSystem(sys);
        const inside = all.filter(
          (item) =>
            item.lat >= bbox.minLat &&
            item.lat <= bbox.maxLat &&
            item.lon >= bbox.minLon &&
            item.lon <= bbox.maxLon,
        );
        return { sys, inside };
      }),
    );

    const centerLat = (bbox.minLat + bbox.maxLat) / 2;
    const centerLon = (bbox.minLon + bbox.maxLon) / 2;

    const buckets = perSystemResults
      .filter((entry) => entry.inside.length > 0)
      .map((entry) => {
        const sorted = [...entry.inside].sort((a, b) => {
          // Prefer docked stations that actually have bikes available above empty docks / free vehicles
          const aActiveStation = a.category === 'station' && (a.freeBikes ?? 0) > 0;
          const bActiveStation = b.category === 'station' && (b.freeBikes ?? 0) > 0;
          if (aActiveStation && !bActiveStation) return -1;
          if (bActiveStation && !aActiveStation) return 1;
          // Push empty 0-bike stations below rentables
          const aEmptyStation = a.category === 'station' && a.freeBikes === 0;
          const bEmptyStation = b.category === 'station' && b.freeBikes === 0;
          if (aEmptyStation !== bEmptyStation) return aEmptyStation ? 1 : -1;
          const da = (a.lat - centerLat) ** 2 + (a.lon - centerLon) ** 2;
          const db = (b.lat - centerLat) ** 2 + (b.lon - centerLon) ** 2;
          return da - db;
        });
        return { sys: entry.sys, sorted, cursor: 0 };
      });

    const total = buckets.reduce((acc, b) => acc + b.sorted.length, 0);
    const systemsSummary = buckets.map((b) => ({
      id: b.sys.id,
      operator: b.sys.operator,
      brandKey: b.sys.brandKey,
      city: b.sys.city,
      count: b.sorted.length,
    }));

    // Round-robin across operators so every operator inside the viewport is fairly sampled
    const cap = Math.max(10, Math.min(400, max));
    const sampled: MicromobilityRecord[] = [];
    while (sampled.length < cap) {
      let advanced = false;
      for (const bucket of buckets) {
        if (bucket.cursor < bucket.sorted.length) {
          sampled.push(bucket.sorted[bucket.cursor++]);
          advanced = true;
          if (sampled.length >= cap) break;
        }
      }
      if (!advanced) break;
    }

    return {
      total,
      systems: systemsSummary,
      items: sampled,
    };
  }
}
