import type { BoundingBox, StoreStats, VehicleRecord, VehicleType } from '../types.js';
import {
  clamp,
  haversineDistanceMeters,
  isInLonRange,
  normalizeHeading,
  normalizeLon,
} from '../utils/geo.js';

const CELL_SIZE_DEG = 0.5;
const NUM_LON_CELLS = 360 / CELL_SIZE_DEG; // 720
const NUM_LAT_CELLS = 180 / CELL_SIZE_DEG; // 360

const MAX_TRAIL_POINTS = 24;
const MAX_AIRCRAFT_TRAIL_POINTS = 140;
const MIN_TRAIL_STEP_METERS = 30;
const MIN_AIRCRAFT_TRAIL_STEP_METERS = 250;

const ALL_TYPES: VehicleType[] = ['aircraft', 'ship', 'train', 'metro', 'tram', 'bus'];

/** Fast deterministic 32-bit FNV-1a hash of vehicle ID so quota sampling is 100% stable across ticks (no flicker). */
function stableIdHash(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function getCellIndex(lat: number, lon: number): number {
  const safeLat = clamp(lat, -90, 89.999999);
  const safeLon = clamp(normalizeLon(lon), -180, 179.999999);
  const latIdx = Math.floor((safeLat + 90) / CELL_SIZE_DEG);
  const lonIdx = Math.floor((safeLon + 180) / CELL_SIZE_DEG);
  return latIdx * NUM_LON_CELLS + lonIdx;
}

export class InMemorySpatialStore {
  private readonly vehicles = new Map<string, VehicleRecord>();
  private readonly cellIndex = new Map<string, number>();
  private readonly idHashes = new Map<string, number>();
  private readonly tripIndex = new Map<string, Set<string>>();
  private readonly cells = new Map<number, Set<string>>();
  private readonly statsCounts: Record<VehicleType, number> = {
    aircraft: 0,
    ship: 0,
    train: 0,
    metro: 0,
    tram: 0,
    bus: 0,
  };
  private statsTotal = 0;
  private lastStatsPurgeAt = 0;
  /** Interleaved [lat0, lon0, lat1, lon1, ...] capped at MAX_TRAIL_POINTS * 2 numbers */
  private readonly trails = new Map<string, number[]>();
  private readonly ttlMs: number;
  private sweepTimer?: NodeJS.Timeout;

  constructor(ttlMs = 120_000) {
    this.ttlMs = ttlMs;
  }

  startCleanup(intervalMs = 20_000): void {
    if (this.sweepTimer) return;
    this.sweepTimer = setInterval(() => {
      this.purgeExpired();
    }, intervalMs);
    this.sweepTimer.unref();
  }

  stopCleanup(): void {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = undefined;
    }
  }

  get(id: string): VehicleRecord | undefined {
    const record = this.vehicles.get(id);
    if (!record) return undefined;
    if (Date.now() - record.updatedAt > this.ttlMs) return undefined;
    return record;
  }

  getTrail(id: string): Array<[number, number]> {
    const record = this.get(id);
    if (!record) return [];
    const raw = this.trails.get(id);
    if (!raw || raw.length === 0) return [[record.lat, record.lon]];

    const pts: Array<[number, number]> = [];
    for (let i = 0; i < raw.length; i += 2) {
      pts.push([raw[i], raw[i + 1]]);
    }
    return pts;
  }

  upsert(vehicle: VehicleRecord): void {
    if (
      !Number.isFinite(vehicle.lat) ||
      !Number.isFinite(vehicle.lon) ||
      vehicle.lat < -90 ||
      vehicle.lat > 90
    ) {
      return;
    }

    const normalized: VehicleRecord = {
      ...vehicle,
      lon: normalizeLon(vehicle.lon),
      altitude: Number.isFinite(vehicle.altitude) ? Math.max(0, vehicle.altitude) : 0,
      speed: Number.isFinite(vehicle.speed) ? Math.max(0, vehicle.speed) : 0,
      heading: normalizeHeading(vehicle.heading),
    };

    const nextCell = getCellIndex(normalized.lat, normalized.lon);
    const prevCell = this.cellIndex.get(normalized.id);

    if (prevCell !== undefined && prevCell !== nextCell) {
      const prevSet = this.cells.get(prevCell);
      if (prevSet) {
        prevSet.delete(normalized.id);
        if (prevSet.size === 0) this.cells.delete(prevCell);
      }
    }

    let targetSet = this.cells.get(nextCell);
    if (!targetSet) {
      targetSet = new Set<string>();
      this.cells.set(nextCell, targetSet);
    }
    targetSet.add(normalized.id);

    const prevRecord = this.vehicles.get(normalized.id);
    if (prevRecord) {
      if (prevRecord.type !== normalized.type) {
        this.statsCounts[prevRecord.type] = Math.max(0, this.statsCounts[prevRecord.type] - 1);
        this.statsCounts[normalized.type]++;
      }
      const prevTrip = prevRecord.meta?.tripId;
      if (prevTrip && prevTrip !== normalized.meta?.tripId) {
        const tSet = this.tripIndex.get(prevTrip);
        if (tSet) {
          tSet.delete(normalized.id);
          if (tSet.size === 0) this.tripIndex.delete(prevTrip);
        }
      }
    } else {
      this.statsCounts[normalized.type]++;
      this.statsTotal++;
    }

    const nextTrip = normalized.meta?.tripId;
    if (nextTrip) {
      let tSet = this.tripIndex.get(nextTrip);
      if (!tSet) {
        tSet = new Set<string>();
        this.tripIndex.set(nextTrip, tSet);
      }
      tSet.add(normalized.id);
    }

    this.cellIndex.set(normalized.id, nextCell);
    if (!this.idHashes.has(normalized.id)) {
      this.idHashes.set(normalized.id, stableIdHash(normalized.id));
    }
    this.vehicles.set(normalized.id, normalized);

    // Append bounded breadcrumb trail point if moved >= MIN_TRAIL_STEP_METERS
    let trail = this.trails.get(normalized.id);
    if (!trail) {
      trail = [normalized.lat, normalized.lon];
      this.trails.set(normalized.id, trail);
    } else {
      const lastLat = trail[trail.length - 2];
      const lastLon = trail[trail.length - 1];
      const moved = haversineDistanceMeters(lastLat, lastLon, normalized.lat, normalized.lon);
      const minStep =
        normalized.type === 'aircraft' ? MIN_AIRCRAFT_TRAIL_STEP_METERS : MIN_TRAIL_STEP_METERS;
      const maxPts =
        normalized.type === 'aircraft' ? MAX_AIRCRAFT_TRAIL_POINTS : MAX_TRAIL_POINTS;
      if (moved >= minStep) {
        if (trail.length >= maxPts * 2) {
          trail.splice(0, 2);
        }
        trail.push(normalized.lat, normalized.lon);
      }
    }
  }

  upsertBatch(batch: VehicleRecord[]): number {
    for (const vehicle of batch) {
      this.upsert(vehicle);
    }
    return batch.length;
  }

  delete(id: string): void {
    const existing = this.vehicles.get(id);
    if (existing) {
      this.statsCounts[existing.type] = Math.max(0, this.statsCounts[existing.type] - 1);
      this.statsTotal = Math.max(0, this.statsTotal - 1);
      const tId = existing.meta?.tripId;
      if (tId) {
        const tSet = this.tripIndex.get(tId);
        if (tSet) {
          tSet.delete(id);
          if (tSet.size === 0) this.tripIndex.delete(tId);
        }
      }
    }
    const cell = this.cellIndex.get(id);
    if (cell !== undefined) {
      const set = this.cells.get(cell);
      if (set) {
        set.delete(id);
        if (set.size === 0) this.cells.delete(cell);
      }
      this.cellIndex.delete(id);
    }
    this.vehicles.delete(id);
    this.idHashes.delete(id);
    this.trails.delete(id);
  }

  /**
   * O(1) indexed lookup of an active live vehicle by GTFS tripId (optionally constrained to feedId).
   */
  findByTripId(tripId: string, feedId?: string): VehicleRecord | undefined {
    const set = this.tripIndex.get(tripId);
    if (!set || set.size === 0) return undefined;
    const now = Date.now();
    for (const id of set) {
      const v = this.vehicles.get(id);
      if (!v || now - v.updatedAt > this.ttlMs) continue;
      if (feedId) {
        const src = v.meta?.source || v.id.split(':')[0];
        if (src !== feedId) continue;
      }
      return v;
    }
    return undefined;
  }

  /**
   * Zero-allocation iteration over non-expired vehicles without copying into an array.
   */
  forEachVehicle(cb: (v: VehicleRecord) => void): void {
    const now = Date.now();
    for (const v of this.vehicles.values()) {
      if (now - v.updatedAt > this.ttlMs) continue;
      cb(v);
    }
  }

  purgeExpired(now = Date.now()): number {
    let removed = 0;
    for (const [id, v] of this.vehicles) {
      if (now - v.updatedAt > this.ttlMs) {
        this.delete(id);
        removed++;
      }
    }
    return removed;
  }

  queryBBox(
    bbox: BoundingBox,
    types?: VehicleType[],
    maxResults = 4000,
    search?: string,
    longDistanceBusOnly = false,
  ): VehicleRecord[] {
    const now = Date.now();
    const minLat = clamp(Math.min(bbox.minLat, bbox.maxLat), -90, 90);
    const maxLat = clamp(Math.max(bbox.minLat, bbox.maxLat), -90, 90);
    const rawLonSpan = Math.abs(bbox.maxLon - bbox.minLon);
    const isFullGlobeLon = rawLonSpan >= 359.999;
    const minLon = isFullGlobeLon ? -180 : normalizeLon(bbox.minLon);
    const maxLon = isFullGlobeLon ? 180 : normalizeLon(bbox.maxLon);
    const typeFilter = types && types.length > 0 ? new Set<VehicleType>(types) : null;
    const query = search?.trim().toLowerCase() || '';

    const matches: VehicleRecord[] = [];
    const checkAndPush = (v: VehicleRecord) => {
      if (now - v.updatedAt > this.ttlMs) return;
      if (typeFilter && !typeFilter.has(v.type)) return;
      if (longDistanceBusOnly && v.type === 'bus' && !v.meta?.isLongDistance) return;
      if (v.lat < minLat || v.lat > maxLat) return;
      if (!isInLonRange(v.lon, minLon, maxLon)) return;
      if (query) {
        const hay = `${v.callsign} ${v.id} ${v.meta?.routeId ?? ''} ${v.meta?.operator ?? ''} ${v.meta?.city ?? ''} ${v.meta?.mmsi ?? ''} ${v.meta?.registration ?? ''} ${v.meta?.aircraftType ?? ''}`.toLowerCase();
        if (!hay.includes(query)) return;
      }
      matches.push(v);
    };

    const latSpan = maxLat - minLat;
    const lonSpan = isFullGlobeLon ? 360 : minLon <= maxLon ? maxLon - minLon : 360 - minLon + maxLon;

    if (latSpan > 80 || lonSpan > 160 || query.length > 0) {
      for (const v of this.vehicles.values()) {
        checkAndPush(v);
      }
    } else {
      const minLatIdx = clamp(Math.floor((minLat + 90) / CELL_SIZE_DEG), 0, NUM_LAT_CELLS - 1);
      const maxLatIdx = clamp(
        Math.floor((Math.min(maxLat, 89.999999) + 90) / CELL_SIZE_DEG),
        0,
        NUM_LAT_CELLS - 1,
      );

      const lonRanges: Array<[number, number]> =
        minLon <= maxLon
          ? [[minLon, maxLon]]
          : [
              [minLon, 179.999999],
              [-180, maxLon],
            ];

      for (const [rMinLon, rMaxLon] of lonRanges) {
        const minLonIdx = clamp(Math.floor((rMinLon + 180) / CELL_SIZE_DEG), 0, NUM_LON_CELLS - 1);
        const maxLonIdx = clamp(
          Math.floor((Math.min(rMaxLon, 179.999999) + 180) / CELL_SIZE_DEG),
          0,
          NUM_LON_CELLS - 1,
        );

        for (let latIdx = minLatIdx; latIdx <= maxLatIdx; latIdx++) {
          for (let lonIdx = minLonIdx; lonIdx <= maxLonIdx; lonIdx++) {
            const set = this.cells.get(latIdx * NUM_LON_CELLS + lonIdx);
            if (!set) continue;
            for (const id of set) {
              const v = this.vehicles.get(id);
              if (v) checkAndPush(v);
            }
          }
        }
      }
    }

    if (matches.length <= maxResults) {
      return matches;
    }

    const buckets: Record<VehicleType, VehicleRecord[]> = {
      aircraft: [],
      ship: [],
      train: [],
      metro: [],
      tram: [],
      bus: [],
    };
    for (const v of matches) {
      buckets[v.type].push(v);
    }

    const baseShares: Record<VehicleType, number> = {
      aircraft: 0.36,
      ship: 0.22,
      train: 0.14,
      tram: 0.08,
      metro: 0.04,
      bus: 0.16,
    };

    const quotas: Record<VehicleType, number> = {
      aircraft: 0,
      ship: 0,
      train: 0,
      metro: 0,
      tram: 0,
      bus: 0,
    };

    let allocated = 0;
    for (const t of ALL_TYPES) {
      const cap = Math.floor(maxResults * baseShares[t]);
      quotas[t] = Math.min(buckets[t].length, cap);
      allocated += quotas[t];
    }

    const priorityOrder: VehicleType[] = ['aircraft', 'train', 'tram', 'metro', 'ship', 'bus'];
    let leftover = maxResults - allocated;
    if (leftover > 0) {
      for (const t of priorityOrder) {
        if (leftover <= 0) break;
        const extraAvailable = buckets[t].length - quotas[t];
        if (extraAvailable > 0) {
          const grant = Math.min(leftover, extraAvailable);
          quotas[t] += grant;
          leftover -= grant;
        }
      }
    }

    const result: VehicleRecord[] = [];
    for (const t of priorityOrder) {
      const list = buckets[t];
      const quota = quotas[t];
      if (quota <= 0) continue;
      if (list.length <= quota) {
        result.push(...list);
      } else {
        // Deterministic round-robin by feed/source (each feed sorted by stableIdHash)
        // so large cities (e.g. Torino GTT) never starve provincial feeds (GrandaBus,
        // Giachino, Arriva) and vehicles never flicker across ticks.
        const bySource = new Map<string, VehicleRecord[]>();
        for (const v of list) {
          const src = v.meta?.source || v.type;
          let arr = bySource.get(src);
          if (!arr) {
            arr = [];
            bySource.set(src, arr);
          }
          arr.push(v);
        }
        const queues = Array.from(bySource.entries())
          .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
          .map(([, arr]) =>
            arr.sort(
              (a, b) =>
                (this.idHashes.get(a.id) ?? stableIdHash(a.id)) -
                (this.idHashes.get(b.id) ?? stableIdHash(b.id)),
            ),
          );
        let idx = 0;
        let added = 0;
        while (added < quota) {
          let progressed = false;
          for (let q = 0; q < queues.length && added < quota; q++) {
            const queue = queues[q];
            if (idx < queue.length) {
              result.push(queue[idx]);
              added++;
              progressed = true;
            }
          }
          if (!progressed) break;
          idx++;
        }
      }
    }

    return result;
  }

  getStats(): StoreStats {
    const now = Date.now();
    // Lazy expiry sweep at most once every 10s so getStats() stays O(1) on hot WS ticks
    if (now - this.lastStatsPurgeAt >= 10_000) {
      this.lastStatsPurgeAt = now;
      this.purgeExpired(now);
    }
    return {
      aircraft: this.statsCounts.aircraft,
      ship: this.statsCounts.ship,
      train: this.statsCounts.train,
      metro: this.statsCounts.metro,
      tram: this.statsCounts.tram,
      bus: this.statsCounts.bus,
      total: this.statsTotal,
    };
  }

  getInternalCounts(): { vehicles: number; cellKeys: number; trails: number } {
    return {
      vehicles: this.vehicles.size,
      cellKeys: this.cellIndex.size,
      trails: this.trails.size,
    };
  }
}
