import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ALL_VEHICLE_TYPES,
  buildLineWhitelistVehicleIds,
  buildSubscribePayload,
  evaluateVehicleZoomVisibility,
  fetchOverpassFuelFallback,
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
import type { ScheduledTripSelection } from '../components/StopArrivalsSheet';
import { useAppActive } from './useAppActive';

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
  selectedTripFallback?: ScheduledTripSelection | null;
  lineFocus: LineMapFocus | null;
  isolateSelectedVehicle: boolean;
  overlays: MobileOverlaysState;
  paused?: boolean;
  appActive?: boolean;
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

const MAX_MOBILE_MARKERS = 250;
const MAX_MOBILE_STOPS = 55;
const DELTA_FLUSH_THROTTLE_MS = 450;

function getMobileStopScore(stop: MapStopPin): number {
  switch (stop.vehicleType) {
    case 'train':
      return 400;
    case 'metro':
      return 300;
    case 'tram':
      return 200;
    case 'bus':
      return 100;
    default:
      return 50;
  }
}

function thinStopsForMobile(
  rawStops: MapStopPin[],
  bounds: BoundingBox,
  zoom: number,
): MapStopPin[] {
  if (rawStops.length === 0) return [];
  const cLat = (bounds.minLat + bounds.maxLat) / 2;
  const cLon = (bounds.minLon + bounds.maxLon) / 2;

  const ranked = [...rawStops].sort((a, b) => {
    const scoreDiff = getMobileStopScore(b) - getMobileStopScore(a);
    if (scoreDiff !== 0) return scoreDiff;
    const da = Math.hypot(a.lat - cLat, a.lon - cLon);
    const db = Math.hypot(b.lat - cLat, b.lon - cLon);
    return da - db || a.stopId.localeCompare(b.stopId);
  });

  if (zoom >= 16.0) {
    return ranked.slice(0, MAX_MOBILE_STOPS);
  }

  const gridZoom = Math.max(10, Math.floor(zoom));
  const worldPx = 512 * Math.pow(2, gridZoom);
  const cellPx = zoom < 14.5 ? 92 : 76;
  const takenCells = new Set<string>();
  const out: MapStopPin[] = [];

  for (const s of ranked) {
    const wx = ((s.lon + 180) / 360) * worldPx;
    const latRad = (Math.max(-85, Math.min(85, s.lat)) * Math.PI) / 180;
    const wy =
      ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * worldPx;
    const key = `${Math.floor(wx / cellPx)},${Math.floor(wy / cellPx)}`;
    if (takenCells.has(key)) continue;
    takenCells.add(key);
    out.push(s);
    if (out.length >= MAX_MOBILE_STOPS) break;
  }
  return out;
}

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
  selectedTripFallback = null,
  lineFocus,
  isolateSelectedVehicle,
  overlays,
  paused = false,
  appActive: appActiveProp,
}: LiveStreamOptions) {
  const systemAppActive = useAppActive();
  const appActive = appActiveProp ?? systemAppActive;
  const effectivelyPaused = paused || !appActive;
  const wsRef = useRef<WebSocket | null>(null);
  const rawMapRef = useRef<Map<string, VehicleRecord>>(new Map());
  const latestStatsRef = useRef<StoreStats>(DEFAULT_STATS);
  const pausedRef = useRef(effectivelyPaused);
  pausedRef.current = effectivelyPaused;
  const lastPrewarmKeyRef = useRef<string>('');
  const initialStopsFetchedRef = useRef(false);
  const initialPrewarmDoneRef = useRef(false);
  const lastSentSubRef = useRef<string>('');
  const lastDeltaFlushAtRef = useRef<number>(0);
  const pendingDeltaTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [vehicles, setVehicles] = useState<VehicleRecord[]>([]);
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
    if (pausedRef.current) return;
    const all = Array.from(rawMapRef.current.values());
    const lineWhitelist = lineFocus
      ? buildLineWhitelistVehicleIds(
          { feedId: lineFocus.feedId, line: lineFocus.line },
          lineFocus,
          all,
        )
      : null;

    const filtered: VehicleRecord[] = [];
    for (const v of all) {
      let hash = 0;
      for (let hi = 0; hi < v.id.length; hi++) {
        hash = ((hash << 5) - hash + v.id.charCodeAt(hi)) | 0;
      }
      const detHash = Math.abs(hash) % 100;
      const isSelected = selectedVehicleId === v.id;
      if (isolateSelectedVehicle && selectedVehicleId && !isSelected) continue;
      if (lineWhitelist && !isSelected && !lineWhitelist.has(v.id)) continue;
      if (!enabledTypes.has(v.type) && !isSelected && !lineWhitelist?.has(v.id)) continue;

      const vis = evaluateVehicleZoomVisibility({
        record: v,
        altitude: altitudeM,
        hasPrimaryLongRange: enabledTypes.has('aircraft') || enabledTypes.has('train'),
        hash: detHash,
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

  const subPayloadRef = useRef<string>('');
  subPayloadRef.current = buildSubscribePayload({
    bbox: bounds,
    altitude: Math.round(altitudeM),
    filters: subscribeFilters,
    delta: true,
  });

  const sendSubscribe = useCallback(() => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    if (lastSentSubRef.current === subPayloadRef.current) return;
    lastSentSubRef.current = subPayloadRef.current;
    ws.send(subPayloadRef.current);
  }, []);

  const scheduleDeltaFlush = useCallback(() => {
    const now = Date.now();
    const elapsed = now - lastDeltaFlushAtRef.current;
    if (elapsed >= DELTA_FLUSH_THROTTLE_MS) {
      lastDeltaFlushAtRef.current = now;
      flushVisibleVehicles();
      return;
    }
    if (!pendingDeltaTimerRef.current) {
      pendingDeltaTimerRef.current = setTimeout(() => {
        pendingDeltaTimerRef.current = null;
        lastDeltaFlushAtRef.current = Date.now();
        flushVisibleVehicles();
      }, DELTA_FLUSH_THROTTLE_MS - elapsed);
    }
  }, [flushVisibleVehicles]);

  const scheduleDeltaFlushRef = useRef<() => void>(() => {});
  scheduleDeltaFlushRef.current = scheduleDeltaFlush;

  useEffect(() => {
    if (!appActive) {
      if (pendingDeltaTimerRef.current) {
        clearTimeout(pendingDeltaTimerRef.current);
        pendingDeltaTimerRef.current = null;
      }
      wsRef.current?.close();
      wsRef.current = null;
      setConnected(false);
      setReconnecting(false);
      return;
    }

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
        lastSentSubRef.current = subPayloadRef.current;
        ws.send(subPayloadRef.current);
      };

      ws.onmessage = (evt) => {
        if (typeof evt.data !== 'string') return;
        try {
          const msg = JSON.parse(evt.data) as
            | SnapshotPayload
            | DeltaPayload
            | { type: 'pong' };
          if (msg.type === 'snapshot') {
            if (msg.subscribed === false) {
              if (msg.stats) latestStatsRef.current = msg.stats;
              return;
            }
            const nextMap = new Map<string, VehicleRecord>();
            for (const v of msg.vehicles ?? []) {
              nextMap.set(v.id, v);
            }
            rawMapRef.current = nextMap;
            if (msg.stats) latestStatsRef.current = msg.stats;
            scheduleDeltaFlushRef.current();
          } else if (msg.type === 'delta') {
            const map = rawMapRef.current;
            for (const id of msg.removed ?? []) {
              map.delete(id);
            }
            for (const v of msg.upserted ?? []) {
              map.set(v.id, v);
            }
            if (msg.stats) latestStatsRef.current = msg.stats;
            scheduleDeltaFlushRef.current();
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
      if (pendingDeltaTimerRef.current) {
        clearTimeout(pendingDeltaTimerRef.current);
        pendingDeltaTimerRef.current = null;
      }
      clearInterval(pingInterval);
      wsRef.current?.close();
      wsRef.current = null;
    };
  }, [appActive]);

  // Send WS subscribe only when viewport/filter subscription actually changes (instant on first change, 45ms debounce on pan)
  useEffect(() => {
    if (!appActive) return;
    const timer = setTimeout(() => {
      sendSubscribe();
    }, 45);
    return () => clearTimeout(timer);
  }, [appActive, sendSubscribe, bounds, altitudeM, subscribeFilters, trackingMode]);

  // Re-filter visible markers locally without triggering a WS re-subscribe
  useEffect(() => {
    if (!effectivelyPaused) {
      flushVisibleVehicles();
    }
  }, [effectivelyPaused, flushVisibleVehicles]);

  // Prewarm GTFS feeds when zooming into an area
  useEffect(() => {
    if (!appActive || zoom < 10.5) return;
    const centerLat = (bounds.minLat + bounds.maxLat) / 2;
    const centerLon = (bounds.minLon + bounds.maxLon) / 2;
    const key = `${Math.round(centerLat * 4)}:${Math.round(centerLon * 4)}`;
    if (lastPrewarmKeyRef.current === key) return;
    lastPrewarmKeyRef.current = key;
    const delay = initialPrewarmDoneRef.current ? 150 : 0;
    initialPrewarmDoneRef.current = true;
    const timer = setTimeout(() => {
      void apiClient.prewarmViewport(centerLat, centerLon).catch(() => {});
    }, delay);
    return () => clearTimeout(timer);
  }, [appActive, bounds, zoom]);

  // Fetch stops with web-parity zoom hierarchy & deterministic grid thinning so mobile maps never flood.
  useEffect(() => {
    if (!appActive) return;
    if (zoom < 11.2) {
      setStops([]);
      return;
    }
    const onlyTrainStations = zoom < 14.0;
    const ctrl = new AbortController();
    const delay = initialStopsFetchedRef.current ? 100 : 0;
    const timer = setTimeout(async () => {
      try {
        const res = await apiClient.getStopsInBounds(bounds, onlyTrainStations, ctrl.signal);
        initialStopsFetchedRef.current = true;
        setStops(thinStopsForMobile(res.stops ?? [], bounds, zoom));
      } catch {
        // Abort or transient error
      }
    }, delay);
    return () => {
      ctrl.abort();
      clearTimeout(timer);
    };
  }, [appActive, bounds, zoom]);

  // Fetch active overlays
  useEffect(() => {
    if (!appActive) return;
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

      if (overlays.fuel && zoom >= 10.5) {
        apiClient
          .getFuelInBounds(bounds, { max: 100 }, ctrl.signal)
          .then(async (r) => {
            const list = r.stations ?? [];
            if (list.length > 0) {
              setFuelStations(list);
              return;
            }
            const fb = await fetchOverpassFuelFallback(bounds, 100, ctrl.signal);
            if (!ctrl.signal.aborted) setFuelStations(fb);
          })
          .catch(async () => {
            if (ctrl.signal.aborted) return;
            try {
              const fb = await fetchOverpassFuelFallback(bounds, 100, ctrl.signal);
              if (!ctrl.signal.aborted) setFuelStations(fb);
            } catch {
              // ignore
            }
          });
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
  }, [appActive, bounds, zoom, overlays]);

  const [selectedVehicle, setSelectedVehicle] = useState<VehicleRecord | null>(null);

  // Fetch selected vehicle or scheduled trip route details & poll every 18s
  useEffect(() => {
    const hasSelection = Boolean(selectedVehicleId || selectedTripFallback);
    if (!hasSelection) {
      setSelectedRoute(null);
      setSelectedVehicle(null);
      setRouteLoading(false);
      return;
    }
    if (!appActive) return;

    setSelectedRoute(null);
    setRouteLoading(true);

    let cancelled = false;
    const ctrl = new AbortController();
    let fastRetryTimer: ReturnType<typeof setTimeout> | null = null;
    let fastRetries = 0;

    const loadTripStatus = async () => {
      if (!selectedTripFallback) return false;
      try {
        const res = await apiClient.getTripStatus(
          {
            feedId: selectedTripFallback.feedId,
            tripId: selectedTripFallback.tripId,
            line: selectedTripFallback.line,
            destination: selectedTripFallback.destination,
            scheduledTimeMs: selectedTripFallback.scheduledTimeMs,
            realTimeMs: selectedTripFallback.realTimeMs,
            delaySec: selectedTripFallback.delaySec,
            platformLabel: selectedTripFallback.platformLabel,
          },
          ctrl.signal,
        );
        if (!cancelled) {
          if (res.vehicle) setSelectedVehicle(res.vehicle);
          if (res.route) setSelectedRoute(res.route);
          setRouteLoading(false);
        }
        return true;
      } catch {
        return false;
      }
    };

    const load = async (initial: boolean) => {
      if (initial) setRouteLoading(true);
      if (selectedVehicleId && !selectedVehicleId.startsWith('trip:')) {
        try {
          const res = await apiClient.getVehicleRoute(selectedVehicleId, ctrl.signal);
          if (!cancelled) {
            setSelectedRoute(res);
            setSelectedVehicle((prev) => {
              if (prev && prev.id === selectedVehicleId) return prev;
              const inRaw = rawMapRef.current.get(selectedVehicleId);
              if (inRaw) return inRaw;
              const shapePt = res.shape?.[0];
              const stopPt = res.allStops?.find(
                (s) => Number.isFinite(s.lat) && Number.isFinite(s.lon),
              );
              const fallbackLat =
                shapePt?.[0] ?? stopPt?.lat ?? selectedTripFallback?.lat ?? (bounds.minLat + bounds.maxLat) / 2;
              const fallbackLon =
                shapePt?.[1] ?? stopPt?.lon ?? selectedTripFallback?.lon ?? (bounds.minLon + bounds.maxLon) / 2;
              const inferredType: VehicleType = res.flightInfo
                ? 'aircraft'
                : res.shipInfo
                  ? 'ship'
                  : selectedTripFallback?.vehicleType ??
                    (/^(?:train|rail)|viaggiatreno|italo|trenitalia/i.test(selectedVehicleId)
                      ? 'train'
                      : 'bus');
              const inferredSource =
                selectedTripFallback?.feedId ??
                (selectedVehicleId.includes(':') ? selectedVehicleId.split(':')[1] : undefined);
              return {
                id: res.vehicleId || selectedVehicleId,
                type: inferredType,
                callsign: res.routeShortName || selectedTripFallback?.line || selectedVehicleId,
                lat: fallbackLat,
                lon: fallbackLon,
                altitude: 0,
                speed: 0,
                heading: 0,
                updatedAt: Date.now(),
                meta: {
                  routeId: res.routeShortName || selectedTripFallback?.line,
                  destination: res.destination || selectedTripFallback?.destination,
                  operator: selectedTripFallback?.operator,
                  source: inferredSource,
                  delaySec: res.delaySec,
                  isCancelled: res.isCancelled,
                  anomalyType: res.anomalyType,
                  officialNotice: res.officialNotice,
                  viaggiatrenoUrl: res.viaggiatrenoUrl,
                },
              };
            });
            setRouteLoading(false);
            const missingStops =
              (res.allStops?.length ?? 0) === 0 &&
              !res.flightInfo &&
              !res.shipInfo;
            if (missingStops && fastRetries < 3) {
              fastRetries += 1;
              if (fastRetryTimer) clearTimeout(fastRetryTimer);
              fastRetryTimer = setTimeout(() => {
                if (!cancelled) void load(false);
              }, 2_500);
            }
          }
          return;
        } catch {
          // Fall through to scheduled trip status fallback
        }
      }
      const ok = await loadTripStatus();
      if (!ok && !cancelled) setRouteLoading(false);
    };

    // Show immediate placeholder (even when live vehicleId is outside current viewport) while route loads
    const liveInMap =
      selectedVehicleId && !selectedVehicleId.startsWith('trip:')
        ? rawMapRef.current.get(selectedVehicleId) ?? null
        : null;
    if (liveInMap) {
      setSelectedVehicle(liveInMap);
    } else if (selectedTripFallback) {
      const targetId =
        selectedVehicleId || `trip:${selectedTripFallback.feedId}:${selectedTripFallback.tripId}`;
      setSelectedVehicle((prev) =>
        prev?.id === targetId
          ? prev
          : {
              id: targetId,
              type: selectedTripFallback.vehicleType ?? 'bus',
              callsign: selectedTripFallback.line,
              lat: selectedTripFallback.lat ?? (bounds.minLat + bounds.maxLat) / 2,
              lon: selectedTripFallback.lon ?? (bounds.minLon + bounds.maxLon) / 2,
              altitude: 0,
              speed: 0,
              heading: 0,
              updatedAt: Date.now(),
              meta: {
                routeId: selectedTripFallback.line,
                destination: selectedTripFallback.destination,
                operator: selectedTripFallback.operator,
                source: selectedTripFallback.feedId,
                isScheduled: !selectedVehicleId || selectedVehicleId.startsWith('trip:'),
                tripStatus:
                  selectedVehicleId && !selectedVehicleId.startsWith('trip:')
                    ? undefined
                    : 'scheduled',
              },
            },
      );
    }

    void load(true);
    const interval = setInterval(() => {
      void load(false);
    }, 18_000);

    return () => {
      cancelled = true;
      ctrl.abort();
      if (fastRetryTimer) clearTimeout(fastRetryTimer);
      clearInterval(interval);
    };
  }, [appActive, selectedVehicleId, selectedTripFallback]);

  useEffect(() => {
    if (!selectedVehicleId || selectedVehicleId.startsWith('trip:')) {
      return;
    }
    const live =
      rawMapRef.current.get(selectedVehicleId) ??
      vehicles.find((v) => v.id === selectedVehicleId) ??
      null;
    if (live) {
      setSelectedVehicle(live);
    }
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
    stats: latestStatsRef.current,
    connected,
    reconnecting,
  };
}
