import type {
  BoundingBox,
  ParkingAvailabilityLevel,
  ParkingRecord,
  ParkingSourceId,
  ParkingsResponse,
} from '../types.js';
import { haversineDistanceMeters } from '../utils/geo.js';

const TORINO_PK_URL = 'https://opendata.5t.torino.it/get_pk';
const FIRENZE_PK_URL =
  'https://data.comune.fi.it/datastore/download.php?id=6301&type=99&format=url&file_format=geojson&file_id=23101';
const BOLOGNA_PK_URL =
  'https://opendata.comune.bologna.it/api/explore/v2.1/catalog/datasets/disponibilita-parcheggi-vigente/records?limit=50';
const VERONA_AMT3_URL = 'https://api.amt3.it/';
const ODH_STATIONS_URL =
  'https://mobility.api.opendatahub.com/v2/flat,node/ParkingStation?limit=400';

const REFRESH_INTERVAL_MS = 120_000;
const FETCH_TIMEOUT_MS = 10_000;
const ODH_FRESHNESS_HOURS = 48;

interface VerifiedVeronaSpot {
  lat: number;
  lon: number;
  address: string;
}

// Verified official AMT3 Verona locations extracted from amt3.it OpenStreetMap / Google Maps markers
const VERONA_AMT3_LOCATIONS: Record<string, VerifiedVeronaSpot> = {
  '211': { lat: 45.4331575, lon: 10.9950907, address: 'Via dello Zappatore / Tribunale, Verona' },
  '212': { lat: 45.4329632, lon: 10.9842079, address: 'Piazzale Porta Nuova Est, Verona' },
  '213': { lat: 45.4320543, lon: 10.9822181, address: 'Piazzale Porta Nuova Ovest, Verona' },
  '216': { lat: 45.4366062, lon: 11.0039913, address: 'Viale dell’Università 4, Verona' },
  '217': { lat: 45.4309369, lon: 11.0053998, address: 'Via Campo Marzo / Ex Gasometro, Verona' },
  '218': { lat: 45.434239, lon: 11.0020321, address: 'Via Campo Marzo · Terminal Bus, Verona' },
  '219': { lat: 45.4332535, lon: 10.9791451, address: 'Via Gianattilio Dalla Bona / Porta Palio, Verona' },
};

function parseNonNegInt(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  const n = typeof val === 'number' ? val : Number(String(val).trim().replace(',', '.'));
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n);
}

function parseCoord(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  const n = typeof val === 'number' ? val : Number(String(val).trim().replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

function isItalyCoord(lat: number, lon: number): boolean {
  return lat >= 35.0 && lat <= 47.6 && lon >= 6.4 && lon <= 19.0;
}

export function computeParkingMetrics(params: {
  free: number | null;
  occupied: number | null;
  total: number | null;
}): {
  freeSpots: number | null;
  occupiedSpots: number | null;
  totalSpots: number | null;
  occupancyPct: number | null;
  availability: ParkingAvailabilityLevel;
} | null {
  let free = params.free;
  let occupied = params.occupied;
  let total = params.total !== null && params.total > 0 ? params.total : null;

  if (free === null && occupied === null) return null;

  if (total !== null) {
    if (free !== null && occupied === null) {
      occupied = Math.max(0, total - free);
    } else if (occupied !== null && free === null) {
      free = Math.max(0, total - occupied);
    } else if (free !== null && occupied !== null && free + occupied !== total && total >= free) {
      // Keep free exact (sensor ground truth) and clamp occupied against official capacity
      occupied = Math.max(0, total - free);
    }
  } else if (free !== null && occupied !== null) {
    total = free + occupied;
  }

  let occupancyPct: number | null = null;
  if (total !== null && total > 0 && occupied !== null) {
    occupancyPct = Math.min(100, Math.max(0, Math.round((occupied / total) * 100)));
  }

  let availability: ParkingAvailabilityLevel = 'ok';
  if (free === 0 || occupancyPct === 100) {
    availability = 'full';
  } else if ((free !== null && free < 15) || (occupancyPct !== null && occupancyPct >= 85)) {
    availability = 'low';
  }

  return {
    freeSpots: free,
    occupiedSpots: occupied,
    totalSpots: total,
    occupancyPct,
    availability,
  };
}

function extractXmlAttributes(attrString: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  for (const match of attrString.matchAll(/([A-Za-z0-9_:-]+)\s*=\s*"([^"]*)"/g)) {
    attrs[match[1]] = match[2];
  }
  return attrs;
}

export function parseTorino5tXml(xml: string): ParkingRecord[] {
  const results: ParkingRecord[] = [];
  const genMatch = xml.match(/generation_time\s*=\s*"([^"]+)"/i);
  const generatedAt = genMatch?.[1]?.trim();

  for (const match of xml.matchAll(/<PK_data\b([^>]*)\/?>/gi)) {
    const attrs = extractXmlAttributes(match[1]);
    if (attrs.status !== '1') continue;

    const id = attrs.ID?.trim();
    const name = attrs.Name?.trim();
    const lat = parseCoord(attrs.lat);
    const lon = parseCoord(attrs.lng ?? attrs.lon);
    if (!id || !name || lat === null || lon === null || !isItalyCoord(lat, lon)) continue;

    const free = parseNonNegInt(attrs.Free);
    const total = parseNonNegInt(attrs.Total);
    const metrics = computeParkingMetrics({ free, occupied: null, total });
    if (!metrics) continue;

    results.push({
      id: `torino:${id}`,
      source: 'torino-5t',
      name,
      city: 'Torino',
      operator: 'GTT / 5T Torino',
      lat,
      lon,
      ...metrics,
      updatedAt: generatedAt,
    });
  }

  return results;
}

interface FirenzeFeature {
  geometry?: { type?: string; coordinates?: unknown };
  properties?: Record<string, unknown>;
}

export function parseFirenzeGeoJson(json: unknown): ParkingRecord[] {
  if (!json || typeof json !== 'object') return [];
  const features = (json as { features?: unknown[] }).features;
  if (!Array.isArray(features)) return [];

  const results: ParkingRecord[] = [];
  for (const raw of features as FirenzeFeature[]) {
    const coords = raw.geometry?.coordinates;
    if (!Array.isArray(coords) || coords.length < 2) continue;
    const lon = parseCoord(coords[0]);
    const lat = parseCoord(coords[1]);
    if (lat === null || lon === null || !isItalyCoord(lat, lon)) continue;

    const p = raw.properties ?? {};
    const id = String(p.id ?? p.nome ?? '').trim();
    const name = String(p.nome ?? '').trim();
    if (!id || !name) continue;

    const free = parseNonNegInt(p.posti_liberi);
    const total = parseNonNegInt(p.posti_totali);
    const metrics = computeParkingMetrics({ free, occupied: null, total });
    if (!metrics) continue;

    const city = String(p.citta ?? 'Firenze').trim() || 'Firenze';
    const address = String(p.indirizzo ?? '').trim() || undefined;
    const schedule = String(p.orario ?? '').trim() || undefined;
    const tariffs = String(p.tariffe ?? '').trim() || undefined;
    const updatedAt = String(p.ultimo_aggiornamento ?? '').trim() || undefined;

    results.push({
      id: `firenze:${id}`,
      source: 'firenze-opendata',
      name,
      city,
      operator: 'Firenze Parcheggi',
      address,
      lat,
      lon,
      ...metrics,
      schedule,
      tariffs,
      updatedAt,
    });
  }

  return results;
}

interface BolognaRecord {
  guid?: string;
  parcheggio?: string;
  posti_liberi?: number | string | null;
  posti_occupati?: number | string | null;
  posti_totali?: number | string | null;
  data?: string | null;
  coordinate?: { lat?: number | string; lon?: number | string } | null;
}

export function parseBolognaOdsJson(json: unknown): ParkingRecord[] {
  if (!json || typeof json !== 'object') return [];
  const rows = (json as { results?: unknown[] }).results;
  if (!Array.isArray(rows)) return [];

  const results: ParkingRecord[] = [];
  for (const raw of rows as BolognaRecord[]) {
    const name = String(raw.parcheggio ?? '').trim();
    const id = String(raw.guid ?? name).trim();
    const lat = parseCoord(raw.coordinate?.lat);
    const lon = parseCoord(raw.coordinate?.lon);
    if (!id || !name || lat === null || lon === null || !isItalyCoord(lat, lon)) continue;

    const free = parseNonNegInt(raw.posti_liberi);
    const occupied = parseNonNegInt(raw.posti_occupati);
    const total = parseNonNegInt(raw.posti_totali);
    const metrics = computeParkingMetrics({ free, occupied, total });
    if (!metrics) continue;

    results.push({
      id: `bologna:${id}`,
      source: 'bologna-ods',
      name,
      city: 'Bologna',
      operator: 'BOMOB / Comune di Bologna',
      lat,
      lon,
      ...metrics,
      updatedAt: raw.data ? String(raw.data).trim() : undefined,
    });
  }

  return results;
}

interface Amt3Row {
  id?: string | number;
  ts?: string | number;
  parcheggio?: string;
  posti_totali?: string | number;
  posti_liberi?: string | number;
  parkingNumberOfOccupiedSpaces?: string | number;
}

export function parseVeronaAmt3Json(json: unknown): ParkingRecord[] {
  if (!json || typeof json !== 'object') return [];
  const rows = (json as Record<string, unknown>)['Numeri Parcheggi'];
  if (!Array.isArray(rows)) return [];

  const results: ParkingRecord[] = [];
  for (const raw of rows as Amt3Row[]) {
    const id = String(raw.id ?? '').trim();
    const loc = VERONA_AMT3_LOCATIONS[id];
    const name = String(raw.parcheggio ?? '').trim();
    if (!id || !loc || !name) continue;

    const free = parseNonNegInt(raw.posti_liberi);
    const occupied = parseNonNegInt(raw.parkingNumberOfOccupiedSpaces);
    const total = parseNonNegInt(raw.posti_totali);
    const metrics = computeParkingMetrics({ free, occupied, total });
    if (!metrics) continue;

    const tsNum = Number(raw.ts);
    const updatedAt =
      Number.isFinite(tsNum) && tsNum > 1_000_000_000
        ? new Date(tsNum * 1000).toISOString()
        : undefined;

    results.push({
      id: `verona:${id}`,
      source: 'verona-amt3',
      name,
      city: 'Verona',
      operator: 'AMT3 Verona',
      address: loc.address,
      lat: loc.lat,
      lon: loc.lon,
      ...metrics,
      updatedAt,
    });
  }

  return results;
}

interface OdhStationRow {
  scode?: string;
  sname?: string;
  sorigin?: string;
  scoordinate?: { x?: number; y?: number } | null;
  smetadata?: {
    capacity?: number | string;
    municipality?: string;
    mainaddress?: string;
  } | null;
}

interface OdhMeasureRow {
  scode?: string;
  sorigin?: string;
  tname?: string;
  mvalue?: number | string;
  mvalidtime?: string;
}

export function parseOpenDataHubStations(
  stationsJson: unknown,
  latestJson: unknown,
): ParkingRecord[] {
  const stationRows = (stationsJson as { data?: OdhStationRow[] } | null)?.data;
  const measureRows = (latestJson as { data?: OdhMeasureRow[] } | null)?.data;
  if (!Array.isArray(stationRows) || !Array.isArray(measureRows)) return [];

  const liveByKey = new Map<
    string,
    { free: number | null; occupied: number | null; updatedAt?: string }
  >();

  for (const m of measureRows) {
    const scode = m.scode?.trim();
    const sorigin = m.sorigin?.trim();
    if (!scode || !sorigin || sorigin.toUpperCase() === 'SBB') continue;

    const val = parseNonNegInt(m.mvalue);
    if (val === null) continue;

    const key = `${sorigin}|${scode}`;
    const entry = liveByKey.get(key) ?? { free: null, occupied: null };
    if (m.tname === 'free') entry.free = val;
    else if (m.tname === 'occupied') entry.occupied = val;

    if (m.mvalidtime && (!entry.updatedAt || m.mvalidtime > entry.updatedAt)) {
      entry.updatedAt = m.mvalidtime;
    }
    liveByKey.set(key, entry);
  }

  const results: ParkingRecord[] = [];
  for (const st of stationRows) {
    const scode = st.scode?.trim();
    const sorigin = st.sorigin?.trim();
    if (!scode || !sorigin || sorigin.toUpperCase() === 'SBB') continue;

    const live = liveByKey.get(`${sorigin}|${scode}`);
    if (!live) continue;

    const lat = parseCoord(st.scoordinate?.y);
    const lon = parseCoord(st.scoordinate?.x);
    if (lat === null || lon === null || !isItalyCoord(lat, lon)) continue;

    const name = String(st.sname ?? scode).trim();
    const total = parseNonNegInt(st.smetadata?.capacity);
    const metrics = computeParkingMetrics({
      free: live.free,
      occupied: live.occupied,
      total: total !== null && total > 0 ? total : null,
    });
    if (!metrics) continue;

    const municipality = String(st.smetadata?.municipality ?? '').trim();
    const address = String(st.smetadata?.mainaddress ?? '').trim() || undefined;

    results.push({
      id: `odh:${sorigin}:${scode}`,
      source: 'altoadige-odh',
      name,
      city: municipality || sorigin,
      operator: sorigin,
      address,
      lat,
      lon,
      ...metrics,
      updatedAt: live.updatedAt,
    });
  }

  return results;
}

export class ParkingService {
  private parkings: ParkingRecord[] = [];
  private byId = new Map<string, ParkingRecord>();
  private sourceCounts: Record<ParkingSourceId, number> = {
    'torino-5t': 0,
    'firenze-opendata': 0,
    'bologna-ods': 0,
    'verona-amt3': 0,
    'altoadige-odh': 0,
  };
  private odhStationsCache: unknown = null;
  private odhStationsFetchedAt = 0;
  private refreshTimer?: NodeJS.Timeout;
  private inFlight?: Promise<void>;
  private stopped = false;
  private refreshCycle = 0;
  private sourceFailures = new Map<ParkingSourceId, number>();
  private shouldPollProvider?: () => boolean;

  setShouldPollProvider(provider: () => boolean): void {
    this.shouldPollProvider = provider;
  }

  start(): void {
    this.stopped = false;
    void this.refresh();
    this.refreshTimer = setInterval(() => void this.refresh(), REFRESH_INTERVAL_MS);
    this.refreshTimer.unref();
  }

  stop(): void {
    this.stopped = true;
    if (this.refreshTimer) {
      clearInterval(this.refreshTimer);
      this.refreshTimer = undefined;
    }
  }

  async refresh(): Promise<void> {
    if (this.inFlight) return this.inFlight;
    this.inFlight = this.doRefresh().finally(() => {
      this.inFlight = undefined;
    });
    return this.inFlight;
  }

  private async fetchTorino(): Promise<ParkingRecord[]> {
    const res = await fetch(TORINO_PK_URL, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`Torino HTTP ${res.status}`);
    return parseTorino5tXml(await res.text());
  }

  private async fetchFirenze(): Promise<ParkingRecord[]> {
    const res = await fetch(FIRENZE_PK_URL, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`Firenze HTTP ${res.status}`);
    return parseFirenzeGeoJson(await res.json());
  }

  private async fetchBologna(): Promise<ParkingRecord[]> {
    const res = await fetch(BOLOGNA_PK_URL, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`Bologna HTTP ${res.status}`);
    return parseBolognaOdsJson(await res.json());
  }

  private async fetchVerona(): Promise<ParkingRecord[]> {
    const res = await fetch(VERONA_AMT3_URL, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`Verona HTTP ${res.status}`);
    return parseVeronaAmt3Json(await res.json());
  }

  private async fetchAltoAdige(): Promise<ParkingRecord[]> {
    const now = Date.now();
    if (!this.odhStationsCache || now - this.odhStationsFetchedAt > 6 * 3_600_000) {
      const stRes = await fetch(ODH_STATIONS_URL, {
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (!stRes.ok) throw new Error(`ODH stations HTTP ${stRes.status}`);
      this.odhStationsCache = await stRes.json();
      this.odhStationsFetchedAt = now;
    }

    const cutoff = new Date(now - ODH_FRESHNESS_HOURS * 3_600_000).toISOString().slice(0, 19);
    const latestUrl = `https://mobility.api.opendatahub.com/v2/flat/ParkingStation/*/latest?limit=2500&where=and(mvalidtime.gt.${cutoff},tname.in.(free,occupied))`;
    const ltRes = await fetch(latestUrl, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!ltRes.ok) throw new Error(`ODH latest HTTP ${ltRes.status}`);
    return parseOpenDataHubStations(this.odhStationsCache, await ltRes.json());
  }

  private async doRefresh(): Promise<void> {
    if (this.stopped) return;
    this.refreshCycle++;

    // Idle backoff when no WS clients are connected and we already have cached parkings (2 min -> 10 min)
    if (
      this.parkings.length > 0 &&
      this.shouldPollProvider &&
      !this.shouldPollProvider() &&
      this.refreshCycle % 5 !== 0
    ) {
      return;
    }

    const allTasks: Array<[ParkingSourceId, () => Promise<ParkingRecord[]>]> = [
      ['torino-5t', () => this.fetchTorino()],
      ['firenze-opendata', () => this.fetchFirenze()],
      ['bologna-ods', () => this.fetchBologna()],
      ['verona-amt3', () => this.fetchVerona()],
      ['altoadige-odh', () => this.fetchAltoAdige()],
    ];

    const tasks: Array<[ParkingSourceId, Promise<ParkingRecord[]>]> = [];
    for (const [source, fn] of allTasks) {
      const fails = this.sourceFailures.get(source) ?? 0;
      if (fails >= 2 && this.refreshCycle % Math.min(6, fails + 1) !== 0) {
        continue;
      }
      tasks.push([source, fn()]);
    }
    if (tasks.length === 0) return;

    const settled = await Promise.allSettled(tasks.map(([, p]) => p));
    if (this.stopped) return;

    const prevBySource = new Map<ParkingSourceId, ParkingRecord[]>();
    for (const p of this.parkings) {
      const list = prevBySource.get(p.source) ?? [];
      list.push(p);
      prevBySource.set(p.source, list);
    }

    const fetchedBySource = new Map<ParkingSourceId, PromiseSettledResult<ParkingRecord[]>>();
    for (let i = 0; i < tasks.length; i++) {
      fetchedBySource.set(tasks[i][0], settled[i]);
    }

    const combined: ParkingRecord[] = [];
    const counts: Record<ParkingSourceId, number> = {
      'torino-5t': 0,
      'firenze-opendata': 0,
      'bologna-ods': 0,
      'verona-amt3': 0,
      'altoadige-odh': 0,
    };

    for (const [source] of allTasks) {
      const result = fetchedBySource.get(source);
      if (result && result.status === 'fulfilled' && result.value.length > 0) {
        this.sourceFailures.delete(source);
        counts[source] = result.value.length;
        combined.push(...result.value);
      } else {
        const cached = prevBySource.get(source) ?? [];
        counts[source] = cached.length;
        combined.push(...cached);
        if (result && result.status === 'rejected') {
          const fails = (this.sourceFailures.get(source) ?? 0) + 1;
          this.sourceFailures.set(source, fails);
          if (fails <= 2 || fails % 6 === 0) {
            console.warn(
              `[ParkingService] Errore feed ${source} (tentativo #${fails}):`,
              result.reason?.message ?? result.reason,
            );
          }
        }
      }
    }

    const nextMap = new Map<string, ParkingRecord>();
    for (const rec of combined) {
      nextMap.set(rec.id, rec);
    }

    this.parkings = combined;
    this.byId = nextMap;
    this.sourceCounts = counts;
    console.log(
      `[ParkingService] Aggiornati ${combined.length} parcheggi live (` +
        `Torino=${counts['torino-5t']}, Firenze=${counts['firenze-opendata']}, ` +
        `Bologna=${counts['bologna-ods']}, Verona=${counts['verona-amt3']}, ` +
        `AltoAdige=${counts['altoadige-odh']})`,
    );
  }

  /** Test & snapshot injection helper */
  setParkingsForTest(records: ParkingRecord[]): void {
    const counts: Record<ParkingSourceId, number> = {
      'torino-5t': 0,
      'firenze-opendata': 0,
      'bologna-ods': 0,
      'verona-amt3': 0,
      'altoadige-odh': 0,
    };
    const nextMap = new Map<string, ParkingRecord>();
    for (const rec of records) {
      nextMap.set(rec.id, rec);
      counts[rec.source] = (counts[rec.source] ?? 0) + 1;
    }
    this.parkings = [...records];
    this.byId = nextMap;
    this.sourceCounts = counts;
  }

  getSummary(): { total: number; sources: Record<ParkingSourceId, number> } {
    return {
      total: this.parkings.length,
      sources: { ...this.sourceCounts },
    };
  }

  getParkingById(id: string): ParkingRecord | undefined {
    return this.byId.get(id);
  }

  getParkingsInBounds(bbox: BoundingBox, maxResults = 300): ParkingsResponse {
    const matching: ParkingRecord[] = [];
    for (const p of this.parkings) {
      if (
        p.lat >= bbox.minLat &&
        p.lat <= bbox.maxLat &&
        p.lon >= bbox.minLon &&
        p.lon <= bbox.maxLon
      ) {
        matching.push(p);
        if (matching.length >= maxResults) break;
      }
    }
    return {
      total: matching.length,
      sources: { ...this.sourceCounts },
      parkings: matching,
    };
  }

  searchParkings(query: string, refLat?: number, refLon?: number, limit = 8): ParkingRecord[] {
    const q = query.trim().toLowerCase();
    if (q.length < 2) return [];

    const scored: Array<{ score: number; rec: ParkingRecord }> = [];
    for (const rec of this.parkings) {
      const nameL = rec.name.toLowerCase();
      const cityL = rec.city.toLowerCase();
      const addrL = (rec.address ?? '').toLowerCase();
      const opL = (rec.operator ?? '').toLowerCase();

      if (!nameL.includes(q) && !cityL.includes(q) && !addrL.includes(q) && !opL.includes(q)) {
        continue;
      }

      let score = 0;
      if (nameL.startsWith(q)) score += 60;
      else if (cityL.startsWith(q)) score += 50;
      else if (nameL.includes(q)) score += 35;
      else if (cityL.includes(q)) score += 25;
      else score += 10;

      if (refLat !== undefined && refLon !== undefined) {
        const km = haversineDistanceMeters(refLat, refLon, rec.lat, rec.lon) / 1000;
        score += Math.max(0, 30 - Math.min(30, km * 0.25));
      }

      scored.push({ score, rec });
    }

    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, limit).map((s) => s.rec);
  }
}
