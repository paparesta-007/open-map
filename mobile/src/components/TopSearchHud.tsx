import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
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
  resolveOperatorLogo,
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
import { LIQUID_COLORS, LIQUID_FONT, liquidStyles } from '../theme/liquidGlass';
import { CompactLineBadge, CompactOperatorBadge } from './CompactBadges';
import { LiquidGlassBackdrop } from './LiquidGlassSurface';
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
  const [query, setQuery] = useState('');
  const [focused, setFocused] = useState(false);
  const [loading, setLoading] = useState(false);
  const [results, setResults] = useState<UnifiedSearchResponse | null>(null);
  const [trainResults, setTrainResults] = useState<TopTrainSearchResult[]>([]);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [showAllLayers, setShowAllLayers] = useState(false);

  useEffect(() => {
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
        if (res) {
          setResults(res);
        } else if (routeRes && routeRes.ok) {
          const rJson = (await routeRes.json()) as { routes?: LineSearchResult[] };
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
          setTrainResults(Array.isArray(json.trains) ? json.trains : []);
        } else {
          setTrainResults([]);
        }
      } catch {
        // Ignore aborted search
      } finally {
        setLoading(false);
      }
    }, 220);

    return () => {
      ctrl.abort();
      clearTimeout(timer);
    };
  }, [query, viewportCenter.lat, viewportCenter.lon]);

  const hasSavedItems =
    Boolean(homePlace) ||
    Boolean(workPlace) ||
    favorites.length > 0 ||
    reminders.length > 0 ||
    recentSearches.length > 0;
  const showDropdown =
    focused && (query.trim().length >= 2 || trainResults.length > 0 || hasSavedItems);
  const activeCount = totalActiveLayers ?? enabledTypes.size;
  const primaryOverlays = OVERLAY_CHIPS.slice(0, 5);
  const secondaryOverlays = OVERLAY_CHIPS.slice(5);
  const activeSecondaryCount = secondaryOverlays.reduce(
    (acc, o) => (overlays[o.key] ? acc + 1 : acc),
    0,
  );

  return (
    <View style={[styles.container, { top: Math.max(8, topInset + 6) }]} pointerEvents="box-none">
      {/* Row 1: Browser-identical full-pill Search Bar + [Layers] {count} Pill */}
      <View style={styles.topRow} pointerEvents="box-none">
        <View style={[styles.searchCard, liquidStyles.floatingIsland]}>
          <LiquidGlassBackdrop variant="floating" borderRadius={999} />
          <Search size={16} color={LIQUID_COLORS.inkMuted} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            onFocus={() => setFocused(true)}
            placeholder="Cerca fermate, linee…"
            placeholderTextColor={LIQUID_COLORS.inkSubtle}
            returnKeyType="search"
            style={styles.searchInput}
          />
          {loading ? (
            <ActivityIndicator size="small" color={LIQUID_COLORS.accent} />
          ) : query.length > 0 ? (
            <Pressable
              onPress={() => {
                setQuery('');
                setResults(null);
              }}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel="Cancella ricerca"
              style={({ pressed }) => [styles.clearBtn, pressed && { opacity: 0.72 }]}
            >
              <X size={13} color={LIQUID_COLORS.inkMuted} />
            </Pressable>
          ) : (
            <View style={styles.liveCountWrap}>
              <View
                style={[
                  styles.liveDot,
                  {
                    backgroundColor: connected
                      ? LIQUID_COLORS.successBright
                      : reconnecting
                        ? '#F59E0B'
                        : LIQUID_COLORS.inkSubtle,
                  },
                ]}
              />
              <Text style={styles.liveCountText}>
                {connected ? `${totalInViewport}` : reconnecting ? '…' : 'off'}
              </Text>
            </View>
          )}
        </View>

        <Pressable
          onPress={() => setFiltersOpen(true)}
          accessibilityRole="button"
          style={({ pressed }) => [
            styles.layersPill,
            liquidStyles.glassPill,
            filtersOpen && styles.layersPillActive,
            pressed && { opacity: 0.72 },
          ]}
          accessibilityLabel="Filtra mezzi e livelli sulla mappa"
        >
          {!filtersOpen && <LiquidGlassBackdrop variant="floating" borderRadius={999} />}
          <Layers size={16} color={filtersOpen ? '#FFFFFF' : LIQUID_COLORS.inkPrimary} />
          <View style={[styles.layersBadge, filtersOpen && styles.layersBadgeActive]}>
            <Text style={[styles.layersCount, filtersOpen && styles.layersCountActive]}>
              {activeCount}
            </Text>
          </View>
        </Pressable>
      </View>

      {/* Search Results Dropdown */}
      {showDropdown && (
        <View style={[styles.dropdown, liquidStyles.glassCard]}>
          <LiquidGlassBackdrop variant="sheet" borderRadius={22} />
          <View style={styles.dropdownHeader}>
            <Text style={styles.dropdownTitle}>
              {query.trim().length >= 2 || trainResults.length > 0
                ? 'Risultati'
                : 'Preferiti e Recenti'}
            </Text>
            <Pressable onPress={() => setFocused(false)}>
              <Text style={styles.closeLink}>Chiudi</Text>
            </Pressable>
          </View>
          <ScrollView style={styles.dropdownScroll} keyboardShouldPersistTaps="handled">
            {query.trim().length < 2 && trainResults.length === 0 && (
              <>
                {(homePlace || workPlace) && (
                  <View style={styles.shortcutRowWrap}>
                    {homePlace && (
                      <Pressable
                        style={styles.savedChip}
                        onPress={() => {
                          setFocused(false);
                          onSelectPlaceResult(homePlace);
                        }}
                      >
                        <Home size={13} color={LIQUID_COLORS.accent} />
                        <Text numberOfLines={1} style={styles.savedChipText}>
                          Casa
                        </Text>
                      </Pressable>
                    )}
                    {workPlace && (
                      <Pressable
                        style={styles.savedChip}
                        onPress={() => {
                          setFocused(false);
                          onSelectPlaceResult(workPlace);
                        }}
                      >
                        <Briefcase size={13} color={LIQUID_COLORS.accent} />
                        <Text numberOfLines={1} style={styles.savedChipText}>
                          Lavoro
                        </Text>
                      </Pressable>
                    )}
                  </View>
                )}

                {favorites.length > 0 && (
                  <>
                    <Text style={styles.dropSubLabel}>Preferiti</Text>
                    {favorites.slice(0, 6).map((fav) => (
                      <Pressable
                        key={fav.id}
                        style={styles.resultRow}
                        onPress={() => {
                          setFocused(false);
                          onSelectFavorite?.(fav);
                        }}
                      >
                        <Star size={14} color="#EAB308" fill="#EAB308" />
                        <View style={styles.resultMain}>
                          <Text numberOfLines={1} style={styles.resultTitle}>
                            {fav.title}
                          </Text>
                          {fav.subtitle ? (
                            <Text numberOfLines={1} style={styles.resultSub}>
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
                            <X size={13} color={LIQUID_COLORS.inkSubtle} />
                          </Pressable>
                        )}
                      </Pressable>
                    ))}
                  </>
                )}

                {reminders.length > 0 && (
                  <>
                    <Text style={styles.dropSubLabel}>Promemoria attivi</Text>
                    {reminders.slice(0, 5).map((rem) => (
                      <View key={rem.id} style={styles.resultRow}>
                        <Bell size={14} color={LIQUID_COLORS.accent} />
                        <View style={styles.resultMain}>
                          <Text numberOfLines={1} style={styles.resultTitle}>
                            {rem.line} · {rem.stopName}
                          </Text>
                          <Text numberOfLines={1} style={styles.resultSub}>
                            {formatClockTime(rem.targetMs) ?? ''} {rem.destination}
                          </Text>
                        </View>
                        {onRemoveReminder && (
                          <Pressable hitSlop={8} onPress={() => onRemoveReminder(rem)}>
                            <X size={13} color={LIQUID_COLORS.inkSubtle} />
                          </Pressable>
                        )}
                      </View>
                    ))}
                  </>
                )}

                {recentSearches.length > 0 && (
                  <>
                    <Text style={styles.dropSubLabel}>Ricerche recenti</Text>
                    {recentSearches.map((rec, i) => (
                      <Pressable
                        key={`${rec.id}-${i}`}
                        style={styles.resultRow}
                        onPress={() => {
                          setFocused(false);
                          onSelectPlaceResult(rec);
                        }}
                      >
                        <Navigation2 size={15} color={LIQUID_COLORS.inkMuted} />
                        <View style={styles.resultMain}>
                          <Text numberOfLines={1} style={styles.resultTitle}>
                            {rec.name}
                          </Text>
                          {rec.subtitle ? (
                            <Text numberOfLines={1} style={styles.resultSub}>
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
                <Text style={styles.dropSubLabel}>Treni</Text>
                {trainResults.map((tr) => {
                  const opLogo = resolveOperatorLogo({
                    vehicleType: 'train',
                    line: tr.line,
                    feedId: tr.feedId,
                  });
                  const opIcon = getBundledOperatorIcon(opLogo?.key);
                  return (
                    <Pressable
                      key={`tr-${tr.feedId}-${tr.trainNumber}`}
                      style={styles.resultRow}
                      onPress={() => {
                        setFocused(false);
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
                          <View
                            style={[
                              styles.trainPill,
                              { backgroundColor: tr.cancelled ? '#DC2626' : '#00695C' },
                            ]}
                          >
                            <Text style={styles.trainPillText}>{tr.line}</Text>
                          </View>
                          <Text
                            style={[
                              styles.resultSub,
                              tr.cancelled && { color: '#B91C1C', fontWeight: '700' },
                            ]}
                          >
                            {tr.cancelled
                              ? tr.anomalyType || 'Soppresso'
                              : tr.arrived
                                ? 'Arrivato'
                                : 'Orario live'}
                          </Text>
                        </View>
                        <Text numberOfLines={1} style={styles.resultTitle}>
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
                style={styles.resultRow}
                onPress={() => {
                  setFocused(false);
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
                  <Text numberOfLines={1} style={styles.resultTitle}>
                    Linea {l.line} · {l.longName || l.city}
                  </Text>
                  <Text numberOfLines={1} style={styles.resultSub}>
                    {[l.operator, l.city, l.liveCount > 0 ? `${l.liveCount} live` : '']
                      .filter(Boolean)
                      .join(' · ')}
                  </Text>
                </View>
              </Pressable>
            ))}

            {results?.stops?.map((s) => (
              <Pressable
                key={`stop-${s.feedId}-${s.stopId}`}
                style={styles.resultRow}
                onPress={() => {
                  setFocused(false);
                  onSelectStopResult(s);
                }}
              >
                <Compass size={15} color="#0F766E" />
                <View style={styles.resultMain}>
                  <Text numberOfLines={1} style={styles.resultTitle}>
                    {s.stopName}
                  </Text>
                  <Text numberOfLines={1} style={styles.resultSub}>
                    {[s.stopCode ? `#${s.stopCode}` : '', s.desc || s.feedId]
                      .filter(Boolean)
                      .join(' · ')}
                  </Text>
                </View>
              </Pressable>
            ))}

            {results?.vehicles?.map((v) => (
              <Pressable
                key={`veh-${v.id}`}
                style={styles.resultRow}
                onPress={() => {
                  setFocused(false);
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
                  <Text numberOfLines={1} style={styles.resultTitle}>
                    {v.callsign}
                  </Text>
                  <Text numberOfLines={1} style={styles.resultSub}>
                    {[v.meta?.operator, v.meta?.destination || v.meta?.city]
                      .filter(Boolean)
                      .join(' · ')}
                  </Text>
                </View>
              </Pressable>
            ))}

            {results?.places?.map((p) => (
              <Pressable
                key={`place-${p.id}`}
                style={styles.resultRow}
                onPress={() => {
                  setFocused(false);
                  onSelectPlaceResult(p);
                }}
              >
                <Navigation2 size={15} color={LIQUID_COLORS.accent} />
                <View style={styles.resultMain}>
                  <Text numberOfLines={1} style={styles.resultTitle}>
                    {p.name}
                  </Text>
                  {p.subtitle ? (
                    <Text numberOfLines={1} style={styles.resultSub}>
                      {p.subtitle}
                    </Text>
                  ) : null}
                </View>
              </Pressable>
            ))}
          </ScrollView>
        </View>
      )}

      {/* Unified Web-identical Liquid Glass Modal for Vehicles, Services, Map Style & Regions */}
      <Modal
        visible={filtersOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setFiltersOpen(false)}
      >
        <Pressable style={styles.modalBackdrop} onPress={() => setFiltersOpen(false)}>
          <Pressable style={styles.modalCard} onPress={() => {}}>
            <LiquidGlassBackdrop variant="sheet" borderRadius={28} />
            <View style={styles.modalHeader}>
              <View>
                <Text style={styles.modalTitle}>Mezzi e livelli</Text>
                <Text style={styles.modalSub}>
                  {totalInViewport.toLocaleString('it-IT')} mezzi live · {activeCount} attivi
                </Text>
              </View>
              <Pressable
                onPress={() => setFiltersOpen(false)}
                style={styles.modalCloseBtn}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel="Chiudi filtri mezzi"
              >
                <X size={16} color={LIQUID_COLORS.inkMuted} />
              </Pressable>
            </View>

            <ScrollView style={{ maxHeight: 500 }} showsVerticalScrollIndicator={false}>
              {/* 3-column Monochrome Vehicle Categories matching Apple Maps */}
              <Text style={styles.sectionLabel}>Mezzi</Text>
              <View style={styles.vehicleGrid3}>
                {ALL_VEHICLE_TYPES.map((t) => {
                  const active = enabledTypes.has(t);
                  const glyphColor = active ? LIQUID_COLORS.inkPrimary : LIQUID_COLORS.inkSubtle;
                  return (
                    <Pressable
                      key={t}
                      onPress={() => onToggleType(t)}
                      style={({ pressed }) => [
                        styles.vehicleGridBtn,
                        active ? styles.vehicleGridBtnActive : styles.vehicleGridBtnInactive,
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
                          active ? styles.vehicleGridTextActive : styles.vehicleGridTextInactive,
                        ]}
                      >
                        {SHORT_VEHICLE_LABELS[t]}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>

              {/* 2-column Services & Layers with Progressive Disclosure */}
              <View style={styles.sectionDivider}>
                <View style={styles.sectionHeaderRow}>
                  <Text style={[styles.sectionLabel, { marginBottom: 0 }]}>Livelli mappa</Text>
                  <Pressable
                    onPress={() => setShowAllLayers((v) => !v)}
                    hitSlop={8}
                    style={({ pressed }) => [styles.moreLayersBtn, pressed && { opacity: 0.7 }]}
                    accessibilityRole="button"
                    accessibilityLabel={
                      showAllLayers ? 'Mostra meno livelli' : 'Mostra altri livelli'
                    }
                  >
                    <Text style={styles.moreLayersText}>
                      {showAllLayers
                        ? 'Meno'
                        : activeSecondaryCount > 0
                          ? `Altri (${activeSecondaryCount})`
                          : 'Altri'}
                    </Text>
                    {showAllLayers ? (
                      <ChevronUp size={14} color={LIQUID_COLORS.accent} />
                    ) : (
                      <ChevronDown size={14} color={LIQUID_COLORS.accent} />
                    )}
                  </Pressable>
                </View>
                <View style={[styles.serviceGrid2, { marginTop: 10 }]}>
                  {(showAllLayers ? OVERLAY_CHIPS : primaryOverlays).map((o) => {
                    const active = overlays[o.key];
                    const iconCol = active ? '#FFFFFF' : LIQUID_COLORS.inkMuted;
                    return (
                      <Pressable
                        key={o.key}
                        onPress={() => onToggleOverlay(o.key)}
                        style={({ pressed }) => [
                          styles.serviceGridBtn,
                          active ? styles.serviceGridBtnActive : styles.serviceGridBtnInactive,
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
                            active ? styles.serviceGridTextActive : styles.serviceGridTextInactive,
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
              <View style={styles.sectionDivider}>
                {onChangeMapStyle && (
                  <View style={{ marginBottom: 12 }}>
                    <Text style={styles.sectionLabel}>Stile mappa</Text>
                    <View style={liquidStyles.glassWell}>
                      {(
                        [
                          { id: 'normal', label: 'Normale' },
                          { id: 'satellite', label: 'Satellite' },
                          { id: '3d', label: '3D' },
                        ] as Array<{ id: MobileMapStyle; label: string }>
                      ).map((opt) => {
                        const active = mapStyle === opt.id;
                        return (
                          <Pressable
                            key={opt.id}
                            onPress={() => onChangeMapStyle(opt.id)}
                            style={[styles.wellSegItem, active && liquidStyles.activeSeg]}
                            accessibilityRole="button"
                            accessibilityState={{ selected: active }}
                          >
                            <Text style={[styles.wellSegText, active && styles.wellSegTextActive]}>
                              {opt.label}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>
                  </View>
                )}

                <Text style={styles.sectionLabel}>Fluidità</Text>
                <View style={liquidStyles.glassWell}>
                  {(['normal', 'fast', 'livesim'] as VehicleTrackingMode[]).map((mode) => {
                    const active = trackingMode === mode;
                    return (
                      <Pressable
                        key={mode}
                        onPress={() => onChangeTrackingMode(mode)}
                        style={[styles.wellSegItem, active && liquidStyles.activeSeg]}
                        accessibilityRole="button"
                        accessibilityState={{ selected: active }}
                      >
                        <Text style={[styles.wellSegText, active && styles.wellSegTextActive]}>
                          {mode === 'normal'
                            ? 'Normale'
                            : mode === 'fast'
                              ? 'Fast'
                              : 'LiveSim'}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>

              <View style={styles.sectionDivider}>
                <Text style={styles.sectionLabel}>Città rapide</Text>
                <View style={styles.wrapRow}>
                  {REGION_PRESETS.map((r) => (
                    <Pressable
                      key={r.label}
                      style={({ pressed }) => [styles.cityChip, pressed && { opacity: 0.72 }]}
                      onPress={() => {
                        setFiltersOpen(false);
                        onSelectRegion(r);
                      }}
                    >
                      <Text style={styles.cityChipLabel}>{r.label}</Text>
                    </Pressable>
                  ))}
                </View>
              </View>

              {favorites.length > 0 && (
                <View style={styles.sectionDivider}>
                  <Text style={styles.sectionLabel}>Preferiti ({favorites.length})</Text>
                  <View style={{ gap: 6 }}>
                    {favorites.map((fav) => (
                      <Pressable
                        key={`modal-${fav.id}`}
                        style={styles.modalFavRow}
                        onPress={() => {
                          setFiltersOpen(false);
                          onSelectFavorite?.(fav);
                        }}
                      >
                        <Star size={14} color="#EAB308" fill="#EAB308" />
                        <View style={{ flex: 1, minWidth: 0 }}>
                          <Text numberOfLines={1} style={styles.resultTitle}>
                            {fav.title}
                          </Text>
                          {fav.subtitle ? (
                            <Text numberOfLines={1} style={styles.resultSub}>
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
                            <X size={13} color={LIQUID_COLORS.inkSubtle} />
                          </Pressable>
                        )}
                      </Pressable>
                    ))}
                  </View>
                </View>
              )}
            </ScrollView>
          </Pressable>
        </Pressable>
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
  searchCard: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    height: 44,
    paddingHorizontal: 14,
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
  liveCountWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingLeft: 4,
  },
  liveDot: {
    width: 7,
    height: 7,
    borderRadius: 999,
  },
  liveCountText: {
    fontFamily: LIQUID_FONT,
    fontSize: 12,
    fontWeight: '600',
    color: LIQUID_COLORS.inkSecondary,
    fontVariant: ['tabular-nums'],
  },
  layersPill: {
    height: 44,
    paddingHorizontal: 13,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  layersPillActive: {
    backgroundColor: LIQUID_COLORS.accent,
    borderColor: LIQUID_COLORS.accent,
  },
  layersBadge: {
    borderRadius: 999,
    backgroundColor: 'rgba(15,23,42,0.07)',
    paddingHorizontal: 6,
    paddingVertical: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  layersBadgeActive: {
    backgroundColor: 'rgba(255,255,255,0.25)',
  },
  layersCount: {
    fontFamily: LIQUID_FONT,
    fontSize: 10.5,
    fontWeight: '600',
    color: LIQUID_COLORS.inkPrimary,
    fontVariant: ['tabular-nums'],
  },
  layersCountActive: {
    color: '#FFFFFF',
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
    borderRadius: 22,
    backgroundColor: 'rgba(255,255,255,0.88)',
    borderColor: 'rgba(255,255,255,0.85)',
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
    backgroundColor: 'rgba(15,23,42,0.10)',
    justifyContent: 'flex-end',
    paddingHorizontal: 12,
    paddingBottom: 14,
  },
  modalCard: {
    backgroundColor: Platform.OS === 'android' ? '#FFFFFF' : 'rgba(255,255,255,0.90)',
    borderRadius: 28,
    padding: 18,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.88)',
    shadowColor: '#0F172A',
    shadowOpacity: 0.22,
    shadowRadius: 28,
    shadowOffset: { width: 0, height: 10 },
    elevation: 16,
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
    borderRadius: 16,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    paddingHorizontal: 8,
    paddingVertical: 8,
  },
  vehicleGridBtnActive: {
    backgroundColor: Platform.OS === 'android' ? '#FFFFFF' : 'rgba(255,255,255,0.95)',
    borderColor: 'rgba(15,23,42,0.10)',
    shadowColor: '#0F172A',
    shadowOpacity: 0.08,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 1 },
    elevation: Platform.OS === 'android' ? 0 : 2,
  },
  vehicleGridBtnInactive: {
    backgroundColor: 'rgba(15,23,42,0.045)',
    borderColor: 'transparent',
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
    borderRadius: 16,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  serviceGridBtnActive: {
    backgroundColor: '#1D1D1F',
    borderColor: '#1D1D1F',
    shadowColor: '#0F172A',
    shadowOpacity: 0.12,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 1 },
    elevation: 2,
  },
  serviceGridBtnInactive: {
    backgroundColor: 'rgba(15,23,42,0.045)',
    borderColor: 'transparent',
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
  wellSegItem: {
    flex: 1,
    minHeight: 38,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 8,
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
    backgroundColor: 'rgba(15,23,42,0.045)',
    borderWidth: 1,
    borderColor: 'rgba(15,23,42,0.07)',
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
  trainPill: {
    borderRadius: 5,
    paddingHorizontal: 6,
    paddingVertical: 1.5,
  },
  trainPillText: {
    color: '#FFFFFF',
    fontSize: 10.5,
    fontWeight: '800',
  },
  modalFavRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    paddingHorizontal: 11,
    paddingVertical: 8,
    borderRadius: 12,
    backgroundColor: 'rgba(15,23,42,0.04)',
    borderWidth: 1,
    borderColor: 'rgba(15,23,42,0.06)',
  },
});
