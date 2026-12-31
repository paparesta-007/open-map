import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BackHandler, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import * as Location from 'expo-location';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { X } from 'lucide-react-native';
import {
  ALL_VEHICLE_TYPES,
  CATEGORY_THEMES,
  resolveMetroLineVisual,
  resolveOperatorLogo,
  resolveRoadmapColor,
  resolveTripLegVisual,
  splitRouteAtVehicle,
  type BoundingBox,
  type FavoriteItem,
  type LineMapFocus,
  type LineSearchResult,
  type MapStopPin,
  type PlaceSearchResult,
  type RegionPreset,
  type StopLineShape,
  type StopSelection,
  type TimetableTarget,
  type TripOption,
  type TripPlannerPoint,
  type VehicleRecord,
  type VehicleType,
} from '@livetracking/shared';
import { apiClient } from '../api';
import { useAppActive } from '../hooks/useAppActive';
import { useLiveStream, type MobileOverlaysState } from '../hooks/useLiveStream';
import { useUserPreferences } from '../hooks/useUserPreferences';
import {
  MapLibreWebView,
  type MapLibreHandle,
  type MapLibreRegionEvent,
  type MapPolylineData,
  type MapSelectedPlaceData,
  type MapVehiclePinData,
  type MobileMapStyle,
} from './MapLibreWebView';
import {
  NearbyHubSheet,
  PoiDetailSheet,
  type SelectedMobilePoi,
} from './PlannerTimetableSheet';
import { OrariScreen } from './OrariScreen';
import { ItineraryScreen } from './ItineraryScreen';
import {
  StopArrivalsSheet,
  type ScheduledTripSelection,
} from './StopArrivalsSheet';
import { TopSearchHud } from './TopSearchHud';
import { BottomTabBar, type MobileNavTab } from './BottomTabBar';
import { HomeWelcomeScreen, type RfiStationShortcut } from './HomeWelcomeScreen';
import {
  BlurTargetView,
  LiquidGlassBackdrop,
  LiquidGlassBlurTargetProvider,
} from './LiquidGlassSurface';
import { StationMonitorScreen } from './StationMonitorScreen';
import { FuelPricesScreen } from './FuelPricesScreen';
import { VehicleDetailSheet } from './VehicleDetailSheet';
import { LIQUID_COLORS, liquidStyles } from '../theme/liquidGlass';
import { usePlatformTheme } from '../theme/PlatformThemeContext';
import type { AirportPin, FuelStationRecord, MicromobilityRecord, ParkingRecord } from '@livetracking/shared';

const INITIAL_CENTER = { lat: 45.0703, lon: 7.6869 };
const INITIAL_ZOOM = 12.6;
const INITIAL_BOUNDS: BoundingBox = {
  minLat: 45.03,
  maxLat: 45.11,
  minLon: 7.64,
  maxLon: 7.73,
};

function deltaToZoom(delta: number): number {
  return Math.max(3, Math.min(18, Math.log2(360 / Math.max(0.002, delta))));
}

function zoomAndLatToAltitudeM(zoom: number, lat: number): number {
  const latDelta = 360 / Math.pow(2, Math.max(2, zoom));
  const cosLat = Math.max(0.25, Math.cos((lat * Math.PI) / 180));
  return Math.max(300, Math.round(latDelta * 111_000 * 1.45 * cosLat));
}

const EMPTY_STOPS: MapStopPin[] = [];

function blendHex(fg: string, bg: string, alpha: number): string {
  const parse = (s: string): [number, number, number] => {
    const clean = s.trim();
    if (clean.startsWith('#')) {
      const h = clean.length === 4
        ? `${clean[1]}${clean[1]}${clean[2]}${clean[2]}${clean[3]}${clean[3]}`
        : clean.slice(1, 7);
      const n = parseInt(h, 16);
      if (!Number.isNaN(n)) return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    }
    const m = clean.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i);
    if (m) return [Number(m[1]), Number(m[2]), Number(m[3])];
    return [242, 242, 247];
  };
  const [fr, fgG, fb] = parse(fg);
  const [br, bgG, bb] = parse(bg);
  const a = Math.max(0, Math.min(1, alpha));
  const r = Math.round(fr * a + br * (1 - a));
  const g = Math.round(fgG * a + bgG * (1 - a));
  const b = Math.round(fb * a + bb * (1 - a));
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
}

export function LiveMapScreen() {
  const insets = useSafeAreaInsets();
  const { mapThemed, palette } = usePlatformTheme();
  const appActive = useAppActive();
  const mapRef = useRef<MapLibreHandle | null>(null);
  const lastUserLocRef = useRef<{ lat: number; lon: number } | null>(null);
  const [gpsActive, setGpsActive] = useState(false);

  const {
    favorites,
    homePlace,
    workPlace,
    recentTrips,
    reminders,
    trackingMode,
    recentSearches,
    isFavorite,
    toggleFavorite,
    setHomePlace,
    setWorkPlace,
    pushRecentSearch,
    pushRecentTrip,
    toggleReminder,
    setTrackingMode,
  } = useUserPreferences();

  const [viewport, setViewport] = useState<MapLibreRegionEvent>({
    center: INITIAL_CENTER,
    bounds: INITIAL_BOUNDS,
    zoom: INITIAL_ZOOM,
  });
  const [mapStyle, setMapStyle] = useState<MobileMapStyle>('normal');
  const [enabledTypes, setEnabledTypes] = useState<Set<VehicleType>>(
    () => new Set<VehicleType>(['metro', 'bus', 'tram', 'train']),
  );
  const [overlays, setOverlays] = useState<MobileOverlaysState>({
    airports: false,
    parking: false,
    fuel: false,
    micromobility: false,
    webcams: false,
    ev: false,
    air: false,
    traffic: false,
    locker: false,
    alerts: false,
    essentials: false,
  });

  const [activeTab, setActiveTab] = useState<MobileNavTab>('home');
  const [hasOpenedMap, setHasOpenedMap] = useState(false);
  const [fuelPageOpen, setFuelPageOpen] = useState(false);
  const [initialStation, setInitialStation] = useState<RfiStationShortcut | null>(null);
  const pendingFlyToRef = useRef<{ lat: number; lon: number; delta: number } | null>(null);
  const [mapOptionsOpen, setMapOptionsOpen] = useState(false);
  const blurTargetRef = useRef<React.ComponentRef<typeof View> | null>(null);
  const [blurTargetVersion, setBlurTargetVersion] = useState(0);
  const handleBlurTargetRef = useCallback((node: React.ComponentRef<typeof View> | null) => {
    const hadNode = blurTargetRef.current !== null;
    blurTargetRef.current = node;
    if (node && !hadNode) {
      setBlurTargetVersion((v) => v + 1);
    }
  }, []);
  const [locatingUser, setLocatingUser] = useState(false);
  const [selectedVehicleId, setSelectedVehicleId] = useState<string | null>(null);
  const [selectedTripFallback, setSelectedTripFallback] =
    useState<ScheduledTripSelection | null>(null);
  const [selectedStop, setSelectedStop] = useState<StopSelection | null>(null);
  const [stopMapState, setStopMapState] = useState<{
    lineShapes: StopLineShape[];
    selectedLine: string | null;
    servingVehicleIds: string[];
  } | null>(null);
  const [sourceStop, setSourceStop] = useState<StopSelection | null>(null);
  const [selectedPoi, setSelectedPoi] = useState<SelectedMobilePoi | null>(null);

  const [tripFrom, setTripFrom] = useState<TripPlannerPoint | null>(null);
  const [tripTo, setTripTo] = useState<TripPlannerPoint | null>(null);
  const [activeTripOption, setActiveTripOption] = useState<TripOption | null>(null);
  const [mapPickTarget, setMapPickTarget] = useState<'from' | 'to' | null>(null);

  const [timetableTarget, setTimetableTarget] = useState<TimetableTarget | null>(null);
  const [lineFocus, setLineFocus] = useState<LineMapFocus | null>(null);

  type CachedPinMeta = {
    metaKey: string;
    label: string;
    bg: string;
    fg: string;
    isPriority: boolean;
    operatorKey?: string;
    operatorShort?: string;
    ringColor?: string;
  };
  const vehicleMetaCacheRef = useRef<Map<string, CachedPinMeta>>(new Map());

  const altitudeM = useMemo(
    () => zoomAndLatToAltitudeM(viewport.zoom, viewport.center.lat),
    [viewport.zoom, viewport.center.lat],
  );

  const {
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
    connected,
    reconnecting,
  } = useLiveStream({
    bounds: viewport.bounds,
    altitudeM,
    zoom: viewport.zoom,
    enabledTypes,
    trackingMode,
    selectedVehicleId,
    selectedTripFallback,
    lineFocus,
    isolateSelectedVehicle: false,
    overlays,
    paused: activeTab !== 'map',
    appActive,
  });

  const viewportCenterRef = useRef(viewport.center);
  viewportCenterRef.current = viewport.center;
  const tripFromRef = useRef(tripFrom);
  tripFromRef.current = tripFrom;
  const selectedVehicleRef = useRef(selectedVehicle);
  selectedVehicleRef.current = selectedVehicle;
  const selectedStopRef = useRef(selectedStop);
  selectedStopRef.current = selectedStop;
  const sourceStopRef = useRef(sourceStop);
  sourceStopRef.current = sourceStop;

  const clearSheets = useCallback(() => {
    setSelectedVehicleId(null);
    setSelectedTripFallback(null);
    setSelectedStop(null);
    setStopMapState(null);
    setSourceStop(null);
    setSelectedPoi(null);
  }, []);

  const openTab = useCallback(
    (tab: MobileNavTab) => {
      if (tab === 'map' && activeTab === 'map') {
        setMapOptionsOpen((prev) => !prev);
        return;
      }
      setMapOptionsOpen(false);
      if (tab === 'map') {
        setHasOpenedMap(true);
      }
      if (tab !== 'map') {
        clearSheets();
      }
      setActiveTab(tab);
    },
    [activeTab, clearSheets],
  );

  const totalActiveLayers = useMemo(() => {
    let count = enabledTypes.size;
    if (overlays.parking) count += 1;
    if (overlays.micromobility) count += 1;
    if (overlays.fuel) count += 1;
    if (overlays.webcams) count += 1;
    if (overlays.ev) count += 1;
    if (overlays.air) count += 1;
    if (overlays.traffic) count += 1;
    if (overlays.locker) count += 1;
    if (overlays.alerts) count += 1;
    if (overlays.essentials) count += 1;
    return count;
  }, [enabledTypes.size, overlays]);

  const animateTo = useCallback((lat: number, lon: number, delta = 0.035) => {
    if (mapRef.current) {
      mapRef.current.flyTo(lat, lon, deltaToZoom(delta));
    } else {
      pendingFlyToRef.current = { lat, lon, delta };
    }
  }, []);

  useEffect(() => {
    if (!hasOpenedMap) return;
    const pending = pendingFlyToRef.current;
    if (!pending) return;
    const timer = setTimeout(() => {
      if (mapRef.current && pendingFlyToRef.current) {
        const p = pendingFlyToRef.current;
        pendingFlyToRef.current = null;
        mapRef.current.flyTo(p.lat, p.lon, deltaToZoom(p.delta));
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [hasOpenedMap]);

  // Auto-enable continuous GPS watch if foreground permission is already granted
  useEffect(() => {
    let cancelled = false;
    void Location.getForegroundPermissionsAsync()
      .then(({ status }) => {
        if (!cancelled && status === 'granted') {
          setGpsActive(true);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  // Continuously update user blue dot while map is active and app is in foreground
  useEffect(() => {
    if (!hasOpenedMap || !appActive || !gpsActive) return;
    let cancelled = false;
    let subscription: Location.LocationSubscription | null = null;

    void Location.watchPositionAsync(
      {
        accuracy: Location.Accuracy.Balanced,
        timeInterval: 3000,
        distanceInterval: 5,
      },
      (pos) => {
        if (cancelled) return;
        const { latitude, longitude } = pos.coords;
        if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return;
        lastUserLocRef.current = { lat: latitude, lon: longitude };
        mapRef.current?.setUserLocation(latitude, longitude);
      },
    )
      .then((sub) => {
        if (cancelled) {
          sub.remove();
        } else {
          subscription = sub;
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
      subscription?.remove();
      subscription = null;
    };
  }, [hasOpenedMap, appActive, gpsActive]);

  const handleMapReady = useCallback(() => {
    const loc = lastUserLocRef.current;
    if (loc) {
      mapRef.current?.setUserLocation(loc.lat, loc.lon);
    }
  }, []);

  const handleLocateMe = useCallback(async (): Promise<TripPlannerPoint | null> => {
    setLocatingUser(true);
    try {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== 'granted') return null;
      setGpsActive(true);

      const cached = lastUserLocRef.current;
      if (cached) {
        mapRef.current?.setUserLocation(cached.lat, cached.lon);
        animateTo(cached.lat, cached.lon, 0.025);
      }

      const pos = await Location.getCurrentPositionAsync({
        accuracy: Location.Accuracy.Balanced,
      });
      const { latitude, longitude } = pos.coords;
      lastUserLocRef.current = { lat: latitude, lon: longitude };
      mapRef.current?.setUserLocation(latitude, longitude);
      animateTo(latitude, longitude, 0.025);
      return {
        lat: latitude,
        lon: longitude,
        name: 'La mia posizione GPS',
      };
    } catch {
      return lastUserLocRef.current
        ? {
            lat: lastUserLocRef.current.lat,
            lon: lastUserLocRef.current.lon,
            name: 'La mia posizione GPS',
          }
        : null;
    } finally {
      setLocatingUser(false);
    }
  }, [animateTo]);

  // Android hardware Back button handling
  useEffect(() => {
    if (Platform.OS !== 'android' || fuelPageOpen) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (mapOptionsOpen) {
        setMapOptionsOpen(false);
        return true;
      }
      if (mapPickTarget) {
        setMapPickTarget(null);
        setActiveTab('routes');
        return true;
      }
      if (selectedVehicleId || selectedTripFallback || selectedStop || selectedPoi) {
        clearSheets();
        return true;
      }
      if (activeTab !== 'home') {
        setActiveTab('home');
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [
    activeTab,
    clearSheets,
    fuelPageOpen,
    mapOptionsOpen,
    mapPickTarget,
    selectedPoi,
    selectedStop,
    selectedTripFallback,
    selectedVehicleId,
  ]);

  const splitActiveShape = useMemo(() => {
    if (
      !selectedVehicle ||
      !selectedRoute?.shape ||
      selectedRoute.shape.length < 2 ||
      (selectedRoute.vehicleId && selectedRoute.vehicleId !== selectedVehicle.id)
    ) {
      return null;
    }
    return splitRouteAtVehicle(
      selectedRoute.shape,
      selectedVehicle.lat,
      selectedVehicle.lon,
    );
  }, [selectedRoute?.shape, selectedVehicle]);

  const activeRouteColor = useMemo(() => {
    if (!selectedVehicle) return '#007AFF';
    return resolveRoadmapColor({
      line: selectedVehicle.meta?.routeId || selectedVehicle.callsign,
      callsign: selectedVehicle.callsign,
      vehicleType: selectedVehicle.type,
      operator: selectedVehicle.meta?.operator,
      source: selectedVehicle.meta?.source,
      city: selectedVehicle.meta?.city,
      lat: selectedVehicle.lat,
      lon: selectedVehicle.lon,
    }).hex;
  }, [selectedVehicle]);

  const vehiclePins = useMemo<MapVehiclePinData[]>(() => {
    const cache = vehicleMetaCacheRef.current;
    return vehicles.map((v) => {
      const line = v.meta?.routeId || v.callsign || '';
      const metaKey = `${v.type}|${line}|${v.meta?.operator || ''}|${v.meta?.source || ''}|${v.meta?.city || ''}`;
      let cached = cache.get(v.id);
      if (!cached || cached.metaKey !== metaKey) {
        const metro = resolveMetroLineVisual({
          line,
          vehicleType: v.type,
          operator: v.meta?.operator,
          source: v.meta?.source,
          city: v.meta?.city,
          lat: v.lat,
          lon: v.lon,
        });
        const theme = CATEGORY_THEMES[v.type] ?? CATEGORY_THEMES.bus;
        const roadColor = resolveRoadmapColor({
          line,
          callsign: v.callsign,
          vehicleType: v.type,
          operator: v.meta?.operator,
          source: v.meta?.source,
          city: v.meta?.city,
          lat: v.lat,
          lon: v.lon,
        });
        const opLogo = resolveOperatorLogo({
          vehicleType: v.type,
          operator: v.meta?.operator,
          callsign: v.callsign,
          line,
          source: v.meta?.source,
        });
        const isOperatorMedallion = Boolean(
          opLogo && (v.type === 'train' || opLogo.key === 'flixbus' || opLogo.isRailOrCoach),
        );
        const bg = metro?.hex ?? roadColor.hex ?? theme.hex;
        const fg = metro?.fgHex ?? roadColor.fgHex ?? '#FFFFFF';
        const label =
          metro?.code ??
          (line.length > 5 ? line.slice(0, 5) : line || theme.label.slice(0, 3));
        cached = {
          metaKey,
          label,
          bg,
          fg,
          isPriority: v.type === 'aircraft' || v.type === 'train',
          operatorKey: isOperatorMedallion ? opLogo!.key : undefined,
          operatorShort: isOperatorMedallion ? opLogo!.shortCode : undefined,
          ringColor: isOperatorMedallion ? opLogo!.ringColor : undefined,
        };
        if (cache.size > 1200) cache.clear();
        cache.set(v.id, cached);
      }
      return {
        id: v.id,
        lat: v.lat,
        lon: v.lon,
        heading: v.heading,
        speed: v.speed,
        label: cached.label,
        bg: cached.bg,
        fg: cached.fg,
        isSelected: selectedVehicleId === v.id,
        isPriority: cached.isPriority,
        vehicleType: v.type,
        operatorKey: cached.operatorKey,
        operatorShort: cached.operatorShort,
        ringColor: cached.ringColor,
      };
    });
  }, [selectedVehicleId, vehicles]);

  const polylines = useMemo<MapPolylineData[]>(() => {
    const out: MapPolylineData[] = [];
    if (splitActiveShape?.passed && splitActiveShape.passed.length > 1) {
      out.push({
        coordinates: splitActiveShape.passed,
        color: '#64748B',
        width: 4,
        dashed: true,
      });
    }
    if (splitActiveShape?.remaining && splitActiveShape.remaining.length > 1) {
      out.push({
        coordinates: splitActiveShape.remaining,
        color: activeRouteColor,
        width: 5,
      });
    }
    for (const sh of lineFocus?.shapes ?? []) {
      if (sh.shape.length < 2) continue;
      out.push({
        coordinates: sh.shape,
        color: resolveRoadmapColor({
          line: sh.line,
          vehicleType: sh.vehicleType,
          operator: sh.operator,
          feedId: sh.feedId,
        }).hex,
        width: 4,
      });
    }
    if (selectedStop && stopMapState?.lineShapes?.length) {
      const selLine = stopMapState.selectedLine?.trim() || null;
      const selNorm = selLine ? selLine.replace(/U$/i, '').toLowerCase() : null;
      const stopShapes = selNorm
        ? stopMapState.lineShapes.filter(
            (sh) =>
              Array.isArray(sh.shape) &&
              sh.shape.length >= 2 &&
              (sh.line.trim().toLowerCase() === selLine!.toLowerCase() ||
                sh.line.trim().replace(/U$/i, '').toLowerCase() === selNorm),
          )
        : stopMapState.lineShapes
            .filter((sh) => Array.isArray(sh.shape) && sh.shape.length >= 2)
            .slice(0, 6);
      for (const sh of stopShapes) {
        out.push({
          coordinates: sh.shape,
          color: resolveRoadmapColor({
            line: sh.line,
            vehicleType: sh.vehicleType,
            feedId: sh.feedId,
          }).hex,
          width: 4,
        });
      }
    }
    for (const leg of activeTripOption?.legs ?? []) {
      const coords: Array<[number, number]> =
        leg.shape && leg.shape.length >= 2
          ? leg.shape
          : Number.isFinite(leg.fromLat) &&
              Number.isFinite(leg.fromLon) &&
              Number.isFinite(leg.toLat) &&
              Number.isFinite(leg.toLon)
            ? [
                [leg.fromLat, leg.fromLon],
                [leg.toLat, leg.toLon],
              ]
            : [];
      if (coords.length < 2) continue;
      const vis = resolveTripLegVisual(leg);
      out.push({
        coordinates: coords,
        color: leg.mode === 'walk' ? '#475569' : vis.lineBg || '#0066CC',
        width: leg.mode === 'walk' ? 3 : 5,
        dashed: leg.mode === 'walk',
      });
    }
    return out;
  }, [activeRouteColor, activeTripOption?.legs, lineFocus?.shapes, selectedStop, splitActiveShape, stopMapState]);

  const handleSelectPoiFromMap = useCallback(
    (kind: string, id: string) => {
      clearSheets();
      if (kind === 'airport') {
        const item = airports.find((a) => (a.icao || a.iata) === id);
        if (item) setSelectedPoi({ kind: 'airport', item });
      } else if (kind === 'parking') {
        const item = parkings.find((p) => p.id === id);
        if (item) setSelectedPoi({ kind: 'parking', item });
      } else if (kind === 'fuel') {
        const item = fuelStations.find((f) => f.id === id);
        if (item) setSelectedPoi({ kind: 'fuel', item });
      } else if (kind === 'micromobility') {
        const item = micromobility.find((m) => m.id === id);
        if (item) setSelectedPoi({ kind: 'micromobility', item });
      } else if (kind === 'webcam') {
        const item = webcams.find((w) => w.id === id);
        if (item) setSelectedPoi({ kind: 'webcam', item });
      } else if (kind === 'everyday') {
        const item = (everyday?.items ?? []).find((ev) => ev.id === id);
        if (item) setSelectedPoi({ kind: 'everyday', item });
      }
    },
    [airports, clearSheets, everyday?.items, fuelStations, micromobility, parkings, webcams],
  );

  const visibleStops = useMemo(
    () => (viewport.zoom >= 11.2 ? stops : EMPTY_STOPS),
    [stops, viewport.zoom],
  );

  const handleSelectVehicleFromMap = useCallback(
    (id: string) => {
      clearSheets();
      setSelectedVehicleId(id);
    },
    [clearSheets],
  );

  const handleSelectStopFromMap = useCallback(
    (stop: StopSelection) => {
      clearSheets();
      setSelectedStop(stop);
    },
    [clearSheets],
  );

  const handleTapEmptyFromMap = useCallback(
    (coords?: { lat: number; lon: number }) => {
      if (mapPickTarget && coords) {
        const pickedTarget = mapPickTarget;
        setMapPickTarget(null);
        const fallbackName = `${coords.lat.toFixed(4)}, ${coords.lon.toFixed(4)}`;
        const initialPt: TripPlannerPoint = {
          lat: coords.lat,
          lon: coords.lon,
          name: fallbackName,
        };
        if (pickedTarget === 'from') setTripFrom(initialPt);
        else setTripTo(initialPt);
        setActiveTab('routes');
        void apiClient
          .reverseGeocode(coords.lat, coords.lon)
          .then((place) => {
            if (!place?.name) return;
            const resolved: TripPlannerPoint = {
              lat: coords.lat,
              lon: coords.lon,
              name: place.name,
            };
            if (pickedTarget === 'from') setTripFrom(resolved);
            else setTripTo(resolved);
          })
          .catch(() => {});
        return;
      }
      if (mapOptionsOpen) setMapOptionsOpen(false);
      if (selectedVehicleId || selectedTripFallback || selectedStop || selectedPoi) {
        clearSheets();
      }
    },
    [clearSheets, mapOptionsOpen, mapPickTarget, selectedPoi, selectedStop, selectedTripFallback, selectedVehicleId],
  );

  const selectedPlacePin = useMemo<MapSelectedPlaceData | null>(() => {
    if (selectedPoi?.kind === 'place') {
      return {
        lat: selectedPoi.item.lat,
        lon: selectedPoi.item.lon,
        name: selectedPoi.item.name,
      };
    }
    if (activeTripOption && tripTo) {
      return {
        lat: tripTo.lat,
        lon: tripTo.lon,
        name: tripTo.name || 'Destinazione',
      };
    }
    return null;
  }, [activeTripOption, selectedPoi, tripTo]);

  const handleSelectFavorite = useCallback(
    (fav: FavoriteItem) => {
      clearSheets();
      setHasOpenedMap(true);
      setActiveTab('map');
      if (fav.kind === 'stop' && fav.stopId) {
        setSelectedStop({
          stopId: fav.stopId,
          stopName: fav.title,
          stopCode: fav.stopCode,
          feedId: fav.feedId,
          lat: fav.lat,
          lon: fav.lon,
        });
        animateTo(fav.lat, fav.lon, 0.015);
      } else if (fav.kind === 'vehicle' && fav.vehicleId) {
        setSelectedVehicleId(fav.vehicleId);
        animateTo(fav.lat, fav.lon, 0.02);
      } else if (fav.kind === 'line' && fav.feedId && fav.line) {
        setTimetableTarget({
          feedId: fav.feedId,
          line: fav.line,
          lat: fav.lat,
          lon: fav.lon,
        });
        setActiveTab('timetables');
        animateTo(fav.lat, fav.lon, 0.045);
      } else {
        setSelectedPoi({
          kind: 'place',
          item: {
            id: fav.id,
            name: fav.title,
            subtitle: fav.subtitle,
            kind: 'point',
            lat: fav.lat,
            lon: fav.lon,
          },
        });
        animateTo(fav.lat, fav.lon, 0.02);
      }
    },
    [animateTo, clearSheets],
  );

  const handleShowOptionOnMap = useCallback((opt: TripOption) => {
    setActiveTripOption(opt);
    setHasOpenedMap(true);
    setActiveTab('map');
    const pts: Array<[number, number]> = [];
    for (const leg of opt.legs) {
      if (leg.shape && leg.shape.length > 0) {
        for (const pt of leg.shape) pts.push(pt);
      } else {
        pts.push([leg.fromLat, leg.fromLon], [leg.toLat, leg.toLon]);
      }
    }
    if (pts.length >= 2) {
      let minLat = Infinity,
        maxLat = -Infinity,
        minLon = Infinity,
        maxLon = -Infinity;
      for (const [lat, lon] of pts) {
        if (lat < minLat) minLat = lat;
        if (lat > maxLat) maxLat = lat;
        if (lon < minLon) minLon = lon;
        if (lon > maxLon) maxLon = lon;
      }
      setTimeout(() => {
        mapRef.current?.fitBounds(minLat, minLon, maxLat, maxLon);
      }, 80);
    }
  }, []);

  const handleShowLineOnMap = useCallback(() => {
    setHasOpenedMap(true);
    setActiveTab('map');
    const pts = (lineFocus?.shapes ?? []).flatMap((s) => s.shape);
    if (pts.length >= 2) {
      let minLat = Infinity,
        maxLat = -Infinity,
        minLon = Infinity,
        maxLon = -Infinity;
      for (const [lat, lon] of pts) {
        if (lat < minLat) minLat = lat;
        if (lat > maxLat) maxLat = lat;
        if (lon < minLon) minLon = lon;
        if (lon > maxLon) maxLon = lon;
      }
      setTimeout(() => {
        mapRef.current?.fitBounds(minLat, minLon, maxLat, maxLon);
      }, 80);
    }
  }, [lineFocus?.shapes]);

  const handleFitRoute = useCallback(() => {
    const pts: Array<[number, number]> =
      selectedRoute?.shape && selectedRoute.shape.length >= 2
        ? selectedRoute.shape
        : (selectedRoute?.allStops ?? [])
            .filter((s) => Number.isFinite(s.lat) && Number.isFinite(s.lon))
            .map((s) => [s.lat!, s.lon!]);
    if (pts.length >= 2) {
      let minLat = Infinity;
      let maxLat = -Infinity;
      let minLon = Infinity;
      let maxLon = -Infinity;
      for (const [lat, lon] of pts) {
        if (lat < minLat) minLat = lat;
        if (lat > maxLat) maxLat = lat;
        if (lon < minLon) minLon = lon;
        if (lon > maxLon) maxLon = lon;
      }
      mapRef.current?.fitBounds(minLat, minLon, maxLat, maxLon);
    } else if (selectedVehicle) {
      animateTo(selectedVehicle.lat, selectedVehicle.lon, 0.02);
    }
  }, [animateTo, selectedRoute, selectedVehicle]);

  const handleToggleType = useCallback((t: VehicleType) => {
    setEnabledTypes((prev) => {
      const next = new Set(prev);
      if (next.has(t)) next.delete(t);
      else next.add(t);
      return next;
    });
  }, []);

  const handleToggleOverlay = useCallback((key: keyof MobileOverlaysState) => {
    setOverlays((prev) => ({ ...prev, [key]: !prev[key] }));
  }, []);

  const handleToggleOptions = useCallback(() => {
    setMapOptionsOpen((v) => !v);
  }, []);

  const handleLocateMePress = useCallback(() => {
    void handleLocateMe();
  }, [handleLocateMe]);

  const handleSelectTrainResult = useCallback(
    (tripFallback: ScheduledTripSelection) => {
      clearSheets();
      setSelectedVehicleId(`trip:${tripFallback.feedId}:${tripFallback.tripId}`);
      setSelectedTripFallback(tripFallback);
    },
    [clearSheets],
  );

  const handleSelectRegion = useCallback(
    (r: RegionPreset) => {
      const delta = Math.max(0.02, Math.min(18, r.altitude / 150_000));
      animateTo(r.lat, r.lon, delta);
    },
    [animateTo],
  );

  const handleSelectVehicleResult = useCallback(
    (v: VehicleRecord) => {
      clearSheets();
      setSelectedVehicleId(v.id);
      animateTo(v.lat, v.lon, 0.025);
    },
    [animateTo, clearSheets],
  );

  const handleSelectStopResult = useCallback(
    (s: MapStopPin) => {
      clearSheets();
      setSelectedStop({
        stopId: s.stopId,
        stopName: s.stopName,
        stopCode: s.stopCode,
        feedId: s.feedId,
        lat: s.lat,
        lon: s.lon,
      });
      animateTo(s.lat, s.lon, 0.015);
    },
    [animateTo, clearSheets],
  );

  const handleSelectLineResult = useCallback(
    (l: LineSearchResult) => {
      clearSheets();
      setTimetableTarget({
        feedId: l.feedId,
        line: l.line,
        label: l.longName,
        lat: l.center?.lat ?? viewportCenterRef.current.lat,
        lon: l.center?.lon ?? viewportCenterRef.current.lon,
      });
      setActiveTab('timetables');
      if (l.center) animateTo(l.center.lat, l.center.lon, 0.045);
    },
    [animateTo, clearSheets],
  );

  const handleSelectPlaceResult = useCallback(
    (p: PlaceSearchResult) => {
      pushRecentSearch(p);
      clearSheets();
      setSelectedPoi({ kind: 'place', item: p });
      animateTo(p.lat, p.lon, 0.025);
    },
    [animateTo, clearSheets, pushRecentSearch],
  );

  const handleCloseSubTab = useCallback(() => {
    setHasOpenedMap(true);
    setActiveTab('map');
  }, []);

  const handleOpenStationFromHome = useCallback((station: RfiStationShortcut) => {
    setInitialStation(station);
    setActiveTab('stations');
  }, []);

  const handleClearInitialStation = useCallback(() => {
    setInitialStation(null);
  }, []);

  const handleOpenQuickRoute = useCallback((from: TripPlannerPoint, to: TripPlannerPoint) => {
    setTripFrom(from);
    setTripTo(to);
    setActiveTab('routes');
  }, []);

  const handlePlanToPlace = useCallback((p: PlaceSearchResult) => {
    setTripFrom(null);
    setTripTo({ lat: p.lat, lon: p.lon, name: p.name });
    setActiveTab('routes');
  }, []);

  const handleTrackRfiTrainOnMap = useCallback(
    (vehicleId: string, lat?: number, lon?: number) => {
      clearSheets();
      setHasOpenedMap(true);
      setActiveTab('map');
      setSelectedVehicleId(vehicleId);
      if (lat != null && lon != null && Number.isFinite(lat) && Number.isFinite(lon)) {
        animateTo(lat, lon, 0.04);
      }
    },
    [animateTo, clearSheets],
  );

  const handleRequestMapPick = useCallback((target: 'from' | 'to') => {
    setHasOpenedMap(true);
    setActiveTab('map');
    setMapPickTarget(target);
  }, []);

  const handleSelectParkingToMap = useCallback(
    (p: ParkingRecord) => {
      clearSheets();
      setHasOpenedMap(true);
      setActiveTab('map');
      setSelectedPoi({ kind: 'parking', item: p });
      animateTo(p.lat, p.lon, 0.018);
    },
    [animateTo, clearSheets],
  );

  const handleSelectFuelToMap = useCallback(
    (f: FuelStationRecord) => {
      clearSheets();
      setHasOpenedMap(true);
      setActiveTab('map');
      setSelectedPoi({ kind: 'fuel', item: f });
      animateTo(f.lat, f.lon, 0.018);
    },
    [animateTo, clearSheets],
  );

  const handleSelectMicromobilityToMap = useCallback(
    (m: MicromobilityRecord) => {
      clearSheets();
      setHasOpenedMap(true);
      setActiveTab('map');
      setSelectedPoi({ kind: 'micromobility', item: m });
      animateTo(m.lat, m.lon, 0.015);
    },
    [animateTo, clearSheets],
  );

  const handleSelectAirportToMap = useCallback(
    (a: AirportPin) => {
      clearSheets();
      setHasOpenedMap(true);
      setActiveTab('map');
      setSelectedPoi({ kind: 'airport', item: a });
      animateTo(a.lat, a.lon, 0.08);
    },
    [animateTo, clearSheets],
  );

  const handlePlanTo = useCallback(
    (pt: TripPlannerPoint) => {
      clearSheets();
      setTripFrom(null);
      setTripTo(pt);
      setActiveTab('routes');
    },
    [clearSheets],
  );

  const handleSelectStopAndOpenMap = useCallback(
    (stop: StopSelection) => {
      clearSheets();
      setHasOpenedMap(true);
      setActiveTab('map');
      setSelectedStop(stop);
      if (stop.lat && stop.lon) animateTo(stop.lat, stop.lon, 0.015);
    },
    [animateTo, clearSheets],
  );

  const handleSelectVehicleToMap = useCallback(
    (id: string) => {
      clearSheets();
      setHasOpenedMap(true);
      setActiveTab('map');
      setSelectedVehicleId(id);
    },
    [clearSheets],
  );

  const handleTimetableSelectVehicle = useCallback(
    (id: string | null, tripFallback?: ScheduledTripSelection) => {
      clearSheets();
      setHasOpenedMap(true);
      setActiveTab('map');
      if (id) {
        setSelectedVehicleId(id);
      } else if (tripFallback) {
        setSelectedVehicleId(`trip:${tripFallback.feedId}:${tripFallback.tripId}`);
      }
      if (tripFallback) {
        setSelectedTripFallback(tripFallback);
      }
    },
    [clearSheets],
  );

  const handleBackToStop = useCallback(() => {
    const back = sourceStopRef.current;
    if (!back) return;
    clearSheets();
    setSelectedStop(back);
  }, [clearSheets]);

  const handleToggleSelectedVehicleFavorite = useCallback(() => {
    const v = selectedVehicleRef.current;
    if (!v) return;
    toggleFavorite({
      id: `veh:${v.id}`,
      kind: 'vehicle',
      title: v.meta?.routeId || v.callsign,
      subtitle: v.meta?.destination,
      lat: v.lat,
      lon: v.lon,
      vehicleId: v.id,
      vehicleType: v.type,
      line: v.meta?.routeId,
    });
  }, [toggleFavorite]);

  const handleCenterVehicle = useCallback(
    (v: VehicleRecord) => animateTo(v.lat, v.lon, 0.02),
    [animateTo],
  );

  const handleVehicleSelectStop = useCallback(
    (stop: StopSelection) => {
      clearSheets();
      setSelectedStop(stop);
      if (stop.lat && stop.lon) animateTo(stop.lat, stop.lon, 0.015);
    },
    [animateTo, clearSheets],
  );

  const handleOpenTimetableFromSheet = useCallback(
    (t: TimetableTarget) => {
      clearSheets();
      setTimetableTarget(t);
      setActiveTab('timetables');
    },
    [clearSheets],
  );

  const handleCloseVehicleSheet = useCallback(() => {
    setSelectedVehicleId(null);
    setSelectedTripFallback(null);
  }, []);

  const handleToggleSelectedStopFavorite = useCallback(() => {
    const s = selectedStopRef.current;
    if (!s) return;
    toggleFavorite({
      id: `stop:${s.stopId}`,
      kind: 'stop',
      title: s.stopName,
      subtitle: s.stopCode ? `#${s.stopCode}` : undefined,
      lat: s.lat ?? viewportCenterRef.current.lat,
      lon: s.lon ?? viewportCenterRef.current.lon,
      feedId: s.feedId,
      stopId: s.stopId,
      stopCode: s.stopCode,
    });
  }, [toggleFavorite]);

  const handleNavigateToStop = useCallback(
    (stop: StopSelection) => {
      clearSheets();
      setTripFrom(null);
      setTripTo({
        lat: stop.lat ?? viewportCenterRef.current.lat,
        lon: stop.lon ?? viewportCenterRef.current.lon,
        name: stop.stopName,
        stopId: stop.stopId,
        feedId: stop.feedId,
      });
      setActiveTab('routes');
    },
    [clearSheets],
  );

  const handleStopSelectVehicle = useCallback(
    (id: string | null, tripFallback?: ScheduledTripSelection) => {
      const prevStop = selectedStopRef.current;
      clearSheets();
      setSourceStop(prevStop);
      if (id) {
        setSelectedVehicleId(id);
      } else if (tripFallback) {
        setSelectedVehicleId(`trip:${tripFallback.feedId}:${tripFallback.tripId}`);
      }
      if (tripFallback) {
        setSelectedTripFallback(tripFallback);
      }
    },
    [clearSheets],
  );

  const handleCloseStopSheet = useCallback(() => setSelectedStop(null), []);

  const handlePoiSelectVehicle = useCallback(
    (id: string) => {
      clearSheets();
      setSelectedVehicleId(id);
    },
    [clearSheets],
  );

  const handleClosePoiSheet = useCallback(() => setSelectedPoi(null), []);

  const mapThemeObj = useMemo(
    () =>
      mapThemed
        ? {
            bg: palette.bg,
            surface: palette.surface,
            accent: palette.accent,
            accentSoft: palette.accentSoft,
            well: palette.well,
            water: blendHex(palette.accent, palette.bg, palette.isDark ? 0.24 : 0.22),
            park: palette.isDark ? '#151E19' : blendHex(palette.accent, palette.bg, 0.1),
            building: palette.isDark ? '#20242C' : blendHex('#8E95A2', palette.bg, 0.22),
            building3d: palette.isDark ? '#2E3440' : blendHex('#7C8494', palette.bg, 0.3),
            buildingOutline: palette.isDark ? '#2E3440' : blendHex('#7C8494', palette.bg, 0.32),
          }
        : null,
    [mapThemed, palette.accent, palette.accentSoft, palette.bg, palette.isDark, palette.surface, palette.well],
  );

  const anyDetailSheetOpen = Boolean(selectedVehicle || selectedStop || selectedPoi);
  const showBottomTabBar =
    !fuelPageOpen && (activeTab !== 'map' || (!anyDetailSheetOpen && !mapPickTarget));

  return (
    <LiquidGlassBlurTargetProvider targetRef={blurTargetRef} targetVersion={blurTargetVersion}>
    <View style={[styles.root, { backgroundColor: palette.bg }]}>
      <BlurTargetView ref={handleBlurTargetRef} style={StyleSheet.absoluteFill}>
      {hasOpenedMap && (
        <MapLibreWebView
          ref={mapRef}
          initialCenter={INITIAL_CENTER}
          initialZoom={INITIAL_ZOOM}
          mapStyle={mapStyle}
          darkMode={palette.isDark}
          mapTheme={mapThemeObj}
          vehicles={vehiclePins}
          stops={visibleStops}
          airports={airports}
          parkings={parkings}
          fuelStations={fuelStations}
          micromobility={micromobility}
          webcams={webcams}
          everyday={everyday}
          polylines={polylines}
          selectedPlace={selectedPlacePin}
          onRegionChange={setViewport}
          onSelectVehicle={handleSelectVehicleFromMap}
          onSelectStop={handleSelectStopFromMap}
          onSelectPoi={handleSelectPoiFromMap}
          onTapEmpty={handleTapEmptyFromMap}
          onMapReady={handleMapReady}
        />
      )}

      {activeTab === 'home' && (
        <HomeWelcomeScreen
          visible={activeTab === 'home'}
          topInset={insets.top}
          bottomInset={insets.bottom}
          homePlace={homePlace}
          workPlace={workPlace}
          favorites={favorites}
          onNavigateTab={openTab}
          onOpenStation={handleOpenStationFromHome}
          onOpenQuickRoute={handleOpenQuickRoute}
          onPlanToPlace={handlePlanToPlace}
          onSelectFavorite={handleSelectFavorite}
          onOpenOverlay={(key) => {
            setOverlays((prev) => ({ ...prev, [key]: true }));
            setHasOpenedMap(true);
            openTab('map');
          }}
          onOpenFuelPage={() => setFuelPageOpen(true)}
        />
      )}

      {fuelPageOpen && (
        <FuelPricesScreen
          visible={fuelPageOpen}
          topInset={insets.top}
          bottomInset={insets.bottom}
          initialCenter={viewport.center}
          onRequestCurrentLocation={handleLocateMe}
          onNavigateToStation={(st) => {
            setFuelPageOpen(false);
            setTripFrom(null);
            setTripTo({
              lat: st.lat,
              lon: st.lon,
              name: st.name || st.brand || 'Distributore',
            });
            setActiveTab('routes');
          }}
          onBack={() => setFuelPageOpen(false)}
        />
      )}

      {activeTab === 'stations' && (
        <StationMonitorScreen
          visible={activeTab === 'stations'}
          topInset={insets.top}
          bottomInset={insets.bottom}
          initialStation={initialStation}
          onClearInitialStation={handleClearInitialStation}
          onTrackTrainOnMap={handleTrackRfiTrainOnMap}
        />
      )}

      {/* 3 Dedicated Full-Page Views: Percorsi (/itinerario) | Vicino | Orari */}
      {activeTab === 'routes' && (
        <ItineraryScreen
          visible={activeTab === 'routes'}
          topInset={insets.top}
          bottomInset={insets.bottom}
          from={tripFrom}
          to={tripTo}
          viewportCenter={viewport.center}
          homePlace={homePlace}
          workPlace={workPlace}
          recentTrips={recentTrips}
          reminders={reminders}
          onSetHomePlace={setHomePlace}
          onSetWorkPlace={setWorkPlace}
          onPushRecentTrip={pushRecentTrip}
          onToggleReminder={toggleReminder}
          onRequestMapPick={handleRequestMapPick}
          onSelectParking={handleSelectParkingToMap}
          onShowOptionOnMap={handleShowOptionOnMap}
          onChangeFrom={setTripFrom}
          onChangeTo={setTripTo}
          onSelectedOptionChange={setActiveTripOption}
          onRequestCurrentLocation={handleLocateMe}
          onSelectVehicleById={handleSelectVehicleToMap}
          onClose={handleCloseSubTab}
        />
      )}

      <NearbyHubSheet
        visible={activeTab === 'nearby'}
        fullPage
        topInset={insets.top}
        bottomInset={insets.bottom}
        lat={viewport.center.lat}
        lon={viewport.center.lon}
        onRecenterGps={handleLocateMe}
        onPlanTo={handlePlanTo}
        onSelectStop={handleSelectStopAndOpenMap}
        onSelectParking={handleSelectParkingToMap}
        onSelectFuel={handleSelectFuelToMap}
        onSelectMicromobility={handleSelectMicromobilityToMap}
        onSelectAirport={handleSelectAirportToMap}
        onClose={handleCloseSubTab}
      />

      <OrariScreen
        visible={activeTab === 'timetables'}
        fullPage
        topInset={insets.top}
        bottomInset={insets.bottom}
        target={timetableTarget}
        viewportCenter={viewport.center}
        reminders={reminders}
        onToggleReminder={toggleReminder}
        onShowLineOnMap={handleShowLineOnMap}
        onSelectTarget={setTimetableTarget}
        onLineMapFocusChange={setLineFocus}
        onSelectStop={handleSelectStopAndOpenMap}
        onSelectVehicleById={handleTimetableSelectVehicle}
        onClose={handleCloseSubTab}
      />
      </BlurTargetView>

      {/* Top Search + Category Filter HUD (visible on Mappa tab) */}
      {activeTab === 'map' && (
        <TopSearchHud
          topInset={insets.top}
          viewportCenter={viewport.center}
          enabledTypes={enabledTypes}
          onToggleType={handleToggleType}
          overlays={overlays}
          onToggleOverlay={handleToggleOverlay}
          mapStyle={mapStyle}
          onChangeMapStyle={setMapStyle}
          totalActiveLayers={totalActiveLayers}
          trackingMode={trackingMode}
          onChangeTrackingMode={setTrackingMode}
          connected={connected}
          reconnecting={reconnecting}
          totalInViewport={vehicles.length}
          recentSearches={recentSearches}
          favorites={favorites}
          homePlace={homePlace}
          workPlace={workPlace}
          reminders={reminders}
          onSelectFavorite={handleSelectFavorite}
          onRemoveFavorite={toggleFavorite}
          onRemoveReminder={toggleReminder}
          onSelectTrainResult={handleSelectTrainResult}
          onSelectRegion={handleSelectRegion}
          onSelectVehicleResult={handleSelectVehicleResult}
          onSelectStopResult={handleSelectStopResult}
          onSelectLineResult={handleSelectLineResult}
          onSelectPlaceResult={handleSelectPlaceResult}
        />
      )}

      {/* Floating banner while picking a point directly on the map */}
      {activeTab === 'map' && mapPickTarget && (
        <View
          style={[
            styles.mapPickBanner,
            liquidStyles.floatingIsland,
            { top: Math.max(66, insets.top + 56) },
          ]}
        >
          <LiquidGlassBackdrop variant="pill" borderRadius={999} />
          <Text style={[styles.mapPickText, { color: palette.text }]}>
            Tocca la mappa per scegliere {mapPickTarget === 'from' ? 'partenza' : 'destinazione'}
          </Text>
          <Pressable
            onPress={() => {
              setMapPickTarget(null);
              setActiveTab('routes');
            }}
            hitSlop={8}
          >
            <Text
              style={[
                styles.mapPickCancel,
                { color: palette.isDark ? palette.accentSoftFg : palette.accent },
              ]}
            >
              Annulla
            </Text>
          </Pressable>
        </View>
      )}

      {/* Active Trip / Focused Line return chip on Mappa */}
      {activeTab === 'map' && !anyDetailSheetOpen && !mapPickTarget && activeTripOption && (
        <View
          style={[
            styles.activeOverlayChip,
            liquidStyles.floatingIsland,
            {
              bottom: Platform.OS === 'android'
                ? Math.max(80, insets.bottom + 76)
                : Math.max(76, insets.bottom + 72),
              ...(Platform.OS === 'android' ? { right: 76 } : {}),
            },
          ]}
        >
          <LiquidGlassBackdrop variant="pill" borderRadius={999} />
          <Pressable
            onPress={() => setActiveTab('routes')}
            style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 6 }}
          >
            <Text numberOfLines={1} style={[styles.activeOverlayText, { color: palette.text }]}>
              Percorso · {Math.max(1, Math.round(activeTripOption.totalDurationSec / 60))} min (
              {activeTripOption.transfers})
            </Text>
            <Text
              style={[
                styles.mapPickCancel,
                { color: palette.isDark ? palette.accentSoftFg : palette.accent },
              ]}
            >
              Dettagli
            </Text>
          </Pressable>
          <Pressable onPress={() => setActiveTripOption(null)} hitSlop={8}>
            <X size={14} color={palette.textMuted} />
          </Pressable>
        </View>
      )}

      {activeTab === 'map' &&
        !anyDetailSheetOpen &&
        !mapPickTarget &&
        !activeTripOption &&
        lineFocus && (
          <View
            style={[
              styles.activeOverlayChip,
              liquidStyles.floatingIsland,
              {
              bottom: Platform.OS === 'android'
                ? Math.max(80, insets.bottom + 76)
                : Math.max(76, insets.bottom + 72),
              ...(Platform.OS === 'android' ? { right: 76 } : {}),
            },
            ]}
          >
            <LiquidGlassBackdrop variant="pill" borderRadius={999} />
            <Pressable
              onPress={() => setActiveTab('timetables')}
              style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 6 }}
            >
              <Text numberOfLines={1} style={[styles.activeOverlayText, { color: palette.text }]}>
                Linea {lineFocus.line} in mappa
              </Text>
              <Text
                style={[
                  styles.mapPickCancel,
                  { color: palette.isDark ? palette.accentSoftFg : palette.accent },
                ]}
              >
                Orari
              </Text>
            </Pressable>
            <Pressable onPress={() => setLineFocus(null)} hitSlop={8}>
              <X size={14} color={palette.textMuted} />
            </Pressable>
          </View>
        )}

      {/* Detail Bottom Sheets (conditionally mounted only when selected on Mappa) */}
      {selectedVehicle && (
        <VehicleDetailSheet
          vehicle={selectedVehicle}
          route={
            selectedRoute &&
            selectedVehicle &&
            (!selectedRoute.vehicleId || selectedRoute.vehicleId === selectedVehicle.id)
              ? selectedRoute
              : null
          }
          routeLoading={routeLoading}
          isFavorite={isFavorite(`veh:${selectedVehicle.id}`)}
          sourceStopName={sourceStop?.stopName}
          onBackToStop={sourceStop ? handleBackToStop : undefined}
          onToggleFavorite={handleToggleSelectedVehicleFavorite}
          onCenterVehicle={handleCenterVehicle}
          onFitRoute={handleFitRoute}
          onSelectStop={handleVehicleSelectStop}
          onOpenTimetable={handleOpenTimetableFromSheet}
          onClose={handleCloseVehicleSheet}
        />
      )}

      {selectedStop && (
        <StopArrivalsSheet
          selection={selectedStop}
          isFavorite={isFavorite(`stop:${selectedStop.stopId}`)}
          onToggleFavorite={handleToggleSelectedStopFavorite}
          onNavigateToStop={handleNavigateToStop}
          onOpenTimetable={handleOpenTimetableFromSheet}
          onSelectVehicleById={handleStopSelectVehicle}
          onStopMapStateChange={setStopMapState}
          onClose={handleCloseStopSheet}
        />
      )}

      {selectedPoi && (
        <PoiDetailSheet
          poi={selectedPoi}
          onNavigateHere={handlePlanTo}
          onSelectVehicleById={handlePoiSelectVehicle}
          onClose={handleClosePoiSheet}
        />
      )}

      {/* Floating Bottom Liquid Glass Navigation Bar: Mappa | Percorsi | Vicino | Orari */}
      {showBottomTabBar && (
        <BottomTabBar
          activeTab={activeTab}
          bottomInset={insets.bottom}
          onSelectTab={openTab}
          onLocateMe={handleLocateMePress}
          locatingUser={locatingUser}
          mapStyle={mapStyle}
          onChangeMapStyle={setMapStyle}
          trackingMode={trackingMode}
          onChangeTrackingMode={setTrackingMode}
          totalVehicles={mapOptionsOpen ? vehicles.length : 0}
          totalActiveLayers={totalActiveLayers}
          optionsOpen={mapOptionsOpen}
          onToggleOptions={handleToggleOptions}
        />
      )}
    </View>
    </LiquidGlassBlurTargetProvider>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#FFFFFF',
  },
  mapPickBanner: {
    position: 'absolute',
    left: 16,
    right: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 999,
    overflow: 'hidden',
    zIndex: 40,
  },
  mapPickText: {
    flex: 1,
    fontSize: 12.5,
    fontWeight: '600',
    color: LIQUID_COLORS.inkPrimary,
  },
  mapPickCancel: {
    fontSize: 12.5,
    fontWeight: '700',
    color: LIQUID_COLORS.accent,
  },
  activeOverlayChip: {
    position: 'absolute',
    left: 16,
    right: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 999,
    overflow: 'hidden',
    zIndex: 25,
  },
  activeOverlayText: {
    flex: 1,
    fontSize: 12.5,
    fontWeight: '600',
    color: LIQUID_COLORS.inkPrimary,
  },
});
