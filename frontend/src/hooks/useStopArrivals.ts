import { useEffect, useState } from 'react';
import type { MapStopPin, StopArrivalsResponse, StopSelection, VehicleType } from '../types';

export const API_HTTP_BASE =
  (import.meta.env.VITE_API_URL as string | undefined) ||
  ((import.meta.env.VITE_WS_URL as string | undefined)
    ? (import.meta.env.VITE_WS_URL as string)
        .replace(/^ws:/i, 'http:')
        .replace(/^wss:/i, 'https:')
        .replace(/\/ws\/?$/i, '')
    : 'http://localhost:4000');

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

export async function fetchLineShape(
  feedId: string,
  line: string,
): Promise<Array<[number, number]>> {
  try {
    const params = new URLSearchParams({ feedId, line });
    const res = await fetch(`${API_HTTP_BASE}/api/lines/shape?${params.toString()}`);
    if (!res.ok) return [];
    const json = (await res.json()) as { shape?: Array<[number, number]> };
    return json.shape ?? [];
  } catch {
    return [];
  }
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
    if (!stop) {
      setData(null);
      setLoading(false);
      return;
    }

    let cancelled = false;
    const controller = new AbortController();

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
      window.clearInterval(timer);
    };
  }, [stop?.stopId, stop?.feedId, stop?.lat, stop?.lon, stop?.stopName, includeSiblings]);

  return { data, loading };
}
