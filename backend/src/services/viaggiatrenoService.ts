const VIAGGIATRENO_BASE =
  'http://www.viaggiatreno.it/infomobilitamobile/resteasy/viaggiatreno';
const VIAGGIATRENO_SMART_CARING_URL =
  'http://www.viaggiatreno.it/infomobilitamobile/resteasy/news/smartcaring';
const VIAGGIATRENO_WEB_BASE =
  'http://www.viaggiatreno.it/infomobilitamobile/pages/cercaTreno/cercaTreno.jsp';
const STATION_CACHE_TTL_MS = 24 * 60 * 60_000;
const BOARD_CACHE_TTL_MS = 30_000;
const BOARD_STALE_MAX_MS = 5 * 60_000;
const SMART_CARING_CACHE_TTL_MS = 120_000;
const TIMEOUT_MS = 1800;
const DETAIL_TIMEOUT_MS = 3200;

export interface SmartCaringNotice {
  text: string;
  timestampMs?: number;
}

export interface ViaggiatrenoTrainHint {
  trainNumber: string;
  category?: string;
  platform?: string;
  scheduledPlatform?: string;
  confirmedPlatform?: string;
  isPlatformConfirmed?: boolean;
  atPlatform?: boolean;
  delayMin?: number;
  delaySec?: number;
  scheduledTimeMs?: number;
  realTimeMs?: number;
  cancelled?: boolean;
  arrived?: boolean;
  origin?: string;
  destination?: string;
  board?: 'departure' | 'arrival' | 'through';
}

export interface ViaggiatrenoDetailedStatus {
  trainNumber: string;
  category?: string;
  origin?: string;
  originCode?: string;
  departureEpochMs?: number;
  destination?: string;
  delaySec?: number;
  cancelled?: boolean;
  arrived?: boolean;
  lastDetectedStopName?: string;
  lastDetectedTimeMs?: number;
  officialNotice?: string;
  anomalyType?: string;
  viaggiatrenoUrl?: string;
  smartCaringNotices?: SmartCaringNotice[];
  stops: Array<{
    name: string;
    scheduledTimeMs?: number;
    realTimeMs?: number;
    scheduledArrivalMs?: number;
    realArrivalMs?: number;
    scheduledDepartureMs?: number;
    realDepartureMs?: number;
    delaySec?: number;
    platform?: string;
    scheduledPlatform?: string;
    confirmedPlatform?: string;
    isPlatformConfirmed?: boolean;
  }>;
}

interface CachedBoard {
  byTrainNum: Map<string, ViaggiatrenoTrainHint>;
  expiresAt: number;
}

const EXONYM_TO_ITALIAN: Record<string, string> = {
  turin: 'torino',
  milan: 'milano',
  mailand: 'milano',
  rome: 'roma',
  rom: 'roma',
  venice: 'venezia',
  venise: 'venezia',
  venedig: 'venezia',
  florence: 'firenze',
  florenz: 'firenze',
  naples: 'napoli',
  neapel: 'napoli',
  genoa: 'genova',
  genes: 'genova',
  genua: 'genova',
  padua: 'padova',
  padoue: 'padova',
  mantua: 'mantova',
  syracuse: 'siracusa',
  bologne: 'bologna',
  verone: 'verona',
  modene: 'modena',
  parme: 'parma',
  pise: 'pisa',
  trente: 'trento',
  bozen: 'bolzano',
};

function normalizeStationKey(name: string): string {
  const cleaned = name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/^(stazione(\s+di)?|gare(\s+de)?|bhf|fs)\s+/i, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  if (!cleaned) return '';
  return cleaned
    .split(' ')
    .map((tok) => EXONYM_TO_ITALIAN[tok] ?? tok)
    .join(' ');
}

const MAX_STATION_CACHE = 2000;
const MAX_BOARD_CACHE = 100;
const MAX_TRAIN_STATUS_CACHE = 200;
const MAX_SMART_CARING_CACHE = 200;

function setBoundedMap<K, V>(map: Map<K, V>, key: K, val: V, max: number): void {
  if (map.has(key)) map.delete(key);
  else if (map.size >= max) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, val);
}

export class ViaggiatrenoService {
  private readonly stationIdCache = new Map<string, { id: string | null; expiresAt: number }>();
  private readonly boardCache = new Map<string, CachedBoard>();
  private readonly inFlightBoards = new Map<string, Promise<Map<string, ViaggiatrenoTrainHint>>>();
  private readonly trainStatusCache = new Map<
    string,
    { status: ViaggiatrenoDetailedStatus | null; expiresAt: number }
  >();
  private readonly smartCaringCache = new Map<
    string,
    { notices: SmartCaringNotice[]; expiresAt: number }
  >();
  private readonly fetchImpl: typeof fetch;
  private cooldownUntil = 0;

  constructor(options?: { fetchFn?: typeof fetch }) {
    this.fetchImpl = options?.fetchFn ?? fetch;
  }

  private setTrainStatusCache(
    key: string,
    entry: { status: ViaggiatrenoDetailedStatus | null; expiresAt: number },
  ): void {
    setBoundedMap(this.trainStatusCache, key, entry, MAX_TRAIN_STATUS_CACHE);
  }

  async resolveStationId(stationName: string): Promise<string | null> {
    if (Date.now() < this.cooldownUntil) return null;
    const normTarget = normalizeStationKey(stationName);
    if (normTarget.length < 2) return null;

    const cached = this.stationIdCache.get(normTarget);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.id;
    }

    try {
      let url = `${VIAGGIATRENO_BASE}/cercaStazione/${encodeURIComponent(normTarget)}`;
      let res = await this.fetchImpl(url, {
        headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      let list = res.ok
        ? ((await res.json()) as Array<{ id?: string; nomeLungo?: string; nomeBreve?: string }>)
        : [];

      // Fallback: if multi-word query returned empty (e.g. "venezia s lucia"), try first word or longest token
      if ((!Array.isArray(list) || list.length === 0) && normTarget.includes(' ')) {
        const tokens = normTarget.split(' ');
        const probes = [
          tokens[0],
          ...tokens.slice(1).sort((a, b) => b.length - a.length),
        ].filter((t, i, arr) => t.length >= 3 && arr.indexOf(t) === i);
        for (const probe of probes) {
          url = `${VIAGGIATRENO_BASE}/cercaStazione/${encodeURIComponent(probe)}`;
          res = await this.fetchImpl(url, {
            headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0' },
            signal: AbortSignal.timeout(TIMEOUT_MS),
          });
          if (res.ok) {
            const cand = (await res.json()) as Array<{ id?: string; nomeLungo?: string; nomeBreve?: string }>;
            if (Array.isArray(cand) && cand.length > 0) {
              list = cand;
              break;
            }
          }
        }
      }

      if (!Array.isArray(list) || list.length === 0) {
        setBoundedMap(this.stationIdCache, normTarget, { id: null, expiresAt: Date.now() + STATION_CACHE_TTL_MS }, MAX_STATION_CACHE);
        return null;
      }

      const targetTokens = normTarget.split(' ').filter((t) => t.length >= 2);
      let bestId: string | null = null;
      let bestScore = -1;
      for (const item of list) {
        if (!item.id) continue;
        const nLong = normalizeStationKey(item.nomeLungo || '');
        const nShort = normalizeStationKey(item.nomeBreve || '');
        let score = 0;
        if (nLong === normTarget || nShort === normTarget) {
          score = 1000;
        } else if (nLong.startsWith(`${normTarget} `) || nShort.startsWith(`${normTarget} `)) {
          score = 600 - Math.min(200, Math.abs(nLong.length - normTarget.length));
        } else if (nLong.startsWith(normTarget) || nShort.startsWith(normTarget)) {
          score = 450 - Math.min(200, Math.abs(nLong.length - normTarget.length));
        } else if (nLong.includes(normTarget)) {
          score = 300 - Math.min(150, Math.abs(nLong.length - normTarget.length));
        } else if (targetTokens.length >= 2) {
          const longTokens = new Set(nLong.split(' '));
          const matched = targetTokens.filter((t) => longTokens.has(t)).length;
          if (matched > 0) {
            score = matched * 100 - Math.min(50, Math.abs(nLong.length - normTarget.length));
          }
        } else if (list.length === 1) {
          score = 50;
        }
        if (score > bestScore) {
          bestScore = score;
          bestId = item.id;
        }
      }
      if (bestScore < 50) {
        bestId = null;
      }

      setBoundedMap(this.stationIdCache, normTarget, { id: bestId, expiresAt: Date.now() + STATION_CACHE_TTL_MS }, MAX_STATION_CACHE);
      return bestId;
    } catch {
      this.cooldownUntil = Date.now() + 45_000;
      return null;
    }
  }

  async getStationTrainHints(stationName: string): Promise<Map<string, ViaggiatrenoTrainHint>> {
    const now = Date.now();
    if (now < this.cooldownUntil) return new Map();
    const normTarget = normalizeStationKey(stationName);
    const cachedBoard = this.boardCache.get(normTarget);
    if (cachedBoard && cachedBoard.expiresAt > now) {
      return cachedBoard.byTrainNum;
    }

    let pending = this.inFlightBoards.get(normTarget);
    if (!pending) {
      pending = (async () => {
        try {
          const rfiId = await this.resolveStationId(stationName);
          if (!rfiId) return new Map<string, ViaggiatrenoTrainHint>();
          return await this.fetchStationBoard(normTarget, rfiId);
        } finally {
          this.inFlightBoards.delete(normTarget);
        }
      })();
      this.inFlightBoards.set(normTarget, pending);
    }

    // Stale-while-revalidate: serve stale board immediately (0ms) while refreshing in background
    if (cachedBoard && now - (cachedBoard.expiresAt - BOARD_CACHE_TTL_MS) < BOARD_STALE_MAX_MS) {
      return cachedBoard.byTrainNum;
    }
    return pending;
  }

  private async fetchStationBoard(
    normTarget: string,
    rfiId: string,
  ): Promise<Map<string, ViaggiatrenoTrainHint>> {
    try {
      const dateStr = new Date().toUTCString();
      const encodedDate = encodeURIComponent(dateStr);
      const [depRes, arrRes] = await Promise.all([
        this.fetchImpl(`${VIAGGIATRENO_BASE}/partenze/${encodeURIComponent(rfiId)}/${encodedDate}`, {
          headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0' },
          signal: AbortSignal.timeout(TIMEOUT_MS),
        }).catch(() => null),
        this.fetchImpl(`${VIAGGIATRENO_BASE}/arrivi/${encodeURIComponent(rfiId)}/${encodedDate}`, {
          headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0' },
          signal: AbortSignal.timeout(TIMEOUT_MS),
        }).catch(() => null),
      ]);

      const byTrainNum = new Map<string, ViaggiatrenoTrainHint>();
      const ingestList = (rows: unknown, isArrival: boolean) => {
        if (!Array.isArray(rows)) return;
        for (const row of rows as Array<Record<string, unknown>>) {
          const numRaw = row.numeroTreno;
          const trainNumber = numRaw != null ? String(numRaw).trim() : '';
          if (!trainNumber) continue;

          const category =
            typeof row.categoria === 'string' && row.categoria.trim()
              ? row.categoria.trim().toUpperCase()
              : typeof row.compNumeroTreno === 'string'
                ? row.compNumeroTreno.trim().split(/\s+/)[0]?.toUpperCase()
                : undefined;

          const fmtPlat = (val?: string) => {
            if (!val) return undefined;
            return /^bin/i.test(val) ? val : `Bin. ${val}`;
          };

          const effDep = String(row.binarioEffettivoPartenzaDescrizione || '').trim();
          const effArr = String(row.binarioEffettivoArrivoDescrizione || '').trim();
          const progDep = String(row.binarioProgrammatoPartenzaDescrizione || '').trim();
          const progArr = String(row.binarioProgrammatoArrivoDescrizione || '').trim();

          const confirmed = fmtPlat(
            isArrival
              ? effArr || effDep || undefined
              : effDep || effArr || undefined,
          );
          const scheduled = fmtPlat(
            isArrival
              ? progArr || progDep || undefined
              : progDep || progArr || undefined,
          );
          const platform = confirmed || scheduled;
          const isPlatformConfirmed = Boolean(confirmed);
          const atPlatform = Boolean(row.inStazione);

          const rawRitardo = typeof row.ritardo === 'number' && Number.isFinite(row.ritardo)
            ? Math.round(row.ritardo)
            : undefined;
          const rawSched = isArrival
            ? Number(row.orarioArrivo ?? row.orarioPartenza ?? NaN)
            : Number(row.orarioPartenza ?? row.orarioArrivo ?? NaN);
          const scheduledTimeMs = Number.isFinite(rawSched) && rawSched > 1_000_000_000_000
            ? rawSched
            : undefined;
          const delaySec = rawRitardo !== undefined ? rawRitardo * 60 : undefined;
          const realTimeMs =
            scheduledTimeMs !== undefined && delaySec !== undefined
              ? scheduledTimeMs + delaySec * 1000
              : scheduledTimeMs;
          const cancelled = row.provvedimento === 1 || row.provvedimento === '1';
          const arrived = Boolean(row.arrivato);
          const destination =
            typeof row.destinazione === 'string' && row.destinazione.trim()
              ? row.destinazione.trim()
              : undefined;
          const origin =
            typeof row.origine === 'string' && row.origine.trim()
              ? row.origine.trim()
              : undefined;

          const prev = byTrainNum.get(trainNumber);
          const nextBoard: 'departure' | 'arrival' | 'through' = isArrival
            ? prev?.board === 'departure' || prev?.board === 'through'
              ? 'through'
              : 'arrival'
            : prev?.board === 'arrival' || prev?.board === 'through'
              ? 'through'
              : 'departure';
          byTrainNum.set(trainNumber, {
            trainNumber,
            category: category || prev?.category,
            platform: platform || prev?.platform,
            scheduledPlatform: scheduled || prev?.scheduledPlatform,
            confirmedPlatform: confirmed || prev?.confirmedPlatform,
            isPlatformConfirmed: isPlatformConfirmed || Boolean(prev?.isPlatformConfirmed),
            atPlatform: atPlatform || Boolean(prev?.atPlatform),
            delayMin: rawRitardo ?? prev?.delayMin,
            delaySec: delaySec ?? prev?.delaySec,
            scheduledTimeMs: scheduledTimeMs ?? prev?.scheduledTimeMs,
            realTimeMs: realTimeMs ?? prev?.realTimeMs,
            cancelled: cancelled || prev?.cancelled,
            arrived: arrived || prev?.arrived,
            origin: origin || prev?.origin,
            destination: destination || prev?.destination,
            board: nextBoard,
          });
        }
      };

      if (depRes?.ok) {
        ingestList(await depRes.json().catch(() => null), false);
      }
      if (arrRes?.ok) {
        ingestList(await arrRes.json().catch(() => null), true);
      }

      setBoundedMap(this.boardCache, normTarget, {
        byTrainNum,
        expiresAt: Date.now() + BOARD_CACHE_TTL_MS,
      }, MAX_BOARD_CACHE);
      return byTrainNum;
    } catch {
      this.cooldownUntil = Date.now() + 45_000;
      return new Map();
    }
  }

  async getSmartCaringNotices(
    trainNumber: string,
    originCode?: string,
    departureEpochMs?: number,
  ): Promise<SmartCaringNotice[]> {
    if (Date.now() < this.cooldownUntil) return [];
    const cleanNum = trainNumber.trim();
    if (!/^[1-9]\d{1,5}$/.test(cleanNum)) return [];
    const cacheKey = `${cleanNum}|${originCode || ''}|${departureEpochMs || ''}`;
    const cached = this.smartCaringCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.notices;
    }

    try {
      const qs = new URLSearchParams({
        commercialTrainNumber: cleanNum,
        productionTrainNumber: cleanNum,
      });
      if (originCode) qs.set('originCode', originCode);
      const res = await this.fetchImpl(`${VIAGGIATRENO_SMART_CARING_URL}?${qs.toString()}`, {
        headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0' },
        signal: AbortSignal.timeout(DETAIL_TIMEOUT_MS),
      });
      if (!res.ok) {
        setBoundedMap(this.smartCaringCache, cacheKey, {
          notices: [],
          expiresAt: Date.now() + SMART_CARING_CACHE_TTL_MS,
        }, MAX_SMART_CARING_CACHE);
        return [];
      }
      const raw = (await res.json()) as unknown;
      if (!Array.isArray(raw)) return [];

      const refMs = departureEpochMs ?? Date.now();
      // ViaggiaTreno depEpochMs is midnight (00:00 local) of the departure day:
      // keep a tight same-day window so yesterday's Smart Caring alerts never leak in.
      const windowStart = departureEpochMs ? refMs - 2 * 3_600_000 : refMs - 14 * 3_600_000;
      const windowEnd = departureEpochMs ? refMs + 26 * 3_600_000 : refMs + 12 * 3_600_000;
      const seen = new Set<string>();
      const notices: SmartCaringNotice[] = [];

      for (const item of raw as Array<Record<string, unknown>>) {
        const textRaw = typeof item.infoNote === 'string' ? item.infoNote : '';
        const text = textRaw.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
        if (!text) continue;

        // Drop notices that specifically concern a DIFFERENT train number
        // (ViaggiaTreno sometimes attaches future timetable notices for e.g. train 26915
        // to the entire line array, polluting train 26985 with irrelevant alerts).
        const mentionedTrains = Array.from(text.matchAll(/\btreno\s+(\d{3,6})\b/gi)).map((m) => m[1]);
        if (mentionedTrains.length > 0 && !mentionedTrains.includes(cleanNum)) {
          continue;
        }

        const startVal = Number(item.startValidity ?? NaN);
        const endVal = Number(item.endValidity ?? NaN);
        const insertTs = Number(item.insertTimestamp ?? NaN);

        // Strictly keep only notices active for this train's departure date
        let inWindow = false;
        if (Number.isFinite(startVal) && Number.isFinite(endVal)) {
          inWindow = startVal <= windowEnd && endVal >= windowStart;
        } else if (Number.isFinite(insertTs)) {
          inWindow = insertTs >= windowStart && insertTs <= windowEnd;
        }
        if (!inWindow) continue;

        if (seen.has(text)) continue;
        seen.add(text);
        notices.push({
          text,
          timestampMs:
            Number.isFinite(insertTs) && insertTs > 1_000_000_000_000 ? insertTs : undefined,
        });
      }

      notices.sort((a, b) => (b.timestampMs ?? 0) - (a.timestampMs ?? 0));
      const trimmed = notices.slice(0, 5);
      setBoundedMap(this.smartCaringCache, cacheKey, {
        notices: trimmed,
        expiresAt: Date.now() + SMART_CARING_CACHE_TTL_MS,
      }, MAX_SMART_CARING_CACHE);
      return trimmed;
    } catch {
      return [];
    }
  }

  async getTrainStatusByNumber(
    trainNumber: string,
    originHint?: string,
  ): Promise<ViaggiatrenoDetailedStatus | null> {
    if (Date.now() < this.cooldownUntil) return null;
    const cleanNum = trainNumber.trim();
    if (!/^[1-9]\d{1,5}$/.test(cleanNum)) return null;

    const normOrigin = originHint ? normalizeStationKey(originHint) : '';
    const cacheKey = normOrigin ? `${cleanNum}|${normOrigin}` : cleanNum;
    const cached = this.trainStatusCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.status;
    }

    try {
      const autoUrl = `${VIAGGIATRENO_BASE}/cercaNumeroTrenoTrenoAutocomplete/${encodeURIComponent(cleanNum)}`;
      const autoRes = await this.fetchImpl(autoUrl, {
        headers: { Accept: '*/*', 'User-Agent': 'Mozilla/5.0' },
        signal: AbortSignal.timeout(DETAIL_TIMEOUT_MS),
      });
      if (!autoRes.ok) return null;
      const autoText = await autoRes.text();
      const lines = autoText
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l.includes('|'));
      if (lines.length === 0) {
        this.setTrainStatusCache(cacheKey, { status: null, expiresAt: Date.now() + BOARD_CACHE_TTL_MS });
        return null;
      }
      let candidates = lines;
      if (normOrigin && lines.length > 1) {
        const matchedLines = lines.filter((l) => {
          const lhs = normalizeStationKey(l.split('|')[0] || '');
          return lhs.includes(normOrigin);
        });
        if (matchedLines.length > 0) candidates = matchedLines;
      }

      const mappedCandidates = candidates
        .map((line) => {
          const rhs = line.split('|')[1]?.trim() || '';
          const parts = rhs.split('-');
          const trainPart = parts[0]?.trim() || '';
          const originCode = parts[1];
          const depEpoch = parts[2];
          const depEpochNum = depEpoch && /^\d{10,}$/.test(depEpoch) ? Number(depEpoch) : 0;
          return { trainPart, originCode, depEpoch, depEpochNum };
        })
        .filter((c) => Boolean(c.originCode));
      // Autocomplete is a prefix search ("951" returns "9510", "9511", ...): require exact match only!
      const exactCandidates = mappedCandidates.filter((c) => c.trainPart === cleanNum);
      if (exactCandidates.length === 0) {
        this.setTrainStatusCache(cacheKey, { status: null, expiresAt: Date.now() + BOARD_CACHE_TTL_MS });
        return null;
      }
      const parsedCandidates = exactCandidates.slice(0, 3);

      if (parsedCandidates.length === 0) return null;

      const fetchCandidateDetail = async (c: {
        originCode: string;
        depEpoch?: string;
        depEpochNum: number;
      }) => {
        const pathSuffix = c.depEpoch
          ? `${encodeURIComponent(c.originCode)}/${encodeURIComponent(cleanNum)}/${encodeURIComponent(c.depEpoch)}`
          : `${encodeURIComponent(c.originCode)}/${encodeURIComponent(cleanNum)}`;
        const detailUrl = `${VIAGGIATRENO_BASE}/andamentoTreno/${pathSuffix}`;
        try {
          const detailRes = await this.fetchImpl(detailUrl, {
            headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0' },
            signal: AbortSignal.timeout(DETAIL_TIMEOUT_MS),
          });
          if (!detailRes.ok) return null;
          const json = (await detailRes.json()) as Record<string, unknown> | null;
          return json ? { ...c, data: json } : null;
        } catch {
          return null;
        }
      };

      const fetchedList = (await Promise.all(parsedCandidates.map(fetchCandidateDetail))).filter(
        (x): x is NonNullable<typeof x> => x !== null,
      );
      if (fetchedList.length === 0) return null;

      // Prefer active/upcoming runs (!arrivato) over already-arrived yesterday overnight runs,
      // and among active runs prefer one already in progress, else latest departure epoch.
      fetchedList.sort((a, b) => {
        const aArrived = Boolean(a.data.arrivato);
        const bArrived = Boolean(b.data.arrivato);
        if (aArrived !== bArrived) return aArrived ? 1 : -1;
        const aStarted =
          typeof a.data.stazioneUltimoRilevamento === 'string' &&
          a.data.stazioneUltimoRilevamento.trim().length > 0 &&
          !/--/.test(a.data.stazioneUltimoRilevamento);
        const bStarted =
          typeof b.data.stazioneUltimoRilevamento === 'string' &&
          b.data.stazioneUltimoRilevamento.trim().length > 0 &&
          !/--/.test(b.data.stazioneUltimoRilevamento);
        if (aStarted !== bStarted) return aStarted ? -1 : 1;
        return b.depEpochNum - a.depEpochNum;
      });

      const chosen = fetchedList[0];
      const originCode = chosen.originCode;
      const depEpochNum = chosen.depEpochNum > 0 ? chosen.depEpochNum : undefined;
      const data = chosen.data;
      const viaggiatrenoUrl = `${VIAGGIATRENO_WEB_BASE}?treno=${encodeURIComponent(cleanNum)}&origine=${encodeURIComponent(originCode)}${
        depEpochNum ? `&datapartenza=${depEpochNum}` : ''
      }`;
      // Start Smart Caring for the chosen run
      const scPromise = this.getSmartCaringNotices(cleanNum, originCode, depEpochNum).catch(() => []);

      const ritardo =
        typeof data.ritardo === 'number' && Number.isFinite(data.ritardo)
          ? Math.round(data.ritardo) * 60
          : undefined;
      const cancelled = data.provvedimento === 1 || data.provvedimento === '1';
      const rawTipoCheck =
        typeof data.tipoTreno === 'string' ? data.tipoTreno.trim().toUpperCase() : undefined;
      const isAnomalous = Boolean(
        cancelled || (rawTipoCheck && rawTipoCheck !== 'PG') || (ritardo !== undefined && ritardo >= 120),
      );
      let scTimedOut = false;
      const smartCaringNotices = await Promise.race<SmartCaringNotice[]>([
        scPromise,
        new Promise<SmartCaringNotice[]>((resolve) =>
          setTimeout(() => {
            scTimedOut = true;
            resolve([]);
          }, isAnomalous ? 1800 : 800),
        ),
      ]);
      const arrived = Boolean(data.arrivato);
      const lastDetectedStopName =
        typeof data.stazioneUltimoRilevamento === 'string' &&
        data.stazioneUltimoRilevamento.trim() &&
        !/--/.test(data.stazioneUltimoRilevamento)
          ? data.stazioneUltimoRilevamento.trim()
          : undefined;
      const rawLastDetectedTime = Number(data.oraUltimoRilevamento ?? NaN);
      const lastDetectedTimeMs =
        Number.isFinite(rawLastDetectedTime) && rawLastDetectedTime > 1_000_000_000_000
          ? rawLastDetectedTime
          : undefined;

      const subTitle =
        typeof data.subTitle === 'string' && data.subTitle.trim()
          ? data.subTitle.trim()
          : undefined;
      const compRitardoFirst =
        Array.isArray(data.compRitardo) && typeof data.compRitardo[0] === 'string'
          ? data.compRitardo[0].replace(/<[^>]*>/g, '').trim()
          : undefined;
      const officialNotice = subTitle || (compRitardoFirst && compRitardoFirst !== 'in orario' ? compRitardoFirst : undefined);

      const rawTipo = typeof data.tipoTreno === 'string' ? data.tipoTreno.trim().toUpperCase() : undefined;
      const anomalyType =
        rawTipo && rawTipo !== 'PG'
          ? rawTipo === 'ST'
            ? 'Soppressione totale'
            : rawTipo === 'SI' || rawTipo === 'SF'
              ? 'Soppressione parziale'
              : rawTipo === 'DV'
                ? 'Deviazione percorso'
                : rawTipo
          : undefined;

      const rawFermate = Array.isArray(data.fermate)
        ? (data.fermate as Array<Record<string, unknown>>)
        : [];
      const stops: ViaggiatrenoDetailedStatus['stops'] = [];
      for (const f of rawFermate) {
        const sName = typeof f.stazione === 'string' ? f.stazione.trim() : '';
        if (!sName) continue;
        const rawSchedArr = Number(f.arrivo_teorico ?? f.arrivo_teorica ?? NaN);
        const rawEffArr = Number(f.arrivoReale ?? NaN);
        const rawSchedDep = Number(f.partenza_teorica ?? NaN);
        const rawEffDep = Number(f.partenzaReale ?? NaN);
        const validMs = (v: number) => (Number.isFinite(v) && v > 1_000_000_000_000 ? v : undefined);
        const scheduledArrivalMs = validMs(rawSchedArr);
        const realArrivalMs = validMs(rawEffArr);
        const scheduledDepartureMs = validMs(rawSchedDep);
        const realDepartureMs = validMs(rawEffDep);
        const sched = Number(f.partenza_teorica ?? f.arrivo_teorico ?? f.arrivo_teorica ?? f.programmata ?? NaN);
        const eff = Number(f.partenzaReale ?? f.arrivoReale ?? f.effettiva ?? NaN);
        const fDelay =
          typeof f.ritardo === 'number' && Number.isFinite(f.ritardo)
            ? Math.round(f.ritardo) * 60
            : undefined;
        const fmtPlat = (val?: string) => {
          if (!val) return undefined;
          return /^bin/i.test(val) ? val : `Bin. ${val}`;
        };
        const effPlat = String(
          f.binarioEffettivoPartenzaDescrizione ||
            f.binarioEffettivoArrivoDescrizione ||
            '',
        ).trim();
        const progPlat = String(
          f.binarioProgrammatoPartenzaDescrizione ||
            f.binarioProgrammatoArrivoDescrizione ||
            '',
        ).trim();
        const confirmed = fmtPlat(effPlat);
        const scheduled = fmtPlat(progPlat);
        stops.push({
          name: sName,
          scheduledTimeMs: validMs(sched),
          realTimeMs: validMs(eff),
          scheduledArrivalMs,
          realArrivalMs,
          scheduledDepartureMs,
          realDepartureMs,
          delaySec: fDelay,
          platform: confirmed || scheduled,
          scheduledPlatform: scheduled,
          confirmedPlatform: confirmed,
          isPlatformConfirmed: Boolean(confirmed),
        });
      }

      const status: ViaggiatrenoDetailedStatus = {
        trainNumber: cleanNum,
        category: typeof data.categoria === 'string' ? data.categoria.trim().toUpperCase() : undefined,
        origin: typeof data.origine === 'string' ? data.origine.trim() : undefined,
        originCode,
        departureEpochMs: depEpochNum,
        destination: typeof data.destinazione === 'string' ? data.destinazione.trim() : undefined,
        delaySec: ritardo,
        cancelled: cancelled || undefined,
        arrived,
        lastDetectedStopName,
        lastDetectedTimeMs,
        officialNotice,
        anomalyType,
        viaggiatrenoUrl,
        smartCaringNotices: smartCaringNotices.length > 0 ? smartCaringNotices : undefined,
        stops,
      };
      this.trainStatusCache.set(cacheKey, {
        status,
        expiresAt: Date.now() + BOARD_CACHE_TTL_MS,
      });
      if (scTimedOut) {
        void scPromise.then((lateNotices) => {
          if (lateNotices.length === 0) return;
          const entry = this.trainStatusCache.get(cacheKey);
          if (entry && entry.status === status) {
            entry.status = {
              ...entry.status,
              smartCaringNotices: lateNotices,
            };
          }
        });
      }
      return status;
    } catch {
      return null;
    }
  }
}
