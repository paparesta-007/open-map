import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Image,
  Linking,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {
  ArrowLeft,
  ArrowUpDown,
  Bell,
  Briefcase,
  Bus,
  Camera,
  ChevronDown,
  Clock,
  Compass,
  Crosshair,
  Fuel,
  Home,
  LocateFixed,
  Map as MapIcon,
  MapPin,
  ParkingSquare,
  Plane,
  RefreshCw,
  Route,
  Share2,
  Sparkles,
  TrainFront,
  TramFront,
  X,
  Zap,
} from 'lucide-react-native';
import {
  formatClockTime,
  formatCompactMinutes,
  groupTimetableStops,
  resolveOperatorLogo,
  resolveRoadmapColor,
  resolveTripLegVisual,
  type AirportBoardResponse,
  type AirportPin,
  type DepartureReminder,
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
  type RecentTripRecord,
  type StopSelection,
  type TimetableTarget,
  type TripModeFilter,
  type TripOption,
  type TripPlanResponse,
  type TripPlannerPoint,
  type TripSortMode,
  type VehicleType,
  type WebcamRecord,
} from '@livetracking/shared';
import { API_HTTP_BASE, apiClient } from '../api';
import { getBundledOperatorIcon } from '../assets/operatorIcons';
import { LIQUID_COLORS, LIQUID_FONT } from '../theme/liquidGlass';
import { planTripLocally } from '../utils/localTripPlanner';
import { CompactLineBadge } from './CompactBadges';
import { DraggableBottomSheet } from './DraggableBottomSheet';
import type { ScheduledTripSelection } from './StopArrivalsSheet';

// ---------------------------------------------------------------------------
// 1. Full Multimodal A -> B Trip Planner Sheet (Backend /api/plan + Fallback)
// ---------------------------------------------------------------------------

type MobileTimingMode = 'now' | 'depart_at' | 'arrive_by';

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatHm(date: Date): string {
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function buildTargetMs(dayOffset: number, timeStr: string): number {
  const m = timeStr.trim().match(/^(\d{1,2}):(\d{2})$/);
  const now = new Date();
  const d = new Date(now);
  d.setDate(now.getDate() + dayOffset);
  if (m) {
    const hh = Math.max(0, Math.min(23, Number(m[1])));
    const mm = Math.max(0, Math.min(59, Number(m[2])));
    d.setHours(hh, mm, 0, 0);
  }
  return d.getTime();
}

function shiftHm(timeStr: string, deltaMin: number): { timeStr: string; dayDelta: number } {
  const m = timeStr.trim().match(/^(\d{1,2}):(\d{2})$/);
  const baseMin = m
    ? Number(m[1]) * 60 + Number(m[2])
    : new Date().getHours() * 60 + new Date().getMinutes();
  const total = baseMin + deltaMin;
  const dayDelta = Math.floor(total / 1440);
  const wrapped = ((total % 1440) + 1440) % 1440;
  return {
    timeStr: `${pad2(Math.floor(wrapped / 60))}:${pad2(wrapped % 60)}`,
    dayDelta,
  };
}

function mergeTripOptions(existing: TripOption[], incoming: TripOption[]): TripOption[] {
  const seen = new Set<string>();
  const out: TripOption[] = [];
  for (const opt of [...existing, ...incoming]) {
    const key = `${opt.id}:${opt.departureMs}:${opt.arrivalMs}:${opt.legs.map((l) => l.line || l.mode).join('|')}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(opt);
  }
  out.sort((a, b) => a.departureMs - b.departureMs);
  return out;
}

function safetyBadgeMeta(level?: TripOption['safetyLevel'], customLabel?: string) {
  if (!level) return null;
  if (level === 'assured') {
    return { label: customLabel || 'Coincidenza sicura', bg: '#DCFCE7', fg: '#15803D', border: '#BBF7D0' };
  }
  if (level === 'tight') {
    return { label: customLabel || 'Stretta', bg: '#FFFBEB', fg: '#92400E', border: '#FDE68A' };
  }
  if (level === 'at_risk') {
    return { label: customLabel || 'A rischio', bg: '#FEF2F2', fg: '#B91C1C', border: '#FECACA' };
  }
  return { label: customLabel || 'Persa', bg: '#FEF2F2', fg: '#991B1B', border: '#FCA5A5' };
}

function stopBgForType(vt?: VehicleType): string {
  return vt === 'metro' ? '#E11D48' : vt === 'train' ? '#B91C1C' : vt === 'tram' ? '#B85D43' : '#4A6FA5';
}

function NearbyStopModeBadge({
  vehicleType,
  vehicleTypes,
}: {
  vehicleType?: VehicleType;
  vehicleTypes?: VehicleType[];
}) {
  const types = Array.from(
    new Set(
      (vehicleTypes && vehicleTypes.length > 0 ? vehicleTypes : [vehicleType || 'bus']).map((t) =>
        t === 'metro' || t === 'train' || t === 'tram' ? t : 'bus',
      ),
    ),
  );
  const primary = types[0] ?? 'bus';
  const secondary = types.length > 1 ? types[1] : null;
  const bg = stopBgForType(primary);
  return (
    <View style={styles.nearbyStopBadgeWrap}>
      <View style={[styles.nearbyStopBadge, { backgroundColor: bg }]}>
        {primary === 'metro' ? (
          <Text style={styles.nearbyMetroM}>M</Text>
        ) : primary === 'train' ? (
          <TrainFront size={15} color="#FFFFFF" />
        ) : primary === 'tram' ? (
          <TramFront size={15} color="#FFFFFF" />
        ) : (
          <Bus size={15} color="#FFFFFF" />
        )}
      </View>
      {secondary ? (
        <View
          style={[
            styles.nearbyStopSubDot,
            { backgroundColor: stopBgForType(secondary) },
          ]}
        />
      ) : null}
    </View>
  );
}

interface TripPlannerSheetProps {
  visible: boolean;
  fullPage?: boolean;
  topInset?: number;
  bottomInset?: number;
  from: TripPlannerPoint | null;
  to: TripPlannerPoint | null;
  viewportCenter: { lat: number; lon: number };
  homePlace?: PlaceSearchResult | null;
  workPlace?: PlaceSearchResult | null;
  recentTrips?: RecentTripRecord[];
  reminders?: DepartureReminder[];
  onSetHomePlace?: (p: PlaceSearchResult | null) => void;
  onSetWorkPlace?: (p: PlaceSearchResult | null) => void;
  onPushRecentTrip?: (from: TripPlannerPoint, to: TripPlannerPoint) => void;
  onToggleReminder?: (rem: Omit<DepartureReminder, 'fired'>) => void;
  onRequestMapPick?: (target: 'from' | 'to') => void;
  onSelectParking?: (p: ParkingRecord) => void;
  onShowOptionOnMap?: (opt: TripOption) => void;
  onChangeFrom: (p: TripPlannerPoint | null) => void;
  onChangeTo: (p: TripPlannerPoint | null) => void;
  onSelectedOptionChange: (opt: TripOption | null) => void;
  onRequestCurrentLocation: () => Promise<TripPlannerPoint | null>;
  onSelectVehicleById: (vehicleId: string) => void;
  onClose: () => void;
}

export const TripPlannerSheet = React.memo(function TripPlannerSheet({
  visible,
  fullPage = false,
  topInset = 0,
  bottomInset = 0,
  from,
  to,
  viewportCenter,
  homePlace,
  workPlace,
  recentTrips = [],
  reminders = [],
  onSetHomePlace,
  onSetWorkPlace,
  onPushRecentTrip,
  onToggleReminder,
  onRequestMapPick,
  onSelectParking,
  onShowOptionOnMap,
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
  const [timingMode, setTimingMode] = useState<MobileTimingMode>('now');
  const [dayOffset, setDayOffset] = useState(0);
  const [timeInput, setTimeInput] = useState(() => formatHm(new Date()));

  const [loading, setLoading] = useState(false);
  const [pagingLoading, setPagingLoading] = useState<'earlier' | 'later' | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [planData, setPlanData] = useState<TripPlanResponse | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detailOptionId, setDetailOptionId] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!toastMsg) return;
    const t = setTimeout(() => setToastMsg(null), 2200);
    return () => clearTimeout(t);
  }, [toastMsg]);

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

  const targetEpochMs = useMemo(() => {
    if (timingMode === 'now') return undefined;
    return buildTargetMs(dayOffset, timeInput);
  }, [timingMode, dayOffset, timeInput]);

  useEffect(() => {
    if (!visible || !from || !to) {
      setPlanData(null);
      setSelectedId(null);
      setDetailOptionId(null);
      onSelectedOptionChange(null);
      return;
    }
    const ctrl = new AbortController();
    setLoading(true);
    setErrorMsg(null);
    setDetailOptionId(null);

    const run = async () => {
      try {
        const res = await apiClient.planTrip(
          {
            fromLat: from.lat,
            fromLon: from.lon,
            fromName: from.name,
            toLat: to.lat,
            toLon: to.lon,
            toName: to.name,
            departureMs: timingMode === 'depart_at' ? targetEpochMs : undefined,
            arriveByMs: timingMode === 'arrive_by' ? targetEpochMs : undefined,
            sort,
            mode,
          },
          ctrl.signal,
        );
        if (ctrl.signal.aborted) return;
        setPlanData(res);
        const best =
          res.options.find((o) => o.id === res.recommendedOptionId) ?? res.options[0] ?? null;
        setSelectedId(best?.id ?? null);
        onSelectedOptionChange(best);
        if (res.options.length > 0) {
          onPushRecentTrip?.(from, to);
        }
      } catch (err) {
        if (ctrl.signal.aborted) return;
        // Fallback to local trip planner ONLY on network failure
        try {
          const fallback = await planTripLocally({
            from,
            to,
            mode,
            sort,
            signal: ctrl.signal,
          });
          if (ctrl.signal.aborted) return;
          setPlanData(fallback);
          const best =
            fallback.options.find((o) => o.id === fallback.recommendedOptionId) ??
            fallback.options[0] ??
            null;
          setSelectedId(best?.id ?? null);
          onSelectedOptionChange(best);
        } catch {
          if (!ctrl.signal.aborted) {
            setErrorMsg(
              err instanceof Error && err.message
                ? `Impossibile calcolare il percorso (${err.message}).`
                : 'Nessun percorso trovato tra i punti selezionati.',
            );
          }
        }
      } finally {
        if (!ctrl.signal.aborted) setLoading(false);
      }
    };

    void run();
    return () => ctrl.abort();
  }, [visible, from, to, mode, sort, timingMode, targetEpochMs, onSelectedOptionChange, onPushRecentTrip]);

  const handleLoadMore = useCallback(
    async (direction: 'earlier' | 'later') => {
      if (!from || !to || !planData?.options?.length || pagingLoading) return;
      const times = planData.options
        .map((o) => o.departureMs)
        .filter((ms) => Number.isFinite(ms));
      if (times.length === 0) return;
      const anchor = direction === 'earlier' ? Math.min(...times) - 45 * 60_000 : Math.max(...times) + 45 * 60_000;
      setPagingLoading(direction);
      try {
        const res = await apiClient.planTrip({
          fromLat: from.lat,
          fromLon: from.lon,
          fromName: from.name,
          toLat: to.lat,
          toLon: to.lon,
          toName: to.name,
          departureMs: direction === 'later' ? anchor : undefined,
          arriveByMs: direction === 'earlier' ? Math.max(Date.now() + 60_000, anchor + 30 * 60_000) : undefined,
          sort,
          mode,
        });
        setPlanData((prev) =>
          prev
            ? {
                ...prev,
                options: mergeTripOptions(prev.options, res.options),
              }
            : res,
        );
      } catch {
        setToastMsg('Nessuna corsa aggiuntiva trovata');
      } finally {
        setPagingLoading(null);
      }
    },
    [from, mode, pagingLoading, planData?.options, sort, to],
  );

  const handleShareTrip = useCallback(
    async (opt?: TripOption) => {
      if (!from || !to) return;
      const params = new URLSearchParams({
        from: `${from.lat.toFixed(5)},${from.lon.toFixed(5)}`,
        to: `${to.lat.toFixed(5)},${to.lon.toFixed(5)}`,
      });
      if (from.name) params.set('fromName', from.name);
      if (to.name) params.set('toName', to.name);
      const url = `https://margined.it/map?${params.toString()}`;
      const summary = opt
        ? `${from.name || 'Partenza'} → ${to.name || 'Destinazione'} (${Math.max(1, Math.round(opt.totalDurationSec / 60))} min, ${opt.transfers} cambi)`
        : `${from.name || 'Partenza'} → ${to.name || 'Destinazione'}`;
      try {
        await Share.share({ message: `${summary}\n${url}`, url });
      } catch {
        // ignore cancel
      }
    },
    [from, to],
  );

  const handleSavePlaceShortcut = useCallback(
    (kind: 'home' | 'work', pt: TripPlannerPoint) => {
      const place: PlaceSearchResult = {
        id: `${kind}:${pt.lat.toFixed(4)},${pt.lon.toFixed(4)}`,
        name: pt.name || (kind === 'home' ? 'Casa' : 'Lavoro'),
        subtitle: `${pt.lat.toFixed(4)}, ${pt.lon.toFixed(4)}`,
        kind: 'point',
        lat: pt.lat,
        lon: pt.lon,
        feedId: pt.feedId,
        stopId: pt.stopId,
      };
      if (kind === 'home') {
        onSetHomePlace?.(place);
        setToastMsg('Salvato come Casa');
      } else {
        onSetWorkPlace?.(place);
        setToastMsg('Salvato come Lavoro');
      }
    },
    [onSetHomePlace, onSetWorkPlace],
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

  const detailOption = useMemo(
    () => (planData?.options ?? []).find((o) => o.id === detailOptionId) ?? null,
    [detailOptionId, planData?.options],
  );

  const hasTransitOptions = useMemo(
    () => (planData?.options ?? []).some((o) => o.legs.some((l) => l.mode === 'transit')),
    [planData?.options],
  );

  if (!visible) return null;

  const headerNode = (
    <View style={styles.appleHead}>
      <View style={styles.appleTopRow}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          {detailOption && (
            <Pressable
              onPress={() => setDetailOptionId(null)}
              style={styles.appleIconBtn}
              accessibilityLabel="Torna alle opzioni"
            >
              <ArrowLeft size={15} color="#1C1C1E" />
            </Pressable>
          )}
          <Text style={styles.appleTitle}>{detailOption ? 'Dettagli viaggio' : 'Percorso'}</Text>
        </View>
        <View style={styles.rowGap5}>
          {loading && <ActivityIndicator size="small" color="#8E8E93" />}
          {from && to && (
            <Pressable
              onPress={() => void handleShareTrip(detailOption ?? undefined)}
              style={styles.appleIconBtn}
              accessibilityLabel="Condividi percorso"
            >
              <Share2 size={14} color="#1C1C1E" />
            </Pressable>
          )}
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
          {!fullPage && (
            <Pressable onPress={onClose} style={styles.appleIconBtn} accessibilityLabel="Chiudi">
              <X size={15} color="#636366" />
            </Pressable>
          )}
        </View>
      </View>

      {!detailOption && (
        <>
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
                { id: 'train', label: 'Treni' },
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
        </>
      )}
    </View>
  );

  const renderDetailedTimeline = (opt: TripOption) => {
    const firstTransit = opt.legs.find((l) => l.mode === 'transit');
    const remId = `trip:${opt.id}:${opt.departureMs}`;
    const isRemSaved = reminders.some((r) => r.id === remId);
    const safety = safetyBadgeMeta(opt.safetyLevel, opt.safetyBadge);
    return (
      <View style={{ gap: 10 }}>
        <View style={styles.detailHeroCard}>
          <View style={styles.rowBetween}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text numberOfLines={1} style={styles.detailHeroRoute}>
                {from?.name || 'Partenza'} → {to?.name || 'Destinazione'}
              </Text>
              <Text style={styles.detailHeroSub}>
                {formatClockTime(opt.departureMs)} – {formatClockTime(opt.arrivalMs)} ·{' '}
                {(opt.totalDistanceMeters / 1000).toFixed(1)} km
              </Text>
            </View>
            <View style={{ alignItems: 'flex-end' }}>
              <Text style={styles.appleDuration}>
                {Math.max(1, Math.round(opt.totalDurationSec / 60))}{' '}
                <Text style={styles.appleDurationUnit}>min ({opt.transfers})</Text>
              </Text>
            </View>
          </View>
          <View style={[styles.wrapRowInline, { marginTop: 6 }]}>
            {safety && (
              <View
                style={[
                  styles.safetyPill,
                  { backgroundColor: safety.bg, borderColor: safety.border },
                ]}
              >
                <Text style={[styles.safetyPillText, { color: safety.fg }]}>{safety.label}</Text>
              </View>
            )}
            {opt.estimatedCostEur != null && (
              <View style={styles.infoMiniChip}>
                <Text style={styles.infoMiniChipText}>~€{opt.estimatedCostEur.toFixed(2)}</Text>
              </View>
            )}
            {onShowOptionOnMap && (
              <Pressable
                onPress={() => onShowOptionOnMap(opt)}
                style={[styles.infoMiniChip, { backgroundColor: '#1D1D1F', borderColor: '#1D1D1F' }]}
              >
                <MapIcon size={11} color="#FFFFFF" />
                <Text style={[styles.infoMiniChipText, { color: '#FFFFFF' }]}>Mappa</Text>
              </Pressable>
            )}
            {onToggleReminder && (
              <Pressable
                onPress={() => {
                  onToggleReminder({
                    id: remId,
                    line: firstTransit?.line || opt.modeSummary,
                    destination: to?.name || opt.title,
                    stopName: firstTransit?.fromName || from?.name || 'Partenza',
                    targetMs: opt.departureMs,
                    notifyBeforeMin: 10,
                  });
                  setToastMsg(isRemSaved ? 'Promemoria rimosso' : 'Promemoria salvato');
                }}
                style={[styles.infoMiniChip, isRemSaved && { backgroundColor: '#EFF6FF', borderColor: '#93C5FD' }]}
              >
                <Bell size={11} color={isRemSaved ? '#007AFF' : '#475569'} />
                <Text style={[styles.infoMiniChipText, isRemSaved && { color: '#007AFF' }]}>
                  {isRemSaved ? 'Avviso attivo' : 'Ricordami'}
                </Text>
              </Pressable>
            )}
          </View>
          {opt.coincidenceSummary?.headline ? (
            <Text style={[styles.appleSecondaryText, { marginTop: 4 }]}>
              {opt.coincidenceSummary.headline}
            </Text>
          ) : null}
        </View>

        {opt.selectedParking && (
          <Pressable
            onPress={() => onSelectParking?.(opt.selectedParking!)}
            style={styles.hubHighlightCard}
          >
            <ParkingSquare size={18} color="#007AFF" />
            <View style={{ flex: 1 }}>
              <Text style={styles.suggestTitle}>
                Park & Ride · {opt.selectedParking.name}
              </Text>
              <Text style={styles.suggestSub}>
                {opt.selectedParking.freeSpots ?? '?'} posti liberi · Tocca per dettagli
              </Text>
            </View>
          </Pressable>
        )}

        <View style={styles.detailTimelineWrap}>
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
            const stopCnt = leg.stopCount ?? leg.intermediateStops?.length ?? 0;
            return (
              <View key={idx} style={{ gap: 4 }}>
                {waitMin >= 1 && (
                  <View style={[styles.waitBadge, { alignSelf: 'flex-start', marginLeft: 18 }]}>
                    <Text style={styles.waitBadgeText}>Attesa {waitMin} min</Text>
                  </View>
                )}
                <Pressable
                  style={styles.detailLegCard}
                  onPress={() => {
                    if (leg.vehicleId) onSelectVehicleById(leg.vehicleId);
                  }}
                >
                  <View
                    style={[
                      styles.detailLegBar,
                      { backgroundColor: isTransit ? vis.lineBg : '#CBD5E1' },
                    ]}
                  />
                  <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                    <View style={[styles.rowBetween, { alignItems: 'center' }]}>
                      <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 6, minWidth: 0 }}>
                        {legOpIcon && (
                          <Image
                            source={legOpIcon}
                            style={{ width: 24, height: 16 }}
                            resizeMode="contain"
                          />
                        )}
                        <Text numberOfLines={1} style={styles.detailLegTitle}>
                          {leg.mode === 'walk'
                            ? `A piedi · ${Math.round(leg.distanceMeters)} m`
                            : leg.mode === 'car'
                              ? `Auto · ${(leg.distanceMeters / 1000).toFixed(1)} km`
                              : leg.mode === 'bike'
                                ? `Bici · ${(leg.distanceMeters / 1000).toFixed(1)} km`
                                : `${vis.lineCode || leg.line} → ${leg.headsign || leg.toName}`}
                        </Text>
                      </View>
                      <Text style={styles.appleStepTime}>
                        {Math.max(1, Math.round(leg.durationSec / 60))} min
                      </Text>
                    </View>
                    <Text style={styles.appleSecondaryText}>
                      {formatClockTime(leg.departureMs) ?? ''} {leg.fromName}
                      {leg.platformLabel ? ` · ${leg.platformLabel}` : ''}
                    </Text>
                    <Text style={styles.appleSecondaryText}>
                      {formatClockTime(leg.arrivalMs) ?? ''} {leg.toName}
                      {stopCnt > 0 ? ` · ${stopCnt} fermate` : ''}
                    </Text>
                    {leg.vehicleId ? (
                      <Text style={styles.liveTapHint}>● Mezzo live · Tocca per seguire</Text>
                    ) : null}
                  </View>
                </Pressable>
              </View>
            );
          })}
        </View>
      </View>
    );
  };

  const plannerBody = (
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[
          styles.appleBodyContent,
          fullPage && { paddingBottom: Math.max(96, bottomInset + 86) },
        ]}
        keyboardShouldPersistTaps="handled"
      >
        {toastMsg ? (
          <View style={styles.toastBanner}>
            <Text style={styles.toastBannerText}>{toastMsg}</Text>
          </View>
        ) : null}

        {detailOption ? (
          renderDetailedTimeline(detailOption)
        ) : (
          <>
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

                <View style={styles.pickerQuickRow}>
                  {onRequestMapPick && (
                    <Pressable
                      style={styles.quickActionChip}
                      onPress={() => {
                        const field = editingField;
                        setEditingField(null);
                        onRequestMapPick(field);
                      }}
                    >
                      <Crosshair size={12} color="#007AFF" />
                      <Text style={styles.quickActionChipText}>Scegli su mappa</Text>
                    </Pressable>
                  )}
                  {homePlace && (
                    <Pressable
                      style={styles.quickActionChip}
                      onPress={() => {
                        const pt: TripPlannerPoint = {
                          lat: homePlace.lat,
                          lon: homePlace.lon,
                          name: homePlace.name || 'Casa',
                        };
                        if (editingField === 'from') onChangeFrom(pt);
                        else onChangeTo(pt);
                        setEditingField(null);
                      }}
                    >
                      <Home size={12} color="#1C1C1E" />
                      <Text style={styles.quickActionChipText}>Casa</Text>
                    </Pressable>
                  )}
                  {workPlace && (
                    <Pressable
                      style={styles.quickActionChip}
                      onPress={() => {
                        const pt: TripPlannerPoint = {
                          lat: workPlace.lat,
                          lon: workPlace.lon,
                          name: workPlace.name || 'Lavoro',
                        };
                        if (editingField === 'from') onChangeFrom(pt);
                        else onChangeTo(pt);
                        setEditingField(null);
                      }}
                    >
                      <Briefcase size={12} color="#1C1C1E" />
                      <Text style={styles.quickActionChipText}>Lavoro</Text>
                    </Pressable>
                  )}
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

            {/* Timing controls inside scroll view (scrolls away while browsing options) */}
            <View style={styles.timingBox}>
              <View style={styles.appleSegmented}>
                {(
                  [
                    { id: 'now', label: 'Adesso' },
                    { id: 'depart_at', label: 'Parti alle' },
                    { id: 'arrive_by', label: 'Arriva entro' },
                  ] as Array<{ id: MobileTimingMode; label: string }>
                ).map((t) => {
                  const active = timingMode === t.id;
                  return (
                    <Pressable
                      key={t.id}
                      onPress={() => {
                        setTimingMode(t.id);
                        if (t.id !== 'now' && !/^\d{1,2}:\d{2}$/.test(timeInput)) {
                          setTimeInput(formatHm(new Date()));
                        }
                      }}
                      style={[styles.appleSegItem, active && styles.appleSegItemActive]}
                    >
                      <Text style={[styles.appleSegText, active && styles.appleSegTextActive]}>
                        {t.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>

              {timingMode !== 'now' && (
                <View style={{ gap: 6, marginTop: 6 }}>
                  <View style={styles.timingRow}>
                    {[
                      { offset: 0, label: 'Oggi' },
                      { offset: 1, label: 'Domani' },
                      { offset: 2, label: '+2 gg' },
                    ].map((d) => {
                      const active = dayOffset === d.offset;
                      return (
                        <Pressable
                          key={d.offset}
                          onPress={() => setDayOffset(d.offset)}
                          style={[styles.dayPill, active && styles.dayPillActive]}
                        >
                          <Text style={[styles.dayPillText, active && styles.dayPillTextActive]}>
                            {d.label}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                  <View style={styles.timingRow}>
                    {[-30, -15].map((delta) => (
                      <Pressable
                        key={delta}
                        style={styles.stepTimeBtn}
                        onPress={() => {
                          const s = shiftHm(timeInput, delta);
                          setTimeInput(s.timeStr);
                          setDayOffset((prev) => Math.max(0, Math.min(7, prev + s.dayDelta)));
                        }}
                      >
                        <Text style={styles.stepTimeText}>{delta}m</Text>
                      </Pressable>
                    ))}
                    <TextInput
                      value={timeInput}
                      onChangeText={setTimeInput}
                      placeholder="HH:MM"
                      keyboardType="numbers-and-punctuation"
                      maxLength={5}
                      style={styles.timeField}
                    />
                    {[15, 30].map((delta) => (
                      <Pressable
                        key={delta}
                        style={styles.stepTimeBtn}
                        onPress={() => {
                          const s = shiftHm(timeInput, delta);
                          setTimeInput(s.timeStr);
                          setDayOffset((prev) => Math.max(0, Math.min(7, prev + s.dayDelta)));
                        }}
                      >
                        <Text style={styles.stepTimeText}>+{delta}m</Text>
                      </Pressable>
                    ))}
                  </View>
                </View>
              )}
            </View>

            {/* Shortcuts & Recent trips when destination is empty */}
            {!to && !editingField && (
              <View style={{ gap: 8 }}>
                {(homePlace || workPlace) && (
                  <View style={styles.timingRow}>
                    {homePlace && (
                      <Pressable
                        style={styles.shortcutCard}
                        onPress={() =>
                          onChangeTo({
                            lat: homePlace.lat,
                            lon: homePlace.lon,
                            name: homePlace.name || 'Casa',
                          })
                        }
                      >
                        <Home size={14} color="#007AFF" />
                        <Text numberOfLines={1} style={styles.shortcutCardText}>
                          Casa
                        </Text>
                      </Pressable>
                    )}
                    {workPlace && (
                      <Pressable
                        style={styles.shortcutCard}
                        onPress={() =>
                          onChangeTo({
                            lat: workPlace.lat,
                            lon: workPlace.lon,
                            name: workPlace.name || 'Lavoro',
                          })
                        }
                      >
                        <Briefcase size={14} color="#007AFF" />
                        <Text numberOfLines={1} style={styles.shortcutCardText}>
                          Lavoro
                        </Text>
                      </Pressable>
                    )}
                  </View>
                )}

                {recentTrips.length > 0 && (
                  <View style={{ gap: 6 }}>
                    <Text style={styles.appleSectionLabel}>PERCORSI RECENTI</Text>
                    {recentTrips.slice(0, 5).map((rt, idx) => (
                      <Pressable
                        key={`${rt.savedAt}-${idx}`}
                        style={styles.suggestRow}
                        onPress={() => {
                          onChangeFrom(rt.from);
                          onChangeTo(rt.to);
                        }}
                      >
                        <Route size={14} color="#636366" />
                        <View style={{ flex: 1, minWidth: 0 }}>
                          <Text numberOfLines={1} style={styles.applePrimaryText}>
                            {rt.from.name || 'Partenza'} → {rt.to.name || 'Destinazione'}
                          </Text>
                        </View>
                      </Pressable>
                    ))}
                  </View>
                )}
              </View>
            )}

            {/* Save destination as Casa / Lavoro */}
            {to && (onSetHomePlace || onSetWorkPlace) && (
              <View style={styles.timingRow}>
                {onSetHomePlace && (
                  <Pressable
                    style={styles.quickActionChip}
                    onPress={() => handleSavePlaceShortcut('home', to)}
                  >
                    <Home size={11} color="#475569" />
                    <Text style={styles.quickActionChipText}>Salva Casa</Text>
                  </Pressable>
                )}
                {onSetWorkPlace && (
                  <Pressable
                    style={styles.quickActionChip}
                    onPress={() => handleSavePlaceShortcut('work', to)}
                  >
                    <Briefcase size={11} color="#475569" />
                    <Text style={styles.quickActionChipText}>Salva Lavoro</Text>
                  </Pressable>
                )}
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

            {hasTransitOptions && (
              <Pressable
                style={styles.pagingBtn}
                disabled={pagingLoading !== null}
                onPress={() => void handleLoadMore('earlier')}
              >
                <Text style={styles.pagingBtnText}>
                  {pagingLoading === 'earlier' ? 'Caricamento…' : '↑ Corse precedenti'}
                </Text>
              </Pressable>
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
              const safety = safetyBadgeMeta(opt.safetyLevel, opt.safetyBadge);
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

                  {(safety || opt.selectedParking || opt.estimatedCostEur != null) && (
                    <View style={styles.wrapRowInline}>
                      {safety && (
                        <View
                          style={[
                            styles.safetyPill,
                            { backgroundColor: safety.bg, borderColor: safety.border },
                          ]}
                        >
                          <Text style={[styles.safetyPillText, { color: safety.fg }]}>
                            {safety.label}
                          </Text>
                        </View>
                      )}
                      {opt.selectedParking && (
                        <View style={styles.infoMiniChip}>
                          <ParkingSquare size={10} color="#007AFF" />
                          <Text style={styles.infoMiniChipText}>
                            {opt.selectedParking.name}
                          </Text>
                        </View>
                      )}
                      {opt.estimatedCostEur != null && (
                        <Text style={styles.appleMetaRight}>
                          ~€{opt.estimatedCostEur.toFixed(2)}
                        </Text>
                      )}
                    </View>
                  )}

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
                      {opt.coincidenceSummary?.headline ? (
                        <Text style={styles.appleSecondaryText}>
                          {opt.coincidenceSummary.headline}
                        </Text>
                      ) : null}
                      {opt.legs.map((leg, idx) => {
                        const vis = resolveTripLegVisual(leg);
                        const isTransit = leg.mode === 'transit';
                        const prevLeg = idx > 0 ? opt.legs[idx - 1] : null;
                        const waitMin =
                          isTransit && prevLeg?.arrivalMs && leg.departureMs
                            ? Math.max(
                                0,
                                Math.round((leg.departureMs - prevLeg.arrivalMs) / 60_000),
                              )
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
                      <View style={styles.timingRow}>
                        <Pressable
                          onPress={() => setDetailOptionId(opt.id)}
                          style={[styles.detailOpenBtn, { flex: 1 }]}
                        >
                          <Text style={styles.detailOpenBtnText}>Dettagli viaggio</Text>
                        </Pressable>
                        {onShowOptionOnMap && (
                          <Pressable
                            onPress={() => onShowOptionOnMap(opt)}
                            style={[styles.detailOpenBtn, { flex: 1, backgroundColor: '#1D1D1F' }]}
                          >
                            <Text style={[styles.detailOpenBtnText, { color: '#FFFFFF' }]}>
                              Mostra su mappa
                            </Text>
                          </Pressable>
                        )}
                      </View>
                    </View>
                  )}
                </Pressable>
              );
            })}

            {hasTransitOptions && (
              <Pressable
                style={styles.pagingBtn}
                disabled={pagingLoading !== null}
                onPress={() => void handleLoadMore('later')}
              >
                <Text style={styles.pagingBtnText}>
                  {pagingLoading === 'later' ? 'Caricamento…' : '↓ Corse successive'}
                </Text>
              </Pressable>
            )}
          </>
        )}
      </ScrollView>
  );

  if (fullPage) {
    return (
      <View style={[styles.fullPageContainer, { paddingTop: Math.max(12, topInset + 8) }]}>
        <View style={styles.fullPageHeader}>{headerNode}</View>
        {plannerBody}
      </View>
    );
  }

  return (
    <DraggableBottomSheet visible={visible} initialSnap="half" onClose={onClose} header={headerNode}>
      {plannerBody}
    </DraggableBottomSheet>
  );
});

// ---------------------------------------------------------------------------
// 2. Line Timetable Sheet
// ---------------------------------------------------------------------------

interface LineTimetableSheetProps {
  visible: boolean;
  fullPage?: boolean;
  topInset?: number;
  bottomInset?: number;
  target: TimetableTarget | null;
  viewportCenter: { lat: number; lon: number };
  reminders?: DepartureReminder[];
  onToggleReminder?: (rem: Omit<DepartureReminder, 'fired'>) => void;
  onShowLineOnMap?: () => void;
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

type DirectoryModeFilter = 'all' | 'metro' | 'tram' | 'train' | 'bus' | 'ship';

export const LineTimetableSheet = React.memo(function LineTimetableSheet({
  visible,
  fullPage = false,
  topInset = 0,
  bottomInset = 0,
  target,
  viewportCenter,
  reminders = [],
  onToggleReminder,
  onShowLineOnMap,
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

  const [areaLines, setAreaLines] = useState<LineSearchResult[]>([]);
  const [areaLoading, setAreaLoading] = useState(false);
  const [dirModeFilter, setDirModeFilter] = useState<DirectoryModeFilter>('all');

  const [timetable, setTimetable] = useState<LineTimetableResponse | null>(null);
  const [loading, setLoading] = useState(false);
  // -1 means "Tutte" (default) so live runs in both directions appear immediately
  const [dirIdx, setDirIdx] = useState(-1);
  const [showAllDay, setShowAllDay] = useState(false);
  const [stopPickerOpen, setStopPickerOpen] = useState(false);
  const [stopsExpanded, setStopsExpanded] = useState(false);

  // Load nearby lines when browsing directory
  useEffect(() => {
    if (!visible || target) return;
    const ctrl = new AbortController();
    setAreaLoading(true);
    const params = new URLSearchParams({
      minLat: String(viewportCenter.lat - 0.08),
      maxLat: String(viewportCenter.lat + 0.08),
      minLon: String(viewportCenter.lon - 0.1),
      maxLon: String(viewportCenter.lon + 0.1),
      limit: '120',
    });
    fetch(`${API_HTTP_BASE}/api/lines/area?${params.toString()}`, { signal: ctrl.signal })
      .then((res) => (res.ok ? res.json() : { lines: [] }))
      .then((json: { lines?: LineSearchResult[] }) => {
        if (!ctrl.signal.aborted) {
          setAreaLines(Array.isArray(json.lines) ? json.lines : []);
        }
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setAreaLines([]);
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setAreaLoading(false);
      });
    return () => ctrl.abort();
  }, [visible, target, viewportCenter.lat, viewportCenter.lon]);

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
      setStopPickerOpen(false);
      onLineMapFocusChange(null);
      return;
    }
    const ctrl = new AbortController();
    setLoading(true);
    setDirIdx(-1);
    setShowAllDay(false);
    setStopPickerOpen(false);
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
        .filter((tr) => showAllDay || !tr.isPassed)
        .map((tr) => ({ ...tr, headsign: tr.headsign || d.headsign })),
    );
    list.sort(
      (a, b) =>
        (a.targetStopMs ?? a.realTimeDepartureMs) - (b.targetStopMs ?? b.realTimeDepartureMs),
    );
    return list;
  }, [activeDirection, showAllDay, timetable]);
  const groupedStops = useMemo(() => {
    if (!timetable) return [];
    const dirs = activeDirection ? [activeDirection] : timetable.directions.slice(0, 1);
    return dirs.length > 0 ? groupTimetableStops(dirs) : [];
  }, [activeDirection, timetable]);

  const filteredAreaLines = useMemo(() => {
    if (dirModeFilter === 'all') return areaLines;
    return areaLines.filter((l) => l.vehicleType === dirModeFilter);
  }, [areaLines, dirModeFilter]);

  if (!visible) return null;

  const headerNode = (
    <View style={styles.sheetHead}>
      <View style={styles.sheetTopRow}>
        <View style={styles.sheetTitleWrap}>
          {target ? (
            <Pressable onPress={() => onSelectTarget(null)} style={styles.iconBtn}>
              <ArrowLeft size={15} color={LIQUID_COLORS.inkSecondary} />
            </Pressable>
          ) : (
            <View style={[styles.badgeIcon, { backgroundColor: LIQUID_COLORS.well }]}>
              <Clock size={15} color={LIQUID_COLORS.inkPrimary} />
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
            ) : !target ? (
              <Text numberOfLines={1} style={styles.subtitleSmall}>
                Linee vicine e ricerca numero treno
              </Text>
            ) : null}
          </View>
        </View>
        <View style={styles.rowGap5}>
          {target && onShowLineOnMap && (
            <Pressable
              onPress={onShowLineOnMap}
              style={styles.mapActionChip}
              accessibilityLabel="Vedi linea su mappa"
            >
              <MapIcon size={12} color="#FFFFFF" />
              <Text style={styles.mapActionChipText}>Mappa</Text>
            </Pressable>
          )}
          {!fullPage && (
            <Pressable onPress={onClose} style={styles.iconBtn}>
              <X size={15} color={LIQUID_COLORS.inkSecondary} />
            </Pressable>
          )}
        </View>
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

      {timetable && (
        <View style={styles.rowBetween}>
          <Pressable
            onPress={() => setStopPickerOpen((v) => !v)}
            style={styles.depStopBtn}
          >
            <MapPin size={12} color="#475569" />
            <Text numberOfLines={1} style={styles.depStopText}>
              Da: {target?.stopName || timetable.filterStopName || 'Capolinea'}
            </Text>
            <ChevronDown size={12} color="#64748B" />
          </Pressable>

          <View style={styles.prossimeToggle}>
            <Pressable
              onPress={() => setShowAllDay(false)}
              style={[styles.prossimeItem, !showAllDay && styles.prossimeItemActive]}
            >
              <Text style={[styles.prossimeText, !showAllDay && styles.prossimeTextActive]}>
                Prossime
              </Text>
            </Pressable>
            <Pressable
              onPress={() => setShowAllDay(true)}
              style={[styles.prossimeItem, showAllDay && styles.prossimeItemActive]}
            >
              <Text style={[styles.prossimeText, showAllDay && styles.prossimeTextActive]}>
                Oggi
              </Text>
            </Pressable>
          </View>
        </View>
      )}
    </View>
  );

  const timetableBody = (
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[
          styles.bodyContent,
          fullPage && { paddingBottom: Math.max(96, bottomInset + 86) },
        ]}
      >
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
              {lineQuery.length > 0 && (
                <Pressable onPress={() => setLineQuery('')} hitSlop={8}>
                  <X size={14} color="#64748B" />
                </Pressable>
              )}
            </View>

            {lineQuery.trim().length === 0 ? (
              <View style={{ gap: 8 }}>
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={styles.chipsScroll}
                >
                  {(
                    [
                      { id: 'all', label: 'Tutte' },
                      { id: 'metro', label: 'Metro' },
                      { id: 'tram', label: 'Tram' },
                      { id: 'train', label: 'Treni' },
                      { id: 'bus', label: 'Bus' },
                      { id: 'ship', label: 'Navi' },
                    ] as Array<{ id: DirectoryModeFilter; label: string }>
                  ).map((mf) => {
                    const active = dirModeFilter === mf.id;
                    return (
                      <Pressable
                        key={mf.id}
                        onPress={() => setDirModeFilter(mf.id)}
                        style={[styles.filterPill, active && styles.filterPillActive]}
                      >
                        <Text style={[styles.filterText, active && styles.filterTextActive]}>
                          {mf.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </ScrollView>

                <Text style={styles.sectionTitle}>
                  Linee vicine ({filteredAreaLines.length})
                </Text>

                {areaLoading && filteredAreaLines.length === 0 ? (
                  <ActivityIndicator size="small" color="#007AFF" style={{ marginTop: 12 }} />
                ) : filteredAreaLines.length === 0 ? (
                  <Text style={styles.emptyText}>
                    Nessuna linea trovata in quest'area. Sposta la mappa o cerca una linea.
                  </Text>
                ) : (
                  <FlatList
                    data={filteredAreaLines}
                    scrollEnabled={false}
                    initialNumToRender={16}
                    maxToRenderPerBatch={16}
                    windowSize={5}
                    keyExtractor={(l, idx) => `area-${l.feedId}-${l.routeId}-${l.line}-${idx}`}
                    ItemSeparatorComponent={() => <View style={{ height: 6 }} />}
                    renderItem={({ item: l }) => (
                      <Pressable
                        style={styles.suggestRow}
                        onPress={() =>
                          onSelectTarget({
                            feedId: l.feedId,
                            line: l.line,
                            label: l.longName,
                            lat: l.center?.lat ?? viewportCenter.lat,
                            lon: l.center?.lon ?? viewportCenter.lon,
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
                            Linea {l.line}
                            {l.longName ? ` · ${l.longName}` : ''}
                          </Text>
                          <Text numberOfLines={1} style={styles.suggestSub}>
                            {[l.operator, l.city, l.liveCount > 0 ? `${l.liveCount} live` : '']
                              .filter(Boolean)
                              .join(' · ')}
                          </Text>
                        </View>
                      </Pressable>
                    )}
                  />
                )}
              </View>
            ) : (
              <>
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
              </>
            )}
          </View>
        ) : loading && !timetable ? (
          <ActivityIndicator size="small" color="#007AFF" style={{ marginTop: 20 }} />
        ) : visibleTrips.length > 0 || groupedStops.length > 0 ? (
          <View style={{ gap: 8 }}>
            {stopPickerOpen && (
              <View style={styles.applePickerBox}>
                <Pressable
                  style={styles.appleSuggestRow}
                  onPress={() => {
                    setStopPickerOpen(false);
                    if (target) {
                      onSelectTarget({
                        ...target,
                        stopId: undefined,
                        stopName: undefined,
                      });
                    }
                  }}
                >
                  <MapPin size={14} color="#007AFF" />
                  <Text style={styles.applePrimaryText}>Capolinea (inizio corsa)</Text>
                </Pressable>
                {groupedStops.map((gs, idx) => (
                  <Pressable
                    key={`pick-${gs.baseKey}-${idx}`}
                    style={styles.appleSuggestRow}
                    onPress={() => {
                      setStopPickerOpen(false);
                      if (target) {
                        onSelectTarget({
                          ...target,
                          stopId: Array.from(gs.stopIds)[0] ?? gs.meta.stopId,
                          stopName: gs.displayName,
                          lat: gs.meta.lat,
                          lon: gs.meta.lon,
                        });
                      }
                    }}
                  >
                    <View style={styles.stopDotSmall} />
                    <Text numberOfLines={1} style={styles.applePrimaryText}>
                      {gs.displayName}
                    </Text>
                  </Pressable>
                ))}
              </View>
            )}

            <Text style={styles.sectionTitle}>
              {showAllDay ? 'Corse di oggi' : 'Prossime partenze'} ({visibleTrips.length})
            </Text>

            {visibleTrips.length === 0 ? (
              <Text style={styles.emptyText}>
                Nessuna corsa rimanente. Prova a selezionare "Oggi".
              </Text>
            ) : (
              <FlatList
                data={visibleTrips.slice(0, 80)}
                scrollEnabled={false}
                initialNumToRender={16}
                maxToRenderPerBatch={16}
                windowSize={5}
                keyExtractor={(tr) => `${tr.tripId}-${tr.targetStopMs ?? tr.realTimeDepartureMs}`}
                ItemSeparatorComponent={() => <View style={{ height: 6 }} />}
                renderItem={({ item: tr }) => {
                  const effMs = tr.targetStopMs ?? tr.realTimeDepartureMs;
                  const delayMin =
                    typeof tr.delaySec === 'number' && Math.abs(tr.delaySec) >= 45
                      ? Math.round(tr.delaySec / 60)
                      : 0;
                  const remId = `tt:${timetable?.feedId}:${tr.tripId}`;
                  const isRemSaved = reminders.some((r) => r.id === remId);
                  return (
                    <Pressable
                      style={[
                        styles.verticalTripRow,
                        tr.isLive && styles.verticalTripRowLive,
                        tr.isCancelled && styles.verticalTripRowCancelled,
                        tr.isPassed && showAllDay && { opacity: 0.55 },
                      ]}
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
                            realTimeMs: effMs,
                            delaySec: tr.delaySec,
                            platformLabel: tr.platformLabel,
                          });
                        }
                      }}
                    >
                      <Text
                        style={[
                          styles.verticalTripClock,
                          tr.isCancelled && { textDecorationLine: 'line-through', color: '#DC2626' },
                        ]}
                      >
                        {formatClockTime(effMs) ?? '--:--'}
                      </Text>

                      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
                          {tr.isCancelled ? (
                            <Text style={styles.ttCancelledText}>Soppresso</Text>
                          ) : tr.isLive ? (
                            <Text style={styles.ttLiveText}>● LIVE</Text>
                          ) : (
                            <Text style={styles.ttSchedText}>Programmato</Text>
                          )}
                          {delayMin !== 0 && !tr.isCancelled && (
                            <Text
                              style={[
                                styles.ttDelayBadge,
                                { color: delayMin > 0 ? '#DC2626' : '#7C3AED' },
                              ]}
                            >
                              {delayMin > 0 ? `+${delayMin}'` : `${delayMin}'`}
                            </Text>
                          )}
                          {tr.platformLabel ? (
                            <Text style={styles.ttPlatformText}>{tr.platformLabel}</Text>
                          ) : null}
                        </View>
                        <Text numberOfLines={1} style={styles.suggestSub}>
                          {tr.headsign ? `→ ${tr.headsign}` : ''}
                          {tr.arrivalMs ? ` · Arrivo ${formatClockTime(tr.arrivalMs)}` : ''}
                        </Text>
                      </View>

                      {onToggleReminder && !tr.isPassed && !tr.isCancelled && (
                        <Pressable
                          hitSlop={8}
                          onPress={(e) => {
                            e.stopPropagation();
                            onToggleReminder({
                              id: remId,
                              line: timetable?.line || target.line,
                              destination: tr.headsign || '',
                              stopName: target.stopName || timetable?.filterStopName || 'Capolinea',
                              targetMs: effMs,
                              notifyBeforeMin: 10,
                            });
                          }}
                          style={[
                            styles.bellIconBtn,
                            isRemSaved && { backgroundColor: '#EFF6FF', borderColor: '#93C5FD' },
                          ]}
                        >
                          <Bell
                            size={13}
                            color={isRemSaved ? '#007AFF' : '#64748B'}
                            fill={isRemSaved ? '#007AFF' : 'transparent'}
                          />
                        </Pressable>
                      )}
                    </Pressable>
                  );
                }}
              />
            )}

            <Pressable
              onPress={() => setStopsExpanded((v) => !v)}
              style={styles.stopsCollapseHeader}
            >
              <Text style={styles.sectionTitle}>
                Fermate del percorso ({groupedStops.length})
              </Text>
              <Text style={styles.appleActionText}>
                {stopsExpanded ? 'Nascondi' : 'Mostra'}
              </Text>
            </Pressable>
            {stopsExpanded &&
              groupedStops.map((gs, idx) => (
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
  );

  if (fullPage) {
    return (
      <View style={[styles.fullPageContainer, { paddingTop: Math.max(12, topInset + 8) }]}>
        <View style={styles.fullPageHeader}>{headerNode}</View>
        {timetableBody}
      </View>
    );
  }

  return (
    <DraggableBottomSheet visible={visible} initialSnap="half" onClose={onClose} header={headerNode}>
      {timetableBody}
    </DraggableBottomSheet>
  );
});

// ---------------------------------------------------------------------------
// 3. Nearby Hub Sheet / Dedicated View
// ---------------------------------------------------------------------------

export const NearbyHubSheet = React.memo(function NearbyHubSheet({
  visible,
  fullPage = false,
  topInset = 0,
  bottomInset = 0,
  lat,
  lon,
  onRecenterGps,
  onSelectStop,
  onSelectParking,
  onSelectFuel,
  onSelectMicromobility,
  onSelectAirport,
  onClose,
}: {
  visible: boolean;
  fullPage?: boolean;
  topInset?: number;
  bottomInset?: number;
  lat: number;
  lon: number;
  onRecenterGps?: () => void;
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
          <View style={[styles.badgeIcon, { backgroundColor: LIQUID_COLORS.well }]}>
            <Compass size={15} color={LIQUID_COLORS.inkPrimary} />
          </View>
          <View>
            <Text style={styles.sheetTitle}>Vicino a te</Text>
            <Text style={styles.subtitleSmall}>Entro 900m dal centro mappa / GPS</Text>
          </View>
        </View>
        <View style={styles.rowGap5}>
          {onRecenterGps && (
            <Pressable onPress={onRecenterGps} style={styles.iconBtn} accessibilityLabel="GPS">
              <LocateFixed size={15} color={LIQUID_COLORS.accent} />
            </Pressable>
          )}
          <Pressable onPress={() => void load()} style={styles.iconBtn} accessibilityLabel="Aggiorna">
            <RefreshCw size={14} color={LIQUID_COLORS.inkSecondary} />
          </Pressable>
          {!fullPage && (
            <Pressable onPress={onClose} style={styles.iconBtn}>
              <X size={15} color={LIQUID_COLORS.inkSecondary} />
            </Pressable>
          )}
        </View>
      </View>
    </View>
  );

  const nearbyBody = (
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[
          styles.bodyContent,
          fullPage && { paddingBottom: Math.max(96, bottomInset + 86) },
        ]}
      >
        {loading && !data ? (
          <ActivityIndicator size="small" color={LIQUID_COLORS.accent} style={{ marginTop: 20 }} />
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
            <FlatList
              data={data?.stops ?? []}
              scrollEnabled={false}
              initialNumToRender={14}
              maxToRenderPerBatch={14}
              windowSize={5}
              keyExtractor={(s) => `${s.feedId}-${s.stopId}`}
              ItemSeparatorComponent={() => <View style={{ height: 6 }} />}
              renderItem={({ item: s }) => (
                <Pressable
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
                  <NearbyStopModeBadge
                    vehicleType={s.vehicleType}
                    vehicleTypes={s.vehicleTypes}
                  />
                  <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                    <View style={styles.rowBetween}>
                      <Text numberOfLines={1} style={[styles.suggestTitle, { flex: 1 }]}>
                        {s.stopName}
                      </Text>
                      <Text style={styles.suggestSub}>{Math.round(s.distanceMeters)} m</Text>
                    </View>
                    {(s.nextArrivals?.length ?? 0) > 0 && (
                      <View style={styles.wrapRowInline}>
                        {s.nextArrivals!.slice(0, 3).map((arr, aIdx) => {
                          const rc = resolveRoadmapColor({
                            line: arr.line,
                            vehicleType: arr.vehicleType,
                            operator: arr.operator,
                            source: arr.source,
                            feedId: s.feedId,
                            lat: s.lat,
                            lon: s.lon,
                          });
                          const eta = formatCompactMinutes(
                            arr.realTimeMs ?? arr.scheduledTimeMs,
                          );
                          return (
                            <View
                              key={`${arr.tripId || arr.line}-${aIdx}`}
                              style={[styles.nearbyArrChip, { backgroundColor: rc.hex }]}
                            >
                              <Text style={[styles.nearbyArrText, { color: rc.fgHex }]}>
                                {arr.line}
                                {eta ? ` · ${eta}` : ''}
                              </Text>
                            </View>
                          );
                        })}
                      </View>
                    )}
                  </View>
                </Pressable>
              )}
            />
          </View>
        )}
      </ScrollView>
  );

  if (fullPage) {
    return (
      <View style={[styles.fullPageContainer, { paddingTop: Math.max(12, topInset + 8) }]}>
        <View style={styles.fullPageHeader}>{headerNode}</View>
        {nearbyBody}
      </View>
    );
  }

  return (
    <DraggableBottomSheet visible={visible} initialSnap="half" onClose={onClose} header={headerNode}>
      {nearbyBody}
    </DraggableBottomSheet>
  );
});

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

export const PoiDetailSheet = React.memo(function PoiDetailSheet({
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
          <View style={[styles.badgeIcon, { backgroundColor: LIQUID_COLORS.well }]}>
            {poi.kind === 'airport' ? (
              <Plane size={15} color={LIQUID_COLORS.inkPrimary} />
            ) : poi.kind === 'parking' ? (
              <ParkingSquare size={15} color={LIQUID_COLORS.accent} />
            ) : poi.kind === 'fuel' ? (
              <Fuel size={15} color={LIQUID_COLORS.inkPrimary} />
            ) : poi.kind === 'micromobility' ? (
              <Zap size={15} color={LIQUID_COLORS.successBright} />
            ) : poi.kind === 'webcam' ? (
              <Camera size={15} color={LIQUID_COLORS.accent} />
            ) : (
              <Sparkles size={15} color={LIQUID_COLORS.accent} />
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
});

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
    width: 32,
    height: 32,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sheetTitle: {
    fontFamily: LIQUID_FONT,
    fontSize: 18,
    fontWeight: '700',
    color: LIQUID_COLORS.inkPrimary,
    letterSpacing: -0.3,
  },
  subtitleSmall: {
    fontFamily: LIQUID_FONT,
    fontSize: 12,
    color: LIQUID_COLORS.inkMuted,
  },
  rowGap5: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  iconBtn: {
    width: 32,
    height: 32,
    borderRadius: 999,
    backgroundColor: LIQUID_COLORS.well,
    alignItems: 'center',
    justifyContent: 'center',
  },
  goBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: LIQUID_COLORS.accent,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
  },
  goBtnText: {
    fontSize: 12,
    fontWeight: '700',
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
    backgroundColor: LIQUID_COLORS.cardGlass,
    borderRadius: 10,
    paddingHorizontal: 8,
    paddingVertical: 6,
    borderWidth: 1,
    borderColor: LIQUID_COLORS.borderLight,
  },
  pointPillActive: {
    borderColor: LIQUID_COLORS.accent,
    backgroundColor: LIQUID_COLORS.accentSoft,
  },
  pointTag: {
    fontSize: 10,
    fontWeight: '700',
    color: LIQUID_COLORS.inkMuted,
  },
  pointText: {
    flex: 1,
    fontSize: 12,
    fontWeight: '700',
    color: LIQUID_COLORS.inkPrimary,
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
    backgroundColor: LIQUID_COLORS.cardGlass,
    borderRadius: 14,
    padding: 8,
    borderWidth: 1,
    borderColor: LIQUID_COLORS.borderLight,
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
    borderColor: LIQUID_COLORS.borderLight,
  },
  pickerInput: {
    flex: 1,
    fontSize: 13,
    color: LIQUID_COLORS.inkPrimary,
  },
  linkBlue: {
    fontSize: 12,
    fontWeight: '700',
    color: LIQUID_COLORS.accent,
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
    borderColor: LIQUID_COLORS.borderLight,
  },
  suggestTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: LIQUID_COLORS.inkPrimary,
  },
  suggestSub: {
    fontSize: 11.5,
    color: LIQUID_COLORS.inkMuted,
  },
  chipsScroll: {
    gap: 6,
    paddingRight: 10,
  },
  filterPill: {
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: LIQUID_COLORS.well,
    borderWidth: 1,
    borderColor: 'transparent',
  },
  filterPillActive: {
    backgroundColor: LIQUID_COLORS.activeSegBg,
    borderColor: 'rgba(15,23,42,0.08)',
    shadowColor: '#0F172A',
    shadowOpacity: 0.08,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 1 },
    elevation: 2,
  },
  filterText: {
    fontSize: 12,
    fontWeight: '500',
    color: LIQUID_COLORS.inkMuted,
  },
  filterTextActive: {
    color: LIQUID_COLORS.inkPrimary,
    fontWeight: '600',
  },
  sortPill: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
    backgroundColor: LIQUID_COLORS.cardGlass,
    borderWidth: 1,
    borderColor: LIQUID_COLORS.borderLight,
  },
  sortPillActive: {
    borderColor: LIQUID_COLORS.accent,
    backgroundColor: LIQUID_COLORS.accentSoft,
  },
  sortText: {
    fontSize: 11,
    fontWeight: '600',
    color: LIQUID_COLORS.inkMuted,
  },
  sortTextActive: {
    color: LIQUID_COLORS.accent,
    fontWeight: '700',
  },
  emptyText: {
    fontSize: 12.5,
    color: LIQUID_COLORS.inkMuted,
  },
  optionCard: {
    backgroundColor: LIQUID_COLORS.cardGlass,
    borderRadius: 14,
    padding: 10,
    borderWidth: 1,
    borderColor: LIQUID_COLORS.borderLight,
    gap: 5,
  },
  optionCardActive: {
    borderColor: LIQUID_COLORS.accent,
    backgroundColor: LIQUID_COLORS.accentSoft,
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
    color: LIQUID_COLORS.inkMuted,
    backgroundColor: LIQUID_COLORS.borderLight,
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
    fontWeight: '700',
  },
  optionDuration: {
    fontSize: 14,
    fontWeight: '700',
    color: LIQUID_COLORS.inkPrimary,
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
    color: LIQUID_COLORS.inkMuted,
    fontWeight: '600',
  },
  safetyTag: {
    fontSize: 10,
    fontWeight: '700',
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
    fontWeight: '700',
    color: LIQUID_COLORS.inkMuted,
    textTransform: 'uppercase',
  },
  legRow: {
    flexDirection: 'row',
    gap: 8,
    paddingVertical: 6,
    paddingHorizontal: 8,
    backgroundColor: LIQUID_COLORS.cardGlass,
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
    color: LIQUID_COLORS.inkPrimary,
  },
  legClock: {
    fontSize: 12,
    fontWeight: '700',
    color: LIQUID_COLORS.accent,
  },
  legSub: {
    fontSize: 11.5,
    color: LIQUID_COLORS.inkMuted,
  },
  tripChip: {
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 10,
    backgroundColor: LIQUID_COLORS.cardGlass,
    borderWidth: 1,
    borderColor: LIQUID_COLORS.borderLight,
    minWidth: 74,
  },
  tripChipTime: {
    fontSize: 13.5,
    fontWeight: '700',
    color: LIQUID_COLORS.inkPrimary,
  },
  tripChipSub: {
    fontSize: 10,
    color: LIQUID_COLORS.accent,
    fontWeight: '700',
  },
  stopLineRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: LIQUID_COLORS.borderLight,
  },
  stopDotSmall: {
    width: 8,
    height: 8,
    borderRadius: 999,
    backgroundColor: LIQUID_COLORS.accent,
  },
  hubHighlightCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: LIQUID_COLORS.cardGlass,
    borderRadius: 12,
    padding: 10,
    borderWidth: 1,
    borderColor: LIQUID_COLORS.borderLight,
  },
  priceRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 7,
    paddingHorizontal: 10,
    backgroundColor: LIQUID_COLORS.cardGlass,
    borderRadius: 10,
  },
  priceValue: {
    fontSize: 14,
    fontWeight: '700',
    color: LIQUID_COLORS.inkPrimary,
  },
  infoBox: {
    backgroundColor: LIQUID_COLORS.cardGlass,
    borderRadius: 12,
    padding: 10,
    gap: 3,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: LIQUID_COLORS.borderLight,
  },
  webcamImg: {
    width: '100%',
    height: 170,
    borderRadius: 12,
    backgroundColor: LIQUID_COLORS.borderLight,
  },
  openExternalBtn: {
    backgroundColor: LIQUID_COLORS.accent,
    borderRadius: 12,
    paddingVertical: 10,
    alignItems: 'center',
  },
  openExternalText: {
    color: '#FFFFFF',
    fontWeight: '700',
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
    fontFamily: LIQUID_FONT,
    fontSize: 18,
    fontWeight: '700',
    color: LIQUID_COLORS.inkPrimary,
    letterSpacing: -0.3,
  },
  appleIconBtn: {
    width: 30,
    height: 30,
    borderRadius: 999,
    backgroundColor: LIQUID_COLORS.well,
    alignItems: 'center',
    justifyContent: 'center',
  },
  appleRouteCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: LIQUID_COLORS.well,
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
    backgroundColor: LIQUID_COLORS.borderLight,
    marginLeft: 16,
  },
  dotOrigin: {
    width: 8,
    height: 8,
    borderRadius: 999,
    borderWidth: 2,
    borderColor: LIQUID_COLORS.accent,
    backgroundColor: '#FFFFFF',
  },
  dotDest: {
    width: 8,
    height: 8,
    borderRadius: 999,
    backgroundColor: LIQUID_COLORS.inkPrimary,
  },
  appleRouteText: {
    flex: 1,
    fontSize: 13,
    fontWeight: '600',
    color: LIQUID_COLORS.inkPrimary,
  },
  appleRoutePlaceholder: {
    color: LIQUID_COLORS.inkSubtle,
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
    backgroundColor: LIQUID_COLORS.well,
    borderRadius: 14,
    padding: 3,
  },
  appleSegItem: {
    flex: 1,
    paddingVertical: 6,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  appleSegItemActive: {
    backgroundColor: LIQUID_COLORS.activeSegBg,
    shadowColor: '#0F172A',
    shadowOpacity: 0.09,
    shadowRadius: 5,
    shadowOffset: { width: 0, height: 2 },
    elevation: 2,
  },
  appleSegText: {
    fontSize: 12,
    fontWeight: '500',
    color: LIQUID_COLORS.inkMuted,
  },
  appleSegTextActive: {
    color: LIQUID_COLORS.inkPrimary,
    fontWeight: '600',
  },
  appleBodyContent: {
    paddingHorizontal: 14,
    paddingTop: 10,
    paddingBottom: 28,
    gap: 8,
  },
  applePickerBox: {
    backgroundColor: 'rgba(255,255,255,0.82)',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: LIQUID_COLORS.borderLight,
    overflow: 'hidden',
  },
  appleSearchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 11,
    paddingVertical: 8,
    backgroundColor: LIQUID_COLORS.well,
  },
  appleSearchInput: {
    flex: 1,
    fontSize: 13.5,
    color: LIQUID_COLORS.inkPrimary,
  },
  appleActionText: {
    fontSize: 13,
    fontWeight: '600',
    color: LIQUID_COLORS.accent,
  },
  appleSuggestRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    paddingHorizontal: 11,
    paddingVertical: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: LIQUID_COLORS.borderLight,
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
    color: LIQUID_COLORS.inkSubtle,
    letterSpacing: 0.4,
  },
  appleSortBtn: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 7,
    backgroundColor: LIQUID_COLORS.well,
  },
  appleSortText: {
    fontSize: 11.5,
    fontWeight: '600',
    color: LIQUID_COLORS.inkSecondary,
  },
  appleOptionRow: {
    backgroundColor: 'rgba(255,255,255,0.82)',
    borderRadius: 16,
    padding: 12,
    borderWidth: 1,
    borderColor: LIQUID_COLORS.borderLight,
    shadowColor: '#0F172A',
    shadowOpacity: 0.04,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
    elevation: 1,
    gap: 6,
  },
  appleOptionRowActive: {
    borderColor: LIQUID_COLORS.inkPrimary,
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
    fontFamily: LIQUID_FONT,
    fontSize: 18,
    fontWeight: '700',
    color: LIQUID_COLORS.inkPrimary,
    letterSpacing: -0.3,
  },
  appleDurationUnit: {
    fontSize: 12.5,
    fontWeight: '600',
    color: LIQUID_COLORS.inkMuted,
  },
  appleClockRange: {
    fontSize: 12,
    fontWeight: '600',
    color: LIQUID_COLORS.inkMuted,
  },
  appleMetaRight: {
    fontSize: 11.5,
    fontWeight: '600',
    color: LIQUID_COLORS.inkSubtle,
  },
  appleWalkPill: {
    fontSize: 11,
    fontWeight: '600',
    color: LIQUID_COLORS.inkMuted,
    backgroundColor: LIQUID_COLORS.well,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
  },
  appleStepsWrap: {
    marginTop: 4,
    paddingTop: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: LIQUID_COLORS.borderLight,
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
    color: LIQUID_COLORS.inkPrimary,
  },
  appleStepTime: {
    fontSize: 12,
    fontWeight: '700',
    color: LIQUID_COLORS.inkPrimary,
  },
  applePrimaryText: {
    fontSize: 13,
    fontWeight: '600',
    color: LIQUID_COLORS.inkPrimary,
  },
  appleSecondaryText: {
    fontSize: 11.5,
    color: LIQUID_COLORS.inkMuted,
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
  wrapRowInline: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 5,
  },
  toastBanner: {
    backgroundColor: LIQUID_COLORS.inkPrimary,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 7,
    alignSelf: 'center',
  },
  toastBannerText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '700',
  },
  pickerQuickRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: LIQUID_COLORS.borderLight,
  },
  quickActionChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: LIQUID_COLORS.well,
    borderWidth: 1,
    borderColor: LIQUID_COLORS.borderLight,
  },
  quickActionChipText: {
    fontSize: 11.5,
    fontWeight: '600',
    color: LIQUID_COLORS.inkPrimary,
  },
  timingBox: {
    backgroundColor: LIQUID_COLORS.cardGlass,
    borderRadius: 12,
    padding: 6,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: LIQUID_COLORS.borderLight,
  },
  timingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  dayPill: {
    flex: 1,
    paddingVertical: 6,
    borderRadius: 10,
    backgroundColor: LIQUID_COLORS.well,
    alignItems: 'center',
  },
  dayPillActive: {
    backgroundColor: LIQUID_COLORS.activeSegBg,
    shadowColor: '#0F172A',
    shadowOpacity: 0.09,
    shadowRadius: 5,
    shadowOffset: { width: 0, height: 2 },
    elevation: 2,
  },
  dayPillText: {
    fontSize: 12,
    fontWeight: '500',
    color: LIQUID_COLORS.inkMuted,
  },
  dayPillTextActive: {
    color: LIQUID_COLORS.inkPrimary,
    fontWeight: '600',
  },
  stepTimeBtn: {
    paddingHorizontal: 8,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: LIQUID_COLORS.borderLight,
  },
  stepTimeText: {
    fontSize: 11.5,
    fontWeight: '700',
    color: LIQUID_COLORS.inkSecondary,
  },
  timeField: {
    flex: 1,
    textAlign: 'center',
    paddingVertical: 5,
    paddingHorizontal: 8,
    borderRadius: 8,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: LIQUID_COLORS.borderLight,
    fontSize: 13.5,
    fontWeight: '700',
    color: LIQUID_COLORS.inkPrimary,
    fontVariant: ['tabular-nums'],
  },
  shortcutCard: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingHorizontal: 11,
    paddingVertical: 9,
    borderRadius: 11,
    backgroundColor: LIQUID_COLORS.cardGlass,
    borderWidth: 1,
    borderColor: LIQUID_COLORS.borderLight,
  },
  shortcutCardText: {
    fontSize: 13,
    fontWeight: '700',
    color: LIQUID_COLORS.inkPrimary,
  },
  pagingBtn: {
    paddingVertical: 7,
    borderRadius: 10,
    backgroundColor: LIQUID_COLORS.well,
    alignItems: 'center',
  },
  pagingBtnText: {
    fontSize: 12,
    fontWeight: '700',
    color: LIQUID_COLORS.inkSecondary,
  },
  safetyPill: {
    borderRadius: 999,
    borderWidth: 1,
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  safetyPillText: {
    fontSize: 10.5,
    fontWeight: '700',
  },
  infoMiniChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    borderRadius: 999,
    backgroundColor: LIQUID_COLORS.well,
    borderWidth: 1,
    borderColor: LIQUID_COLORS.borderLight,
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  infoMiniChipText: {
    fontSize: 10.5,
    fontWeight: '700',
    color: LIQUID_COLORS.inkSecondary,
  },
  detailOpenBtn: {
    marginTop: 4,
    paddingVertical: 7,
    borderRadius: 9,
    backgroundColor: LIQUID_COLORS.well,
    alignItems: 'center',
  },
  detailOpenBtnText: {
    fontSize: 12,
    fontWeight: '700',
    color: LIQUID_COLORS.accent,
  },
  detailHeroCard: {
    backgroundColor: LIQUID_COLORS.cardGlass,
    borderRadius: 14,
    padding: 12,
    borderWidth: 1,
    borderColor: LIQUID_COLORS.borderLight,
  },
  detailHeroRoute: {
    fontSize: 14.5,
    fontWeight: '700',
    color: LIQUID_COLORS.inkPrimary,
  },
  detailHeroSub: {
    fontSize: 12,
    color: LIQUID_COLORS.inkMuted,
    marginTop: 2,
  },
  detailTimelineWrap: {
    gap: 8,
  },
  detailLegCard: {
    flexDirection: 'row',
    gap: 10,
    backgroundColor: 'rgba(255,255,255,0.82)',
    borderRadius: 16,
    padding: 11,
    borderWidth: 1,
    borderColor: LIQUID_COLORS.borderLight,
  },
  detailLegBar: {
    width: 4,
    borderRadius: 4,
  },
  detailLegTitle: {
    flex: 1,
    fontSize: 13,
    fontWeight: '700',
    color: LIQUID_COLORS.inkPrimary,
  },
  liveTapHint: {
    fontSize: 11,
    fontWeight: '700',
    color: '#16A34A',
    marginTop: 2,
  },
  depStopBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 9,
    paddingVertical: 6,
    borderRadius: 9,
    backgroundColor: LIQUID_COLORS.well,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: LIQUID_COLORS.borderLight,
    maxWidth: '62%',
  },
  depStopText: {
    flex: 1,
    fontSize: 11.5,
    fontWeight: '600',
    color: LIQUID_COLORS.inkSecondary,
  },
  prossimeToggle: {
    flexDirection: 'row',
    backgroundColor: LIQUID_COLORS.well,
    borderRadius: 12,
    padding: 3,
  },
  prossimeItem: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 9,
  },
  prossimeItemActive: {
    backgroundColor: LIQUID_COLORS.activeSegBg,
    shadowColor: '#0F172A',
    shadowOpacity: 0.09,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 1 },
    elevation: 2,
  },
  prossimeText: {
    fontSize: 11.5,
    fontWeight: '500',
    color: LIQUID_COLORS.inkMuted,
  },
  prossimeTextActive: {
    color: LIQUID_COLORS.inkPrimary,
    fontWeight: '600',
  },
  verticalTripRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 14,
    backgroundColor: 'rgba(255,255,255,0.82)',
    borderWidth: 1,
    borderColor: LIQUID_COLORS.borderLight,
  },
  verticalTripRowLive: {
    borderColor: '#86EFAC',
    backgroundColor: '#F0FDF4',
  },
  verticalTripRowCancelled: {
    borderColor: '#FECACA',
    backgroundColor: '#FEF2F2',
    opacity: 0.75,
  },
  verticalTripClock: {
    fontSize: 15,
    fontWeight: '700',
    color: LIQUID_COLORS.inkPrimary,
    fontVariant: ['tabular-nums'],
    minWidth: 46,
  },
  ttLiveText: {
    fontSize: 10.5,
    fontWeight: '700',
    color: '#15803D',
  },
  ttSchedText: {
    fontSize: 10.5,
    fontWeight: '600',
    color: LIQUID_COLORS.inkMuted,
  },
  ttCancelledText: {
    fontSize: 10.5,
    fontWeight: '700',
    color: '#DC2626',
  },
  ttDelayBadge: {
    fontSize: 10.5,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  ttPlatformText: {
    fontSize: 10,
    fontWeight: '700',
    color: LIQUID_COLORS.inkSecondary,
    backgroundColor: LIQUID_COLORS.well,
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 4,
  },
  bellIconBtn: {
    width: 30,
    height: 30,
    borderRadius: 999,
    backgroundColor: LIQUID_COLORS.cardGlass,
    borderWidth: 1,
    borderColor: LIQUID_COLORS.borderLight,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stopsCollapseHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 6,
    paddingVertical: 4,
  },
  nearbyStopBadgeWrap: {
    position: 'relative',
    width: 30,
    height: 30,
    alignItems: 'center',
    justifyContent: 'center',
  },
  nearbyStopBadge: {
    width: 28,
    height: 28,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1.5,
    borderColor: '#FFFFFF',
  },
  nearbyMetroM: {
    color: '#FFFFFF',
    fontSize: 13.5,
    fontWeight: '900',
  },
  nearbyStopSubDot: {
    position: 'absolute',
    right: -1,
    bottom: -1,
    width: 11,
    height: 11,
    borderRadius: 999,
    borderWidth: 1.5,
    borderColor: '#FFFFFF',
  },
  nearbyArrChip: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  nearbyArrText: {
    fontSize: 10.5,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  fullPageContainer: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(248,250,252,0.90)',
    zIndex: 35,
  },
  fullPageHeader: {
    paddingHorizontal: 16,
    paddingBottom: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'rgba(15,23,42,0.08)',
    backgroundColor: 'rgba(255,255,255,0.82)',
  },
  mapActionChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: '#1D1D1F',
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 999,
  },
  mapActionChipText: {
    fontSize: 11.5,
    fontWeight: '700',
    color: '#FFFFFF',
  },
});
