import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Image,
  Keyboard,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowUpDown,
  Bell,
  Bike,
  Briefcase,
  Bus,
  Camera,
  Car,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Clock,
  Compass,
  Crosshair,
  Footprints,
  Fuel,
  Home,
  LocateFixed,
  Map as MapIcon,
  MapPin,
  Navigation,
  ParkingSquare,
  Plane,
  Radio,
  RefreshCw,
  Route,
  Search,
  Send,
  Share2,
  Ship,
  Sparkles,
  TrainFront,
  TramFront,
  X,
  Zap,
} from 'lucide-react-native';
import {
  CATEGORY_THEMES,
  formatClockTime,
  formatCompactMinutes,
  groupTimetableStops,
  resolveOperatorLogo,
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
  type TripLeg,
  type TripModeFilter,
  type TripOption,
  type TripPlanResponse,
  type TripPlannerPoint,
  type TripSortMode,
  type VehicleRouteDetails,
  type VehicleType,
  type WebcamRecord,
} from '@livetracking/shared';
import { API_HTTP_BASE, apiClient } from '../api';
import { getBundledOperatorIcon } from '../assets/operatorIcons';
import { LIQUID_COLORS, LIQUID_FONT, liquidStyles } from '../theme/liquidGlass';
import { usePlatformTheme } from '../theme/PlatformThemeContext';
import { planTripLocally } from '../utils/localTripPlanner';
import { ApplePageWrapper } from './ApplePageWrapper';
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
    return { label: customLabel || 'Coincidenza sicura', fg: LIQUID_COLORS.success };
  }
  if (level === 'tight') {
    return { label: customLabel || 'Stretta', fg: LIQUID_COLORS.warn };
  }
  if (level === 'at_risk') {
    return { label: customLabel || 'A rischio', fg: LIQUID_COLORS.danger };
  }
  return { label: customLabel || 'Persa', fg: LIQUID_COLORS.danger };
}

function resolveWebCategoryLabel(opt: TripOption): string {
  if (opt.modeSummary === 'walk') return 'A piedi';
  if (opt.modeSummary === 'bike') return 'Bici';
  if (opt.modeSummary === 'car') return 'Auto';
  if (opt.modeSummary === 'car_park') return 'Auto + Mezzi';
  if (opt.modeSummary === 'flight') return 'Aereo';
  const transitLegs = opt.legs.filter((l) => l.mode === 'transit');
  if (transitLegs.length === 1 && transitLegs[0].vehicleType === 'train') return 'Treno';
  if (transitLegs.length > 0 && transitLegs.every((l) => l.vehicleType === 'train')) return 'Treno';
  return 'Mezzi pubblici';
}

function formatDurationHuman(sec: number): string {
  const totalMin = Math.max(1, Math.round(sec / 60));
  if (totalMin < 60) return `${totalMin} min`;
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

const NEARBY_MODE_ORDER: VehicleType[] = ['metro', 'tram', 'train', 'bus', 'ship', 'aircraft'];
const NEARBY_MODE_LABEL: Record<VehicleType, string> = {
  metro: 'Metro',
  tram: 'Tram',
  train: 'Treno',
  bus: 'Bus',
  ship: 'Nave',
  aircraft: 'Aereo',
};

function resolveNearbyStopModes(st: NearbyHubResponse['stops'][number]): VehicleType[] {
  const seen = new Set<VehicleType>();
  if (Array.isArray(st.vehicleTypes)) {
    for (const t of st.vehicleTypes) {
      if (t in CATEGORY_THEMES) seen.add(t);
    }
  }
  if (st.vehicleType && st.vehicleType in CATEGORY_THEMES) {
    seen.add(st.vehicleType);
  }
  if (Array.isArray(st.nextArrivals)) {
    for (const arr of st.nextArrivals) {
      if (arr.vehicleType && arr.vehicleType in CATEGORY_THEMES) {
        seen.add(arr.vehicleType);
      }
    }
  }
  const ordered = NEARBY_MODE_ORDER.filter((m) => seen.has(m));
  return ordered.length > 0 ? ordered : ['bus'];
}

function formatNearbyModesLabel(modes: VehicleType[]): string {
  const labels = modes.map((m) => NEARBY_MODE_LABEL[m] ?? m);
  if (labels.length === 1) return labels[0];
  if (labels.length === 2) return `${labels[0]} e ${labels[1]}`;
  return `${labels.slice(0, -1).join(', ')} e ${labels[labels.length - 1]}`;
}

function renderModeGlyph(type: VehicleType, color: string, size = 15) {
  if (type === 'metro') {
    return (
      <Text style={{ color, fontSize: Math.max(11, size - 2), fontWeight: '900' }}>
        M
      </Text>
    );
  }
  if (type === 'train') return <TrainFront size={size} color={color} />;
  if (type === 'tram') return <TramFront size={size} color={color} />;
  if (type === 'ship') return <Ship size={size} color={color} />;
  if (type === 'aircraft') return <Plane size={size} color={color} />;
  return <Bus size={size} color={color} />;
}

function renderLegWalkthroughIcon(leg: TripLeg, tintColor: string) {
  if (leg.mode === 'walk') return <Footprints size={13} color="#475569" />;
  if (leg.mode === 'car') return <Car size={13} color="#475569" />;
  if (leg.mode === 'bike') return <Bike size={13} color="#15803D" />;
  if (leg.vehicleType === 'metro') {
    return (
      <View
        style={{
          width: 15,
          height: 15,
          borderRadius: 4,
          backgroundColor: tintColor,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <Text style={{ color: '#FFFFFF', fontSize: 9.5, fontWeight: '900' }}>M</Text>
      </View>
    );
  }
  if (leg.vehicleType === 'train') return <TrainFront size={13} color={tintColor} />;
  if (leg.vehicleType === 'tram') return <TramFront size={13} color={tintColor} />;
  if (leg.vehicleType === 'ship') return <Ship size={13} color={tintColor} />;
  return <Bus size={13} color={tintColor} />;
}

function renderLegChip(leg: TripLeg, key: string) {
  if (leg.mode === 'walk') {
    const mins = Math.max(1, Math.round(leg.durationSec / 60));
    return (
      <View key={key} style={styles.webWalkChip}>
        <Footprints size={12} color={LIQUID_COLORS.inkMuted} />
        <Text style={styles.webWalkChipText}>{mins}</Text>
      </View>
    );
  }
  if (leg.mode === 'car') {
    return (
      <View key={key} style={[styles.miniLineChip, { backgroundColor: '#EFF6FF' }]}>
        <Text style={[styles.miniLineText, { color: '#1D4ED8' }]}>Auto</Text>
      </View>
    );
  }
  if (leg.mode === 'bike') {
    return (
      <View key={key} style={[styles.miniLineChip, { backgroundColor: '#ECFDF5' }]}>
        <Text style={[styles.miniLineText, { color: '#15803D' }]}>Bici</Text>
      </View>
    );
  }
  const vis = resolveTripLegVisual(leg);
  const opIcon = vis.logo?.key ? getBundledOperatorIcon(vis.logo.key) : null;
  return (
    <View key={key} style={{ flexDirection: 'row', alignItems: 'center', gap: 3 }}>
      {opIcon && (
        <Image source={opIcon} style={{ width: 16, height: 12 }} resizeMode="contain" />
      )}
      <View style={[styles.miniLineChip, { backgroundColor: vis.lineBg }]}>
        <Text style={[styles.miniLineText, { color: vis.lineFg }]}>
          {vis.lineCode || leg.line || leg.mode}
        </Text>
      </View>
    </View>
  );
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
  const [timingExpanded, setTimingExpanded] = useState(false);
  const [dayOffset, setDayOffset] = useState(0);
  const [timeInput, setTimeInput] = useState(() => formatHm(new Date()));

  const [loading, setLoading] = useState(false);
  const [pagingLoading, setPagingLoading] = useState<'earlier' | 'later' | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [planData, setPlanData] = useState<TripPlanResponse | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detailOptionId, setDetailOptionId] = useState<string | null>(null);
  const [expandedLegs, setExpandedLegs] = useState<Record<string, boolean>>({});
  const [legRoutesCache, setLegRoutesCache] = useState<Record<string, VehicleRouteDetails>>({});
  const [legRoutesLoading, setLegRoutesLoading] = useState<Record<string, boolean>>({});
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const plannerScrollRef = useRef<React.ComponentRef<typeof ScrollView> | null>(null);
  const legStopsAbortRef = useRef<AbortController | null>(null);
  const loadMoreAbortRef = useRef<AbortController | null>(null);
  const plannerRouteKeyRef = useRef<string>('');
  const reminderIdSet = useMemo(() => new Set(reminders.map((r) => r.id)), [reminders]);

  useEffect(() => {
    setLegRoutesCache({});
    legStopsAbortRef.current?.abort();
    loadMoreAbortRef.current?.abort();
  }, [from?.lat, from?.lon, to?.lat, to?.lon]);

  useEffect(() => {
    return () => {
      legStopsAbortRef.current?.abort();
      loadMoreAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    setExpandedLegs({});
    plannerScrollRef.current?.scrollTo({ y: 0, animated: false });
  }, [detailOptionId]);

  const toggleLegStops = useCallback(
    async (legKey: string, leg: TripLeg) => {
      const nextOpen = !expandedLegs[legKey];
      setExpandedLegs((prev) => ({ ...prev, [legKey]: nextOpen }));
      if (!nextOpen || legRoutesCache[legKey] || legRoutesLoading[legKey]) return;
      if (!leg.vehicleId && !(leg.source && leg.tripId)) return;

      const ac = new AbortController();
      legStopsAbortRef.current = ac;
      setLegRoutesLoading((prev) => ({ ...prev, [legKey]: true }));
      try {
        let details: VehicleRouteDetails | null = null;
        if (leg.vehicleId) {
          details = await apiClient.getVehicleRoute(leg.vehicleId, ac.signal);
        } else if (leg.source && leg.tripId) {
          const st = await apiClient.getTripStatus(
            {
              feedId: leg.source,
              tripId: leg.tripId,
              line: leg.line || '',
              destination: leg.headsign || leg.toName,
              scheduledTimeMs: leg.scheduledDepartureMs ?? leg.departureMs,
              realTimeMs: leg.departureMs,
              delaySec: leg.delaySec,
              platformLabel: leg.platformLabel,
            },
            ac.signal,
          );
          details = st.route ?? null;
        }
        if (details && !ac.signal.aborted) {
          setLegRoutesCache((prev) => ({ ...prev, [legKey]: details! }));
        }
      } catch {
        // Keep intermediateStops fallback
      } finally {
        if (!ac.signal.aborted) {
          setLegRoutesLoading((prev) => ({ ...prev, [legKey]: false }));
        }
      }
    },
    [expandedLegs, legRoutesCache, legRoutesLoading],
  );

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
        if (ctrl.signal.aborted) return;
        setSuggestions(list.slice(0, 8));
      } catch {
        // ignore abort
      } finally {
        if (!ctrl.signal.aborted) setSearching(false);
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
    if (!from || !to) {
      setPlanData(null);
      setSelectedId(null);
      setDetailOptionId(null);
      onSelectedOptionChange(null);
      return;
    }
    if (!visible) {
      return;
    }
    plannerRouteKeyRef.current = `${from.lat.toFixed(4)},${from.lon.toFixed(4)}->${to.lat.toFixed(4)},${to.lon.toFixed(4)}:${mode}`;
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
      const routeKey = `${from.lat.toFixed(4)},${from.lon.toFixed(4)}->${to.lat.toFixed(4)},${to.lon.toFixed(4)}:${mode}`;
      const transitOpts = planData.options.filter((o) => o.modeBucket !== 'instant');
      const pool = transitOpts.length > 0 ? transitOpts : planData.options;
      const times = pool
        .map((o) => o.departureMs)
        .filter((ms) => Number.isFinite(ms));
      if (times.length === 0) return;
      const anchor = direction === 'earlier' ? Math.min(...times) - 45 * 60_000 : Math.max(...times) + 45 * 60_000;
      loadMoreAbortRef.current?.abort();
      const ac = new AbortController();
      loadMoreAbortRef.current = ac;
      setPagingLoading(direction);
      try {
        const res = await apiClient.planTrip(
          {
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
          },
          ac.signal,
        );
        if (ac.signal.aborted || plannerRouteKeyRef.current !== routeKey) return;
        setPlanData((prev) =>
          prev
            ? {
                ...prev,
                options: mergeTripOptions(prev.options, res.options),
              }
            : res,
        );
      } catch {
        if (!ac.signal.aborted) setToastMsg('Nessuna corsa aggiuntiva trovata');
      } finally {
        if (!ac.signal.aborted) setPagingLoading(null);
      }
    },
    [from, mode, pagingLoading, planData, sort, to],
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
          {fullPage && !detailOption ? (
            <Text style={styles.itinEditorialTitle}>
              Pianifica il tuo <Text style={styles.itinEditorialAccent}>viaggio</Text>
            </Text>
          ) : (
            <Text style={styles.appleTitle}>
              {detailOption ? 'Dettagli viaggio' : 'Percorso'}
            </Text>
          )}
        </View>
        <View style={styles.rowGap5}>
          {loading && <ActivityIndicator size="small" color={LIQUID_COLORS.inkSubtle} />}
          {from && to && (
            <Pressable
              onPress={() => void handleShareTrip(detailOption ?? undefined)}
              style={({ pressed }) => [styles.appleIconBtn, pressed && { opacity: 0.72 }]}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel="Condividi percorso"
            >
              <Share2 size={15} color={LIQUID_COLORS.inkPrimary} />
            </Pressable>
          )}
          <Pressable
            onPress={async () => {
              const pt = await onRequestCurrentLocation();
              if (pt) onChangeFrom(pt);
            }}
            style={({ pressed }) => [styles.appleIconBtn, pressed && { opacity: 0.72 }]}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel="Usa posizione attuale"
          >
            <LocateFixed size={16} color={LIQUID_COLORS.accent} />
          </Pressable>
          {!fullPage && (
            <Pressable
              onPress={onClose}
              style={({ pressed }) => [styles.appleIconBtn, pressed && { opacity: 0.72 }]}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel="Chiudi"
            >
              <X size={16} color={LIQUID_COLORS.inkSecondary} />
            </Pressable>
          )}
        </View>
      </View>

      {!detailOption && (
        <>
          {/* Screenshot-matched Origine / Destinazione Card + Floating Swap */}
          <View style={styles.routeCardRow}>
            <View style={styles.appleRouteCard}>
              <View style={styles.appleRouteCol}>
                <View style={styles.appleRouteRow}>
                  {editingField === 'from' ? (
                    <View style={styles.routeTapFlex}>
                      <View style={styles.dotOrigin} />
                      <TextInput
                        autoFocus
                        value={searchQuery}
                        onChangeText={setSearchQuery}
                        placeholder="Cerca origine…"
                        placeholderTextColor={LIQUID_COLORS.inkSubtle}
                        returnKeyType="search"
                        style={styles.appleRouteInput}
                      />
                      {searching && <ActivityIndicator size="small" color={LIQUID_COLORS.accent} />}
                      <Pressable
                        onPress={() => {
                          setEditingField(null);
                          setSearchQuery('');
                        }}
                        hitSlop={8}
                        style={styles.routeInlineBtn}
                        accessibilityLabel="Chiudi ricerca origine"
                      >
                        <X size={15} color={LIQUID_COLORS.inkMuted} />
                      </Pressable>
                    </View>
                  ) : (
                    <>
                      <Pressable
                        onPress={() => {
                          setEditingField('from');
                          setSearchQuery(from?.name === 'Centro mappa' ? '' : from?.name || '');
                        }}
                        style={styles.routeTapFlex}
                      >
                        <View style={styles.dotOrigin} />
                        <View style={styles.itinFieldStack}>
                          <Text style={styles.itinFieldLabel}>PARTENZA</Text>
                          <Text
                            numberOfLines={1}
                            style={[styles.appleRouteText, !from?.name && styles.appleRoutePlaceholder]}
                          >
                            {from?.name || 'Cerca indirizzo o fermata'}
                          </Text>
                        </View>
                      </Pressable>
                      <View style={styles.routeInlineActions}>
                        <Pressable
                          onPress={async () => {
                            const pt = await onRequestCurrentLocation();
                            if (pt) onChangeFrom(pt);
                          }}
                          hitSlop={6}
                          style={({ pressed }) => [styles.routeInlineBtn, pressed && { opacity: 0.65 }]}
                          accessibilityLabel="Usa posizione attuale come origine"
                        >
                          <LocateFixed size={15} color={LIQUID_COLORS.inkMuted} />
                        </Pressable>
                        {onRequestMapPick && (
                          <Pressable
                            onPress={() => onRequestMapPick('from')}
                            hitSlop={6}
                            style={({ pressed }) => [styles.routeInlineBtn, pressed && { opacity: 0.65 }]}
                            accessibilityLabel="Scegli origine su mappa"
                          >
                            <MapPin size={15} color={LIQUID_COLORS.inkMuted} />
                          </Pressable>
                        )}
                      </View>
                    </>
                  )}
                </View>

                <View style={styles.appleHairline} />

                <View style={styles.appleRouteRow}>
                  {editingField === 'to' ? (
                    <View style={styles.routeTapFlex}>
                      <View style={styles.dotDest} />
                      <TextInput
                        autoFocus
                        value={searchQuery}
                        onChangeText={setSearchQuery}
                        placeholder="Cerca destinazione…"
                        placeholderTextColor={LIQUID_COLORS.inkSubtle}
                        returnKeyType="search"
                        style={styles.appleRouteInput}
                      />
                      {searching && <ActivityIndicator size="small" color={LIQUID_COLORS.accent} />}
                      <Pressable
                        onPress={() => {
                          setEditingField(null);
                          setSearchQuery('');
                        }}
                        hitSlop={8}
                        style={styles.routeInlineBtn}
                        accessibilityLabel="Chiudi ricerca destinazione"
                      >
                        <X size={15} color={LIQUID_COLORS.inkMuted} />
                      </Pressable>
                    </View>
                  ) : (
                    <>
                      <Pressable
                        onPress={() => {
                          setEditingField('to');
                          setSearchQuery(to?.name || '');
                        }}
                        style={styles.routeTapFlex}
                      >
                        <View style={styles.dotDest} />
                        <View style={styles.itinFieldStack}>
                          <Text style={styles.itinFieldLabel}>DESTINAZIONE</Text>
                          <Text
                            numberOfLines={1}
                            style={[styles.appleRouteText, !to?.name && styles.appleRoutePlaceholder]}
                          >
                            {to?.name || 'Dove vuoi andare?'}
                          </Text>
                        </View>
                      </Pressable>
                      <View style={styles.routeInlineActions}>
                        <Pressable
                          onPress={async () => {
                            const pt = await onRequestCurrentLocation();
                            if (pt) onChangeTo(pt);
                          }}
                          hitSlop={6}
                          style={({ pressed }) => [styles.routeInlineBtn, pressed && { opacity: 0.65 }]}
                          accessibilityLabel="Usa posizione attuale come destinazione"
                        >
                          <LocateFixed size={15} color={LIQUID_COLORS.inkMuted} />
                        </Pressable>
                        {onRequestMapPick && (
                          <Pressable
                            onPress={() => onRequestMapPick('to')}
                            hitSlop={6}
                            style={({ pressed }) => [styles.routeInlineBtn, pressed && { opacity: 0.65 }]}
                            accessibilityLabel="Scegli destinazione su mappa"
                          >
                            <MapPin size={15} color={LIQUID_COLORS.inkMuted} />
                          </Pressable>
                        )}
                      </View>
                    </>
                  )}
                </View>
              </View>
            </View>

            <Pressable
              onPress={() => {
                const prevFrom = from;
                onChangeFrom(to);
                onChangeTo(prevFrom);
              }}
              style={({ pressed }) => [styles.appleSwapBtnCircle, pressed && { opacity: 0.72 }]}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel="Inverti partenza e arrivo"
            >
              <ArrowUpDown size={15} color={LIQUID_COLORS.inkSecondary} />
            </Pressable>
          </View>

          {/* Compact "Parti ora v" timing pill + Mode Pills (hidden while typing in autocomplete) */}
          {!editingField && (
            <>
              <View style={styles.timingPillRow}>
                <Pressable
                  onPress={() => setTimingExpanded((v) => !v)}
                  style={({ pressed }) => [styles.timingPillBtn, pressed && { opacity: 0.75 }]}
                  accessibilityRole="button"
                >
                  <Clock size={13} color={LIQUID_COLORS.inkMuted} />
                  <Text style={styles.timingPillText}>
                    {timingMode === 'now'
                      ? 'Parti ora'
                      : timingMode === 'depart_at'
                        ? `Parti ${dayOffset === 1 ? 'domani ' : dayOffset >= 2 ? `+${dayOffset}g ` : ''}${timeInput}`
                        : `Arriva ${dayOffset === 1 ? 'domani ' : dayOffset >= 2 ? `+${dayOffset}g ` : ''}${timeInput}`}
                  </Text>
                  {timingExpanded ? (
                    <ChevronUp size={14} color={LIQUID_COLORS.inkPrimary} />
                  ) : (
                    <ChevronDown size={14} color={LIQUID_COLORS.inkPrimary} />
                  )}
                </Pressable>
              </View>

              {to && (
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={styles.modePillsScroll}
                >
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
                        accessibilityRole="button"
                        accessibilityState={{ selected: active }}
                        style={({ pressed }) => [
                          styles.filterPill,
                          active && styles.filterPillActive,
                          pressed && { opacity: 0.78 },
                        ]}
                      >
                        <Text style={[styles.filterText, active && styles.filterTextActive]}>
                          {m.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </ScrollView>
              )}
            </>
          )}
        </>
      )}
    </View>
  );

  const renderDetailedTimeline = (opt: TripOption) => {
    const firstTransit = opt.legs.find((l) => l.mode === 'transit');
    const remId = `trip:${opt.id}:${opt.departureMs}`;
    const isRemSaved = reminderIdSet.has(remId);
    const safety = safetyBadgeMeta(opt.safetyLevel, opt.safetyBadge);
    return (
      <View style={{ gap: 8 }}>
        {/* Ultra-compact Walkthrough Header Strip */}
        <View style={styles.wtCompactSummary}>
          <View style={styles.rowBetween}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text numberOfLines={2} ellipsizeMode="tail" style={styles.wtSummaryRoute}>
                {from?.name || 'Partenza'} → {to?.name || 'Destinazione'}
              </Text>
              <Text style={styles.wtSummaryMeta}>
                {formatClockTime(opt.departureMs)} – {formatClockTime(opt.arrivalMs)} ·{' '}
                {(opt.totalDistanceMeters / 1000).toFixed(1)} km
                {opt.estimatedCostEur != null
                  ? ` · ${opt.estimatedCostEur === 0 ? 'Gratis' : `~€${opt.estimatedCostEur.toFixed(2)}`}`
                  : ''}
              </Text>
            </View>
            <Text style={styles.wtSummaryDur}>
              {Math.max(1, Math.round(opt.totalDurationSec / 60))}m
              {opt.transfers > 0 ? (
                <Text style={styles.appleDurationUnit}> ({opt.transfers})</Text>
              ) : null}
            </Text>
          </View>

          {(safety || opt.coincidenceSummary?.headline) && (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 2 }}>
              <AlertTriangle size={13} color={safety?.fg ?? LIQUID_COLORS.warn} />
              <Text style={[styles.heroAlertBody, { flex: 1, color: safety?.fg ?? LIQUID_COLORS.warn }]}>
                {safety ? `${safety.label} · ` : ''}
                {opt.coincidenceSummary?.headline || ''}
              </Text>
            </View>
          )}

          <View style={styles.heroActionRow}>
            {onShowOptionOnMap && (
              <Pressable
                onPress={() => onShowOptionOnMap(opt)}
                style={({ pressed }) => [styles.heroPrimaryBtn, pressed && { opacity: 0.8 }]}
              >
                <MapIcon size={13} color="#FFFFFF" />
                <Text style={styles.heroPrimaryBtnText}>Mostra su mappa</Text>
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
                style={({ pressed }) => [
                  styles.heroSecondaryBtn,
                  isRemSaved && { backgroundColor: LIQUID_COLORS.accentSoft, borderColor: LIQUID_COLORS.accentBorder },
                  pressed && { opacity: 0.75 },
                ]}
              >
                <Bell size={13} color={isRemSaved ? LIQUID_COLORS.accent : LIQUID_COLORS.inkSecondary} />
                <Text style={[styles.heroSecondaryBtnText, isRemSaved && { color: LIQUID_COLORS.accent }]}>
                  {isRemSaved ? 'Avviso attivo' : 'Ricordami'}
                </Text>
              </Pressable>
            )}
          </View>
        </View>

        {/* Compact Walkthrough Vertical Timeline with Mode Icons + Intermediate & Post-Alighting Stops */}
        <View style={styles.wtCard}>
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
            const depClock = formatClockTime(leg.departureMs);
            const arrClock = formatClockTime(leg.arrivalMs);
            const durMin = Math.max(1, Math.round(leg.durationSec / 60));
            const delayMin =
              typeof leg.delaySec === 'number' && Math.abs(leg.delaySec) >= 45
                ? Math.round(leg.delaySec / 60)
                : 0;
            const legRemId = `leg:${opt.id}:${idx}:${leg.departureMs ?? 0}`;
            const legRemSaved = reminderIdSet.has(legRemId);
            const legKey = `${opt.id}-leg-${idx}`;
            const isStopsOpen = Boolean(expandedLegs[legKey]);
            const cachedRoute = legRoutesCache[legKey];
            const isStopsLoading = Boolean(legRoutesLoading[legKey]);
            const canExpandStops =
              isTransit &&
              (stopCnt > 0 || Boolean(leg.vehicleId) || Boolean(leg.source && leg.tripId));

            // Compute intermediate stops & post-alighting stops when route details are loaded
            let intermediateList: Array<{
              name: string;
              time?: string;
              platform?: string;
            }> = (leg.intermediateStops ?? []).map((s) => ({ name: s.name }));
            let afterAlightList: Array<{
              name: string;
              time?: string;
              platform?: string;
            }> = [];

            if (cachedRoute?.allStops && cachedRoute.allStops.length > 0) {
              const norm = (v?: string) => (v || '').trim().toLowerCase();
              const fromKey = norm(leg.fromName);
              const toKey = norm(leg.toName);
              const all = cachedRoute.allStops;
              const startIdx = all.findIndex((s) => {
                const n = norm(s.name);
                return n === fromKey || n.includes(fromKey) || fromKey.includes(n);
              });
              const endIdx = all.findIndex((s, i) => {
                if (startIdx >= 0 && i <= startIdx) return false;
                const n = norm(s.name);
                return n === toKey || n.includes(toKey) || toKey.includes(n);
              });
              if (startIdx >= 0 && endIdx > startIdx) {
                intermediateList = all.slice(startIdx + 1, endIdx).map((s) => ({
                  name: s.name,
                  time:
                    formatClockTime(s.realTimeMs ?? s.arrivalTimeMs ?? s.scheduledTimeMs) ??
                    undefined,
                  platform: s.platformLabel,
                }));
                afterAlightList = all.slice(endIdx + 1).map((s) => ({
                  name: s.name,
                  time:
                    formatClockTime(s.realTimeMs ?? s.arrivalTimeMs ?? s.scheduledTimeMs) ??
                    undefined,
                  platform: s.platformLabel,
                }));
              }
            }

            return (
              <View key={idx} style={styles.wtRow}>
                <View style={styles.wtRailCol}>
                  <View style={styles.wtRailLine} />
                  <View
                    style={[
                      styles.wtIconDot,
                      { borderColor: isTransit ? vis.lineBg || LIQUID_COLORS.accent : '#94A3B8' },
                    ]}
                  >
                    {renderLegWalkthroughIcon(leg, vis.lineBg || LIQUID_COLORS.accent)}
                  </View>
                </View>

                <View style={[styles.wtContent, idx < opt.legs.length - 1 && styles.wtContentBorder]}>
                  <View style={styles.wtMetaRow}>
                    {depClock ? <Text style={styles.wtClock}>{depClock}</Text> : null}

                    {isTransit ? (
                      <>
                        {legOpIcon && (
                          <View style={styles.wtOpLogoBox}>
                            <Image
                              source={legOpIcon}
                              style={{ width: 20, height: 14 }}
                              resizeMode="contain"
                            />
                          </View>
                        )}
                        <View style={[styles.wtLinePill, { backgroundColor: vis.lineBg }]}>
                          <Text style={[styles.wtLinePillText, { color: vis.lineFg }]}>
                            {vis.lineCode || leg.line}
                          </Text>
                        </View>
                        {leg.platformLabel ? (
                          <View style={styles.wtPlatformPill}>
                            <Text style={styles.wtPlatformText}>
                              {leg.isPlatformConfirmed ? '✓ ' : ''}
                              {leg.platformLabel}
                            </Text>
                          </View>
                        ) : null}
                        {waitMin >= 1 && (
                          <View style={styles.wtWaitPill}>
                            <Text style={styles.wtWaitText}>Attesa {waitMin}m</Text>
                          </View>
                        )}
                        {delayMin > 0 ? (
                          <Text style={styles.wtDelayLate}>+{delayMin}m rit.</Text>
                        ) : delayMin < 0 ? (
                          <Text style={styles.wtDelayEarly}>{delayMin}m ant.</Text>
                        ) : leg.vehicleId || typeof leg.delaySec === 'number' ? (
                          <Text style={styles.wtOnTime}>In orario</Text>
                        ) : null}
                      </>
                    ) : (
                      <Text style={styles.wtWalkDur}>
                        {leg.mode === 'walk'
                          ? `${durMin} min a piedi · ${Math.round(leg.distanceMeters)} m`
                          : leg.mode === 'car'
                            ? `${durMin} min in auto · ${(leg.distanceMeters / 1000).toFixed(1)} km`
                            : `${durMin} min in bici · ${(leg.distanceMeters / 1000).toFixed(1)} km`}
                      </Text>
                    )}
                  </View>

                  <Text numberOfLines={2} ellipsizeMode="tail" style={styles.wtStopTitle}>
                    {leg.fromName}
                  </Text>

                  <Text style={styles.wtDesc}>
                    {isTransit
                      ? `Direzione ${leg.headsign || leg.toName} · Scendi a ${leg.toName}${arrClock ? ` alle ${arrClock}` : ''}`
                      : `Raggiungi ${leg.toName}${arrClock ? ` alle ${arrClock}` : ''}`}
                  </Text>
                  {leg.liveNote ? (
                    <Text style={styles.wtLiveNote}>{leg.liveNote}</Text>
                  ) : null}

                  {/* Expandable Intermediate Stops + Post-Alighting Stops */}
                  {canExpandStops && (
                    <Pressable
                      onPress={() => void toggleLegStops(legKey, leg)}
                      style={({ pressed }) => [styles.wtStopsToggleBtn, pressed && { opacity: 0.72 }]}
                    >
                      <Text style={styles.wtStopsToggleText}>
                        {stopCnt > 0 ? `${stopCnt} fermate` : 'Fermate'} ·{' '}
                        {isStopsOpen ? 'Nascondi' : 'Vedi tutte'}
                      </Text>
                      {isStopsOpen ? (
                        <ChevronUp size={13} color={LIQUID_COLORS.accent} />
                      ) : (
                        <ChevronDown size={13} color={LIQUID_COLORS.accent} />
                      )}
                    </Pressable>
                  )}

                  {isStopsOpen && (
                    <View style={styles.wtStopsList}>
                      {isStopsLoading && (
                        <ActivityIndicator size="small" color={LIQUID_COLORS.accent} style={{ alignSelf: 'flex-start', marginBottom: 4 }} />
                      )}
                      {intermediateList.map((st, sIdx) => (
                        <View key={`int-${sIdx}`} style={styles.wtSubStopRow}>
                          <Text style={styles.wtSubStopTime}>{st.time || '·'}</Text>
                          <Text numberOfLines={2} style={styles.wtSubStopName}>
                            {st.name}
                          </Text>
                          {st.platform ? (
                            <Text style={styles.wtSubStopPlat}>{st.platform}</Text>
                          ) : null}
                        </View>
                      ))}
                      <View style={[styles.wtSubStopRow, styles.wtSubStopAlight]}>
                        <Text style={[styles.wtSubStopTime, { color: LIQUID_COLORS.inkPrimary }]}>
                          {arrClock || '·'}
                        </Text>
                        <Text numberOfLines={2} style={[styles.wtSubStopName, { fontWeight: '700', color: LIQUID_COLORS.inkPrimary }]}>
                          Discesa · {leg.toName}
                        </Text>
                      </View>
                      {afterAlightList.length > 0 && (
                        <View style={styles.wtAfterSection}>
                          <Text style={styles.wtAfterHeader}>
                            Prosegue dopo la discesa ({afterAlightList.length})
                          </Text>
                          {afterAlightList.map((st, aIdx) => (
                            <View key={`aft-${aIdx}`} style={[styles.wtSubStopRow, { opacity: 0.65 }]}>
                              <Text style={styles.wtSubStopTime}>{st.time || '·'}</Text>
                              <Text numberOfLines={2} style={styles.wtSubStopName}>
                                {st.name}
                              </Text>
                              {st.platform ? (
                                <Text style={styles.wtSubStopPlat}>{st.platform}</Text>
                              ) : null}
                            </View>
                          ))}
                        </View>
                      )}
                    </View>
                  )}

                  {isTransit && (
                    <View style={styles.wtActionRow}>
                      {leg.vehicleId ? (
                        <Pressable
                          onPress={() => onSelectVehicleById(leg.vehicleId!)}
                          style={({ pressed }) => [styles.wtLiveBtn, pressed && { opacity: 0.8 }]}
                        >
                          <Radio size={12} color="#FFFFFF" />
                          <Text style={styles.wtLiveBtnText}>Segui live</Text>
                        </Pressable>
                      ) : null}
                      {onToggleReminder && leg.departureMs ? (
                        <Pressable
                          onPress={() => {
                            onToggleReminder({
                              id: legRemId,
                              line: vis.lineCode || leg.line || 'Mezzo',
                              destination: leg.headsign || leg.toName,
                              stopName: leg.fromName,
                              targetMs: leg.departureMs!,
                              notifyBeforeMin: 10,
                            });
                            setToastMsg(legRemSaved ? 'Avviso rimosso' : 'Avviso impostato');
                          }}
                          style={({ pressed }) => [
                            styles.wtAlertBtn,
                            legRemSaved && styles.wtAlertBtnActive,
                            pressed && { opacity: 0.75 },
                          ]}
                        >
                          <Bell
                            size={12}
                            color={legRemSaved ? LIQUID_COLORS.accent : '#D97706'}
                          />
                          <Text
                            style={[
                              styles.wtAlertBtnText,
                              legRemSaved && { color: LIQUID_COLORS.accent },
                            ]}
                          >
                            {legRemSaved ? 'Avviso attivo' : 'Avvisa'}
                          </Text>
                        </Pressable>
                      ) : null}
                    </View>
                  )}
                </View>
              </View>
            );
          })}

          {/* Final Arrival Row */}
          <View style={styles.wtRow}>
            <View style={styles.wtRailCol}>
              <View style={styles.wtRailLineTop} />
              <View style={styles.wtDotEnd} />
            </View>
            <View style={[styles.wtContent, { paddingBottom: 2 }]}>
              {opt.arrivalMs ? (
                <Text style={styles.wtClock}>{formatClockTime(opt.arrivalMs)}</Text>
              ) : null}
              <Text numberOfLines={2} style={styles.wtStopTitle}>
                {to?.name || 'Destinazione'}
              </Text>
              <Text style={styles.wtDesc}>Arrivo a destinazione.</Text>
            </View>
          </View>
        </View>
      </View>
    );
  };

  const plannerBody = (
      <ScrollView
        ref={plannerScrollRef}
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
                      <Crosshair size={12} color={LIQUID_COLORS.accent} />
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
                      Keyboard.dismiss();
                    }}
                  >
                    <MapPin size={14} color={LIQUID_COLORS.inkSubtle} />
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

            {/* Compact Timing Selector (only when expanded via Parti ora) */}
            {!editingField && timingExpanded && (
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
                  <View style={styles.compactDateTimeRow}>
                    <ScrollView
                      horizontal
                      showsHorizontalScrollIndicator={false}
                      contentContainerStyle={{ gap: 5 }}
                      style={{ flex: 1 }}
                    >
                      {[
                        { offset: 0, label: 'Oggi' },
                        { offset: 1, label: 'Domani' },
                        { offset: 2, label: '+2g' },
                        { offset: 3, label: '+3g' },
                      ].map((d) => {
                        const active = dayOffset === d.offset;
                        return (
                          <Pressable
                            key={d.offset}
                            onPress={() => setDayOffset(d.offset)}
                            style={[styles.compactDayChip, active && styles.compactDayChipActive]}
                          >
                            <Text
                              style={[
                                styles.compactDayText,
                                active && styles.compactDayTextActive,
                              ]}
                            >
                              {d.label}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </ScrollView>

                    <View style={styles.compactTimeBox}>
                      <TextInput
                        value={timeInput}
                        onChangeText={setTimeInput}
                        placeholder="HH:MM"
                        keyboardType="numbers-and-punctuation"
                        maxLength={5}
                        style={styles.compactTimeInput}
                      />
                    </View>
                  </View>
                )}
              </View>
            )}

            {/* Hint + Shortcuts & Recent trips matching Web mobile Percorso */}
            {!to && !editingField && (
              <View style={{ gap: 12 }}>
                <View style={styles.emptyHintCard}>
                  <Text style={styles.emptyHintText}>
                    Inserisci partenza e destinazione, oppure usa l&apos;icona segnaposto per selezionare un punto sulla mappa.
                  </Text>
                </View>

                <View style={styles.webGroupCard}>
                  <Text style={styles.recentHeaderLabel}>TRATTE RAPIDE</Text>
                  {[
                    {
                      label: 'Torino Porta Nuova → Milano Centrale',
                      from: { name: 'Torino Porta Nuova', lat: 45.0623, lon: 7.6783 },
                      to: { name: 'Milano Centrale', lat: 45.4859, lon: 9.2043 },
                    },
                    {
                      label: 'Torino Lingotto → Piazza Castello',
                      from: { name: 'Torino Lingotto', lat: 45.0309, lon: 7.6644 },
                      to: { name: 'Piazza Castello, Torino', lat: 45.0713, lon: 7.6856 },
                    },
                    {
                      label: 'Milano Centrale → Roma Termini',
                      from: { name: 'Milano Centrale', lat: 45.4859, lon: 9.2043 },
                      to: { name: 'Roma Termini', lat: 41.9009, lon: 12.502 },
                    },
                  ].map((qr, idx, arr) => (
                    <Pressable
                      key={qr.label}
                      style={({ pressed }) => [
                        styles.recentRowItem,
                        idx < arr.length - 1 && styles.webGroupRowBorder,
                        pressed && { opacity: 0.72 },
                      ]}
                      onPress={() => {
                        onChangeFrom(qr.from);
                        onChangeTo(qr.to);
                      }}
                    >
                      <Route size={14} color={LIQUID_COLORS.success} />
                      <Text numberOfLines={1} style={styles.recentRowText}>
                        {qr.label}
                      </Text>
                      <ChevronRight size={14} color={LIQUID_COLORS.inkSubtle} />
                    </Pressable>
                  ))}
                </View>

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
                        <Home size={14} color={LIQUID_COLORS.accent} />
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
                        <Briefcase size={14} color={LIQUID_COLORS.accent} />
                        <Text numberOfLines={1} style={styles.shortcutCardText}>
                          Lavoro
                        </Text>
                      </Pressable>
                    )}
                  </View>
                )}

                {recentTrips.length > 0 && (
                  <View style={styles.webGroupCard}>
                    <Text style={styles.recentHeaderLabel}>RECENTI</Text>
                    {recentTrips.slice(0, 6).map((rt, idx, arr) => (
                      <Pressable
                        key={`${rt.savedAt}-${idx}`}
                        style={({ pressed }) => [
                          styles.recentRowItem,
                          idx < arr.length - 1 && styles.webGroupRowBorder,
                          pressed && { opacity: 0.72 },
                        ]}
                        onPress={() => {
                          onChangeFrom(rt.from);
                          onChangeTo(rt.to);
                        }}
                      >
                        <Text numberOfLines={1} style={styles.recentRowText}>
                          {rt.from.name || 'Partenza'} → {rt.to.name || 'Destinazione'}
                        </Text>
                        <Send size={14} color={LIQUID_COLORS.inkSubtle} />
                      </Pressable>
                    ))}
                  </View>
                )}
              </View>
            )}

            {/* Save destination as Casa / Lavoro */}
            {!editingField && to && (onSetHomePlace || onSetWorkPlace) && (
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
            {!editingField && (planData?.options?.length ?? 0) > 0 && (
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

            {!editingField && hasTransitOptions && (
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

            {!editingField && errorMsg ? <Text style={styles.appleSecondaryText}>{errorMsg}</Text> : null}

            {!editingField && !loading && from && to && (planData?.options?.length ?? 0) === 0 && !errorMsg && (
              <Text style={styles.appleSecondaryText}>
                Nessun percorso trovato per questa modalità.
              </Text>
            )}

            {!editingField && (planData?.options ?? []).map((opt, optIdx) => {
              const active = opt.id === selectedId;
              const optsList = planData?.options ?? [];
              const isScheduled =
                opt.modeSummary !== 'walk' &&
                opt.modeSummary !== 'bike' &&
                opt.modeSummary !== 'car';
              const prevOpt = optIdx > 0 ? optsList[optIdx - 1] : null;
              const prevScheduled = prevOpt
                ? prevOpt.modeSummary !== 'walk' &&
                  prevOpt.modeSummary !== 'bike' &&
                  prevOpt.modeSummary !== 'car'
                : false;
              const showPrivateDivider =
                mode === 'all' &&
                !isScheduled &&
                (!prevOpt || prevScheduled) &&
                optsList.some(
                  (o) =>
                    o.modeSummary !== 'walk' &&
                    o.modeSummary !== 'bike' &&
                    o.modeSummary !== 'car',
                );
              const isRecommended =
                Boolean(opt.recommendationLabel) ||
                opt.id === planData?.recommendedOptionId;
              const categoryLabel = resolveWebCategoryLabel(opt);
              const distKm = (opt.totalDistanceMeters / 1000).toFixed(1);
              const safety = safetyBadgeMeta(opt.safetyLevel, opt.safetyBadge);
              const walkMin =
                opt.walkMinutes ??
                (opt.walkingDistanceMeters && opt.walkingDistanceMeters >= 180
                  ? Math.max(1, Math.round(opt.walkingDistanceMeters / 72))
                  : 0);
              const rawHint =
                opt.originStopHint ||
                opt.subtitle?.split(' → ')[0]?.trim() ||
                opt.subtitle ||
                '';
              const cleanHint = rawHint
                .replace(/^Fermata\s+\d+\s*[-–:]\s*/i, '')
                .replace(/\s*\([^)]*bus station[^)]*\)/i, '');
              const footerText = isScheduled
                ? [cleanHint ? `da ${cleanHint}` : null, walkMin >= 2 ? `${walkMin} min a piedi` : null]
                    .filter(Boolean)
                    .join(' · ')
                : opt.modeSummary === 'car_park' && opt.selectedParking
                  ? `${opt.selectedParking.name} · ${opt.selectedParking.freeSpots} posti liberi`
                  : `${distKm} km${opt.modeSummary === 'bike' || opt.modeSummary === 'walk' ? ' · Zero emissioni' : ''}`;

              return (
                <View key={opt.id} style={{ gap: 8 }}>
                  {showPrivateDivider && (
                    <View style={styles.privateDividerRow}>
                      <Text style={styles.privateDividerLabel}>In autonomia</Text>
                      <View style={styles.privateDividerLine} />
                    </View>
                  )}

                  <Pressable
                    onPress={() => {
                      setSelectedId(opt.id);
                      onSelectedOptionChange(opt);
                      setDetailOptionId(opt.id);
                    }}
                    style={({ pressed }) => [
                      styles.appleOptionRow,
                      active && styles.appleOptionRowActive,
                      pressed && { opacity: 0.82 },
                    ]}
                  >
                    {isRecommended && <View style={styles.recommendedBar} />}

                    {/* Level 1: Category kicker + live dot | Bold Duration */}
                    <View style={styles.appleOptionTop}>
                      <View style={styles.optionKickerLeft}>
                        <Text numberOfLines={1} style={styles.optionKickerText}>
                          {categoryLabel}
                        </Text>
                        {isRecommended && (
                          <Text style={styles.optionConsigliato}>Consigliato</Text>
                        )}
                        {isScheduled && opt.hasLiveData && (
                          <Text style={styles.liveInlineText}>Live</Text>
                        )}
                      </View>
                      <Text style={styles.appleDuration}>
                        {formatDurationHuman(opt.totalDurationSec)}
                        {isScheduled && opt.transfers > 0 ? (
                          <Text style={styles.appleDurationUnit}> ({opt.transfers})</Text>
                        ) : null}
                      </Text>
                    </View>

                    {/* Level 2: Vehicle Leg Chain | Clock Window */}
                    <View style={styles.optionMiddleRow}>
                      <View style={styles.legBadgesRow}>
                        {opt.legs.map((leg, lIdx) => (
                          <React.Fragment key={lIdx}>
                            {lIdx > 0 && <Text style={styles.chainSep}>›</Text>}
                            {renderLegChip(leg, `${opt.id}-leg-${lIdx}`)}
                          </React.Fragment>
                        ))}
                      </View>
                      <Text style={styles.appleClockRange}>
                        {formatClockTime(opt.departureMs)} – {formatClockTime(opt.arrivalMs)}
                      </Text>
                    </View>

                    {/* Level 3: Clean single-line footer + cost + chevron */}
                    <View style={styles.optionFooterRow}>
                      <Text numberOfLines={1} style={styles.optionFooterText}>
                        {footerText || `${distKm} km`}
                      </Text>
                      <View style={styles.optionFooterRight}>
                        {opt.estimatedCostEur != null && (
                          <Text style={styles.optionPriceText}>
                            {opt.estimatedCostEur === 0
                              ? 'Gratis'
                              : `~${opt.estimatedCostEur.toFixed(opt.estimatedCostEur >= 10 ? 0 : 2).replace('.', ',')} €`}
                          </Text>
                        )}
                        <ChevronRight size={14} color={LIQUID_COLORS.inkSubtle} />
                      </View>
                    </View>

                    {safety && opt.safetyLevel && opt.safetyLevel !== 'assured' && (
                      <Text style={{ fontSize: 12, fontWeight: '600', color: safety.fg }}>
                        {safety.label}
                      </Text>
                    )}
                  </Pressable>
                </View>
              );
            })}

            {!editingField && hasTransitOptions && (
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
      <ApplePageWrapper topInset={topInset} bottomInset={bottomInset} header={headerNode}>
        {plannerBody}
      </ApplePageWrapper>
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
  const [wizardDismissed, setWizardDismissed] = useState(false);
  const [wizardStopQuery, setWizardStopQuery] = useState('');
  const prevTimetableLineKeyRef = useRef('');
  const reminderIdSet = useMemo(() => new Set(reminders.map((r) => r.id)), [reminders]);

  useEffect(() => {
    setWizardDismissed(false);
    setWizardStopQuery('');
  }, [target?.feedId, target?.line]);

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
        const [routeRes, trainRes] = await Promise.all([
          fetch(
            `${API_HTTP_BASE}/api/routes/search?q=${encodeURIComponent(q)}&lat=${viewportCenter.lat}&lon=${viewportCenter.lon}`,
            { signal: ctrl.signal },
          ).catch(() => null),
          looksLikeTrainNumber
            ? fetch(`${API_HTTP_BASE}/api/trains/search?q=${encodeURIComponent(q)}`, {
                signal: ctrl.signal,
              }).catch(() => null)
            : Promise.resolve(null),
        ]);
        if (ctrl.signal.aborted) return;
        const ql = q.toLowerCase();
        const localMatches = areaLines.filter(
          (l) =>
            l.line.toLowerCase() === ql ||
            l.line.toLowerCase().startsWith(ql) ||
            (l.longName || '').toLowerCase().includes(ql),
        );
        const remoteRoutes: LineSearchResult[] =
          routeRes && routeRes.ok
            ? (((await routeRes.json()) as { routes?: LineSearchResult[] }).routes ?? [])
            : [];
        if (ctrl.signal.aborted) return;
        const merged: LineSearchResult[] = [];
        const seen = new Set<string>();
        for (const r of [...localMatches, ...remoteRoutes]) {
          const k = `${r.feedId}|${r.line}`;
          if (seen.has(k)) continue;
          seen.add(k);
          merged.push(r);
        }
        setLineResults(merged);
        if (trainRes && trainRes.ok) {
          const json = (await trainRes.json()) as { trains?: MobileTrainSearchResult[] };
          if (ctrl.signal.aborted) return;
          setTrainResults(Array.isArray(json.trains) ? json.trains : []);
        } else {
          setTrainResults([]);
        }
      } catch {
        // ignore abort
      } finally {
        if (!ctrl.signal.aborted) setSearching(false);
      }
    }, 200);
    return () => {
      ctrl.abort();
      clearTimeout(t);
    };
  }, [visible, target, lineQuery, areaLines, viewportCenter.lat, viewportCenter.lon]);

  useEffect(() => {
    if (!visible || !target) {
      setTimetable(null);
      setStopPickerOpen(false);
      onLineMapFocusChange(null);
      return;
    }
    const ctrl = new AbortController();
    const nextLineKey = `${target.feedId}|${target.line}`;
    const lineChanged = prevTimetableLineKeyRef.current !== nextLineKey;
    prevTimetableLineKeyRef.current = nextLineKey;
    setLoading(true);
    if (lineChanged) {
      setDirIdx(-1);
      setShowAllDay(false);
    }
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
        if (ctrl.signal.aborted) return;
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
          activeDirectionFilter: '',
        });
      })
      .catch(() => {})
      .finally(() => {
        if (!ctrl.signal.aborted) setLoading(false);
      });
    return () => ctrl.abort();
  }, [visible, target, onLineMapFocusChange]);

  useEffect(() => {
    if (!timetable) return;
    const chosenHeadsign =
      dirIdx >= 0 ? (timetable.directions[dirIdx]?.headsign ?? '') : '';
    const vehicleIds = timetable.directions.flatMap((d) =>
      d.trips.map((tr) => tr.vehicleId).filter((v): v is string => Boolean(v)),
    );
    onLineMapFocusChange({
      feedId: timetable.feedId,
      line: timetable.line,
      vehicleType: timetable.vehicleType,
      shapes: timetable.directions
        .filter((d) => d.shape.length > 1)
        .map((d) => ({
          line: timetable.line,
          headsign: d.headsign,
          feedId: timetable.feedId,
          operator: timetable.operator,
          vehicleType: timetable.vehicleType,
          shape: d.shape,
          vehicleIds,
        })),
      vehicleIds,
      activeDirectionFilter: chosenHeadsign,
    });
  }, [dirIdx, timetable, onLineMapFocusChange]);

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

  const wizardActive = Boolean(
    target && !target.stopId && !wizardDismissed && timetable && groupedStops.length > 0,
  );
  const filteredWizardStops = useMemo(() => {
    const q = wizardStopQuery.trim().toLowerCase();
    if (!q) return groupedStops;
    return groupedStops.filter((gs) => gs.displayName.toLowerCase().includes(q));
  }, [groupedStops, wizardStopQuery]);

  const filteredAreaLines = useMemo(() => {
    if (dirModeFilter === 'all') return areaLines;
    return areaLines.filter((l) => l.vehicleType === dirModeFilter);
  }, [areaLines, dirModeFilter]);

  const groupedAreaLines = useMemo(() => {
    const groups: Array<{ id: VehicleType; label: string; lines: LineSearchResult[] }> = [];
    const order: Array<{ id: VehicleType; label: string }> = [
      { id: 'metro', label: 'Metro' },
      { id: 'tram', label: 'Tram' },
      { id: 'train', label: 'Treni' },
      { id: 'bus', label: 'Bus' },
      { id: 'ship', label: 'Navi' },
    ];
    for (const m of order) {
      const subset = filteredAreaLines.filter((l) => l.vehicleType === m.id);
      if (subset.length > 0) groups.push({ id: m.id, label: m.label, lines: subset });
    }
    return groups;
  }, [filteredAreaLines]);

  if (!visible) return null;

  const renderDirLineRow = (l: LineSearchResult, idx: number, total: number) => {
    const cityOp =
      l.operator && l.city && l.operator.toLowerCase() !== l.city.toLowerCase()
        ? `${l.operator} · ${l.city}`
        : l.operator || l.city;
    return (
      <Pressable
        key={`area-${l.feedId}-${l.routeId}-${l.line}-${idx}`}
        style={[styles.webGroupRow, idx < total - 1 && styles.webGroupRowBorder]}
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
          <Text numberOfLines={1} style={styles.webRowTitle}>
            {l.longName || `Linea ${l.line}`}
          </Text>
          {cityOp ? (
            <Text numberOfLines={1} style={styles.webRowSub}>
              {cityOp}
            </Text>
          ) : null}
        </View>
        <View style={styles.rowGap5}>
          {l.liveCount > 0 && (
            <Text style={styles.liveInlineText}>{l.liveCount} live</Text>
          )}
          <ChevronRight size={15} color={LIQUID_COLORS.inkSubtle} />
        </View>
      </Pressable>
    );
  };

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
            <Text numberOfLines={1} style={[styles.sheetTitle, fullPage && !target && styles.appleLargeTitle]}>
              {target ? `Orari · Linea ${target.line}` : 'Orari'}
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

      {!target && (
        <View style={{ gap: 8 }}>
          <View style={styles.webSearchBar}>
            <Search size={15} color={LIQUID_COLORS.inkSubtle} />
            <TextInput
              value={lineQuery}
              onChangeText={setLineQuery}
              placeholder="Cerca linea, n. treno o stazione…"
              placeholderTextColor={LIQUID_COLORS.inkSubtle}
              style={styles.pickerInput}
            />
            {searching && <ActivityIndicator size="small" color={LIQUID_COLORS.accent} />}
            {lineQuery.length > 0 && (
              <Pressable onPress={() => setLineQuery('')} hitSlop={8}>
                <X size={14} color={LIQUID_COLORS.inkMuted} />
              </Pressable>
            )}
          </View>

          {lineQuery.trim().length === 0 && (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.modePillsScroll}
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
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    style={({ pressed }) => [
                      styles.filterPill,
                      active && styles.filterPillActive,
                      pressed && { opacity: 0.78 },
                    ]}
                  >
                    <Text
                      numberOfLines={1}
                      style={[styles.filterText, active && styles.filterTextActive]}
                    >
                      {mf.label}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          )}
        </View>
      )}

      {timetable && !wizardActive && timetable.directions.length > 1 && (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={[styles.chipsScroll, styles.webDirWell]}
        >
          <Pressable
            onPress={() => setDirIdx(-1)}
            style={[styles.webDirItem, dirIdx === -1 && liquidStyles.activeSeg]}
          >
            <Text style={[styles.webWellSegText, dirIdx === -1 && styles.webWellSegTextActive]}>
              Tutte
            </Text>
          </Pressable>
          {timetable.directions.map((d, idx) => (
            <Pressable
              key={`${d.directionId}-${idx}`}
              onPress={() => setDirIdx(idx)}
              style={[styles.webDirItem, dirIdx === idx && liquidStyles.activeSeg]}
            >
              <Text
                numberOfLines={1}
                style={[styles.webWellSegText, dirIdx === idx && styles.webWellSegTextActive]}
              >
                → {d.headsign || idx + 1}
              </Text>
            </Pressable>
          ))}
        </ScrollView>
      )}

      {timetable && !wizardActive && (
        <View style={styles.rowBetween}>
          <Pressable
            onPress={() => {
              if (target?.stopId) {
                setWizardDismissed(false);
                onSelectTarget({ ...target, stopId: undefined, stopName: undefined });
              } else {
                setStopPickerOpen((v) => !v);
              }
            }}
            style={styles.depStopBtn}
          >
            <MapPin size={12} color={LIQUID_COLORS.accent} />
            <Text numberOfLines={1} style={styles.depStopText}>
              {target?.stopName ? `Da: ${target.stopName}` : 'Scegli fermata'}
            </Text>
            <ChevronDown size={13} color={LIQUID_COLORS.inkMuted} />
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
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[
          styles.bodyContent,
          fullPage && { paddingBottom: Math.max(96, bottomInset + 86) },
        ]}
      >
        {!target ? (
          <View style={{ gap: 12 }}>
            {lineQuery.trim().length === 0 ? (
              <View style={{ gap: 14 }}>
                {areaLoading && filteredAreaLines.length === 0 ? (
                  <ActivityIndicator size="small" color={LIQUID_COLORS.accent} style={{ marginTop: 12 }} />
                ) : filteredAreaLines.length === 0 ? (
                  <View style={styles.webEmptyCard}>
                    <Text style={styles.emptyText}>
                      Nessuna linea trovata in quest&apos;area. Sposta la mappa o cerca una linea.
                    </Text>
                  </View>
                ) : dirModeFilter === 'all' ? (
                  groupedAreaLines.map((grp) => (
                    <View key={grp.id} style={{ gap: 6 }}>
                      <Text style={styles.sectionTitle}>{grp.label}</Text>
                      <View style={styles.webGroupCard}>
                        {grp.lines.map((l, idx) => renderDirLineRow(l, idx, grp.lines.length))}
                      </View>
                    </View>
                  ))
                ) : (
                  <View style={{ gap: 6 }}>
                    <Text style={styles.sectionTitle}>
                      Linee vicine ({filteredAreaLines.length})
                    </Text>
                    <View style={styles.webGroupCard}>
                      {filteredAreaLines.map((l, idx) =>
                        renderDirLineRow(l, idx, filteredAreaLines.length),
                      )}
                    </View>
                  </View>
                )}
              </View>
            ) : (
              <>
                {trainResults.length > 0 && (
                  <View style={{ gap: 6 }}>
                    <Text style={styles.sectionTitle}>Treni</Text>
                    <View style={styles.webGroupCard}>
                      {trainResults.map((tr, trIdx) => {
                        const opLogo = resolveOperatorLogo({
                          vehicleType: 'train',
                          line: tr.line,
                          feedId: tr.feedId,
                        });
                        const opIcon = getBundledOperatorIcon(opLogo?.key);
                        return (
                          <Pressable
                            key={`${tr.feedId}-${tr.trainNumber}`}
                            style={[
                              styles.webGroupRow,
                              trIdx < trainResults.length - 1 && styles.webGroupRowBorder,
                            ]}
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
                            <ChevronRight size={15} color={LIQUID_COLORS.inkSubtle} />
                          </Pressable>
                        );
                      })}
                    </View>
                  </View>
                )}
                {lineResults.length > 0 && (
                  <View style={styles.webGroupCard}>
                    {lineResults.map((l, idx) => renderDirLineRow(l, idx, lineResults.length))}
                  </View>
                )}
              </>
            )}
          </View>
        ) : loading && !timetable ? (
          <ActivityIndicator size="small" color={LIQUID_COLORS.accent} style={{ marginTop: 20 }} />
        ) : wizardActive && timetable ? (
          <View style={{ gap: 12 }}>
            {timetable.directions.length > 1 && (
              <View style={styles.wizardCard}>
                <Text style={styles.wizardStepBadge}>Passaggio 1 · Direzione</Text>
                <View style={{ gap: 7, marginTop: 6 }}>
                  {timetable.directions.map((d, idx) => {
                    const active = dirIdx === idx || (dirIdx === -1 && idx === 0);
                    return (
                      <Pressable
                        key={`wiz-dir-${d.directionId}-${idx}`}
                        onPress={() => setDirIdx(idx)}
                        style={({ pressed }) => [
                          styles.wizardDirBtn,
                          active && styles.wizardDirBtnActive,
                          pressed && { opacity: 0.78 },
                        ]}
                      >
                        <Text
                          numberOfLines={1}
                          style={[
                            styles.wizardDirText,
                            active && styles.wizardDirTextActive,
                          ]}
                        >
                          → {d.headsign || `Direzione ${idx + 1}`}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            )}

            <View style={styles.wizardCard}>
              <Text style={styles.wizardStepBadge}>
                {timetable.directions.length > 1 ? 'Passaggio 2 · Fermata' : 'Scegli fermata'}
              </Text>
              <Text style={styles.wizardTitle}>Da quale fermata parti?</Text>
              <View style={[styles.webSearchBar, { marginTop: 8 }]}>
                <Search size={15} color={LIQUID_COLORS.inkSubtle} />
                <TextInput
                  value={wizardStopQuery}
                  onChangeText={setWizardStopQuery}
                  placeholder="Cerca fermata sulla linea…"
                  placeholderTextColor={LIQUID_COLORS.inkSubtle}
                  style={styles.pickerInput}
                />
                {wizardStopQuery.length > 0 && (
                  <Pressable onPress={() => setWizardStopQuery('')} hitSlop={8}>
                    <X size={14} color={LIQUID_COLORS.inkMuted} />
                  </Pressable>
                )}
              </View>
              <Pressable
                onPress={() => setWizardDismissed(true)}
                style={({ pressed }) => [styles.wizardAllBtn, pressed && { opacity: 0.78 }]}
              >
                <Text style={styles.wizardAllBtnText}>
                  Mostra tutte le corse dal capolinea
                </Text>
                <ChevronRight size={15} color={LIQUID_COLORS.accent} />
              </Pressable>
            </View>

            <View style={styles.webGroupCard}>
              {filteredWizardStops.map((gs, idx, arr) => (
                <Pressable
                  key={`wiz-${gs.baseKey}-${idx}`}
                  style={({ pressed }) => [
                    styles.webGroupRow,
                    idx < arr.length - 1 && styles.webGroupRowBorder,
                    pressed && { opacity: 0.72 },
                  ]}
                  onPress={() => {
                    onSelectTarget({
                      ...target!,
                      stopId: Array.from(gs.stopIds)[0] ?? gs.meta.stopId,
                      stopName: gs.displayName,
                      lat: gs.meta.lat,
                      lon: gs.meta.lon,
                    });
                  }}
                >
                  <Text style={styles.wizardStopNum}>{idx + 1}</Text>
                  <Text numberOfLines={1} style={[styles.webRowTitle, { flex: 1 }]}>
                    {gs.displayName}
                  </Text>
                  <ChevronRight size={15} color={LIQUID_COLORS.inkSubtle} />
                </Pressable>
              ))}
            </View>
          </View>
        ) : visibleTrips.length > 0 || groupedStops.length > 0 ? (
          <View style={{ gap: 10 }}>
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
                  <MapPin size={14} color={LIQUID_COLORS.accent} />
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
              <View style={styles.webEmptyCard}>
                <Text style={styles.emptyText}>
                  Nessuna corsa rimanente. Prova a selezionare &quot;Oggi&quot;.
                </Text>
              </View>
            ) : (
              <View style={styles.webGroupCard}>
                {visibleTrips.slice(0, 80).map((tr, trIdx, arr) => {
                  const effMs = tr.targetStopMs ?? tr.realTimeDepartureMs;
                  const delayMin =
                    typeof tr.delaySec === 'number' && Math.abs(tr.delaySec) >= 45
                      ? Math.round(tr.delaySec / 60)
                      : 0;
                  const remId = `tt:${timetable?.feedId}:${tr.tripId}`;
                  const isRemSaved = reminderIdSet.has(remId);
                  return (
                    <Pressable
                      key={`${tr.tripId}-${tr.targetStopMs ?? tr.realTimeDepartureMs}`}
                      style={[
                        styles.webTripGroupRow,
                        trIdx < arr.length - 1 && styles.webGroupRowBorder,
                        tr.isLive && styles.webTripGroupRowLive,
                        tr.isCancelled && styles.webTripGroupRowCancelled,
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
                            size={14}
                            color={isRemSaved ? LIQUID_COLORS.accent : LIQUID_COLORS.inkMuted}
                            fill={isRemSaved ? LIQUID_COLORS.accent : 'transparent'}
                          />
                        </Pressable>
                      )}
                      <ChevronRight size={14} color={LIQUID_COLORS.inkSubtle} />
                    </Pressable>
                  );
                })}
              </View>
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
            {stopsExpanded && (
              <View style={styles.webGroupCard}>
                {groupedStops.map((gs, idx) => (
                  <Pressable
                    key={`${gs.baseKey}-${idx}`}
                    style={[
                      styles.webGroupRow,
                      idx < groupedStops.length - 1 && styles.webGroupRowBorder,
                    ]}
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
            )}
          </View>
        ) : (
          <Text style={styles.emptyText}>Nessuna direzione disponibile per questa linea.</Text>
        )}
      </ScrollView>
  );

  if (fullPage) {
    return (
      <ApplePageWrapper topInset={topInset} bottomInset={bottomInset} header={headerNode}>
        {timetableBody}
      </ApplePageWrapper>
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
  onPlanTo,
  onClose,
}: {
  visible: boolean;
  fullPage?: boolean;
  topInset?: number;
  bottomInset?: number;
  lat: number;
  lon: number;
  onRecenterGps?: () => Promise<TripPlannerPoint | null> | void;
  onSelectStop: (s: StopSelection) => void;
  onSelectParking: (p: ParkingRecord) => void;
  onSelectFuel: (f: FuelStationRecord) => void;
  onSelectMicromobility: (m: MicromobilityRecord) => void;
  onSelectAirport: (a: AirportPin) => void;
  onPlanTo?: (pt: TripPlannerPoint) => void;
  onClose: () => void;
}) {
  const [nearbyTab, setNearbyTab] = useState<'stops' | 'services'>('stops');
  const [sourceMode, setSourceMode] = useState<'map' | 'gps'>('map');
  const [gpsCoords, setGpsCoords] = useState<{ lat: number; lon: number } | null>(null);
  const [radiusMeters, setRadiusMeters] = useState<number>(1000);
  const [fuelType, setFuelType] = useState<'Benzina' | 'Gasolio' | 'GPL' | 'Metano'>('Benzina');
  const [data, setData] = useState<NearbyHubResponse | null>(null);
  const [loading, setLoading] = useState(false);

  const activeCoords = sourceMode === 'gps' && gpsCoords ? gpsCoords : { lat, lon };

  const nearbyAbortRef = useRef<AbortController | null>(null);
  const load = useCallback(async () => {
    if (!visible) return;
    nearbyAbortRef.current?.abort();
    const ctrl = new AbortController();
    nearbyAbortRef.current = ctrl;
    setLoading(true);
    try {
      const res = await apiClient.getNearbyHub(
        activeCoords.lat,
        activeCoords.lon,
        radiusMeters,
        ctrl.signal,
        fuelType,
      );
      if (!ctrl.signal.aborted) setData(res);
    } catch {
      // ignore
    } finally {
      if (!ctrl.signal.aborted) setLoading(false);
    }
  }, [visible, activeCoords.lat, activeCoords.lon, radiusMeters, fuelType]);

  useEffect(() => {
    if (!visible) return;
    const t = setTimeout(() => {
      void load();
    }, 250);
    return () => {
      clearTimeout(t);
      nearbyAbortRef.current?.abort();
    };
  }, [visible, load]);

  const handleUseGps = useCallback(async () => {
    if (!onRecenterGps) {
      setSourceMode('map');
      return;
    }
    const res = await onRecenterGps();
    if (res && Number.isFinite(res.lat) && Number.isFinite(res.lon)) {
      setGpsCoords({ lat: res.lat, lon: res.lon });
      setSourceMode('gps');
    } else {
      setSourceMode('map');
    }
  }, [onRecenterGps]);

  if (!visible) return null;

  const headerNode = (
    <View style={styles.sheetHead}>
      {/* Row 1: Title | Mappa / GPS well + Refresh */}
      <View style={styles.sheetTopRow}>
        <Text style={[styles.sheetTitle, fullPage && styles.appleLargeTitle]}>Vicino a te</Text>
        <View style={styles.rowGap5}>
          <View style={styles.compactWell}>
            <Pressable
              onPress={() => setSourceMode('map')}
              style={[styles.compactWellSeg, sourceMode === 'map' && liquidStyles.activeSeg]}
            >
              <Text style={[styles.compactWellText, sourceMode === 'map' && styles.compactWellTextActive]}>
                Mappa
              </Text>
            </Pressable>
            <Pressable
              onPress={() => void handleUseGps()}
              style={[
                styles.compactWellSeg,
                { flexDirection: 'row', gap: 4 },
                sourceMode === 'gps' && { backgroundColor: LIQUID_COLORS.accent },
              ]}
            >
              <LocateFixed size={12} color={sourceMode === 'gps' ? '#FFFFFF' : LIQUID_COLORS.inkMuted} />
              <Text
                style={[
                  styles.compactWellText,
                  sourceMode === 'gps' && { color: '#FFFFFF', fontWeight: '600' },
                ]}
              >
                GPS
              </Text>
            </Pressable>
          </View>
          <Pressable
            onPress={() => void load()}
            style={({ pressed }) => [styles.iconBtn, pressed && { opacity: 0.72 }]}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel="Aggiorna"
          >
            <RefreshCw size={15} color={LIQUID_COLORS.inkSecondary} />
          </Pressable>
          {!fullPage && (
            <Pressable
              onPress={onClose}
              style={({ pressed }) => [styles.iconBtn, pressed && { opacity: 0.72 }]}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel="Chiudi"
            >
              <X size={16} color={LIQUID_COLORS.inkSecondary} />
            </Pressable>
          )}
        </View>
      </View>

      {/* Row 2: Fermate / Servizi well + 500m / 1km / 2km radius well */}
      <View style={styles.rowBetween}>
        <View style={styles.compactWell}>
          <Pressable
            onPress={() => setNearbyTab('stops')}
            style={[styles.compactWellSegLg, nearbyTab === 'stops' && liquidStyles.activeSeg]}
          >
            <Text style={[styles.compactWellText, nearbyTab === 'stops' && styles.compactWellTextActive]}>
              Fermate
            </Text>
          </Pressable>
          <Pressable
            onPress={() => setNearbyTab('services')}
            style={[styles.compactWellSegLg, nearbyTab === 'services' && liquidStyles.activeSeg]}
          >
            <Text style={[styles.compactWellText, nearbyTab === 'services' && styles.compactWellTextActive]}>
              Servizi
            </Text>
          </Pressable>
        </View>

        <View style={styles.compactWell}>
          {[500, 1000, 2000].map((r) => (
            <Pressable
              key={r}
              onPress={() => setRadiusMeters(r)}
              style={[styles.compactWellSeg, radiusMeters === r && liquidStyles.activeSeg]}
            >
              <Text style={[styles.compactWellText, radiusMeters === r && styles.compactWellTextActive]}>
                {r >= 1000 ? `${r / 1000}km` : `${r}m`}
              </Text>
            </Pressable>
          ))}
        </View>
      </View>
    </View>
  );

  const nearbyBody = (
      <ScrollView
        style={styles.scroll}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[
          styles.bodyContent,
          fullPage && { paddingBottom: Math.max(96, bottomInset + 86) },
        ]}
      >
        {loading && !data ? (
          <ActivityIndicator size="small" color={LIQUID_COLORS.accent} style={{ marginTop: 20 }} />
        ) : !data ? null : nearbyTab === 'stops' ? (
          (data.stops?.length ?? 0) === 0 ? (
            <View style={styles.webEmptyCard}>
              <Text style={styles.emptyText}>
                Nessuna fermata rilevata entro {radiusMeters >= 1000 ? `${radiusMeters / 1000} km` : `${radiusMeters} m`}.
              </Text>
              {radiusMeters < 2000 && (
                <Pressable
                  onPress={() => setRadiusMeters(2000)}
                  style={styles.expandRadiusBtn}
                >
                  <Text style={styles.expandRadiusBtnText}>Amplia a 2 km</Text>
                </Pressable>
              )}
            </View>
          ) : (
            <View style={{ gap: 10 }}>
              {data.stops.map((s) => {
                const walkMin = Math.max(1, Math.round(s.distanceMeters / 76));
                const nextRows = s.nextArrivals ? s.nextArrivals.slice(0, 4) : [];
                const stopModes = resolveNearbyStopModes(s);
                const modesLabel = formatNearbyModesLabel(stopModes);
                return (
                  <View key={`${s.feedId}:${s.stopId}`} style={styles.webStopGroupCard}>
                    <View style={styles.webStopHeaderRow}>
                      <Pressable
                        style={styles.webStopMainTap}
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
                        {stopModes.length === 1 ? (
                          <View
                            style={[
                              styles.webStopIconBox,
                              { backgroundColor: CATEGORY_THEMES[stopModes[0]].hex },
                            ]}
                          >
                            {renderModeGlyph(stopModes[0], '#FFFFFF', 16)}
                          </View>
                        ) : (
                          <View style={{ flexDirection: 'row', gap: 4 }}>
                            {stopModes.slice(0, 2).map((md) => (
                              <View
                                key={md}
                                style={[
                                  styles.webStopIconMini,
                                  { backgroundColor: CATEGORY_THEMES[md].hex },
                                ]}
                              >
                                {renderModeGlyph(md, '#FFFFFF', 13)}
                              </View>
                            ))}
                          </View>
                        )}
                        <View style={{ flex: 1, minWidth: 0 }}>
                          <Text numberOfLines={1} style={styles.webStopTitle}>
                            {s.stopName}
                          </Text>
                          <Text numberOfLines={1} style={styles.webStopMeta}>
                            <Text style={{ fontWeight: '600', color: LIQUID_COLORS.inkSecondary }}>
                              {modesLabel}
                            </Text>
                            {` · ${walkMin} min a piedi · ${Math.round(s.distanceMeters)} m`}
                          </Text>
                        </View>
                      </Pressable>

                      <View style={styles.rowGap5}>
                        {onPlanTo && (
                          <Pressable
                            onPress={() =>
                              onPlanTo({
                                lat: s.lat,
                                lon: s.lon,
                                name: s.stopName,
                                stopId: s.stopId,
                                feedId: s.feedId,
                              })
                            }
                            style={styles.webNavCircleBtn}
                            accessibilityLabel={`Vai a ${s.stopName}`}
                          >
                            <Navigation size={14} color={LIQUID_COLORS.inkPrimary} />
                          </Pressable>
                        )}
                        <Pressable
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
                          hitSlop={8}
                        >
                          <ChevronRight size={16} color={LIQUID_COLORS.inkSubtle} />
                        </Pressable>
                      </View>
                    </View>

                    {nextRows.length > 0 && (
                      <View style={styles.webStopArrivalsList}>
                        {nextRows.map((arr, aIdx) => {
                          const theme = CATEGORY_THEMES[arr.vehicleType] ?? CATEGORY_THEMES.bus;
                          const isLive = arr.realTimeMs != null;
                          const eta = formatCompactMinutes(arr.realTimeMs ?? arr.scheduledTimeMs);
                          return (
                            <Pressable
                              key={`${arr.tripId || arr.line}-${aIdx}`}
                              style={[
                                styles.webStopArrivalRow,
                                aIdx < nextRows.length - 1 && styles.webGroupRowBorder,
                              ]}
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
                              <View style={styles.webArrivalLeft}>
                                <View
                                  style={[
                                    styles.webArrivalBadge,
                                    { backgroundColor: theme.hex },
                                  ]}
                                >
                                  {renderModeGlyph(arr.vehicleType, '#FFFFFF', 11)}
                                  <Text numberOfLines={1} style={styles.webArrivalBadgeText}>
                                    {arr.line}
                                  </Text>
                                </View>
                                <Text numberOfLines={1} style={styles.webArrivalDest}>
                                  {arr.destination || 'In servizio'}
                                </Text>
                              </View>
                              <View style={styles.webArrivalRight}>
                                {eta ? (
                                  <Text
                                    style={[
                                      styles.webArrivalEta,
                                      isLive && { color: LIQUID_COLORS.success },
                                    ]}
                                  >
                                    {eta}
                                  </Text>
                                ) : null}
                              </View>
                            </Pressable>
                          );
                        })}
                      </View>
                    )}
                  </View>
                );
              })}
            </View>
          )
        ) : (
          /* Tab 2: Servizi matching Web NearbyHubPanel */
          <View style={{ gap: 10 }}>
            {data.bestParking && (
              <View style={styles.webServiceCard}>
                <View style={styles.webServiceRow}>
                  <View style={[styles.webServiceIconBox, { backgroundColor: LIQUID_COLORS.accentSoft }]}>
                    <ParkingSquare size={18} color={LIQUID_COLORS.accent} />
                  </View>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <View style={styles.rowBetween}>
                      <Text style={styles.webServiceKind}>Parcheggio</Text>
                      <Text style={styles.webServiceGreenStat}>
                        {data.bestParking.parking.freeSpots ?? '?'} posti
                      </Text>
                    </View>
                    <Text numberOfLines={1} style={styles.webStopTitle}>
                      {data.bestParking.parking.name}
                    </Text>
                    <Text style={styles.webStopMeta}>
                      {Math.round(data.bestParking.distanceMeters)} m · {data.bestParking.parking.city}
                    </Text>
                    <View style={styles.webServiceActions}>
                      <Pressable
                        onPress={() => onSelectParking(data.bestParking!.parking)}
                        style={styles.webDetailsPill}
                      >
                        <Text style={styles.webDetailsPillText}>Dettagli</Text>
                      </Pressable>
                      {onPlanTo && (
                        <Pressable
                          onPress={() =>
                            onPlanTo({
                              lat: data.bestParking!.parking.lat,
                              lon: data.bestParking!.parking.lon,
                              name: data.bestParking!.parking.name,
                            })
                          }
                          style={styles.webGoCircleBtn}
                        >
                          <Navigation size={13} color="#FFFFFF" />
                        </Pressable>
                      )}
                    </View>
                  </View>
                </View>
              </View>
            )}

            {/* Carburante con selettore tipo */}
            <View style={styles.webServiceCard}>
              <View style={styles.webServiceRow}>
                <View style={[styles.webServiceIconBox, { backgroundColor: 'rgba(234,88,12,0.12)' }]}>
                  <Fuel size={18} color="#EA580C" />
                </View>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <View style={styles.rowBetween}>
                    <Text style={styles.webServiceKind}>Carburante</Text>
                    {data.cheapestFuel && (
                      <Text style={styles.webServiceOrangeStat}>
                        €{data.cheapestFuel.bestPrice.toFixed(3)}
                      </Text>
                    )}
                  </View>
                  <View style={[styles.compactWell, { marginTop: 6 }]}>
                    {(
                      [
                        { id: 'Benzina', label: 'Benzina' },
                        { id: 'Gasolio', label: 'Diesel' },
                        { id: 'GPL', label: 'GPL' },
                        { id: 'Metano', label: 'Metano' },
                      ] as Array<{ id: 'Benzina' | 'Gasolio' | 'GPL' | 'Metano'; label: string }>
                    ).map((ft) => (
                      <Pressable
                        key={ft.id}
                        onPress={() => setFuelType(ft.id)}
                        style={[
                          styles.compactWellSeg,
                          { flex: 1 },
                          fuelType === ft.id && liquidStyles.activeSeg,
                        ]}
                      >
                        <Text
                          numberOfLines={1}
                          style={[
                            styles.compactWellText,
                            fuelType === ft.id && styles.compactWellTextActive,
                          ]}
                        >
                          {ft.label}
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                  {data.cheapestFuel ? (
                    <>
                      <Text numberOfLines={1} style={[styles.webStopTitle, { marginTop: 8 }]}>
                        {data.cheapestFuel.station.name}
                      </Text>
                      <Text style={styles.webStopMeta}>
                        {data.cheapestFuel.fuelType} · {Math.round(data.cheapestFuel.distanceMeters)} m
                      </Text>
                      <View style={styles.webServiceActions}>
                        <Pressable
                          onPress={() => onSelectFuel(data.cheapestFuel!.station)}
                          style={styles.webDetailsPill}
                        >
                          <Text style={styles.webDetailsPillText}>Dettagli</Text>
                        </Pressable>
                        {onPlanTo && (
                          <Pressable
                            onPress={() =>
                              onPlanTo({
                                lat: data.cheapestFuel!.station.lat,
                                lon: data.cheapestFuel!.station.lon,
                                name: data.cheapestFuel!.station.name,
                              })
                            }
                            style={styles.webGoCircleBtn}
                          >
                            <Navigation size={13} color="#FFFFFF" />
                          </Pressable>
                        )}
                      </View>
                    </>
                  ) : (
                    <Text style={[styles.webStopMeta, { marginTop: 6 }]}>
                      Nessun distributore trovato nel raggio scelto.
                    </Text>
                  )}
                </View>
              </View>
            </View>

            {data.nearestSharing && (
              <View style={styles.webServiceCard}>
                <View style={styles.webServiceRow}>
                  <View style={[styles.webServiceIconBox, { backgroundColor: 'rgba(22,163,74,0.12)' }]}>
                    <Zap size={18} color="#16A34A" />
                  </View>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={styles.webServiceKind}>Sharing</Text>
                    <Text numberOfLines={1} style={styles.webStopTitle}>
                      {data.nearestSharing.item.operator}
                    </Text>
                    <Text style={styles.webStopMeta}>
                      {Math.round(data.nearestSharing.distanceMeters)} m · {data.nearestSharing.item.category}
                    </Text>
                    <View style={styles.webServiceActions}>
                      <Pressable
                        onPress={() => onSelectMicromobility(data.nearestSharing!.item)}
                        style={styles.webDetailsPill}
                      >
                        <Text style={styles.webDetailsPillText}>Dettagli</Text>
                      </Pressable>
                      {onPlanTo && (
                        <Pressable
                          onPress={() =>
                            onPlanTo({
                              lat: data.nearestSharing!.item.lat,
                              lon: data.nearestSharing!.item.lon,
                              name: data.nearestSharing!.item.operator,
                            })
                          }
                          style={styles.webGoCircleBtn}
                        >
                          <Navigation size={13} color="#FFFFFF" />
                        </Pressable>
                      )}
                    </View>
                  </View>
                </View>
              </View>
            )}

            {data.nearestAirport && (
              <View style={styles.webServiceCard}>
                <View style={styles.webServiceRow}>
                  <View style={[styles.webServiceIconBox, { backgroundColor: 'rgba(225,29,72,0.12)' }]}>
                    <Plane size={18} color="#E11D48" />
                  </View>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={styles.webServiceKind}>Aeroporto</Text>
                    <Text numberOfLines={1} style={styles.webStopTitle}>
                      {data.nearestAirport.airport.name}
                    </Text>
                    <Text style={styles.webStopMeta}>
                      {data.nearestAirport.airport.iata} · {(data.nearestAirport.distanceMeters / 1000).toFixed(1)} km
                    </Text>
                    <View style={styles.webServiceActions}>
                      <Pressable
                        onPress={() => onSelectAirport(data.nearestAirport!.airport)}
                        style={styles.webDetailsPill}
                      >
                        <Text style={styles.webDetailsPillText}>Voli live</Text>
                      </Pressable>
                      {onPlanTo && (
                        <Pressable
                          onPress={() =>
                            onPlanTo({
                              lat: data.nearestAirport!.airport.lat,
                              lon: data.nearestAirport!.airport.lon,
                              name: data.nearestAirport!.airport.name,
                            })
                          }
                          style={styles.webGoCircleBtn}
                        >
                          <Navigation size={13} color="#FFFFFF" />
                        </Pressable>
                      )}
                    </View>
                  </View>
                </View>
              </View>
            )}
          </View>
        )}
      </ScrollView>
  );

  if (fullPage) {
    return (
      <ApplePageWrapper topInset={topInset} bottomInset={bottomInset} header={headerNode}>
        {nearbyBody}
      </ApplePageWrapper>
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
  const { palette } = usePlatformTheme();
  const [airportBoard, setAirportBoard] = useState<AirportBoardResponse | null>(null);
  const [env, setEnv] = useState<EnvironmentPointSummary | null>(null);
  const [loading, setLoading] = useState(false);

  const poiLat = poi?.item.lat;
  const poiLon = poi?.item.lon;
  const airportCode = poi?.kind === 'airport' ? poi.item.iata || poi.item.icao : '';

  useEffect(() => {
    setAirportBoard(null);
    setEnv(null);
    setLoading(false);
    if (!poi) return;
    const ctrl = new AbortController();
    if (poi.kind === 'airport' && airportCode) {
      setLoading(true);
      apiClient
        .getAirportBoard(airportCode, ctrl.signal)
        .then((res) => {
          if (!ctrl.signal.aborted) setAirportBoard(res);
        })
        .catch(() => {})
        .finally(() => {
          if (!ctrl.signal.aborted) setLoading(false);
        });
    } else if (poiLat !== undefined && poiLon !== undefined) {
      apiClient
        .getEnvironmentPoint(poiLat, poiLon, ctrl.signal)
        .then((res) => {
          if (!ctrl.signal.aborted) setEnv(res);
        })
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
          <View style={[styles.badgeIcon, { backgroundColor: palette.well }]}>
            {poi.kind === 'airport' ? (
              <Plane size={15} color={palette.text} />
            ) : poi.kind === 'parking' ? (
              <ParkingSquare size={15} color={palette.accent} />
            ) : poi.kind === 'fuel' ? (
              <Fuel size={15} color={palette.text} />
            ) : poi.kind === 'micromobility' ? (
              <Zap size={15} color={palette.success} />
            ) : poi.kind === 'webcam' ? (
              <Camera size={15} color={palette.accent} />
            ) : (
              <Sparkles size={15} color={palette.accent} />
            )}
          </View>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text numberOfLines={1} style={[styles.sheetTitle, { color: palette.text }]}>
              {title}
            </Text>
            <Text numberOfLines={1} style={[styles.subtitleSmall, { color: palette.textMuted }]}>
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
          <Pressable
            onPress={() => onNavigateHere(navPoint)}
            style={[styles.goBtn, { backgroundColor: palette.accent }]}
          >
            <Route size={13} color={palette.accentFg} />
            <Text style={[styles.goBtnText, { color: palette.accentFg }]}>Vai</Text>
          </Pressable>
          <Pressable
            onPress={onClose}
            style={[styles.iconBtn, { backgroundColor: palette.well }]}
          >
            <X size={15} color={palette.textMuted} />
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
            {loading && <ActivityIndicator size="small" color={LIQUID_COLORS.accent} />}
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
            <Text style={[styles.sectionTitle, { color: palette.textMuted }]}>
              Prezzi carburante
            </Text>
            {poi.item.prices.map((pr, i) => (
              <View
                key={i}
                style={[
                  styles.priceRow,
                  {
                    backgroundColor: palette.surfaceAlt,
                    borderBottomColor: palette.sep,
                  },
                ]}
              >
                <Text style={[styles.suggestTitle, { color: palette.text }]}>
                  {pr.fuel} {pr.isSelf ? '(Self)' : '(Servito)'}
                </Text>
                <Text style={[styles.priceValue, { color: palette.success }]}>
                  €{pr.price.toFixed(3)}
                </Text>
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
                  void Linking.openURL(poi.item.externalUrl || poi.item.playerUrl!).catch(() => {})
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
    width: 36,
    height: 36,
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
    minHeight: 36,
    justifyContent: 'center',
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 999,
    backgroundColor: LIQUID_COLORS.well,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(15,23,42,0.08)',
  },
  filterPillActive: {
    backgroundColor: LIQUID_COLORS.pillActive,
    borderColor: LIQUID_COLORS.pillActive,
  },
  filterText: {
    fontSize: 13,
    fontWeight: '600',
    color: LIQUID_COLORS.inkSecondary,
  },
  filterTextActive: {
    color: '#FFFFFF',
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
    fontFamily: LIQUID_FONT,
    fontSize: 13.5,
    fontWeight: '600',
    color: LIQUID_COLORS.inkMuted,
    letterSpacing: -0.1,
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
    gap: 10,
  },
  appleTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  appleTitle: {
    fontFamily: LIQUID_FONT,
    fontSize: 20,
    fontWeight: '700',
    color: '#111827',
    letterSpacing: -0.4,
  },
  itinEditorialTitle: {
    fontFamily: LIQUID_FONT,
    fontSize: 26,
    fontWeight: '800',
    color: '#111827',
    letterSpacing: -0.8,
  },
  itinEditorialAccent: {
    color: '#1959EE',
  },
  itinFieldStack: {
    flex: 1,
    minWidth: 0,
    gap: 1,
  },
  itinFieldLabel: {
    fontFamily: LIQUID_FONT,
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.6,
    color: '#8A909E',
  },
  appleLargeTitle: {
    fontSize: 24,
    letterSpacing: -0.5,
  },
  modePillsScroll: {
    gap: 8,
    paddingRight: 10,
    paddingVertical: 2,
  },
  appleIconBtn: {
    width: 36,
    height: 36,
    borderRadius: 999,
    backgroundColor: LIQUID_COLORS.well,
    alignItems: 'center',
    justifyContent: 'center',
  },
  routeCardRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  appleRouteCard: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(15, 23, 42, 0.08)',
    paddingLeft: 14,
    paddingRight: 8,
    paddingVertical: 4,
    shadowColor: '#0F172A',
    shadowOpacity: 0.04,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 3 },
    elevation: 1,
  },
  appleRouteCol: {
    flex: 1,
    minWidth: 0,
  },
  appleRouteRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    minHeight: 46,
    paddingVertical: 8,
  },
  routeTapFlex: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
  },
  routeInlineActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
  },
  routeInlineBtn: {
    width: 30,
    height: 30,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  appleHairline: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: LIQUID_COLORS.borderLight,
    marginLeft: 18,
  },
  dotOrigin: {
    width: 10,
    height: 10,
    borderRadius: 999,
    borderWidth: 2.5,
    borderColor: '#1959EE',
    backgroundColor: '#FFFFFF',
  },
  dotDest: {
    width: 10,
    height: 10,
    borderRadius: 999,
    backgroundColor: '#E05A47',
  },
  appleRouteText: {
    flex: 1,
    fontSize: 14.5,
    fontWeight: '600',
    color: LIQUID_COLORS.inkPrimary,
  },
  appleRouteInput: {
    flex: 1,
    fontSize: 14.5,
    fontWeight: '600',
    color: LIQUID_COLORS.inkPrimary,
    paddingVertical: 0,
  },
  appleRoutePlaceholder: {
    color: LIQUID_COLORS.inkSubtle,
    fontWeight: '500',
  },
  appleSwapBtnCircle: {
    width: 38,
    height: 38,
    borderRadius: 999,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000000',
    shadowOpacity: 0.05,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
    elevation: 1,
  },
  timingPillRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  timingPillBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 36,
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 999,
    backgroundColor: '#FFFFFF',
  },
  timingPillText: {
    fontSize: 13.5,
    fontWeight: '600',
    color: LIQUID_COLORS.inkPrimary,
  },
  emptyHintCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    paddingHorizontal: 18,
    paddingVertical: 20,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#E5E7EB',
  },
  emptyHintText: {
    fontSize: 13.5,
    lineHeight: 20,
    color: LIQUID_COLORS.inkMuted,
    textAlign: 'center',
  },
  recentHeaderLabel: {
    fontSize: 11.5,
    fontWeight: '700',
    letterSpacing: 0.4,
    color: LIQUID_COLORS.inkSubtle,
    paddingHorizontal: 15,
    paddingTop: 14,
    paddingBottom: 6,
  },
  recentRowItem: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    minHeight: 48,
    paddingHorizontal: 15,
    paddingVertical: 12,
  },
  recentRowText: {
    flex: 1,
    fontSize: 14,
    fontWeight: '500',
    color: LIQUID_COLORS.inkPrimary,
  },
  wizardCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 18,
    padding: 16,
    gap: 4,
    borderWidth: 1,
    borderColor: '#E5E7EB',
  },
  wizardStepBadge: {
    fontSize: 12,
    fontWeight: '600',
    color: LIQUID_COLORS.accent,
  },
  wizardDirBtn: {
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 14,
    backgroundColor: LIQUID_COLORS.well,
    borderWidth: 1,
    borderColor: 'transparent',
  },
  wizardDirBtnActive: {
    backgroundColor: '#FFFFFF',
    borderColor: LIQUID_COLORS.accent,
  },
  wizardDirText: {
    fontSize: 14,
    fontWeight: '600',
    color: LIQUID_COLORS.inkSecondary,
  },
  wizardDirTextActive: {
    color: LIQUID_COLORS.accent,
  },
  wizardStopNum: {
    width: 24,
    fontSize: 12,
    fontWeight: '700',
    color: LIQUID_COLORS.inkSubtle,
    fontVariant: ['tabular-nums'],
    textAlign: 'center',
  },
  wtCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 18,
    paddingHorizontal: 14,
    paddingVertical: 16,
    borderWidth: 1,
    borderColor: '#E5E7EB',
  },
  wtRow: {
    flexDirection: 'row',
    gap: 10,
  },
  wtRailCol: {
    width: 20,
    alignItems: 'center',
    position: 'relative',
  },
  wtRailLine: {
    position: 'absolute',
    top: 10,
    bottom: -10,
    width: 2.5,
    backgroundColor: 'rgba(37,99,235,0.28)',
  },
  wtRailLineTop: {
    position: 'absolute',
    top: 0,
    height: 12,
    width: 2.5,
    backgroundColor: 'rgba(37,99,235,0.28)',
  },
  wtDot: {
    marginTop: 5,
    width: 11,
    height: 11,
    borderRadius: 999,
    borderWidth: 2.5,
    backgroundColor: '#FFFFFF',
    zIndex: 2,
  },
  wtDotEnd: {
    marginTop: 5,
    width: 11,
    height: 11,
    borderRadius: 999,
    backgroundColor: '#DC2626',
    zIndex: 2,
  },
  wtContent: {
    flex: 1,
    minWidth: 0,
    paddingBottom: 18,
    gap: 5,
  },
  wtContentBorder: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'rgba(15,23,42,0.08)',
    marginBottom: 14,
  },
  wtMetaRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 7,
  },
  wtClock: {
    fontSize: 15,
    fontWeight: '700',
    color: LIQUID_COLORS.inkPrimary,
    fontVariant: ['tabular-nums'],
  },
  wtOpLogoBox: {
    paddingHorizontal: 5,
    paddingVertical: 2,
    borderRadius: 6,
    backgroundColor: '#FFFFFF',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(15,23,42,0.10)',
  },
  wtLinePill: {
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 8,
  },
  wtLinePillText: {
    fontSize: 12.5,
    fontWeight: '700',
  },
  wtPlatformPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 8,
    backgroundColor: 'rgba(15,23,42,0.05)',
  },
  wtPlatformText: {
    fontSize: 12,
    fontWeight: '600',
    color: LIQUID_COLORS.inkSecondary,
  },
  wtWaitPill: {
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: 999,
    backgroundColor: '#FFFBEB',
    borderWidth: 1,
    borderColor: '#FDE68A',
  },
  wtWaitText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#92400E',
  },
  wtDelayLate: {
    fontSize: 12.5,
    fontWeight: '700',
    color: LIQUID_COLORS.danger,
  },
  wtDelayEarly: {
    fontSize: 12.5,
    fontWeight: '700',
    color: '#6D28D9',
  },
  wtOnTime: {
    fontSize: 12.5,
    fontWeight: '700',
    color: LIQUID_COLORS.success,
  },
  wtWalkDur: {
    fontSize: 13.5,
    fontWeight: '500',
    color: LIQUID_COLORS.inkMuted,
  },
  wtStopTitle: {
    fontSize: 16.5,
    fontWeight: '700',
    color: LIQUID_COLORS.inkPrimary,
    letterSpacing: -0.2,
  },
  wtDesc: {
    fontSize: 13.5,
    lineHeight: 19,
    color: LIQUID_COLORS.inkMuted,
  },
  wtActionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 4,
  },
  wtLiveBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 36,
    paddingHorizontal: 14,
    borderRadius: 999,
    backgroundColor: '#1D4ED8',
  },
  wtLiveBtnText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  wtAlertBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 36,
    paddingHorizontal: 14,
    borderRadius: 999,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: 'rgba(15,23,42,0.12)',
  },
  wtAlertBtnActive: {
    backgroundColor: LIQUID_COLORS.accentSoft,
    borderColor: LIQUID_COLORS.accentBorder,
  },
  wtAlertBtnText: {
    fontSize: 13,
    fontWeight: '600',
    color: LIQUID_COLORS.inkPrimary,
  },
  wizardTitle: {
    fontSize: 18,
    fontWeight: '700',
    color: LIQUID_COLORS.inkPrimary,
    letterSpacing: -0.3,
  },
  wizardSub: {
    fontSize: 13,
    color: LIQUID_COLORS.inkMuted,
    lineHeight: 18,
  },
  wizardAllBtn: {
    marginTop: 8,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 44,
    paddingHorizontal: 14,
    borderRadius: 14,
    backgroundColor: LIQUID_COLORS.accentSoft,
  },
  wizardAllBtnText: {
    fontSize: 13.5,
    fontWeight: '600',
    color: LIQUID_COLORS.accent,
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
    fontFamily: LIQUID_FONT,
    fontSize: 13,
    fontWeight: '600',
    color: LIQUID_COLORS.inkMuted,
    letterSpacing: -0.1,
  },
  appleSortBtn: {
    minHeight: 32,
    justifyContent: 'center',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 8,
    backgroundColor: LIQUID_COLORS.well,
  },
  appleSortText: {
    fontSize: 12.5,
    fontWeight: '600',
    color: LIQUID_COLORS.inkSecondary,
  },
  appleOptionRow: {
    position: 'relative',
    backgroundColor: '#FFFFFF',
    borderRadius: 18,
    padding: 16,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(15, 23, 42, 0.07)',
    shadowColor: '#0F172A',
    shadowOpacity: 0.04,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 2 },
    elevation: 1,
    gap: 9,
  },
  appleOptionRowActive: {
    borderColor: '#1959EE',
    borderWidth: 1.5,
    backgroundColor: '#F8FBFF',
    shadowColor: '#1959EE',
    shadowOpacity: 0.08,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
    elevation: 2,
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
    fontSize: 20,
    fontWeight: '700',
    color: LIQUID_COLORS.inkPrimary,
    letterSpacing: -0.4,
  },
  appleDurationUnit: {
    fontSize: 13,
    fontWeight: '600',
    color: LIQUID_COLORS.inkMuted,
  },
  appleClockRange: {
    fontSize: 13,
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
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(15,23,42,0.08)',
    shadowColor: '#0F172A',
    shadowOpacity: 0.09,
    shadowRadius: 5,
    shadowOffset: { width: 0, height: 2 },
    elevation: Platform.OS === 'android' ? 0 : 2,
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
    minHeight: 44,
    justifyContent: 'center',
    paddingVertical: 10,
    borderRadius: 12,
    backgroundColor: LIQUID_COLORS.well,
    alignItems: 'center',
  },
  pagingBtnText: {
    fontSize: 13,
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
    marginTop: 6,
    minHeight: 44,
    justifyContent: 'center',
    paddingVertical: 10,
    borderRadius: 12,
    backgroundColor: LIQUID_COLORS.well,
    alignItems: 'center',
  },
  detailOpenBtnText: {
    fontSize: 13.5,
    fontWeight: '700',
    color: LIQUID_COLORS.accent,
  },
  detailHeroCard: {
    backgroundColor: LIQUID_COLORS.cardGlass,
    borderRadius: 18,
    padding: 14,
    borderWidth: 1,
    borderColor: LIQUID_COLORS.borderLight,
    gap: 10,
  },
  heroAlertBanner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 11,
    paddingVertical: 9,
  },
  heroAlertTitle: {
    fontSize: 13,
    fontWeight: '700',
  },
  heroAlertBody: {
    fontSize: 12.5,
    fontWeight: '500',
    lineHeight: 17,
  },
  heroActionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  heroPrimaryBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    minHeight: 40,
    borderRadius: 12,
    backgroundColor: '#1D1D1F',
    paddingHorizontal: 12,
  },
  heroPrimaryBtnText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  heroSecondaryBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    minHeight: 40,
    borderRadius: 12,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: LIQUID_COLORS.borderLight,
    paddingHorizontal: 12,
  },
  heroSecondaryBtnText: {
    fontSize: 13,
    fontWeight: '600',
    color: LIQUID_COLORS.inkPrimary,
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
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(15,23,42,0.08)',
    shadowColor: '#0F172A',
    shadowOpacity: 0.09,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 1 },
    elevation: Platform.OS === 'android' ? 0 : 2,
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
    width: 36,
    height: 36,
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
    backgroundColor: 'transparent',
    zIndex: 35,
  },
  compactDateTimeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 6,
  },
  compactDayChip: {
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: LIQUID_COLORS.well,
  },
  compactDayChipActive: {
    backgroundColor: '#1C1C1E',
  },
  compactDayText: {
    fontSize: 12.5,
    fontWeight: '600',
    color: LIQUID_COLORS.inkSecondary,
  },
  compactDayTextActive: {
    color: '#FFFFFF',
  },
  compactTimeBox: {
    borderRadius: 10,
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 10,
    paddingVertical: 5,
    minWidth: 74,
  },
  compactTimeInput: {
    fontSize: 14,
    fontWeight: '700',
    color: LIQUID_COLORS.inkPrimary,
    textAlign: 'center',
    fontVariant: ['tabular-nums'],
    paddingVertical: 0,
  },
  wtCompactSummary: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 14,
    gap: 8,
    borderWidth: 1,
    borderColor: '#E5E7EB',
  },
  wtSummaryRoute: {
    fontSize: 14.5,
    fontWeight: '700',
    color: LIQUID_COLORS.inkPrimary,
  },
  wtSummaryMeta: {
    fontSize: 12,
    color: LIQUID_COLORS.inkMuted,
    marginTop: 2,
    fontVariant: ['tabular-nums'],
  },
  wtSummaryDur: {
    fontSize: 18,
    fontWeight: '700',
    color: LIQUID_COLORS.inkPrimary,
    fontVariant: ['tabular-nums'],
  },
  wtIconDot: {
    marginTop: 3,
    width: 24,
    height: 24,
    borderRadius: 999,
    borderWidth: 2,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 2,
  },
  wtLiveNote: {
    fontSize: 12,
    fontWeight: '600',
    color: LIQUID_COLORS.accent,
  },
  wtStopsToggleBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    alignSelf: 'flex-start',
    paddingHorizontal: 6,
    paddingVertical: 4,
    marginTop: 2,
  },
  wtStopsToggleText: {
    fontSize: 12,
    fontWeight: '600',
    color: LIQUID_COLORS.accent,
  },
  wtStopsList: {
    marginTop: 4,
    paddingLeft: 8,
    borderLeftWidth: 2,
    borderLeftColor: 'rgba(60, 60, 67, 0.14)',
    gap: 5,
  },
  wtSubStopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  wtSubStopAlight: {
    paddingVertical: 3,
    borderRadius: 6,
    backgroundColor: '#F8FAFC',
    paddingHorizontal: 6,
  },
  wtSubStopTime: {
    width: 40,
    fontSize: 11.5,
    fontWeight: '600',
    color: LIQUID_COLORS.inkMuted,
    fontVariant: ['tabular-nums'],
  },
  wtSubStopName: {
    flex: 1,
    fontSize: 12.5,
    color: LIQUID_COLORS.inkSecondary,
  },
  wtSubStopPlat: {
    fontSize: 11.5,
    fontWeight: '500',
    color: LIQUID_COLORS.inkMuted,
  },
  wtAfterSection: {
    marginTop: 4,
    paddingTop: 6,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: 'rgba(60, 60, 67, 0.10)',
    gap: 4,
  },
  wtAfterHeader: {
    fontSize: 11.5,
    fontWeight: '600',
    color: LIQUID_COLORS.inkSubtle,
  },
  fullPageHeader: {
    paddingHorizontal: 16,
    paddingBottom: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'rgba(60, 60, 67, 0.10)',
    backgroundColor: 'rgba(255, 255, 255, 0.86)',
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
  webWalkChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    paddingHorizontal: 4,
    paddingVertical: 1,
  },
  webWalkChipText: {
    fontSize: 11.5,
    fontWeight: '600',
    color: LIQUID_COLORS.inkMuted,
    fontVariant: ['tabular-nums'],
  },
  webModeWell: {
    flexDirection: 'row',
    backgroundColor: LIQUID_COLORS.well,
    borderRadius: 999,
    padding: 3,
    gap: 2,
  },
  webModeSegBtn: {
    flex: 1,
    paddingVertical: 6,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  privateDividerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingTop: 6,
    paddingHorizontal: 4,
  },
  privateDividerLabel: {
    fontSize: 11.5,
    fontWeight: '600',
    color: LIQUID_COLORS.inkMuted,
  },
  privateDividerLine: {
    flex: 1,
    height: StyleSheet.hairlineWidth,
    backgroundColor: 'rgba(15,23,42,0.10)',
  },
  recommendedBar: {
    position: 'absolute',
    left: 0,
    top: 14,
    bottom: 14,
    width: 3,
    borderTopRightRadius: 4,
    borderBottomRightRadius: 4,
    backgroundColor: '#1959EE',
  },
  optionKickerLeft: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  optionKickerText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#64748B',
  },
  optionConsigliato: {
    fontSize: 12,
    fontWeight: '600',
    color: '#1959EE',
  },
  liveInlineWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  liveDotTiny: {
    width: 6,
    height: 6,
    borderRadius: 999,
    backgroundColor: '#2D7A56',
  },
  liveInlineText: {
    fontSize: 11.5,
    fontWeight: '600',
    color: '#2D7A56',
    fontVariant: ['tabular-nums'],
  },
  optionMiddleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    marginTop: 2,
  },
  chainSep: {
    fontSize: 12,
    color: LIQUID_COLORS.inkSubtle,
    fontWeight: '600',
  },
  optionFooterRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    marginTop: 2,
  },
  optionFooterText: {
    flex: 1,
    fontSize: 12,
    color: LIQUID_COLORS.inkMuted,
  },
  optionFooterRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  optionPriceText: {
    fontSize: 12,
    fontWeight: '600',
    color: LIQUID_COLORS.inkPrimary,
    fontVariant: ['tabular-nums'],
  },
  webSearchBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: LIQUID_COLORS.well,
    borderRadius: 12,
    paddingHorizontal: 13,
    height: 42,
  },
  webWellSegItem: {
    flex: 1,
    paddingVertical: 6,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  webWellSegText: {
    fontSize: 12,
    fontWeight: '500',
    color: LIQUID_COLORS.inkMuted,
  },
  webWellSegTextActive: {
    fontWeight: '600',
    color: LIQUID_COLORS.inkPrimary,
  },
  webDirWell: {
    backgroundColor: LIQUID_COLORS.well,
    borderRadius: 14,
    padding: 3,
    gap: 3,
  },
  webDirItem: {
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  webGroupCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: '#E5E7EB',
  },
  webGroupRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    minHeight: 52,
    paddingHorizontal: 15,
    paddingVertical: 13,
  },
  webGroupRowBorder: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'rgba(15,23,42,0.07)',
  },
  webRowTitle: {
    fontSize: 13.5,
    fontWeight: '500',
    color: LIQUID_COLORS.inkPrimary,
  },
  webRowSub: {
    fontSize: 12,
    color: LIQUID_COLORS.inkMuted,
    marginTop: 1,
  },
  webEmptyCard: {
    backgroundColor: 'rgba(255,255,255,0.82)',
    borderRadius: 18,
    borderWidth: 1,
    borderColor: 'rgba(15,23,42,0.07)',
    padding: 18,
    alignItems: 'center',
    gap: 10,
  },
  webTripGroupRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 11,
  },
  webTripGroupRowLive: {
    backgroundColor: 'rgba(240,253,244,0.65)',
  },
  webTripGroupRowCancelled: {
    backgroundColor: 'rgba(254,242,242,0.7)',
    opacity: 0.72,
  },
  compactWell: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: LIQUID_COLORS.well,
    borderRadius: 12,
    padding: 2.5,
    gap: 2,
  },
  compactWellSeg: {
    minHeight: 34,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 9.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  compactWellSegLg: {
    minHeight: 36,
    paddingHorizontal: 13,
    paddingVertical: 6,
    borderRadius: 9.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  compactWellText: {
    fontSize: 12,
    fontWeight: '500',
    color: LIQUID_COLORS.inkMuted,
  },
  compactWellTextActive: {
    fontWeight: '600',
    color: LIQUID_COLORS.inkPrimary,
  },
  expandRadiusBtn: {
    minHeight: 40,
    justifyContent: 'center',
    backgroundColor: LIQUID_COLORS.accent,
    borderRadius: 999,
    paddingHorizontal: 18,
    paddingVertical: 8,
  },
  expandRadiusBtnText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#FFFFFF',
  },
  webStopGroupCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 18,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: '#E5E7EB',
  },
  webStopHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    paddingHorizontal: 15,
    paddingVertical: 14,
  },
  webStopMainTap: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 11,
  },
  webStopIconBox: {
    width: 34,
    height: 34,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  webStopIconMini: {
    width: 28,
    height: 28,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
  },
  webStopTitle: {
    fontSize: 15,
    fontWeight: '600',
    color: LIQUID_COLORS.inkPrimary,
  },
  webStopMeta: {
    fontSize: 12.5,
    color: LIQUID_COLORS.inkMuted,
    marginTop: 2,
    fontVariant: ['tabular-nums'],
  },
  webNavCircleBtn: {
    width: 38,
    height: 38,
    borderRadius: 999,
    backgroundColor: 'rgba(15,23,42,0.06)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  webStopArrivalsList: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: 'rgba(15,23,42,0.06)',
  },
  webStopArrivalRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    minHeight: 44,
    paddingHorizontal: 15,
    paddingVertical: 11,
  },
  webArrivalLeft: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
  },
  webArrivalBadge: {
    minWidth: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    borderRadius: 7,
    paddingHorizontal: 6,
    paddingVertical: 3.5,
  },
  webArrivalBadgeText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  webArrivalDest: {
    flex: 1,
    fontSize: 12.5,
    color: LIQUID_COLORS.inkSecondary,
  },
  webArrivalRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  webArrivalEta: {
    fontSize: 13,
    fontWeight: '600',
    color: LIQUID_COLORS.inkPrimary,
    fontVariant: ['tabular-nums'],
  },
  webServiceCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 18,
    padding: 16,
    borderWidth: 1,
    borderColor: '#E5E7EB',
  },
  webServiceRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
  },
  webServiceIconBox: {
    width: 36,
    height: 36,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  webServiceKind: {
    fontSize: 11.5,
    fontWeight: '500',
    color: LIQUID_COLORS.inkMuted,
  },
  webServiceGreenStat: {
    fontSize: 13.5,
    fontWeight: '700',
    color: '#15803D',
    fontVariant: ['tabular-nums'],
  },
  webServiceOrangeStat: {
    fontSize: 13.5,
    fontWeight: '700',
    color: '#EA580C',
    fontVariant: ['tabular-nums'],
  },
  webServiceActions: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 8,
    marginTop: 10,
  },
  webDetailsPill: {
    borderRadius: 999,
    borderWidth: 1,
    borderColor: 'rgba(15,23,42,0.08)',
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 12,
    paddingVertical: 5,
  },
  webDetailsPillText: {
    fontSize: 12,
    fontWeight: '500',
    color: LIQUID_COLORS.inkPrimary,
  },
  webGoCircleBtn: {
    width: 34,
    height: 34,
    borderRadius: 999,
    backgroundColor: LIQUID_COLORS.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
