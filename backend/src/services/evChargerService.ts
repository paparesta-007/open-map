import type { BoundingBox, EverydayPoiRecord } from '../types.js';
import {
  boundsToGridCells,
  dedupePois,
  extractOverpassCoords,
  fetchNominatimAmenityElements,
  fetchOverpassElements,
  fetchPhotonOsmTagFeatures,
  filterItemsInBounds,
  GridCellCache,
  isOverpassInCooldown,
  withTimeout,
} from './everydayPoiUtils.js';

interface OpenDataHubStationRaw {
  scode?: string;
  sname?: string;
  sorigin?: string;
  sactive?: boolean;
  savailable?: boolean;
  scoordinate?: { x?: number; y?: number };
  smetadata?: {
    city?: string;
    state?: string;
    address?: string;
    capacity?: number;
    provider?: string;
  };
}

const ODH_EV_URL =
  'https://mobility.api.opendatahub.com/v2/flat,node/EChargingStation?limit=2500';
const ODH_CACHE_TTL_MS = 180_000;
const OSM_EV_CELL_TTL_MS = 12 * 3_600_000;

/**
 * Maps an OSM Overpass charging_station node/way into an EverydayPoiRecord.
 */
export function mapOsmEvToPoi(
  id: string,
  lat: number,
  lon: number,
  tags: Record<string, string> = {},
): EverydayPoiRecord {
  const operator = tags.operator || tags.brand || tags.network || 'Colonnina EV';
  const name = tags.name && tags.name !== operator ? tags.name : operator;
  const capacity = tags.capacity ? Number.parseInt(tags.capacity, 10) : null;
  const maxPower =
    tags['socket:type2_combo:output'] ||
    tags['socket:chademo:output'] ||
    tags['socket:type2:output'] ||
    tags.output ||
    '';
  const badgeParts: string[] = [];
  if (maxPower) badgeParts.push(maxPower.replace(/\s+/g, ''));
  if (capacity && Number.isFinite(capacity)) badgeParts.push(`${capacity}p`);

  const sockets: string[] = [];
  if (tags['socket:type2_combo']) sockets.push(`CCS (${tags['socket:type2_combo']})`);
  if (tags['socket:type2']) sockets.push(`Type2 (${tags['socket:type2']})`);
  if (tags['socket:chademo']) sockets.push(`CHAdeMO (${tags['socket:chademo']})`);

  const addr = [tags['addr:street'], tags['addr:housenumber'], tags['addr:city']]
    .filter(Boolean)
    .join(' ');

  return {
    id,
    layer: 'ev',
    category: 'ev',
    title: name,
    subtitle: sockets.join(' • ') || operator,
    lat,
    lon,
    source: 'OpenStreetMap (ODbL)',
    status: 'neutral',
    badge: badgeParts.join(' · ') || 'EV',
    address: addr || undefined,
    openingHours: tags.opening_hours || undefined,
    metrics: {
      operator,
      capacity: Number.isFinite(capacity) ? capacity : null,
      power: maxPower || null,
      fee: tags.fee || null,
      authentication: tags.authentication || null,
    },
  };
}

/**
 * Provides live EV charging status via Open Data Hub plus grid-cached OSM Overpass + fast Photon fallback (zero API keys).
 */
export class EvChargerService {
  private odhCache: EverydayPoiRecord[] = [];
  private odhFetchedAt = 0;
  private odhRefreshPromise: Promise<EverydayPoiRecord[]> | null = null;
  private readonly osmCellCache = new GridCellCache<EverydayPoiRecord>(OSM_EV_CELL_TTL_MS, 200);
  private readonly photonCellCache = new GridCellCache<EverydayPoiRecord>(30 * 60_000, 120);

  private async ensureOdhLoaded(): Promise<EverydayPoiRecord[]> {
    if (Date.now() - this.odhFetchedAt < ODH_CACHE_TTL_MS && this.odhCache.length > 0) {
      return this.odhCache;
    }
    if (this.odhRefreshPromise) return this.odhRefreshPromise;

    this.odhRefreshPromise = (async () => {
      try {
        const res = await fetch(ODH_EV_URL, { signal: AbortSignal.timeout(6000) });
        if (!res.ok) return this.odhCache;
        const json = (await res.json()) as { data?: OpenDataHubStationRaw[] };
        const rows = Array.isArray(json.data) ? json.data : [];
        const mapped: EverydayPoiRecord[] = [];
        for (const row of rows) {
          const lat = row.scoordinate?.y;
          const lon = row.scoordinate?.x;
          if (typeof lat !== 'number' || typeof lon !== 'number') continue;
          const available = row.savailable === true;
          const active = row.sactive === true || row.smetadata?.state === 'ACTIVE';
          const provider = row.smetadata?.provider || row.sorigin || 'Open Data Hub';
          const address =
            row.smetadata?.address && row.smetadata.address !== '--' ? row.smetadata.address : undefined;
          const city = row.smetadata?.city && row.smetadata.city !== '--' ? row.smetadata.city : undefined;
          mapped.push({
            id: `ev:odh:${row.scode || `${lat.toFixed(5)}:${lon.toFixed(5)}`}`,
            layer: 'ev',
            category: 'ev',
            title: row.sname || `Colonnina ${provider}`,
            subtitle: `${provider}${city ? ` · ${city}` : ''}`,
            lat,
            lon,
            source: 'Open Data Hub (Live)',
            status: !active ? 'warn' : available ? 'ok' : 'critical',
            badge: !active ? 'Off' : available ? 'Libera' : 'Occupata',
            address: [address, city].filter(Boolean).join(', ') || undefined,
            metrics: {
              liveAvailable: available,
              active,
              capacity: row.smetadata?.capacity ?? null,
              provider,
            },
          });
        }
        this.odhCache = mapped;
        this.odhFetchedAt = Date.now();
      } catch {
        // Keep stale cache
      } finally {
        this.odhRefreshPromise = null;
      }
      return this.odhCache;
    })();

    return this.odhRefreshPromise;
  }

  private async loadPhotonEv(centerLat: number, centerLon: number): Promise<EverydayPoiRecord[]> {
    const key = `ev-ph:${Math.round(centerLat * 5)}:${Math.round(centerLon * 5)}`;
    return this.photonCellCache.getOrLoad(key, async () => {
      const features = await fetchPhotonOsmTagFeatures(
        ['charging', 'colonnina'],
        'amenity:charging_station',
        centerLat,
        centerLon,
        45,
      );
      const out: EverydayPoiRecord[] = [];
      for (const f of features) {
        const coords = f.geometry?.coordinates;
        if (!coords || coords.length < 2) continue;
        const [lon, lat] = coords;
        const p = f.properties ?? {};
        const addr = [p.street, p.housenumber, p.city].filter(Boolean).join(' ');
        out.push({
          id: `ev:osm:${p.osm_type === 'W' ? 'way' : 'node'}:${p.osm_id ?? `${lat.toFixed(5)}:${lon.toFixed(5)}`}`,
          layer: 'ev',
          category: 'ev',
          title: p.name || 'Colonnina EV',
          subtitle: p.city || 'Ricarica elettrica OSM',
          lat,
          lon,
          source: 'OpenStreetMap / Photon (ODbL)',
          status: 'neutral',
          badge: 'EV',
          address: addr || undefined,
        });
      }
      return out;
    });
  }

  private async loadOsmCell(bounds: BoundingBox): Promise<EverydayPoiRecord[]> {
    const cells = boundsToGridCells(bounds, 0.14, 2);
    const cLat = (bounds.minLat + bounds.maxLat) / 2;
    const cLon = (bounds.minLon + bounds.maxLon) / 2;
    const cell =
      cells[0] ?? {
        key: `wide:${Math.round(cLat * 4)}:${Math.round(cLon * 4)}`,
        minLat: cLat - 0.12,
        maxLat: cLat + 0.12,
        minLon: cLon - 0.12,
        maxLon: cLon + 0.12,
        centerLat: cLat,
        centerLon: cLon,
      };

    const cacheKey = `ev:${cell.key}`;
    const osmItems = await this.osmCellCache.getOrLoad(cacheKey, async () => {
      let elements = isOverpassInCooldown()
        ? []
        : await fetchOverpassElements(
            `[out:json][timeout:5];(node["amenity"="charging_station"](${cell.minLat},${cell.minLon},${cell.maxLat},${cell.maxLon});way["amenity"="charging_station"](${cell.minLat},${cell.minLon},${cell.maxLat},${cell.maxLon}););out center 80;`,
            2_200,
          );
      if (elements.length === 0) {
        elements = await fetchNominatimAmenityElements('charging_station', cell, 45, 3_000);
      }
      const out: EverydayPoiRecord[] = [];
      for (const el of elements) {
        const coords = extractOverpassCoords(el);
        if (!coords) continue;
        out.push(mapOsmEvToPoi(`ev:osm:${el.type}:${el.id}`, coords.lat, coords.lon, el.tags));
      }
      return out;
    });

    if (osmItems.length > 0) return osmItems;
    return this.loadPhotonEv(cell.centerLat, cell.centerLon);
  }

  async getInBounds(bounds: BoundingBox, limit = 140): Promise<EverydayPoiRecord[]> {
    const [odhAll, osmOrFallback] = await Promise.all([
      withTimeout(this.ensureOdhLoaded(), 2_500, this.odhCache),
      this.loadOsmCell(bounds),
    ]);
    const odhInBounds = filterItemsInBounds(odhAll, bounds, Math.min(70, limit));
    const osmInBounds = filterItemsInBounds(osmOrFallback, bounds, limit);
    return dedupePois([...odhInBounds, ...osmInBounds]).slice(0, limit);
  }
}
