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

    const scheduleFastRetry = () => {
      if (disposed || fastRetries >= 4) return;
      fastRetries += 1;
      const delayMs = fastRetries === 1 ? 1_200 : fastRetries === 2 ? 2_500 : 4_000;
      if (fastRetryTimer !== null) window.clearTimeout(fastRetryTimer);
      fastRetryTimer = window.setTimeout(() => {
        if (!disposed) void fetchRoute(false);
      }, delayMs);
    };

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
          if (!disposed) {
            if (isInitial) setRoute(null);
            scheduleFastRetry();
          }
          return;
        }
        const data = (await res.json()) as VehicleRouteDetails;
        if (!disposed) {
          const isEmptySurface =
            data.allStops.length === 0 &&
            !data.flightInfo &&
            !data.shipInfo;
          setRoute((prev) => {
            // Never overwrite an already-loaded complete route with a transient empty payload
            if (isEmptySurface && prev && prev.allStops.length > 0) return prev;
            return data;
          });
          if (isEmptySurface || (!data.flightInfo && !data.shipInfo && data.shape.length < 2)) {
            scheduleFastRetry();
          }
        }
      } catch (err) {
        if (!disposed && !(err instanceof DOMException && err.name === 'AbortError')) {
          scheduleFastRetry();
        }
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
