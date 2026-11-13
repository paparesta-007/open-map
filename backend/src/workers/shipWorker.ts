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

const KNOTS_TO_MS = 0.514444;
const AISSTREAM_WS_URL = 'wss://stream.aisstream.io/v0/stream';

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

export class ShipWorker {
  private readonly store: InMemorySpatialStore;
  private readonly apiKey: string;
  private readonly boundingBoxes: number[][][];
  private ws?: WebSocket;
  private reconnectTimer?: NodeJS.Timeout;
  private stopped = false;
  private retryAttempt = 0;

  constructor(store: InMemorySpatialStore) {
    this.store = store;
    this.apiKey = (process.env.AISSTREAM_API_KEY || '').trim();
    this.boundingBoxes = parseBoundingBoxes(process.env.AISSTREAM_BOUNDING_BOXES);
  }

  start(): void {
    if (!this.apiKey) {
      console.log(
        '[ShipWorker] AISStream non configurato ( i vaporetti di Venezia restano attivi via GTFS-RT; aggiungi AISSTREAM_API_KEY per navi globali).',
      );
      return;
    }

    this.stopped = false;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
    if (this.ws) {
      this.ws.removeAllListeners();
      this.ws.close();
      this.ws = undefined;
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

        const lat = report.Latitude ?? msg.MetaData?.latitude;
        const lon = report.Longitude ?? msg.MetaData?.longitude;
        if (typeof lat !== 'number' || typeof lon !== 'number') return;
        if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return;

        const mmsiRaw =
          msg.MetaData?.MMSI_String ||
          (msg.MetaData?.MMSI !== undefined ? String(msg.MetaData.MMSI) : undefined) ||
          (report.UserID !== undefined ? String(report.UserID) : undefined);

        if (!mmsiRaw) return;

        const shipName = msg.MetaData?.ShipName?.trim();
        const heading =
          typeof report.TrueHeading === 'number' &&
          report.TrueHeading >= 0 &&
          report.TrueHeading < 360
            ? report.TrueHeading
            : typeof report.Cog === 'number' && report.Cog >= 0 && report.Cog < 360
              ? report.Cog
              : 0;

        const speedKnots = typeof report.Sog === 'number' && report.Sog < 102.2 ? report.Sog : 0;

        const record: VehicleRecord = {
          id: `ship:${mmsiRaw}`,
          type: 'ship',
          callsign: shipName || `MMSI ${mmsiRaw}`,
          lat,
          lon,
          altitude: 0,
          speed: Math.max(0, speedKnots * KNOTS_TO_MS),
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
