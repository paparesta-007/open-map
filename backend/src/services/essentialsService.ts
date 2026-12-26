import type {
  BoundingBox,
  EverydayEssentialsSubfilter,
  EverydayPoiRecord,
} from '../types.js';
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

interface OpenAedFeature {
  geometry?: { type?: string; coordinates?: [number, number] };
  properties?: Record<string, unknown>;
}

const OPENAED_IT_URL = 'https://openaedmap.org/api/v1/countries/IT.geojson';
const AED_CACHE_TTL_MS = 24 * 3_600_000;
const ESSENTIALS_CELL_TTL_MS = 24 * 3_600_000;

/**
 * Parse OpenAEDMap Italy GeoJSON features into EverydayPoiRecord items.
 */
export function parseOpenAedFeatures(features: OpenAedFeature[]): EverydayPoiRecord[] {
  const out: EverydayPoiRecord[] = [];
  for (const f of features) {
    const coords = f.geometry?.coordinates;
    if (!coords || coords.length < 2) continue;
    const [lon, lat] = coords;
    if (typeof lat !== 'number' || typeof lon !== 'number') continue;
    const p = f.properties ?? {};
    const osmId = p['@osm_id'] ?? `${lat.toFixed(5)}:${lon.toFixed(5)}`;
    const indoor = p.indoor === 'yes';
    const location = typeof p['defibrillator:location'] === 'string' ? p['defibrillator:location'] : undefined;
    const title = typeof p.name === 'string' && p.name.trim() ? p.name.trim() : 'Defibrillatore DAE';

    out.push({
      id: `aed:openaed:${osmId}`,
      layer: 'essentials',
      category: 'aed',
      title,
      subtitle: location || (indoor ? 'Interno edificio' : 'Esterno / pubblico'),
      lat,
      lon,
      source: 'OpenAEDMap / OSM (CC0-ODbL)',
      status: indoor ? 'neutral' : 'ok',
      badge: indoor ? 'DAE Int.' : 'DAE 24h',
      openingHours: typeof p.opening_hours === 'string' ? p.opening_hours : undefined,
      phone: typeof p.phone === 'string' ? p.phone : undefined,
      metrics: {
        indoor,
        access: typeof p.access === 'string' ? p.access : null,
      },
    });
  }
  return out;
}

/**
 * Provides essential everyday services (Defibrillators via OpenAEDMap IT + Pharmacies & Drinking Water via Overpass OSM + fast Photon fallback).
 */
export class EssentialsService {
  private aedCache: EverydayPoiRecord[] = [];
  private aedFetchedAt = 0;
  private aedPending: Promise<EverydayPoiRecord[]> | null = null;
  private readonly osmCellCache = new GridCellCache<EverydayPoiRecord>(ESSENTIALS_CELL_TTL_MS, 220);
  private readonly photonCellCache = new GridCellCache<EverydayPoiRecord>(30 * 60_000, 120);

  private async ensureAedLoaded(): Promise<EverydayPoiRecord[]> {
    if (Date.now() - this.aedFetchedAt < AED_CACHE_TTL_MS && this.aedCache.length > 0) {
      return this.aedCache;
    }
    if (this.aedPending) return this.aedPending;

    this.aedPending = (async () => {
      try {
        const res = await fetch(OPENAED_IT_URL, { signal: AbortSignal.timeout(10_000) });
        if (!res.ok) return this.aedCache;
        const json = (await res.json()) as { features?: OpenAedFeature[] };
        if (Array.isArray(json.features)) {
          this.aedCache = parseOpenAedFeatures(json.features);
          this.aedFetchedAt = Date.now();
        }
      } catch {
        // Keep stale cache
      } finally {
        this.aedPending = null;
      }
      return this.aedCache;
    })();

    return this.aedPending;
  }

  private async loadPhotonEssentials(
    centerLat: number,
    centerLon: number,
  ): Promise<EverydayPoiRecord[]> {
    const key = `ess-ph:${Math.round(centerLat * 5)}:${Math.round(centerLon * 5)}`;
    return this.photonCellCache.getOrLoad(key, async () => {
      const [pharmFeats, waterFeats] = await Promise.all([
        fetchPhotonOsmTagFeatures(['farmacia'], 'amenity:pharmacy', centerLat, centerLon, 40),
        fetchPhotonOsmTagFeatures(['fontanella', 'acqua'], 'amenity:drinking_water', centerLat, centerLon, 35),
      ]);
      const out: EverydayPoiRecord[] = [];
      for (const f of pharmFeats) {
        const coords = f.geometry?.coordinates;
        if (!coords || coords.length < 2) continue;
        const [lon, lat] = coords;
        const p = f.properties ?? {};
        const addr = [p.street, p.housenumber, p.city].filter(Boolean).join(' ');
        out.push({
          id: `pharmacy:osm:${p.osm_type === 'W' ? 'way' : 'node'}:${p.osm_id ?? `${lat.toFixed(5)}:${lon.toFixed(5)}`}`,
          layer: 'essentials',
          category: 'pharmacy',
          title: p.name || 'Farmacia',
          subtitle: p.city || 'Farmacia',
          lat,
          lon,
          source: 'OpenStreetMap / Photon (ODbL)',
          status: 'neutral',
          badge: 'Farmacia',
          address: addr || undefined,
        });
      }
      for (const f of waterFeats) {
        const coords = f.geometry?.coordinates;
        if (!coords || coords.length < 2) continue;
        const [lon, lat] = coords;
        const p = f.properties ?? {};
        out.push({
          id: `water:osm:node:${p.osm_id ?? `${lat.toFixed(5)}:${lon.toFixed(5)}`}`,
          layer: 'essentials',
          category: 'water',
          title: p.name || 'Fontanella acqua potabile',
          subtitle: p.street || p.city || 'Acqua potabile gratuita',
          lat,
          lon,
          source: 'OpenStreetMap / Photon (ODbL)',
          status: 'ok',
          badge: 'Acqua',
        });
      }
      return out;
    });
  }

  private async loadPharmacyAndWater(bounds: BoundingBox): Promise<EverydayPoiRecord[]> {
    const cells = boundsToGridCells(bounds, 0.14, 2);
    if (cells.length === 0) {
      return [];
    }
    const perCell = await Promise.all(
      cells.map(async (cell) => {
        const cacheKey = `ess:${cell.key}`;
        const osmItems = await this.osmCellCache.getOrLoad(cacheKey, async () => {
          let elements = isOverpassInCooldown()
            ? []
            : await fetchOverpassElements(
                `[out:json][timeout:5];(node["amenity"="pharmacy"](${cell.minLat},${cell.minLon},${cell.maxLat},${cell.maxLon});way["amenity"="pharmacy"](${cell.minLat},${cell.minLon},${cell.maxLat},${cell.maxLon});node["amenity"="drinking_water"](${cell.minLat},${cell.minLon},${cell.maxLat},${cell.maxLon}););out center 100;`,
                2_200,
              );
          if (elements.length === 0) {
            const [pharmEls, waterEls] = await Promise.all([
              fetchNominatimAmenityElements('pharmacy', cell, 40, 3_000),
              fetchNominatimAmenityElements('drinking_water', cell, 30, 3_000),
            ]);
            elements = [...pharmEls, ...waterEls];
          }
          const out: EverydayPoiRecord[] = [];
          for (const el of elements) {
            const coords = extractOverpassCoords(el);
            if (!coords) continue;
            const tags = el.tags ?? {};
            if (tags.amenity === 'pharmacy') {
              const addr = [tags['addr:street'], tags['addr:housenumber']].filter(Boolean).join(' ');
              const is24 = (tags.opening_hours || '').includes('24/7');
              out.push({
                id: `pharmacy:osm:${el.type}:${el.id}`,
                layer: 'essentials',
                category: 'pharmacy',
                title: tags.name || 'Farmacia',
                subtitle: tags.dispensing === 'yes' ? 'Farmacia con preparazione' : 'Farmacia',
                lat: coords.lat,
                lon: coords.lon,
                source: 'OpenStreetMap (ODbL)',
                status: is24 ? 'ok' : 'neutral',
                badge: is24 ? '24/7' : 'Farmacia',
                address: addr || undefined,
                phone: tags.phone || tags['contact:phone'] || undefined,
                openingHours: tags.opening_hours || undefined,
              });
            } else if (tags.amenity === 'drinking_water') {
              out.push({
                id: `water:osm:${el.type}:${el.id}`,
                layer: 'essentials',
                category: 'water',
                title: tags.name || 'Fontanella acqua potabile',
                subtitle: tags.bottle === 'yes' ? 'Riempimento borracce' : 'Acqua potabile gratuita',
                lat: coords.lat,
                lon: coords.lon,
                source: 'OpenStreetMap (ODbL)',
                status: 'ok',
                badge: 'Acqua',
              });
            }
          }
          return out;
        });

        if (osmItems.length > 0) return osmItems;
        return this.loadPhotonEssentials(cell.centerLat, cell.centerLon);
      }),
    );
    return perCell.flat();
  }

  async getInBounds(
    bounds: BoundingBox,
    subfilter: EverydayEssentialsSubfilter = 'all',
    limit = 140,
  ): Promise<EverydayPoiRecord[]> {
    const needAed = subfilter === 'all' || subfilter === 'aed';
    const needOsm = subfilter === 'all' || subfilter === 'pharmacy' || subfilter === 'water';

    const [aedAll, osmItems] = await Promise.all([
      needAed ? withTimeout(this.ensureAedLoaded(), 2800, this.aedCache) : Promise.resolve([]),
      needOsm ? this.loadPharmacyAndWater(bounds) : Promise.resolve([]),
    ]);

    const filteredOsm =
      subfilter === 'all' ? osmItems : osmItems.filter((item) => item.category === subfilter);

    const aedInBounds = needAed ? filterItemsInBounds(aedAll, bounds, Math.min(50, limit)) : [];
    const osmInBounds = filterItemsInBounds(filteredOsm, bounds, limit);
    return dedupePois([...osmInBounds, ...aedInBounds]).slice(0, limit);
  }
}
