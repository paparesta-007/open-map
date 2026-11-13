import type { Server as HttpServer } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import type { InMemorySpatialStore } from '../store/spatialStore.js';
import type { BoundingBox, ClientSubscribeMessage, VehicleType } from '../types.js';
import type { HubPoint } from '../workers/flightWorker.js';

interface ClientSession {
  ws: WebSocket;
  bbox: BoundingBox;
  altitude: number;
  filters: VehicleType[];
  search?: string;
  hasSubscribed: boolean;
}

const VALID_TYPES = new Set<VehicleType>(['aircraft', 'ship', 'train', 'metro', 'tram', 'bus']);

const DEFAULT_BBOX: BoundingBox = {
  minLat: -85,
  maxLat: 85,
  minLon: -180,
  maxLon: 180,
};

export class ClientGateway {
  private readonly store: InMemorySpatialStore;
  private readonly wss: WebSocketServer;
  private readonly clients = new Map<WebSocket, ClientSession>();
  private readonly broadcastIntervalMs: number;
  private onViewportFocus?: (lat: number, lon: number) => void;
  private timer?: NodeJS.Timeout;

  constructor(
    server: HttpServer,
    store: InMemorySpatialStore,
    broadcastIntervalMs = 2000,
  ) {
    this.store = store;
    this.broadcastIntervalMs = broadcastIntervalMs;
    this.wss = new WebSocketServer({ server, path: '/ws' });
    this.setupListeners();
  }

  setViewportFocusListener(listener: (lat: number, lon: number) => void): void {
    this.onViewportFocus = listener;
  }

  private setupListeners(): void {
    this.wss.on('connection', (ws) => {
      const session: ClientSession = {
        ws,
        bbox: { ...DEFAULT_BBOX },
        altitude: 4_000_000,
        filters: ['aircraft', 'ship', 'train', 'metro', 'tram', 'bus'],
        hasSubscribed: false,
      };
      this.clients.set(ws, session);
      this.sendSnapshot(session);

      ws.on('message', (raw) => {
        try {
          const msg = JSON.parse(raw.toString()) as Partial<ClientSubscribeMessage>;
          if (msg.type === 'subscribe' && msg.bbox) {
            session.hasSubscribed = true;
            session.bbox = {
              minLat: Number(msg.bbox.minLat ?? -85),
              maxLat: Number(msg.bbox.maxLat ?? 85),
              minLon: Number(msg.bbox.minLon ?? -180),
              maxLon: Number(msg.bbox.maxLon ?? 180),
            };
            if (typeof msg.altitude === 'number' && Number.isFinite(msg.altitude)) {
              session.altitude = msg.altitude;
            }
            if (Array.isArray(msg.filters)) {
              session.filters = msg.filters.filter((t): t is VehicleType => VALID_TYPES.has(t));
            }
            session.search = typeof msg.search === 'string' ? msg.search : undefined;

            if (session.altitude < 3_500_000 && session.filters.includes('aircraft')) {
              const { lat, lon } = this.computeSessionCenter(session);
              this.onViewportFocus?.(lat, lon);
            }

            this.sendSnapshot(session);
          }
        } catch {
          // Ignore invalid payloads
        }
      });

      ws.on('close', () => this.clients.delete(ws));
      ws.on('error', () => this.clients.delete(ws));
    });
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      for (const session of this.clients.values()) {
        if (session.ws.readyState === WebSocket.OPEN) {
          this.sendSnapshot(session);
        }
      }
    }, this.broadcastIntervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    this.wss.close();
  }

  getClientCount(): number {
    return this.clients.size;
  }

  private computeSessionCenter(session: ClientSession): { lat: number; lon: number } {
    const lat = (session.bbox.minLat + session.bbox.maxLat) / 2;
    const lon =
      session.bbox.minLon <= session.bbox.maxLon
        ? (session.bbox.minLon + session.bbox.maxLon) / 2
        : ((((session.bbox.minLon + (session.bbox.maxLon + 360)) / 2 + 180) % 360) - 180);
    return { lat, lon };
  }

  getActiveFocusPoints(): HubPoint[] {
    const points: HubPoint[] = [];
    for (const session of this.clients.values()) {
      if (!session.filters.includes('aircraft')) continue;
      if (session.altitude > 4_000_000) continue;
      const { lat, lon } = this.computeSessionCenter(session);
      points.push({ lat, lon, radiusNm: 250 });
    }
    return points;
  }

  private sendSnapshot(session: ClientSession): void {
    if (session.ws.readyState !== WebSocket.OPEN) return;

    const maxResults =
      session.altitude < 30_000
        ? 1400
        : session.altitude < 180_000
          ? 750
          : session.altitude < 700_000
            ? 380
            : session.altitude < 2_500_000
              ? 240
              : 160;

    // Server-side zoom declutter so high-altitude snapshots never serialize thousands of hidden urban buses
    const shouldDeclutter = session.hasSubscribed && !session.search?.trim();
    const effectiveFilters = shouldDeclutter
      ? session.filters.filter((type) => {
          if ((type === 'bus' || type === 'tram' || type === 'metro') && session.altitude > 140_000) {
            return false;
          }
          if (type === 'train' && session.altitude > 320_000) {
            return false;
          }
          return true;
        })
      : session.filters;

    const vehicles =
      effectiveFilters.length === 0
        ? []
        : this.store.queryBBox(session.bbox, effectiveFilters, maxResults, session.search);

    session.ws.send(
      JSON.stringify({
        type: 'snapshot',
        timestamp: Date.now(),
        stats: this.store.getStats(),
        vehicles,
      }),
    );
  }
}
