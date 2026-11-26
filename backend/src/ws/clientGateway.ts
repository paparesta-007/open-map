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
  lastSnapshotSig?: string;
  lastSentAt?: number;
}

const VALID_TYPES = new Set<VehicleType>(['aircraft', 'ship', 'train', 'metro', 'tram', 'bus']);
const MEDIUM_VIEW_URBAN_ALTITUDE_M = 22_000;
const HIGH_VIEW_RAIL_ALTITUDE_M = 1_800_000;

const DEFAULT_BBOX: BoundingBox = {
  minLat: -85,
  maxLat: 85,
  minLon: -180,
  maxLon: 180,
};

export interface ViewportFocusTypes {
  aircraft: boolean;
  ship: boolean;
}

export class ClientGateway {
  private readonly store: InMemorySpatialStore;
  private readonly wss: WebSocketServer;
  private readonly clients = new Map<WebSocket, ClientSession>();
  private readonly broadcastIntervalMs: number;
  private onViewportFocus?: (lat: number, lon: number, activeTypes: ViewportFocusTypes) => void;
  private timer?: NodeJS.Timeout;

  constructor(
    server: HttpServer,
    store: InMemorySpatialStore,
    broadcastIntervalMs = 2000,
  ) {
    this.store = store;
    this.broadcastIntervalMs = broadcastIntervalMs;
    this.wss = new WebSocketServer({
      server,
      path: '/ws',
      perMessageDeflate: {
        threshold: 1024,
      },
    });
    this.setupListeners();
  }

  setViewportFocusListener(
    listener: (lat: number, lon: number, activeTypes: ViewportFocusTypes) => void,
  ): void {
    this.onViewportFocus = listener;
  }

  private setupListeners(): void {
    this.wss.on('connection', (ws) => {
      const session: ClientSession = {
        ws,
        bbox: { ...DEFAULT_BBOX },
        altitude: 4_000_000,
        filters: ['train', 'metro', 'tram', 'bus'],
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

            const wantsAircraft = session.filters.includes('aircraft');
            const wantsShip = session.filters.includes('ship');
            if (session.altitude < 3_500_000 && (wantsAircraft || wantsShip)) {
              const { lat, lon } = this.computeSessionCenter(session);
              this.onViewportFocus?.(lat, lon, { aircraft: wantsAircraft, ship: wantsShip });
            }

            session.lastSnapshotSig = undefined;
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

  getActiveViewports(): BoundingBox[] {
    const boxes: BoundingBox[] = [];
    for (const session of this.clients.values()) {
      if (session.ws.readyState !== WebSocket.OPEN || !session.hasSubscribed) continue;
      boxes.push(session.bbox);
    }
    return boxes;
  }

  private computeSessionCenter(session: ClientSession): { lat: number; lon: number } {
    const lat = (session.bbox.minLat + session.bbox.maxLat) / 2;
    const lon =
      session.bbox.minLon <= session.bbox.maxLon
        ? (session.bbox.minLon + session.bbox.maxLon) / 2
        : ((((session.bbox.minLon + (session.bbox.maxLon + 360)) / 2 + 180) % 360) - 180);
    return { lat, lon };
  }

  hasActiveSubscribersFor(type: VehicleType): boolean {
    for (const session of this.clients.values()) {
      if (session.filters.includes(type)) return true;
    }
    return false;
  }

  getActiveFocusPoints(type: 'aircraft' | 'ship' = 'aircraft'): HubPoint[] {
    const points: HubPoint[] = [];
    for (const session of this.clients.values()) {
      if (!session.filters.includes(type)) continue;
      if (session.altitude > 4_000_000) continue;
      const { lat, lon } = this.computeSessionCenter(session);
      points.push({ lat, lon, radiusNm: 250 });
    }
    return points;
  }

  private sendSnapshot(session: ClientSession): void {
    if (session.ws.readyState !== WebSocket.OPEN) return;

    const maxResults =
      session.altitude < 6_000
        ? 380
        : session.altitude < 14_000
          ? 320
          : session.altitude < 22_000
            ? 280
            : session.altitude < 180_000
              ? 220
              : session.altitude < 700_000
                ? 180
                : 120;

    // Medium/wide view declutter: keep trains, long-distance coaches & aircraft as full icons above 22km,
    // plus a capped sample of urban/regional vehicles up to 1.800km so regional views show crisp dots.
    const shouldDeclutter = session.hasSubscribed && !session.search?.trim();
    const hasMacroFilter =
      session.filters.includes('aircraft') || session.filters.includes('train');
    const isRegionalDotZoom =
      shouldDeclutter &&
      session.altitude > MEDIUM_VIEW_URBAN_ALTITUDE_M &&
      session.altitude <= HIGH_VIEW_RAIL_ALTITUDE_M &&
      hasMacroFilter;
    const isContinentalDeclutter =
      shouldDeclutter && session.altitude > HIGH_VIEW_RAIL_ALTITUDE_M && hasMacroFilter;

    const effectiveFilters = isContinentalDeclutter
      ? session.filters.filter(
          (type) =>
            type !== 'bus' &&
            type !== 'tram' &&
            type !== 'metro' &&
            type !== 'ship' &&
            type !== 'train',
        )
      : session.filters;

    let vehicles: ReturnType<InMemorySpatialStore['queryBBox']> = [];
    if (effectiveFilters.length > 0) {
      if (isRegionalDotZoom) {
        const macroTypes = effectiveFilters.filter(
          (t) => t === 'aircraft' || t === 'train',
        );
        const urbanDotTypes = effectiveFilters.filter(
          (t) => t === 'bus' || t === 'tram' || t === 'metro' || t === 'ship',
        );
        const seen = new Set<string>();
        const pushUnique = (list: typeof vehicles) => {
          for (const v of list) {
            if (!seen.has(v.id)) {
              seen.add(v.id);
              vehicles.push(v);
            }
          }
        };
        if (macroTypes.length > 0) {
          pushUnique(
            this.store.queryBBox(session.bbox, macroTypes, maxResults, session.search),
          );
        }
        if (effectiveFilters.includes('bus')) {
          pushUnique(
            this.store.queryBBox(
              session.bbox,
              ['bus'],
              Math.min(80, maxResults),
              session.search,
              true,
            ),
          );
        }
        if (urbanDotTypes.length > 0) {
          pushUnique(
            this.store.queryBBox(session.bbox, urbanDotTypes, 180, session.search),
          );
        }
      } else {
        vehicles = this.store.queryBBox(
          session.bbox,
          effectiveFilters,
          maxResults,
          session.search,
        );
      }
    }

    const now = Date.now();
    // Lightweight signature to skip redundant WebSocket frames when nothing moved in the viewport
    let sig = `${vehicles.length}|`;
    for (let i = 0; i < vehicles.length; i++) {
      const v = vehicles[i];
      sig += `${v.id}:${v.updatedAt}:${Math.round(v.lat * 1e4)},${Math.round(v.lon * 1e4)};`;
    }
    if (
      session.lastSnapshotSig === sig &&
      session.lastSentAt !== undefined &&
      now - session.lastSentAt < 10_000
    ) {
      return;
    }
    session.lastSnapshotSig = sig;
    session.lastSentAt = now;

    session.ws.send(
      JSON.stringify({
        type: 'snapshot',
        timestamp: now,
        stats: this.store.getStats(),
        vehicles,
      }),
    );
  }
}
