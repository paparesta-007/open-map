import type { BoundingBox, EverydayPoiRecord } from '../types.js';
import {
  boundsToGridCells,
  dedupePois,
  filterItemsInBounds,
  GridCellCache,
} from './everydayPoiUtils.js';

interface InPostPointRaw {
  name?: string;
  display_name?: string;
  type?: string[];
  status?: string;
  location?: { latitude?: number; longitude?: number };
  location_description?: string;
  opening_hours?: string;
  address?: { line1?: string; line2?: string };
  address_details?: { city?: string };
  easy_access_zone?: boolean;
  air?: boolean;
}

const INPOST_API_BASE = 'https://api-it-local-points.easypack24.net/v1/points';
const LOCKER_TTL_MS = 24 * 3_600_000;

/**
 * Parse InPost public point JSON records into EverydayPoiRecord items.
 */
export function parseInPostPoints(items: InPostPointRaw[]): EverydayPoiRecord[] {
  const out: EverydayPoiRecord[] = [];
  for (const pt of items) {
    const lat = pt.location?.latitude;
    const lon = pt.location?.longitude;
    if (typeof lat !== 'number' || typeof lon !== 'number' || !pt.name) continue;
    const isLocker = Array.isArray(pt.type) && pt.type.includes('parcel_locker');
    const city = pt.address_details?.city;
    const address = [pt.address?.line1, pt.address?.line2].filter(Boolean).join(', ');
    const h24 = (pt.opening_hours || '').includes('24/7');

    out.push({
      id: `locker:inpost:${pt.name}`,
      layer: 'locker',
      category: 'locker',
      title: pt.display_name || (isLocker ? `InPost Locker ${pt.name}` : `InPost Point ${pt.name}`),
      subtitle: pt.location_description || (isLocker ? 'Locker automatico pacchi' : 'Punto ritiro / spedizione'),
      lat,
      lon,
      source: 'InPost Italia (Public API)',
      status: pt.status === 'Operating' ? 'ok' : 'warn',
      badge: isLocker ? (h24 ? 'Locker 24/7' : 'Locker') : 'Point',
      address: address || city || undefined,
      openingHours: pt.opening_hours || undefined,
      metrics: {
        kind: isLocker ? 'parcel_locker' : 'pickup_point',
        h24,
        easyAccess: pt.easy_access_zone ?? null,
        city: city ?? null,
      },
    });
  }
  return out;
}

/**
 * Fetches parcel lockers & pickup points (InPost Italia keyless API) cached by geographic cell,
 * plus center-radius fallback at wide regional/national zoom.
 */
export class LockerService {
  private readonly cellCache = new GridCellCache<EverydayPoiRecord>(LOCKER_TTL_MS, 250);

  private async fetchCell(key: string, lat: number, lon: number, radiusM = 12_000): Promise<EverydayPoiRecord[]> {
    return this.cellCache.getOrLoad(key, async () => {
      const url = `${INPOST_API_BASE}?relative_point=${lat.toFixed(4)},${lon.toFixed(4)}&max_distance=${radiusM}&status=Operating&per_page=80`;
      const res = await fetch(url, { signal: AbortSignal.timeout(4500) });
      if (!res.ok) return [];
      const json = (await res.json()) as { items?: InPostPointRaw[] };
      return Array.isArray(json.items) ? parseInPostPoints(json.items) : [];
    });
  }

  async getInBounds(bounds: BoundingBox, limit = 140): Promise<EverydayPoiRecord[]> {
    const cells = boundsToGridCells(bounds, 0.14, 3);
    if (cells.length === 0) {
      const centerLat = (bounds.minLat + bounds.maxLat) / 2;
      const centerLon = (bounds.minLon + bounds.maxLon) / 2;
      const centerKey = `inpost-wide:${Math.round(centerLat * 2)}:${Math.round(centerLon * 2)}`;
      const items = await this.fetchCell(centerKey, centerLat, centerLon, 25_000);
      return filterItemsInBounds(items, bounds, limit);
    }

    const batches = await Promise.all(
      cells.map((cell) => this.fetchCell(`inpost:${cell.key}`, cell.centerLat, cell.centerLon, 12_000)),
    );

    return filterItemsInBounds(dedupePois(batches.flat()), bounds, limit);
  }
}
