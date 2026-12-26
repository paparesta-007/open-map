import type { Server as HttpServer } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import type { InMemorySpatialStore } from '../store/spatialStore.js';
import type { BoundingBox, ClientSubscribeMessage, StoreStats, VehicleType } from '../types.js';
import type { HubPoint } from '../workers/flightWorker.js';

interface ClientSession {
  ws: WebSocket;
  bbox: BoundingBox;
  altitude: number;
  filters: VehicleType[];
  search?: string;
  hasSubscribed: boolean;
  clientSupportsDelta: boolean;
  isAlive: boolean;
  lastVehiclesById: Map<string, string> | null;
  lastSnapshotSig?: string;
  lastSentAt?: number;
}

const IS_BUN = typeof (globalThis as { Bun?: unknown }).Bun !== 'undefined';

const VALID_TYPES = new Set<VehicleType>(['aircraft', 'ship', 'train', 'metro', 'tram', 'bus']);
const MEDIUM_VIEW_URBAN_ALTITUDE_M = 22_000;
const HIGH_VIEW_RAIL_ALTITUDE_M = 1_800_000;

/**
 * Parametri centralizzati densità WebSocket (modifica qui per testare):
 * - regionalUrbanDotLimit: max bus/tram/metro/navi inviati nella vista regionale (22km–1800km)
 * - maxResultsByAltitude: tetto massimo per fascia di altitudine (in metri)
 */
export const GATEWAY_DENSITY_CONFIG = {
  regionalUrbanDotLimit: 2000,
  maxResultsUnder6km: 1200,
  maxResultsUnder14km: 1100,
  maxResultsUnder22km: 950,
  maxResultsUnder180km: 800,
  maxResultsUnder700km: 550,
  maxResultsWide: 350,
};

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
  private onViewportBBox?: (bbox: BoundingBox, altitude: number) => void;
  private timer?: NodeJS.Timeout;
  private heartbeatTimer?: NodeJS.Timeout;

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
      maxPayload: 16 * 1024,
      perMessageDeflate:
        IS_BUN || process.env.WS_PER_MESSAGE_DEFLATE === 'false'
          ? false
          : {
              serverNoContextTakeover: true,
              clientNoContextTakeover: true,
              threshold: 1024,
              concurrencyLimit: 10,
              zlibDeflateOptions: {
                chunkSize: 4 * 1024,
                memLevel: 4,
                level: 4,
              },
              zlibInflateOptions: {
                chunkSize: 4 * 1024,
              },
            },
    });
    this.setupListeners();
  }

  setViewportFocusListener(
    listener: (lat: number, lon: number, activeTypes: ViewportFocusTypes) => void,
  ): void {
    this.onViewportFocus = listener;
  }

  setViewportBBoxListener(listener: (bbox: BoundingBox, altitude: number) => void): void {
    this.onViewportBBox = listener;
  }

  private setupListeners(): void {
    this.wss.on('connection', (ws) => {
      const session: ClientSession = {
        ws,
        bbox: { ...DEFAULT_BBOX },
        altitude: 4_000_000,
        filters: ['train', 'metro', 'tram', 'bus'],
        hasSubscribed: false,
        clientSupportsDelta: false,
        isAlive: true,
        lastVehiclesById: null,
      };
      this.clients.set(ws, session);
      this.sendSnapshot(session);

      ws.on('pong', () => {
        session.isAlive = true;
      });

      ws.on('message', (raw) => {
        session.isAlive = true;
        try {
          const msg = JSON.parse(raw.toString()) as Partial<ClientSubscribeMessage>;
          if (msg.type === 'subscribe' && msg.bbox) {
            const minLat = Number(msg.bbox.minLat ?? -85);
            const maxLat = Number(msg.bbox.maxLat ?? 85);
            const minLon = Number(msg.bbox.minLon ?? -180);
            const maxLon = Number(msg.bbox.maxLon ?? 180);
            if (![minLat, maxLat, minLon, maxLon].every(Number.isFinite)) {
              return;
            }
            const firstSub = !session.hasSubscribed;
            session.hasSubscribed = true;
            if (typeof msg.delta === 'boolean') {
              if (msg.delta !== session.clientSupportsDelta) {
                session.lastVehiclesById = null;
              }
              session.clientSupportsDelta = msg.delta;
            }
            if (firstSub) {
              session.lastVehiclesById = null;
            }
            session.bbox = { minLat, maxLat, minLon, maxLon };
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
            if (session.altitude < 120_000) {
              this.onViewportBBox?.(session.bbox, session.altitude);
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
      const tickStats = this.clients.size > 0 ? this.store.getStats() : undefined;
      for (const session of this.clients.values()) {
        if (session.ws.readyState === WebSocket.OPEN) {
          this.sendSnapshot(session, tickStats);
        }
      }
    }, this.broadcastIntervalMs);
    this.timer.unref();
    if (!this.heartbeatTimer) {
      this.heartbeatTimer = setInterval(() => {
        for (const [ws, session] of this.clients) {
          if (!session.isAlive || ws.readyState !== WebSocket.OPEN) {
            this.clients.delete(ws);
            try {
              ws.terminate();
            } catch {
              // ignore
            }
            continue;
          }
          session.isAlive = false;
          try {
            ws.ping();
          } catch {
            this.clients.delete(ws);
          }
        }
      }, 30_000);
      this.heartbeatTimer.unref();
    }
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = undefined;
    }
    for (const ws of this.clients.keys()) {
      try {
        ws.close(1001, 'Server shutting down');
      } catch {
        // ignore
      }
    }
    this.clients.clear();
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

  private sendSnapshot(session: ClientSession, cachedStats?: StoreStats): void {
    if (session.ws.readyState !== WebSocket.OPEN) return;

    const REGIONAL_URBAN_DOT_LIMIT = GATEWAY_DENSITY_CONFIG.regionalUrbanDotLimit;
    const maxResults =
      session.altitude < 6_000
        ? GATEWAY_DENSITY_CONFIG.maxResultsUnder6km
        : session.altitude < 14_000
          ? GATEWAY_DENSITY_CONFIG.maxResultsUnder14km
          : session.altitude < 22_000
            ? GATEWAY_DENSITY_CONFIG.maxResultsUnder22km
            : session.altitude < 180_000
              ? GATEWAY_DENSITY_CONFIG.maxResultsUnder180km
              : session.altitude < 700_000
                ? GATEWAY_DENSITY_CONFIG.maxResultsUnder700km
                : GATEWAY_DENSITY_CONFIG.maxResultsWide;

    // Medium/wide view declutter: keep trains, long-distance coaches & aircraft as full icons above 22km,
    // plus a capped sample of urban/regional vehicles up to 1.800km so regional views show crisp dots.
    const shouldDeclutter = session.hasSubscribed && !session.search?.trim();
    if (session.ws.bufferedAmount > 256 * 1024) {
      return;
    }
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
            this.store.queryBBox(
              session.bbox,
              urbanDotTypes,
              REGIONAL_URBAN_DOT_LIMIT,
              session.search,
            ),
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
    if (session.clientSupportsDelta) {
      const nextFingerprints = new Map<string, string>();
      const upserted: typeof vehicles = [];
      const prevMap = session.lastVehiclesById;

      for (let i = 0; i < vehicles.length; i++) {
        const v = vehicles[i];
        const fp = `${Math.round(v.lat * 1e5)}|${Math.round(v.lon * 1e5)}|${Math.round(v.heading ?? 0)}|${Math.round(v.speed ?? 0)}|${v.callsign}|${v.meta?.routeId ?? ''}`;
        nextFingerprints.set(v.id, fp);
        if (prevMap && prevMap.get(v.id) !== fp) {
          upserted.push(v);
        }
      }

      if (!prevMap) {
        session.lastVehiclesById = nextFingerprints;
        session.lastSentAt = now;
        session.ws.send(
          JSON.stringify({
            type: 'snapshot',
            timestamp: now,
            subscribed: session.hasSubscribed,
            stats: cachedStats ?? this.store.getStats(),
            vehicles,
          }),
        );
        return;
      }

      const removed: string[] = [];
      for (const prevId of prevMap.keys()) {
        if (!nextFingerprints.has(prevId)) {
          removed.push(prevId);
        }
      }

      if (
        upserted.length === 0 &&
        removed.length === 0 &&
        session.lastSentAt !== undefined &&
        now - session.lastSentAt < 25_000
      ) {
        return;
      }

      session.lastVehiclesById = nextFingerprints;
      session.lastSentAt = now;

      // If almost everything changed (e.g. teleporting cities), a clean snapshot is smaller than huge upserted+removed lists
      if (upserted.length + removed.length > Math.max(20, vehicles.length * 0.8)) {
        session.ws.send(
          JSON.stringify({
            type: 'snapshot',
            timestamp: now,
            subscribed: session.hasSubscribed,
            stats: cachedStats ?? this.store.getStats(),
            vehicles,
          }),
        );
        return;
      }

      session.ws.send(
        JSON.stringify({
          type: 'delta',
          timestamp: now,
          stats: cachedStats ?? this.store.getStats(),
          upserted,
          removed,
        }),
      );
      return;
    }

    // Legacy snapshot-only client path
    let sig = `${vehicles.length}|`;
    for (let i = 0; i < vehicles.length; i++) {
      const v = vehicles[i];
      sig += `${v.id}:${v.updatedAt}:${Math.round(v.lat * 1e4)},${Math.round(v.lon * 1e4)};`;
    }
    if (
      session.lastSnapshotSig === sig &&
      session.lastSentAt !== undefined &&
      now - session.lastSentAt < 25_000
    ) {
      return;
    }
    session.lastSnapshotSig = sig;
    session.lastSentAt = now;

    session.ws.send(
      JSON.stringify({
        type: 'snapshot',
        timestamp: now,
        subscribed: session.hasSubscribed,
        stats: cachedStats ?? this.store.getStats(),
        vehicles,
      }),
    );
  }
}
