import type {
  BoundingBox,
  FuelPriceEntry,
  FuelStationRecord,
  FuelStationsResponse,
} from '../types.js';
import { haversineDistanceMeters } from '../utils/geo.js';

const MIMIT_STATIONS_URL =
  'https://www.mimit.gov.it/images/exportCSV/anagrafica_impianti_attivi.csv';
const MIMIT_PRICES_URL = 'https://www.mimit.gov.it/images/exportCSV/prezzo_alle_8.csv';
const MIMIT_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'text/csv,text/plain,*/*',
};

const REFRESH_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6 hours
const FUEL_PRIORITY: Record<string, number> = {
  Benzina: 0,
  Gasolio: 1,
  GPL: 2,
  Metano: 3,
};

function cleanCell(raw?: string): string {
  if (!raw) return '';
  return raw.replace(/\t+/g, ' ').replace(/\s+/g, ' ').trim();
}

function detectDelimiter(headerLine: string): string {
  const pipes = (headerLine.match(/\|/g) ?? []).length;
  const semis = (headerLine.match(/;/g) ?? []).length;
  if (pipes >= semis && pipes >= 2) return '|';
  if (semis >= 2) return ';';
  return '|';
}

function parseExtractionDate(firstLine?: string): string | undefined {
  if (!firstLine) return undefined;
  const m = firstLine.match(/(\d{4}-\d{2}-\d{2}|\d{2}\/\d{2}\/\d{4})/);
  return m ? m[1] : firstLine.trim() || undefined;
}

export function normalizeFuelCategory(desc: string): string {
  const lower = desc.trim().toLowerCase();
  if (lower === 'benzina' || lower.startsWith('benzina ')) return 'Benzina';
  if (
    lower === 'gasolio' ||
    lower === 'diesel' ||
    lower.includes('blue diesel') ||
    lower.includes('hi-q diesel') ||
    lower.includes('excellium diesel') ||
    lower.includes('diesel supreme') ||
    lower.includes('hvo')
  ) {
    return lower === 'gasolio' ? 'Gasolio' : cleanCell(desc);
  }
  if (lower === 'gpl') return 'GPL';
  if (lower === 'metano' || lower.includes('gnl') || lower.includes('lng') || lower.includes('cng')) {
    return lower === 'metano' ? 'Metano' : cleanCell(desc);
  }
  return cleanCell(desc);
}

export interface ParsedStationsResult {
  extractedAt?: string;
  stationsById: Map<string, FuelStationRecord>;
}

export function parseMimitStationsCsv(rawCsv: string): ParsedStationsResult {
  const lines = rawCsv.split(/\r?\n/);
  const stationsById = new Map<string, FuelStationRecord>();
  let headerIdx = -1;
  let delimiter = '|';
  let extractedAt: string | undefined;

  for (let i = 0; i < Math.min(5, lines.length); i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    if (trimmed.includes('idImpianto')) {
      headerIdx = i;
      delimiter = detectDelimiter(trimmed);
      break;
    }
    if (!extractedAt) extractedAt = parseExtractionDate(trimmed);
  }

  if (headerIdx < 0) return { extractedAt, stationsById };

  const headers = lines[headerIdx].split(delimiter).map((h) => h.trim());
  const col = (name: string) => headers.indexOf(name);
  const idIdx = col('idImpianto');
  const opIdx = col('Gestore');
  const brandIdx = col('Bandiera');
  const typeIdx = col('Tipo Impianto');
  const nameIdx = col('Nome Impianto');
  const addrIdx = col('Indirizzo');
  const cityIdx = col('Comune');
  const provIdx = col('Provincia');
  const latIdx = col('Latitudine');
  const lonIdx = col('Longitudine');

  if (idIdx < 0 || latIdx < 0 || lonIdx < 0) return { extractedAt, stationsById };

  for (let i = headerIdx + 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line || line.length < 6) continue;
    const cols = line.split(delimiter);
    const id = cleanCell(cols[idIdx]);
    if (!id) continue;

    const rawLat = cleanCell(cols[latIdx]).replace(',', '.');
    const rawLon = cleanCell(cols[lonIdx]).replace(',', '.');
    const lat = Number(rawLat);
    const lon = Number(rawLon);
    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lon) ||
      lat < 34 ||
      lat > 48.5 ||
      lon < 5 ||
      lon > 20
    ) {
      continue;
    }

    const brand = cleanCell(cols[brandIdx]) || 'Pompe Bianche';
    const name = cleanCell(cols[nameIdx]) || brand;

    stationsById.set(id, {
      id,
      operator: cleanCell(cols[opIdx]),
      brand,
      stationType: cleanCell(cols[typeIdx]) || 'Stradale',
      name,
      address: cleanCell(cols[addrIdx]),
      city: cleanCell(cols[cityIdx]),
      province: cleanCell(cols[provIdx]),
      lat,
      lon,
      prices: [],
    });
  }

  return { extractedAt, stationsById };
}

export function parseMimitPricesCsv(
  rawCsv: string,
  stationsById: Map<string, FuelStationRecord>,
): string | undefined {
  const lines = rawCsv.split(/\r?\n/);
  let headerIdx = -1;
  let delimiter = '|';
  let extractedAt: string | undefined;

  for (let i = 0; i < Math.min(5, lines.length); i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    if (trimmed.includes('idImpianto') && trimmed.includes('prezzo')) {
      headerIdx = i;
      delimiter = detectDelimiter(trimmed);
      break;
    }
    if (!extractedAt) extractedAt = parseExtractionDate(trimmed);
  }

  if (headerIdx < 0) return extractedAt;

  const headers = lines[headerIdx].split(delimiter).map((h) => h.trim());
  const idIdx = headers.indexOf('idImpianto');
  const fuelIdx = headers.indexOf('descCarburante');
  const priceIdx = headers.indexOf('prezzo');
  const selfIdx = headers.indexOf('isSelf');
  const dtIdx = headers.indexOf('dtComu');

  if (idIdx < 0 || fuelIdx < 0 || priceIdx < 0) return extractedAt;

  for (let i = headerIdx + 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line || line.length < 6) continue;
    const cols = line.split(delimiter);
    const id = cleanCell(cols[idIdx]);
    const station = stationsById.get(id);
    if (!station) continue;

    const price = Number(cleanCell(cols[priceIdx]).replace(',', '.'));
    if (!Number.isFinite(price) || price <= 0.3 || price >= 6) continue;

    const fuel = cleanCell(cols[fuelIdx]);
    if (!fuel) continue;

    const entry: FuelPriceEntry = {
      fuel,
      price,
      isSelf: cleanCell(cols[selfIdx]) === '1',
      updatedAt: dtIdx >= 0 ? cleanCell(cols[dtIdx]) || undefined : undefined,
    };
    station.prices.push(entry);
  }

  for (const station of stationsById.values()) {
    if (station.prices.length > 1) {
      station.prices.sort((a, b) => {
        const pa = FUEL_PRIORITY[normalizeFuelCategory(a.fuel)] ?? 99;
        const pb = FUEL_PRIORITY[normalizeFuelCategory(b.fuel)] ?? 99;
        if (pa !== pb) return pa - pb;
        if (a.isSelf !== b.isSelf) return a.isSelf ? -1 : 1;
        return a.price - b.price;
      });
    }
  }

  return extractedAt;
}

export class FuelPriceService {
  private stations: FuelStationRecord[] = [];
  private stationsById = new Map<string, FuelStationRecord>();
  private extractedAt?: string;
  private refreshTimer?: NodeJS.Timeout;
  private inFlightRefresh?: Promise<void>;
  private stopped = false;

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

  seedStations(stations: FuelStationRecord[], extractedAt?: string): void {
    this.stations = stations;
    this.stationsById = new Map(stations.map((s) => [s.id, s]));
    this.extractedAt = extractedAt;
  }

  async refresh(): Promise<void> {
    if (this.stopped) return;
    if (this.inFlightRefresh) return this.inFlightRefresh;

    this.inFlightRefresh = (async () => {
      try {
        const [stRes, prRes] = await Promise.all([
          fetch(MIMIT_STATIONS_URL, {
            headers: MIMIT_HEADERS,
            signal: AbortSignal.timeout(25_000),
          }),
          fetch(MIMIT_PRICES_URL, {
            headers: MIMIT_HEADERS,
            signal: AbortSignal.timeout(25_000),
          }),
        ]);
        if (!stRes.ok || !prRes.ok) {
          console.warn(
            `[FuelPriceService] MIMIT HTTP ${stRes.status}/${prRes.status}`,
          );
          return;
        }
        const [stText, prText] = await Promise.all([stRes.text(), prRes.text()]);
        const parsed = parseMimitStationsCsv(stText);
        const priceDate = parseMimitPricesCsv(prText, parsed.stationsById);

        const activeStations: FuelStationRecord[] = [];
        for (const s of parsed.stationsById.values()) {
          if (s.prices.length > 0) activeStations.push(s);
        }
        if (activeStations.length > 0 && !this.stopped) {
          this.seedStations(activeStations, priceDate || parsed.extractedAt);
          console.log(
            `[FuelPriceService] Caricati ${activeStations.length} distributori MIMIT (estrazione ${this.extractedAt ?? 'n/d'})`,
          );
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(`[FuelPriceService] Impossibile scaricare CSV MIMIT: ${msg}`);
      } finally {
        this.inFlightRefresh = undefined;
        if (!this.stopped && this.stations.length === 0) {
          const retryTimer = setTimeout(() => {
            if (!this.stopped && this.stations.length === 0) {
              void this.refresh();
            }
          }, 60_000);
          retryTimer.unref();
        }
      }
    })();

    return this.inFlightRefresh;
  }

  getStationById(id: string): FuelStationRecord | undefined {
    return this.stationsById.get(id);
  }

  findNearestStation(
    lat: number,
    lon: number,
    maxDistMeters = 140,
  ): FuelStationRecord | undefined {
    let best: FuelStationRecord | undefined;
    let bestDist = maxDistMeters;
    const degTol = (maxDistMeters / 111_000) * 1.4;
    for (const s of this.stations) {
      if (Math.abs(s.lat - lat) > degTol || Math.abs(s.lon - lon) > degTol * 1.5) continue;
      const d = haversineDistanceMeters(lat, lon, s.lat, s.lon);
      if (d <= bestDist) {
        bestDist = d;
        best = s;
      }
    }
    return best;
  }

  getStationsInBounds(
    bbox: BoundingBox,
    options?: {
      maxStations?: number;
      fuelType?: string;
      selfOnly?: boolean;
    },
  ): FuelStationsResponse {
    const latSpan = Math.abs(bbox.maxLat - bbox.minLat);
    const lonSpan = Math.abs(bbox.maxLon - bbox.minLon);
    if (latSpan > 2.8 || lonSpan > 3.6) {
      return {
        extractedAt: this.extractedAt,
        totalStations: this.stations.length,
        stations: [],
      };
    }

    const maxStations = Math.min(500, Math.max(20, options?.maxStations ?? 240));
    const fuelFilter = options?.fuelType?.trim().toLowerCase() || '';
    const selfOnly = Boolean(options?.selfOnly);

    const centerLat = (bbox.minLat + bbox.maxLat) / 2;
    const centerLon = (bbox.minLon + bbox.maxLon) / 2;

    const matching: Array<{ station: FuelStationRecord; distSq: number; bestPrice: number }> = [];
    for (const s of this.stations) {
      if (
        s.lat < bbox.minLat ||
        s.lat > bbox.maxLat ||
        s.lon < bbox.minLon ||
        s.lon > bbox.maxLon
      ) {
        continue;
      }
      let bestPrice = Infinity;
      for (const p of s.prices) {
        if (selfOnly && !p.isSelf) continue;
        if (fuelFilter) {
          const norm = normalizeFuelCategory(p.fuel).toLowerCase();
          if (!norm.includes(fuelFilter) && !p.fuel.toLowerCase().includes(fuelFilter)) continue;
        }
        if (p.price < bestPrice) bestPrice = p.price;
      }
      if ((fuelFilter || selfOnly) && !Number.isFinite(bestPrice)) continue;

      const dLat = s.lat - centerLat;
      const dLon = s.lon - centerLon;
      matching.push({ station: s, distSq: dLat * dLat + dLon * dLon, bestPrice });
    }

    matching.sort((a, b) => a.distSq - b.distSq);

    return {
      extractedAt: this.extractedAt,
      totalStations: this.stations.length,
      stations: matching.slice(0, maxStations).map((m) => m.station),
    };
  }

  searchStations(query: string, lat?: number, lon?: number, limit = 8): FuelStationRecord[] {
    const q = query.trim().toLowerCase();
    if (q.length < 2) return [];
    const tokens = q.split(/\s+/).filter(Boolean);
    const hits: Array<{ station: FuelStationRecord; score: number }> = [];

    for (const s of this.stations) {
      const hay = `${s.brand} ${s.name} ${s.address} ${s.city} ${s.province}`.toLowerCase();
      if (!tokens.every((t) => hay.includes(t))) continue;

      let score = 0;
      if (s.city.toLowerCase().startsWith(q)) score += 40;
      if (s.brand.toLowerCase().includes(q)) score += 20;
      if (lat !== undefined && lon !== undefined) {
        const km = haversineDistanceMeters(lat, lon, s.lat, s.lon) / 1000;
        score -= Math.min(35, km * 0.25);
      }
      hits.push({ station: s, score });
    }

    hits.sort((a, b) => b.score - a.score);
    return hits.slice(0, limit).map((h) => h.station);
  }

  getExtractedAt(): string | undefined {
    return this.extractedAt;
  }
}
