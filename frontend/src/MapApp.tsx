import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Bell, Crosshair, X } from 'lucide-react';
import { AirportBoardCard } from './components/AirportBoardCard';
import { AirportLayer } from './components/AirportLayer';
import { FilterHUD } from './components/FilterHUD';
import { FuelLayer } from './components/FuelLayer';
import { FuelStationCard } from './components/FuelStationCard';
import { WebcamCard } from './components/WebcamCard';
import { WebcamLayer } from './components/WebcamLayer';
import { EverydayPoiCard } from './components/EverydayPoiCard';
import { EverydayPoiLayer } from './components/EverydayPoiLayer';
import { ParkingCard } from './components/ParkingCard';
import { ParkingLayer } from './components/ParkingLayer';
import { MicromobilityCard } from './components/MicromobilityCard';
import { MicromobilityLayer } from './components/MicromobilityLayer';
import { NearbyHubPanel } from './components/NearbyHubPanel';
import {
  LineTimetablePanel,
  type LineMapFocus,
  type TimetableTarget,
} from './components/LineTimetablePanel';
import { buildLineWhitelistVehicleIds } from './utils/lineIsolation';
import { cleanVehicleBadgeText } from './utils/mapMarkerTheme';
import {
  buildMapUrl,
  parseMapSearchParams,
  toLocalDateInputValue,
  toLocalTimeInputValue,
  zoomToAltitude,
  type TimingMode,
} from './utils/urlRouting';
import { PlannedRouteLayer } from './components/PlannedRouteLayer';
import { TripPlannerPanel } from './components/TripPlannerPanel';
import {
  GlobeViewer,
  type CameraTarget,
  type HoverPickEvent,
  type MapCoordinateClickQuery,
} from './components/GlobeViewer';
import { HoverTooltip } from './components/HoverTooltip';
import { PlaceDetailCard } from './components/PlaceDetailCard';
import { RouteLayer } from './components/RouteLayer';
import { SelectedPlaceLayer } from './components/SelectedPlaceLayer';
import { StopArrivalsCard } from './components/StopArrivalsCard';
import { StopLayer } from './components/StopLayer';
import { TelemetryCard } from './components/TelemetryCard';
import { VehicleLayer } from './components/VehicleLayer';
import { ALL_VEHICLE_TYPES } from './config/theme';
import { useAirportBoard } from './hooks/useAirportBoard';
import { useLiveStream } from './hooks/useLiveStream';
import {
  API_HTTP_BASE,
  fetchLineShape,
  lookupNearbyStop,
  useStopArrivals,
} from './hooks/useStopArrivals';
import { useUserPreferences } from './hooks/useUserPreferences';
import { useVehicleRoute } from './hooks/useVehicleRoute';
import type {
  AirportPin,
  BoundingBox,
  EverydayEssentialsSubfilter,
  EverydayLayerKey,
  EverydayPoiCategory,
  EverydayPoiRecord,
  FavoriteItem,
  FitBoundsTarget,
  FuelStationRecord,
  HoveredItemInfo,
  LineSearchResult,
  MapStopPin,
  MapStyle,
  MicromobilityRecord,
  ParkingRecord,
  PlaceSearchResult,
  RegionPreset,
  StopLineShape,
  StopSelection,
  TripLeg,
  TripModeFilter,
  TripOption,
  TripPlanResponse,
  TripPlannerPoint,
  TripSortMode,
  VehicleRecord,
  VehicleRouteDetails,
  VehicleType,
  WebcamRecord,
} from './types';

export interface TripSelectionFallback {
  feedId?: string;
  tripId?: string;
  stopId?: string;
  line?: string;
  destination?: string;
  scheduledTimeMs?: number;
  realTimeMs?: number;
  delaySec?: number;
  isCancelled?: boolean;
  isPassed?: boolean;
  platformLabel?: string;
}

const DEFAULT_VEHICLE_FILTERS: VehicleType[] = ALL_VEHICLE_TYPES.filter(
  (t) => t !== 'ship' && t !== 'aircraft',
);

const INITIAL_ITALY_BBOX: BoundingBox = {
  minLat: 35.0,
  maxLat: 48.5,
  minLon: 5.5,
  maxLon: 19.5,
};

function parseHoverPickToInfo(
  hoverPick: HoverPickEvent | null,
  selectedId: string | null,
  vehicleMap: Map<string, VehicleRecord>,
): HoveredItemInfo | null {
  if (!hoverPick) return null;
  if (hoverPick.id.startsWith('stop::')) {
    const [, , rawStopName = '', rawCode = ''] = hoverPick.id.split('::');
    const stopName = decodeURIComponent(rawStopName);
    const stopCode = rawCode ? `#${decodeURIComponent(rawCode)}` : '';
    return {
      kind: 'stop',
      stopName,
      etaLabel: stopCode || undefined,
      x: hoverPick.x,
      y: hoverPick.y,
    };
  }
  if (hoverPick.id.startsWith('airport::')) {
    const [, rawApCode = '', rawApName = '', rawApCity = ''] = hoverPick.id.split('::');
    const iata = decodeURIComponent(rawApCode);
    const name = rawApName ? decodeURIComponent(rawApName) : `Aeroporto ${iata}`;
    const city = rawApCity ? decodeURIComponent(rawApCity) : '';
    return {
      kind: 'airport',
      iata,
      name,
      city,
      x: hoverPick.x,
      y: hoverPick.y,
    };
  }
  if (hoverPick.id.startsWith('fuel::')) {
    const [, rawStationId = '', rawBrand = '', rawName = '', rawPrice = ''] =
      hoverPick.id.split('::');
    const id = decodeURIComponent(rawStationId);
    const brand = rawBrand ? decodeURIComponent(rawBrand) : 'Distributore';
    const name = rawName ? decodeURIComponent(rawName) : brand;
    const priceLabel = rawPrice ? decodeURIComponent(rawPrice) : '';
    return {
      kind: 'fuel',
      id,
      brand,
      name,
      priceLabel: priceLabel || undefined,
      x: hoverPick.x,
      y: hoverPick.y,
    };
  }
  if (hoverPick.id.startsWith('webcam::')) {
    const [, rawWebcamId = '', rawTitle = '', rawCity = ''] = hoverPick.id.split('::');
    return {
      kind: 'webcam',
      id: decodeURIComponent(rawWebcamId),
      title: decodeURIComponent(rawTitle) || 'Webcam Live',
      city: rawCity ? decodeURIComponent(rawCity) : undefined,
      x: hoverPick.x,
      y: hoverPick.y,
    };
  }
  if (hoverPick.id.startsWith('parking::')) {
    const [, rawParkingId = '', rawName = '', rawCity = '', rawFreeLabel = ''] =
      hoverPick.id.split('::');
    return {
      kind: 'parking',
      id: decodeURIComponent(rawParkingId),
      name: decodeURIComponent(rawName) || 'Parcheggio',
      city: rawCity ? decodeURIComponent(rawCity) : 'Italia',
      freeLabel: rawFreeLabel ? decodeURIComponent(rawFreeLabel) : undefined,
      x: hoverPick.x,
      y: hoverPick.y,
    };
  }
  if (hoverPick.id.startsWith('micro::')) {
    const [, rawId = '', rawOperator = '', rawTitle = '', rawSubtitle = ''] =
      hoverPick.id.split('::');
    return {
      kind: 'micromobility',
      id: decodeURIComponent(rawId),
      operator: rawOperator ? decodeURIComponent(rawOperator) : 'Sharing',
      title: rawTitle ? decodeURIComponent(rawTitle) : 'Monopattino / Bici',
      subtitle: rawSubtitle ? decodeURIComponent(rawSubtitle) : undefined,
      x: hoverPick.x,
      y: hoverPick.y,
    };
  }
  if (hoverPick.id.startsWith('poi::')) {
    const [, rawId = '', rawCat = 'ev', rawTitle = '', rawSubtitle = '', rawBadge = ''] =
      hoverPick.id.split('::');
    return {
      kind: 'everyday',
      id: decodeURIComponent(rawId),
      category: rawCat as EverydayPoiCategory,
      title: rawTitle ? decodeURIComponent(rawTitle) : 'Punto servizio',
      subtitle: rawSubtitle ? decodeURIComponent(rawSubtitle) : undefined,
      badge: rawBadge ? decodeURIComponent(rawBadge) : undefined,
      x: hoverPick.x,
      y: hoverPick.y,
    };
  }
  if (hoverPick.id === selectedId) return null;
  const found = vehicleMap.get(hoverPick.id);
  if (!found) return null;
  return { kind: 'vehicle', vehicle: found, x: hoverPick.x, y: hoverPick.y };
}

function IsolatedHoverTooltip({
  hoverListenerRef,
  selectedId,
  vehicleMap,
}: {
  hoverListenerRef: React.MutableRefObject<((pick: HoverPickEvent | null) => void) | null>;
  selectedId: string | null;
  vehicleMap: Map<string, VehicleRecord>;
}) {
  const [hoverPick, setHoverPick] = useState<HoverPickEvent | null>(null);

  useEffect(() => {
    hoverListenerRef.current = setHoverPick;
    return () => {
      if (hoverListenerRef.current === setHoverPick) {
        hoverListenerRef.current = null;
      }
    };
  }, [hoverListenerRef]);

  const info = useMemo(
    () => parseHoverPickToInfo(hoverPick, selectedId, vehicleMap),
    [hoverPick, selectedId, vehicleMap],
  );
  return <HoverTooltip info={info} />;
}

const EMPTY_ROUTE_SHAPES: StopLineShape[] = [];
const EMPTY_EVERYDAY_LAYERS: EverydayLayerKey[] = [];

function IsolatedTelemetryCard({
  liveTelemetryListenerRef,
  baseVehicle,
  ...props
}: {
  liveTelemetryListenerRef: React.MutableRefObject<((v: VehicleRecord | null) => void) | null>;
  baseVehicle: VehicleRecord;
} & Omit<React.ComponentProps<typeof TelemetryCard>, 'vehicle'>) {
  const [liveVehicle, setLiveVehicle] = useState<VehicleRecord | null>(null);

  useEffect(() => {
    setLiveVehicle(null);
  }, [baseVehicle.id]);

  useEffect(() => {
    liveTelemetryListenerRef.current = setLiveVehicle;
    return () => {
      if (liveTelemetryListenerRef.current === setLiveVehicle) {
        liveTelemetryListenerRef.current = null;
      }
    };
  }, [liveTelemetryListenerRef]);

  const activeVehicle =
    liveVehicle && liveVehicle.id === baseVehicle.id ? liveVehicle : baseVehicle;
  return <TelemetryCard {...props} vehicle={activeVehicle} />;
}

export interface MapAppProps {
  onNavigateHome?: () => void;
  onNavigate?: (to: string) => void;
}

export default function MapApp({ onNavigateHome, onNavigate }: MapAppProps = {}) {
  const initialUrlParamsRef = useRef(
    typeof window !== 'undefined' ? parseMapSearchParams(window.location.search) : null,
  );
  const [planTimingState, setPlanTimingState] = useState<{
    mode: TimingMode;
    date: string;
    time: string;
  }>(() => {
    const p = initialUrlParamsRef.current;
    const now = new Date();
    return {
      mode: p?.timingMode ?? 'now',
      date: p?.targetDate ?? toLocalDateInputValue(now),
      time: p?.targetTime ?? toLocalTimeInputValue(now),
    };
  });
  const [planModeFilter, setPlanModeFilter] = useState<TripModeFilter>(
    () => initialUrlParamsRef.current?.modeFilter ?? 'all',
  );
  const [planSortBy, setPlanSortBy] = useState<TripSortMode>(
    () => initialUrlParamsRef.current?.sortBy ?? 'recommended',
  );
  const planAbortRef = useRef<AbortController | null>(null);
  const planReqSeqRef = useRef(0);
  const [activeFilters, setActiveFilters] = useState<VehicleType[]>(DEFAULT_VEHICLE_FILTERS);
  const [search, setSearch] = useState('');
  const [mapStyle, setMapStyle] = useState<MapStyle>('normal');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedStop, setSelectedStop] = useState<StopSelection | null>(null);
  const [selectedAirportCode, setSelectedAirportCode] = useState<string | null>(null);
  const [selectedFuelStation, setSelectedFuelStation] = useState<FuelStationRecord | null>(null);
  const [selectedWebcam, setSelectedWebcam] = useState<WebcamRecord | null>(null);
  const [showWebcams, setShowWebcams] = useState(false);
  const [everydayLayers, setEverydayLayers] = useState<EverydayLayerKey[]>([]);
  const [essentialsSubfilter, setEssentialsSubfilter] = useState<EverydayEssentialsSubfilter>('all');
  const [selectedEverydayPoi, setSelectedEverydayPoi] = useState<EverydayPoiRecord | null>(null);
  const [selectedParking, setSelectedParking] = useState<ParkingRecord | null>(null);
  const [showParkings, setShowParkings] = useState(true);
  const [selectedMicromobility, setSelectedMicromobility] = useState<MicromobilityRecord | null>(null);
  const [showMicromobility, setShowMicromobility] = useState(false);
  const [selectedPlace, setSelectedPlace] = useState<PlaceSearchResult | null>(null);
  const [resolvingPlace, setResolvingPlace] = useState(false);
  const [fuelExtractedAt, setFuelExtractedAt] = useState<string | undefined>(undefined);
  const [showFuel, setShowFuel] = useState(false);
  const [fuelType, setFuelType] = useState('Benzina');
  const [fuelSelfOnly, setFuelSelfOnly] = useState(true);
  const [show3dModels, setShow3dModels] = useState(true);
  const [showMapLabels, setShowMapLabels] = useState(true);
  const [locatingUser, setLocatingUser] = useState(false);
  const [plannerOpen, setPlannerOpen] = useState(false);
  const [nearbyOpen, setNearbyOpen] = useState(false);
  const [timetableOpen, setTimetableOpen] = useState(false);
  const [timetableTarget, setTimetableTarget] = useState<TimetableTarget | null>(null);
  const [lineMapFocus, setLineMapFocus] = useState<LineMapFocus | null>(null);
  const [planFrom, setPlanFrom] = useState<TripPlannerPoint | null>(null);
  const [planTo, setPlanTo] = useState<TripPlannerPoint | null>(null);
  const [mapPickTarget, setMapPickTarget] = useState<'from' | 'to' | null>(null);
  const [planData, setPlanData] = useState<TripPlanResponse | null>(null);
  const [planLoading, setPlanLoading] = useState(false);
  const [selectedPlanOptionId, setSelectedPlanOptionId] = useState<string | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [selectedStopLine, setSelectedStopLine] = useState<string | null>(null);
  const [highlightedLineShape, setHighlightedLineShape] = useState<
    Array<[number, number]> | null
  >(null);
  const liveTelemetryListenerRef = useRef<((v: VehicleRecord | null) => void) | null>(null);
  const setLiveSelectedVehicle = useCallback((v: VehicleRecord | null) => {
    liveTelemetryListenerRef.current?.(v);
  }, []);
  const [fetchedSelectedVehicle, setFetchedSelectedVehicle] = useState<VehicleRecord | null>(null);
  const [fetchedTripRoute, setFetchedTripRoute] = useState<VehicleRouteDetails | null>(null);
  const selectedTripFallbackRef = useRef<TripSelectionFallback | null>(null);
  const [returnToStop, setReturnToStop] = useState<StopSelection | null>(null);
  const [returnToTrip, setReturnToTrip] = useState<{ optionId: string } | null>(null);
  const [restoredDetailOptionId, setRestoredDetailOptionId] = useState<string | null>(null);
  const hoverListenerRef = useRef<((pick: HoverPickEvent | null) => void) | null>(null);
  const handleHoverPick = useCallback((pick: HoverPickEvent | null) => {
    hoverListenerRef.current?.(pick);
  }, []);
  const [followSelected, setFollowSelected] = useState(false);
  const [flyToTarget, setFlyToTarget] = useState<CameraTarget | null>(null);
  const [fitBoundsTarget, setFitBoundsTarget] = useState<FitBoundsTarget | null>(null);

  const [cameraBBox, setCameraBBox] = useState<BoundingBox>(INITIAL_ITALY_BBOX);
  const [cameraAltitude, setCameraAltitude] = useState<number>(1_550_000);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const bboxRef = useRef<BoundingBox>(INITIAL_ITALY_BBOX);
  const altitudeRef = useRef<number>(1_550_000);
  const flyOnVehicleResolveRef = useRef<string | null>(null);
  const vehicleMapRef = useRef<Map<string, VehicleRecord>>(new Map());
  const fuelCacheRef = useRef<Map<string, FuelStationRecord>>(new Map());
  const parkingCacheRef = useRef<Map<string, ParkingRecord>>(new Map());
  const micromobilityCacheRef = useRef<Map<string, MicromobilityRecord>>(new Map());
  const webcamCacheRef = useRef<Map<string, WebcamRecord>>(new Map());
  const everydayPoiCacheRef = useRef<Map<string, EverydayPoiRecord>>(new Map());

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      setToastMessage(null);
    }, 4500);
  }, []);

  const {
    favorites,
    toggleFavorite,
    isFavorite,
    homePlace,
    setHomePlace,
    workPlace,
    setWorkPlace,
    recentSearches,
    pushRecentSearch,
    clearRecentSearches,
    recentTrips,
    pushRecentTrip,
    addReminder,
    trackingMode,
    setTrackingMode,
    liveSimEnabled,
    toggleLiveSim,
    resetAllPreferences,
  } = useUserPreferences({
    onReminderTriggered: (rem) => {
      showToast(`In arrivo tra ~${rem.notifyBeforeMin} min: ${rem.line} (${rem.stopName})`);
    },
  });

  const { status, vehicles, stats, sendSubscription } = useLiveStream({
    bbox: INITIAL_ITALY_BBOX,
    altitude: 1_550_000,
    filters: activeFilters,
    search: '',
  });

  const { route: hookSelectedRoute, loading: routeLoading } = useVehicleRoute(selectedId);
  const selectedRoute = useMemo(
    () =>
      hookSelectedRoute ??
      (fetchedTripRoute && fetchedTripRoute.vehicleId === selectedId ? fetchedTripRoute : null),
    [hookSelectedRoute, fetchedTripRoute, selectedId],
  );
  const { data: stopArrivals, loading: stopArrivalsLoading } = useStopArrivals(selectedStop);
  const { board: airportBoard, loading: airportBoardLoading } =
    useAirportBoard(selectedAirportCode);

  const selectedPlanOption = useMemo<TripOption | null>(() => {
    if (!planData || !selectedPlanOptionId) return null;
    return planData.options.find((opt) => opt.id === selectedPlanOptionId) ?? null;
  }, [planData, selectedPlanOptionId]);

  const tripOptionFingerprint = useCallback((opt: TripOption) => {
    const depMin = Math.round((opt.departureMs ?? 0) / 60_000);
    const arrMin = Math.round((opt.arrivalMs ?? 0) / 60_000);
    return `${opt.modeSummary}|${depMin}|${arrMin}|${opt.legs
      .filter((l) => l.mode === 'transit')
      .map((l) => `${l.line ?? ''}@${Math.round((l.departureMs ?? 0) / 60_000)}`)
      .join('>')}`;
  }, []);

  const executePlan = useCallback(
    async (
      fromPt: TripPlannerPoint | null,
      toPt: TripPlannerPoint | null,
      options?: {
        saveHistory?: boolean;
        departureMs?: number;
        arriveByMs?: number;
        silent?: boolean;
        preserveSelection?: boolean;
        sort?: TripSortMode;
        mode?: TripModeFilter;
      },
    ) => {
      if (!fromPt || !toPt) return;
      const isSilent = Boolean(options?.silent);
      let reqSeq = planReqSeqRef.current;
      let controller: AbortController | undefined;
      if (!isSilent) {
        planAbortRef.current?.abort();
        controller = new AbortController();
        planAbortRef.current = controller;
        reqSeq = ++planReqSeqRef.current;
        setPlanLoading(true);
      }
      try {
        const params = new URLSearchParams({
          fromLat: String(fromPt.lat),
          fromLon: String(fromPt.lon),
          toLat: String(toPt.lat),
          toLon: String(toPt.lon),
        });
        if (fromPt.name) params.set('fromName', fromPt.name);
        if (toPt.name) params.set('toName', toPt.name);
        if (options?.sort) params.set('sort', options.sort);
        if (options?.mode) params.set('mode', options.mode);
        if (options?.arriveByMs) {
          params.set('arriveByMs', String(options.arriveByMs));
        } else if (options?.departureMs) {
          params.set('departureMs', String(options.departureMs));
        }

        const res = await fetch(`${API_HTTP_BASE}/api/plan?${params.toString()}`, {
          signal: controller?.signal,
        });
        if (controller?.signal.aborted) return;
        if (!isSilent && reqSeq !== planReqSeqRef.current) return;
        if (res.ok) {
          const json = (await res.json()) as TripPlanResponse;
          if (controller?.signal.aborted) return;
          if (!isSilent && reqSeq !== planReqSeqRef.current) return;
          if (options?.silent) {
            setPlanData((prev) => {
              if (!prev) return json;
              const freshFps = new Set(json.options.map(tripOptionFingerprint));
              const keptEarlier = prev.options.filter(
                (o) => o.id.startsWith('more-earlier-') && !freshFps.has(tripOptionFingerprint(o)),
              );
              const keptLater = prev.options.filter(
                (o) => o.id.startsWith('more-later-') && !freshFps.has(tripOptionFingerprint(o)),
              );
              if (keptEarlier.length === 0 && keptLater.length === 0) {
                return json;
              }
              return {
                ...json,
                options: [...keptEarlier, ...json.options, ...keptLater],
              };
            });
          } else {
            setPlanData(json);
          }
          const firstOpt = json.options[0] ?? null;
          setSelectedPlanOptionId((prev) =>
            (options?.preserveSelection || options?.silent) && prev
              ? prev
              : (firstOpt?.id ?? null),
          );
          if (options?.saveHistory !== false && !options?.silent) {
            pushRecentTrip(fromPt, toPt);
          }
          if (!options?.silent) {
            const boundsPts: Array<[number, number]> = [[fromPt.lat, fromPt.lon], [toPt.lat, toPt.lon]];
            if (firstOpt) {
              for (const leg of firstOpt.legs) {
                for (const pt of leg.shape) boundsPts.push(pt);
              }
            }
            setFitBoundsTarget({ points: boundsPts, nonce: Date.now() });
          }
        } else if (!options?.silent) {
          showToast('Impossibile calcolare il percorso al momento.');
        }
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError') return;
        if (!options?.silent && reqSeq === planReqSeqRef.current) {
          showToast('Errore di rete nel calcolo del percorso.');
        }
      } finally {
        if (!isSilent && reqSeq === planReqSeqRef.current) {
          setPlanLoading(false);
        }
      }
    },
    [pushRecentTrip, showToast, tripOptionFingerprint],
  );

  const loadMorePlanOptions = useCallback(
    async (direction: 'earlier' | 'later', anchorMs: number): Promise<string[]> => {
      if (!planFrom || !planTo) return [];
      const fp = tripOptionFingerprint;

      const probeTargets =
        direction === 'later'
          ? [anchorMs + 60_000]
          : [
              Math.max(0, anchorMs - 45 * 60_000),
              Math.max(0, anchorMs - 120 * 60_000),
              Math.max(0, anchorMs - 210 * 60_000),
            ];

      try {
        const knownFps = new Set((planData?.options ?? []).map(fp));
        let json: TripPlanResponse | null = null;
        for (const targetDepMs of probeTargets) {
          const params = new URLSearchParams({
            fromLat: String(planFrom.lat),
            fromLon: String(planFrom.lon),
            toLat: String(planTo.lat),
            toLon: String(planTo.lon),
            departureMs: String(targetDepMs),
          });
          if (planFrom.name) params.set('fromName', planFrom.name);
          if (planTo.name) params.set('toName', planTo.name);

          const res = await fetch(`${API_HTTP_BASE}/api/plan?${params.toString()}`);
          if (!res.ok) continue;
          const candidate = (await res.json()) as TripPlanResponse;
          const hasMatch = candidate.options.some((opt) => {
            const isScheduled =
              opt.modeSummary === 'transit' ||
              opt.modeSummary === 'train' ||
              opt.modeSummary === 'multimodal' ||
              opt.modeSummary === 'flight';
            if (!isScheduled) return false;
            if (direction === 'earlier' && opt.departureMs !== undefined && opt.departureMs >= anchorMs) {
              return false;
            }
            if (direction === 'later' && opt.departureMs !== undefined && opt.departureMs <= anchorMs) {
              return false;
            }
            return !knownFps.has(fp(opt));
          });
          json = candidate;
          if (hasMatch) break;
        }
        if (!json) return [];

        const addedIds: string[] = [];
        setPlanData((prev) => {
          if (!prev) return json;
          const existingFps = new Set(prev.options.map(fp));
          const stamp = Date.now().toString(36);
          const fresh: TripOption[] = [];
          for (const opt of json.options) {
            const isScheduled =
              opt.modeSummary === 'transit' ||
              opt.modeSummary === 'train' ||
              opt.modeSummary === 'multimodal' ||
              opt.modeSummary === 'flight';
            if (!isScheduled) continue;
            if (direction === 'earlier' && opt.departureMs !== undefined && opt.departureMs >= anchorMs) {
              continue;
            }
            if (direction === 'later' && opt.departureMs !== undefined && opt.departureMs <= anchorMs) {
              continue;
            }
            const key = fp(opt);
            if (existingFps.has(key)) continue;
            existingFps.add(key);
            const uniqueOpt: TripOption = {
              ...opt,
              id: `more-${direction}-${fresh.length}-${stamp}-${opt.id}`,
            };
            fresh.push(uniqueOpt);
            addedIds.push(uniqueOpt.id);
          }
          if (fresh.length === 0) return prev;
          const sliced =
            direction === 'earlier'
              ? fresh
                  .sort((a, b) => (b.departureMs ?? 0) - (a.departureMs ?? 0))
                  .slice(0, 4)
                  .sort((a, b) => (a.departureMs ?? 0) - (b.departureMs ?? 0))
              : fresh
                  .sort((a, b) => (a.departureMs ?? 0) - (b.departureMs ?? 0))
                  .slice(0, 4);
          addedIds.length = 0;
          for (const s of sliced) addedIds.push(s.id);
          return {
            ...prev,
            options:
              direction === 'earlier'
                ? [...sliced, ...prev.options]
                : [...prev.options, ...sliced],
          };
        });
        return addedIds;
      } catch {
        return [];
      }
    },
    [planFrom, planTo, planData, tripOptionFingerprint],
  );

  // Fit bounds when user clicks a different option inside TripPlannerPanel
  const handleSelectPlanOption = useCallback(
    (opt: TripOption | null) => {
      setSelectedPlanOptionId(opt?.id ?? null);
      if (!opt) return;
      const pts: Array<[number, number]> = [];
      for (const leg of opt.legs) {
        for (const p of leg.shape) pts.push(p);
      }
      if (pts.length >= 2) {
        setFitBoundsTarget({ points: pts, nonce: Date.now() });
      }
    },
    [],
  );

  // Global keyboard shortcuts (Escape, Ctrl+K, /, P, N, L, 3)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        Boolean(target?.isContentEditable);

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
        return;
      }

      if (e.key === '/' && !inInput) {
        e.preventDefault();
        searchInputRef.current?.focus();
        return;
      }

      if (e.key === 'Escape') {
        if (mapPickTarget) {
          setMapPickTarget(null);
          return;
        }
        if (selectedStop) {
          setSelectedStop(null);
          setSelectedStopLine(null);
          setHighlightedLineShape(null);
        } else if (selectedPlace) {
          setSelectedPlace(null);
        } else if (selectedFuelStation) {
          setSelectedFuelStation(null);
        } else if (selectedParking) {
          setSelectedParking(null);
        } else if (selectedMicromobility) {
          setSelectedMicromobility(null);
        } else if (selectedWebcam) {
          setSelectedWebcam(null);
        } else if (selectedAirportCode) {
          setSelectedAirportCode(null);
        } else if (selectedId) {
          setSelectedId(null);
          setFollowSelected(false);
          setLiveSelectedVehicle(null);
          setFetchedSelectedVehicle(null);
        } else if (plannerOpen) {
          setPlannerOpen(false);
          setMapPickTarget(null);
          setPlanFrom(null);
          setPlanTo(null);
          setPlanData(null);
          setSelectedPlanOptionId(null);
        } else if (timetableOpen) {
          setTimetableOpen(false);
          setHighlightedLineShape(null);
        } else if (nearbyOpen) {
          setNearbyOpen(false);
        } else if (search) {
          setSearch('');
        }
        return;
      }

      if (inInput) return;

      const lower = e.key.toLowerCase();
      if (lower === 'p') {
        e.preventDefault();
        hotkeyHandlersRef.current.openPlanner();
      } else if (lower === 'o') {
        e.preventDefault();
        hotkeyHandlersRef.current.openTimetable();
      } else if (lower === 'n') {
        e.preventDefault();
        hotkeyHandlersRef.current.openNearby();
      } else if (lower === 'l') {
        e.preventDefault();
        locateMeRef.current?.();
      } else if (lower === '3') {
        e.preventDefault();
        setShow3dModels((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    mapPickTarget,
    nearbyOpen,
    plannerOpen,
    search,
    selectedAirportCode,
    selectedFuelStation,
    selectedId,
    selectedMicromobility,
    selectedParking,
    selectedPlace,
    selectedStop,
    selectedWebcam,
    timetableOpen,
  ]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      sendSubscription({
        bbox: bboxRef.current,
        altitude: altitudeRef.current,
        filters: activeFilters,
        search: '',
      });
    }, 120);
    return () => window.clearTimeout(timer);
  }, [activeFilters, sendSubscription]);

  const handleCameraChange = useCallback(
    (bbox: BoundingBox, altitude: number) => {
      bboxRef.current = bbox;
      altitudeRef.current = altitude;
      setCameraBBox(bbox);
      setCameraAltitude(altitude);
      sendSubscription({
        bbox,
        altitude,
        filters: activeFilters,
        search: '',
      });
    },
    [activeFilters, sendSubscription],
  );

  const handleToggleFilter = useCallback((type: VehicleType) => {
    setActiveFilters((prev) =>
      prev.includes(type) ? prev.filter((item) => item !== type) : [...prev, type],
    );
  }, []);

  const handleResetFilters = useCallback(() => {
    setActiveFilters(ALL_VEHICLE_TYPES);
  }, []);

  const hotkeyHandlersRef = useRef<{
    openPlanner: () => void;
    openNearby: () => void;
    openTimetable: () => void;
  }>({
    openPlanner: () => {},
    openNearby: () => {},
    openTimetable: () => {},
  });

  const handleSelectVehicle = useCallback(
    (
      id: string | null,
      options?: {
        flyTo?: boolean;
        tripFallback?: TripSelectionFallback;
        fromStop?: StopSelection | null;
        fromTrip?: { optionId: string } | null;
      },
    ) => {
      const effectiveId =
        id ??
        (options?.tripFallback?.feedId && options?.tripFallback?.tripId
          ? `trip:${options.tripFallback.feedId}:${options.tripFallback.tripId}`
          : null);
      selectedTripFallbackRef.current = effectiveId ? (options?.tripFallback ?? null) : null;
      if (options?.fromTrip !== undefined) {
        setReturnToTrip(options.fromTrip);
        setReturnToStop(null);
      } else if (options?.fromStop !== undefined) {
        setReturnToStop(options.fromStop);
        setReturnToTrip(null);
      } else if (!effectiveId) {
        setReturnToStop(null);
        setReturnToTrip(null);
      }
      setSelectedId(effectiveId);
      if (effectiveId) {
        setPlannerOpen(false);
        setMapPickTarget(null);
        setTimetableOpen(false);
        setNearbyOpen(false);
        setSelectedAirportCode(null);
        setSelectedStop(null);
        setSelectedStopLine(null);
        setHighlightedLineShape(null);
        setSelectedFuelStation(null);
        setSelectedParking(null);
        setSelectedMicromobility(null);
        setSelectedWebcam(null);
        setSelectedPlace(null);
        setLiveSelectedVehicle(null);
        setFetchedSelectedVehicle((prev) => (prev && prev.id === effectiveId ? prev : null));
        setFetchedTripRoute((prev) => (prev && prev.vehicleId === effectiveId ? prev : null));
        if (options?.flyTo && !effectiveId.startsWith('trip:')) {
          const inView = vehicleMapRef.current.get(effectiveId);
          if (inView) {
            flyOnVehicleResolveRef.current = null;
            const targetAlt =
              inView.type === 'aircraft'
                ? Math.max(45_000, inView.altitude * 4)
                : inView.type === 'train'
                  ? 8_500
                  : 4_200;
            setFlyToTarget({
              lat: inView.lat,
              lon: inView.lon,
              altitude: targetAlt,
              nonce: Date.now(),
            });
          } else {
            flyOnVehicleResolveRef.current = effectiveId;
          }
        } else {
          flyOnVehicleResolveRef.current = null;
        }
      } else {
        flyOnVehicleResolveRef.current = null;
        setFollowSelected(false);
        setLiveSelectedVehicle(null);
        setFetchedSelectedVehicle(null);
        setFetchedTripRoute(null);
      }
    },
    [],
  );

  // Hydrate & refresh selected vehicle via REST when absent from viewport WS snapshot
  // (e.g. clicking a train from a station board, line timetable, or passed train entry).
  useEffect(() => {
    if (!selectedId) {
      setFetchedSelectedVehicle(null);
      setFetchedTripRoute(null);
      return;
    }

    let disposed = false;
    let activeController: AbortController | null = null;

    const loadTripFallbackStatus = async (ctrl: AbortController): Promise<boolean> => {
      const fb = selectedTripFallbackRef.current;
      let feedId = fb?.feedId;
      let tripId = fb?.tripId;
      if ((!feedId || !tripId) && selectedId.startsWith('trip:')) {
        const rest = selectedId.slice(5);
        const colonIdx = rest.indexOf(':');
        if (colonIdx > 0) {
          feedId = rest.slice(0, colonIdx);
          tripId = rest.slice(colonIdx + 1);
        }
      }
      if (!feedId || !tripId) return false;

      const qs = new URLSearchParams({ feedId, tripId });
      if (fb?.stopId) qs.set('stopId', fb.stopId);
      if (fb?.line) qs.set('line', fb.line);
      if (fb?.destination) qs.set('destination', fb.destination);
      if (fb?.scheduledTimeMs !== undefined) qs.set('scheduledTimeMs', String(fb.scheduledTimeMs));
      if (fb?.realTimeMs !== undefined) qs.set('realTimeMs', String(fb.realTimeMs));
      if (fb?.delaySec !== undefined) qs.set('delaySec', String(fb.delaySec));
      if (fb?.isCancelled) qs.set('isCancelled', '1');
      if (fb?.isPassed) qs.set('isPassed', '1');
      if (fb?.platformLabel) qs.set('platformLabel', fb.platformLabel);

      const res = await fetch(`${API_HTTP_BASE}/api/trips/status?${qs.toString()}`, {
        signal: ctrl.signal,
      });
      if (!res.ok || disposed || ctrl.signal.aborted) return false;
      const json = (await res.json()) as { vehicle?: VehicleRecord; route?: VehicleRouteDetails };
      if (!json.vehicle || disposed) return false;
      const normalizedVehicle: VehicleRecord = { ...json.vehicle, id: selectedId };
      setFetchedSelectedVehicle(normalizedVehicle);
      if (json.route) {
        setFetchedTripRoute({ ...json.route, vehicleId: selectedId });
      }
      if (
        flyOnVehicleResolveRef.current === selectedId &&
        normalizedVehicle.meta?.tripStatus !== 'completed'
      ) {
        flyOnVehicleResolveRef.current = null;
        setFlyToTarget({
          lat: normalizedVehicle.lat,
          lon: normalizedVehicle.lon,
          altitude: normalizedVehicle.type === 'train' ? 8_500 : 4_200,
          nonce: Date.now(),
        });
      }
      return true;
    };

    const loadVehicle = async (isInitial: boolean) => {
      if (!isInitial && vehicleMapRef.current.has(selectedId)) return;
      activeController?.abort();
      const ctrl = new AbortController();
      activeController = ctrl;
      try {
        if (selectedId.startsWith('trip:')) {
          const ok = await loadTripFallbackStatus(ctrl);
          if (!ok && isInitial && !disposed) {
            setSelectedId((curr) => (curr === selectedId ? null : curr));
            setFetchedSelectedVehicle(null);
            showToast('Stato corsa non disponibile');
          }
          return;
        }

        const res = await fetch(`${API_HTTP_BASE}/api/vehicles/${encodeURIComponent(selectedId)}`, {
          signal: ctrl.signal,
        });
        if (disposed || ctrl.signal.aborted) return;
        if (res.status === 404) {
          const okFallback = await loadTripFallbackStatus(ctrl);
          if (okFallback) return;
          if (isInitial && !vehicleMapRef.current.has(selectedId)) {
            setSelectedId((curr) => (curr === selectedId ? null : curr));
            setFetchedSelectedVehicle(null);
            showToast('Mezzo non più disponibile in tempo reale');
          }
          return;
        }
        if (!res.ok) return;
        const json = (await res.json()) as { vehicle?: VehicleRecord; route?: VehicleRouteDetails };
        const rec = json.vehicle;
        if (!rec || disposed) return;
        setFetchedSelectedVehicle(rec);
        if (json.route) setFetchedTripRoute(json.route);
        if (flyOnVehicleResolveRef.current === selectedId) {
          flyOnVehicleResolveRef.current = null;
          const targetAlt =
            rec.type === 'aircraft'
              ? Math.max(45_000, rec.altitude * 4)
              : rec.type === 'train'
                ? 8_500
                : 4_200;
          setFlyToTarget({
            lat: rec.lat,
            lon: rec.lon,
            altitude: targetAlt,
            nonce: Date.now(),
          });
        }
      } catch {
        // Ignore aborts / transient network failures
      }
    };

    void loadVehicle(true);
    const timer = window.setInterval(() => {
      void loadVehicle(false);
    }, 6_000);

    return () => {
      disposed = true;
      window.clearInterval(timer);
      activeController?.abort();
    };
  }, [selectedId, showToast]);

  const handleSelectAirport = useCallback((code: string | null) => {
    setSelectedAirportCode(code);
    if (code) {
      setPlannerOpen(false);
      setMapPickTarget(null);
      setTimetableOpen(false);
      setNearbyOpen(false);
      setSelectedId(null);
      setSelectedStop(null);
      setSelectedStopLine(null);
      setHighlightedLineShape(null);
      setSelectedFuelStation(null);
      setSelectedParking(null);
      setSelectedMicromobility(null);
      setSelectedWebcam(null);
      setSelectedPlace(null);
      setFollowSelected(false);
      setLiveSelectedVehicle(null);
    }
  }, []);

  const handleSelectStop = useCallback((stop: StopSelection | null) => {
    setSelectedStop(stop);
    setSelectedStopLine(null);
    setHighlightedLineShape(null);
    if (stop) {
      setPlannerOpen(false);
      setMapPickTarget(null);
      setTimetableOpen(false);
      setNearbyOpen(false);
      setSelectedId(null);
      setSelectedAirportCode(null);
      setSelectedFuelStation(null);
      setSelectedParking(null);
      setSelectedMicromobility(null);
      setSelectedWebcam(null);
      setSelectedPlace(null);
      setFollowSelected(false);
      setLiveSelectedVehicle(null);
    }
  }, []);

  const handleStationsCache = useCallback(
    (stations: FuelStationRecord[], extractedAt?: string) => {
      const cache = fuelCacheRef.current;
      for (const s of stations) {
        if (cache.has(s.id)) cache.delete(s.id);
        cache.set(s.id, s);
      }
      while (cache.size > 500) {
        const oldestKey = cache.keys().next().value;
        if (!oldestKey) break;
        cache.delete(oldestKey);
      }
      if (extractedAt) setFuelExtractedAt(extractedAt);
    },
    [],
  );

  const handleSelectFuelStation = useCallback((stationId: string | null) => {
    if (!stationId) {
      setSelectedFuelStation(null);
      return;
    }
    setPlannerOpen(false);
    setMapPickTarget(null);
    setTimetableOpen(false);
    setNearbyOpen(false);
    setSelectedId(null);
    setSelectedStop(null);
    setSelectedPlace(null);
    setSelectedAirportCode(null);
    setSelectedParking(null);
    setSelectedMicromobility(null);
    setSelectedWebcam(null);
    setSelectedStopLine(null);
    setHighlightedLineShape(null);
    setFollowSelected(false);
    setLiveSelectedVehicle(null);

    const cached = fuelCacheRef.current.get(stationId);
    if (cached) {
      setSelectedFuelStation(cached);
      return;
    }

    fetch(`${API_HTTP_BASE}/api/fuel/${encodeURIComponent(stationId)}`)
      .then((res) => (res.ok ? (res.json() as Promise<{ extractedAt?: string; station: FuelStationRecord }>) : null))
      .then((data) => {
        if (!data?.station) return;
        fuelCacheRef.current.set(data.station.id, data.station);
        if (data.extractedAt) setFuelExtractedAt(data.extractedAt);
        setSelectedFuelStation(data.station);
      })
      .catch(() => {
        // ignore transient errors
      });
  }, []);

  const handleWebcamsCache = useCallback((webcams: WebcamRecord[]) => {
    const cache = webcamCacheRef.current;
    for (const cam of webcams) {
      if (cache.has(cam.id)) cache.delete(cam.id);
      cache.set(cam.id, cam);
    }
    while (cache.size > 400) {
      const oldestKey = cache.keys().next().value;
      if (!oldestKey) break;
      cache.delete(oldestKey);
    }
  }, []);

  const handleSelectWebcam = useCallback((webcamId: string | null) => {
    if (!webcamId) {
      setSelectedWebcam(null);
      return;
    }
    setPlannerOpen(false);
    setMapPickTarget(null);
    setTimetableOpen(false);
    setNearbyOpen(false);
    setSelectedId(null);
    setSelectedStop(null);
    setSelectedPlace(null);
    setSelectedAirportCode(null);
    setSelectedFuelStation(null);
    setSelectedParking(null);
    setSelectedMicromobility(null);
    setSelectedStopLine(null);
    setHighlightedLineShape(null);
    setFollowSelected(false);
    setLiveSelectedVehicle(null);

    const found = webcamCacheRef.current.get(webcamId);
    if (found) setSelectedWebcam(found);

    fetch(`${API_HTTP_BASE}/api/webcams/${encodeURIComponent(webcamId)}`)
      .then((res) => (res.ok ? (res.json() as Promise<{ webcam?: WebcamRecord } | WebcamRecord>) : null))
      .then((data) => {
        if (!data) return;
        const cam = 'webcam' in data && data.webcam ? data.webcam : (data as WebcamRecord);
        if (!cam?.id) return;
        webcamCacheRef.current.set(cam.id, cam);
        setSelectedWebcam(cam);
      })
      .catch(() => {
        // ignore transient errors
      });
  }, []);

  const handleUpdateWebcam = useCallback((updated: WebcamRecord) => {
    webcamCacheRef.current.set(updated.id, updated);
    setSelectedWebcam(updated);
  }, []);

  const handleEverydayPoisCache = useCallback((pois: EverydayPoiRecord[]) => {
    const cache = everydayPoiCacheRef.current;
    for (const poi of pois) {
      if (cache.has(poi.id)) cache.delete(poi.id);
      cache.set(poi.id, poi);
    }
    while (cache.size > 1200) {
      const oldestKey = cache.keys().next().value;
      if (!oldestKey) break;
      cache.delete(oldestKey);
    }
  }, []);

  const handleSelectEverydayPoi = useCallback((poiId: string | null) => {
    if (!poiId) {
      setSelectedEverydayPoi(null);
      return;
    }
    setPlannerOpen(false);
    setMapPickTarget(null);
    setTimetableOpen(false);
    setNearbyOpen(false);
    setSelectedId(null);
    setSelectedStop(null);
    setSelectedPlace(null);
    setSelectedAirportCode(null);
    setSelectedFuelStation(null);
    setSelectedParking(null);
    setSelectedMicromobility(null);
    setSelectedWebcam(null);
    setSelectedStopLine(null);
    setHighlightedLineShape(null);
    setFollowSelected(false);
    setLiveSelectedVehicle(null);

    const found = everydayPoiCacheRef.current.get(poiId);
    if (found) {
      setSelectedEverydayPoi(found);
      return;
    }

    fetch(`${API_HTTP_BASE}/api/everyday/${encodeURIComponent(poiId)}`)
      .then((res) => (res.ok ? (res.json() as Promise<{ item?: EverydayPoiRecord }>) : null))
      .then((data) => {
        if (!data?.item) return;
        everydayPoiCacheRef.current.set(data.item.id, data.item);
        setSelectedEverydayPoi(data.item);
      })
      .catch(() => {
        // ignore transient lookup failures
      });
  }, []);

  const handleToggleEverydayLayer = useCallback((layer: EverydayLayerKey) => {
    setEverydayLayers((prev) =>
      prev.includes(layer) ? prev.filter((item) => item !== layer) : [...prev, layer],
    );
  }, []);

  const handleParkingsCache = useCallback((parkings: ParkingRecord[]) => {
    const cache = parkingCacheRef.current;
    for (const pk of parkings) {
      if (cache.has(pk.id)) cache.delete(pk.id);
      cache.set(pk.id, pk);
    }
    while (cache.size > 400) {
      const oldestKey = cache.keys().next().value;
      if (!oldestKey) break;
      cache.delete(oldestKey);
    }
  }, []);

  const handleSelectParking = useCallback((parkingId: string | null) => {
    if (!parkingId) {
      setSelectedParking(null);
      return;
    }
    setPlannerOpen(false);
    setMapPickTarget(null);
    setTimetableOpen(false);
    setNearbyOpen(false);
    setSelectedId(null);
    setSelectedStop(null);
    setSelectedPlace(null);
    setSelectedAirportCode(null);
    setSelectedFuelStation(null);
    setSelectedMicromobility(null);
    setSelectedWebcam(null);
    setSelectedStopLine(null);
    setHighlightedLineShape(null);
    setFollowSelected(false);
    setLiveSelectedVehicle(null);

    const cached = parkingCacheRef.current.get(parkingId);
    if (cached) {
      setSelectedParking(cached);
    }

    fetch(`${API_HTTP_BASE}/api/parkings/${encodeURIComponent(parkingId)}`)
      .then((res) => (res.ok ? (res.json() as Promise<{ parking?: ParkingRecord }>) : null))
      .then((data) => {
        if (!data?.parking) return;
        parkingCacheRef.current.set(data.parking.id, data.parking);
        setSelectedParking(data.parking);
      })
      .catch(() => {
        // ignore transient errors
      });
  }, []);

  const handleUpdateParking = useCallback((updated: ParkingRecord) => {
    parkingCacheRef.current.set(updated.id, updated);
    setSelectedParking(updated);
  }, []);

  const handleMicromobilityCache = useCallback((items: MicromobilityRecord[]) => {
    const cache = micromobilityCacheRef.current;
    for (const item of items) {
      if (cache.has(item.id)) cache.delete(item.id);
      cache.set(item.id, item);
    }
    while (cache.size > 500) {
      const oldestKey = cache.keys().next().value;
      if (!oldestKey) break;
      cache.delete(oldestKey);
    }
  }, []);

  const handleSelectMicromobility = useCallback((itemId: string | null) => {
    if (!itemId) {
      setSelectedMicromobility(null);
      return;
    }
    setPlannerOpen(false);
    setMapPickTarget(null);
    setTimetableOpen(false);
    setNearbyOpen(false);
    setSelectedId(null);
    setSelectedStop(null);
    setSelectedPlace(null);
    setSelectedAirportCode(null);
    setSelectedFuelStation(null);
    setSelectedParking(null);
    setSelectedWebcam(null);
    setSelectedStopLine(null);
    setHighlightedLineShape(null);
    setFollowSelected(false);
    setLiveSelectedVehicle(null);

    const cached = micromobilityCacheRef.current.get(itemId);
    if (cached) {
      setSelectedMicromobility(cached);
    }

    fetch(`${API_HTTP_BASE}/api/micromobility/${encodeURIComponent(itemId)}`)
      .then((res) => (res.ok ? (res.json() as Promise<{ item?: MicromobilityRecord }>) : null))
      .then((data) => {
        if (!data?.item) return;
        micromobilityCacheRef.current.set(data.item.id, data.item);
        setSelectedMicromobility(data.item);
      })
      .catch(() => {
        // Keep cached snapshot if upstream refresh fails
      });
  }, []);

  const handleSelectParkingFromSearch = useCallback((parking: ParkingRecord) => {
    parkingCacheRef.current.set(parking.id, parking);
    setPlannerOpen(false);
    setMapPickTarget(null);
    setTimetableOpen(false);
    setNearbyOpen(false);
    setSelectedParking(parking);
    setSelectedId(null);
    setSelectedStop(null);
    setSelectedPlace(null);
    setSelectedAirportCode(null);
    setSelectedFuelStation(null);
    setSelectedMicromobility(null);
    setSelectedWebcam(null);
    setSelectedStopLine(null);
    setHighlightedLineShape(null);
    setFollowSelected(false);
    setLiveSelectedVehicle(null);
    setSearch('');
    setFlyToTarget({
      lat: parking.lat,
      lon: parking.lon,
      altitude: 1_800,
      nonce: Date.now(),
    });
  }, []);

  const handleSelectFuelFromSearch = useCallback((station: FuelStationRecord) => {
    fuelCacheRef.current.set(station.id, station);
    setPlannerOpen(false);
    setMapPickTarget(null);
    setTimetableOpen(false);
    setNearbyOpen(false);
    setSelectedFuelStation(station);
    setSelectedParking(null);
    setSelectedMicromobility(null);
    setSelectedWebcam(null);
    setSelectedId(null);
    setSelectedStop(null);
    setSelectedPlace(null);
    setSelectedAirportCode(null);
    setSelectedStopLine(null);
    setHighlightedLineShape(null);
    setFollowSelected(false);
    setLiveSelectedVehicle(null);
    setSearch('');
    setFlyToTarget({
      lat: station.lat,
      lon: station.lon,
      altitude: 1_600,
      nonce: Date.now(),
    });
  }, []);

  const handleSelectStopLine = useCallback(async (line: string | null, feedId?: string) => {
    setSelectedStopLine(line);
    if (!line || !feedId) {
      setHighlightedLineShape(null);
      return;
    }
    const shape = await fetchLineShape(feedId, line);
    setHighlightedLineShape(shape.length >= 2 ? shape : null);
  }, []);

  const handleSelectPlacePoint = useCallback((place: PlaceSearchResult, resolveAddress = false) => {
    setPlannerOpen(false);
    setMapPickTarget(null);
    setTimetableOpen(false);
    setNearbyOpen(false);
    setSelectedId(null);
    setSelectedStop(null);
    setSelectedAirportCode(null);
    setSelectedFuelStation(null);
    setSelectedParking(null);
    setSelectedMicromobility(null);
    setSelectedWebcam(null);
    setSelectedStopLine(null);
    setHighlightedLineShape(null);
    setFollowSelected(false);
    setLiveSelectedVehicle(null);
    setSelectedPlace(place);

    if (!resolveAddress) {
      setResolvingPlace(false);
      return;
    }

    setResolvingPlace(true);
    const params = new URLSearchParams({
      lat: place.lat.toFixed(6),
      lon: place.lon.toFixed(6),
    });
    if (place.name && !/^-?\d+\.\d+,\s*-?\d+\.\d+$/.test(place.name)) {
      params.set('name', place.name);
    }
    fetch(`${API_HTTP_BASE}/api/reverse?${params.toString()}`)
      .then((res) => (res.ok ? (res.json() as Promise<{ place?: PlaceSearchResult }>) : null))
      .then((data) => {
        if (!data?.place) return;
        setSelectedPlace((curr) => (curr && curr.id === place.id ? { ...data.place!, id: place.id } : curr));
      })
      .catch(() => {
        // Keep coordinate fallback
      })
      .finally(() => {
        setResolvingPlace(false);
      });
  }, []);

  const handleMapCoordinateClick = useCallback(
    async (query: MapCoordinateClickQuery) => {
      const nearby = query.isTransitPoi
        ? await lookupNearbyStop(
            query.lat,
            query.lon,
            query.radiusMeters ?? 65,
            {
              name: query.name,
              preferType: query.preferType,
            },
          )
        : null;
      if (nearby) {
        handleSelectStop({
          stopId: nearby.stopId,
          stopCode: nearby.stopCode,
          stopName: nearby.stopName,
          feedId: nearby.feedId,
          lat: nearby.lat,
          lon: nearby.lon,
        });
      } else {
        window.dispatchEvent(new CustomEvent('livetracking:dismiss-sheet'));
        if (plannerOpen) setPlannerOpen(false);
        if (nearbyOpen) setNearbyOpen(false);
      }
    },
    [handleSelectStop, nearbyOpen, plannerOpen],
  );

  const handleFuelCoordinateClick = useCallback(async (lat: number, lon: number) => {
    try {
      const params = new URLSearchParams({
        lat: lat.toFixed(6),
        lon: lon.toFixed(6),
        radius: '180',
      });
      const res = await fetch(`${API_HTTP_BASE}/api/fuel/nearby?${params.toString()}`);
      if (!res.ok) return;
      const data = (await res.json()) as {
        extractedAt?: string;
        station?: FuelStationRecord | null;
      };
      if (!data.station) return;
      fuelCacheRef.current.set(data.station.id, data.station);
      if (data.extractedAt) setFuelExtractedAt(data.extractedAt);
      setPlannerOpen(false);
      setMapPickTarget(null);
      setTimetableOpen(false);
      setNearbyOpen(false);
      setSelectedId(null);
      setSelectedStop(null);
      setSelectedPlace(null);
      setSelectedAirportCode(null);
      setSelectedParking(null);
      setSelectedMicromobility(null);
      setSelectedWebcam(null);
      setSelectedStopLine(null);
      setHighlightedLineShape(null);
      setFollowSelected(false);
      setLiveSelectedVehicle(null);
      setSelectedFuelStation(data.station);
    } catch {
      // ignore transient network errors
    }
  }, []);

  const handleUserPanStart = useCallback(() => {
    setFollowSelected(false);
  }, []);

  const handleFlyToPreset = useCallback((preset: RegionPreset) => {
    setFollowSelected(false);
    setFlyToTarget({
      lat: preset.lat,
      lon: preset.lon,
      altitude: preset.altitude,
      nonce: Date.now(),
    });
  }, []);

  const handleLocateMe = useCallback(() => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) return;
    setLocatingUser(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocatingUser(false);
        setFollowSelected(false);
        setFlyToTarget({
          lat: pos.coords.latitude,
          lon: pos.coords.longitude,
          altitude: 2_500,
          nonce: Date.now(),
        });
      },
      () => {
        setLocatingUser(false);
      },
      { enableHighAccuracy: true, timeout: 7_000, maximumAge: 60_000 },
    );
  }, []);

  const locateMeRef = useRef(handleLocateMe);
  locateMeRef.current = handleLocateMe;

  const copyShareLink = useCallback(
    (params: Record<string, string>, label: string) => {
      const url = new URL(window.location.href);
      url.search = '';
      for (const [k, v] of Object.entries(params)) {
        if (v) url.searchParams.set(k, v);
      }
      navigator.clipboard?.writeText(url.toString()).catch(() => {
        // ignore clipboard denial in non-HTTPS contexts
      });
      window.history.replaceState({}, '', url.toString());
      showToast(`Link copiato negli appunti: ${label}`);
    },
    [showToast],
  );

  // Restore deep-linked selection or A->B trip on initial mount
  useEffect(() => {
    const parsed = parseMapSearchParams(window.location.search);

    if (parsed.from && parsed.to) {
      setPlanFrom(parsed.from);
      setPlanTo(parsed.to);
      setPlannerOpen(true);
      return;
    }

    if (parsed.openPlanner) {
      setPlannerOpen(true);
    }

    if (parsed.stop) {
      handleSelectStop({
        stopId: parsed.stop.stopId,
        stopName: parsed.stop.stopName,
        feedId: parsed.stop.feedId,
        lat: parsed.stop.lat,
        lon: parsed.stop.lon,
      });
      setFlyToTarget({
        lat: parsed.stop.lat,
        lon: parsed.stop.lon,
        altitude: 1_800,
        nonce: Date.now(),
      });
      return;
    }

    if (parsed.vehicleId) {
      handleSelectVehicle(parsed.vehicleId);
      if (parsed.vehicleLat !== undefined && parsed.vehicleLon !== undefined) {
        setFlyToTarget({
          lat: parsed.vehicleLat,
          lon: parsed.vehicleLon,
          altitude: 4_500,
          nonce: Date.now(),
        });
      }
      return;
    }

    if (parsed.airportCode) {
      handleSelectAirport(parsed.airportCode);
      if (parsed.airportLat !== undefined && parsed.airportLon !== undefined) {
        setFlyToTarget({
          lat: parsed.airportLat,
          lon: parsed.airportLon,
          altitude: 42_000,
          nonce: Date.now(),
        });
      }
      return;
    }

    if (parsed.place) {
      const pName =
        parsed.place.name || `${parsed.place.lat.toFixed(5)}, ${parsed.place.lon.toFixed(5)}`;
      handleSelectPlacePoint(
        {
          id: `shared:${parsed.place.lat.toFixed(5)}:${parsed.place.lon.toFixed(5)}`,
          name: pName,
          subtitle: parsed.place.subtitle,
          kind: 'point',
          lat: parsed.place.lat,
          lon: parsed.place.lon,
        },
        !parsed.place.name,
      );
      setFlyToTarget({
        lat: parsed.place.lat,
        lon: parsed.place.lon,
        altitude: 2_000,
        nonce: Date.now(),
      });
      return;
    }

    if (parsed.center) {
      setFlyToTarget({
        lat: parsed.center.lat,
        lon: parsed.center.lon,
        altitude: zoomToAltitude(parsed.center.zoom),
        nonce: Date.now(),
      });
    }
    // Run only once on mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keep /map URL synchronized with active A->B route and timing
  useEffect(() => {
    if (!plannerOpen || !planFrom || !planTo) return;
    const nextUrl = buildMapUrl({
      from: planFrom,
      to: planTo,
      timingMode: planTimingState.mode,
      targetDate: planTimingState.date,
      targetTime: planTimingState.time,
      modeFilter: planModeFilter,
      sortBy: planSortBy,
    });
    const currentUrl = `${window.location.pathname}${window.location.search}`;
    if (currentUrl !== nextUrl) {
      window.history.replaceState({}, '', nextUrl);
    }
    const fLabel = planFrom.name || 'Partenza';
    const tLabel = planTo.name || 'Destinazione';
    document.title = `${fLabel} → ${tLabel} · LiveTracking`;
  }, [plannerOpen, planFrom, planTo, planTimingState, planModeFilter, planSortBy]);

  const clearInspectorSelection = useCallback(() => {
    setSelectedId(null);
    setSelectedStop(null);
    setSelectedPlace(null);
    setSelectedAirportCode(null);
    setSelectedFuelStation(null);
    setSelectedParking(null);
    setSelectedMicromobility(null);
    setSelectedWebcam(null);
    setSelectedStopLine(null);
    setHighlightedLineShape(null);
    setFollowSelected(false);
    setLiveSelectedVehicle(null);
    setFetchedSelectedVehicle(null);
  }, []);

  const handleClosePlanner = useCallback(() => {
    planAbortRef.current?.abort();
    setPlannerOpen(false);
    setMapPickTarget(null);
    setPlanFrom(null);
    setPlanTo(null);
    setPlanData(null);
    setSelectedPlanOptionId(null);
    if (window.location.search.includes('inizio=') || window.location.search.includes('fromLat=')) {
      window.history.replaceState({}, '', '/map');
    }
    document.title = 'Mappa Live · LiveTracking';
  }, []);

  const handleOpenPlanner = useCallback(() => {
    if (plannerOpen) {
      handleClosePlanner();
      return;
    }
    setNearbyOpen(false);
    setTimetableOpen(false);
    clearInspectorSelection();
    setPlannerOpen(true);
  }, [clearInspectorSelection, handleClosePlanner, plannerOpen]);

  const handleOpenNearby = useCallback(() => {
    setPlannerOpen(false);
    setMapPickTarget(null);
    setTimetableOpen(false);
    clearInspectorSelection();
    setNearbyOpen((prev) => !prev);
  }, [clearInspectorSelection]);

  const handleOpenTimetable = useCallback(() => {
    setPlannerOpen(false);
    setMapPickTarget(null);
    setNearbyOpen(false);
    clearInspectorSelection();
    setTimetableOpen((prev) => !prev);
  }, [clearInspectorSelection]);

  hotkeyHandlersRef.current = {
    openPlanner: handleOpenPlanner,
    openNearby: handleOpenNearby,
    openTimetable: handleOpenTimetable,
  };

  const handleOpenLineTimetable = useCallback(
    (
      feedId: string,
      line: string,
      label?: string,
      stopContext?: {
        stopId?: string;
        stopName?: string;
        lat?: number;
        lon?: number;
        autoNearestStop?: boolean;
      },
    ) => {
      setPlannerOpen(false);
      setMapPickTarget(null);
      setNearbyOpen(false);
      clearInspectorSelection();
      setTimetableTarget({
        feedId,
        line,
        label,
        stopId: stopContext?.stopId,
        stopName: stopContext?.stopName,
        lat: stopContext?.lat,
        lon: stopContext?.lon,
        autoNearestStop: stopContext?.autoNearestStop,
      });
      setTimetableOpen(true);
    },
    [clearInspectorSelection],
  );

  const handlePlanFromPoint = useCallback(
    (pt: TripPlannerPoint) => {
      setNearbyOpen(false);
      setTimetableOpen(false);
      clearInspectorSelection();
      setPlanFrom(pt);
      setPlannerOpen(true);
      if (planTo) {
        void executePlan(pt, planTo);
      }
    },
    [clearInspectorSelection, executePlan, planTo],
  );

  const handlePlanToPoint = useCallback(
    (pt: TripPlannerPoint) => {
      setNearbyOpen(false);
      setTimetableOpen(false);
      clearInspectorSelection();
      setPlanTo(pt);
      setPlannerOpen(true);
      if (planFrom) {
        void executePlan(planFrom, pt);
      }
    },
    [clearInspectorSelection, executePlan, planFrom],
  );

  const handlePickCoordinate = useCallback(
    (lat: number, lon: number, label?: string) => {
      if (!mapPickTarget) return;
      const picked: TripPlannerPoint = {
        lat,
        lon,
        name: label || `${lat.toFixed(4)}, ${lon.toFixed(4)}`,
      };
      const target = mapPickTarget;
      setMapPickTarget(null);
      setPlannerOpen(true);
      setNearbyOpen(false);
      setSelectedId(null);
      setSelectedAirportCode(null);
      if (target === 'from') {
        setPlanFrom(picked);
        if (planTo) void executePlan(picked, planTo);
      } else {
        setPlanTo(picked);
        if (planFrom) void executePlan(planFrom, picked);
      }
    },
    [executePlan, mapPickTarget, planFrom, planTo],
  );

  const handleSelectFromSearch = useCallback(
    (vehicle: VehicleRecord) => {
      setLiveSelectedVehicle(vehicle);
      handleSelectVehicle(vehicle.id);
      setFollowSelected(false);
      setSearch('');
      pushRecentSearch({
        id: `vehicle:${vehicle.id}`,
        kind: 'vehicle',
        title: vehicle.callsign,
        subtitle: vehicle.meta?.city || vehicle.meta?.operator || vehicle.type,
        lat: vehicle.lat,
        lon: vehicle.lon,
        vehicleId: vehicle.id,
        vehicleType: vehicle.type,
      });
      const targetAlt =
        vehicle.type === 'aircraft' ? Math.max(45_000, vehicle.altitude * 4) : 4_200;
      setFlyToTarget({
        lat: vehicle.lat,
        lon: vehicle.lon,
        altitude: targetAlt,
        nonce: Date.now(),
      });
    },
    [handleSelectVehicle, pushRecentSearch],
  );

  const handleSelectAirportFromSearch = useCallback(
    (airport: AirportPin) => {
      setSearch('');
      const code = airport.iata || airport.icao;
      handleSelectAirport(code);
      pushRecentSearch({
        id: `airport:${code}`,
        kind: 'airport',
        title: airport.name,
        subtitle: airport.city || code,
        lat: airport.lat,
        lon: airport.lon,
        airportCode: code,
      });
      setFlyToTarget({
        lat: airport.lat,
        lon: airport.lon,
        altitude: 42_000,
        nonce: Date.now(),
      });
    },
    [handleSelectAirport, pushRecentSearch],
  );

  const handleSelectStopFromSearch = useCallback(
    (stop: MapStopPin) => {
      setSearch('');
      handleSelectStop({
        stopId: stop.stopId,
        stopCode: stop.stopCode,
        stopName: stop.stopName,
        feedId: stop.feedId,
        lat: stop.lat,
        lon: stop.lon,
      });
      pushRecentSearch({
        id: `stop:${stop.feedId}:${stop.stopId}`,
        kind: 'stop',
        title: stop.stopName,
        subtitle: stop.feedId,
        lat: stop.lat,
        lon: stop.lon,
        feedId: stop.feedId,
        stopId: stop.stopId,
        stopCode: stop.stopCode,
      });
      setFlyToTarget({
        lat: stop.lat,
        lon: stop.lon,
        altitude: 1_800,
        nonce: Date.now(),
      });
    },
    [handleSelectStop, pushRecentSearch],
  );

  const handleSelectLineFromSearch = useCallback(
    async (line: LineSearchResult) => {
      setSearch('');
      setActiveFilters((prev) =>
        prev.includes(line.vehicleType) ? prev : [...prev, line.vehicleType],
      );
      pushRecentSearch({
        id: `line:${line.feedId}:${line.routeId}`,
        kind: 'line',
        title: `Linea ${line.line}`,
        subtitle: `${line.city} · ${line.operator}`,
        lat: line.center?.lat ?? 45.07,
        lon: line.center?.lon ?? 7.68,
        feedId: line.feedId,
        line: line.line,
        vehicleType: line.vehicleType,
      });
      setSelectedStopLine(line.line);
      setPlannerOpen(false);
      setMapPickTarget(null);
      setNearbyOpen(false);
      setSelectedId(null);
      setSelectedAirportCode(null);
      setSelectedStop(null);
      setSelectedPlace(null);
      setSelectedFuelStation(null);
      setSelectedParking(null);
      setSelectedMicromobility(null);
      setSelectedWebcam(null);
      setTimetableTarget({
        feedId: line.feedId,
        line: line.line,
        label: line.longName || `${line.city} · ${line.operator}`,
      });
      setTimetableOpen(true);
      const shape = await fetchLineShape(line.feedId, line.line);
      if (shape.length >= 2) {
        setHighlightedLineShape(shape);
        setFitBoundsTarget({ points: shape, nonce: Date.now() });
      } else if (line.center) {
        setFlyToTarget({
          lat: line.center.lat,
          lon: line.center.lon,
          altitude: 6_500,
          nonce: Date.now(),
        });
      }
      showToast(`Linea ${line.line} (${line.city}) evidenziata sulla mappa`);
    },
    [pushRecentSearch, showToast],
  );

  const handleSelectPlaceFromSearch = useCallback(
    (place: PlaceSearchResult) => {
      setSearch('');
      pushRecentSearch({
        id: `place:${place.id}`,
        kind: 'place',
        title: place.name,
        subtitle: place.subtitle,
        lat: place.lat,
        lon: place.lon,
      });
      if (place.stopId && place.feedId) {
        handleSelectStop({
          stopId: place.stopId,
          stopCode: place.stopCode,
          stopName: place.name,
          feedId: place.feedId,
          lat: place.lat,
          lon: place.lon,
        });
      } else {
        handleSelectPlacePoint(place, place.kind === 'coordinate');
      }
      setFlyToTarget({
        lat: place.lat,
        lon: place.lon,
        altitude: place.kind === 'city' ? 14_000 : 1_800,
        nonce: Date.now(),
      });
    },
    [handleSelectPlacePoint, handleSelectStop, pushRecentSearch],
  );

  const handleSelectMicromobilityFromSearch = useCallback(
    (item: MicromobilityRecord) => {
      setShowMicromobility(true);
      micromobilityCacheRef.current.set(item.id, item);
      setSearch('');
      handleSelectMicromobility(item.id);
      setFlyToTarget({
        lat: item.lat,
        lon: item.lon,
        altitude: 1_400,
        nonce: Date.now(),
      });
    },
    [handleSelectMicromobility],
  );

  const handleSelectWebcamFromSearch = useCallback(
    (cam: WebcamRecord) => {
      setShowWebcams(true);
      webcamCacheRef.current.set(cam.id, cam);
      setSearch('');
      handleSelectWebcam(cam.id);
      setFlyToTarget({
        lat: cam.lat,
        lon: cam.lon,
        altitude: 2_800,
        nonce: Date.now(),
      });
    },
    [handleSelectWebcam],
  );

  const handleSelectFavorite = useCallback(
    (fav: FavoriteItem) => {
      setSearch('');
      if (fav.kind === 'stop' && fav.stopId) {
        handleSelectStop({
          stopId: fav.stopId,
          stopCode: fav.stopCode,
          stopName: fav.title,
          feedId: fav.feedId,
          lat: fav.lat,
          lon: fav.lon,
        });
        setFlyToTarget({ lat: fav.lat, lon: fav.lon, altitude: 1_800, nonce: Date.now() });
      } else if (fav.kind === 'airport' && fav.airportCode) {
        handleSelectAirport(fav.airportCode);
        setFlyToTarget({ lat: fav.lat, lon: fav.lon, altitude: 42_000, nonce: Date.now() });
      } else if (fav.kind === 'vehicle' && fav.vehicleId) {
        handleSelectVehicle(fav.vehicleId);
        setFlyToTarget({ lat: fav.lat, lon: fav.lon, altitude: 4_200, nonce: Date.now() });
      } else if (fav.kind === 'line' && fav.feedId && fav.line) {
        void handleSelectLineFromSearch({
          feedId: fav.feedId,
          city: fav.subtitle?.split(' · ')[0] ?? '',
          operator: fav.subtitle?.split(' · ')[1] ?? '',
          routeId: fav.line,
          line: fav.line,
          vehicleType: fav.vehicleType ?? 'bus',
          liveCount: 0,
          center: { lat: fav.lat, lon: fav.lon },
        });
      } else if (fav.kind === 'parking') {
        setShowParkings(true);
        handleSelectParking(fav.id.replace(/^parking:/, ''));
        setFlyToTarget({ lat: fav.lat, lon: fav.lon, altitude: 1_800, nonce: Date.now() });
      } else if (fav.kind === 'fuel') {
        setShowFuel(true);
        handleSelectFuelStation(fav.id.replace(/^fuel:/, ''));
        setFlyToTarget({ lat: fav.lat, lon: fav.lon, altitude: 1_600, nonce: Date.now() });
      } else {
        handleSelectPlacePoint(
          {
            id: fav.id,
            name: fav.title,
            subtitle: fav.subtitle,
            kind: 'poi',
            lat: fav.lat,
            lon: fav.lon,
          },
          false,
        );
        setFlyToTarget({ lat: fav.lat, lon: fav.lon, altitude: 2_000, nonce: Date.now() });
      }
    },
    [
      handleSelectAirport,
      handleSelectFuelStation,
      handleSelectLineFromSearch,
      handleSelectParking,
      handleSelectPlacePoint,
      handleSelectStop,
      handleSelectVehicle,
    ],
  );

  const handleSelectSavedPlace = useCallback(
    (point: TripPlannerPoint) => {
      setFlyToTarget({ lat: point.lat, lon: point.lon, altitude: 2_200, nonce: Date.now() });
      handlePlanToPoint(point);
    },
    [handlePlanToPoint],
  );

  const vehicleMap = useMemo(() => {
    const map = new Map<string, VehicleRecord>();
    for (const v of vehicles) map.set(v.id, v);
    vehicleMapRef.current = map;
    return map;
  }, [vehicles]);

  const selectedVehicle = useMemo(() => {
    if (!selectedId) return null;
    return (
      vehicleMap.get(selectedId) ??
      (fetchedSelectedVehicle && fetchedSelectedVehicle.id === selectedId
        ? fetchedSelectedVehicle
        : null)
    );
  }, [selectedId, vehicleMap, fetchedSelectedVehicle]);

  const vehiclesForLayer = useMemo(() => {
    if (
      selectedId &&
      fetchedSelectedVehicle &&
      fetchedSelectedVehicle.id === selectedId &&
      fetchedSelectedVehicle.meta?.tripStatus !== 'completed' &&
      !selectedId.startsWith('trip:') &&
      !vehicleMap.has(selectedId)
    ) {
      return [...vehicles, fetchedSelectedVehicle];
    }
    return vehicles;
  }, [vehicles, selectedId, fetchedSelectedVehicle, vehicleMap]);

  const handleFitRoute = useCallback(() => {
    if (!selectedRoute) return;
    const pts =
      selectedRoute.shape.length >= 2 ? selectedRoute.shape : selectedRoute.trail;
    if (pts.length < 2) return;
    setFollowSelected(false);
    setFitBoundsTarget({ points: pts, nonce: Date.now() });
  }, [selectedRoute]);

  const viewportCenter = useMemo(
    () => ({
      lat: (cameraBBox.minLat + cameraBBox.maxLat) / 2,
      lon: (cameraBBox.minLon + cameraBBox.maxLon) / 2,
    }),
    [cameraBBox],
  );

  // When a railway station or bus/tram stop is selected, display ALL its routes on map
  // and isolate ONLY the trains/buses/trams operating on those routes.
  const stationRouteShapes = useMemo(() => {
    if (!selectedStop) return null;
    const rawShapes = stopArrivals?.lineShapes ?? [];
    if (!selectedStopLine) {
      return rawShapes.length > 0 ? rawShapes : null;
    }
    const upper = selectedStopLine.trim().toUpperCase();
    const normTarget = cleanVehicleBadgeText(selectedStopLine).toLowerCase();
    const filtered = rawShapes.filter((s) => {
      if (s.line.trim().toUpperCase() === upper) return true;
      return cleanVehicleBadgeText(s.line, s.vehicleType, s.feedId).toLowerCase() === normTarget;
    });
    if (filtered.length > 0) return filtered;
    if (highlightedLineShape && highlightedLineShape.length >= 2) {
      return [
        {
          line: selectedStopLine,
          feedId: selectedStop.feedId || stopArrivals?.feedId || '',
          vehicleType: stopArrivals?.arrivals?.[0]?.vehicleType || 'bus',
          shape: highlightedLineShape,
          vehicleIds: [],
        },
      ];
    }
    return rawShapes.length > 0 ? filtered : null;
  }, [
    selectedStop,
    stopArrivals?.lineShapes,
    stopArrivals?.feedId,
    stopArrivals?.arrivals,
    selectedStopLine,
    highlightedLineShape,
  ]);

  const stationWhitelistVehicleIds = useMemo(() => {
    if (!selectedStop || !stopArrivals) return null;
    if (selectedStopLine) {
      const upper = selectedStopLine.trim().toUpperCase();
      const set = new Set<string>();
      for (const ls of stopArrivals.lineShapes ?? []) {
        if (ls.line.trim().toUpperCase() === upper) {
          for (const vid of ls.vehicleIds) set.add(vid);
        }
      }
      for (const a of stopArrivals.arrivals) {
        if (a.line.trim().toUpperCase() === upper && a.vehicleId) {
          set.add(a.vehicleId);
        }
      }
      return set;
    }
    const ids = new Set<string>(stopArrivals.servingVehicleIds ?? []);
    for (const a of stopArrivals.arrivals) {
      if (a.vehicleId) ids.add(a.vehicleId);
    }
    return ids;
  }, [selectedStop, stopArrivals, selectedStopLine]);

  const isLineTimetableActive = Boolean(
    timetableOpen &&
      timetableTarget &&
      !plannerOpen &&
      !nearbyOpen &&
      !selectedVehicle &&
      !selectedAirportCode,
  );

  // Isolate the map whenever a line or stop/station is inspected (never hide map when viewing trip planner itineraries)
  const isLineIsolated =
    isLineTimetableActive || Boolean(!plannerOpen && selectedStop);

  const lineWhitelistVehicleIds = useMemo(() => {
    if (!isLineTimetableActive) return null;
    return buildLineWhitelistVehicleIds(timetableTarget, lineMapFocus, vehicles);
  }, [isLineTimetableActive, timetableTarget, lineMapFocus, vehicles]);

  // Keep full vehicle visibility on the map when viewing an itinerary in the Trip Planner
  const effectiveWhitelistVehicleIds =
    lineWhitelistVehicleIds ?? stationWhitelistVehicleIds;
  const effectiveRouteShapes =
    isLineTimetableActive && lineMapFocus && lineMapFocus.shapes.length > 0
      ? lineMapFocus.shapes
      : stationRouteShapes;

  return (
    <main className="fixed inset-0 overflow-hidden bg-[#ffffff] select-none">
      <GlobeViewer
        mapStyle={mapStyle}
        onMapStyleChange={setMapStyle}
        onCameraChange={handleCameraChange}
        onSelectVehicle={handleSelectVehicle}
        onSelectStop={handleSelectStop}
        onSelectAirport={handleSelectAirport}
        onSelectFuelStation={handleSelectFuelStation}
        onSelectParking={handleSelectParking}
        onSelectMicromobility={handleSelectMicromobility}
        onSelectWebcam={handleSelectWebcam}
        onSelectEverydayPoi={handleSelectEverydayPoi}
        onFuelCoordinateClick={handleFuelCoordinateClick}
        onMapCoordinateClick={handleMapCoordinateClick}
        onHoverPick={handleHoverPick}
        onUserPanStart={handleUserPanStart}
        flyToTarget={flyToTarget}
        fitBoundsTarget={fitBoundsTarget}
        mapPickActive={Boolean(mapPickTarget)}
        onPickCoordinate={handlePickCoordinate}
      >
        {(map) => (
          <>
            <PlannedRouteLayer
              map={map}
              from={plannerOpen ? planFrom : null}
              to={plannerOpen ? planTo : null}
              option={plannerOpen ? selectedPlanOption : null}
            />
            <SelectedPlaceLayer
              map={map}
              place={!plannerOpen && !isLineIsolated ? selectedPlace : null}
            />
            <RouteLayer
              map={map}
              vehicle={plannerOpen || isLineTimetableActive ? null : selectedVehicle}
              route={plannerOpen || isLineTimetableActive ? null : selectedRoute}
              selectedStop={plannerOpen || isLineTimetableActive ? null : selectedStop}
              highlightedLineShape={
                plannerOpen || (effectiveRouteShapes && effectiveRouteShapes.length > 0)
                  ? null
                  : highlightedLineShape
              }
              stationRouteShapes={plannerOpen ? EMPTY_ROUTE_SHAPES : effectiveRouteShapes}
              hasFocusedStopLine={
                !plannerOpen && Boolean(isLineTimetableActive || selectedStopLine)
              }
            />
            <AirportLayer
              map={map}
              bbox={cameraBBox}
              altitude={cameraAltitude}
              selectedAirportCode={selectedAirportCode}
              visible={!isLineIsolated}
            />
            <StopLayer
              map={map}
              bbox={cameraBBox}
              altitude={cameraAltitude}
              selectedStopId={selectedStop?.stopId ?? null}
              visible={!isLineIsolated}
            />
            <FuelLayer
              map={map}
              bbox={cameraBBox}
              altitude={cameraAltitude}
              visible={showFuel && !isLineIsolated}
              fuelType={fuelType}
              selfOnly={fuelSelfOnly}
              selectedStationId={selectedFuelStation?.id ?? null}
              onStationsCache={handleStationsCache}
            />
            <ParkingLayer
              map={map}
              bbox={cameraBBox}
              altitude={cameraAltitude}
              visible={showParkings && !isLineIsolated}
              selectedParkingId={selectedParking?.id ?? null}
              onParkingsCache={handleParkingsCache}
            />
            <MicromobilityLayer
              map={map}
              bbox={cameraBBox}
              altitude={cameraAltitude}
              visible={showMicromobility && !isLineIsolated}
              selectedMicromobilityId={selectedMicromobility?.id ?? null}
              onMicromobilityCache={handleMicromobilityCache}
            />
            <WebcamLayer
              map={map}
              bbox={cameraBBox}
              altitude={cameraAltitude}
              visible={showWebcams && !isLineIsolated}
              selectedWebcamId={selectedWebcam?.id ?? null}
              onWebcamsCache={handleWebcamsCache}
            />
            <EverydayPoiLayer
              map={map}
              bbox={cameraBBox}
              altitude={cameraAltitude}
              activeLayers={isLineIsolated ? EMPTY_EVERYDAY_LAYERS : everydayLayers}
              essentialsSubfilter={essentialsSubfilter}
              selectedPoiId={selectedEverydayPoi?.id ?? null}
              onPoisCache={handleEverydayPoisCache}
            />
            <VehicleLayer
              map={map}
              vehicles={vehiclesForLayer}
              mapStyle={mapStyle}
              selectedId={selectedId}
              hoveredId={null}
              followSelected={followSelected}
              show3dModels={show3dModels}
              showLabels={showMapLabels}
              trackingMode={trackingMode}
              liveSimEnabled={liveSimEnabled}
              apiHttpBase={API_HTTP_BASE}
              whitelistVehicleIds={effectiveWhitelistVehicleIds}
              selectedRouteShape={selectedRoute?.shape ?? null}
              onLiveTelemetry={setLiveSelectedVehicle}
            />
          </>
        )}
      </GlobeViewer>

      <FilterHUD
        status={status}
        activeFilters={activeFilters}
        onToggleFilter={handleToggleFilter}
        onResetFilters={handleResetFilters}
        search={search}
        onSearchChange={setSearch}
        searchInputRef={searchInputRef}
        vehicles={vehicles}
        onSelectFromSearch={handleSelectFromSearch}
        onSelectStopFromSearch={handleSelectStopFromSearch}
        onSelectAirportFromSearch={handleSelectAirportFromSearch}
        onSelectFuelFromSearch={(station) => {
          setShowFuel(true);
          handleSelectFuelFromSearch(station);
        }}
        onSelectParkingFromSearch={(parking) => {
          setShowParkings(true);
          handleSelectParkingFromSearch(parking);
        }}
        onSelectLineFromSearch={handleSelectLineFromSearch}
        onSelectPlaceFromSearch={handleSelectPlaceFromSearch}
        onSelectMicromobilityFromSearch={handleSelectMicromobilityFromSearch}
        onSelectWebcamFromSearch={handleSelectWebcamFromSearch}
        onOpenPlanner={handleOpenPlanner}
        plannerOpen={plannerOpen}
        onOpenNearby={handleOpenNearby}
        nearbyOpen={nearbyOpen}
        onOpenTimetable={handleOpenTimetable}
        timetableOpen={timetableOpen}
        trackingMode={trackingMode}
        onChangeTrackingMode={setTrackingMode}
        liveSimEnabled={liveSimEnabled}
        onToggleLiveSim={toggleLiveSim}
        favorites={favorites}
        recentSearches={recentSearches}
        homePlace={homePlace}
        workPlace={workPlace}
        onSelectFavorite={handleSelectFavorite}
        onSelectSavedPlace={handleSelectSavedPlace}
        onClearRecentSearches={clearRecentSearches}
        onResetPreferences={() => {
          resetAllPreferences();
          showToast('Preferiti, ricerche recenti e Casa/Lavoro ripristinati');
        }}
        showFuel={showFuel}
        showParkings={showParkings}
        showMicromobility={showMicromobility}
        showWebcams={showWebcams}
        fuelType={fuelType}
        fuelSelfOnly={fuelSelfOnly}
        onToggleFuel={() => setShowFuel((prev) => !prev)}
        onToggleParkings={() => setShowParkings((prev) => !prev)}
        onToggleMicromobility={() => setShowMicromobility((prev) => !prev)}
        onToggleWebcams={() => setShowWebcams((prev) => !prev)}
        onFuelTypeChange={setFuelType}
        onToggleFuelSelf={() => setFuelSelfOnly((prev) => !prev)}
        everydayLayers={everydayLayers}
        essentialsSubfilter={essentialsSubfilter}
        onToggleEverydayLayer={handleToggleEverydayLayer}
        onEssentialsSubfilterChange={setEssentialsSubfilter}
        viewportCenter={viewportCenter}
        cameraAltitude={cameraAltitude}
        stats={stats}
        mapStyle={mapStyle}
        hasRightDrawer={Boolean(
          selectedVehicle ||
            selectedStop ||
            selectedPlace ||
            selectedAirportCode ||
            selectedFuelStation ||
            selectedParking ||
            selectedMicromobility ||
            selectedWebcam ||
            selectedEverydayPoi ||
            plannerOpen ||
            nearbyOpen ||
            timetableOpen,
        )}
        onMapStyleChange={setMapStyle}
        onFlyToPreset={handleFlyToPreset}
        show3dModels={show3dModels}
        showMapLabels={showMapLabels}
        onToggle3dModels={() => setShow3dModels((prev) => !prev)}
        onToggleMapLabels={() => setShowMapLabels((prev) => !prev)}
        onLocateMe={handleLocateMe}
        locatingUser={locatingUser}
        onNavigateHome={onNavigateHome}
        onNavigate={onNavigate}
      />

      <IsolatedHoverTooltip
        hoverListenerRef={hoverListenerRef}
        selectedId={selectedId}
        vehicleMap={vehicleMap}
      />

      {/* Map Point Pick Banner for A->B Route Planner */}
      {mapPickTarget && (
        <div className="pointer-events-auto fixed top-[max(4.5rem,calc(env(safe-area-inset-top)+3.75rem))] left-1/2 z-40 flex max-w-[calc(100vw-1.5rem)] -translate-x-1/2 items-center gap-2 rounded-full border border-neutral-900/90 bg-neutral-900/90 px-4 py-2 text-xs font-semibold text-white shadow-lg backdrop-blur-xl md:top-4 md:py-1.5">
          <Crosshair className="h-3.5 w-3.5 shrink-0 animate-pulse text-emerald-400" />
          <span className="truncate">
            Tocca la mappa per {mapPickTarget === 'from' ? 'Partenza (A)' : 'Arrivo (B)'}
          </span>
          <button
            type="button"
            onClick={() => setMapPickTarget(null)}
            className="ml-1 rounded-full bg-white/15 p-0.5 hover:bg-white/25 cursor-pointer"
            aria-label="Annulla selezione su mappa"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Non-overlapping Notification / Reminder Toast */}
      {toastMessage && (
        <div className="liquid-glass-pill pointer-events-auto fixed top-[max(4.5rem,calc(env(safe-area-inset-top)+3.75rem))] left-1/2 z-40 flex max-w-[calc(100vw-1.5rem)] -translate-x-1/2 items-center gap-2 rounded-full px-4 py-2 text-xs font-medium text-[#1D1D1F] md:top-16 md:max-w-[90vw]">
          <Bell className="h-3.5 w-3.5 shrink-0 text-[#007AFF]" />
          <span className="truncate">{toastMessage}</span>
          <button
            type="button"
            onClick={() => setToastMessage(null)}
            className="ml-1 rounded-full p-0.5 text-[#636366] hover:bg-black/5 hover:text-[#1D1D1F] cursor-pointer"
            aria-label="Chiudi avviso"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {selectedVehicle && (
        <IsolatedTelemetryCard
          liveTelemetryListenerRef={liveTelemetryListenerRef}
          baseVehicle={selectedVehicle}
          route={selectedRoute}
          routeLoading={routeLoading}
          followSelected={followSelected}
          onToggleFollow={() => setFollowSelected((prev) => !prev)}
          onFitRoute={handleFitRoute}
          onSelectStop={(stop) => handleSelectStop(stop)}
          onSelectAirport={(code) => handleSelectAirport(code)}
          onBackToStop={
            returnToStop
              ? () => {
                  const targetStop = returnToStop;
                  setReturnToStop(null);
                  handleSelectVehicle(null);
                  handleSelectStop(targetStop);
                  if (typeof targetStop.lat === 'number' && typeof targetStop.lon === 'number') {
                    setFlyToTarget({
                      lat: targetStop.lat,
                      lon: targetStop.lon,
                      altitude: 2_500,
                      nonce: Date.now(),
                    });
                  }
                }
              : undefined
          }
          sourceStopName={returnToStop?.stopName}
          onBackToTrip={
            returnToTrip
              ? () => {
                  const targetOptionId = returnToTrip.optionId;
                  setReturnToTrip(null);
                  handleSelectVehicle(null);
                  setRestoredDetailOptionId(targetOptionId || null);
                  setPlannerOpen(true);
                  const optToRestore =
                    (targetOptionId
                      ? planData?.options.find((o) => o.id === targetOptionId)
                      : null) ?? selectedPlanOption;
                  if (optToRestore) {
                    handleSelectPlanOption(optToRestore);
                  }
                }
              : undefined
          }
          isFavorite={isFavorite(`vehicle:${selectedVehicle.id}`)}
          onToggleFavorite={() =>
            toggleFavorite({
              id: `vehicle:${selectedVehicle.id}`,
              kind: 'vehicle',
              title: selectedVehicle.callsign,
              subtitle:
                selectedVehicle.meta?.city ||
                selectedVehicle.meta?.operator ||
                selectedVehicle.type,
              lat: selectedVehicle.lat,
              lon: selectedVehicle.lon,
              vehicleId: selectedVehicle.id,
              vehicleType: selectedVehicle.type,
            })
          }
          onShare={() =>
            copyShareLink(
              {
                vehicle: selectedVehicle.id,
                lat: selectedVehicle.lat.toFixed(5),
                lon: selectedVehicle.lon.toFixed(5),
              },
              selectedVehicle.callsign,
            )
          }
          onOpenLineTimetable={(fId, ln) =>
            handleOpenLineTimetable(fId, ln, undefined, {
              lat: selectedVehicle.lat,
              lon: selectedVehicle.lon,
              autoNearestStop: true,
            })
          }
          onClose={() => handleSelectVehicle(null)}
        />
      )}

      {selectedAirportCode && !selectedVehicle && !selectedStop && (
        <AirportBoardCard
          airportCode={selectedAirportCode}
          board={airportBoard}
          loading={airportBoardLoading}
          onSelectFlight={(vehicleId) => handleSelectVehicle(vehicleId, { flyTo: true })}
          isFavorite={isFavorite(`airport:${selectedAirportCode}`)}
          onToggleFavorite={() => {
            const ap = airportBoard?.airport;
            toggleFavorite({
              id: `airport:${selectedAirportCode}`,
              kind: 'airport',
              title: ap?.name || `Aeroporto ${selectedAirportCode}`,
              subtitle: ap?.city || selectedAirportCode,
              lat: ap?.lat ?? viewportCenter.lat,
              lon: ap?.lon ?? viewportCenter.lon,
              airportCode: selectedAirportCode,
            });
          }}
          onPlanFrom={() => {
            const ap = airportBoard?.airport;
            handlePlanFromPoint({
              lat: ap?.lat ?? viewportCenter.lat,
              lon: ap?.lon ?? viewportCenter.lon,
              name: ap?.name || `Aeroporto ${selectedAirportCode}`,
            });
          }}
          onPlanTo={() => {
            const ap = airportBoard?.airport;
            handlePlanToPoint({
              lat: ap?.lat ?? viewportCenter.lat,
              lon: ap?.lon ?? viewportCenter.lon,
              name: ap?.name || `Aeroporto ${selectedAirportCode}`,
            });
          }}
          onShare={() => {
            const ap = airportBoard?.airport;
            copyShareLink(
              {
                airport: selectedAirportCode,
                ...(ap ? { lat: ap.lat.toFixed(5), lon: ap.lon.toFixed(5) } : {}),
              },
              ap?.name || selectedAirportCode,
            );
          }}
          onClose={() => handleSelectAirport(null)}
        />
      )}

      {plannerOpen && !selectedVehicle && !selectedAirportCode && (
        <TripPlannerPanel
          from={planFrom}
          to={planTo}
          onChangeFrom={(pt) => {
            setPlanFrom(pt);
            if (!pt) {
              setPlanData(null);
              setSelectedPlanOptionId(null);
            }
          }}
          onChangeTo={(pt) => {
            setPlanTo(pt);
            if (!pt) {
              setPlanData(null);
              setSelectedPlanOptionId(null);
            }
          }}
          mapPickTarget={mapPickTarget}
          onRequestMapPick={(target) => {
            setMapPickTarget((prev) => (prev === target ? null : target));
          }}
          planData={planData}
          loading={planLoading}
          selectedOptionId={selectedPlanOptionId}
          restoreDetailOptionId={restoredDetailOptionId}
          onSelectOption={handleSelectPlanOption}
          onRunPlan={(f, t, timing) => {
            setPlanFrom(f);
            setPlanTo(t);
            void executePlan(f, t, {
              ...(timing.mode === 'arrive_by'
                ? { arriveByMs: timing.targetMs }
                : { departureMs: timing.targetMs }),
              sort: timing.sort,
              mode: timing.modeFilter,
              silent: timing.silent,
              preserveSelection: timing.silent,
              saveHistory: !timing.silent,
            });
          }}
          onInspectLegVehicle={(leg: TripLeg) => {
            const targetId =
              leg.vehicleId ||
              (leg.source && leg.tripId ? `trip:${leg.source}:${leg.tripId}` : null);
            if (!targetId) {
              showToast('Mezzo live non ancora associato a questa corsa');
              return;
            }
            handleSelectVehicle(targetId, {
              flyTo: true,
              fromTrip: { optionId: selectedPlanOptionId ?? '' },
              tripFallback: {
                feedId: leg.source,
                tripId: leg.tripId,
                line: leg.line,
                destination: leg.headsign || leg.toName,
                scheduledTimeMs: leg.scheduledDepartureMs,
                realTimeMs: leg.departureMs,
                delaySec: leg.delaySec,
                platformLabel: leg.platformLabel,
              },
            });
          }}
          onLoadMorePlan={loadMorePlanOptions}
          homePlace={homePlace}
          workPlace={workPlace}
          onSetHomePlace={(pt) => {
            setHomePlace(pt);
            if (pt) showToast(`Casa impostata su: ${pt.name || 'posizione'}`);
          }}
          onSetWorkPlace={(pt) => {
            setWorkPlace(pt);
            if (pt) showToast(`Lavoro impostato su: ${pt.name || 'posizione'}`);
          }}
          recentTrips={recentTrips}
          onAddReminder={(rem) => {
            addReminder(rem);
            showToast(`Promemoria attivo: ${rem.line} da ${rem.stopName} (${rem.notifyBeforeMin} min prima)`);
          }}
          onSelectParking={(parking) => {
            setShowParkings(true);
            handleSelectParkingFromSearch(parking);
          }}
          initialTimingMode={planTimingState.mode}
          initialCustomDate={planTimingState.date}
          initialCustomTime={planTimingState.time}
          initialModeFilter={planModeFilter}
          initialSortBy={planSortBy}
          onTimingChange={setPlanTimingState}
          onFilterSortChange={({ modeFilter: mf, sortBy: sb }) => {
            setPlanModeFilter(mf);
            setPlanSortBy(sb);
          }}
          onShareTrip={(timing) => {
            if (!planFrom || !planTo) return;
            const sharePath = buildMapUrl({
              from: planFrom,
              to: planTo,
              timingMode: timing.mode,
              targetDate: timing.date,
              targetTime: timing.time,
              modeFilter: planModeFilter,
              sortBy: planSortBy,
            });
            const fullUrl = `${window.location.origin}${sharePath}`;
            navigator.clipboard?.writeText(fullUrl).catch(() => {
              // ignore clipboard denial in non-HTTPS contexts
            });
            window.history.replaceState({}, '', sharePath);
            showToast(`Link copiato: ${planFrom.name || 'A'} → ${planTo.name || 'B'}`);
          }}
          viewportCenter={viewportCenter}
          onClose={handleClosePlanner}
        />
      )}

      {nearbyOpen && !plannerOpen && !timetableOpen && !selectedVehicle && !selectedAirportCode && (
        <NearbyHubPanel
          center={viewportCenter}
          onSelectStop={(st) => handleSelectStopFromSearch(st)}
          onSelectFuel={(station) => {
            setShowFuel(true);
            handleSelectFuelFromSearch(station);
          }}
          onSelectParking={(parking) => {
            setShowParkings(true);
            handleSelectParkingFromSearch(parking);
          }}
          onSelectMicromobility={(item) => handleSelectMicromobilityFromSearch(item)}
          onSelectAirport={(ap) => handleSelectAirportFromSearch(ap)}
          onPlanTo={handlePlanToPoint}
          onClose={() => setNearbyOpen(false)}
        />
      )}

      {timetableOpen && !plannerOpen && !nearbyOpen && !selectedVehicle && !selectedAirportCode && (
        <LineTimetablePanel
          target={timetableTarget}
          viewportCenter={viewportCenter}
          onSelectTarget={setTimetableTarget}
          onHighlightShape={(shape, fit) => {
            if (shape.length >= 2) {
              setHighlightedLineShape(shape);
              if (fit) {
                setFitBoundsTarget({ points: shape, nonce: Date.now() });
              }
            }
          }}
          onLineMapFocusChange={setLineMapFocus}
          onSelectStop={(stop) => handleSelectStop(stop)}
          onSelectVehicle={(vehicleId, fallback) => {
            setTimetableOpen(false);
            setLineMapFocus(null);
            handleSelectVehicle(vehicleId, {
              flyTo: Boolean(vehicleId && !vehicleId.startsWith('trip:')),
              tripFallback: fallback,
            });
          }}
          onAddReminder={(rem) => {
            addReminder(rem);
            showToast(
              `Avviso attivo: ${rem.line} a ${rem.stopName} (${rem.notifyBeforeMin} min prima)`,
            );
          }}
          onClose={() => {
            setTimetableOpen(false);
            setLineMapFocus(null);
            setSelectedStopLine(null);
            setHighlightedLineShape(null);
          }}
        />
      )}

      {selectedStop && (
        <StopArrivalsCard
          stop={selectedStop}
          data={stopArrivals}
          loading={stopArrivalsLoading}
          selectedLine={selectedStopLine}
          onSelectLine={handleSelectStopLine}
          onSelectStop={handleSelectStop}
          onSelectVehicle={(vehicleId, fallback) => {
            handleSelectVehicle(vehicleId, {
              flyTo: Boolean(vehicleId && !vehicleId.startsWith('trip:')),
              tripFallback: fallback,
              fromStop: selectedStop,
            });
          }}
          isFavorite={isFavorite(`stop:${selectedStop.feedId ?? ''}:${selectedStop.stopId}`)}
          onToggleFavorite={() =>
            toggleFavorite({
              id: `stop:${selectedStop.feedId ?? ''}:${selectedStop.stopId}`,
              kind: 'stop',
              title: stopArrivals?.stopName || selectedStop.stopName,
              subtitle: selectedStop.feedId,
              lat: stopArrivals?.lat ?? selectedStop.lat ?? viewportCenter.lat,
              lon: stopArrivals?.lon ?? selectedStop.lon ?? viewportCenter.lon,
              feedId: selectedStop.feedId,
              stopId: selectedStop.stopId,
              stopCode: selectedStop.stopCode,
            })
          }
          onPlanFrom={() =>
            handlePlanFromPoint({
              lat: stopArrivals?.lat ?? selectedStop.lat ?? viewportCenter.lat,
              lon: stopArrivals?.lon ?? selectedStop.lon ?? viewportCenter.lon,
              name: stopArrivals?.stopName || selectedStop.stopName,
              stopId: selectedStop.stopId,
              feedId: selectedStop.feedId,
            })
          }
          onPlanTo={() =>
            handlePlanToPoint({
              lat: stopArrivals?.lat ?? selectedStop.lat ?? viewportCenter.lat,
              lon: stopArrivals?.lon ?? selectedStop.lon ?? viewportCenter.lon,
              name: stopArrivals?.stopName || selectedStop.stopName,
              stopId: selectedStop.stopId,
              feedId: selectedStop.feedId,
            })
          }
          onShare={() => {
            const latVal = stopArrivals?.lat ?? selectedStop.lat;
            const lonVal = stopArrivals?.lon ?? selectedStop.lon;
            copyShareLink(
              {
                stop: selectedStop.stopId,
                name: stopArrivals?.stopName || selectedStop.stopName,
                ...(selectedStop.feedId ? { feed: selectedStop.feedId } : {}),
                ...(latVal !== undefined ? { lat: latVal.toFixed(5) } : {}),
                ...(lonVal !== undefined ? { lon: lonVal.toFixed(5) } : {}),
              },
              stopArrivals?.stopName || selectedStop.stopName,
            );
          }}
          onAddReminder={(line, stopName, targetTimeMs) => {
            addReminder({
              id: `stop-rem-${line}-${stopName}-${targetTimeMs}`,
              line,
              destination: stopName,
              stopName,
              targetMs: targetTimeMs,
              notifyBeforeMin: 3,
            });
            showToast(`Avviso impostato: ${line} a ${stopName} (3 min prima)`);
          }}
          onOpenLineTimetable={(fId, ln) =>
            handleOpenLineTimetable(fId, ln, undefined, {
              stopId: selectedStop.stopId,
              stopName: stopArrivals?.stopName || selectedStop.stopName,
              lat: stopArrivals?.lat ?? selectedStop.lat,
              lon: stopArrivals?.lon ?? selectedStop.lon,
            })
          }
          onClose={() => handleSelectStop(null)}
        />
      )}

      {selectedFuelStation && (
        <FuelStationCard
          station={selectedFuelStation}
          extractedAt={fuelExtractedAt}
          isFavorite={isFavorite(`fuel:${selectedFuelStation.id}`)}
          onToggleFavorite={() =>
            toggleFavorite({
              id: `fuel:${selectedFuelStation.id}`,
              kind: 'fuel',
              title: `${selectedFuelStation.brand} · ${selectedFuelStation.name || selectedFuelStation.city}`,
              subtitle: selectedFuelStation.city || selectedFuelStation.address,
              lat: selectedFuelStation.lat,
              lon: selectedFuelStation.lon,
            })
          }
          onPlanFrom={() =>
            handlePlanFromPoint({
              lat: selectedFuelStation.lat,
              lon: selectedFuelStation.lon,
              name: `${selectedFuelStation.brand} ${selectedFuelStation.city}`,
            })
          }
          onPlanTo={() =>
            handlePlanToPoint({
              lat: selectedFuelStation.lat,
              lon: selectedFuelStation.lon,
              name: `${selectedFuelStation.brand} ${selectedFuelStation.city}`,
            })
          }
          onClose={() => setSelectedFuelStation(null)}
        />
      )}

      {selectedWebcam && (
        <WebcamCard
          webcam={selectedWebcam}
          onUpdateWebcam={handleUpdateWebcam}
          onClose={() => setSelectedWebcam(null)}
        />
      )}

      {selectedParking && (
        <ParkingCard
          parking={selectedParking}
          onUpdateParking={handleUpdateParking}
          isFavorite={isFavorite(`parking:${selectedParking.id}`)}
          onToggleFavorite={() =>
            toggleFavorite({
              id: `parking:${selectedParking.id}`,
              kind: 'parking',
              title: selectedParking.name,
              subtitle: selectedParking.city,
              lat: selectedParking.lat,
              lon: selectedParking.lon,
            })
          }
          onPlanFrom={() =>
            handlePlanFromPoint({
              lat: selectedParking.lat,
              lon: selectedParking.lon,
              name: `${selectedParking.name} (${selectedParking.city})`,
            })
          }
          onPlanTo={() =>
            handlePlanToPoint({
              lat: selectedParking.lat,
              lon: selectedParking.lon,
              name: `${selectedParking.name} (${selectedParking.city})`,
            })
          }
          onClose={() => setSelectedParking(null)}
        />
      )}

      {selectedMicromobility && (
        <MicromobilityCard
          item={selectedMicromobility}
          onPlanFrom={() =>
            handlePlanFromPoint({
              lat: selectedMicromobility.lat,
              lon: selectedMicromobility.lon,
              name: `${selectedMicromobility.operator} (${selectedMicromobility.city})`,
            })
          }
          onPlanTo={() =>
            handlePlanToPoint({
              lat: selectedMicromobility.lat,
              lon: selectedMicromobility.lon,
              name: `${selectedMicromobility.operator} (${selectedMicromobility.city})`,
            })
          }
          onClose={() => setSelectedMicromobility(null)}
        />
      )}

      {selectedEverydayPoi && (
        <EverydayPoiCard
          poi={selectedEverydayPoi}
          onPlanTo={(poi) =>
            handlePlanToPoint({
              lat: poi.lat,
              lon: poi.lon,
              name: poi.title,
            })
          }
          onClose={() => setSelectedEverydayPoi(null)}
        />
      )}

      {selectedPlace && (
        <PlaceDetailCard
          place={selectedPlace}
          resolving={resolvingPlace}
          isFavorite={isFavorite(`place:${selectedPlace.id}`)}
          onToggleFavorite={() =>
            toggleFavorite({
              id: `place:${selectedPlace.id}`,
              kind: 'place',
              title: selectedPlace.name,
              subtitle: selectedPlace.subtitle,
              lat: selectedPlace.lat,
              lon: selectedPlace.lon,
            })
          }
          onPlanFrom={() =>
            handlePlanFromPoint({
              lat: selectedPlace.lat,
              lon: selectedPlace.lon,
              name: selectedPlace.name,
            })
          }
          onPlanTo={() =>
            handlePlanToPoint({
              lat: selectedPlace.lat,
              lon: selectedPlace.lon,
              name: selectedPlace.name,
            })
          }
          onShare={() =>
            copyShareLink(
              {
                placeLat: selectedPlace.lat.toFixed(5),
                placeLon: selectedPlace.lon.toFixed(5),
                placeName: selectedPlace.name,
                ...(selectedPlace.subtitle ? { placeSub: selectedPlace.subtitle } : {}),
              },
              selectedPlace.name,
            )
          }
          onSelectStop={(stop) => handleSelectStop(stop)}
          onClose={() => setSelectedPlace(null)}
        />
      )}
    </main>
  );
}
