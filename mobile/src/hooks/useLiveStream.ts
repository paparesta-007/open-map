import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ALL_VEHICLE_TYPES,
  buildLineWhitelistVehicleIds,
  buildSubscribePayload,
  evaluateVehicleZoomVisibility,
  type AirportPin,
  type BoundingBox,
  type DeltaPayload,
  type EverydayLayerKey,
  type EverydayOverlayResponse,
  type FuelStationRecord,
  type LineMapFocus,
  type MapStopPin,
  type MicromobilityRecord,
  type ParkingRecord,
  type SnapshotPayload,
  type StoreStats,
  type VehicleRecord,
  type VehicleRouteDetails,
  type VehicleTrackingMode,
  type VehicleType,
  type WebcamRecord,
} from '@livetracking/shared';
import { API_WS_URL, apiClient } from '../api';

export interface MobileOverlaysState {
  airports: boolean;
  parking: boolean;
  fuel: boolean;
  micromobility: boolean;
  webcams: boolean;
  ev: boolean;
  air: boolean;
  traffic: boolean;
  locker: boolean;
  alerts: boolean;
  essentials: boolean;
}

interface LiveStreamOptions {
  bounds: BoundingBox;
  altitudeM: number;
  zoom: number;
  enabledTypes: Set<VehicleType>;
  trackingMode: VehicleTrackingMode;
  selectedVehicleId: string | null;
  lineFocus: LineMapFocus | null;
  isolateSelectedVehicle: boolean;
  overlays: MobileOverlaysState;
}

const DEFAULT_STATS: StoreStats = {
  aircraft: 0,
  ship: 0,
  train: 0,
  metro: 0,
  tram: 0,
  bus: 0,
  total: 0,
};

const MAX_MOBILE_MARKERS = 140;

function spatialSubsample(
  list: VehicleRecord[],
  bounds: BoundingBox,
  maxItems: number,
  priorityId: string | null,
): VehicleRecord[] {
  if (list.length <= maxItems) return list;
  const cols = 14;
  const rows = 14;
  const latSpan = Math.max(0.0001, bounds.maxLat - bounds.minLat);
  const lonSpan = Math.max(0.0001, bounds.maxLon - bounds.minLon);
  const cells = new Map<number, VehicleRecord>();
  const out: VehicleRecord[] = [];
  for (const v of list) {
    if (priorityId && v.id === priorityId) {
      out.push(v);
      continue;
    }
    const r = Math.max(0, Math.min(rows - 1, Math.floor(((v.lat - bounds.minLat) / latSpan) * rows)));
    const c = Math.max(0, Math.min(cols - 1, Math.floor(((v.lon - bounds.minLon) / lonSpan) * cols)));
    const cell = r * cols + c;
    if (!cells.has(cell)) {
      cells.set(cell, v);
      out.push(v);
    }
    if (out.length >= maxItems) break;
  }
  return out;
}

export function useLiveStream({
  bounds,
  altitudeM,
  zoom,
  enabledTypes,
  trackingMode,
  selectedVehicleId,
  lineFocus,
  isolateSelectedVehicle,
  overlays,
}: LiveStreamOptions) {
  const wsRef = useRef<WebSocket | null>(null);
  const rawMapRef = useRef<Map<string, VehicleRecord>>(new Map());
  const lastPrewarmKeyRef = useRef<string>('');
  const [vehicles, setVehicles] = useState<VehicleRecord[]>([]);
  const [stats, setStats] = useState<StoreStats>(DEFAULT_STATS);
  const [connected, setConnected] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [selectedRoute, setSelectedRoute] = useState<VehicleRouteDetails | null>(null);
  const [routeLoading, setRouteLoading] = useState(false);
  const [stops, setStops] = useState<MapStopPin[]>([]);
  const [airports, setAirports] = useState<AirportPin[]>([]);
  const [parkings, setParkings] = useState<ParkingRecord[]>([]);
  const [fuelStations, setFuelStations] = useState<FuelStationRecord[]>([]);
  const [micromobility, setMicromobility] = useState<MicromobilityRecord[]>([]);
  const [webcams, setWebcams] = useState<WebcamRecord[]>([]);
  const [everyday, setEveryday] = useState<EverydayOverlayResponse | null>(null);

  const subscribeFilters = useMemo(() => {
    const active = ALL_VEHICLE_TYPES.filter((t) => enabledTypes.has(t));
    return active.length > 0 ? active : ALL_VEHICLE_TYPES;
  }, [enabledTypes]);

  const flushVisibleVehicles = useCallback(() => {
    const all = Array.from(rawMapRef.current.values());
    const lineWhitelist = lineFocus
      ? buildLineWhitelistVehicleIds(
          { feedId: lineFocus.feedId, line: lineFocus.line },
          lineFocus,
          all,
        )
      : null;

    const filtered: VehicleRecord[] = [];
    let hashCounter = 0;
    for (const v of all) {
      hashCounter = (hashCounter + 17) % 100;
      const isSelected = selectedVehicleId === v.id;
      if (isolateSelectedVehicle && selectedVehicleId && !isSelected) continue;
      if (lineWhitelist && !isSelected && !lineWhitelist.has(v.id)) continue;
      if (!enabledTypes.has(v.type) && !isSelected && !lineWhitelist?.has(v.id)) continue;

      const vis = evaluateVehicleZoomVisibility({
        record: v,
        altitude: altitudeM,
        hasPrimaryLongRange: enabledTypes.has('aircraft') || enabledTypes.has('train'),
        hash: hashCounter,
        isSelected,
        isHovered: false,
        isExplicitlyWhitelisted: Boolean(lineWhitelist?.has(v.id)),
      });
      if (vis.visible) {
        filtered.push(v);
      }
    }

    setVehicles(spatialSubsample(filtered, bounds, MAX_MOBILE_MARKERS, selectedVehicleId));
  }, [altitudeM, bounds, enabledTypes, isolateSelectedVehicle, lineFocus, selectedVehicleId]);

  const sendSubscribe = useCallback(() => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(
      buildSubscribePayload({
        bbox: bounds,
        altitude: Math.round(altitudeM),
        filters: subscribeFilters,
        delta: trackingMode !== 'livesim',
      }),
    );
  }, [altitudeM, bounds, subscribeFilters, trackingMode]);

  useEffect(() => {
    let closed = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let attempt = 0;

    const connect = () => {
      if (closed) return;
      const ws = new WebSocket(API_WS_URL);
      wsRef.current = ws;

      ws.onopen = () => {
        if (closed) {
          ws.close();
          return;
        }
        attempt = 0;
        setConnected(true);
        setReconnecting(false);
        ws.send(
          buildSubscribePayload({
            bbox: bounds,
            altitude: Math.round(altitudeM),
            filters: subscribeFilters,
            delta: trackingMode !== 'livesim',
          }),
        );
      };

      ws.onmessage = (evt) => {
        if (typeof evt.data !== 'string') return;
        try {
          const msg = JSON.parse(evt.data) as
            | SnapshotPayload
            | DeltaPayload
            | { type: 'pong' };
          if (msg.type === 'snapshot') {
            const nextMap = new Map<string, VehicleRecord>();
            for (const v of msg.vehicles ?? []) {
              nextMap.set(v.id, v);
            }
            rawMapRef.current = nextMap;
            if (msg.stats) setStats(msg.stats);
            flushVisibleVehicles();
          } else if (msg.type === 'delta') {
            const map = rawMapRef.current;
            for (const id of msg.removed ?? []) {
              map.delete(id);
            }
            for (const v of msg.upserted ?? []) {
              map.set(v.id, v);
            }
            if (msg.stats) setStats(msg.stats);
            flushVisibleVehicles();
          }
        } catch {
          // Ignore malformed WS frame
        }
      };

      ws.onclose = () => {
        setConnected(false);
        wsRef.current = null;
        if (closed) return;
        setReconnecting(true);
        const delay = Math.min(8000, 900 * Math.pow(1.4, attempt++));
        reconnectTimer = setTimeout(connect, delay);
      };

      ws.onerror = () => {
        ws.close();
      };
    };

    connect();

    const pingInterval = setInterval(() => {
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'ping' }));
      }
    }, 15_000);

    return () => {
      closed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      clearInterval(pingInterval);
      wsRef.current?.close();
      wsRef.current = null;
    };
  }, []);

  useEffect(() => {
    sendSubscribe();
    flushVisibleVehicles();
  }, [sendSubscribe, flushVisibleVehicles]);

  // Prewarm GTFS feeds when zooming into an area
  useEffect(() => {
    if (zoom < 10.5) return;
    const centerLat = (bounds.minLat + bounds.maxLat) / 2;
    const centerLon = (bounds.minLon + bounds.maxLon) / 2;
    const key = `${Math.round(centerLat * 4)}:${Math.round(centerLon * 4)}`;
    if (lastPrewarmKeyRef.current === key) return;
    lastPrewarmKeyRef.current = key;
    const timer = setTimeout(() => {
      void apiClient.prewarmViewport(centerLat, centerLon).catch(() => {});
    }, 250);
    return () => clearTimeout(timer);
  }, [bounds, zoom]);

  // Fetch stops in bounds at medium/high zoom
  useEffect(() => {
    if (zoom < 12.6) {
      setStops([]);
      return;
    }
    const ctrl = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const res = await apiClient.getStopsInBounds(bounds, false, ctrl.signal);
        setStops((res.stops ?? []).slice(0, 120));
      } catch {
        // Abort or transient error
      }
    }, 220);
    return () => {
      ctrl.abort();
      clearTimeout(timer);
    };
  }, [bounds, zoom]);

  // Fetch active overlays
  useEffect(() => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      if (overlays.airports && zoom >= 5.5) {
        apiClient
          .getAirportsInBounds(bounds, ctrl.signal)
          .then((list) => setAirports(list))
          .catch(() => {});
      } else {
        setAirports([]);
      }

      if (overlays.parking && zoom >= 12) {
        apiClient
          .getParkingsInBounds(bounds, 100, ctrl.signal)
          .then((r) => setParkings(r.parkings ?? []))
          .catch(() => {});
      } else {
        setParkings([]);
      }

      if (overlays.fuel && zoom >= 12) {
        apiClient
          .getFuelInBounds(bounds, { max: 100 }, ctrl.signal)
          .then((r) => setFuelStations(r.stations ?? []))
          .catch(() => {});
      } else {
        setFuelStations([]);
      }

      if (overlays.micromobility && zoom >= 13) {
        apiClient
          .getMicromobilityInBounds(bounds, 120, ctrl.signal)
          .then((r) => setMicromobility(r.items ?? []))
          .catch(() => {});
      } else {
        setMicromobility([]);
      }

      if (overlays.webcams && zoom >= 10) {
        apiClient
          .getWebcamsInBounds(bounds, 60, ctrl.signal)
          .then((list) => setWebcams(list))
          .catch(() => {});
      } else {
        setWebcams([]);
      }

      const activeEveryday: EverydayLayerKey[] = [];
      if (overlays.ev) activeEveryday.push('ev');
      if (overlays.air) activeEveryday.push('air');
      if (overlays.traffic) activeEveryday.push('traffic');
      if (overlays.locker) activeEveryday.push('locker');
      if (overlays.alerts) activeEveryday.push('alerts');
      if (overlays.essentials) activeEveryday.push('essentials');

      if (activeEveryday.length > 0 && zoom >= 11) {
        apiClient
          .getEverydayInBounds(bounds, activeEveryday, 'all', 90, ctrl.signal)
          .then((r) => setEveryday(r))
          .catch(() => {});
      } else {
        setEveryday(null);
      }
    }, 280);
    return () => {
      ctrl.abort();
      clearTimeout(timer);
    };
  }, [bounds, zoom, overlays]);

  // Fetch selected vehicle route details & poll every 18s
  useEffect(() => {
    if (!selectedVehicleId) {
      setSelectedRoute(null);
      setRouteLoading(false);
      return;
    }
    let cancelled = false;
    const ctrl = new AbortController();

    const load = async (initial: boolean) => {
      if (initial) setRouteLoading(true);
      try {
        const res = await apiClient.getVehicleRoute(selectedVehicleId, ctrl.signal);
        if (!cancelled) {
          setSelectedRoute(res);
          setRouteLoading(false);
        }
      } catch {
        if (!cancelled) setRouteLoading(false);
      }
    };

    void load(true);
    const interval = setInterval(() => {
      void load(false);
    }, 18_000);

    return () => {
      cancelled = true;
      ctrl.abort();
      clearInterval(interval);
    };
  }, [selectedVehicleId]);

  const selectedVehicle = useMemo(() => {
    if (!selectedVehicleId) return null;
    return (
      rawMapRef.current.get(selectedVehicleId) ??
      vehicles.find((v) => v.id === selectedVehicleId) ??
      null
    );
  }, [selectedVehicleId, vehicles]);

  return {
    vehicles,
    selectedVehicle,
    selectedRoute,
    routeLoading,
    stops,
    airports,
    parkings,
    fuelStations,
    micromobility,
    webcams,
    everyday,
    stats,
    connected,
    reconnecting,
  };
}
