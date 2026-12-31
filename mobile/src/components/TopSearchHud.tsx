import React, { useCallback, useEffect, useRef, useState, type ComponentRef } from 'react';
import {
  ActivityIndicator,
  Animated,
  Image,
  Keyboard,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  Activity,
  AlertTriangle,
  Bell,
  Bike,
  Briefcase,
  Bus,
  CalendarClock,
  Camera,
  ChevronDown,
  ChevronUp,
  Compass,
  Fuel,
  HeartPulse,
  Home,
  Layers,
  Navigation2,
  Package,
  ParkingSquare,
  Plane,
  Route,
  Search,
  Ship,
  Star,
  TrainFront,
  TramFront,
  Wind,
  X,
  Zap,
} from 'lucide-react-native';
import {
  ALL_VEHICLE_TYPES,
  REGION_PRESETS,
  formatClockTime,
  isDuplicateStationPlace,
  resolveOperatorLogo,
  scoreUnifiedSearchCandidate,
  type DepartureReminder,
  type FavoriteItem,
  type LineSearchResult,
  type MapStopPin,
  type PlaceSearchResult,
  type RegionPreset,
  type UnifiedSearchResponse,
  type VehicleRecord,
  type VehicleTrackingMode,
  type VehicleType,
} from '@livetracking/shared';
import { API_HTTP_BASE, apiClient } from '../api';
import { getBundledOperatorIcon } from '../assets/operatorIcons';
import type { MobileOverlaysState } from '../hooks/useLiveStream';
import { LIQUID_COLORS, LIQUID_FONT } from '../theme/liquidGlass';
import { usePlatformTheme } from '../theme/PlatformThemeContext';
import { AnimatedSegmentedControl } from './AnimatedSegmentedControl';
import { CompactLineBadge, CompactOperatorBadge } from './CompactBadges';
import { LiquidGlassBackdrop, LiquidGlassPressable } from './LiquidGlassSurface';
import type { MobileMapStyle } from './MapLibreWebView';
import type { ScheduledTripSelection } from './StopArrivalsSheet';

interface TopTrainSearchResult {
  trainNumber: string;
  line: string;
  origin?: string;
  destination?: string;
  delaySec?: number;
  cancelled?: boolean;
  arrived?: boolean;
  anomalyType?: string;
  feedId: string;
  tripId: string;
}

interface TopSearchHudProps {
  topInset: number;
  viewportCenter: { lat: number; lon: number };
  enabledTypes: Set<VehicleType>;
  onToggleType: (t: VehicleType) => void;
  overlays: MobileOverlaysState;
  onToggleOverlay: (key: keyof MobileOverlaysState) => void;
  mapStyle?: MobileMapStyle;
  onChangeMapStyle?: (s: MobileMapStyle) => void;
  totalActiveLayers?: number;
  trackingMode: VehicleTrackingMode;
  onChangeTrackingMode: (m: VehicleTrackingMode) => void;
  connected: boolean;
  reconnecting: boolean;
  totalInViewport: number;
  recentSearches: PlaceSearchResult[];
  favorites?: FavoriteItem[];
  homePlace?: PlaceSearchResult | null;
  workPlace?: PlaceSearchResult | null;
  reminders?: DepartureReminder[];
  onSelectFavorite?: (fav: FavoriteItem) => void;
  onRemoveFavorite?: (fav: FavoriteItem) => void;
  onRemoveReminder?: (rem: DepartureReminder) => void;
  onSelectTrainResult?: (tripFallback: ScheduledTripSelection) => void;
  onSelectRegion: (region: RegionPreset) => void;
  onSelectVehicleResult: (v: VehicleRecord) => void;
  onSelectStopResult: (s: MapStopPin) => void;
  onSelectLineResult: (l: LineSearchResult) => void;
  onSelectPlaceResult: (p: PlaceSearchResult) => void;
  onOpenTripPlanner?: () => void;
  onOpenTimetable?: () => void;
  onOpenNearby?: () => void;
}

const SHORT_VEHICLE_LABELS: Record<VehicleType, string> = {
  bus: 'Bus',
  metro: 'Metro',
  tram: 'Tram',
  train: 'Treni',
  aircraft: 'Aerei',
  ship: 'Navi',
};

function renderMonochromeVehicleGlyph(type: VehicleType, color: string) {
  if (type === 'metro') {
    return (
      <View
        style={{
          width: 16,
          height: 16,
          borderRadius: 4,
          backgroundColor: color,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <Text style={{ color: '#FFFFFF', fontSize: 10, fontWeight: '800', lineHeight: 11 }}>
          M
        </Text>
      </View>
    );
  }
  if (type === 'tram') return <TramFront size={16} color={color} />;
  if (type === 'train') return <TrainFront size={16} color={color} />;
  if (type === 'aircraft') return <Plane size={16} color={color} />;
  if (type === 'ship') return <Ship size={16} color={color} />;
  return <Bus size={16} color={color} />;
}

const OVERLAY_CHIPS: Array<{
  key: keyof MobileOverlaysState;
  label: string;
  renderIcon: (color: string) => React.ReactNode;
}> = [
  { key: 'parking', label: 'Parcheggi', renderIcon: (c) => <ParkingSquare size={16} color={c} /> },
  { key: 'micromobility', label: 'Sharing', renderIcon: (c) => <Bike size={16} color={c} /> },
  { key: 'fuel', label: 'Carburanti', renderIcon: (c) => <Fuel size={16} color={c} /> },
  { key: 'webcams', label: 'Webcam', renderIcon: (c) => <Camera size={16} color={c} /> },
  { key: 'airports', label: 'Aeroporti', renderIcon: (c) => <Plane size={16} color={c} /> },
  { key: 'ev', label: 'Colonnine EV', renderIcon: (c) => <Zap size={16} color={c} /> },
  { key: 'air', label: 'Aria & Meteo', renderIcon: (c) => <Wind size={16} color={c} /> },
  { key: 'traffic', label: 'Traffico & ZTL', renderIcon: (c) => <Activity size={16} color={c} /> },
  { key: 'locker', label: 'Locker Pacchi', renderIcon: (c) => <Package size={16} color={c} /> },
  { key: 'alerts', label: 'Allerte & Sismi', renderIcon: (c) => <AlertTriangle size={16} color={c} /> },
  { key: 'essentials', label: 'Essenziali', renderIcon: (c) => <HeartPulse size={16} color={c} /> },
];

export const TopSearchHud = React.memo(function TopSearchHud({
  topInset,
  viewportCenter,
  enabledTypes,
  onToggleType,
  overlays,
  onToggleOverlay,
  mapStyle = 'normal',
  onChangeMapStyle,
  totalActiveLayers,
  trackingMode,
  onChangeTrackingMode,
  connected,
  reconnecting,
  totalInViewport,
  recentSearches,
  favorites = [],
  homePlace,
  workPlace,
  reminders = [],
  onSelectFavorite,
  onRemoveFavorite,
  onRemoveReminder,
  onSelectTrainResult,
  onSelectRegion,
  onSelectVehicleResult,
  onSelectStopResult,
  onSelectLineResult,
  onSelectPlaceResult,
}: TopSearchHudProps) {
  const { isAndroid, palette } = usePlatformTheme();
  const insets = useSafeAreaInsets();
  const inputRef = useRef<ComponentRef<typeof TextInput> | null>(null);
  const [query, setQuery] = useState('');
  const [focused, setFocused] = useState(false);
  const [loading, setLoading] = useState(false);
  const [results, setResults] = useState<UnifiedSearchResponse | null>(null);
  const [trainResults, setTrainResults] = useState<TopTrainSearchResult[]>([]);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [showAllLayers, setShowAllLayers] = useState(false);
  const [layersSheetAnim] = useState(() => new Animated.Value(0));

  useEffect(() => {
    return () => {
      layersSheetAnim.stopAnimation();
    };
  }, [layersSheetAnim]);

  const dismissSearch = useCallback(() => {
    setFocused(false);
    inputRef.current?.blur();
    Keyboard.dismiss();
  }, []);

  const openFilters = () => {
    dismissSearch();
    setFiltersOpen(true);
    layersSheetAnim.setValue(0);
    Animated.timing(layersSheetAnim, {
      toValue: 1,
      duration: 210,
      useNativeDriver: true,
    }).start();
  };

  const closeFilters = () => {
    Animated.timing(layersSheetAnim, {
      toValue: 0,
      duration: 150,
      useNativeDriver: true,
    }).start(({ finished }) => {
      if (finished) setFiltersOpen(false);
    });
  };

  useEffect(() => {
    if (!focused) return;
    const trimmed = query.trim();
    if (trimmed.length < 1) {
      setResults(null);
      setTrainResults([]);
      setLoading(false);
      return;
    }
    const looksLikeTrainNumber =
      /^(?:REG|RV|SFM\d*|FR|FA|FB|ICN?|EC|EN|TGV|IT|ITALO|TRENO)?\s*\d{1,6}$/i.test(trimmed);
    const ctrl = new AbortController();
    setLoading(true);
    const timer = setTimeout(async () => {
      try {
        const [res, routeRes, trainRes] = await Promise.all([
          trimmed.length >= 2
            ? apiClient.searchUnified(
                trimmed,
                { lat: viewportCenter.lat, lon: viewportCenter.lon, limit: 8 },
                ctrl.signal,
              )
            : Promise.resolve(null),
          trimmed.length === 1
            ? fetch(
                `${API_HTTP_BASE}/api/routes/search?q=${encodeURIComponent(trimmed)}&lat=${viewportCenter.lat}&lon=${viewportCenter.lon}`,
                { signal: ctrl.signal },
              ).catch(() => null)
            : Promise.resolve(null),
          looksLikeTrainNumber
            ? fetch(`${API_HTTP_BASE}/api/trains/search?q=${encodeURIComponent(trimmed)}`, {
                signal: ctrl.signal,
              }).catch(() => null)
            : Promise.resolve(null),
        ]);
        if (ctrl.signal.aborted) return;
        if (res) {
          setResults(res);
        } else if (routeRes && routeRes.ok) {
          const rJson = (await routeRes.json()) as { routes?: LineSearchResult[] };
          if (ctrl.signal.aborted) return;
          setResults({
            query: trimmed,
            stops: [],
            routes: Array.isArray(rJson.routes) ? rJson.routes : [],
            vehicles: [],
            airports: [],
            parkings: [],
            fuelStations: [],
            micromobility: [],
            webcams: [],
            places: [],
          });
        } else {
          setResults(null);
        }
        if (trainRes && trainRes.ok) {
          const json = (await trainRes.json()) as { trains?: TopTrainSearchResult[] };
          if (ctrl.signal.aborted) return;
          setTrainResults(Array.isArray(json.trains) ? json.trains : []);
        } else {
          setTrainResults([]);
        }
      } catch {
        // Ignore aborted search
      } finally {
        if (!ctrl.signal.aborted) setLoading(false);
      }
    }, 220);

    return () => {
      ctrl.abort();
      clearTimeout(timer);
    };
  }, [focused, query, viewportCenter.lat, viewportCenter.lon]);

  const hasSavedItems =
    Boolean(homePlace) ||
    Boolean(workPlace) ||
    favorites.length > 0 ||
    reminders.length > 0 ||
    recentSearches.length > 0;
  const hasSearchResults = Boolean(
    trainResults.length > 0 ||
      (results &&
        (results.routes.length > 0 ||
          results.stops.length > 0 ||
          results.vehicles.length > 0 ||
          results.places.length > 0)),
  );
  const showDropdown =
    focused && (query.trim().length >= 2 || hasSearchResults || hasSavedItems);
  const activeCount = totalActiveLayers ?? enabledTypes.size;
  const primaryOverlays = OVERLAY_CHIPS.slice(0, 5);
  const secondaryOverlays = OVERLAY_CHIPS.slice(5);
  const activeSecondaryCount = secondaryOverlays.reduce(
    (acc, o) => (overlays[o.key] ? acc + 1 : acc),
    0,
  );

  const accentColor = palette.accent;
  const surfaceBg = palette.surface;
  const pillBg = palette.surface;
  const layersBg = filtersOpen
    ? accentColor
    : isAndroid
      ? palette.accentSoft
      : palette.surface;
  const layersIconColor = filtersOpen
    ? palette.accentFg
    : isAndroid
      ? palette.accentSoftFg
      : palette.accent;
  const wellBg = palette.well;
  const chipInactiveBg = palette.surfaceAlt;
  const sepColor = palette.sep;
  const inkMain = palette.text;
  const inkMuted = palette.textMuted;

  return (
    <View style={[styles.container, { top: Math.max(8, topInset + 6) }]} pointerEvents="box-none">
      {/* Row 1: Floating Search Pill + circular Layers button */}
      <View style={styles.topRow} pointerEvents="box-none">
        <View
          style={[
            styles.searchShadow,
            {
              backgroundColor: isAndroid ? pillBg : 'transparent',
              height: isAndroid ? 48 : 46,
              elevation: isAndroid ? 4 : 0,
            },
          ]}
        >
          <View
            style={[
              styles.searchCard,
              { height: isAndroid ? 48 : 46, overflow: 'hidden', borderRadius: 999 },
            ]}
          >
            {!isAndroid && <LiquidGlassBackdrop variant="search" borderRadius={999} />}
            <Search size={17} color={inkMuted} />
            <TextInput
              ref={inputRef}
              value={query}
              onChangeText={setQuery}
              onFocus={() => setFocused(true)}
              onSubmitEditing={() => {
                if (trainResults[0]) {
                  const tr = trainResults[0];
                  dismissSearch();
                  onSelectTrainResult?.({
                    feedId: tr.feedId,
                    tripId: tr.tripId,
                    line: tr.line,
                    destination: tr.destination,
                    vehicleType: 'train',
                    delaySec: tr.delaySec,
                  });
                } else if (results?.routes?.[0]) {
                  dismissSearch();
                  onSelectLineResult(results.routes[0]);
                } else if (results?.stops?.[0]) {
                  dismissSearch();
                  onSelectStopResult(results.stops[0]);
                } else if (results?.places?.[0]) {
                  dismissSearch();
                  onSelectPlaceResult(results.places[0]);
                } else {
                  Keyboard.dismiss();
                }
              }}
              placeholder="Cerca fermate, linee..."
              placeholderTextColor={inkMuted}
              returnKeyType="search"
              style={[styles.searchInput, { color: inkMain }]}
            />
            {loading ? (
              <ActivityIndicator size="small" color={accentColor} />
            ) : query.length > 0 ? (
              <Pressable
                onPress={() => {
                  setQuery('');
                  setResults(null);
                  setTrainResults([]);
                }}
                hitSlop={10}
                accessibilityRole="button"
                accessibilityLabel="Cancella ricerca"
                style={({ pressed }) => [
                  styles.clearBtn,
                  { backgroundColor: isAndroid ? '#E3DED0' : 'rgba(15,23,42,0.08)' },
                  pressed && { opacity: 0.72 },
                ]}
              >
                <X size={13} color={inkMuted} />
              </Pressable>
            ) : null}
          </View>
        </View>

        {isAndroid ? (
          <View
            style={[
              styles.layersShadow,
              {
                width: 48,
                height: 48,
                backgroundColor: layersBg,
              },
            ]}
          >
            <Pressable
              onPress={openFilters}
              accessibilityRole="button"
              style={({ pressed }) => [
                styles.layersBtn,
                { width: 48, height: 48 },
                pressed && { opacity: 0.78 },
              ]}
              accessibilityLabel="Filtra mezzi e livelli sulla mappa"
            >
              <Layers size={19} color={layersIconColor} />
            </Pressable>
          </View>
        ) : (
          <LiquidGlassPressable
            onPress={openFilters}
            accessibilityRole="button"
            accessibilityLabel="Filtra mezzi e livelli sulla mappa"
            style={[
              styles.layersShadow,
              styles.layersBtn,
              {
                width: 46,
                height: 46,
                backgroundColor: activeCount > 0 ? layersBg : 'transparent',
                overflow: 'hidden',
                borderRadius: 999,
                elevation: 0,
              },
            ]}
          >
            {activeCount === 0 && <LiquidGlassBackdrop variant="pill" borderRadius={999} />}
            <Layers size={19} color={layersIconColor} />
          </LiquidGlassPressable>
        )}
      </View>

      {/* Search Results Dropdown */}
      {showDropdown && (
        <View style={[styles.dropdown, { backgroundColor: surfaceBg, borderColor: sepColor, borderWidth: StyleSheet.hairlineWidth }]}>
          <View style={[styles.dropdownHeader, { borderBottomColor: sepColor }]}>
            <Text style={[styles.dropdownTitle, { color: inkMuted }]}>
              {query.trim().length >= 2 || trainResults.length > 0
                ? 'Risultati'
                : 'Preferiti e Recenti'}
            </Text>
            <Pressable onPress={dismissSearch} hitSlop={8}>
              <Text style={[styles.closeLink, { color: accentColor }]}>Chiudi</Text>
            </Pressable>
          </View>
          <ScrollView style={styles.dropdownScroll} keyboardShouldPersistTaps="handled">
            {query.trim().length < 2 && !hasSearchResults && (
              <>
                {(homePlace || workPlace) && (
                  <View style={styles.shortcutRowWrap}>
                    {homePlace && (
                      <Pressable
                        style={[styles.savedChip, { backgroundColor: palette.well }]}
                        onPress={() => {
                          dismissSearch();
                          onSelectPlaceResult(homePlace);
                        }}
                      >
                        <Home size={13} color={accentColor} />
                        <Text numberOfLines={1} style={[styles.savedChipText, { color: inkMain }]}>
                          Casa
                        </Text>
                      </Pressable>
                    )}
                    {workPlace && (
                      <Pressable
                        style={[styles.savedChip, { backgroundColor: palette.well }]}
                        onPress={() => {
                          dismissSearch();
                          onSelectPlaceResult(workPlace);
                        }}
                      >
                        <Briefcase size={13} color={accentColor} />
                        <Text numberOfLines={1} style={[styles.savedChipText, { color: inkMain }]}>
                          Lavoro
                        </Text>
                      </Pressable>
                    )}
                  </View>
                )}

                {favorites.length > 0 && (
                  <>
                    <Text style={[styles.dropSubLabel, { color: inkMuted }]}>Preferiti</Text>
                    {favorites.slice(0, 6).map((fav) => (
                      <Pressable
                        key={fav.id}
                        style={[styles.resultRow, { borderBottomColor: sepColor }]}
                        onPress={() => {
                          dismissSearch();
                          onSelectFavorite?.(fav);
                        }}
                      >
                        <Star size={14} color="#EAB308" fill="#EAB308" />
                        <View style={styles.resultMain}>
                          <Text numberOfLines={1} style={[styles.resultTitle, { color: inkMain }]}>
                            {fav.title}
                          </Text>
                          {fav.subtitle ? (
                            <Text numberOfLines={1} style={[styles.resultSub, { color: inkMuted }]}>
                              {fav.subtitle}
                            </Text>
                          ) : null}
                        </View>
                        {onRemoveFavorite && (
                          <Pressable
                            hitSlop={8}
                            onPress={(e) => {
                              e.stopPropagation();
                              onRemoveFavorite(fav);
                            }}
                          >
                            <X size={13} color={palette.textTertiary} />
                          </Pressable>
                        )}
                      </Pressable>
                    ))}
                  </>
                )}

                {reminders.length > 0 && (
                  <>
                    <Text style={[styles.dropSubLabel, { color: inkMuted }]}>Promemoria attivi</Text>
                    {reminders.slice(0, 5).map((rem) => (
                      <View key={rem.id} style={[styles.resultRow, { borderBottomColor: sepColor }]}>
                        <Bell size={14} color={accentColor} />
                        <View style={styles.resultMain}>
                          <Text numberOfLines={1} style={[styles.resultTitle, { color: inkMain }]}>
                            {rem.line} · {rem.stopName}
                          </Text>
                          <Text numberOfLines={1} style={[styles.resultSub, { color: inkMuted }]}>
                            {formatClockTime(rem.targetMs) ?? ''} {rem.destination}
                          </Text>
                        </View>
                        {onRemoveReminder && (
                          <Pressable hitSlop={8} onPress={() => onRemoveReminder(rem)}>
                            <X size={13} color={palette.textTertiary} />
                          </Pressable>
                        )}
                      </View>
                    ))}
                  </>
                )}

                {recentSearches.length > 0 && (
                  <>
                    <Text style={[styles.dropSubLabel, { color: inkMuted }]}>Ricerche recenti</Text>
                    {recentSearches.map((rec, i) => (
                      <Pressable
                        key={`${rec.id}-${i}`}
                        style={[styles.resultRow, { borderBottomColor: sepColor }]}
                        onPress={() => {
                          dismissSearch();
                          onSelectPlaceResult(rec);
                        }}
                      >
                        <Navigation2 size={15} color={inkMuted} />
                        <View style={styles.resultMain}>
                          <Text numberOfLines={1} style={[styles.resultTitle, { color: inkMain }]}>
                            {rec.name}
                          </Text>
                          {rec.subtitle ? (
                            <Text numberOfLines={1} style={[styles.resultSub, { color: inkMuted }]}>
                              {rec.subtitle}
                            </Text>
                          ) : null}
                        </View>
                      </Pressable>
                    ))}
                  </>
                )}
              </>
            )}

            {trainResults.length > 0 && (
              <>
                <Text style={[styles.dropSubLabel, { color: inkMuted }]}>Treni</Text>
                {trainResults.map((tr) => {
                  const opLogo = resolveOperatorLogo({
                    vehicleType: 'train',
                    line: tr.line,
                    feedId: tr.feedId,
                  });
                  const opIcon = getBundledOperatorIcon(opLogo?.key);
                  return (
                    <Pressable
                      key={`tr-${tr.feedId}-${tr.tripId || tr.trainNumber}`}
                      style={[styles.resultRow, { borderBottomColor: sepColor }]}
                      onPress={() => {
                        dismissSearch();
                        onSelectTrainResult?.({
                          feedId: tr.feedId,
                          tripId: tr.tripId,
                          line: tr.line,
                          destination: tr.destination,
                          vehicleType: 'train',
                          delaySec: tr.delaySec,
                        });
                      }}
                    >
                      {opIcon && (
                        <Image
                          source={opIcon}
                          style={{ width: 28, height: 20 }}
                          resizeMode="contain"
                        />
                      )}
                      <View style={styles.resultMain}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                          <Text
                            style={[
                              styles.trainCodeText,
                              { color: tr.cancelled ? LIQUID_COLORS.danger : '#0F766E' },
                            ]}
                          >
                            {tr.line}
                          </Text>
                          <Text
                            style={[
                              styles.resultSub,
                              { marginTop: 0 },
                              tr.cancelled && { color: LIQUID_COLORS.danger, fontWeight: '600' },
                            ]}
                          >
                            {tr.cancelled
                              ? tr.anomalyType || 'Soppresso'
                              : tr.arrived
                                ? 'Arrivato'
                                : 'In tempo reale'}
                          </Text>
                        </View>
                        <Text numberOfLines={1} style={[styles.resultTitle, { color: inkMain }]}>
                          {[tr.origin, tr.destination].filter(Boolean).join(' → ') ||
                            'Treno Trenitalia'}
                        </Text>
                      </View>
                    </Pressable>
                  );
                })}
              </>
            )}

            {results?.routes?.map((l) => (
              <Pressable
                key={`line-${l.feedId}-${l.routeId}-${l.line}`}
                style={[styles.resultRow, { borderBottomColor: sepColor }]}
                onPress={() => {
                  dismissSearch();
                  onSelectLineResult(l);
                }}
              >
                <CompactLineBadge
                  line={l.line}
                  vehicleType={l.vehicleType}
                  operator={l.operator}
                  feedId={l.feedId}
                  city={l.city}
                  compact
                />
                <View style={styles.resultMain}>
                  <Text numberOfLines={1} style={[styles.resultTitle, { color: inkMain }]}>
                    Linea {l.line} · {l.longName || l.city}
                  </Text>
                  <Text numberOfLines={1} style={[styles.resultSub, { color: inkMuted }]}>
                    {[l.operator, l.city, l.liveCount > 0 ? `${l.liveCount} live` : '']
                      .filter(Boolean)
                      .join(' · ')}
                  </Text>
                </View>
              </Pressable>
            ))}

            {(() => {
              const rawStops = results?.stops ?? [];
              const rawPlaces = (results?.places ?? []).filter(
                (p) => !isDuplicateStationPlace(p, rawStops),
              );
              const qTrim = query.trim();
              const bestStopScore =
                rawStops.length > 0 && qTrim.length >= 2
                  ? Math.max(
                      ...rawStops.map((s, idx) =>
                        scoreUnifiedSearchCandidate(qTrim, {
                          kind: 'stop',
                          name: s.stopName,
                          subtitle: [s.city, s.operator, s.desc].filter(Boolean).join(' · '),
                          vehicleType: s.vehicleType,
                          originalIndex: idx,
                        }),
                      ),
                    )
                  : -Infinity;
              const bestPlaceScore =
                rawPlaces.length > 0 && qTrim.length >= 2
                  ? Math.max(
                      ...rawPlaces.map((p, idx) =>
                        scoreUnifiedSearchCandidate(qTrim, {
                          kind: 'place',
                          name: p.name,
                          subtitle: p.subtitle,
                          placeKind: p.kind,
                          originalIndex: idx,
                        }),
                      ),
                    )
                  : -Infinity;
              const placesFirst =
                rawPlaces.length > 0 &&
                (rawStops.length === 0 || bestPlaceScore > bestStopScore + 25);

              const stopsList = rawStops.map((s) => (
                <Pressable
                  key={`stop-${s.feedId}-${s.stopId}`}
                  style={[styles.resultRow, { borderBottomColor: sepColor }]}
                  onPress={() => {
                    dismissSearch();
                    onSelectStopResult(s);
                  }}
                >
                  <Compass size={15} color="#0F766E" />
                  <View style={styles.resultMain}>
                    <Text numberOfLines={1} style={[styles.resultTitle, { color: inkMain }]}>
                      {s.stopName}
                    </Text>
                    <Text numberOfLines={1} style={[styles.resultSub, { color: inkMuted }]}>
                      {[s.city, s.operator, s.stopCode ? `#${s.stopCode}` : '', s.desc]
                        .filter(Boolean)
                        .join(' · ') || 'Fermata'}
                    </Text>
                  </View>
                </Pressable>
              ));

              const placesList = rawPlaces.map((p) => (
                <Pressable
                  key={`place-${p.id}`}
                  style={[styles.resultRow, { borderBottomColor: sepColor }]}
                  onPress={() => {
                    dismissSearch();
                    onSelectPlaceResult(p);
                  }}
                >
                  <Navigation2 size={15} color={accentColor} />
                  <View style={styles.resultMain}>
                    <Text numberOfLines={1} style={[styles.resultTitle, { color: inkMain }]}>
                      {p.name}
                    </Text>
                    {p.subtitle ? (
                      <Text numberOfLines={1} style={[styles.resultSub, { color: inkMuted }]}>
                        {p.subtitle}
                      </Text>
                    ) : null}
                  </View>
                </Pressable>
              ));

              return placesFirst ? (
                <>
                  {placesList}
                  {stopsList}
                </>
              ) : (
                <>
                  {stopsList}
                  {placesList}
                </>
              );
            })()}

            {results?.vehicles?.map((v) => (
              <Pressable
                key={`veh-${v.id}`}
                style={[styles.resultRow, { borderBottomColor: sepColor }]}
                onPress={() => {
                  dismissSearch();
                  onSelectVehicleResult(v);
                }}
              >
                <CompactOperatorBadge
                  operator={v.meta?.operator}
                  callsign={v.callsign}
                  line={v.meta?.routeId}
                  source={v.meta?.source}
                  vehicleType={v.type}
                />
                <View style={styles.resultMain}>
                  <Text numberOfLines={1} style={[styles.resultTitle, { color: inkMain }]}>
                    {v.callsign}
                  </Text>
                  <Text numberOfLines={1} style={[styles.resultSub, { color: inkMuted }]}>
                    {[v.meta?.operator, v.meta?.destination || v.meta?.city]
                      .filter(Boolean)
                      .join(' · ')}
                  </Text>
                </View>
              </Pressable>
            ))}

            {!loading && query.trim().length >= 2 && !hasSearchResults && (
              <View style={{ paddingVertical: 18, alignItems: 'center' }}>
                <Text style={[styles.resultSub, { color: inkMuted }]}>
                  Nessun risultato trovato
                </Text>
              </View>
            )}
          </ScrollView>
        </View>
      )}

      {/* Unified Liquid Glass Modal for Vehicles, Services, Map Style & Regions */}
      <Modal
        visible={filtersOpen}
        transparent
        statusBarTranslucent
        animationType="none"
        onRequestClose={closeFilters}
      >
        <Animated.View
          style={[
            styles.modalBackdrop,
            { opacity: layersSheetAnim, paddingBottom: Math.max(14, insets.bottom + 8) },
          ]}
        >
          <Pressable style={StyleSheet.absoluteFill} onPress={closeFilters} />
          <Animated.View
            style={[
              styles.modalShadow,
              {
                transform: [
                  {
                    translateY: layersSheetAnim.interpolate({
                      inputRange: [0, 1],
                      outputRange: [540, 0],
                    }),
                  },
                ],
              },
            ]}
          >
            <View style={[styles.modalCard, { backgroundColor: surfaceBg }]}>
              <View style={styles.modalHeader}>
                <View>
                  <Text style={[styles.modalTitle, { color: inkMain }]}>Mezzi e livelli</Text>
                  <Text style={[styles.modalSub, { color: inkMuted }]}>
                    {connected
                      ? `${totalInViewport.toLocaleString('it-IT')} mezzi in vista`
                      : reconnecting
                        ? 'Connessione in corso…'
                        : `${activeCount} filtri attivi`}
                  </Text>
                </View>
              <Pressable
                onPress={closeFilters}
                style={[styles.modalCloseBtn, { backgroundColor: chipInactiveBg }]}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel="Chiudi filtri mezzi"
              >
                <X size={16} color={inkMuted} />
              </Pressable>
            </View>

            <ScrollView style={{ maxHeight: 500 }} showsVerticalScrollIndicator={false}>
              {/* 3-column Monochrome Vehicle Categories matching Apple Maps */}
              <Text style={[styles.sectionLabel, { color: inkMuted }]}>Mezzi</Text>
              <View style={styles.vehicleGrid3}>
                {ALL_VEHICLE_TYPES.map((t) => {
                  const active = enabledTypes.has(t);
                  const glyphColor = active
                    ? isAndroid
                      ? palette.accentSoftFg
                      : palette.text
                    : palette.textTertiary;
                  return (
                    <Pressable
                      key={t}
                      onPress={() => onToggleType(t)}
                      style={({ pressed }) => [
                        styles.vehicleGridBtn,
                        active
                          ? [
                              styles.vehicleGridBtnActive,
                              {
                                backgroundColor: isAndroid
                                  ? palette.accentSoft
                                  : palette.isDark
                                    ? palette.surfaceAlt
                                    : '#FFFFFF',
                              },
                            ]
                          : [styles.vehicleGridBtnInactive, { backgroundColor: chipInactiveBg }],
                        pressed && { opacity: 0.75 },
                      ]}
                      accessibilityRole="button"
                      accessibilityState={{ selected: active }}
                    >
                      {renderMonochromeVehicleGlyph(t, glyphColor)}
                      <Text
                        numberOfLines={1}
                        style={[
                          styles.vehicleGridText,
                          active
                            ? { color: isAndroid ? palette.accentSoftFg : palette.text, fontWeight: '600' }
                            : { color: palette.textMuted },
                        ]}
                      >
                        {SHORT_VEHICLE_LABELS[t]}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>

              {/* 2-column Services & Layers with Progressive Disclosure */}
              <View style={[styles.sectionDivider, { borderTopColor: palette.sep }]}>
                <View style={styles.sectionHeaderRow}>
                  <Text style={[styles.sectionLabel, { color: inkMuted, marginBottom: 0 }]}>Livelli mappa</Text>
                  <Pressable
                    onPress={() => setShowAllLayers((v) => !v)}
                    hitSlop={8}
                    style={({ pressed }) => [
                      styles.moreLayersBtn,
                      { backgroundColor: palette.accentSoft },
                      pressed && { opacity: 0.7 },
                    ]}
                    accessibilityRole="button"
                    accessibilityLabel={
                      showAllLayers ? 'Mostra meno livelli' : 'Mostra altri livelli'
                    }
                  >
                    <Text style={[styles.moreLayersText, { color: palette.accentSoftFg }]}>
                      {showAllLayers
                        ? 'Meno'
                        : activeSecondaryCount > 0
                          ? `Altri (${activeSecondaryCount})`
                          : 'Altri'}
                    </Text>
                    {showAllLayers ? (
                      <ChevronUp size={14} color={palette.accentSoftFg} />
                    ) : (
                      <ChevronDown size={14} color={palette.accentSoftFg} />
                    )}
                  </Pressable>
                </View>
                <View style={[styles.serviceGrid2, { marginTop: 10 }]}>
                  {(showAllLayers ? OVERLAY_CHIPS : primaryOverlays).map((o) => {
                    const active = overlays[o.key];
                    const iconCol = active ? palette.accentFg : palette.textMuted;
                    return (
                      <Pressable
                        key={o.key}
                        onPress={() => onToggleOverlay(o.key)}
                        style={({ pressed }) => [
                          styles.serviceGridBtn,
                          active
                            ? [styles.serviceGridBtnActive, { backgroundColor: palette.accent }]
                            : [styles.serviceGridBtnInactive, { backgroundColor: chipInactiveBg }],
                          pressed && { opacity: 0.78 },
                        ]}
                        accessibilityRole="button"
                        accessibilityState={{ selected: active }}
                      >
                        {o.renderIcon(iconCol)}
                        <Text
                          numberOfLines={1}
                          style={[
                            styles.serviceGridText,
                            active
                              ? { color: palette.accentFg, fontWeight: '600' }
                              : { color: palette.textMuted },
                          ]}
                        >
                          {o.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>

              {/* Map Style & Tracking Fluidity — Web Liquid Glass Wells */}
              <View style={[styles.sectionDivider, { borderTopColor: palette.sep }]}>
                {onChangeMapStyle && (
                  <View style={{ marginBottom: 12 }}>
                    <Text style={[styles.sectionLabel, { color: inkMuted }]}>Stile mappa</Text>
                    <AnimatedSegmentedControl
                      options={[
                        { id: 'normal', label: 'Normale' },
                        { id: 'satellite', label: 'Satellite' },
                        { id: '3d', label: '3D' },
                      ]}
                      value={mapStyle}
                      onChange={(id) => onChangeMapStyle(id as MobileMapStyle)}
                      isAndroid={isAndroid}
                      trackBg={wellBg}
                      activeBg={
                        isAndroid
                          ? palette.accentSoft
                          : palette.isDark
                            ? 'rgba(255,255,255,0.16)'
                            : '#FFFFFF'
                      }
                      activeTextColor={isAndroid ? palette.accentSoftFg : palette.text}
                      inactiveTextColor={inkMuted}
                      height={40}
                      radius={999}
                    />
                  </View>
                )}

                <Text style={[styles.sectionLabel, { color: inkMuted }]}>Fluidità</Text>
                <AnimatedSegmentedControl
                  options={[
                    { id: 'normal', label: 'Normale' },
                    { id: 'fast', label: 'Fast' },
                    { id: 'livesim', label: 'LiveSim' },
                  ]}
                  value={trackingMode}
                  onChange={(id) => onChangeTrackingMode(id as VehicleTrackingMode)}
                  isAndroid={isAndroid}
                  trackBg={wellBg}
                  activeBg={
                    isAndroid
                      ? palette.accentSoft
                      : palette.isDark
                        ? 'rgba(255,255,255,0.16)'
                        : '#FFFFFF'
                  }
                  activeTextColor={isAndroid ? palette.accentSoftFg : palette.text}
                  inactiveTextColor={inkMuted}
                  height={40}
                  radius={999}
                />
              </View>

              <View style={[styles.sectionDivider, { borderTopColor: palette.sep }]}>
                <Text style={[styles.sectionLabel, { color: inkMuted }]}>Città rapide</Text>
                <View style={styles.wrapRow}>
                  {REGION_PRESETS.map((r) => (
                    <Pressable
                      key={r.label}
                      style={({ pressed }) => [
                        styles.cityChip,
                        { backgroundColor: palette.well, borderColor: palette.border },
                        pressed && { opacity: 0.72 },
                      ]}
                      onPress={() => {
                        closeFilters();
                        onSelectRegion(r);
                      }}
                    >
                      <Text style={[styles.cityChipLabel, { color: inkMain }]}>{r.label}</Text>
                    </Pressable>
                  ))}
                </View>
              </View>

              {favorites.length > 0 && (
                <View style={[styles.sectionDivider, { borderTopColor: palette.sep }]}>
                  <Text style={[styles.sectionLabel, { color: inkMuted }]}>Preferiti ({favorites.length})</Text>
                  <View style={{ gap: 6 }}>
                    {favorites.map((fav) => (
                      <Pressable
                        key={`modal-${fav.id}`}
                        style={[
                          styles.modalFavRow,
                          { backgroundColor: palette.surfaceAlt, borderColor: palette.border },
                        ]}
                        onPress={() => {
                          closeFilters();
                          onSelectFavorite?.(fav);
                        }}
                      >
                        <Star size={14} color="#EAB308" fill="#EAB308" />
                        <View style={{ flex: 1, minWidth: 0 }}>
                          <Text numberOfLines={1} style={[styles.resultTitle, { color: inkMain }]}>
                            {fav.title}
                          </Text>
                          {fav.subtitle ? (
                            <Text numberOfLines={1} style={[styles.resultSub, { color: inkMuted }]}>
                              {fav.subtitle}
                            </Text>
                          ) : null}
                        </View>
                        {onRemoveFavorite && (
                          <Pressable
                            hitSlop={8}
                            onPress={(e) => {
                              e.stopPropagation();
                              onRemoveFavorite(fav);
                            }}
                          >
                            <X size={13} color={palette.textTertiary} />
                          </Pressable>
                        )}
                      </Pressable>
                    ))}
                  </View>
                </View>
              )}
            </ScrollView>
          </View>
          </Animated.View>
        </Animated.View>
      </Modal>
    </View>
  );
});

const styles = StyleSheet.create({
  container: {
    position: 'absolute',
    left: 12,
    right: 12,
    zIndex: 30,
    gap: 8,
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  searchShadow: {
    flex: 1,
    borderRadius: 999,
    shadowColor: '#000000',
    shadowOpacity: 0.1,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 3 },
    elevation: 4,
  },
  searchCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    height: 46,
    paddingHorizontal: 16,
    borderRadius: 999,
    overflow: 'hidden',
  },
  searchInput: {
    flex: 1,
    fontFamily: LIQUID_FONT,
    fontSize: 15,
    color: LIQUID_COLORS.inkPrimary,
    paddingVertical: 0,
  },
  clearBtn: {
    width: 24,
    height: 24,
    borderRadius: 999,
    backgroundColor: 'rgba(15,23,42,0.08)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  layersShadow: {
    width: 46,
    height: 46,
    borderRadius: 999,
    shadowColor: '#000000',
    shadowOpacity: 0.1,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 3 },
    elevation: 4,
  },
  layersBtn: {
    width: 46,
    height: 46,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  layersPillActive: {
    backgroundColor: LIQUID_COLORS.accent,
  },
  quickPillRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  quickGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 4,
    height: 36,
  },
  quickBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    height: '100%',
  },
  quickBtnText: {
    fontSize: 12.5,
    fontWeight: '600',
    color: LIQUID_COLORS.inkPrimary,
  },
  quickDivider: {
    width: StyleSheet.hairlineWidth,
    height: 16,
    backgroundColor: 'rgba(15,23,42,0.12)',
  },
  dropdown: {
    maxHeight: 330,
    overflow: 'hidden',
    borderRadius: 20,
    backgroundColor: 'transparent',
    shadowColor: '#000000',
    shadowOpacity: 0.12,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 6 },
    elevation: 8,
  },
  dropdownHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: LIQUID_COLORS.borderSubtle,
  },
  dropdownTitle: {
    fontFamily: LIQUID_FONT,
    fontSize: 13,
    fontWeight: '600',
    color: LIQUID_COLORS.inkMuted,
  },
  closeLink: {
    fontFamily: LIQUID_FONT,
    fontSize: 13,
    fontWeight: '600',
    color: LIQUID_COLORS.accent,
  },
  dropdownScroll: {
    maxHeight: 284,
  },
  resultRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    minHeight: 48,
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'rgba(15,23,42,0.06)',
  },
  resultMain: {
    flex: 1,
    minWidth: 0,
  },
  resultTitle: {
    fontFamily: LIQUID_FONT,
    fontSize: 14.5,
    fontWeight: '600',
    color: LIQUID_COLORS.inkPrimary,
  },
  resultSub: {
    fontFamily: LIQUID_FONT,
    fontSize: 12.5,
    color: LIQUID_COLORS.inkMuted,
    marginTop: 2,
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.18)',
    justifyContent: 'flex-end',
    paddingHorizontal: 12,
    paddingBottom: 14,
  },
  modalShadow: {
    borderRadius: 28,
    shadowColor: '#000000',
    shadowOpacity: 0.18,
    shadowRadius: 26,
    shadowOffset: { width: 0, height: 10 },
    elevation: 16,
  },
  modalCard: {
    position: 'relative',
    overflow: 'hidden',
    backgroundColor: 'transparent',
    borderRadius: 28,
    padding: 18,
  },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 14,
  },
  modalTitle: {
    fontFamily: LIQUID_FONT,
    fontSize: 16,
    fontWeight: '600',
    color: LIQUID_COLORS.inkPrimary,
    letterSpacing: -0.2,
  },
  modalSub: {
    fontFamily: LIQUID_FONT,
    fontSize: 12,
    color: LIQUID_COLORS.inkMuted,
    fontVariant: ['tabular-nums'],
    marginTop: 1,
  },
  modalCloseBtn: {
    width: 36,
    height: 36,
    borderRadius: 999,
    backgroundColor: 'rgba(15,23,42,0.06)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  sectionLabel: {
    fontFamily: LIQUID_FONT,
    fontSize: 13,
    fontWeight: '600',
    color: LIQUID_COLORS.inkMuted,
    marginBottom: 8,
    letterSpacing: -0.1,
  },
  sectionHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  moreLayersBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    minHeight: 32,
    paddingHorizontal: 8,
    borderRadius: 999,
    backgroundColor: LIQUID_COLORS.accentSoft,
  },
  moreLayersText: {
    fontFamily: LIQUID_FONT,
    fontSize: 12.5,
    fontWeight: '600',
    color: LIQUID_COLORS.accent,
  },
  sectionDivider: {
    marginTop: 16,
    paddingTop: 16,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: 'rgba(15,23,42,0.08)',
  },
  vehicleGrid3: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  vehicleGridBtn: {
    width: '31.3%',
    minHeight: 44,
    borderRadius: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    paddingHorizontal: 8,
    paddingVertical: 8,
  },
  vehicleGridBtnActive: {
    backgroundColor: '#FFFFFF',
    shadowColor: '#000000',
    shadowOpacity: 0.08,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 1 },
    elevation: Platform.OS === 'android' ? 1 : 2,
  },
  vehicleGridBtnInactive: {
    backgroundColor: LIQUID_COLORS.well,
  },
  vehicleGridText: {
    fontFamily: LIQUID_FONT,
    fontSize: 13,
    fontWeight: '500',
  },
  vehicleGridTextActive: {
    color: LIQUID_COLORS.inkPrimary,
    fontWeight: '600',
  },
  vehicleGridTextInactive: {
    color: LIQUID_COLORS.inkSubtle,
  },
  serviceGrid2: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  serviceGridBtn: {
    width: '48.5%',
    minHeight: 44,
    borderRadius: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  serviceGridBtnActive: {
    backgroundColor: '#1C1C1E',
    shadowColor: '#000000',
    shadowOpacity: 0.12,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 1 },
    elevation: 2,
  },
  serviceGridBtnInactive: {
    backgroundColor: LIQUID_COLORS.well,
  },
  serviceGridText: {
    fontFamily: LIQUID_FONT,
    fontSize: 13,
    fontWeight: '500',
    flex: 1,
  },
  serviceGridTextActive: {
    color: '#FFFFFF',
    fontWeight: '600',
  },
  serviceGridTextInactive: {
    color: LIQUID_COLORS.inkMuted,
  },
  wellBar: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 999,
    padding: 3,
  },
  wellSegItem: {
    flex: 1,
    minHeight: 36,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 8,
  },
  wellSegActive: {
    backgroundColor: '#FFFFFF',
    shadowColor: '#000000',
    shadowOpacity: 0.08,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 1 },
    elevation: 2,
  },
  wellSegText: {
    fontFamily: LIQUID_FONT,
    fontSize: 13,
    fontWeight: '500',
    color: LIQUID_COLORS.inkMuted,
  },
  wellSegTextActive: {
    fontWeight: '600',
    color: LIQUID_COLORS.inkPrimary,
  },
  wrapRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 7,
  },
  cityChip: {
    minHeight: 38,
    justifyContent: 'center',
    paddingHorizontal: 13,
    paddingVertical: 8,
    borderRadius: 12,
    backgroundColor: LIQUID_COLORS.well,
  },
  cityChipLabel: {
    fontFamily: LIQUID_FONT,
    fontSize: 13,
    fontWeight: '600',
    color: LIQUID_COLORS.inkPrimary,
  },
  shortcutRowWrap: {
    flexDirection: 'row',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'rgba(15,23,42,0.06)',
  },
  savedChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 36,
    paddingHorizontal: 13,
    paddingVertical: 7,
    borderRadius: 999,
    backgroundColor: LIQUID_COLORS.accentSoft,
  },
  savedChipText: {
    fontFamily: LIQUID_FONT,
    fontSize: 13,
    fontWeight: '600',
    color: LIQUID_COLORS.accent,
  },
  dropSubLabel: {
    fontFamily: LIQUID_FONT,
    fontSize: 12.5,
    fontWeight: '600',
    color: LIQUID_COLORS.inkMuted,
    paddingHorizontal: 14,
    paddingTop: 10,
    paddingBottom: 4,
  },
  trainCodeText: {
    fontSize: 13,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  modalFavRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 12,
    backgroundColor: '#FFFFFF',
  },
});
