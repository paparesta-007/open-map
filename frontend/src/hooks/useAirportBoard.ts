import { useEffect, useState } from 'react';
import type { AirportBoardResponse, AirportPin, BoundingBox } from '../types';
import { API_HTTP_BASE } from './useStopArrivals';

export async function fetchAirportsInBounds(
  bbox: BoundingBox,
  signal?: AbortSignal,
): Promise<AirportPin[]> {
  try {
    const params = new URLSearchParams({
      minLat: String(bbox.minLat),
      maxLat: String(bbox.maxLat),
      minLon: String(bbox.minLon),
      maxLon: String(bbox.maxLon),
    });
    const res = await fetch(`${API_HTTP_BASE}/api/airports/bbox?${params.toString()}`, {
      signal,
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { airports?: AirportPin[] };
    return data.airports ?? [];
  } catch {
    return [];
  }
}

export async function searchAirports(
  query: string,
  signal?: AbortSignal,
): Promise<AirportPin[]> {
  const q = query.trim();
  if (q.length < 2) return [];
  try {
    const params = new URLSearchParams({ q });
    const res = await fetch(`${API_HTTP_BASE}/api/airports/search?${params.toString()}`, {
      signal,
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { airports?: AirportPin[] };
    return data.airports ?? [];
  } catch {
    return [];
  }
}

export function useAirportBoard(code: string | null) {
  const [board, setBoard] = useState<AirportBoardResponse | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!code) {
      setBoard(null);
      setLoading(false);
      return;
    }

    let disposed = false;
    let activeController: AbortController | null = null;

    const loadBoard = async (isInitial: boolean) => {
      activeController?.abort();
      const ctrl = new AbortController();
      activeController = ctrl;
      if (isInitial) setLoading(true);

      try {
        const res = await fetch(
          `${API_HTTP_BASE}/api/airports/${encodeURIComponent(code)}/board`,
          { signal: ctrl.signal },
        );
        if (!res.ok) {
          if (!disposed && isInitial) setBoard(null);
          return;
        }
        const json = (await res.json()) as AirportBoardResponse;
        if (!disposed) setBoard(json);
      } catch {
        // Aborted or transient network failure
      } finally {
        if (!disposed && isInitial) setLoading(false);
      }
    };

    void loadBoard(true);
    const timer = window.setInterval(() => {
      void loadBoard(false);
    }, 15_000);

    return () => {
      disposed = true;
      window.clearInterval(timer);
      activeController?.abort();
    };
  }, [code]);

  return { board, loading };
}
