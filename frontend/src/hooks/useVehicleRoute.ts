import { useEffect, useState } from 'react';
import type { VehicleRouteDetails } from '../types';
import { API_HTTP_BASE } from './useStopArrivals';

const API_BASE = API_HTTP_BASE;

export function useVehicleRoute(selectedId: string | null) {
  const [route, setRoute] = useState<VehicleRouteDetails | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    setRoute(null);
    if (!selectedId) {
      setLoading(false);
      return;
    }

    let disposed = false;
    let activeController: AbortController | null = null;
    let fastRetryTimer: number | null = null;
    let fastRetries = 0;

    const fetchRoute = async (isInitial: boolean) => {
      activeController?.abort();
      const ctrl = new AbortController();
      activeController = ctrl;

      if (isInitial) setLoading(true);

      try {
        const res = await fetch(
          `${API_BASE}/api/vehicles/${encodeURIComponent(selectedId)}/route`,
          { signal: ctrl.signal },
        );
        if (!res.ok) {
          if (!disposed && isInitial) setRoute(null);
          return;
        }
        const data = (await res.json()) as VehicleRouteDetails;
        if (!disposed) {
          setRoute(data);
          // If backend was still warming GTFS stop_times on first click, retry quickly instead of waiting 18s
          const missingStops =
            data.allStops.length === 0 &&
            !data.flightInfo &&
            !data.shipInfo;
          if (missingStops && fastRetries < 3) {
            fastRetries += 1;
            if (fastRetryTimer !== null) window.clearTimeout(fastRetryTimer);
            fastRetryTimer = window.setTimeout(() => {
              if (!disposed) void fetchRoute(false);
            }, 2_500);
          }
        }
      } catch {
        // Aborted or transient network failure
      } finally {
        if (!disposed && isInitial) {
          setLoading(false);
        }
      }
    };

    void fetchRoute(true);
    const refreshTimer = window.setInterval(() => {
      void fetchRoute(false);
    }, 18_000);

    return () => {
      disposed = true;
      window.clearInterval(refreshTimer);
      if (fastRetryTimer !== null) window.clearTimeout(fastRetryTimer);
      activeController?.abort();
    };
  }, [selectedId]);

  return { route, loading };
}
