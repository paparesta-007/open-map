import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  BoundingBox,
  DeltaPayload,
  SnapshotPayload,
  StoreStats,
  VehicleRecord,
  VehicleType,
} from '../types';

export type ConnectionStatus = 'connecting' | 'connected' | 'reconnecting';

/** Numero massimo di mezzi mantenuti dal client WebSocket (ridotto automaticamente su mobile/low-end). */
function detectMaxClientVehicles(): number {
  if (typeof window === 'undefined') return 2500;
  const isTouch = Boolean(window.matchMedia?.('(pointer: coarse)').matches);
  const cores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 8 : 8;
  const mem =
    typeof navigator !== 'undefined'
      ? ((navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8)
      : 8;
  if (isTouch || cores <= 4 || mem <= 4) return 900;
  return 2500;
}

export const MAX_CLIENT_VEHICLES = detectMaxClientVehicles();

interface SubscriptionState {
  bbox: BoundingBox;
  altitude: number;
  filters: VehicleType[];
  search: string;
}

import { adaptLocalUrlForLan, isLanDevOrigin } from './useStopArrivals';

const DEFAULT_WS_HOST =
  typeof window !== 'undefined' && window.location.hostname ? window.location.hostname : 'localhost';
const RAW_ENV_WS =
  (import.meta.env.VITE_WS_URL as string | undefined) ||
  ((import.meta.env.VITE_API_URL as string | undefined)
    ? `${(import.meta.env.VITE_API_URL as string)
        .replace(/\/+$/, '')
        .replace(/^https:/i, 'wss:')
        .replace(/^http:/i, 'ws:')}/ws`
    : '');
const WS_POINTS_LOCAL = !RAW_ENV_WS || /\/\/(localhost|127\.0\.0\.1)(?=[:/]|$)/i.test(RAW_ENV_WS);
const DEFAULT_WS_URL =
  isLanDevOrigin() && WS_POINTS_LOCAL && typeof window !== 'undefined'
    ? `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}/ws`
    : adaptLocalUrlForLan(RAW_ENV_WS || `ws://${DEFAULT_WS_HOST}:4000/ws`);

const EMPTY_STATS: StoreStats = {
  aircraft: 0,
  ship: 0,
  train: 0,
  metro: 0,
  tram: 0,
  bus: 0,
  total: 0,
};

export function useLiveStream(initialSub: SubscriptionState) {
  const [status, setStatus] = useState<ConnectionStatus>('connecting');
  const [vehicles, setVehicles] = useState<VehicleRecord[]>([]);
  const [stats, setStats] = useState<StoreStats>(EMPTY_STATS);
  const [lastUpdateAt, setLastUpdateAt] = useState<number | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const subRef = useRef<SubscriptionState>(initialSub);
  const vehiclesMapRef = useRef<Map<string, VehicleRecord>>(new Map());
  const reconnectAttemptRef = useRef(0);
  const reconnectTimerRef = useRef<number | null>(null);
  const disposedRef = useRef(false);
  const hiddenFlushPendingRef = useRef(false);
  const latestHiddenStatsRef = useRef<StoreStats | null>(null);
  const latestHiddenTsRef = useRef<number | null>(null);

  const sendSubscription = useCallback((sub: SubscriptionState) => {
    subRef.current = sub;
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(
        JSON.stringify({
          type: 'subscribe',
          bbox: sub.bbox,
          altitude: sub.altitude,
          filters: sub.filters,
          search: sub.search,
          delta: true,
        }),
      );
    }
  }, []);

  useEffect(() => {
    disposedRef.current = false;

    const detachSocket = (ws: WebSocket | null) => {
      if (!ws) return;
      ws.onmessage = null;
      ws.onclose = null;
      ws.onerror = () => {
        // Ignore late errors from a detached socket.
      };
      if (ws.readyState === WebSocket.OPEN) {
        ws.onopen = null;
        ws.close();
      } else if (ws.readyState === WebSocket.CONNECTING) {
        // Defer close until open so React StrictMode cleanup doesn't close before handshake completes.
        ws.onopen = () => {
          ws.close();
        };
      } else {
        ws.onopen = null;
      }
    };

    const connect = () => {
      if (disposedRef.current) return;
      setStatus(reconnectAttemptRef.current === 0 ? 'connecting' : 'reconnecting');

      const ws = new WebSocket(DEFAULT_WS_URL);
      wsRef.current = ws;

      ws.onopen = () => {
        if (disposedRef.current) return;
        reconnectAttemptRef.current = 0;
        setStatus('connected');
        const sub = subRef.current;
        ws.send(
          JSON.stringify({
            type: 'subscribe',
            bbox: sub.bbox,
            altitude: sub.altitude,
            filters: sub.filters,
            search: sub.search,
            delta: true,
          }),
        );
      };

      ws.onmessage = (event) => {
        if (disposedRef.current) return;
        try {
          const payload = JSON.parse(event.data as string) as SnapshotPayload | DeltaPayload;
          if (payload.type === 'snapshot') {
            // Skip unsubscribed world snapshots once we've subscribed or already have viewport vehicles (prevents reconnect flash)
            if (payload.subscribed === false) {
              setStats(payload.stats);
              return;
            }
            const sliced = payload.vehicles.slice(0, MAX_CLIENT_VEHICLES);
            const nextMap = new Map<string, VehicleRecord>();
            for (const v of sliced) nextMap.set(v.id, v);
            vehiclesMapRef.current = nextMap;
            if (typeof document !== 'undefined' && document.hidden) {
              hiddenFlushPendingRef.current = true;
              latestHiddenStatsRef.current = payload.stats;
              latestHiddenTsRef.current = payload.timestamp;
            } else {
              setVehicles(sliced);
              setStats(payload.stats);
              setLastUpdateAt(payload.timestamp);
            }
          } else if (payload.type === 'delta') {
            const map = vehiclesMapRef.current;
            for (let i = 0; i < payload.removed.length; i++) {
              map.delete(payload.removed[i]);
            }
            for (let i = 0; i < payload.upserted.length; i++) {
              const v = payload.upserted[i];
              // Re-insert so newly updated vehicles are never evicted at the tail
              map.delete(v.id);
              map.set(v.id, v);
            }
            if (typeof document !== 'undefined' && document.hidden) {
              hiddenFlushPendingRef.current = true;
              latestHiddenStatsRef.current = payload.stats;
              latestHiddenTsRef.current = payload.timestamp;
              if (map.size > MAX_CLIENT_VEHICLES) {
                vehiclesMapRef.current = new Map(Array.from(map.entries()).slice(-MAX_CLIENT_VEHICLES));
              }
            } else {
              const nextList = Array.from(map.values()).slice(-MAX_CLIENT_VEHICLES);
              if (map.size > MAX_CLIENT_VEHICLES) {
                vehiclesMapRef.current = new Map(nextList.map((v) => [v.id, v]));
              }
              setVehicles(nextList);
              setStats(payload.stats);
              setLastUpdateAt(payload.timestamp);
            }
          }
        } catch {
          // Ignore malformed payloads
        }
      };

      ws.onclose = () => {
        if (disposedRef.current) return;
        setStatus('reconnecting');
        const delay = Math.min(12_000, 1_200 * Math.pow(2, reconnectAttemptRef.current));
        reconnectAttemptRef.current += 1;
        reconnectTimerRef.current = window.setTimeout(connect, delay);
      };

      ws.onerror = () => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.close();
        }
      };
    };

    const handleVisibilityChange = () => {
      if (typeof document === 'undefined' || document.hidden) return;
      if (!hiddenFlushPendingRef.current || disposedRef.current) return;
      hiddenFlushPendingRef.current = false;
      setVehicles(Array.from(vehiclesMapRef.current.values()).slice(-MAX_CLIENT_VEHICLES));
      if (latestHiddenStatsRef.current) {
        setStats(latestHiddenStatsRef.current);
        latestHiddenStatsRef.current = null;
      }
      if (latestHiddenTsRef.current !== null) {
        setLastUpdateAt(latestHiddenTsRef.current);
        latestHiddenTsRef.current = null;
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }

    connect();

    return () => {
      disposedRef.current = true;
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
      if (reconnectTimerRef.current !== null) {
        window.clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      detachSocket(wsRef.current);
      wsRef.current = null;
    };
  }, []);

  return {
    status,
    vehicles,
    stats,
    lastUpdateAt,
    sendSubscription,
  };
}
