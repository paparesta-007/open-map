export interface RfiStationEntry {
  id: number;
  name: string;
}

export interface RfiTrainStop {
  stazione: string;
  orario: string | null;
}

export interface RfiTrainEntry {
  vettore: string;
  categoria: string;
  numero: string;
  destinazione: string;
  orario: string;
  ritardo: string | null;
  binario: string | null;
  inPartenza: boolean;
  fermate: RfiTrainStop[];
  note: string | null;
}

export interface RfiBoardResult {
  placeId: number;
  stationName: string;
  arrivals: boolean;
  updatedAt: string | null;
  fetchedAt: number;
  count: number;
  trains: RfiTrainEntry[];
}

const RFI_HOME_URL = 'https://iechub.rfi.it/ArriviPartenze/ArrivalsDepartures/';
const RFI_MONITOR_BASE = 'https://iechub.rfi.it/ArriviPartenze/ArrivalsDepartures/Monitor';

const STATIONS_TTL_MS = 24 * 60 * 60 * 1000; // 24h
const BOARD_TTL_MS = 20 * 1000; // 20s live cache
const BOARD_STALE_MAX_MS = 2 * 60 * 1000; // 2m fallback on upstream error
const MAX_BOARD_CACHE_ENTRIES = 16; // ~6 MB max board cache on 1 GiB VM
const FETCH_TIMEOUT_MS = 15_000;

function decodeHtmlEntities(raw: string): string {
  if (!raw) return '';
  return raw
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&apos;|&#39;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripTagsAndDecode(raw: string): string {
  if (!raw) return '';
  return decodeHtmlEntities(raw.replace(/<[^>]*>/g, ' '));
}

/**
 * Low-memory RFI Arrivi & Partenze scraper + bounded LRU/TTL cache.
 * - Stations directory (~2,437 stations): lazy-loaded once/24h (~150 KB RAM).
 * - Monitor boards: bounded 24-entry LRU cache with 20s TTL + in-flight dedup.
 * - Immediately strips base64 data URIs before parsing so V8 never pins 350 KB HTML buffers.
 */
export class RfiStationService {
  private stations: RfiStationEntry[] = [];
  private stationNameById = new Map<number, string>();
  private stationsFetchedAt = 0;
  private inFlightStations: Promise<RfiStationEntry[]> | null = null;

  private boardCache = new Map<string, RfiBoardResult>();
  private inFlightBoards = new Map<string, Promise<RfiBoardResult>>();

  async ensureStations(force = false): Promise<RfiStationEntry[]> {
    const now = Date.now();
    if (!force && this.stations.length > 0 && now - this.stationsFetchedAt < STATIONS_TTL_MS) {
      return this.stations;
    }
    if (this.inFlightStations) return this.inFlightStations;

    this.inFlightStations = this.fetchStationsDirectory()
      .then((list) => {
        if (list.length > 0) {
          this.stations = list;
          this.stationNameById.clear();
          for (const s of list) {
            this.stationNameById.set(s.id, s.name);
          }
          this.stationsFetchedAt = Date.now();
        }
        return this.stations;
      })
      .finally(() => {
        this.inFlightStations = null;
      });

    return this.inFlightStations;
  }

  private async fetchStationsDirectory(): Promise<RfiStationEntry[]> {
    const res = await fetch(RFI_HOME_URL, {
      headers: {
        'user-agent': 'Mozilla/5.0 (compatible; LiveTracking/1.0)',
        accept: 'text/html,application/xhtml+xml',
      },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) {
      throw new Error(`RFI home HTTP ${res.status}`);
    }
    const html = await res.text();
    const selectMatch = html.match(/<select[^>]*id=["']ElencoLocalita["'][^>]*>([\s\S]*?)<\/select>/i);
    if (!selectMatch) return [];

    const optionsHtml = selectMatch[1];
    const result: RfiStationEntry[] = [];
    const optRe = /<option\s+value=["'](\d+)["'][^>]*>([\s\S]*?)<\/option>/gi;
    let m: RegExpExecArray | null;
    while ((m = optRe.exec(optionsHtml)) !== null) {
      const id = Number(m[1]);
      const name = decodeHtmlEntities(m[2]);
      if (Number.isFinite(id) && id > 0 && name) {
        result.push({ id, name });
      }
    }
    return result;
  }

  async searchStations(query: string, limit = 25): Promise<{ total: number; stations: RfiStationEntry[] }> {
    const list = await this.ensureStations();
    const cappedLimit = Math.max(1, Math.min(100, limit));
    const q = query.trim().toUpperCase();

    if (!q) {
      const featuredNames = [
        'TORINO PORTA NUOVA',
        'TORINO PORTA SUSA',
        'TORINO LINGOTTO',
        'MILANO CENTRALE',
        'ROMA TERMINI',
        'BOLOGNA CENTRALE',
        'FIRENZE S. M. NOVELLA',
        'FIRENZE SMN',
        'NAPOLI CENTRALE',
        'VENEZIA S. LUCIA',
      ];
      const featured: RfiStationEntry[] = [];
      const seen = new Set<number>();
      for (const target of featuredNames) {
        const found = list.find((s) => s.name === target || s.name.startsWith(target));
        if (found && !seen.has(found.id)) {
          seen.add(found.id);
          featured.push(found);
        }
      }
      return {
        total: list.length,
        stations: (featured.length > 0 ? featured : list).slice(0, cappedLimit),
      };
    }

    const exact: RfiStationEntry[] = [];
    const prefix: RfiStationEntry[] = [];
    const wordPrefix: RfiStationEntry[] = [];
    const contains: RfiStationEntry[] = [];
    const wordRe = new RegExp(`(?:^|\\s|-)${q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);

    for (const s of list) {
      if (s.name === q) {
        exact.push(s);
      } else if (s.name.startsWith(q)) {
        prefix.push(s);
      } else if (wordRe.test(s.name)) {
        wordPrefix.push(s);
      } else if (s.name.includes(q)) {
        contains.push(s);
      }
      if (exact.length + prefix.length >= cappedLimit && exact.length + prefix.length + wordPrefix.length >= cappedLimit) {
        // Still cheap to finish scan or break early once exact+prefix fill limit
      }
    }

    const merged = [...exact, ...prefix, ...wordPrefix, ...contains].slice(0, cappedLimit);
    return { total: list.length, stations: merged };
  }

  async getMonitor(placeId: number, arrivals: boolean): Promise<RfiBoardResult> {
    if (!Number.isInteger(placeId) || placeId <= 0) {
      throw new Error('placeId non valido');
    }

    const key = `${placeId}:${arrivals ? '1' : '0'}`;
    const now = Date.now();
    const cached = this.boardCache.get(key);
    if (cached && now - cached.fetchedAt < BOARD_TTL_MS) {
      // Refresh LRU order
      this.boardCache.delete(key);
      this.boardCache.set(key, cached);
      return cached;
    }

    const existingFlight = this.inFlightBoards.get(key);
    if (existingFlight) return existingFlight;

    const promise = this.fetchAndParseMonitor(placeId, arrivals)
      .then((board) => {
        this.setBoardCache(key, board);
        return board;
      })
      .catch((err) => {
        if (cached && Date.now() - cached.fetchedAt < BOARD_STALE_MAX_MS) {
          return cached;
        }
        throw err;
      })
      .finally(() => {
        this.inFlightBoards.delete(key);
      });

    this.inFlightBoards.set(key, promise);
    return promise;
  }

  private setBoardCache(key: string, value: RfiBoardResult): void {
    if (this.boardCache.has(key)) {
      this.boardCache.delete(key);
    }
    this.boardCache.set(key, value);
    while (this.boardCache.size > MAX_BOARD_CACHE_ENTRIES) {
      const oldestKey = this.boardCache.keys().next().value;
      if (oldestKey === undefined) break;
      this.boardCache.delete(oldestKey);
    }
  }

  private async fetchAndParseMonitor(placeId: number, arrivals: boolean): Promise<RfiBoardResult> {
    const url = `${RFI_MONITOR_BASE}?placeId=${placeId}&arrivals=${arrivals ? 'True' : 'False'}`;
    const res = await fetch(url, {
      headers: {
        'user-agent': 'Mozilla/5.0 (compatible; LiveTracking/1.0)',
        accept: 'text/html,application/xhtml+xml',
      },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) {
      throw new Error(`RFI monitor HTTP ${res.status}`);
    }

    // Drop embedded base64 GIFs/PNGs immediately to minimize string retention
    const rawHtml = (await res.text()).replace(/src=["']data:[^"']*["']/gi, '');

    const titleMatch = rawHtml.match(/<title>\s*Stazione di\s*([\s\S]*?)\s*<\/title>/i);
    const stationName =
      (titleMatch ? decodeHtmlEntities(titleMatch[1]) : '') ||
      this.stationNameById.get(placeId) ||
      `Stazione #${placeId}`;

    const updatedMatch = rawHtml.match(
      /aggiornato il\s*<\/span>\s*([\d/]+)\s*<span[^>]*>\s*alle ore\s*<\/span>\s*([\d:]+)/i,
    );
    const updatedAt = updatedMatch ? `${updatedMatch[1].trim()} ${updatedMatch[2].trim()}` : null;

    const tbodyMatch = rawHtml.match(/<tbody[^>]*id=["']bodyTabId["'][^>]*>([\s\S]*?)<\/tbody>/i);
    const tbody = tbodyMatch?.[1] || '';

    const trains: RfiTrainEntry[] = [];
    const rowRe = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
    let rowMatch: RegExpExecArray | null;

    while ((rowMatch = rowRe.exec(tbody)) !== null) {
      const tr = rowMatch[1];
      const td = (id: string): string => {
        const m = tr.match(new RegExp(`<td[^>]*id=["']${id}["'][^>]*>([\\s\\S]*?)<\\/td>`, 'i'));
        return m ? m[1] : '';
      };

      const vettore = decodeHtmlEntities(td('RVettore').match(/alt=["']([^"']*)["']/i)?.[1] || '');
      const catAlt = decodeHtmlEntities(td('RCategoria').match(/alt=["']([^"']*)["']/i)?.[1] || '');
      const categoria = catAlt.replace(/^Categoria\s+/i, '').trim();
      const numero = stripTagsAndDecode(td('RTreno'));
      const destinazione = stripTagsAndDecode(td('RStazione'));
      const orario = stripTagsAndDecode(td('ROrario'));
      const ritardoRaw = stripTagsAndDecode(td('RRitardo'));
      const ritardo = ritardoRaw || null;
      const binarioRaw = stripTagsAndDecode(td('RBinario'));
      const binario = binarioRaw || null;
      const inPartenza = /alt=["']Si["']/i.test(td('RExLampeggio'));

      const det = td('RDettagli');
      let fermate: RfiTrainStop[] = [];
      let note: string | null = null;

      const infoRe =
        /<div class=["']titoloInfoAggiuntive["'][^>]*>([\s\S]*?)<\/div>\s*<div class=["']testoinfoaggiuntive["'][^>]*>([\s\S]*?)<\/div>/gi;
      let infoMatch: RegExpExecArray | null;
      while ((infoMatch = infoRe.exec(det)) !== null) {
        const title = stripTagsAndDecode(infoMatch[1]);
        const body = stripTagsAndDecode(infoMatch[2]);
        if (!body) continue;
        if (/fermate/i.test(title)) {
          fermate = body
            .replace(/^FERMA A:\s*/i, '')
            .split(/\s+-\s+/)
            .filter(Boolean)
            .map((part) => {
              const pm = part.match(/^(.*?)\s*\(([^)]+)\)\s*$/);
              return pm
                ? { stazione: pm[1].trim(), orario: pm[2].trim() }
                : { stazione: part.trim(), orario: null };
            });
        } else if (/informazioni/i.test(title)) {
          note = body;
        }
      }

      if (!numero && !destinazione) continue;

      trains.push({
        vettore,
        categoria,
        numero,
        destinazione,
        orario,
        ritardo,
        binario,
        inPartenza,
        fermate,
        note,
      });
    }

    return {
      placeId,
      stationName,
      arrivals,
      updatedAt,
      fetchedAt: Date.now(),
      count: trains.length,
      trains,
    };
  }

  getCacheStats() {
    return {
      stationsCount: this.stations.length,
      boardCacheEntries: this.boardCache.size,
      maxBoardCacheEntries: MAX_BOARD_CACHE_ENTRIES,
    };
  }
}
