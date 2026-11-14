import type { ShipInfo, VehicleRecord, VehicleRouteDetails } from '../types.js';

const USER_AGENT = 'GlobalTransit3D/1.0 (+https://github.com/global-transit-3d)';
const CACHE_TTL_MS = 30 * 60 * 1000;
const MAX_CACHE_ENTRIES = 400;
const EARTH_RADIUS_M = 6_371_000;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

interface CachedShipData {
  value: ShipInfo;
  expiresAt: number;
}

interface CommonsPage {
  title?: string;
  imageinfo?: Array<{
    url?: string;
    thumburl?: string;
    descriptionurl?: string;
    mime?: string;
    extmetadata?: {
      Artist?: { value?: string };
      Attribution?: { value?: string };
    };
  }>;
}

function setBoundedLru<K, V>(map: Map<K, V>, key: K, value: V, maxSize: number): void {
  if (map.has(key)) {
    map.delete(key);
  } else if (map.size >= maxSize) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, value);
}

function stripHtmlTags(raw?: string): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
  return cleaned.length > 0 ? cleaned.slice(0, 64) : undefined;
}

function projectForwardPoint(
  latDeg: number,
  lonDeg: number,
  headingDeg: number,
  distanceMeters: number,
): [number, number] {
  const angularDist = distanceMeters / EARTH_RADIUS_M;
  const lat1 = latDeg * DEG_TO_RAD;
  const lon1 = lonDeg * DEG_TO_RAD;
  const brng = headingDeg * DEG_TO_RAD;

  const lat2 = Math.asin(
    Math.sin(lat1) * Math.cos(angularDist) +
      Math.cos(lat1) * Math.sin(angularDist) * Math.cos(brng),
  );
  const lon2 =
    lon1 +
    Math.atan2(
      Math.sin(brng) * Math.sin(angularDist) * Math.cos(lat1),
      Math.cos(angularDist) - Math.sin(lat1) * Math.sin(lat2),
    );

  let wLon = (((lon2 * RAD_TO_DEG + 180) % 360) + 360) % 360 - 180;
  if (wLon === -180 && lon2 > 0) wLon = 180;
  return [lat2 * RAD_TO_DEG, wLon];
}

export function classifyAisShipType(code?: number): string | undefined {
  if (typeof code !== 'number' || !Number.isFinite(code)) return undefined;
  if (code >= 60 && code <= 69) return 'Nave Passeggeri / Traghetto';
  if (code >= 70 && code <= 79) return 'Nave Cargo / Portacontainer';
  if (code >= 80 && code <= 89) return 'Petroliera / Chimichiera';
  if (code === 30) return 'Peschereccio';
  if (code === 31 || code === 32 || code === 52) return 'Rimorchiatore';
  if (code === 36) return 'Barca a Vela';
  if (code === 37) return 'Yacht / Diporto';
  if (code === 40 || (code >= 41 && code <= 49)) return 'Aliscafo / Mezzo Veloce';
  if (code >= 50 && code <= 59) return 'Unità Speciale / Servizio';
  return undefined;
}

function normalizeShipTitle(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function isMeaningfulShipName(name?: string): boolean {
  if (!name) return false;
  const trimmed = name.trim();
  if (trimmed.length < 3) return false;
  if (/^(mmsi\s*\d+|\d+|vessel|ship|unknown|n\/a|tbd)$/i.test(trimmed)) return false;
  return true;
}

export class ShipEnrichmentService {
  private readonly cache = new Map<string, CachedShipData>();
  private readonly inFlight = new Map<string, Promise<ShipInfo>>();
  private readonly enabled: boolean;

  constructor(options?: { enabled?: boolean }) {
    this.enabled = options?.enabled ?? true;
  }

  async buildEnrichedShipRoute(
    vehicle: VehicleRecord,
    trail: Array<[number, number]>,
  ): Promise<VehicleRouteDetails> {
    const projectedPath: Array<[number, number]> =
      vehicle.speed > 0.5
        ? [
            [vehicle.lat, vehicle.lon],
            projectForwardPoint(vehicle.lat, vehicle.lon, vehicle.heading, 4_000),
            projectForwardPoint(vehicle.lat, vehicle.lon, vehicle.heading, 8_000),
          ]
        : [];

    const mmsi =
      vehicle.meta?.mmsi ||
      (vehicle.id.startsWith('ship:') ? vehicle.id.slice(5) : undefined);

    const cacheKey = mmsi ? `mmsi:${mmsi}` : `name:${vehicle.callsign}`;
    const shipInfo = this.enabled
      ? await this.lookupShipDetails(cacheKey, mmsi, vehicle.callsign, vehicle.meta?.destination, vehicle.meta?.operator)
      : {
          mmsi,
          destination: vehicle.meta?.destination,
          operator: vehicle.meta?.operator,
        };

    const dest = shipInfo.destination || vehicle.meta?.destination;

    return {
      vehicleId: vehicle.id,
      routeShortName: vehicle.meta?.routeId,
      destination: dest || (vehicle.meta?.origin ? `Origine: ${vehicle.meta.origin}` : undefined),
      previousStops: [],
      upcomingStops: [],
      allStops: [],
      shape: [],
      trail,
      projectedPath,
      shipInfo,
      source: 'trail',
    };
  }

  async enrichExistingRoute(
    vehicle: VehicleRecord,
    details: VehicleRouteDetails,
  ): Promise<VehicleRouteDetails> {
    if (vehicle.type !== 'ship' || details.shipInfo || !this.enabled) return details;
    const isVeniceVaporetto =
      vehicle.id.startsWith('venezia-vaporetti:') || /vaporetto/i.test(vehicle.callsign);
    const cacheKey = isVeniceVaporetto
      ? 'vaporetto:actv'
      : `name:${vehicle.meta?.mmsi || vehicle.callsign}`;
    const queryName = isVeniceVaporetto ? 'Vaporetto ACTV Venezia' : vehicle.callsign;
    const shipInfo = await this.lookupShipDetails(
      cacheKey,
      vehicle.meta?.mmsi,
      queryName,
      details.destination,
      vehicle.meta?.operator,
    );
    return {
      ...details,
      shipInfo,
    };
  }

  private async lookupShipDetails(
    cacheKey: string,
    mmsi?: string,
    shipName?: string,
    destination?: string,
    operator?: string,
  ): Promise<ShipInfo> {
    const now = Date.now();
    const cached = this.cache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      return cached.value;
    }

    const pending = this.inFlight.get(cacheKey);
    if (pending) return pending;

    const promise = (async () => {
      try {
        const info: ShipInfo = {
          mmsi,
          destination,
          operator,
        };

        let resolvedName = shipName;

        // 1. Query OpenWaters vessel metadata for numeric AIS MMSI
        if (mmsi && /^\d{7,10}$/.test(mmsi)) {
          const owRes = await this.fetchJson(
            `https://ais.openwaters.io/v1/vessels/${encodeURIComponent(mmsi)}`,
          );
          const props = (owRes as { properties?: Record<string, unknown> } | null)?.properties;
          if (props && typeof props === 'object') {
            if (typeof props.name === 'string' && isMeaningfulShipName(props.name)) {
              resolvedName = props.name.trim();
            }
            if (typeof props.imo === 'number' && props.imo > 0) info.imo = props.imo;
            if (typeof props.callsign === 'string' && props.callsign.trim()) {
              info.callsign = props.callsign.trim();
            }
            if (typeof props.destination === 'string' && props.destination.trim()) {
              info.destination = props.destination.trim();
            }
            if (typeof props.eta === 'string' && props.eta.trim()) {
              info.eta = props.eta.trim();
            }
            if (typeof props.flag === 'string' && props.flag.trim()) {
              info.flag = props.flag.trim();
            }
            if (typeof props.length === 'number' && props.length > 0) {
              info.lengthM = Math.round(props.length);
            }
            if (typeof props.beam === 'number' && props.beam > 0) {
              info.beamM = Math.round(props.beam);
            }
            if (typeof props.draught === 'number' && props.draught > 0) {
              info.draughtM = Math.round(props.draught * 10) / 10;
            }
            if (typeof props.type === 'number') {
              info.shipTypeName = classifyAisShipType(props.type);
            }
          }
        }

        // 2. Search Wikimedia Commons for verified vessel photo (IMO first, then exact ship name)
        const queries: Array<{ search: string; verifyToken: string }> = [];
        if (info.imo) {
          queries.push({ search: `"IMO ${info.imo}"`, verifyToken: String(info.imo) });
        }
        if (isMeaningfulShipName(resolvedName)) {
          const clean = resolvedName!.trim();
          const normTokens = normalizeShipTitle(clean)
            .split(' ')
            .filter((t) => t.length >= 3);
          if (normTokens.length > 0) {
            queries.push({
              search: `"${clean}" (ship OR vessel OR ferry OR tanker OR boat OR vaporetto)`,
              verifyToken: normTokens[0],
            });
          }
        }

        for (const q of queries) {
          const photos = await this.searchWikimediaPhotos(q.search, resolvedName, q.verifyToken);
          if (photos.length > 0) {
            info.photos = photos.map((p) => ({
              url: p.photoUrl,
              thumbUrl: p.photoThumbUrl,
              author: p.photoAuthor,
              link: p.photoLink,
            }));
            info.photoUrl = photos[0].photoUrl;
            info.photoThumbUrl = photos[0].photoThumbUrl;
            info.photoAuthor = photos[0].photoAuthor;
            info.photoLink = photos[0].photoLink;
            break;
          }
        }

        setBoundedLru(
          this.cache,
          cacheKey,
          { value: info, expiresAt: Date.now() + CACHE_TTL_MS },
          MAX_CACHE_ENTRIES,
        );
        return info;
      } finally {
        this.inFlight.delete(cacheKey);
      }
    })();

    this.inFlight.set(cacheKey, promise);
    return promise;
  }

  private async searchWikimediaPhotos(
    query: string,
    shipName: string | undefined,
    verifyToken: string,
  ): Promise<
    Array<{
      photoUrl: string;
      photoThumbUrl: string;
      photoAuthor?: string;
      photoLink?: string;
    }>
  > {
    const url =
      'https://commons.wikimedia.org/w/api.php?' +
      new URLSearchParams({
        action: 'query',
        generator: 'search',
        gsrsearch: query,
        gsrnamespace: '6',
        gsrlimit: '6',
        prop: 'imageinfo',
        iiprop: 'url|mime|extmetadata',
        iiurlwidth: '720',
        format: 'json',
      }).toString();

    const json = await this.fetchJson(url);
    const pagesMap = (json as { query?: { pages?: Record<string, CommonsPage> } } | null)?.query
      ?.pages;
    if (!pagesMap) return [];

    const expectedWords = shipName
      ? normalizeShipTitle(shipName)
          .split(' ')
          .filter((w) => w.length >= 3 && !['actv', 'venezia'].includes(w))
      : [];

    const results: Array<{
      photoUrl: string;
      photoThumbUrl: string;
      photoAuthor?: string;
      photoLink?: string;
    }> = [];

    for (const page of Object.values(pagesMap)) {
      const info = page.imageinfo?.[0];
      const mime = info?.mime || '';
      if (!mime.startsWith('image/') || mime.includes('svg')) continue;
      const thumbUrl = info?.thumburl || info?.url;
      if (!thumbUrl) continue;

      const normTitle = normalizeShipTitle(page.title || '');
      const hasVerifyToken = normTitle.includes(verifyToken.toLowerCase());
      const wordHits =
        expectedWords.length === 0
          ? 1
          : expectedWords.filter((w) => normTitle.includes(w)).length;
      if (!hasVerifyToken && wordHits < Math.min(2, expectedWords.length)) {
        continue;
      }

      if (!results.some((r) => r.photoUrl === thumbUrl)) {
        results.push({
          photoUrl: thumbUrl,
          photoThumbUrl: info?.thumburl || thumbUrl,
          photoAuthor:
            stripHtmlTags(info?.extmetadata?.Artist?.value) ||
            stripHtmlTags(info?.extmetadata?.Attribution?.value),
          photoLink: info?.descriptionurl,
        });
      }
      if (results.length >= 5) break;
    }

    return results;
  }

  private async fetchJson(url: string): Promise<unknown> {
    try {
      const res = await fetch(url, {
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(4_500),
      });
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    }
  }
}
