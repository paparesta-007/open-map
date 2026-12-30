import { useEffect, useState } from 'react';
import type { MapStopPin, StopArrivalsResponse, StopSelection, VehicleType } from '../types';

export function isLanDevOrigin(): boolean {
  if (typeof window === 'undefined' || !import.meta.env.DEV) return false;
  const host = window.location.hostname;
  return Boolean(host && host !== 'localhost' && host !== '127.0.0.1');
}

export function adaptLocalUrlForLan(rawUrl: string): string {
  if (typeof window === 'undefined') return rawUrl;
  const host = window.location.hostname;
  if (!host || host === 'localhost' || host === '127.0.0.1') return rawUrl;
  return rawUrl.replace(/\/\/(localhost|127\.0\.0\.1)(?=[:/]|$)/i, `//${host}`);
}

const DEFAULT_HOST =
  typeof window !== 'undefined' && window.location.hostname ? window.location.hostname : 'localhost';

const RAW_ENV_HTTP =
  (import.meta.env.VITE_API_URL as string | undefined) ||
  ((import.meta.env.VITE_WS_URL as string | undefined)
    ? (import.meta.env.VITE_WS_URL as string)
        .replace(/^ws:/i, 'http:')
        .replace(/^wss:/i, 'https:')
        .replace(/\/ws\/?$/i, '')
    : '');

const ENV_POINTS_LOCAL = !RAW_ENV_HTTP || /\/\/(localhost|127\.0\.0\.1)(?=[:/]|$)/i.test(RAW_ENV_HTTP);

// In Vite dev on LAN (e.g. Android testing), route /api through Vite's same-origin proxy on port 5173
// so port 4000 does not need to be opened in Windows Firewall.
export const API_HTTP_BASE =
  isLanDevOrigin() && ENV_POINTS_LOCAL
    ? ''
    : adaptLocalUrlForLan(RAW_ENV_HTTP || `http://${DEFAULT_HOST}:4000`);

export async function lookupNearbyStop(
  lat: number,
  lon: number,
  radiusMeters = 55,
  options?: { name?: string; preferType?: VehicleType },
): Promise<MapStopPin | null> {
  try {
    const params = new URLSearchParams({
      lat: String(lat),
      lon: String(lon),
      radius: String(radiusMeters),
    });
    if (options?.name) params.set('name', options.name);
    if (options?.preferType) params.set('preferType', options.preferType);
    const res = await fetch(`${API_HTTP_BASE}/api/stops/nearby?${params.toString()}`);
    if (!res.ok) return null;
    return (await res.json()) as MapStopPin;
  } catch {
    return null;
  }
}

export async function fetchLineShapes(
  feedId: string,
  line: string,
  signal?: AbortSignal,
): Promise<Array<{ directionId?: number; headsign?: string; shape: Array<[number, number]> }>> {
  try {
    const params = new URLSearchParams({ feedId, line });
    const res = await fetch(`${API_HTTP_BASE}/api/lines/shape?${params.toString()}`, { signal });
    if (!res.ok) return [];
    const json = (await res.json()) as {
      shape?: Array<[number, number]>;
      shapes?: Array<{ directionId?: number; headsign?: string; shape: Array<[number, number]> }>;
    };
    if (Array.isArray(json.shapes) && json.shapes.length > 0) {
      return json.shapes.filter((s) => Array.isArray(s.shape) && s.shape.length >= 2);
    }
    if (Array.isArray(json.shape) && json.shape.length >= 2) {
      return [{ directionId: 0, shape: json.shape }];
    }
    return [];
  } catch {
    return [];
  }
}

export async function fetchLineShape(
  feedId: string,
  line: string,
): Promise<Array<[number, number]>> {
  const list = await fetchLineShapes(feedId, line);
  return list[0]?.shape ?? [];
}

export function useStopArrivals(
  stop: StopSelection | null,
  includeSiblings?: boolean,
): {
  data: StopArrivalsResponse | null;
  loading: boolean;
} {
  const [data, setData] = useState<StopArrivalsResponse | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    setData(null);
    if (!stop) {
      setLoading(false);
      return;
    }

    let cancelled = false;
    const controller = new AbortController();
    let fastRetryTimer: number | null = null;
    let fastRetries = 0;

    const fetchArrivals = async (showSpinner: boolean) => {
      if (showSpinner) setLoading(true);
      try {
        const params = new URLSearchParams();
        if (stop.feedId) params.set('feedId', stop.feedId);
        if (stop.lat !== undefined) params.set('lat', String(stop.lat));
        if (stop.lon !== undefined) params.set('lon', String(stop.lon));
        if (stop.stopName) params.set('name', stop.stopName);
        if (includeSiblings !== undefined) params.set('includeSiblings', String(includeSiblings));

        const url = `${API_HTTP_BASE}/api/stops/${encodeURIComponent(stop.stopId)}/arrivals?${params.toString()}`;
        const res = await fetch(url, { signal: controller.signal });
        if (!res.ok) return;
        const json = (await res.json()) as StopArrivalsResponse;
        if (!cancelled) {
          setData(json);
          // Retry quickly if backend was still indexing stop_times or warming static GTFS
          if ((json.arrivals?.length ?? 0) === 0 && fastRetries < 3) {
            fastRetries += 1;
            if (fastRetryTimer !== null) window.clearTimeout(fastRetryTimer);
            fastRetryTimer = window.setTimeout(() => {
              if (!cancelled) void fetchArrivals(false);
            }, 2_500);
          }
        }
      } catch {
        // Ignore abort / transient fetch errors
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void fetchArrivals(true);
    const timer = window.setInterval(() => {
      void fetchArrivals(false);
    }, 15_000);

    return () => {
      cancelled = true;
      controller.abort();
      if (fastRetryTimer !== null) window.clearTimeout(fastRetryTimer);
      window.clearInterval(timer);
    };
  }, [stop?.stopId, stop?.feedId, stop?.lat, stop?.lon, stop?.stopName, includeSiblings]);

  return { data, loading };
}
