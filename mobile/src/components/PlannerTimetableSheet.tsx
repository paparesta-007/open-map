import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {
  ArrowLeft,
  ArrowUpDown,
  Camera,
  Clock,
  Compass,
  Fuel,
  LocateFixed,
  MapPin,
  ParkingSquare,
  Plane,
  Route,
  Sparkles,
  X,
  Zap,
} from 'lucide-react-native';
import {
  formatClockTime,
  formatCompactMinutes,
  groupTimetableStops,
  resolveOperatorLogo,
  resolveTripLegVisual,
  type AirportBoardResponse,
  type AirportPin,
  type EnvironmentPointSummary,
  type EverydayPoiRecord,
  type FuelStationRecord,
  type LineMapFocus,
  type LineSearchResult,
  type LineTimetableResponse,
  type MicromobilityRecord,
  type NearbyHubResponse,
  type ParkingRecord,
  type PlaceSearchResult,
  type StopSelection,
  type TimetableTarget,
  type TripModeFilter,
  type TripOption,
  type TripPlanResponse,
  type TripPlannerPoint,
  type TripSortMode,
  type WebcamRecord,
} from '@livetracking/shared';
import { API_HTTP_BASE, apiClient } from '../api';
import { getBundledOperatorIcon } from '../assets/operatorIcons';
import { planTripLocally } from '../utils/localTripPlanner';
import { CompactLineBadge } from './CompactBadges';
import { DraggableBottomSheet } from './DraggableBottomSheet';
import type { ScheduledTripSelection } from './StopArrivalsSheet';

// ---------------------------------------------------------------------------
// 1. Compact Multimodal A -> B Trip Planner Sheet
// ---------------------------------------------------------------------------

interface TripPlannerSheetProps {
  visible: boolean;
  from: TripPlannerPoint | null;
  to: TripPlannerPoint | null;
  viewportCenter: { lat: number; lon: number };
  onChangeFrom: (p: TripPlannerPoint | null) => void;
  onChangeTo: (p: TripPlannerPoint | null) => void;
  onSelectedOptionChange: (opt: TripOption | null) => void;
  onRequestCurrentLocation: () => Promise<TripPlannerPoint | null>;
  onSelectVehicleById: (vehicleId: string) => void;
  onClose: () => void;
}

export function TripPlannerSheet({
  visible,
  from,
  to,
  viewportCenter,
  onChangeFrom,
  onChangeTo,
  onSelectedOptionChange,
  onRequestCurrentLocation,
  onSelectVehicleById,
  onClose,
}: TripPlannerSheetProps) {
  const [editingField, setEditingField] = useState<'from' | 'to' | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [suggestions, setSuggestions] = useState<PlaceSearchResult[]>([]);
  const [searching, setSearching] = useState(false);

  const [mode, setMode] = useState<TripModeFilter>('all');
  const [sort, setSort] = useState<TripSortMode>('recommended');
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [planData, setPlanData] = useState<TripPlanResponse | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  useEffect(() => {
    const q = searchQuery.trim();
    if (!editingField || q.length < 2) {
      setSuggestions([]);
      setSearching(false);
      return;
    }
    const ctrl = new AbortController();
    setSearching(true);
    const t = setTimeout(async () => {
      try {
        const res = await apiClient.searchUnified(
          q,
          { lat: viewportCenter.lat, lon: viewportCenter.lon, limit: 7 },
          ctrl.signal,
        );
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
        setSuggestions(list.slice(0, 8));
      } catch {
        // ignore abort
      } finally {
        setSearching(false);
      }
    }, 220);
    return () => {
      ctrl.abort();
      clearTimeout(t);
    };
  }, [editingField, searchQuery, viewportCenter.lat, viewportCenter.lon]);

  useEffect(() => {
    if (!visible || !from || !to) {
      setPlanData(null);
      setSelectedId(null);
      onSelectedOptionChange(null);
      return;
    }
    const ctrl = new AbortController();
    setLoading(true);
    setErrorMsg(null);
    planTripLocally({
      from,
      to,
      mode,
      sort,
      signal: ctrl.signal,
    })
      .then((res) => {
        setPlanData(res);
        const best =
          res.options.find((o) => o.id === res.recommendedOptionId) ?? res.options[0] ?? null;
        setSelectedId(best?.id ?? null);
        onSelectedOptionChange(best);
      })
      .catch(() => {
        setErrorMsg('Nessun percorso trovato tra i punti selezionati.');
      })
      .finally(() => setLoading(false));
    return () => ctrl.abort();
  }, [visible, from, to, mode, sort, onSelectedOptionChange]);

  const selectedOption = useMemo(
    () => (planData?.options ?? []).find((o) => o.id === selectedId) ?? null,
    [planData?.options, selectedId],
  );

  const cycleSort = useCallback(() => {
    const order: TripSortMode[] = ['recommended', 'fastest', 'fewest_transfers', 'cheapest'];
    const nextIdx = (order.indexOf(sort) + 1) % order.length;
    setSort(order[nextIdx]);
  }, [sort]);

  const sortLabel =
    sort === 'fastest'
      ? 'Più veloce'
      : sort === 'fewest_transfers'
        ? 'Meno cambi'
        : sort === 'cheapest'
          ? 'Economico'
          : 'Consigliato';

  if (!visible) return null;

  const headerNode = (
    <View style={styles.appleHead}>
      <View style={styles.appleTopRow}>
        <Text style={styles.appleTitle}>Percorso</Text>
        <View style={styles.rowGap5}>
          {loading && <ActivityIndicator size="small" color="#8E8E93" />}
          <Pressable
            onPress={async () => {
              const pt = await onRequestCurrentLocation();
              if (pt) onChangeFrom(pt);
            }}
            style={styles.appleIconBtn}
            accessibilityLabel="Usa posizione attuale"
          >
            <LocateFixed size={15} color="#007AFF" />
          </Pressable>
          <Pressable onPress={onClose} style={styles.appleIconBtn} accessibilityLabel="Chiudi">
            <X size={15} color="#636366" />
          </Pressable>
        </View>
      </View>

      {/* Apple Maps stacked From / To container */}
      <View style={styles.appleRouteCard}>
        <View style={styles.appleRouteCol}>
          <Pressable
            onPress={() => {
              setEditingField('from');
              setSearchQuery(from?.name || '');
            }}
            style={styles.appleRouteRow}
          >
            <View style={styles.dotOrigin} />
            <Text
              numberOfLines={1}
              style={[styles.appleRouteText, !from?.name && styles.appleRoutePlaceholder]}
            >
              {from?.name || 'Partenza'}
            </Text>
          </Pressable>
          <View style={styles.appleHairline} />
          <Pressable
            onPress={() => {
              setEditingField('to');
              setSearchQuery(to?.name || '');
            }}
            style={styles.appleRouteRow}
          >
            <View style={styles.dotDest} />
            <Text
              numberOfLines={1}
              style={[styles.appleRouteText, !to?.name && styles.appleRoutePlaceholder]}
            >
              {to?.name || 'Destinazione'}
            </Text>
          </Pressable>
        </View>

        <Pressable
          onPress={() => {
            const prevFrom = from;
            onChangeFrom(to);
            onChangeTo(prevFrom);
          }}
          style={styles.appleSwapBtn}
          accessibilityLabel="Inverti partenza e arrivo"
        >
          <ArrowUpDown size={14} color="#636366" />
        </Pressable>
      </View>

      {/* Compact Apple Segmented Mode Control */}
      <View style={styles.appleSegmented}>
        {(
          [
            { id: 'all', label: 'Tutti' },
            { id: 'transit', label: 'Mezzi' },
            { id: 'car', label: 'Auto' },
            { id: 'bike', label: 'Bici' },
            { id: 'walk', label: 'Piedi' },
          ] as Array<{ id: TripModeFilter; label: string }>
        ).map((m) => {
          const active = mode === m.id;
          return (
            <Pressable
              key={m.id}
              onPress={() => setMode(m.id)}
              style={[styles.appleSegItem, active && styles.appleSegItemActive]}
            >
              <Text style={[styles.appleSegText, active && styles.appleSegTextActive]}>
                {m.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );

  return (
    <DraggableBottomSheet visible={visible} initialSnap="half" onClose={onClose} header={headerNode}>
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.appleBodyContent}
        keyboardShouldPersistTaps="handled"
      >
        {editingField && (
          <View style={styles.applePickerBox}>
            <View style={styles.appleSearchRow}>
              <TextInput
                autoFocus
                value={searchQuery}
                onChangeText={setSearchQuery}
                placeholder={
                  editingField === 'from' ? 'Cerca partenza...' : 'Cerca destinazione...'
                }
                placeholderTextColor="#8E8E93"
                style={styles.appleSearchInput}
              />
              {searching && <ActivityIndicator size="small" color="#8E8E93" />}
              <Pressable onPress={() => setEditingField(null)} hitSlop={8}>
                <Text style={styles.appleActionText}>Fine</Text>
              </Pressable>
            </View>
            {suggestions.map((item, idx) => (
              <Pressable
                key={`${item.id}-${idx}`}
                style={styles.appleSuggestRow}
                onPress={() => {
                  const pt: TripPlannerPoint = {
                    lat: item.lat,
                    lon: item.lon,
                    name: item.name,
                    stopId: item.stopId,
                    feedId: item.feedId,
                  };
                  if (editingField === 'from') onChangeFrom(pt);
                  else onChangeTo(pt);
                  setEditingField(null);
                  setSearchQuery('');
                }}
              >
                <MapPin size={14} color="#8E8E93" />
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text numberOfLines={1} style={styles.applePrimaryText}>
                    {item.name}
                  </Text>
                  {item.subtitle ? (
                    <Text numberOfLines={1} style={styles.appleSecondaryText}>
                      {item.subtitle}
                    </Text>
                  ) : null}
                </View>
              </Pressable>
            ))}
          </View>
        )}

        {/* Section Header + Compact Sort Toggle */}
        {(planData?.options?.length ?? 0) > 0 && (
          <View style={styles.appleSectionBar}>
            <Text style={styles.appleSectionLabel}>
              {planData!.options.length}{' '}
              {planData!.options.length === 1 ? 'PERCORSO' : 'PERCORSI'}
            </Text>
            <Pressable onPress={cycleSort} style={styles.appleSortBtn}>
              <Text style={styles.appleSortText}>{sortLabel} ▾</Text>
            </Pressable>
          </View>
        )}

        {errorMsg ? <Text style={styles.appleSecondaryText}>{errorMsg}</Text> : null}

        {!loading && from && to && (planData?.options?.length ?? 0) === 0 && !errorMsg && (
          <Text style={styles.appleSecondaryText}>
            Nessun percorso trovato per questa modalità.
          </Text>
        )}

        {(planData?.options ?? []).map((opt) => {
          const active = opt.id === selectedId;
          const durMin = Math.max(1, Math.round(opt.totalDurationSec / 60));
          const distKm = (opt.totalDistanceMeters / 1000).toFixed(1);
          return (
            <Pressable
              key={opt.id}
              onPress={() => {
                setSelectedId(opt.id);
                onSelectedOptionChange(opt);
              }}
              style={[styles.appleOptionRow, active && styles.appleOptionRowActive]}
            >
              <View style={styles.appleOptionTop}>
                <View style={styles.appleOptionLeft}>
                  <Text style={styles.appleDuration}>
                    {durMin} <Text style={styles.appleDurationUnit}>min ({opt.transfers})</Text>
                  </Text>
                  <Text style={styles.appleClockRange}>
                    {formatClockTime(opt.departureMs)} – {formatClockTime(opt.arrivalMs)}
                  </Text>
                </View>
                <Text style={styles.appleMetaRight}>
                  {distKm} km · {opt.transfers === 0 ? 'Diretto' : `${opt.transfers} cambi`}
                </Text>
              </View>

              {/* Compact Leg Chain */}
              <View style={styles.legBadgesRow}>
                {opt.legs.map((leg, lIdx) => {
                  if (leg.mode === 'walk') {
                    return (
                      <Text key={lIdx} style={styles.appleWalkPill}>
                        A piedi {Math.max(1, Math.round(leg.durationSec / 60))}m
                      </Text>
                    );
                  }
                  if (leg.mode === 'car' || leg.mode === 'bike') {
                    return (
                      <Text key={lIdx} style={styles.appleWalkPill}>
                        {leg.mode === 'car' ? 'Auto' : 'Bici'} · {distKm} km
                      </Text>
                    );
                  }
                  const vis = resolveTripLegVisual(leg);
                  return (
                    <View
                      key={lIdx}
                      style={[styles.miniLineChip, { backgroundColor: vis.lineBg }]}
                    >
                      <Text style={[styles.miniLineText, { color: vis.lineFg }]}>
                        {vis.lineCode || leg.mode}
                      </Text>
                    </View>
                  );
                })}
              </View>

              {/* Inline Compact Steps for Selected Option */}
              {active && opt.legs.length > 0 && (
                <View style={styles.appleStepsWrap}>
                  {opt.legs.map((leg, idx) => {
                    const vis = resolveTripLegVisual(leg);
                    const isTransit = leg.mode === 'transit';
                    const prevLeg = idx > 0 ? opt.legs[idx - 1] : null;
                    const waitMin =
                      isTransit && prevLeg?.arrivalMs && leg.departureMs
                        ? Math.max(0, Math.round((leg.departureMs - prevLeg.arrivalMs) / 60_000))
                        : 0;
                    const legOpIcon =
                      isTransit && vis.logo?.key ? getBundledOperatorIcon(vis.logo.key) : null;
                    return (
                      <Pressable
                        key={idx}
                        style={styles.appleStepRow}
                        onPress={() => {
                          if (leg.vehicleId) onSelectVehicleById(leg.vehicleId);
                        }}
                      >
                        <View
                          style={[
                            styles.appleStepBar,
                            { backgroundColor: isTransit ? vis.lineBg : '#C7C7CC' },
                          ]}
                        />
                        <View style={{ flex: 1, minWidth: 0 }}>
                          <View style={[styles.rowBetween, { alignItems: 'center', gap: 6 }]}>
                            {legOpIcon && (
                              <Image
                                source={legOpIcon}
                                style={{ width: 20, height: 14 }}
                                resizeMode="contain"
                              />
                            )}
                            <Text numberOfLines={1} style={styles.appleStepTitle}>
                              {leg.mode === 'walk'
                                ? `Cammina ${Math.round(leg.distanceMeters)} m`
                                : leg.mode === 'car'
                                  ? `Guida ${(leg.distanceMeters / 1000).toFixed(1)} km`
                                  : leg.mode === 'bike'
                                    ? `Pedala ${(leg.distanceMeters / 1000).toFixed(1)} km`
                                    : `${vis.lineCode || leg.line} → ${leg.headsign || leg.toName}`}
                            </Text>
                            {waitMin >= 1 && (
                              <View style={styles.waitBadge}>
                                <Text style={styles.waitBadgeText}>Attesa {waitMin}m</Text>
                              </View>
                            )}
                            <Text style={styles.appleStepTime}>
                              {formatClockTime(leg.departureMs) ??
                                `${Math.max(1, Math.round(leg.durationSec / 60))}m`}
                            </Text>
                          </View>
                          <Text numberOfLines={1} style={styles.appleSecondaryText}>
                            {leg.fromName} → {leg.toName}
                            {leg.platformLabel ? ` · ${leg.platformLabel}` : ''}
                          </Text>
                        </View>
                      </Pressable>
                    );
                  })}
                </View>
              )}
            </Pressable>
          );
        })}
      </ScrollView>
    </DraggableBottomSheet>
  );
}

// ---------------------------------------------------------------------------
// 2. Line Timetable Sheet
// ---------------------------------------------------------------------------

interface LineTimetableSheetProps {
  visible: boolean;
  target: TimetableTarget | null;
  viewportCenter: { lat: number; lon: number };
  onSelectTarget: (t: TimetableTarget | null) => void;
  onLineMapFocusChange: (focus: LineMapFocus | null) => void;
  onSelectStop: (stop: StopSelection) => void;
  onSelectVehicleById: (vehicleId: string | null, tripFallback?: ScheduledTripSelection) => void;
  onClose: () => void;
}

interface MobileTrainSearchResult {
  trainNumber: string;
  category?: string;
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

export function LineTimetableSheet({
  visible,
  target,
  viewportCenter,
  onSelectTarget,
  onLineMapFocusChange,
  onSelectStop,
  onSelectVehicleById,
  onClose,
}: LineTimetableSheetProps) {
  const [lineQuery, setLineQuery] = useState('');
  const [lineResults, setLineResults] = useState<LineSearchResult[]>([]);
  const [trainResults, setTrainResults] = useState<MobileTrainSearchResult[]>([]);
  const [searching, setSearching] = useState(false);

  const [timetable, setTimetable] = useState<LineTimetableResponse | null>(null);
  const [loading, setLoading] = useState(false);
  // -1 means "Tutte" (default) so live runs in both directions appear immediately
  const [dirIdx, setDirIdx] = useState(-1);

  useEffect(() => {
    if (!visible || target) return;
    const q = lineQuery.trim();
    if (q.length < 1) {
      setLineResults([]);
      setTrainResults([]);
      return;
    }
    const ctrl = new AbortController();
    setSearching(true);
    const looksLikeTrainNumber =
      /^(?:REG|RV|SFM\d*|FR|FA|FB|ICN?|EC|EN|TGV|IT|ITALO|TRENO)?\s*\d{1,6}$/i.test(q);
    const t = setTimeout(async () => {
      try {
        const [res, trainRes] = await Promise.all([
          apiClient.searchUnified(
            q,
            { lat: viewportCenter.lat, lon: viewportCenter.lon, limit: 12 },
            ctrl.signal,
          ),
          looksLikeTrainNumber
            ? fetch(`${API_HTTP_BASE}/api/trains/search?q=${encodeURIComponent(q)}`, {
                signal: ctrl.signal,
              }).catch(() => null)
            : Promise.resolve(null),
        ]);
        setLineResults(res.routes ?? []);
        if (trainRes && trainRes.ok) {
          const json = (await trainRes.json()) as { trains?: MobileTrainSearchResult[] };
          setTrainResults(Array.isArray(json.trains) ? json.trains : []);
        } else {
          setTrainResults([]);
        }
      } catch {
        // ignore abort
      } finally {
        setSearching(false);
      }
    }, 200);
    return () => {
      ctrl.abort();
      clearTimeout(t);
    };
  }, [visible, target, lineQuery, viewportCenter.lat, viewportCenter.lon]);

  useEffect(() => {
    if (!visible || !target) {
      setTimetable(null);
      onLineMapFocusChange(null);
      return;
    }
    const ctrl = new AbortController();
    setLoading(true);
    setDirIdx(-1);
    apiClient
      .getLineTimetable(
        {
          feedId: target.feedId,
          line: target.line,
          stopId: target.stopId,
          stopName: target.stopName,
          lat: target.lat,
          lon: target.lon,
        },
        ctrl.signal,
      )
      .then((res) => {
        setTimetable(res);
        const vehicleIds = res.directions.flatMap((d) =>
          d.trips.map((tr) => tr.vehicleId).filter((v): v is string => Boolean(v)),
        );
        onLineMapFocusChange({
          feedId: res.feedId,
          line: res.line,
          vehicleType: res.vehicleType,
          shapes: res.directions
            .filter((d) => d.shape.length > 1)
            .map((d) => ({
              line: res.line,
              headsign: d.headsign,
              feedId: res.feedId,
              operator: res.operator,
              vehicleType: res.vehicleType,
              shape: d.shape,
              vehicleIds,
            })),
          vehicleIds,
          activeDirectionFilter: res.directions[0]?.headsign ?? '',
        });
      })
      .catch(() => {})
      .finally(() => setLoading(false));
    return () => ctrl.abort();
  }, [visible, target, onLineMapFocusChange]);

  const activeDirection =
    dirIdx >= 0 ? (timetable?.directions[dirIdx] ?? timetable?.directions[0] ?? null) : null;
  const visibleTrips = useMemo(() => {
    if (!timetable) return [];
    const dirs = activeDirection ? [activeDirection] : timetable.directions;
    const list = dirs.flatMap((d) =>
      d.trips
        .filter((tr) => !tr.isPassed)
        .map((tr) => ({ ...tr, headsign: tr.headsign || d.headsign })),
    );
    list.sort((a, b) => a.realTimeDepartureMs - b.realTimeDepartureMs);
    return list;
  }, [activeDirection, timetable]);
  const groupedStops = useMemo(() => {
    if (!timetable) return [];
    const dirs = activeDirection ? [activeDirection] : timetable.directions.slice(0, 1);
    return dirs.length > 0 ? groupTimetableStops(dirs) : [];
  }, [activeDirection, timetable]);

  if (!visible) return null;

  const headerNode = (
    <View style={styles.sheetHead}>
      <View style={styles.sheetTopRow}>
        <View style={styles.sheetTitleWrap}>
          {target ? (
            <Pressable onPress={() => onSelectTarget(null)} style={styles.iconBtn}>
              <ArrowLeft size={14} color="#475569" />
            </Pressable>
          ) : (
            <View style={[styles.badgeIcon, { backgroundColor: '#CCFBF1' }]}>
              <Clock size={15} color="#0F766E" />
            </View>
          )}
          {target && (
            <CompactLineBadge
              line={target.line}
              vehicleType={timetable?.vehicleType}
              operator={timetable?.operator}
              feedId={target.feedId}
              city={timetable?.city}
              compact
            />
          )}
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text numberOfLines={1} style={styles.sheetTitle}>
              {target ? `Orari · Linea ${target.line}` : 'Orari linee'}
            </Text>
            {timetable ? (
              <Text numberOfLines={1} style={styles.subtitleSmall}>
                {timetable.city} · {timetable.operator}
                {timetable.liveVehiclesCount > 0 ? ` · ${timetable.liveVehiclesCount} live` : ''}
              </Text>
            ) : null}
          </View>
        </View>
        <Pressable onPress={onClose} style={styles.iconBtn}>
          <X size={15} color="#475569" />
        </Pressable>
      </View>

      {timetable && timetable.directions.length > 1 && (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.chipsScroll}
        >
          <Pressable
            onPress={() => setDirIdx(-1)}
            style={[styles.filterPill, dirIdx === -1 && styles.filterPillActive]}
          >
            <Text style={[styles.filterText, dirIdx === -1 && styles.filterTextActive]}>
              Tutte
            </Text>
          </Pressable>
          {timetable.directions.map((d, idx) => (
            <Pressable
              key={`${d.directionId}-${idx}`}
              onPress={() => setDirIdx(idx)}
              style={[styles.filterPill, dirIdx === idx && styles.filterPillActive]}
            >
              <Text
                numberOfLines={1}
                style={[styles.filterText, dirIdx === idx && styles.filterTextActive]}
              >
                → {d.headsign || idx + 1}
              </Text>
            </Pressable>
          ))}
        </ScrollView>
      )}
    </View>
  );

  return (
    <DraggableBottomSheet visible={visible} initialSnap="half" onClose={onClose} header={headerNode}>
      <ScrollView style={styles.scroll} contentContainerStyle={styles.bodyContent}>
        {!target ? (
          <View style={{ gap: 8 }}>
            <View style={styles.searchRow}>
              <TextInput
                value={lineQuery}
                onChangeText={setLineQuery}
                placeholder="Cerca linea, n. treno (es. 26973) o SFM2…"
                placeholderTextColor="#94A3B8"
                style={styles.pickerInput}
              />
              {searching && <ActivityIndicator size="small" color="#007AFF" />}
            </View>
            {trainResults.length > 0 && (
              <View style={{ gap: 6 }}>
                <Text style={styles.sectionTitle}>Treni</Text>
                {trainResults.map((tr) => {
                  const opLogo = resolveOperatorLogo({
                    vehicleType: 'train',
                    line: tr.line,
                    feedId: tr.feedId,
                  });
                  const opIcon = getBundledOperatorIcon(opLogo?.key);
                  return (
                    <Pressable
                      key={`${tr.feedId}-${tr.trainNumber}`}
                      style={styles.suggestRow}
                      onPress={() =>
                        onSelectVehicleById(null, {
                          feedId: tr.feedId,
                          tripId: tr.tripId,
                          line: tr.line,
                          destination: tr.destination,
                          vehicleType: 'train',
                          delaySec: tr.delaySec,
                        })
                      }
                    >
                      {opIcon && (
                        <Image
                          source={opIcon}
                          style={{ width: 28, height: 20 }}
                          resizeMode="contain"
                        />
                      )}
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                          <View
                            style={[
                              styles.miniLineChip,
                              { backgroundColor: tr.cancelled ? '#DC2626' : '#00695C' },
                            ]}
                          >
                            <Text style={[styles.miniLineText, { color: '#FFFFFF' }]}>
                              {tr.line}
                            </Text>
                          </View>
                          <Text
                            style={[
                              styles.suggestSub,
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
                        <Text numberOfLines={1} style={[styles.suggestTitle, { marginTop: 2 }]}>
                          {[tr.origin, tr.destination].filter(Boolean).join(' → ') ||
                            'Treno Trenitalia'}
                        </Text>
                      </View>
                    </Pressable>
                  );
                })}
              </View>
            )}
            {lineResults.map((l) => (
              <Pressable
                key={`${l.feedId}-${l.routeId}-${l.line}`}
                style={styles.suggestRow}
                onPress={() =>
                  onSelectTarget({
                    feedId: l.feedId,
                    line: l.line,
                    label: l.longName,
                    lat: l.center?.lat,
                    lon: l.center?.lon,
                  })
                }
              >
                <CompactLineBadge
                  line={l.line}
                  vehicleType={l.vehicleType}
                  operator={l.operator}
                  feedId={l.feedId}
                  city={l.city}
                  compact
                />
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text numberOfLines={1} style={styles.suggestTitle}>
                    Linea {l.line} · {l.longName || l.city}
                  </Text>
                  <Text numberOfLines={1} style={styles.suggestSub}>
                    {l.operator} · {l.liveCount} live
                  </Text>
                </View>
              </Pressable>
            ))}
          </View>
        ) : loading && !timetable ? (
          <ActivityIndicator size="small" color="#007AFF" style={{ marginTop: 20 }} />
        ) : visibleTrips.length > 0 || groupedStops.length > 0 ? (
          <View style={{ gap: 10 }}>
            <Text style={styles.sectionTitle}>
              Prossime partenze ({visibleTrips.length})
            </Text>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.chipsScroll}
            >
              {visibleTrips.slice(0, 18).map((tr) => (
                <Pressable
                  key={tr.tripId}
                  style={[styles.tripChip, tr.isLive && styles.tripChipLive]}
                  onPress={() => {
                    if (tr.vehicleId) {
                      onSelectVehicleById(tr.vehicleId);
                    } else if (timetable) {
                      onSelectVehicleById(null, {
                        feedId: timetable.feedId,
                        tripId: tr.tripId,
                        line: timetable.line,
                        destination: tr.headsign,
                        vehicleType: timetable.vehicleType,
                        scheduledTimeMs: tr.departureMs,
                        realTimeMs: tr.realTimeDepartureMs,
                        delaySec: tr.delaySec,
                        platformLabel: tr.platformLabel,
                      });
                    }
                  }}
                >
                  <Text style={styles.tripChipTime}>
                    {formatClockTime(tr.realTimeDepartureMs) ?? '--:--'}
                  </Text>
                  <Text numberOfLines={1} style={styles.tripChipSub}>
                    {tr.isLive ? '● LIVE' : 'Orario'}
                    {dirIdx === -1 && tr.headsign ? ` · ${tr.headsign}` : ''}
                    {tr.platformLabel ? ` · ${tr.platformLabel}` : ''}
                  </Text>
                </Pressable>
              ))}
            </ScrollView>

            <Text style={styles.sectionTitle}>Fermate del percorso ({groupedStops.length})</Text>
            {groupedStops.map((gs, idx) => (
              <Pressable
                key={`${gs.baseKey}-${idx}`}
                style={styles.stopLineRow}
                onPress={() =>
                  onSelectStop({
                    stopId: Array.from(gs.stopIds)[0] ?? gs.meta.stopId,
                    stopName: gs.displayName,
                    lat: gs.meta.lat,
                    lon: gs.meta.lon,
                    feedId: timetable?.feedId,
                  })
                }
              >
                <View style={styles.stopDotSmall} />
                <Text numberOfLines={1} style={styles.suggestTitle}>
                  {gs.displayName}
                </Text>
              </Pressable>
            ))}
          </View>
        ) : (
          <Text style={styles.emptyText}>Nessuna direzione disponibile per questa linea.</Text>
        )}
      </ScrollView>
    </DraggableBottomSheet>
  );
}

// ---------------------------------------------------------------------------
// 3. Nearby Hub Sheet
// ---------------------------------------------------------------------------

export function NearbyHubSheet({
  visible,
  lat,
  lon,
  onSelectStop,
  onSelectParking,
  onSelectFuel,
  onSelectMicromobility,
  onSelectAirport,
  onClose,
}: {
  visible: boolean;
  lat: number;
  lon: number;
  onSelectStop: (s: StopSelection) => void;
  onSelectParking: (p: ParkingRecord) => void;
  onSelectFuel: (f: FuelStationRecord) => void;
  onSelectMicromobility: (m: MicromobilityRecord) => void;
  onSelectAirport: (a: AirportPin) => void;
  onClose: () => void;
}) {
  const [data, setData] = useState<NearbyHubResponse | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    if (!visible) return;
    setLoading(true);
    try {
      const res = await apiClient.getNearbyHub(lat, lon, 900);
      setData(res);
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  }, [visible, lat, lon]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!visible) return null;

  const headerNode = (
    <View style={styles.sheetHead}>
      <View style={styles.sheetTopRow}>
        <View style={styles.sheetTitleWrap}>
          <View style={[styles.badgeIcon, { backgroundColor: '#F3E8FF' }]}>
            <Compass size={15} color="#7C3AED" />
          </View>
          <View>
            <Text style={styles.sheetTitle}>Vicino a te</Text>
            <Text style={styles.subtitleSmall}>Entro 900m dal centro mappa / GPS</Text>
          </View>
        </View>
        <Pressable onPress={onClose} style={styles.iconBtn}>
          <X size={15} color="#475569" />
        </Pressable>
      </View>
    </View>
  );

  return (
    <DraggableBottomSheet visible={visible} initialSnap="half" onClose={onClose} header={headerNode}>
      <ScrollView style={styles.scroll} contentContainerStyle={styles.bodyContent}>
        {loading && !data ? (
          <ActivityIndicator size="small" color="#7C3AED" style={{ marginTop: 20 }} />
        ) : (
          <View style={{ gap: 8 }}>
            {data?.bestParking && (
              <Pressable
                style={styles.hubHighlightCard}
                onPress={() => onSelectParking(data.bestParking!.parking)}
              >
                <ParkingSquare size={16} color="#007AFF" />
                <View style={{ flex: 1 }}>
                  <Text style={styles.suggestTitle}>{data.bestParking.parking.name}</Text>
                  <Text style={styles.suggestSub}>
                    Parcheggio · {Math.round(data.bestParking.distanceMeters)} m ·{' '}
                    {data.bestParking.parking.freeSpots ?? '?'} posti liberi
                  </Text>
                </View>
              </Pressable>
            )}

            {data?.cheapestFuel && (
              <Pressable
                style={styles.hubHighlightCard}
                onPress={() => onSelectFuel(data.cheapestFuel!.station)}
              >
                <Fuel size={16} color="#EA580C" />
                <View style={{ flex: 1 }}>
                  <Text style={styles.suggestTitle}>{data.cheapestFuel.station.name}</Text>
                  <Text style={styles.suggestSub}>
                    {data.cheapestFuel.fuelType} €{data.cheapestFuel.bestPrice.toFixed(3)} ·{' '}
                    {Math.round(data.cheapestFuel.distanceMeters)} m
                  </Text>
                </View>
              </Pressable>
            )}

            {data?.nearestSharing && (
              <Pressable
                style={styles.hubHighlightCard}
                onPress={() => onSelectMicromobility(data.nearestSharing!.item)}
              >
                <Zap size={16} color="#16A34A" />
                <View style={{ flex: 1 }}>
                  <Text style={styles.suggestTitle}>{data.nearestSharing.item.operator}</Text>
                  <Text style={styles.suggestSub}>
                    Sharing più vicino · {Math.round(data.nearestSharing.distanceMeters)} m
                  </Text>
                </View>
              </Pressable>
            )}

            {data?.nearestAirport && (
              <Pressable
                style={styles.hubHighlightCard}
                onPress={() => onSelectAirport(data.nearestAirport!.airport)}
              >
                <Plane size={16} color="#E11D48" />
                <View style={{ flex: 1 }}>
                  <Text style={styles.suggestTitle}>{data.nearestAirport.airport.name}</Text>
                  <Text style={styles.suggestSub}>
                    {data.nearestAirport.airport.iata} ·{' '}
                    {(data.nearestAirport.distanceMeters / 1000).toFixed(1)} km
                  </Text>
                </View>
              </Pressable>
            )}

            <Text style={styles.sectionTitle}>
              Fermate vicine ({data?.stops.length ?? 0})
            </Text>
            {(data?.stops ?? []).map((s) => (
              <Pressable
                key={`${s.feedId}-${s.stopId}`}
                style={styles.suggestRow}
                onPress={() =>
                  onSelectStop({
                    stopId: s.stopId,
                    stopName: s.stopName,
                    stopCode: s.stopCode,
                    lat: s.lat,
                    lon: s.lon,
                    feedId: s.feedId,
                  })
                }
              >
                <MapPin size={14} color="#0F766E" />
                <View style={{ flex: 1 }}>
                  <Text numberOfLines={1} style={styles.suggestTitle}>
                    {s.stopName}
                  </Text>
                  <Text style={styles.suggestSub}>
                    {Math.round(s.distanceMeters)} m
                    {s.nextArrivals?.[0]
                      ? ` · Pross: ${s.nextArrivals[0].line} (${
                          formatCompactMinutes(
                            s.nextArrivals[0].realTimeMs ?? s.nextArrivals[0].scheduledTimeMs,
                          ) ?? ''
                        })`
                      : ''}
                  </Text>
                </View>
              </Pressable>
            ))}
          </View>
        )}
      </ScrollView>
    </DraggableBottomSheet>
  );
}

// ---------------------------------------------------------------------------
// 4. Unified POI / Place / Airport / Parking / Fuel / Sharing / Webcam Detail Sheet
// ---------------------------------------------------------------------------

export type SelectedMobilePoi =
  | { kind: 'airport'; item: AirportPin }
  | { kind: 'parking'; item: ParkingRecord }
  | { kind: 'fuel'; item: FuelStationRecord }
  | { kind: 'micromobility'; item: MicromobilityRecord }
  | { kind: 'webcam'; item: WebcamRecord }
  | { kind: 'everyday'; item: EverydayPoiRecord }
  | { kind: 'place'; item: PlaceSearchResult };

export function PoiDetailSheet({
  poi,
  onNavigateHere,
  onSelectVehicleById,
  onClose,
}: {
  poi: SelectedMobilePoi | null;
  onNavigateHere: (pt: TripPlannerPoint) => void;
  onSelectVehicleById: (vehicleId: string) => void;
  onClose: () => void;
}) {
  const [airportBoard, setAirportBoard] = useState<AirportBoardResponse | null>(null);
  const [env, setEnv] = useState<EnvironmentPointSummary | null>(null);
  const [loading, setLoading] = useState(false);

  const poiLat = poi?.item.lat;
  const poiLon = poi?.item.lon;
  const airportCode = poi?.kind === 'airport' ? poi.item.iata || poi.item.icao : '';

  useEffect(() => {
    if (!poi) {
      setAirportBoard(null);
      setEnv(null);
      return;
    }
    const ctrl = new AbortController();
    if (poi.kind === 'airport' && airportCode) {
      setLoading(true);
      apiClient
        .getAirportBoard(airportCode, ctrl.signal)
        .then((res) => setAirportBoard(res))
        .catch(() => {})
        .finally(() => setLoading(false));
    } else if (poiLat !== undefined && poiLon !== undefined) {
      apiClient
        .getEnvironmentPoint(poiLat, poiLon, ctrl.signal)
        .then((res) => setEnv(res))
        .catch(() => {});
    }
    return () => ctrl.abort();
  }, [poi, airportCode, poiLat, poiLon]);

  if (!poi) return null;

  const title =
    poi.kind === 'airport' || poi.kind === 'parking' || poi.kind === 'fuel' || poi.kind === 'place'
      ? poi.item.name
      : poi.kind === 'webcam' || poi.kind === 'everyday'
        ? poi.item.title
        : poi.item.name || poi.item.operator;

  const navPoint: TripPlannerPoint = {
    lat: poi.item.lat,
    lon: poi.item.lon,
    name: title,
  };

  const headerNode = (
    <View style={styles.sheetHead}>
      <View style={styles.sheetTopRow}>
        <View style={styles.sheetTitleWrap}>
          <View style={[styles.badgeIcon, { backgroundColor: '#EFF6FF' }]}>
            {poi.kind === 'airport' ? (
              <Plane size={15} color="#E11D48" />
            ) : poi.kind === 'parking' ? (
              <ParkingSquare size={15} color="#007AFF" />
            ) : poi.kind === 'fuel' ? (
              <Fuel size={15} color="#EA580C" />
            ) : poi.kind === 'micromobility' ? (
              <Zap size={15} color="#16A34A" />
            ) : poi.kind === 'webcam' ? (
              <Camera size={15} color="#0284C7" />
            ) : (
              <Sparkles size={15} color="#007AFF" />
            )}
          </View>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text numberOfLines={1} style={styles.sheetTitle}>
              {title}
            </Text>
            <Text numberOfLines={1} style={styles.subtitleSmall}>
              {poi.kind === 'airport'
                ? `${poi.item.iata}/${poi.item.icao} · ${poi.item.city}`
                : poi.kind === 'parking'
                  ? `${poi.item.city}${poi.item.freeSpots != null ? ` · ${poi.item.freeSpots} posti` : ''}`
                  : poi.kind === 'fuel'
                    ? `${poi.item.brand} · ${poi.item.city}`
                    : poi.kind === 'micromobility'
                      ? `${poi.item.operator} · ${poi.item.city}`
                      : poi.kind === 'place'
                        ? poi.item.subtitle || `${poi.item.lat.toFixed(4)}, ${poi.item.lon.toFixed(4)}`
                        : poi.kind === 'webcam'
                          ? poi.item.city || poi.item.category || ''
                          : poi.item.subtitle || poi.item.source || ''}
            </Text>
          </View>
        </View>
        <View style={styles.rowGap5}>
          <Pressable onPress={() => onNavigateHere(navPoint)} style={styles.goBtn}>
            <Route size={13} color="#FFFFFF" />
            <Text style={styles.goBtnText}>Vai</Text>
          </Pressable>
          <Pressable onPress={onClose} style={styles.iconBtn}>
            <X size={15} color="#475569" />
          </Pressable>
        </View>
      </View>
    </View>
  );

  return (
    <DraggableBottomSheet visible={Boolean(poi)} initialSnap="half" onClose={onClose} header={headerNode}>
      <ScrollView style={styles.scroll} contentContainerStyle={styles.bodyContent}>
        {poi.kind === 'airport' && (
          <View style={{ gap: 8 }}>
            {loading && <ActivityIndicator size="small" color="#007AFF" />}
            {airportBoard && (
              <>
                <Text style={styles.sectionTitle}>
                  Arrivi & Partenze ({airportBoard.arrivals.length + airportBoard.departures.length})
                </Text>
                {[...airportBoard.departures.slice(0, 8), ...airportBoard.arrivals.slice(0, 8)].map(
                  (f, idx) => (
                    <Pressable
                      key={`${f.vehicleId}-${idx}`}
                      style={styles.suggestRow}
                      onPress={() => onSelectVehicleById(f.vehicleId)}
                    >
                      <CompactLineBadge line={f.callsign} vehicleType="aircraft" compact />
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <Text numberOfLines={1} style={styles.suggestTitle}>
                          {f.remoteCity || f.remoteName || f.remoteIata || f.status}
                        </Text>
                        <Text style={styles.suggestSub}>
                          {[f.airline, f.aircraftModel, `${Math.round(f.distanceKm)} km`]
                            .filter(Boolean)
                            .join(' · ')}
                        </Text>
                      </View>
                    </Pressable>
                  ),
                )}
              </>
            )}
          </View>
        )}

        {poi.kind === 'fuel' && (
          <View style={{ gap: 6 }}>
            <Text style={styles.sectionTitle}>Prezzi carburante</Text>
            {poi.item.prices.map((pr, i) => (
              <View key={i} style={styles.priceRow}>
                <Text style={styles.suggestTitle}>
                  {pr.fuel} {pr.isSelf ? '(Self)' : '(Servito)'}
                </Text>
                <Text style={styles.priceValue}>€{pr.price.toFixed(3)}</Text>
              </View>
            ))}
          </View>
        )}

        {poi.kind === 'parking' && (
          <View style={styles.infoBox}>
            <Text style={styles.suggestTitle}>
              Disponibilità: {poi.item.freeSpots ?? '?'} / {poi.item.totalSpots ?? '?'} posti
            </Text>
            {poi.item.address ? <Text style={styles.suggestSub}>{poi.item.address}</Text> : null}
            {poi.item.tariffs ? <Text style={styles.suggestSub}>{poi.item.tariffs}</Text> : null}
            {poi.item.schedule ? <Text style={styles.suggestSub}>{poi.item.schedule}</Text> : null}
          </View>
        )}

        {poi.kind === 'micromobility' && (
          <View style={styles.infoBox}>
            <Text style={styles.suggestTitle}>
              {poi.item.operator} · {poi.item.category}
            </Text>
            {poi.item.batteryPct != null && (
              <Text style={styles.suggestSub}>Batteria: {poi.item.batteryPct}%</Text>
            )}
            {poi.item.freeBikes != null && (
              <Text style={styles.suggestSub}>
                Mezzi disponibili: {poi.item.freeBikes} · Posti liberi: {poi.item.freeDocks ?? '-'}
              </Text>
            )}
          </View>
        )}

        {poi.kind === 'webcam' && (
          <View style={{ gap: 8 }}>
            {poi.item.previewUrl ? (
              <Image
                source={{ uri: poi.item.previewUrl }}
                style={styles.webcamImg}
                resizeMode="cover"
              />
            ) : null}
            {(poi.item.externalUrl || poi.item.playerUrl) && (
              <Pressable
                style={styles.openExternalBtn}
                onPress={() =>
                  void Linking.openURL(poi.item.externalUrl || poi.item.playerUrl!)
                }
              >
                <Text style={styles.openExternalText}>Apri webcam live</Text>
              </Pressable>
            )}
          </View>
        )}

        {poi.kind === 'everyday' && (
          <View style={styles.infoBox}>
            <Text style={styles.suggestTitle}>{poi.item.title}</Text>
            {poi.item.subtitle ? <Text style={styles.suggestSub}>{poi.item.subtitle}</Text> : null}
            {poi.item.address ? <Text style={styles.suggestSub}>{poi.item.address}</Text> : null}
            {poi.item.openingHours ? (
              <Text style={styles.suggestSub}>Orari: {poi.item.openingHours}</Text>
            ) : null}
          </View>
        )}

        {env?.weather && (
          <View style={styles.infoBox}>
            <Text style={styles.sectionTitle}>Meteo & Ambiente locale</Text>
            <Text style={styles.suggestSub}>
              {env.weather.label} · {env.weather.tempC ?? '-'}°C · Vento{' '}
              {env.weather.windKmh ?? '-'} km/h
            </Text>
          </View>
        )}
      </ScrollView>
    </DraggableBottomSheet>
  );
}

const styles = StyleSheet.create({
  sheetHead: {
    gap: 6,
  },
  sheetTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  sheetTitleWrap: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  badgeIcon: {
    width: 28,
    height: 28,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sheetTitle: {
    fontSize: 15,
    fontWeight: '800',
    color: '#0F172A',
  },
  subtitleSmall: {
    fontSize: 11.5,
    color: '#64748B',
  },
  rowGap5: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  iconBtn: {
    width: 28,
    height: 28,
    borderRadius: 999,
    backgroundColor: '#F1F5F9',
    alignItems: 'center',
    justifyContent: 'center',
  },
  goBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#007AFF',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
  },
  goBtnText: {
    fontSize: 12,
    fontWeight: '800',
    color: '#FFFFFF',
  },
  routeInputsRow: {
    flexDirection: 'row',
    gap: 6,
  },
  pointPill: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: '#F8FAFC',
    borderRadius: 10,
    paddingHorizontal: 8,
    paddingVertical: 6,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  pointPillActive: {
    borderColor: '#007AFF',
    backgroundColor: '#EFF6FF',
  },
  pointTag: {
    fontSize: 10,
    fontWeight: '800',
    color: '#64748B',
  },
  pointText: {
    flex: 1,
    fontSize: 12,
    fontWeight: '700',
    color: '#0F172A',
  },
  scroll: {
    flex: 1,
  },
  bodyContent: {
    paddingHorizontal: 14,
    paddingTop: 10,
    paddingBottom: 28,
    gap: 8,
  },
  pickerBox: {
    backgroundColor: '#F8FAFC',
    borderRadius: 14,
    padding: 8,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    gap: 4,
  },
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#FFFFFF',
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  pickerInput: {
    flex: 1,
    fontSize: 13,
    color: '#0F172A',
  },
  linkBlue: {
    fontSize: 12,
    fontWeight: '700',
    color: '#007AFF',
  },
  suggestRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 8,
    paddingVertical: 7,
    backgroundColor: '#FFFFFF',
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: '#E2E8F0',
  },
  suggestTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: '#0F172A',
  },
  suggestSub: {
    fontSize: 11.5,
    color: '#64748B',
  },
  chipsScroll: {
    gap: 6,
    paddingRight: 10,
  },
  filterPill: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: '#F1F5F9',
  },
  filterPillActive: {
    backgroundColor: '#0F172A',
  },
  filterText: {
    fontSize: 11.5,
    fontWeight: '700',
    color: '#475569',
  },
  filterTextActive: {
    color: '#FFFFFF',
  },
  sortPill: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  sortPillActive: {
    borderColor: '#007AFF',
    backgroundColor: '#EFF6FF',
  },
  sortText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#64748B',
  },
  sortTextActive: {
    color: '#007AFF',
    fontWeight: '700',
  },
  emptyText: {
    fontSize: 12.5,
    color: '#64748B',
  },
  optionCard: {
    backgroundColor: '#F8FAFC',
    borderRadius: 14,
    padding: 10,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    gap: 5,
  },
  optionCardActive: {
    borderColor: '#007AFF',
    backgroundColor: '#EFF6FF',
  },
  optionTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  legBadgesRow: {
    flex: 1,
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 4,
  },
  walkBadge: {
    fontSize: 10.5,
    fontWeight: '700',
    color: '#64748B',
    backgroundColor: '#E2E8F0',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  miniLineChip: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
  },
  miniLineText: {
    fontSize: 11,
    fontWeight: '800',
  },
  optionDuration: {
    fontSize: 14,
    fontWeight: '800',
    color: '#0F172A',
  },
  optionBottom: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
  },
  optionMeta: {
    flex: 1,
    fontSize: 11.5,
    color: '#475569',
    fontWeight: '600',
  },
  safetyTag: {
    fontSize: 10,
    fontWeight: '800',
    color: '#15803D',
    backgroundColor: '#DCFCE7',
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 6,
  },
  legsBox: {
    gap: 6,
    marginTop: 4,
  },
  sectionTitle: {
    fontSize: 11.5,
    fontWeight: '800',
    color: '#475569',
    textTransform: 'uppercase',
  },
  legRow: {
    flexDirection: 'row',
    gap: 8,
    paddingVertical: 6,
    paddingHorizontal: 8,
    backgroundColor: '#F8FAFC',
    borderRadius: 10,
  },
  legBar: {
    width: 4,
    borderRadius: 4,
  },
  rowBetween: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: 8,
  },
  legTitle: {
    flex: 1,
    fontSize: 12.5,
    fontWeight: '700',
    color: '#0F172A',
  },
  legClock: {
    fontSize: 12,
    fontWeight: '800',
    color: '#007AFF',
  },
  legSub: {
    fontSize: 11.5,
    color: '#64748B',
  },
  tripChip: {
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 10,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    minWidth: 74,
  },
  tripChipTime: {
    fontSize: 13.5,
    fontWeight: '800',
    color: '#0F172A',
  },
  tripChipSub: {
    fontSize: 10,
    color: '#007AFF',
    fontWeight: '700',
  },
  stopLineRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#E2E8F0',
  },
  stopDotSmall: {
    width: 8,
    height: 8,
    borderRadius: 999,
    backgroundColor: '#007AFF',
  },
  hubHighlightCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#F8FAFC',
    borderRadius: 12,
    padding: 10,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  priceRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 7,
    paddingHorizontal: 10,
    backgroundColor: '#F8FAFC',
    borderRadius: 10,
  },
  priceValue: {
    fontSize: 14,
    fontWeight: '800',
    color: '#0F172A',
  },
  infoBox: {
    backgroundColor: '#F8FAFC',
    borderRadius: 12,
    padding: 10,
    gap: 3,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: '#E2E8F0',
  },
  webcamImg: {
    width: '100%',
    height: 170,
    borderRadius: 12,
    backgroundColor: '#E2E8F0',
  },
  openExternalBtn: {
    backgroundColor: '#007AFF',
    borderRadius: 12,
    paddingVertical: 10,
    alignItems: 'center',
  },
  openExternalText: {
    color: '#FFFFFF',
    fontWeight: '800',
    fontSize: 13,
  },
  // Apple Maps Compact Monochrome Grayscale Styles for TripPlannerSheet
  appleHead: {
    gap: 8,
  },
  appleTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  appleTitle: {
    fontSize: 17,
    fontWeight: '700',
    color: '#1C1C1E',
    letterSpacing: -0.3,
  },
  appleIconBtn: {
    width: 30,
    height: 30,
    borderRadius: 999,
    backgroundColor: '#F2F2F7',
    alignItems: 'center',
    justifyContent: 'center',
  },
  appleRouteCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F2F2F7',
    borderRadius: 12,
    paddingLeft: 11,
    paddingRight: 6,
    paddingVertical: 2,
  },
  appleRouteCol: {
    flex: 1,
    minWidth: 0,
  },
  appleRouteRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 7,
  },
  appleHairline: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: '#D1D1D6',
    marginLeft: 16,
  },
  dotOrigin: {
    width: 8,
    height: 8,
    borderRadius: 999,
    borderWidth: 2,
    borderColor: '#007AFF',
    backgroundColor: '#FFFFFF',
  },
  dotDest: {
    width: 8,
    height: 8,
    borderRadius: 999,
    backgroundColor: '#1C1C1E',
  },
  appleRouteText: {
    flex: 1,
    fontSize: 13,
    fontWeight: '600',
    color: '#1C1C1E',
  },
  appleRoutePlaceholder: {
    color: '#8E8E93',
    fontWeight: '500',
  },
  appleSwapBtn: {
    width: 30,
    height: 30,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  appleSegmented: {
    flexDirection: 'row',
    backgroundColor: '#F2F2F7',
    borderRadius: 9,
    padding: 2,
  },
  appleSegItem: {
    flex: 1,
    paddingVertical: 5,
    borderRadius: 7,
    alignItems: 'center',
    justifyContent: 'center',
  },
  appleSegItemActive: {
    backgroundColor: '#FFFFFF',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: '#E5E5EA',
  },
  appleSegText: {
    fontSize: 11.5,
    fontWeight: '600',
    color: '#636366',
  },
  appleSegTextActive: {
    color: '#1C1C1E',
    fontWeight: '700',
  },
  appleBodyContent: {
    paddingHorizontal: 14,
    paddingTop: 10,
    paddingBottom: 28,
    gap: 8,
  },
  applePickerBox: {
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E5E5EA',
    overflow: 'hidden',
  },
  appleSearchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 11,
    paddingVertical: 8,
    backgroundColor: '#F2F2F7',
  },
  appleSearchInput: {
    flex: 1,
    fontSize: 13.5,
    color: '#1C1C1E',
  },
  appleActionText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#007AFF',
  },
  appleSuggestRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    paddingHorizontal: 11,
    paddingVertical: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: '#E5E5EA',
  },
  appleSectionBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 2,
  },
  appleSectionLabel: {
    fontSize: 11,
    fontWeight: '700',
    color: '#8E8E93',
    letterSpacing: 0.4,
  },
  appleSortBtn: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 7,
    backgroundColor: '#F2F2F7',
  },
  appleSortText: {
    fontSize: 11.5,
    fontWeight: '600',
    color: '#3A3A3C',
  },
  appleOptionRow: {
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    padding: 11,
    borderWidth: 1,
    borderColor: '#E5E5EA',
    gap: 6,
  },
  appleOptionRowActive: {
    borderColor: '#1C1C1E',
    borderWidth: 1.5,
  },
  appleOptionTop: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: 8,
  },
  appleOptionLeft: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 8,
  },
  appleDuration: {
    fontSize: 17,
    fontWeight: '800',
    color: '#1C1C1E',
    letterSpacing: -0.3,
  },
  appleDurationUnit: {
    fontSize: 12.5,
    fontWeight: '600',
    color: '#636366',
  },
  appleClockRange: {
    fontSize: 12,
    fontWeight: '600',
    color: '#636366',
  },
  appleMetaRight: {
    fontSize: 11.5,
    fontWeight: '600',
    color: '#8E8E93',
  },
  appleWalkPill: {
    fontSize: 11,
    fontWeight: '600',
    color: '#636366',
    backgroundColor: '#F2F2F7',
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
  },
  appleStepsWrap: {
    marginTop: 4,
    paddingTop: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: '#E5E5EA',
    gap: 7,
  },
  appleStepRow: {
    flexDirection: 'row',
    gap: 8,
  },
  appleStepBar: {
    width: 3,
    borderRadius: 3,
    marginVertical: 2,
  },
  appleStepTitle: {
    flex: 1,
    fontSize: 12.5,
    fontWeight: '600',
    color: '#1C1C1E',
  },
  appleStepTime: {
    fontSize: 12,
    fontWeight: '700',
    color: '#1C1C1E',
  },
  applePrimaryText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#1C1C1E',
  },
  appleSecondaryText: {
    fontSize: 11.5,
    color: '#636366',
  },
  waitBadge: {
    borderRadius: 999,
    backgroundColor: '#FFFBEB',
    borderWidth: 1,
    borderColor: '#FDE68A',
    paddingHorizontal: 6,
    paddingVertical: 1,
  },
  waitBadgeText: {
    fontSize: 10,
    fontWeight: '700',
    color: '#92400E',
  },
  tripChipLive: {
    borderColor: '#16A34A',
    backgroundColor: '#F0FDF4',
  },
});
