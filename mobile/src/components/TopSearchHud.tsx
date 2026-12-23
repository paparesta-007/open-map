import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {
  Bell,
  Briefcase,
  CalendarClock,
  Compass,
  Home,
  Layers,
  Navigation2,
  Route,
  Search,
  Star,
  X,
} from 'lucide-react-native';
import {
  ALL_VEHICLE_TYPES,
  CATEGORY_THEMES,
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
import { LIQUID_COLORS, liquidStyles } from '../theme/liquidGlass';
import { CompactLineBadge, CompactOperatorBadge } from './CompactBadges';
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
  onOpenTripPlanner: () => void;
  onOpenTimetable: () => void;
  onOpenNearby: () => void;
}

const OVERLAY_CHIPS: Array<{ key: keyof MobileOverlaysState; label: string }> = [
  { key: 'airports', label: 'Aeroporti' },
  { key: 'parking', label: 'Parcheggi' },
  { key: 'fuel', label: 'Carburante' },
  { key: 'micromobility', label: 'Sharing' },
  { key: 'webcams', label: 'Webcam' },
  { key: 'ev', label: 'Colonnine EV' },
  { key: 'air', label: 'Qualità Aria' },
  { key: 'traffic', label: 'Traffico' },
  { key: 'alerts', label: 'Allerte' },
  { key: 'essentials', label: 'Farmacie / DAE' },
  { key: 'locker', label: 'Locker' },
];

export function TopSearchHud({
  topInset,
  viewportCenter,
  enabledTypes,
  onToggleType,
  overlays,
  onToggleOverlay,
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
  onOpenTripPlanner,
  onOpenTimetable,
  onOpenNearby,
}: TopSearchHudProps) {
  const [query, setQuery] = useState('');
  const [focused, setFocused] = useState(false);
  const [loading, setLoading] = useState(false);
  const [results, setResults] = useState<UnifiedSearchResponse | null>(null);
  const [trainResults, setTrainResults] = useState<TopTrainSearchResult[]>([]);
  const [filtersOpen, setFiltersOpen] = useState(false);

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
    if (trimmed.length < 2 && !looksLikeTrainNumber) {
      setResults(null);
      setTrainResults([]);
      setLoading(false);
      return;
    }
    const ctrl = new AbortController();
    setLoading(true);
    const timer = setTimeout(async () => {
      try {
        const [res, trainRes] = await Promise.all([
          trimmed.length >= 2
            ? apiClient.searchUnified(
                trimmed,
                { lat: viewportCenter.lat, lon: viewportCenter.lon, limit: 8 },
                ctrl.signal,
              )
            : Promise.resolve(null),
          looksLikeTrainNumber
            ? fetch(`${API_HTTP_BASE}/api/trains/search?q=${encodeURIComponent(trimmed)}`, {
                signal: ctrl.signal,
              }).catch(() => null)
            : Promise.resolve(null),
        ]);
        if (res) setResults(res);
        else setResults(null);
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
  const activeCount = enabledTypes.size;

  return (
    <View style={[styles.container, { top: Math.max(8, topInset + 6) }]} pointerEvents="box-none">
      {/* Row 1: Browser-identical full-pill Search Bar + [Layers] {count} Pill */}
      <View style={styles.topRow} pointerEvents="box-none">
        <View style={[styles.searchCard, liquidStyles.floatingIsland]}>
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
              hitSlop={8}
              style={styles.clearBtn}
            >
              <X size={12} color={LIQUID_COLORS.inkMuted} />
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
          style={[styles.layersPill, liquidStyles.floatingIsland]}
          accessibilityLabel="Filtri mezzi e layer"
        >
          <Layers size={15} color={LIQUID_COLORS.inkPrimary} />
          <Text style={styles.layersCount}>{activeCount}</Text>
        </Pressable>
      </View>

      {/* Row 2: Browser-identical compact floating pills — Percorsi | Vicino | Orari */}
      <View style={styles.quickPillRow} pointerEvents="box-none">
        <View style={[styles.quickGroup, liquidStyles.floatingIsland]}>
          <Pressable style={styles.quickBtn} onPress={onOpenTripPlanner}>
            <Route size={14} color={LIQUID_COLORS.inkPrimary} />
            <Text style={styles.quickBtnText}>Percorsi</Text>
          </Pressable>
          <View style={styles.quickDivider} />
          <Pressable style={styles.quickBtn} onPress={onOpenNearby}>
            <Compass size={14} color={LIQUID_COLORS.inkPrimary} />
            <Text style={styles.quickBtnText}>Vicino</Text>
          </Pressable>
          <View style={styles.quickDivider} />
          <Pressable style={styles.quickBtn} onPress={onOpenTimetable}>
            <CalendarClock size={14} color={LIQUID_COLORS.inkPrimary} />
            <Text style={styles.quickBtnText}>Orari</Text>
          </Pressable>
        </View>
      </View>

      {/* Search Results Dropdown */}
      {showDropdown && (
        <View style={[styles.dropdown, liquidStyles.glassCard]}>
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

      {/* Filtri, Layer, Tracking & Città Modal */}
      <Modal
        visible={filtersOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setFiltersOpen(false)}
      >
        <Pressable style={styles.modalBackdrop} onPress={() => setFiltersOpen(false)}>
          <Pressable style={styles.modalCard} onPress={() => {}}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Mezzi, Layer e Città</Text>
              <Pressable
                onPress={() => setFiltersOpen(false)}
                style={styles.modalCloseBtn}
                hitSlop={8}
              >
                <X size={16} color={LIQUID_COLORS.inkSecondary} />
              </Pressable>
            </View>

            <ScrollView style={{ maxHeight: 460 }} showsVerticalScrollIndicator={false}>
              <Text style={styles.sectionLabel}>Mezzi in mappa</Text>
              <View style={styles.wrapRow}>
                {ALL_VEHICLE_TYPES.map((t) => {
                  const active = enabledTypes.has(t);
                  const theme = CATEGORY_THEMES[t];
                  return (
                    <Pressable
                      key={t}
                      onPress={() => onToggleType(t)}
                      style={[
                        styles.pillChoice,
                        active && { backgroundColor: theme.hex, borderColor: theme.hex },
                      ]}
                    >
                      <Text style={[styles.pillChoiceText, active && { color: '#FFFFFF' }]}>
                        {theme.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>

              <Text style={styles.sectionLabel}>Punti & Layer extra</Text>
              <View style={styles.wrapRow}>
                {OVERLAY_CHIPS.map((o) => {
                  const active = overlays[o.key];
                  return (
                    <Pressable
                      key={o.key}
                      onPress={() => onToggleOverlay(o.key)}
                      style={[styles.pillChoice, active && styles.pillChoiceActive]}
                    >
                      <Text
                        style={[
                          styles.pillChoiceText,
                          active && styles.pillChoiceTextActive,
                        ]}
                      >
                        {o.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>

              <Text style={styles.sectionLabel}>Frequenza & Simulazione</Text>
              <View style={styles.wrapRow}>
                {(['normal', 'fast', 'livesim'] as VehicleTrackingMode[]).map((mode) => (
                  <Pressable
                    key={mode}
                    onPress={() => onChangeTrackingMode(mode)}
                    style={[styles.pillChoice, trackingMode === mode && styles.pillChoiceActive]}
                  >
                    <Text
                      style={[
                        styles.pillChoiceText,
                        trackingMode === mode && styles.pillChoiceTextActive,
                      ]}
                    >
                      {mode === 'normal'
                        ? 'Normale'
                        : mode === 'fast'
                          ? 'Veloce'
                          : 'LiveSim GTFS'}
                    </Text>
                  </Pressable>
                ))}
              </View>

              <Text style={styles.sectionLabel}>Vai alla città o regione</Text>
              <View style={styles.wrapRow}>
                {REGION_PRESETS.map((r) => (
                  <Pressable
                    key={r.label}
                    style={styles.cityChip}
                    onPress={() => {
                      setFiltersOpen(false);
                      onSelectRegion(r);
                    }}
                  >
                    <Text style={styles.cityChipLabel}>{r.label}</Text>
                  </Pressable>
                ))}
              </View>

              {favorites.length > 0 && (
                <>
                  <Text style={styles.sectionLabel}>Preferiti salvati ({favorites.length})</Text>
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
                </>
              )}
            </ScrollView>
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}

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
    height: 42,
    paddingHorizontal: 14,
  },
  searchInput: {
    flex: 1,
    fontSize: 14,
    color: LIQUID_COLORS.inkPrimary,
    paddingVertical: 0,
  },
  clearBtn: {
    width: 20,
    height: 20,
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
    fontSize: 12,
    fontWeight: '700',
    color: LIQUID_COLORS.inkSecondary,
    fontVariant: ['tabular-nums'],
  },
  layersPill: {
    height: 42,
    paddingHorizontal: 13,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  layersCount: {
    fontSize: 13,
    fontWeight: '700',
    color: LIQUID_COLORS.inkPrimary,
    fontVariant: ['tabular-nums'],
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
    maxHeight: 320,
    overflow: 'hidden',
    backgroundColor: 'rgba(255,255,255,0.92)',
  },
  dropdownHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: LIQUID_COLORS.borderSubtle,
  },
  dropdownTitle: {
    fontSize: 11,
    fontWeight: '700',
    color: LIQUID_COLORS.inkMuted,
    textTransform: 'uppercase',
    letterSpacing: 0.4,
  },
  closeLink: {
    fontSize: 12.5,
    fontWeight: '600',
    color: LIQUID_COLORS.accent,
  },
  dropdownScroll: {
    maxHeight: 272,
  },
  resultRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'rgba(15,23,42,0.05)',
  },
  resultMain: {
    flex: 1,
    minWidth: 0,
  },
  resultTitle: {
    fontSize: 13.5,
    fontWeight: '600',
    color: LIQUID_COLORS.inkPrimary,
  },
  resultSub: {
    fontSize: 11.5,
    color: LIQUID_COLORS.inkMuted,
    marginTop: 1,
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(15,23,42,0.38)',
    justifyContent: 'center',
    padding: 18,
  },
  modalCard: {
    backgroundColor: 'rgba(255,255,255,0.94)',
    borderRadius: 24,
    padding: 18,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.90)',
    shadowColor: '#0F172A',
    shadowOpacity: 0.16,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: 8 },
    elevation: 14,
  },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
  },
  modalTitle: {
    fontSize: 17,
    fontWeight: '700',
    color: LIQUID_COLORS.inkPrimary,
  },
  modalCloseBtn: {
    width: 30,
    height: 30,
    borderRadius: 999,
    backgroundColor: 'rgba(15,23,42,0.06)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  sectionLabel: {
    fontSize: 11,
    fontWeight: '700',
    color: LIQUID_COLORS.inkMuted,
    marginTop: 12,
    marginBottom: 7,
    textTransform: 'uppercase',
    letterSpacing: 0.4,
  },
  wrapRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 7,
  },
  pillChoice: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
    backgroundColor: 'rgba(15,23,42,0.055)',
    borderWidth: 1,
    borderColor: 'rgba(15,23,42,0.07)',
  },
  pillChoiceActive: {
    backgroundColor: LIQUID_COLORS.pillActive,
    borderColor: LIQUID_COLORS.pillActive,
  },
  pillChoiceText: {
    fontSize: 12.5,
    fontWeight: '600',
    color: LIQUID_COLORS.inkSecondary,
  },
  pillChoiceTextActive: {
    color: '#FFFFFF',
  },
  cityChip: {
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: 12,
    backgroundColor: 'rgba(15,23,42,0.045)',
    borderWidth: 1,
    borderColor: 'rgba(15,23,42,0.07)',
  },
  cityChipLabel: {
    fontSize: 12.5,
    fontWeight: '600',
    color: LIQUID_COLORS.inkPrimary,
  },
  shortcutRowWrap: {
    flexDirection: 'row',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'rgba(15,23,42,0.06)',
  },
  savedChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: 'rgba(0,122,255,0.08)',
  },
  savedChipText: {
    fontSize: 12.5,
    fontWeight: '700',
    color: LIQUID_COLORS.accent,
  },
  dropSubLabel: {
    fontSize: 10.5,
    fontWeight: '700',
    color: LIQUID_COLORS.inkMuted,
    textTransform: 'uppercase',
    letterSpacing: 0.4,
    paddingHorizontal: 14,
    paddingTop: 9,
    paddingBottom: 3,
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
