import { parse as parseHtml, type HTMLElement } from 'node-html-parser';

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
  vettoreImg: string | null;
  categoria: string;
  categoriaImg: string | null;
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
  avvisi: string[];
  count: number;
  trains: RfiTrainEntry[];
}

const RFI_HOME_URL = 'https://iechub.rfi.it/ArriviPartenze/ArrivalsDepartures/';
const RFI_MONITOR_BASE = 'https://iechub.rfi.it/ArriviPartenze/ArrivalsDepartures/Monitor';

export const RFI_DEMO_STATION_IDS = [1728, 2876, 2416, 1888, 3009, 683, 116] as const;

const STATIONS_TTL_MS = 24 * 60 * 60 * 1000; // 24h
const BOARD_TTL_MS = 45 * 1000; // 45s fresh cache
const BOARD_SWR_MAX_MS = 10 * 60 * 1000; // 10m stale-while-revalidate window
const MAX_BOARD_CACHE_ENTRIES = 32; // bounded LRU for 1 GiB VM
const DEMO_PREWARM_INTERVAL_MS = 4 * 60 * 1000; // 4m background refresh
const FETCH_TIMEOUT_MS = 25_000; // big hubs like Milano P. Garibaldi can take 10-20s on RFI

function cleanText(raw: string | undefined | null): string {
  if (!raw) return '';
  return raw.replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
}

function pickCell(row: HTMLElement, selectors: string[]): HTMLElement | null {
  for (const sel of selectors) {
    const el = row.querySelector(sel);
    if (el) return el;
  }
  return null;
}

/**
 * Resilient, low-memory RFI Arrivi & Partenze DOM parser (node-html-parser)
 * with bounded LRU + Stale-While-Revalidate cache and in-flight deduplication.
 */
export class RfiStationService {
  private stations: RfiStationEntry[] = [];
  private stationNameById = new Map<number, string>();
  private stationsFetchedAt = 0;
  private inFlightStations: Promise<RfiStationEntry[]> | null = null;

  private boardCache = new Map<string, RfiBoardResult>();
  private inFlightBoards = new Map<string, Promise<RfiBoardResult>>();
  private prewarmStarted = false;
  private prewarmDelayTimer: ReturnType<typeof setTimeout> | null = null;
  private prewarmInterval: ReturnType<typeof setInterval> | null = null;
  private demoRefreshRunning = false;

  startDemoPrewarm(placeIds: readonly number[] = RFI_DEMO_STATION_IDS): void {
    if (this.prewarmStarted) return;
    this.prewarmStarted = true;
    const runPass = async () => {
      if (this.demoRefreshRunning) return;
      this.demoRefreshRunning = true;
      try {
        void this.ensureStations().catch(() => {});
        const queue = [...placeIds];
        const worker = async () => {
          while (queue.length > 0) {
            const id = queue.shift();
            if (!id) continue;
            try {
              await this.getMonitor(id, false, true);
            } catch {
              // ignore transient upstream RFI error
            }
          }
        };
        await Promise.all([worker(), worker()]);
      } finally {
        this.demoRefreshRunning = false;
      }
    };

    this.prewarmDelayTimer = setTimeout(() => {
      this.prewarmDelayTimer = null;
      void runPass();
    }, 1_500);
    this.prewarmDelayTimer.unref?.();

    this.prewarmInterval = setInterval(() => {
      void runPass();
    }, DEMO_PREWARM_INTERVAL_MS);
    this.prewarmInterval.unref?.();
  }

  stopDemoPrewarm(): void {
    if (this.prewarmDelayTimer) {
      clearTimeout(this.prewarmDelayTimer);
      this.prewarmDelayTimer = null;
    }
    if (this.prewarmInterval) {
      clearInterval(this.prewarmInterval);
      this.prewarmInterval = null;
    }
    this.prewarmStarted = false;
  }

  getWarmDemoBoards(placeIds: readonly number[] = RFI_DEMO_STATION_IDS): {
    boards: Record<number, RfiBoardResult>;
    pendingIds: number[];
  } {
    const now = Date.now();
    const boards: Record<number, RfiBoardResult> = {};
    const pendingIds: number[] = [];
    const staleToRefresh: number[] = [];

    for (const id of placeIds) {
      const key = `${id}:0`;
      const cached = this.boardCache.get(key);
      if (cached && now - cached.fetchedAt < BOARD_SWR_MAX_MS) {
        this.touchBoardCache(key, cached);
        boards[id] = cached;
        if (now - cached.fetchedAt >= BOARD_TTL_MS) {
          staleToRefresh.push(id);
        }
      } else {
        pendingIds.push(id);
        staleToRefresh.push(id);
      }
    }

    if (staleToRefresh.length > 0 && !this.demoRefreshRunning) {
      this.demoRefreshRunning = true;
      const queue = [...staleToRefresh];
      const worker = async () => {
        while (queue.length > 0) {
          const id = queue.shift();
          if (!id) continue;
          try {
            await this.triggerBoardFetch(`${id}:0`, id, false, this.boardCache.get(`${id}:0`));
          } catch {
            // ignore transient upstream error
          }
        }
      };
      void Promise.all([worker(), worker()]).finally(() => {
        this.demoRefreshRunning = false;
      });
    }

    return { boards, pendingIds };
  }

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
    const root = parseHtml(html, {
      lowerCaseTagName: true,
      comment: false,
      blockTextElements: { script: false, style: false, noscript: false },
    });

    const selectEl = root.querySelector('#ElencoLocalita') ?? root.querySelector('select[name="PlaceId"]');
    const options = selectEl ? selectEl.querySelectorAll('option') : root.querySelectorAll('select option');

    const result: RfiStationEntry[] = [];
    for (const opt of options) {
      const id = Number(opt.getAttribute('value'));
      const name = cleanText(opt.text);
      if (Number.isInteger(id) && id > 0 && name) {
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
        'MILANO PORTA GARIBALDI',
        'ROMA TERMINI',
        'BOLOGNA CENTRALE',
        'FIRENZE S. M. NOVELLA',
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
    }

    const merged = [...exact, ...prefix, ...wordPrefix, ...contains].slice(0, cappedLimit);
    return { total: list.length, stations: merged };
  }

  async getMonitor(placeId: number, arrivals: boolean, forceRefresh = false): Promise<RfiBoardResult> {
    if (!Number.isInteger(placeId) || placeId <= 0) {
      throw new Error('placeId non valido');
    }

    const key = `${placeId}:${arrivals ? '1' : '0'}`;
    const now = Date.now();
    const cached = this.boardCache.get(key);

    if (!forceRefresh && cached) {
      const age = now - cached.fetchedAt;
      if (age < BOARD_TTL_MS) {
        this.touchBoardCache(key, cached);
        return cached;
      }
      // Stale-while-revalidate: serve immediately & refresh in background
      if (age < BOARD_SWR_MAX_MS) {
        this.touchBoardCache(key, cached);
        void this.triggerBoardFetch(key, placeId, arrivals).catch(() => {});
        return cached;
      }
    }

    return this.triggerBoardFetch(key, placeId, arrivals, cached);
  }

  private triggerBoardFetch(
    key: string,
    placeId: number,
    arrivals: boolean,
    fallback?: RfiBoardResult,
  ): Promise<RfiBoardResult> {
    const existingFlight = this.inFlightBoards.get(key);
    if (existingFlight) return existingFlight;

    const promise = this.fetchAndParseMonitor(placeId, arrivals)
      .then((board) => {
        this.setBoardCache(key, board);
        return board;
      })
      .catch((err) => {
        if (fallback && Date.now() - fallback.fetchedAt < BOARD_SWR_MAX_MS) {
          return fallback;
        }
        throw err;
      })
      .finally(() => {
        this.inFlightBoards.delete(key);
      });

    this.inFlightBoards.set(key, promise);
    return promise;
  }

  private touchBoardCache(key: string, value: RfiBoardResult): void {
    this.boardCache.delete(key);
    this.boardCache.set(key, value);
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

    const rawHtml = await res.text();
    const root = parseHtml(rawHtml, {
      lowerCaseTagName: true,
      comment: false,
      blockTextElements: { script: false, style: false, noscript: false },
    });

    const titleText = cleanText(root.querySelector('title')?.text);
    const titleStation = titleText.replace(/^Stazione di\s+/i, '').trim();
    const stationName =
      titleStation ||
      cleanText(root.querySelector('#nomeStazioneId')?.text) ||
      this.stationNameById.get(placeId) ||
      `Stazione #${placeId}`;

    const lastUpdateText = cleanText(root.querySelector('#UltimoaggiData, #lastUpdateId')?.text);
    const updMatch = lastUpdateText.match(/(\d{2}\/\d{2}\/\d{4})\s+alle ore\s+(\d{2}:\d{2}:\d{2})/i);
    const updatedAt = updMatch ? `${updMatch[1]} ${updMatch[2]}` : null;

    // Extract station-level yellow "Avvisi" notices (#barraInformazioneId / #barraInfoStazioneId)
    const avvisiSet = new Set<string>();
    const avvisiNodes = root.querySelectorAll(
      '#barraInformazioneId .marqueeinfosupp div, #barraInfoStazioneId .marqueeinfosupp div, #barraInformazioneId .footer div',
    );
    for (const node of avvisiNodes) {
      // Skip wrapper divs if they have child divs with the actual text
      if (node.querySelector('div')) continue;
      const txt = cleanText(node.text);
      if (txt && txt.length > 3) avvisiSet.add(txt);
    }
    if (avvisiSet.size === 0) {
      const fallbackFooter = cleanText(root.querySelector('#barraInformazioneId .footer, #barraInfoStazioneId .footer')?.text);
      if (fallbackFooter && fallbackFooter.length > 3) avvisiSet.add(fallbackFooter);
    }
    const avvisi = Array.from(avvisiSet);

    // Extract rows from #bodyTabId (with resilient fallback to table#monitor tbody)
    const rows =
      root.querySelectorAll('#bodyTabId tr').length > 0
        ? root.querySelectorAll('#bodyTabId tr')
        : root.querySelectorAll('table#monitor tbody tr, table.monitors tbody tr');

    const trains: RfiTrainEntry[] = [];

    for (const row of rows) {
      const vettoreCell = pickCell(row, ['#RVettore', 'td[headers="HVettore"]', 'td.Vettore_classtd']);
      const catCell = pickCell(row, ['#RCategoria', 'td[headers="HCategoria"]', 'td.Categoria_classtd']);
      const trenoCell = pickCell(row, ['#RTreno', 'td[headers="HTreno"]']);
      const stazioneCell = pickCell(row, ['#RStazione', 'td[headers="HStazione"]', 'td.Stazione_classtd']);
      const orarioCell = pickCell(row, ['#ROrario', 'td[headers="HOrario"]', 'td.Orario_classtd']);
      const ritardoCell = pickCell(row, ['#RRitardo', 'td[headers="HRitardo"]', 'td.Ritardo_classtd']);
      const binarioCell = pickCell(row, ['#RBinario', 'td[headers="HBinario"]', 'td.Binario_classtd']);
      const lampCell = pickCell(row, ['#RExLampeggio', 'td[headers="HInArrivo"]', 'td.ExLampeggio_classtd']);
      const detCell = pickCell(row, ['#RDettagli', 'td[headers="HDettagli"]', 'td.Dettagli_classtd']);

      const normalizeImgSrc = (src: string | undefined): string | null => {
        if (!src) return null;
        const s = src.trim();
        if (!s) return null;
        if (s.startsWith('data:image/') || s.startsWith('http://') || s.startsWith('https://')) return s;
        if (s.startsWith('/')) return `https://iechub.rfi.it${s}`;
        return null;
      };

      const vettoreImgEl = vettoreCell?.querySelector('img');
      const catImgEl = catCell?.querySelector('img');
      const vettore = cleanText(vettoreImgEl?.getAttribute('alt')) || cleanText(vettoreCell?.text);
      const vettoreImg = normalizeImgSrc(vettoreImgEl?.getAttribute('src'));
      const catAlt = cleanText(catImgEl?.getAttribute('alt')) || cleanText(catCell?.text);
      const categoria = catAlt.replace(/^Categoria\s+/i, '').trim();
      const categoriaImg = normalizeImgSrc(catImgEl?.getAttribute('src'));
      const numero = cleanText(trenoCell?.text) || cleanText(row.getAttribute('id'));
      const destinazione = cleanText(stazioneCell?.text);
      const orario = cleanText(orarioCell?.text);
      const ritardoRaw = cleanText(ritardoCell?.text);
      const ritardo = ritardoRaw || null;
      const binarioRaw = cleanText(binarioCell?.text);
      const binario = binarioRaw || null;
      const lampAlt = cleanText(lampCell?.querySelector('img')?.getAttribute('alt'));
      const inPartenza = /^s[iì]$/i.test(lampAlt);

      let fermate: RfiTrainStop[] = [];
      let noteParts: string[] = [];

      if (detCell) {
        const titles = detCell.querySelectorAll('.titoloInfoAggiuntive');
        const bodies = detCell.querySelectorAll('.testoinfoaggiuntive');
        const pairCount = Math.min(titles.length, bodies.length);
        for (let i = 0; i < pairCount; i++) {
          const title = cleanText(titles[i].text);
          const body = cleanText(bodies[i].text);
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
          } else {
            noteParts.push(body);
          }
        }
      }

      if (!numero && !destinazione) continue;

      trains.push({
        vettore,
        vettoreImg,
        categoria,
        categoriaImg,
        numero,
        destinazione,
        orario,
        ritardo,
        binario,
        inPartenza,
        fermate,
        note: noteParts.length > 0 ? noteParts.join(' · ') : null,
      });
    }

    return {
      placeId,
      stationName,
      arrivals,
      updatedAt,
      fetchedAt: Date.now(),
      avvisi,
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
