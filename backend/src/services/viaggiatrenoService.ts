const VIAGGIATRENO_BASE =
  'http://www.viaggiatreno.it/infomobilitamobile/resteasy/viaggiatreno';
const STATION_CACHE_TTL_MS = 24 * 60 * 60_000;
const BOARD_CACHE_TTL_MS = 30_000;
const TIMEOUT_MS = 1100;

export interface ViaggiatrenoTrainHint {
  trainNumber: string;
  category?: string;
  platform?: string;
  delayMin?: number;
  delaySec?: number;
  scheduledTimeMs?: number;
  realTimeMs?: number;
  cancelled?: boolean;
  origin?: string;
  destination?: string;
  board?: 'departure' | 'arrival' | 'through';
}

export interface ViaggiatrenoDetailedStatus {
  trainNumber: string;
  category?: string;
  origin?: string;
  destination?: string;
  delaySec?: number;
  cancelled?: boolean;
  arrived?: boolean;
  lastDetectedStopName?: string;
  stops: Array<{
    name: string;
    scheduledTimeMs?: number;
    realTimeMs?: number;
    delaySec?: number;
    platform?: string;
  }>;
}

interface CachedBoard {
  byTrainNum: Map<string, ViaggiatrenoTrainHint>;
  expiresAt: number;
}

function normalizeStationKey(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/^(stazione(\s+di)?|fs)\s+/i, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export class ViaggiatrenoService {
  private readonly stationIdCache = new Map<string, { id: string | null; expiresAt: number }>();
  private readonly boardCache = new Map<string, CachedBoard>();
  private readonly trainStatusCache = new Map<
    string,
    { status: ViaggiatrenoDetailedStatus | null; expiresAt: number }
  >();
  private readonly fetchImpl: typeof fetch;
  private cooldownUntil = 0;

  constructor(options?: { fetchFn?: typeof fetch }) {
    this.fetchImpl = options?.fetchFn ?? fetch;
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
      const url = `${VIAGGIATRENO_BASE}/cercaStazione/${encodeURIComponent(normTarget)}`;
      const res = await this.fetchImpl(url, {
        headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!res.ok) {
        if (res.status >= 500) this.cooldownUntil = Date.now() + 60_000;
        return null;
      }
      const list = (await res.json()) as Array<{
        id?: string;
        nomeLungo?: string;
        nomeBreve?: string;
      }>;
      if (!Array.isArray(list) || list.length === 0) {
        this.stationIdCache.set(normTarget, { id: null, expiresAt: Date.now() + STATION_CACHE_TTL_MS });
        return null;
      }

      let bestId: string | null = null;
      let bestScore = -1;
      for (const item of list) {
        if (!item.id) continue;
        const nLong = normalizeStationKey(item.nomeLungo || '');
        const nShort = normalizeStationKey(item.nomeBreve || '');
        let score = 1;
        if (nLong === normTarget || nShort === normTarget) score = 100;
        else if (nLong.startsWith(normTarget) || nShort.startsWith(normTarget)) score = 60;
        else if (nLong.includes(normTarget)) score = 30;
        if (score > bestScore) {
          bestScore = score;
          bestId = item.id;
        }
      }

      this.stationIdCache.set(normTarget, { id: bestId, expiresAt: Date.now() + STATION_CACHE_TTL_MS });
      return bestId;
    } catch {
      this.cooldownUntil = Date.now() + 45_000;
      return null;
    }
  }

  async getStationTrainHints(stationName: string): Promise<Map<string, ViaggiatrenoTrainHint>> {
    if (Date.now() < this.cooldownUntil) return new Map();
    const normTarget = normalizeStationKey(stationName);
    const cachedBoard = this.boardCache.get(normTarget);
    if (cachedBoard && cachedBoard.expiresAt > Date.now()) {
      return cachedBoard.byTrainNum;
    }

    const rfiId = await this.resolveStationId(stationName);
    if (!rfiId) return new Map();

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

          const effDep = String(row.binarioEffettivoPartenzaDescrizione || '').trim();
          const progDep = String(row.binarioProgrammatoPartenzaDescrizione || '').trim();
          const effArr = String(row.binarioEffettivoArrivoDescrizione || '').trim();
          const progArr = String(row.binarioProgrammatoArrivoDescrizione || '').trim();
          const platform = isArrival
            ? effArr || progArr || effDep || progDep || undefined
            : effDep || progDep || effArr || progArr || undefined;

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
            delayMin: rawRitardo ?? prev?.delayMin,
            delaySec: delaySec ?? prev?.delaySec,
            scheduledTimeMs: scheduledTimeMs ?? prev?.scheduledTimeMs,
            realTimeMs: realTimeMs ?? prev?.realTimeMs,
            cancelled: cancelled || prev?.cancelled,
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

      this.boardCache.set(normTarget, {
        byTrainNum,
        expiresAt: Date.now() + BOARD_CACHE_TTL_MS,
      });
      return byTrainNum;
    } catch {
      this.cooldownUntil = Date.now() + 45_000;
      return new Map();
    }
  }

  async getTrainStatusByNumber(trainNumber: string): Promise<ViaggiatrenoDetailedStatus | null> {
    if (Date.now() < this.cooldownUntil) return null;
    const cleanNum = trainNumber.replace(/\D/g, '').trim();
    if (!cleanNum) return null;

    const cached = this.trainStatusCache.get(cleanNum);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.status;
    }

    try {
      const autoUrl = `${VIAGGIATRENO_BASE}/cercaNumeroTrenoTrenoAutocomplete/${encodeURIComponent(cleanNum)}`;
      const autoRes = await this.fetchImpl(autoUrl, {
        headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!autoRes.ok) return null;
      const autoText = await autoRes.text();
      const firstLine = autoText
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find((l) => l.includes('|'));
      if (!firstLine) {
        this.trainStatusCache.set(cleanNum, { status: null, expiresAt: Date.now() + BOARD_CACHE_TTL_MS });
        return null;
      }
      const rhs = firstLine.split('|')[1]?.trim() || '';
      const parts = rhs.split('-');
      const originCode = parts[1];
      const depEpoch = parts[2];
      if (!originCode) return null;

      const pathSuffix = depEpoch
        ? `${encodeURIComponent(originCode)}/${encodeURIComponent(cleanNum)}/${encodeURIComponent(depEpoch)}`
        : `${encodeURIComponent(originCode)}/${encodeURIComponent(cleanNum)}`;
      const detailUrl = `${VIAGGIATRENO_BASE}/andamentoTreno/${pathSuffix}`;
      const detailRes = await this.fetchImpl(detailUrl, {
        headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!detailRes.ok) return null;
      const data = (await detailRes.json()) as Record<string, unknown> | null;
      if (!data) return null;

      const ritardo =
        typeof data.ritardo === 'number' && Number.isFinite(data.ritardo)
          ? Math.round(data.ritardo) * 60
          : undefined;
      const cancelled = data.provvedimento === 1 || data.provvedimento === '1';
      const arrived = Boolean(data.arrivato);
      const lastDetectedStopName =
        typeof data.stazioneUltimoRilevamento === 'string' &&
        data.stazioneUltimoRilevamento.trim() &&
        !/--/.test(data.stazioneUltimoRilevamento)
          ? data.stazioneUltimoRilevamento.trim()
          : undefined;

      const rawFermate = Array.isArray(data.fermate)
        ? (data.fermate as Array<Record<string, unknown>>)
        : [];
      const stops: ViaggiatrenoDetailedStatus['stops'] = [];
      for (const f of rawFermate) {
        const sName = typeof f.stazione === 'string' ? f.stazione.trim() : '';
        if (!sName) continue;
        const sched = Number(f.partenza_teorica ?? f.arrivo_teorica ?? f.programmata ?? NaN);
        const eff = Number(f.partenzaReale ?? f.arrivoReale ?? f.effettiva ?? NaN);
        const fDelay =
          typeof f.ritardo === 'number' && Number.isFinite(f.ritardo)
            ? Math.round(f.ritardo) * 60
            : undefined;
        const plat = String(
          f.binarioEffettivoPartenzaDescrizione ||
            f.binarioProgrammatoPartenzaDescrizione ||
            f.binarioEffettivoArrivoDescrizione ||
            f.binarioProgrammatoArrivoDescrizione ||
            '',
        ).trim();
        stops.push({
          name: sName,
          scheduledTimeMs: Number.isFinite(sched) && sched > 1_000_000_000_000 ? sched : undefined,
          realTimeMs: Number.isFinite(eff) && eff > 1_000_000_000_000 ? eff : undefined,
          delaySec: fDelay,
          platform: plat || undefined,
        });
      }

      const status: ViaggiatrenoDetailedStatus = {
        trainNumber: cleanNum,
        category: typeof data.categoria === 'string' ? data.categoria.trim().toUpperCase() : undefined,
        origin: typeof data.origine === 'string' ? data.origine.trim() : undefined,
        destination: typeof data.destinazione === 'string' ? data.destinazione.trim() : undefined,
        delaySec: ritardo,
        cancelled: cancelled || undefined,
        arrived,
        lastDetectedStopName,
        stops,
      };
      this.trainStatusCache.set(cleanNum, {
        status,
        expiresAt: Date.now() + BOARD_CACHE_TTL_MS,
      });
      return status;
    } catch {
      return null;
    }
  }
}
