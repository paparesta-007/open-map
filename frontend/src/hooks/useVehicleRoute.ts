import { useEffect, useState } from 'react';
import type { VehicleRouteDetails } from '../types';

function resolveApiBaseUrl(): string {
  const explicit = import.meta.env.VITE_API_URL;
  if (explicit) return explicit.replace(/\/$/, '');

  const wsUrl = import.meta.env.VITE_WS_URL || 'ws://localhost:4000/ws';
  return wsUrl
    .replace(/^wss:/i, 'https:')
    .replace(/^ws:/i, 'http:')
    .replace(/\/ws\/?$/i, '');
}

const API_BASE = resolveApiBaseUrl();

export function useVehicleRoute(selectedId: string | null) {
  const [route, setRoute] = useState<VehicleRouteDetails | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!selectedId) {
      setRoute(null);
      setLoading(false);
      return;
    }

    let disposed = false;
    let activeController: AbortController | null = null;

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
      activeController?.abort();
    };
  }, [selectedId]);

  return { route, loading };
}
