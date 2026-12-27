import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  BackHandler,
  Image,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import {
  ArrowUpDown,
  Bus,
  ChevronLeft,
  ChevronRight,
  Fuel,
  LocateFixed,
  MapPin,
  Maximize2,
  Minimize2,
  Navigation,
  Search,
  SlidersHorizontal,
  TramFront,
  X,
} from 'lucide-react-native';
import type {
  AirportPin,
  FuelPriceEntry,
  FuelStationRecord,
  FuelStationsResponse,
  MapStopPin,
  MicromobilityRecord,
  ParkingRecord,
  PlaceSearchResult,
  TripPlannerPoint,
  WebcamRecord,
} from '@livetracking/shared';
import { API_HTTP_BASE, apiClient } from '../api';
import { getBundledFuelBrandIcon } from '../assets/fuelBrandIcons';
import { getBundledOperatorIcon } from '../assets/operatorIcons';
import { LIQUID_FONT } from '../theme/liquidGlass';
import { usePlatformTheme } from '../theme/PlatformThemeContext';
import { AnimatedSegmentedControl } from './AnimatedSegmentedControl';
import {
  MapLibreWebView,
  type MapLibreHandle,
  type MapPolylineData,
  type MapSelectedPlaceData,
  type MapVehiclePinData,
} from './MapLibreWebView';

const EMPTY_VEHICLES: MapVehiclePinData[] = [];
const EMPTY_STOPS: MapStopPin[] = [];
const EMPTY_AIRPORTS: AirportPin[] = [];
const EMPTY_PARKINGS: ParkingRecord[] = [];
const EMPTY_MICRO: MicromobilityRecord[] = [];
const EMPTY_WEBCAMS: WebcamRecord[] = [];
const EMPTY_POLYLINES: MapPolylineData[] = [];
const NOOP = () => {};

function radiusToZoom(km: number): number {
  if (km <= 3) return 13.6;
  if (km <= 5) return 12.9;
  if (km <= 10) return 11.9;
  if (km <= 15) return 11.2;
  return 10.6;
}

function renderSuggestionIcon(s: PlaceSearchResult, fallbackColor: string) {
  const nameLower = `${s.name} ${s.subtitle || ''}`.toLowerCase();
  const isMetro = s.vehicleType === 'metro' || /\b(metro|metropolitana|m[1-5])\b/.test(nameLower);
  const isBusOrTram = s.vehicleType === 'bus' || s.vehicleType === 'tram';
  const isTrain =
    !isMetro &&
    !isBusOrTram &&
    (s.vehicleType === 'train' ||
      (s.kind === 'station' && !/fermata tpl|bus|tram/.test(nameLower)) ||
      /\b(stazione|porta nuova|porta susa|centrale|termini|garibaldi|lingotto)\b/.test(nameLower));

  if (isTrain) {
    const trainIcon = getBundledOperatorIcon('trenitalia');
    if (trainIcon) {
      return <Image source={trainIcon} style={{ width: 20, height: 14 }} resizeMode="contain" />;
    }
  }
  if (isMetro) {
    const metroIcon = getBundledOperatorIcon('metro_it');
    if (metroIcon) {
      return <Image source={metroIcon} style={{ width: 18, height: 18 }} resizeMode="contain" />;
    }
  }
  if (s.vehicleType === 'tram') return <TramFront size={15} color={fallbackColor} />;
  if (s.vehicleType === 'bus') return <Bus size={15} color={fallbackColor} />;
  return <MapPin size={15} color={fallbackColor} />;
}

type FuelKey = 'benzina' | 'gasolio' | 'gpl' | 'metano';
type ServiceMode = 'self' | 'servito' | 'all';
type SortMode = 'price' | 'dist';

const FUEL_LABELS: Record<FuelKey, string> = {
  benzina: 'Benzina',
  gasolio: 'Gasolio',
  gpl: 'GPL',
  metano: 'Metano',
};
const FUEL_KEYS: FuelKey[] = ['benzina', 'gasolio', 'gpl', 'metano'];
const SERVICE_LABELS: Record<ServiceMode, string> = {
  self: 'Self',
  servito: 'Servito',
  all: 'Tutti',
};
const DIST_OPTIONS = [3, 5, 10, 15, 20];
const LITER_OPTIONS = [20, 40, 50];

interface FuelPricesByKind {
  self: number | null;
  servito: number | null;
}

interface ParsedStation {
  raw: FuelStationRecord;
  distKm: number;
  prices: Record<FuelKey, FuelPricesByKind>;
  updatedAt?: string;
}

function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function normalizeFuelKey(fuel: string): FuelKey | null {
  const f = fuel.toLowerCase();
  if (f.includes('benzina')) return 'benzina';
  if (f.includes('gasolio') || f.includes('diesel')) return 'gasolio';
  if (f.includes('gpl')) return 'gpl';
  if (f.includes('metano')) return 'metano';
  return null;
}

function parseStation(st: FuelStationRecord, centerLat: number, centerLon: number): ParsedStation {
  const map: Record<FuelKey, FuelPricesByKind> = {
    benzina: { self: null, servito: null },
    gasolio: { self: null, servito: null },
    gpl: { self: null, servito: null },
    metano: { self: null, servito: null },
  };
  let latestUpdate: string | undefined;
  const rawPrices = Array.isArray(st.prices) ? st.prices : [];
  for (const p of rawPrices as FuelPriceEntry[]) {
    if (!p || typeof p.fuel !== 'string') continue;
    const key = normalizeFuelKey(p.fuel);
    if (!key || !Number.isFinite(p.price) || p.price <= 0) continue;
    const slot = p.isSelf ? 'self' : 'servito';
    const cur = map[key][slot];
    if (cur === null || p.price < cur) {
      map[key][slot] = p.price;
    }
    if (p.updatedAt && !latestUpdate) latestUpdate = p.updatedAt;
  }
  return {
    raw: st,
    distKm: haversineKm(centerLat, centerLon, st.lat, st.lon),
    prices: map,
    updatedAt: latestUpdate,
  };
}

function getBestEntry(
  st: ParsedStation,
  fuel: FuelKey,
  service: ServiceMode,
): { price: number; mode: 'Self' | 'Servito' } | null {
  const p = st.prices[fuel];
  if (!p) return null;
  if (service === 'self') return p.self !== null ? { price: p.self, mode: 'Self' } : null;
  if (service === 'servito') return p.servito !== null ? { price: p.servito, mode: 'Servito' } : null;
  const cands: { price: number; mode: 'Self' | 'Servito' }[] = [];
  if (p.self !== null) cands.push({ price: p.self, mode: 'Self' });
  if (p.servito !== null) cands.push({ price: p.servito, mode: 'Servito' });
  if (cands.length === 0) return null;
  cands.sort((a, b) => a.price - b.price);
  return cands[0];
}

function fmtPrice(v: number): string {
  return v.toFixed(3).replace('.', ',');
}

function fmtEur(v: number): string {
  return v.toFixed(2).replace('.', ',');
}

interface FuelPricesScreenProps {
  visible: boolean;
  topInset: number;
  bottomInset: number;
  initialCenter: { lat: number; lon: number };
  onRequestCurrentLocation: () => Promise<TripPlannerPoint | null>;
  onNavigateToStation: (st: FuelStationRecord) => void;
  onBack: () => void;
}

export const FuelPricesScreen = React.memo(function FuelPricesScreen({
  visible,
  topInset,
  bottomInset,
  initialCenter,
  onRequestCurrentLocation,
  onNavigateToStation,
  onBack,
}: FuelPricesScreenProps) {
  const { isAndroid, palette } = usePlatformTheme();
  const { width: windowWidth } = useWindowDimensions();
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const [center, setCenter] = useState<{ lat: number; lon: number; label: string }>({
    lat: initialCenter.lat,
    lon: initialCenter.lon,
    label: 'Area mappa',
  });
  const prevVisibleRef = useRef(visible);
  useEffect(() => {
    if (visible && !prevVisibleRef.current) {
      setCenter({ lat: initialCenter.lat, lon: initialCenter.lon, label: 'Area mappa' });
    }
    prevVisibleRef.current = visible;
  }, [visible, initialCenter.lat, initialCenter.lon]);
  const [visibleLimit, setVisibleLimit] = useState(25);
  const [searchedPlace, setSearchedPlace] = useState<MapSelectedPlaceData | null>(null);
  const [fuel, setFuel] = useState<FuelKey>('benzina');
  const [service, setService] = useState<ServiceMode>('self');
  const [maxDist, setMaxDist] = useState(5);
  const [sort, setSort] = useState<SortMode>('price');
  const [liters, setLiters] = useState(40);
  const [search, setSearch] = useState('');
  const [locSuggestions, setLocSuggestions] = useState<PlaceSearchResult[]>([]);
  const [searchingLoc, setSearchingLoc] = useState(false);

  const [stations, setStations] = useState<ParsedStation[]>([]);
  const [extractedAt, setExtractedAt] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [locating, setLocating] = useState(false);
  const [mapExpanded, setMapExpanded] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detailStation, setDetailStation] = useState<ParsedStation | null>(null);
  const [renderedDetailStation, setRenderedDetailStation] = useState<ParsedStation | null>(null);
  const [filterOpen, setFilterOpen] = useState(false);
  const [filterRendered, setFilterRendered] = useState(false);
  const [fullMapOpen, setFullMapOpen] = useState(false);

  const [skeletonOpacity] = useState(() => new Animated.Value(0.5));
  const [detailSheetAnim] = useState(() => new Animated.Value(0));
  const [filterSheetAnim] = useState(() => new Animated.Value(0));
  const [pageSlideX] = useState(() => new Animated.Value(windowWidth));
  const fetchAbortRef = useRef<AbortController | null>(null);
  const mapRef = useRef<MapLibreHandle | null>(null);
  const stationsRef = useRef<ParsedStation[]>([]);
  stationsRef.current = stations;

  useEffect(() => {
    if (!visible) return;
    pageSlideX.setValue(windowWidth);
    Animated.timing(pageSlideX, {
      toValue: 0,
      duration: 200,
      useNativeDriver: true,
    }).start();
  }, [visible, pageSlideX, windowWidth]);

  const handleBack = useCallback(() => {
    Keyboard.dismiss();
    Animated.timing(pageSlideX, {
      toValue: windowWidth,
      duration: 180,
      useNativeDriver: true,
    }).start(({ finished }) => {
      if (finished) onBack();
    });
  }, [onBack, pageSlideX]);

  const openDetail = useCallback(
    (st: ParsedStation) => {
      setSelectedId(st.raw.id);
      setDetailStation(st);
      setRenderedDetailStation(st);
      detailSheetAnim.stopAnimation();
      Animated.timing(detailSheetAnim, {
        toValue: 1,
        duration: 140,
        useNativeDriver: true,
      }).start();
    },
    [detailSheetAnim],
  );

  const closeDetail = useCallback(() => {
    setDetailStation(null);
    detailSheetAnim.stopAnimation();
    Animated.timing(detailSheetAnim, {
      toValue: 0,
      duration: 110,
      useNativeDriver: true,
    }).start(({ finished }) => {
      if (finished) setRenderedDetailStation(null);
    });
  }, [detailSheetAnim]);

  const openFilters = useCallback(() => {
    setFilterOpen(true);
    setFilterRendered(true);
    filterSheetAnim.stopAnimation();
    Animated.timing(filterSheetAnim, {
      toValue: 1,
      duration: 140,
      useNativeDriver: true,
    }).start();
  }, [filterSheetAnim]);

  const closeFilters = useCallback(() => {
    setFilterOpen(false);
    filterSheetAnim.stopAnimation();
    Animated.timing(filterSheetAnim, {
      toValue: 0,
      duration: 110,
      useNativeDriver: true,
    }).start(({ finished }) => {
      if (finished) setFilterRendered(false);
    });
  }, [filterSheetAnim]);

  // Hardware back closes detail -> filters -> page
  useEffect(() => {
    if (!visible) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (detailStation) {
        closeDetail();
        return true;
      }
      if (fullMapOpen) {
        setFullMapOpen(false);
        return true;
      }
      if (filterOpen) {
        closeFilters();
        return true;
      }
      handleBack();
      return true;
    });
    return () => sub.remove();
  }, [visible, detailStation, fullMapOpen, filterOpen, closeDetail, closeFilters, handleBack]);

  useEffect(() => {
    if (!loading) {
      skeletonOpacity.setValue(1);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(skeletonOpacity, { toValue: 1, duration: 600, useNativeDriver: true }),
        Animated.timing(skeletonOpacity, { toValue: 0.45, duration: 600, useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [loading, skeletonOpacity]);

  const loadStations = useCallback(async (lat: number, lon: number, radiusKm: number) => {
    fetchAbortRef.current?.abort();
    const ac = new AbortController();
    fetchAbortRef.current = ac;
    setLoading(true);
    try {
      const latDelta = radiusKm / 111;
      const lonDelta = radiusKm / (111 * Math.max(0.25, Math.cos((lat * Math.PI) / 180)));
      const url =
        `${API_HTTP_BASE}/api/fuel/bbox` +
        `?minLat=${(lat - latDelta).toFixed(5)}&maxLat=${(lat + latDelta).toFixed(5)}` +
        `&minLon=${(lon - lonDelta).toFixed(5)}&maxLon=${(lon + lonDelta).toFixed(5)}` +
        `&max=140`;
      const res = await fetch(url, { signal: ac.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data: FuelStationsResponse = await res.json();
      if (ac.signal.aborted) return;
      const parsed = (data.stations ?? []).map((st) => parseStation(st, lat, lon));
      setStations(parsed);
      setExtractedAt(data.extractedAt ?? null);
    } catch {
      if (!ac.signal.aborted) setStations([]);
    } finally {
      if (!ac.signal.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!visible) return;
    void loadStations(center.lat, center.lon, maxDist);
    return () => fetchAbortRef.current?.abort();
  }, [visible, center.lat, center.lon, maxDist, loadStations]);

  const fitRadiusOnMap = useCallback((lat: number, lon: number, radiusKm: number) => {
    const latDelta = radiusKm / 111;
    const lonDelta = radiusKm / (111 * Math.max(0.25, Math.cos((lat * Math.PI) / 180)));
    mapRef.current?.fitBounds(
      lat - latDelta,
      lon - lonDelta,
      lat + latDelta,
      lon + lonDelta,
      24,
    );
  }, []);

  // Recenter & auto-zoom real MapLibre map to exact radius in km when center or radius changes
  useEffect(() => {
    if (!visible || fullMapOpen) return;
    const t = setTimeout(() => {
      fitRadiusOnMap(center.lat, center.lon, maxDist);
    }, 240);
    return () => clearTimeout(t);
  }, [visible, fullMapOpen, center.lat, center.lon, maxDist, fitRadiusOnMap]);

  // Locality search suggestions matching ItineraryScreen (places + stops)
  useEffect(() => {
    if (!visible) return;
    const q = search.trim();
    if (q.length < 2) {
      setLocSuggestions([]);
      setSearchingLoc(false);
      return;
    }
    const ac = new AbortController();
    const t = setTimeout(() => {
      setSearchingLoc(true);
      apiClient
        .searchUnified(q, { lat: center.lat, lon: center.lon, limit: 7 }, ac.signal)
        .then((res) => {
          if (ac.signal.aborted) return;
          const list: PlaceSearchResult[] = [
            ...(res.places ?? []),
            ...(res.stops ?? []).map((s) => ({
              id: `stop:${s.stopId}`,
              name: s.stopName,
              subtitle: s.stopCode ? `Fermata #${s.stopCode}` : 'Fermata TPL',
              kind: 'station' as const,
              lat: s.lat,
              lon: s.lon,
              feedId: s.feedId,
              stopId: s.stopId,
              stopCode: s.stopCode,
              vehicleType: s.vehicleType,
            })),
          ];
          setLocSuggestions(list.slice(0, 8));
        })
        .catch(() => {})
        .finally(() => {
          if (!ac.signal.aborted) setSearchingLoc(false);
        });
    }, 220);
    return () => {
      clearTimeout(t);
      ac.abort();
    };
  }, [visible, search, center.lat, center.lon]);

  const handleLocate = useCallback(async () => {
    setLocating(true);
    try {
      const pt = await onRequestCurrentLocation();
      if (pt && mountedRef.current) {
        setCenter({ lat: pt.lat, lon: pt.lon, label: pt.name || 'Posizione attuale' });
        setSearchedPlace(null);
        setSelectedId(null);
        mapRef.current?.setUserLocation(pt.lat, pt.lon);
      }
    } catch {
      // Ignore location errors gracefully
    } finally {
      if (mountedRef.current) setLocating(false);
    }
  }, [onRequestCurrentLocation]);

  const handleMapSelectPoi = useCallback(
    (kind: string, id: string) => {
      if (kind !== 'fuel') return;
      const found = stationsRef.current.find((s) => s.raw.id === id);
      if (found) openDetail(found);
    },
    [openDetail],
  );

  const results = useMemo(() => {
    const q = search.trim().toLowerCase();
    const mapped = stations
      .map((s) => ({ station: s, entry: getBestEntry(s, fuel, service) }))
      .filter((x): x is { station: ParsedStation; entry: { price: number; mode: 'Self' | 'Servito' } } => x.entry !== null)
      .filter((x) => x.station.distKm <= maxDist)
      .filter(
        (x) =>
          !q ||
          (x.station.raw.name ?? '').toLowerCase().includes(q) ||
          (x.station.raw.brand ?? '').toLowerCase().includes(q) ||
          (x.station.raw.address ?? '').toLowerCase().includes(q) ||
          (x.station.raw.city ?? '').toLowerCase().includes(q),
      );
    mapped.sort((a, b) =>
      sort === 'price' ? a.entry.price - b.entry.price : a.station.distKm - b.station.distKm,
    );
    return mapped;
  }, [fuel, maxDist, search, service, sort, stations]);

  const minPrice = useMemo(
    () => (results.length > 0 ? Math.min(...results.map((r) => r.entry.price)) : null),
    [results],
  );
  const maxPrice = useMemo(
    () => (results.length > 0 ? Math.max(...results.map((r) => r.entry.price)) : null),
    [results],
  );
  const saving = minPrice !== null && maxPrice !== null ? (maxPrice - minPrice) * liters : 0;

  const displayResults = useMemo(() => results.slice(0, visibleLimit), [results, visibleLimit]);

  const visibleFuelRecords = useMemo<FuelStationRecord[]>(() => {
    return displayResults.map((r) => {
      const targetIsSelf = r.entry.mode === 'Self';
      const targetFuelLabel = FUEL_LABELS[fuel];
      const targetEntry: FuelPriceEntry = {
        fuel: targetFuelLabel,
        price: r.entry.price,
        isSelf: targetIsSelf,
        updatedAt: r.station.updatedAt,
      };
      const rawPrices = Array.isArray(r.station.raw.prices) ? r.station.raw.prices : [];
      return {
        ...r.station.raw,
        prices: [
          targetEntry,
          ...rawPrices.filter(
            (p) =>
              !(
                normalizeFuelKey(p.fuel ?? '') === fuel &&
                Boolean(p.isSelf) === targetIsSelf
              ),
          ),
        ],
      };
    });
  }, [displayResults, fuel]);

  if (!visible) return null;

  // Per user instruction: iOS cheapest summary panel is WHITE (never amber/yellow); M3 stays soft tonal!
  const summaryBg = isAndroid ? palette.accentSoft : palette.surface;
  const summaryFg = isAndroid ? palette.accentSoftFg : palette.text;
  const summaryBorder = isAndroid ? 'transparent' : palette.border;
  const bottomSearchPad = Math.max(18, bottomInset + 10);

  const mapHeight = mapExpanded ? 260 : 165;

  return (
    <Animated.View
      style={[
        styles.root,
        {
          backgroundColor: palette.bg,
          paddingTop: Math.max(10, topInset + 4),
          transform: [{ translateX: pageSlideX }],
        },
      ]}
    >
      {/* Header */}
      <View style={styles.header}>
        <View style={styles.topbar}>
          {isAndroid ? (
            <Pressable
              onPress={handleBack}
              style={[styles.m3BackPill, { backgroundColor: palette.well }]}
              accessibilityRole="button"
              accessibilityLabel="Torna a Home"
            >
              <ChevronLeft size={18} color={palette.text} />
              <Text style={[styles.m3BackText, { color: palette.text }]}>Home</Text>
            </Pressable>
          ) : (
            <Pressable
              onPress={handleBack}
              style={styles.iosBackBtn}
              accessibilityRole="button"
              accessibilityLabel="Torna a Home"
            >
              <ChevronLeft size={22} color={palette.accent} />
              <Text style={[styles.iosBackText, { color: palette.accent }]}>Home</Text>
            </Pressable>
          )}

          <View style={styles.topActions}>
            <Pressable
              onPress={handleLocate}
              style={[
                styles.iconActionBtn,
                isAndroid && { backgroundColor: palette.surfaceAlt },
              ]}
              accessibilityLabel="Usa posizione attuale"
            >
              {locating ? (
                <ActivityIndicator size="small" color={palette.accent} />
              ) : (
                <LocateFixed size={18} color={isAndroid ? palette.text : palette.accent} />
              )}
            </Pressable>
            <Pressable
              onPress={() => setMapExpanded((v) => !v)}
              style={[
                styles.iconActionBtn,
                isAndroid && { backgroundColor: palette.surfaceAlt },
              ]}
              accessibilityLabel="Espandi o riduci minimappa"
            >
              {mapExpanded ? (
                <Minimize2 size={18} color={isAndroid ? palette.text : palette.accent} />
              ) : (
                <Maximize2 size={18} color={isAndroid ? palette.text : palette.accent} />
              )}
            </Pressable>
            <Pressable
              onPress={openFilters}
              style={[
                styles.iconActionBtn,
                isAndroid && { backgroundColor: palette.accentSoft },
              ]}
              accessibilityLabel="Filtri avanzati"
            >
              <SlidersHorizontal
                size={18}
                color={isAndroid ? palette.accentSoftFg : palette.accent}
              />
            </Pressable>
          </View>
        </View>

        <View style={styles.titleRow}>
          <View>
            <Text style={[styles.pageTitle, { color: palette.text }]}>Carburanti</Text>
            <Text style={[styles.pageSub, { color: palette.textMuted }]}>
              {center.label}
              {extractedAt ? ` · Agg. ${extractedAt.slice(0, 10)}` : ''}
            </Text>
          </View>
          <Text style={[styles.radiusLabel, { color: palette.textMuted }]}>
            Entro {maxDist} km
          </Text>
        </View>

        {isAndroid ? (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.m3FuelChipsRow}
          >
            {FUEL_KEYS.map((fk) => {
              const active = fuel === fk;
              return (
                <Pressable
                  key={fk}
                  onPress={() => {
                    setFuel(fk);
                    if ((fk === 'gpl' || fk === 'metano') && service === 'self') setService('all');
                  }}
                  style={[
                    styles.m3FuelChip,
                    {
                      backgroundColor: active ? palette.accentSoft : palette.surface,
                      borderColor: active ? 'transparent' : palette.border,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.m3FuelChipText,
                      { color: active ? palette.accentSoftFg : palette.text },
                    ]}
                  >
                    {FUEL_LABELS[fk]}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
        ) : (
          <AnimatedSegmentedControl
            options={FUEL_KEYS.map((k) => ({ id: k, label: FUEL_LABELS[k] }))}
            value={fuel}
            onChange={(id) => {
              const fk = id as FuelKey;
              setFuel(fk);
              if ((fk === 'gpl' || fk === 'metano') && service === 'self') setService('all');
            }}
            isAndroid={false}
            trackBg={palette.well}
            activeBg={palette.isDark ? '#3A3A3C' : '#FFFFFF'}
            activeTextColor={palette.text}
            inactiveTextColor={palette.textMuted}
            height={34}
            radius={9}
          />
        )}
      </View>

      {/* Main Scroll */}
      <ScrollView
        style={styles.scroll}
        refreshControl={
          <RefreshControl
            refreshing={loading}
            onRefresh={() => void loadStations(center.lat, center.lon, maxDist)}
            tintColor={palette.accent}
            colors={[palette.accent]}
          />
        }
        contentContainerStyle={[styles.content, { paddingBottom: bottomSearchPad + 72 }]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {/* Real MapLibre Minimap */}
        <View
          style={[
            styles.minimap,
            {
              height: mapHeight,
              borderRadius: isAndroid ? 22 : 14,
              backgroundColor: palette.isDark ? '#1D2521' : isAndroid ? '#E6EEE8' : '#E5EAE7',
              borderColor: palette.border,
            },
          ]}
        >
          {!fullMapOpen && (
            <MapLibreWebView
              ref={mapRef}
              initialCenter={center}
              initialZoom={radiusToZoom(maxDist)}
              mapStyle="normal"
              darkMode={palette.isDark}
              vehicles={EMPTY_VEHICLES}
              stops={EMPTY_STOPS}
              airports={EMPTY_AIRPORTS}
              parkings={EMPTY_PARKINGS}
              fuelStations={visibleFuelRecords}
              micromobility={EMPTY_MICRO}
              webcams={EMPTY_WEBCAMS}
              everyday={null}
              polylines={EMPTY_POLYLINES}
              selectedPlace={searchedPlace}
              onRegionChange={NOOP}
              onSelectVehicle={NOOP}
              onSelectStop={NOOP}
              onSelectPoi={handleMapSelectPoi}
              onTapEmpty={NOOP}
            />
          )}
          <View
            pointerEvents="none"
            style={[styles.mapBadge, { backgroundColor: palette.surface, borderColor: palette.border }]}
          >
            <Text style={[styles.mapBadgeText, { color: palette.text }]}>
              Raggio {maxDist} km · {displayResults.length} impianti
            </Text>
          </View>
        </View>

        {/* Full-width Open Full Price Map Button */}
        <Pressable
          onPress={() => setFullMapOpen(true)}
          style={({ pressed }) => [
            styles.fullMapBtn,
            {
              backgroundColor: palette.accentSoft,
              borderRadius: isAndroid ? 999 : 12,
            },
            pressed && { opacity: 0.78 },
          ]}
          accessibilityRole="button"
          accessibilityLabel={`Mostra mappa prezzi ${FUEL_LABELS[fuel]}`}
        >
          <MapPin size={16} color={palette.accentSoftFg} />
          <Text style={[styles.fullMapBtnText, { color: palette.accentSoftFg }]}>
            Mostra mappa prezzi · {FUEL_LABELS[fuel]}
          </Text>
        </Pressable>

        {/* Cheapest Summary Panel (WHITE on iOS, tonal soft on M3!) */}
        <View
          style={[
            styles.summaryCard,
            {
              backgroundColor: summaryBg,
              borderColor: summaryBorder,
              borderWidth: isAndroid ? 0 : 1,
              borderRadius: isAndroid ? 20 : 14,
            },
          ]}
        >
          {results.length > 0 && minPrice !== null ? (
            <>
              <View style={styles.summaryTopRow}>
                <View>
                  <Text style={[styles.summaryLabel, { color: summaryFg }]}>
                    Più economico · {FUEL_LABELS[fuel]}
                  </Text>
                  <Text style={[styles.summaryPrice, { color: summaryFg }]}>
                    {fmtPrice(minPrice)}{' '}
                    <Text style={[styles.summaryUnit, { color: summaryFg }]}>€/L</Text>
                  </Text>
                </View>
                <View style={styles.summaryRight}>
                  <Text style={[styles.summaryLabel, { color: summaryFg }]}>
                    Risparmio su {liters} L
                  </Text>
                  <Text style={[styles.summarySaving, { color: summaryFg }]}>
                    fino a {fmtEur(saving)} €
                  </Text>
                </View>
              </View>
              <View
                style={[
                  styles.summaryBottomRow,
                  { borderTopColor: isAndroid ? 'rgba(0,0,0,0.08)' : palette.sep },
                ]}
              >
                <Text style={[styles.summaryEstLabel, { color: summaryFg }]}>
                  Stima rifornimento
                </Text>
                <View style={styles.literPillsRow}>
                  {LITER_OPTIONS.map((l) => {
                    const active = liters === l;
                    return (
                      <Pressable
                        key={l}
                        onPress={() => setLiters(l)}
                        style={[
                          styles.literPill,
                          {
                            backgroundColor: active
                              ? isAndroid
                                ? palette.accentSoftFg
                                : palette.accent
                              : palette.well,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.literPillText,
                            {
                              color: active
                                ? isAndroid && palette.isDark
                                  ? '#052E16'
                                  : '#FFFFFF'
                                : palette.text,
                            },
                          ]}
                        >
                          {l} L
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            </>
          ) : (
            <Text style={[styles.summaryEmpty, { color: summaryFg }]}>
              {loading
                ? 'Ricerca distributori vicini…'
                : 'Nessun distributore trovato con questi filtri'}
            </Text>
          )}
        </View>

        {/* Quick Filter Chips */}
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.quickChipsRow}
        >
          <Pressable
            onPress={() => {
              const order: ServiceMode[] = ['self', 'servito', 'all'];
              setService(order[(order.indexOf(service) + 1) % order.length]);
            }}
            style={[
              styles.quickChip,
              { backgroundColor: palette.surface, borderColor: palette.border },
            ]}
          >
            <Fuel size={14} color={palette.textMuted} />
            <Text style={[styles.quickChipText, { color: palette.text }]}>
              {SERVICE_LABELS[service]}
            </Text>
          </Pressable>
          <Pressable
            onPress={() => {
              const idx = DIST_OPTIONS.indexOf(maxDist);
              setMaxDist(DIST_OPTIONS[(idx + 1) % DIST_OPTIONS.length]);
            }}
            style={[
              styles.quickChip,
              { backgroundColor: palette.surface, borderColor: palette.border },
            ]}
          >
            <Navigation size={14} color={palette.textMuted} />
            <Text style={[styles.quickChipText, { color: palette.text }]}>
              Entro {maxDist} km
            </Text>
          </Pressable>
          <Pressable
            onPress={() => setSort((s) => (s === 'price' ? 'dist' : 'price'))}
            style={[
              styles.quickChip,
              {
                backgroundColor: palette.accentSoft,
                borderColor: 'transparent',
              },
            ]}
          >
            <ArrowUpDown size={14} color={palette.accentSoftFg} />
            <Text style={[styles.quickChipText, { color: palette.accentSoftFg, fontWeight: '700' }]}>
              {sort === 'price' ? 'Prezzo' : 'Distanza'}
            </Text>
          </Pressable>
        </ScrollView>

        {/* List Section */}
        <View style={styles.listSection}>
          <View style={styles.listHeadRow}>
            <Text style={[styles.listCountText, { color: palette.textMuted }]}>
              {results.length > displayResults.length
                ? `${displayResults.length} di ${results.length} distributori`
                : `${results.length} distributori`}
            </Text>
            <Text style={[styles.listUnitText, { color: palette.textMuted }]}>
              €/L · {liters} L
            </Text>
          </View>

          {loading ? (
            <View
              style={[
                styles.listCard,
                {
                  backgroundColor: palette.surface,
                  borderRadius: isAndroid ? 24 : 14,
                  borderColor: palette.border,
                },
              ]}
            >
              {[0, 1, 2, 3, 4].map((i) => (
                <Animated.View
                  key={i}
                  style={[
                    styles.skelRow,
                    { opacity: skeletonOpacity },
                    i < 4 && { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: palette.sep },
                  ]}
                >
                  <View style={[styles.skelPrice, { backgroundColor: palette.well }]} />
                  <View style={[styles.skelLogo, { backgroundColor: palette.well }]} />
                  <View style={{ flex: 1, gap: 6 }}>
                    <View style={[styles.skelName, { backgroundColor: palette.well }]} />
                    <View style={[styles.skelSub, { backgroundColor: palette.well }]} />
                  </View>
                </Animated.View>
              ))}
            </View>
          ) : results.length === 0 ? (
            <View
              style={[
                styles.emptyCard,
                {
                  backgroundColor: palette.surface,
                  borderRadius: isAndroid ? 24 : 14,
                },
              ]}
            >
              <Text style={[styles.emptyText, { color: palette.textMuted }]}>
                Prova ad aumentare la distanza o cambiare carburante/servizio.
              </Text>
            </View>
          ) : (
            <View
              style={[
                styles.listCard,
                {
                  backgroundColor: palette.surface,
                  borderRadius: isAndroid ? 24 : 14,
                  borderColor: palette.border,
                },
              ]}
            >
              {displayResults.map(({ station: s, entry }, idx) => {
                const isBest = entry.price === minPrice;
                const isSel = s.raw.id === selectedId;
                const brandIcon = getBundledFuelBrandIcon(s.raw.brand || s.raw.operator);
                const totalCost = fmtEur(entry.price * liters);

                return (
                  <React.Fragment key={s.raw.id}>
                    <Pressable
                      onPress={() => openDetail(s)}
                      style={({ pressed }) => [
                        styles.stationRow,
                        isSel && { backgroundColor: palette.accentSoft },
                        pressed && { opacity: 0.72 },
                      ]}
                    >
                      <View style={styles.priceCol}>
                        <Text
                          style={[
                            styles.priceText,
                            { color: isBest ? palette.success : palette.text },
                          ]}
                        >
                          {fmtPrice(entry.price)}
                        </Text>
                        <Text style={[styles.totalCostText, { color: palette.textMuted }]}>
                          {totalCost} €
                        </Text>
                      </View>

                      <View
                        style={[
                          styles.brandBox,
                          {
                            backgroundColor: brandIcon ? '#FFFFFF' : palette.well,
                            padding: brandIcon ? 0 : 4,
                          },
                        ]}
                      >
                        {brandIcon ? (
                          <Image source={brandIcon} style={styles.brandImg} resizeMode="contain" />
                        ) : (
                          <Fuel size={17} color={isBest ? palette.success : palette.textMuted} />
                        )}
                      </View>

                      <View style={styles.stationInfo}>
                        <Text numberOfLines={1} style={[styles.stationName, { color: palette.text }]}>
                          {s.raw.name || s.raw.brand}
                        </Text>
                        <View style={styles.stationMetaRow}>
                          {isBest && (
                            <>
                              <View style={[styles.bestDot, { backgroundColor: palette.success }]} />
                              <Text style={[styles.bestLabel, { color: palette.success }]}>Best</Text>
                              <Text style={[styles.metaSep, { color: palette.textTertiary }]}>·</Text>
                            </>
                          )}
                          <Text numberOfLines={1} style={[styles.stationMeta, { color: palette.textMuted }]}>
                            {s.distKm.toFixed(1).replace('.', ',')} km
                            {s.raw.city ? ` · ${s.raw.city}` : ''}
                          </Text>
                        </View>
                      </View>

                      <View style={styles.rowRight}>
                        <View
                          style={[
                            styles.modePill,
                            {
                              backgroundColor: isBest ? palette.successBg : palette.well,
                            },
                          ]}
                        >
                          <Text
                            style={[
                              styles.modePillText,
                              { color: isBest ? palette.success : palette.text },
                            ]}
                          >
                            {entry.mode}
                          </Text>
                        </View>
                        <ChevronRight size={16} color={palette.textTertiary} />
                      </View>
                    </Pressable>
                    {idx < displayResults.length - 1 && (
                      <View style={[styles.rowSep, { backgroundColor: palette.sep }]} />
                    )}
                  </React.Fragment>
                );
              })}
              {results.length > displayResults.length && (
                <Pressable
                  onPress={() => setVisibleLimit((v) => v + 25)}
                  style={({ pressed }) => [
                    {
                      paddingVertical: 13,
                      alignItems: 'center',
                      borderTopWidth: StyleSheet.hairlineWidth,
                      borderTopColor: palette.sep,
                    },
                    pressed && { opacity: 0.7 },
                  ]}
                >
                  <Text style={{ fontSize: 13.5, fontWeight: '700', color: palette.accent }}>
                    Mostra altri ({results.length - displayResults.length} rimanenti)
                  </Text>
                </Pressable>
              )}
            </View>
          )}
        </View>
      </ScrollView>

      {/* Bottom Floating Search Bar + Locality Picker */}
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={[
          styles.bottomSearchWrap,
          { paddingBottom: bottomSearchPad, backgroundColor: palette.bg },
        ]}
      >
        {locSuggestions.length > 0 && (
          <View
            style={[
              styles.locDrop,
              {
                backgroundColor: palette.surface,
                borderColor: palette.border,
                maxHeight: 220,
              },
            ]}
          >
            <ScrollView
              style={styles.locDropScroll}
              nestedScrollEnabled
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator
            >
              {locSuggestions.map((p, idx) => (
                <Pressable
                  key={p.id}
                  onPress={() => {
                    Keyboard.dismiss();
                    setCenter({ lat: p.lat, lon: p.lon, label: p.name });
                    setSearchedPlace({ lat: p.lat, lon: p.lon, name: p.name });
                    setSearch('');
                    setLocSuggestions([]);
                  }}
                  style={({ pressed }) => [
                    styles.locDropRow,
                    idx < locSuggestions.length - 1 && {
                      borderBottomWidth: StyleSheet.hairlineWidth,
                      borderBottomColor: palette.sep,
                    },
                    pressed && { backgroundColor: palette.surfaceAlt },
                  ]}
                >
                  <View style={styles.locDropIconSlot}>
                    {renderSuggestionIcon(p, palette.accent)}
                  </View>
                  <View style={styles.locDropTextCol}>
                    <Text numberOfLines={1} style={[styles.locDropTitle, { color: palette.text }]}>
                      {p.name}
                    </Text>
                    {p.subtitle ? (
                      <Text numberOfLines={1} style={[styles.locDropSub, { color: palette.textMuted }]}>
                        {p.subtitle}
                      </Text>
                    ) : null}
                  </View>
                </Pressable>
              ))}
            </ScrollView>
          </View>
        )}

        <View
          style={[
            styles.bottomSearchBar,
            { backgroundColor: palette.surface, borderColor: palette.border },
          ]}
        >
          <Search size={17} color={palette.textMuted} />
          <TextInput
            value={search}
            onChangeText={setSearch}
            placeholder="Cerca marchio, via o località..."
            placeholderTextColor={palette.textMuted}
            style={[styles.bottomSearchInput, { color: palette.text }]}
          />
          {searchingLoc ? (
            <ActivityIndicator size="small" color={palette.accent} />
          ) : search.length > 0 ? (
            <Pressable onPress={() => setSearch('')} hitSlop={8}>
              <X size={16} color={palette.textMuted} />
            </Pressable>
          ) : null}
        </View>
      </KeyboardAvoidingView>

      {/* Fast In-Tree Station Detail Overlay */}
      {renderedDetailStation && (
        <View
          style={styles.overlayRoot}
          pointerEvents={detailStation ? 'auto' : 'none'}
        >
          <Animated.View
            style={[styles.overlayBackdrop, { opacity: detailSheetAnim }]}
          >
            <Pressable style={StyleSheet.absoluteFill} onPress={closeDetail} />
          </Animated.View>
          <Animated.View
            style={[
              styles.modalSheet,
              {
                backgroundColor: palette.surface,
                paddingBottom: Math.max(28, bottomInset + 18),
                transform: [
                  {
                    translateY: detailSheetAnim.interpolate({
                      inputRange: [0, 1],
                      outputRange: [420, 0],
                    }),
                  },
                ],
              },
            ]}
          >
            <View style={[styles.modalGrabber, { backgroundColor: palette.sep }]} />
            <View style={styles.detailHeader}>
              {(() => {
                const dIcon = getBundledFuelBrandIcon(
                  renderedDetailStation.raw.brand || renderedDetailStation.raw.operator,
                );
                return (
                  <View
                    style={[
                      styles.detailBrandBox,
                      {
                        backgroundColor: dIcon ? '#FFFFFF' : palette.well,
                        padding: dIcon ? 0 : 6,
                      },
                    ]}
                  >
                    {dIcon ? (
                      <Image
                        source={dIcon}
                        style={styles.detailBrandImg}
                        resizeMode="contain"
                      />
                    ) : (
                      <Fuel size={22} color={palette.accent} />
                    )}
                  </View>
                );
              })()}
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={[styles.detailTitle, { color: palette.text }]}>
                  {renderedDetailStation.raw.name || renderedDetailStation.raw.brand}
                </Text>
                <Text style={[styles.detailSub, { color: palette.textMuted }]}>
                  {[renderedDetailStation.raw.address, renderedDetailStation.raw.city]
                    .filter(Boolean)
                    .join(' · ')}
                  {' · '}
                  {renderedDetailStation.distKm.toFixed(1).replace('.', ',')} km
                </Text>
              </View>
            </View>

            <View style={[styles.detailTable, { backgroundColor: palette.bg }]}>
              {(() => {
                const activeFuelRows = FUEL_KEYS.filter((fk) => {
                  const p = renderedDetailStation.prices[fk];
                  return p.self !== null || p.servito !== null;
                });
                return activeFuelRows.map((fk, idx) => {
                  const p = renderedDetailStation.prices[fk];
                  const isLast = idx === activeFuelRows.length - 1;
                  return (
                    <View
                      key={fk}
                      style={[
                        styles.detailRow,
                        !isLast && {
                          borderBottomWidth: StyleSheet.hairlineWidth,
                          borderBottomColor: palette.sep,
                        },
                      ]}
                    >
                      <Text style={[styles.detailFuelName, { color: palette.text }]}>
                        {FUEL_LABELS[fk]}
                      </Text>
                      <View style={styles.detailPricesRight}>
                        {p.self !== null && (
                          <View style={styles.detailPriceBlock}>
                            <Text style={[styles.detailPriceVal, { color: palette.text }]}>
                              {fmtPrice(p.self)}
                            </Text>
                            <Text style={[styles.detailPriceMeta, { color: palette.textMuted }]}>
                              Self · {fmtEur(p.self * liters)}€
                            </Text>
                          </View>
                        )}
                        {p.servito !== null && (
                          <View style={styles.detailPriceBlock}>
                            <Text style={[styles.detailPriceVal, { color: palette.textMuted }]}>
                              {fmtPrice(p.servito)}
                            </Text>
                            <Text style={[styles.detailPriceMeta, { color: palette.textMuted }]}>
                              Serv. · {fmtEur(p.servito * liters)}€
                            </Text>
                          </View>
                        )}
                      </View>
                    </View>
                  );
                });
              })()}
            </View>

            <Pressable
              onPress={() => {
                const raw = renderedDetailStation.raw;
                setFullMapOpen(false);
                setDetailStation(null);
                setRenderedDetailStation(null);
                detailSheetAnim.setValue(0);
                onNavigateToStation(raw);
              }}
              style={[styles.navBtn, { backgroundColor: palette.accent }]}
            >
              <Navigation size={17} color={palette.accentFg} />
              <Text style={[styles.navBtnText, { color: palette.accentFg }]}>
                Porta qui ({renderedDetailStation.distKm.toFixed(1).replace('.', ',')} km)
              </Text>
            </Pressable>
          </Animated.View>
        </View>
      )}

      {/* Fast In-Tree Advanced Filters Overlay */}
      {filterRendered && (
        <View
          style={styles.overlayRoot}
          pointerEvents={filterOpen ? 'auto' : 'none'}
        >
          <Animated.View
            style={[styles.overlayBackdrop, { opacity: filterSheetAnim }]}
          >
            <Pressable style={StyleSheet.absoluteFill} onPress={closeFilters} />
          </Animated.View>
          <Animated.View
            style={[
              styles.modalSheet,
              {
                backgroundColor: palette.surface,
                paddingBottom: Math.max(28, bottomInset + 18),
                transform: [
                  {
                    translateY: filterSheetAnim.interpolate({
                      inputRange: [0, 1],
                      outputRange: [340, 0],
                    }),
                  },
                ],
              },
            ]}
          >
            <View style={[styles.modalGrabber, { backgroundColor: palette.sep }]} />
            <View style={styles.filterHeader}>
              <Text style={[styles.filterTitle, { color: palette.text }]}>Filtri ricerca</Text>
              <Pressable onPress={closeFilters}>
                <Text style={[styles.filterDone, { color: palette.accent }]}>Fine</Text>
              </Pressable>
            </View>

            <Text style={[styles.filterSectionLabel, { color: palette.textMuted }]}>
              Distanza massima
            </Text>
            <View style={styles.filterBtnRow}>
              {DIST_OPTIONS.map((d) => {
                const active = maxDist === d;
                return (
                  <Pressable
                    key={d}
                    onPress={() => setMaxDist(d)}
                    style={[
                      styles.filterChoiceBtn,
                      {
                        backgroundColor: active ? palette.accent : palette.well,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.filterChoiceText,
                        { color: active ? palette.accentFg : palette.text },
                      ]}
                    >
                      {d} km
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            <Text style={[styles.filterSectionLabel, { color: palette.textMuted, marginTop: 14 }]}>
              Modalità rifornimento
            </Text>
            <View style={styles.filterBtnRow}>
              {(['self', 'servito', 'all'] as ServiceMode[]).map((sm) => {
                const active = service === sm;
                return (
                  <Pressable
                    key={sm}
                    onPress={() => setService(sm)}
                    style={[
                      styles.filterChoiceBtn,
                      {
                        backgroundColor: active ? palette.accent : palette.well,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.filterChoiceText,
                        { color: active ? palette.accentFg : palette.text },
                      ]}
                    >
                      {SERVICE_LABELS[sm]}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </Animated.View>
        </View>
      )}
      {/* Full-Screen Fuel Price Map Overlay */}
      {fullMapOpen && (
        <View style={[styles.fullMapOverlay, { backgroundColor: palette.bg }]}>
          <MapLibreWebView
            initialCenter={center}
            initialZoom={radiusToZoom(maxDist)}
            mapStyle="normal"
            darkMode={palette.isDark}
            vehicles={EMPTY_VEHICLES}
            stops={EMPTY_STOPS}
            airports={EMPTY_AIRPORTS}
            parkings={EMPTY_PARKINGS}
            fuelStations={visibleFuelRecords}
            micromobility={EMPTY_MICRO}
            webcams={EMPTY_WEBCAMS}
            everyday={null}
            polylines={EMPTY_POLYLINES}
            selectedPlace={searchedPlace}
            onRegionChange={NOOP}
            onSelectVehicle={NOOP}
            onSelectStop={NOOP}
            onSelectPoi={(kind, id) => {
              if (kind !== 'fuel') return;
              const found = stationsRef.current.find((s) => s.raw.id === id);
              if (found) openDetail(found);
            }}
            onTapEmpty={NOOP}
          />
          <View
            style={[
              styles.fullMapTopBar,
              { top: Math.max(12, topInset + 6) },
            ]}
          >
            <Pressable
              onPress={() => setFullMapOpen(false)}
              style={[
                styles.fullMapBackPill,
                { backgroundColor: palette.surface, borderColor: palette.border },
              ]}
              accessibilityRole="button"
              accessibilityLabel="Chiudi mappa prezzi"
            >
              <ChevronLeft size={18} color={palette.text} />
              <Text style={[styles.fullMapBackText, { color: palette.text }]}>
                {FUEL_LABELS[fuel]} · Entro {maxDist} km
              </Text>
            </Pressable>
          </View>
        </View>
      )}
    </Animated.View>
  );
});

const styles = StyleSheet.create({
  root: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 42,
  },
  header: {
    paddingHorizontal: 16,
    paddingBottom: 10,
    gap: 10,
  },
  topbar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  iosBackBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    marginLeft: -6,
    gap: 1,
  },
  iosBackText: {
    fontFamily: LIQUID_FONT,
    fontSize: 16,
    fontWeight: '500',
  },
  m3BackPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    height: 36,
    paddingLeft: 8,
    paddingRight: 14,
    borderRadius: 999,
  },
  m3BackText: {
    fontFamily: LIQUID_FONT,
    fontSize: 13.5,
    fontWeight: '600',
  },
  topActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  iconActionBtn: {
    width: 36,
    height: 36,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    gap: 10,
  },
  pageTitle: {
    fontFamily: LIQUID_FONT,
    fontSize: 28,
    fontWeight: '700',
    letterSpacing: -0.5,
  },
  pageSub: {
    fontFamily: LIQUID_FONT,
    fontSize: 12.5,
    fontWeight: '500',
    marginTop: 1,
  },
  radiusLabel: {
    fontFamily: LIQUID_FONT,
    fontSize: 13,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  m3FuelChipsRow: {
    flexDirection: 'row',
    gap: 8,
    paddingVertical: 2,
  },
  m3FuelChip: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: 1,
  },
  m3FuelChipText: {
    fontFamily: LIQUID_FONT,
    fontSize: 13,
    fontWeight: '700',
  },
  scroll: {
    flex: 1,
  },
  content: {
    paddingHorizontal: 16,
    gap: 12,
  },
  // Minimap
  minimap: {
    position: 'relative',
    overflow: 'hidden',
    borderWidth: 1,
  },
  mapBadge: {
    position: 'absolute',
    left: 10,
    bottom: 10,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: 1,
    zIndex: 10,
  },
  mapBadgeText: {
    fontFamily: LIQUID_FONT,
    fontSize: 10.5,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  // Summary card
  summaryCard: {
    paddingHorizontal: 14,
    paddingVertical: 12,
    gap: 10,
  },
  summaryTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  summaryLabel: {
    fontFamily: LIQUID_FONT,
    fontSize: 11,
    fontWeight: '600',
    opacity: 0.78,
  },
  summaryPrice: {
    fontFamily: LIQUID_FONT,
    fontSize: 21,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  summaryUnit: {
    fontSize: 12,
    fontWeight: '500',
    opacity: 0.75,
  },
  summaryRight: {
    alignItems: 'flex-end',
  },
  summarySaving: {
    fontFamily: LIQUID_FONT,
    fontSize: 15,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  summaryBottomRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  summaryEstLabel: {
    fontFamily: LIQUID_FONT,
    fontSize: 11.5,
    fontWeight: '600',
    opacity: 0.78,
  },
  literPillsRow: {
    flexDirection: 'row',
    gap: 6,
  },
  literPill: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
  },
  literPillText: {
    fontFamily: LIQUID_FONT,
    fontSize: 11.5,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  summaryEmpty: {
    fontFamily: LIQUID_FONT,
    fontSize: 13,
    fontWeight: '600',
  },
  // Quick Filter Chips
  quickChipsRow: {
    flexDirection: 'row',
    gap: 8,
    paddingVertical: 2,
  },
  quickChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: 1,
  },
  quickChipText: {
    fontFamily: LIQUID_FONT,
    fontSize: 12.5,
    fontWeight: '600',
  },
  // List
  listSection: {
    gap: 8,
  },
  listHeadRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 4,
  },
  listCountText: {
    fontFamily: LIQUID_FONT,
    fontSize: 12,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.4,
  },
  listUnitText: {
    fontFamily: LIQUID_FONT,
    fontSize: 12,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
  },
  listCard: {
    overflow: 'hidden',
    borderWidth: StyleSheet.hairlineWidth,
  },
  stationRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 13,
    paddingVertical: 11,
  },
  rowSep: {
    height: StyleSheet.hairlineWidth,
    marginLeft: 13,
  },
  priceCol: {
    width: 56,
  },
  priceText: {
    fontFamily: LIQUID_FONT,
    fontSize: 16.5,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  totalCostText: {
    fontFamily: LIQUID_FONT,
    fontSize: 11,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
    marginTop: 1,
  },
  brandBox: {
    width: 34,
    height: 34,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  brandImg: {
    width: 34,
    height: 34,
  },
  fullMapBtn: {
    height: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  fullMapBtnText: {
    fontFamily: LIQUID_FONT,
    fontSize: 14,
    fontWeight: '700',
  },
  fullMapOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 80,
  },
  fullMapTopBar: {
    position: 'absolute',
    left: 16,
    right: 16,
    flexDirection: 'row',
    alignItems: 'center',
  },
  fullMapBackPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    height: 40,
    paddingLeft: 10,
    paddingRight: 16,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    shadowColor: '#000000',
    shadowOpacity: 0.16,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 3 },
    elevation: 5,
  },
  fullMapBackText: {
    fontFamily: LIQUID_FONT,
    fontSize: 14,
    fontWeight: '700',
  },
  stationInfo: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  stationName: {
    fontFamily: LIQUID_FONT,
    fontSize: 14.5,
    fontWeight: '600',
  },
  stationMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  bestDot: {
    width: 6,
    height: 6,
    borderRadius: 999,
  },
  bestLabel: {
    fontFamily: LIQUID_FONT,
    fontSize: 11.5,
    fontWeight: '700',
  },
  metaSep: {
    fontSize: 11.5,
  },
  stationMeta: {
    fontFamily: LIQUID_FONT,
    fontSize: 12,
    flexShrink: 1,
  },
  rowRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  modePill: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
  },
  modePillText: {
    fontFamily: LIQUID_FONT,
    fontSize: 11,
    fontWeight: '700',
  },
  emptyCard: {
    padding: 24,
    alignItems: 'center',
  },
  emptyText: {
    fontFamily: LIQUID_FONT,
    fontSize: 13.5,
    textAlign: 'center',
  },
  // Skeleton
  skelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 13,
    paddingVertical: 13,
  },
  skelPrice: {
    width: 52,
    height: 22,
    borderRadius: 6,
  },
  skelLogo: {
    width: 34,
    height: 34,
    borderRadius: 9,
  },
  skelName: {
    width: '65%',
    height: 14,
    borderRadius: 5,
  },
  skelSub: {
    width: '40%',
    height: 11,
    borderRadius: 5,
  },
  // Bottom Search
  bottomSearchWrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: 16,
    paddingTop: 8,
    gap: 6,
  },
  locDrop: {
    borderRadius: 16,
    borderWidth: 1,
    overflow: 'hidden',
    shadowColor: '#000000',
    shadowOpacity: 0.12,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
    elevation: 6,
  },
  locDropScroll: {
    maxHeight: 220,
  },
  locDropRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 11,
  },
  locDropIconSlot: {
    width: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  locDropTextCol: {
    flex: 1,
    minWidth: 0,
    gap: 1,
  },
  locDropTitle: {
    fontFamily: LIQUID_FONT,
    fontSize: 14,
    fontWeight: '600',
  },
  locDropSub: {
    fontFamily: LIQUID_FONT,
    fontSize: 12,
  },
  bottomSearchBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    height: 44,
    borderRadius: 999,
    borderWidth: 1,
    paddingHorizontal: 15,
    shadowColor: '#000000',
    shadowOpacity: 0.1,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 3 },
    elevation: 4,
  },
  bottomSearchInput: {
    flex: 1,
    fontFamily: LIQUID_FONT,
    fontSize: 14.5,
    paddingVertical: 0,
  },
  // Fast in-tree overlays
  overlayRoot: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 90,
    justifyContent: 'flex-end',
  },
  overlayBackdrop: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(0,0,0,0.42)',
  },
  modalSheet: {
    borderTopLeftRadius: 26,
    borderTopRightRadius: 26,
    paddingHorizontal: 20,
    paddingTop: 10,
    paddingBottom: 32,
    gap: 14,
  },
  modalGrabber: {
    width: 38,
    height: 4,
    borderRadius: 999,
    alignSelf: 'center',
    marginBottom: 4,
  },
  detailHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  detailBrandBox: {
    width: 46,
    height: 46,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  detailBrandImg: {
    width: 46,
    height: 46,
  },
  detailTitle: {
    fontFamily: LIQUID_FONT,
    fontSize: 18,
    fontWeight: '700',
  },
  detailSub: {
    fontFamily: LIQUID_FONT,
    fontSize: 12.5,
    marginTop: 2,
  },
  detailTable: {
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingVertical: 4,
  },
  detailRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 10,
  },
  detailFuelName: {
    fontFamily: LIQUID_FONT,
    fontSize: 14.5,
    fontWeight: '600',
  },
  detailPricesRight: {
    flexDirection: 'row',
    gap: 16,
  },
  detailPriceBlock: {
    alignItems: 'flex-end',
  },
  detailPriceVal: {
    fontFamily: LIQUID_FONT,
    fontSize: 15,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  detailPriceMeta: {
    fontFamily: LIQUID_FONT,
    fontSize: 11,
    fontVariant: ['tabular-nums'],
  },
  navBtn: {
    height: 48,
    borderRadius: 999,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  navBtnText: {
    fontFamily: LIQUID_FONT,
    fontSize: 15,
    fontWeight: '700',
  },
  filterHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  filterTitle: {
    fontFamily: LIQUID_FONT,
    fontSize: 18,
    fontWeight: '700',
  },
  filterDone: {
    fontFamily: LIQUID_FONT,
    fontSize: 15,
    fontWeight: '700',
  },
  filterSectionLabel: {
    fontFamily: LIQUID_FONT,
    fontSize: 13,
    fontWeight: '600',
  },
  filterBtnRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  filterChoiceBtn: {
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 12,
  },
  filterChoiceText: {
    fontFamily: LIQUID_FONT,
    fontSize: 13.5,
    fontWeight: '700',
  },
});
