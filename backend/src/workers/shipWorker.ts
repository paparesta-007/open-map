import WebSocket from 'ws';
import type { InMemorySpatialStore } from '../store/spatialStore.js';
import type { VehicleRecord } from '../types.js';

interface AISStreamMessage {
  MessageType?: string;
  MetaData?: {
    MMSI?: number | string;
    MMSI_String?: string;
    ShipName?: string;
    latitude?: number;
    longitude?: number;
  };
  Message?: {
    PositionReport?: {
      Latitude?: number;
      Longitude?: number;
      Sog?: number;
      Cog?: number;
      TrueHeading?: number;
      UserID?: number;
    };
    StandardClassBPositionReport?: {
      Latitude?: number;
      Longitude?: number;
      Sog?: number;
      Cog?: number;
      TrueHeading?: number;
      UserID?: number;
    };
  };
}

interface ShipWorkerOptions {
  getFocusPoints?: () => Array<{ lat: number; lon: number }>;
  shouldPoll?: () => boolean;
}

interface DigitrafficVesselMeta {
  name?: string;
  destination?: string;
  callSign?: string;
}

const KNOTS_TO_MS = 0.514444;
const AISSTREAM_WS_URL = 'wss://stream.aisstream.io/v0/stream';
const OPENWATERS_URL = 'https://ais.openwaters.io/v1/vessels';
const DIGITRAFFIC_LOCATIONS_URL = 'https://meri.digitraffic.fi/api/ais/v1/locations';
const DIGITRAFFIC_VESSELS_URL = 'https://meri.digitraffic.fi/api/ais/v1/vessels';
const KYSTDATAHUSET_URL = 'https://kystdatahuset.kystverket.no/ws/api/ais/realtime/geojson';

const PUBLIC_POLL_INTERVAL_MS = 28_000;
const NORDIC_POLL_INTERVAL_MS = 45_000;
const DIGITRAFFIC_META_TTL_MS = 10 * 60_000;
const VIEWPORT_DEBOUNCE_MS = 8_000;

/** Tiled keyless OpenWaters bounding boxes (~4.5° × 5.5° max per request) */
const BASELINE_OPENWATERS_BBOXES: ReadonlyArray<readonly [number, number, number, number]> = [
  [41.5, 7.6, 44.6, 12.8], // Mar Ligure & Alto Tirreno
  [42.2, 12.1, 45.8, 16.0], // Alto/Medio Adriatico
  [37.8, 10.8, 42.1, 16.2], // Medio/Basso Tirreno
  [36.3, 12.0, 41.6, 18.6], // Sicilia, Ionio & Basso Adriatico
  [49.8, -2.5, 52.6, 4.6],  // Manica / Rotterdam
  [35.4, -6.5, 37.3, -1.5], // Gibilterra / Alboran
];

function parseBoundingBoxes(raw?: string): number[][][] {
  const globalDefault = [
    [
      [-90, -180],
      [90, 180],
    ],
  ];
  if (!raw?.trim()) return globalDefault;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed) && parsed.length > 0) {
      return parsed as number[][][];
    }
  } catch {
    console.warn('[ShipWorker] AISSTREAM_BOUNDING_BOXES non valido, uso copertura globale.');
  }
  return globalDefault;
}

function normalizeHeading(heading?: number, cog?: number): number {
  if (typeof heading === 'number' && heading >= 0 && heading < 360) return heading;
  if (typeof cog === 'number' && cog >= 0 && cog < 360) return cog;
  return 0;
}

function normalizeKnotsSpeed(sog?: number): number {
  if (typeof sog !== 'number' || !Number.isFinite(sog) || sog < 0 || sog >= 102.2) return 0;
  return sog * KNOTS_TO_MS;
}

function extractValidLatLon(lat: unknown, lon: unknown): [number, number] | null {
  if (
    typeof lat !== 'number' ||
    typeof lon !== 'number' ||
    !Number.isFinite(lat) ||
    !Number.isFinite(lon) ||
    Math.abs(lat) > 90 ||
    Math.abs(lon) > 180 ||
    (lat === 0 && lon === 0)
  ) {
    return null;
  }
  return [lat, lon];
}

export function classifyShipSize(
  typeCode?: number,
  lengthM?: number,
  shipName?: string,
): 'small' | 'yacht' | 'large' {
  if (typeof lengthM === 'number' && Number.isFinite(lengthM) && lengthM > 0) {
    if (lengthM < 20) return 'small';
    if (lengthM < 55) return 'yacht';
    return 'large';
  }
  if (typeof typeCode === 'number' && Number.isFinite(typeCode)) {
    if (typeCode === 36 || typeCode === 37) return 'yacht';
    if ((typeCode >= 60 && typeCode <= 89) || typeCode === 31 || typeCode === 32 || typeCode === 52) {
      return typeCode >= 60 ? 'large' : 'small';
    }
    if (typeCode === 30 || (typeCode >= 40 && typeCode <= 59)) return 'small';
  }
  if (shipName) {
    if (/\b(yacht|m\/y|s\/y|motor yacht|catamaran|sail)\b/i.test(shipName)) return 'yacht';
    if (/\b(msc|costa|grimaldi|tirrenia|gnv|moby|corsica|maersk|cma|evergreen|ferry|cargo|tanker|cruise)\b/i.test(shipName)) {
      return 'large';
    }
  }
  return 'small';
}

export function parseOpenWatersFeatures(payload: unknown, nowMs = Date.now()): VehicleRecord[] {
  const features = (payload as { features?: Array<Record<string, unknown>> })?.features;
  if (!Array.isArray(features)) return [];

  const records: VehicleRecord[] = [];
  for (const f of features) {
    const geom = f.geometry as { type?: string; coordinates?: unknown } | undefined;
    const coords = Array.isArray(geom?.coordinates) ? geom.coordinates : undefined;
    const pair = extractValidLatLon(coords?.[1], coords?.[0]);
    if (!pair) continue;
    const [lat, lon] = pair;

    const props = (f.properties ?? {}) as Record<string, unknown>;
    const mmsiRaw = props.mmsi ?? f.id;
    if (mmsiRaw === undefined || mmsiRaw === null) continue;
    const mmsi = String(mmsiRaw).trim();
    if (!mmsi) continue;

    const shipName = typeof props.name === 'string' ? props.name.trim() : '';
    const destination =
      typeof props.destination === 'string' ? props.destination.trim() || undefined : undefined;
    const rawShipType = typeof props.type === 'number' ? props.type : undefined;
    const rawLength = typeof props.length === 'number' ? props.length : undefined;
    const shipSize = classifyShipSize(rawShipType, rawLength, shipName);

    records.push({
      id: `ship:${mmsi}`,
      type: 'ship',
      callsign: shipName || `MMSI ${mmsi}`,
      lat,
      lon,
      altitude: 0,
      speed: normalizeKnotsSpeed(typeof props.sog === 'number' ? props.sog : undefined),
      heading: normalizeHeading(
        typeof props.heading === 'number' ? props.heading : undefined,
        typeof props.cog === 'number' ? props.cog : undefined,
      ),
      updatedAt: nowMs,
      meta: {
        operator: 'Traffico Marittimo AIS',
        mmsi,
        shipSize,
        shipType: rawShipType,
        shipLengthM: rawLength,
        destination,
        source: 'openwaters',
      },
    });
  }
  return records;
}

export function parseDigitrafficFeatures(
  payload: unknown,
  vesselMetaByMmsi: ReadonlyMap<string, DigitrafficVesselMeta>,
  nowMs = Date.now(),
): VehicleRecord[] {
  const features = (payload as { features?: Array<Record<string, unknown>> })?.features;
  if (!Array.isArray(features)) return [];

  const records: VehicleRecord[] = [];
  for (const f of features) {
    const geom = f.geometry as { coordinates?: unknown } | undefined;
    const coords = Array.isArray(geom?.coordinates) ? geom.coordinates : undefined;
    const pair = extractValidLatLon(coords?.[1], coords?.[0]);
    if (!pair) continue;
    const [lat, lon] = pair;

    const props = (f.properties ?? {}) as Record<string, unknown>;
    const mmsiRaw = props.mmsi ?? f.mmsi;
    if (mmsiRaw === undefined || mmsiRaw === null) continue;
    const mmsi = String(mmsiRaw).trim();
    if (!mmsi) continue;

    const meta = vesselMetaByMmsi.get(mmsi);
    const shipName = meta?.name?.trim() || '';

    records.push({
      id: `ship:${mmsi}`,
      type: 'ship',
      callsign: shipName || `MMSI ${mmsi}`,
      lat,
      lon,
      altitude: 0,
      speed: normalizeKnotsSpeed(typeof props.sog === 'number' ? props.sog : undefined),
      heading: normalizeHeading(
        typeof props.heading === 'number' ? props.heading : undefined,
        typeof props.cog === 'number' ? props.cog : undefined,
      ),
      updatedAt: nowMs,
      meta: {
        operator: 'Fintraffic AIS',
        mmsi,
        destination: meta?.destination?.trim() || undefined,
        source: 'digitraffic',
      },
    });
  }
  return records;
}

export function parseKystdatahusetFeatures(payload: unknown, nowMs = Date.now()): VehicleRecord[] {
  const features = (payload as { features?: Array<Record<string, unknown>> })?.features;
  if (!Array.isArray(features)) return [];

  const records: VehicleRecord[] = [];
  for (const f of features) {
    const geom = f.geometry as { type?: string; coordinates?: unknown } | undefined;
    let rawLon: unknown;
    let rawLat: unknown;
    if (geom?.type === 'LineString' && Array.isArray(geom.coordinates) && geom.coordinates.length > 0) {
      const last = geom.coordinates[geom.coordinates.length - 1];
      if (Array.isArray(last)) {
        rawLon = last[0];
        rawLat = last[1];
      }
    } else if (Array.isArray(geom?.coordinates)) {
      rawLon = geom.coordinates[0];
      rawLat = geom.coordinates[1];
    }
    const pair = extractValidLatLon(rawLat, rawLon);
    if (!pair) continue;
    const [lat, lon] = pair;

    const props = (f.properties ?? {}) as Record<string, unknown>;
    const mmsiRaw = props.mmsi;
    if (mmsiRaw === undefined || mmsiRaw === null) continue;
    const mmsi = String(mmsiRaw).trim();
    if (!mmsi) continue;

    const shipName = typeof props.ship_name === 'string' ? props.ship_name.trim() : '';
    const destination =
      typeof props.destination === 'string' ? props.destination.trim() || undefined : undefined;
    const rawShipType = typeof props.ship_type === 'number' ? props.ship_type : undefined;
    const rawLength = typeof props.length === 'number' ? props.length : undefined;

    records.push({
      id: `ship:${mmsi}`,
      type: 'ship',
      callsign: shipName || `MMSI ${mmsi}`,
      lat,
      lon,
      altitude: 0,
      speed: normalizeKnotsSpeed(typeof props.speed === 'number' ? props.speed : undefined),
      heading: normalizeHeading(
        typeof props.true_heading === 'number' ? props.true_heading : undefined,
        typeof props.cog === 'number' ? props.cog : undefined,
      ),
      updatedAt: nowMs,
      meta: {
        operator: 'Kystverket AIS',
        mmsi,
        shipSize: classifyShipSize(rawShipType, rawLength, shipName),
        shipType: rawShipType,
        shipLengthM: rawLength,
        destination,
        source: 'kystdatahuset',
      },
    });
  }
  return records;
}

export class ShipWorker {
  private readonly store: InMemorySpatialStore;
  private readonly getFocusPoints?: () => Array<{ lat: number; lon: number }>;
  private readonly shouldPoll?: () => boolean;
  private readonly apiKey: string;
  private readonly boundingBoxes: number[][][];
  private ws?: WebSocket;
  private reconnectTimer?: NodeJS.Timeout;
  private publicTimer?: NodeJS.Timeout;
  private nordicTimer?: NodeJS.Timeout;
  private stopped = false;
  private retryAttempt = 0;
  private baselineCycleIdx = 0;
  private isPollingPublic = false;
  private isPollingNordic = false;
  private readonly viewportLastFetch = new Map<string, number>();
  private readonly digitrafficVessels = new Map<string, DigitrafficVesselMeta>();
  private digitrafficMetaFetchedAt = 0;

  constructor(store: InMemorySpatialStore, options?: ShipWorkerOptions) {
    this.store = store;
    this.getFocusPoints = options?.getFocusPoints;
    this.shouldPoll = options?.shouldPoll;
    this.apiKey = (process.env.AISSTREAM_API_KEY || '').trim();
    this.boundingBoxes = parseBoundingBoxes(process.env.AISSTREAM_BOUNDING_BOXES);
  }

  start(): void {
    this.stopped = false;

    const canPollNow = !this.shouldPoll || this.shouldPoll();
    if (this.apiKey) {
      if (canPollNow) this.connect();
    } else {
      console.log(
        '[ShipWorker] Modalità AIS pubblica attiva (OpenWaters + Digitraffic + Kystverket; aggiungi AISSTREAM_API_KEY opzionale per stream WebSocket dedicato).',
      );
    }

    if (canPollNow) {
      void this.pollOpenWaters();
      void this.pollNordicFeeds();
    }

    this.publicTimer = setInterval(() => void this.pollOpenWaters(), PUBLIC_POLL_INTERVAL_MS);
    this.publicTimer.unref();

    this.nordicTimer = setInterval(() => void this.pollNordicFeeds(), NORDIC_POLL_INTERVAL_MS);
    this.nordicTimer.unref();
  }

  stop(): void {
    this.stopped = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
    if (this.publicTimer) {
      clearInterval(this.publicTimer);
      this.publicTimer = undefined;
    }
    if (this.nordicTimer) {
      clearInterval(this.nordicTimer);
      this.nordicTimer = undefined;
    }
    if (this.ws) {
      this.ws.removeAllListeners();
      this.ws.close();
      this.ws = undefined;
    }
  }

  /** Fetches live OpenWaters AIS ships around a user-focused coordinate (debounced by ~1.5° cell). */
  triggerViewportFetch(lat: number, lon: number): void {
    if (this.stopped || !Number.isFinite(lat) || !Number.isFinite(lon)) return;
    const cellKey = `${Math.round(lat / 1.5)}:${Math.round(lon / 1.5)}`;
    const now = Date.now();
    const last = this.viewportLastFetch.get(cellKey) ?? 0;
    if (now - last < VIEWPORT_DEBOUNCE_MS) return;

    this.viewportLastFetch.set(cellKey, now);
    if (this.viewportLastFetch.size > 60) {
      const oldest = this.viewportLastFetch.keys().next().value;
      if (oldest) this.viewportLastFetch.delete(oldest);
    }

    const box = this.clampFocusBox(lat, lon);
    void this.fetchOpenWatersBBox(box).then((records) => {
      if (records.length > 0 && !this.stopped) {
        this.store.upsertBatch(records);
      }
    });
  }

  private clampFocusBox(lat: number, lon: number): readonly [number, number, number, number] {
    const minLat = Math.max(-85, lat - 2.1);
    const maxLat = Math.min(85, lat + 2.1);
    const minLon = Math.max(-180, lon - 2.5);
    const maxLon = Math.min(180, lon + 2.5);
    return [minLat, minLon, maxLat, maxLon];
  }

  private async fetchOpenWatersBBox(
    box: readonly [number, number, number, number],
  ): Promise<VehicleRecord[]> {
    try {
      const bboxParam = box.map((n) => n.toFixed(2)).join(',');
      const res = await fetch(`${OPENWATERS_URL}?bbox=${bboxParam}`, {
        headers: {
          Accept: 'application/json',
          'User-Agent': 'LiveTracking3D/1.0',
        },
        signal: AbortSignal.timeout(9_000),
      });
      if (!res.ok) return [];
      const data = (await res.json()) as unknown;
      return parseOpenWatersFeatures(data);
    } catch {
      return [];
    }
  }

  private async pollOpenWaters(): Promise<void> {
    if (this.stopped || this.isPollingPublic) return;
    if (this.shouldPoll && !this.shouldPoll()) return;
    this.isPollingPublic = true;
    try {
      const boxesToQuery: Array<readonly [number, number, number, number]> = [];
      // Rotate 3 baseline boxes per cycle so all Italian/European corridors stay warm inside 120s TTL
      for (let i = 0; i < 3; i++) {
        const idx = (this.baselineCycleIdx + i) % BASELINE_OPENWATERS_BBOXES.length;
        boxesToQuery.push(BASELINE_OPENWATERS_BBOXES[idx]);
      }
      this.baselineCycleIdx =
        (this.baselineCycleIdx + 3) % BASELINE_OPENWATERS_BBOXES.length;

      const focusPts = this.getFocusPoints?.() ?? [];
      for (const pt of focusPts.slice(0, 2)) {
        boxesToQuery.push(this.clampFocusBox(pt.lat, pt.lon));
      }

      const batches = await Promise.all(boxesToQuery.map((b) => this.fetchOpenWatersBBox(b)));
      const merged = batches.flat();
      if (merged.length > 0 && !this.stopped) {
        this.store.upsertBatch(merged);
      }
    } finally {
      this.isPollingPublic = false;
    }
  }

  private async refreshDigitrafficVesselsIfNeeded(): Promise<void> {
    if (Date.now() - this.digitrafficMetaFetchedAt < DIGITRAFFIC_META_TTL_MS) return;
    try {
      const res = await fetch(DIGITRAFFIC_VESSELS_URL, {
        headers: {
          'Digitraffic-User': 'LiveTracking/1.0',
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(12_000),
      });
      if (!res.ok) return;
      const list = (await res.json()) as Array<{
        mmsi?: number | string;
        name?: string;
        destination?: string;
        callSign?: string;
      }>;
      if (!Array.isArray(list)) return;
      for (const item of list) {
        if (item.mmsi === undefined) continue;
        this.digitrafficVessels.set(String(item.mmsi), {
          name: item.name,
          destination: item.destination,
          callSign: item.callSign,
        });
      }
      this.digitrafficMetaFetchedAt = Date.now();
    } catch {
      // Transient timeout; ship positions still stream with MMSI
    }
  }

  private async pollNordicFeeds(): Promise<void> {
    if (this.stopped || this.isPollingNordic) return;
    if (this.shouldPoll && !this.shouldPoll()) return;
    if (this.getFocusPoints) {
      const pts = this.getFocusPoints();
      if (pts.length > 0 && !pts.some((p) => p.lat > 52)) return;
    }
    this.isPollingNordic = true;
    try {
      await this.refreshDigitrafficVesselsIfNeeded();

      const [dtRes, kdRes] = await Promise.allSettled([
        fetch(DIGITRAFFIC_LOCATIONS_URL, {
          headers: {
            'Digitraffic-User': 'LiveTracking/1.0',
            Accept: 'application/json',
          },
          signal: AbortSignal.timeout(10_000),
        }),
        fetch(KYSTDATAHUSET_URL, {
          headers: {
            Accept: 'application/json',
            'User-Agent': 'LiveTracking3D/1.0',
          },
          signal: AbortSignal.timeout(10_000),
        }),
      ]);

      const batch: VehicleRecord[] = [];
      if (dtRes.status === 'fulfilled' && dtRes.value.ok) {
        try {
          const data = (await dtRes.value.json()) as unknown;
          batch.push(...parseDigitrafficFeatures(data, this.digitrafficVessels));
        } catch {
          // Malformed or timed-out body
        }
      }
      if (kdRes.status === 'fulfilled' && kdRes.value.ok) {
        try {
          const data = (await kdRes.value.json()) as unknown;
          batch.push(...parseKystdatahusetFeatures(data));
        } catch {
          // Malformed or timed-out body
        }
      }

      if (batch.length > 0 && !this.stopped) {
        this.store.upsertBatch(batch);
      }
    } catch {
      // Prevent unhandled promise rejection crashing Node 22
    } finally {
      this.isPollingNordic = false;
    }
  }

  private connect(): void {
    if (this.stopped) return;

    const ws = new WebSocket(AISSTREAM_WS_URL);
    this.ws = ws;

    ws.on('open', () => {
      this.retryAttempt = 0;
      console.log('[ShipWorker] Connesso ad AISStream.io.');
      ws.send(
        JSON.stringify({
          APIKey: this.apiKey,
          BoundingBoxes: this.boundingBoxes,
          FilterMessageTypes: ['PositionReport', 'StandardClassBPositionReport'],
        }),
      );
    });

    ws.on('message', (rawData) => {
      try {
        const msg = JSON.parse(rawData.toString()) as AISStreamMessage & { error?: string };
        if (msg.error) {
          console.error(`[ShipWorker] Errore AISStream: ${msg.error}`);
          return;
        }

        const report =
          msg.Message?.PositionReport ?? msg.Message?.StandardClassBPositionReport;
        if (!report) return;

        const pair = extractValidLatLon(
          report.Latitude ?? msg.MetaData?.latitude,
          report.Longitude ?? msg.MetaData?.longitude,
        );
        if (!pair) return;
        const [lat, lon] = pair;

        const mmsiRaw =
          msg.MetaData?.MMSI_String ||
          (msg.MetaData?.MMSI !== undefined ? String(msg.MetaData.MMSI) : undefined) ||
          (report.UserID !== undefined ? String(report.UserID) : undefined);

        if (!mmsiRaw) return;

        const shipName = msg.MetaData?.ShipName?.trim();
        const heading = normalizeHeading(report.TrueHeading, report.Cog);
        const speed = normalizeKnotsSpeed(report.Sog);

        const record: VehicleRecord = {
          id: `ship:${mmsiRaw}`,
          type: 'ship',
          callsign: shipName || `MMSI ${mmsiRaw}`,
          lat,
          lon,
          altitude: 0,
          speed,
          heading,
          updatedAt: Date.now(),
          meta: {
            operator: 'Traffico Marittimo AIS',
            mmsi: mmsiRaw,
            source: 'aisstream',
          },
        };

        this.store.upsert(record);
      } catch {
        // Ignore malformed packets
      }
    });

    ws.on('close', () => {
      if (this.stopped) return;
      const delayMs = Math.min(30_000, 2_000 * Math.pow(2, this.retryAttempt));
      this.retryAttempt++;
      this.reconnectTimer = setTimeout(() => this.connect(), delayMs);
      this.reconnectTimer.unref();
    });

    ws.on('error', (err) => {
      console.warn(`[ShipWorker] Errore WebSocket: ${err.message}`);
    });
  }
}
