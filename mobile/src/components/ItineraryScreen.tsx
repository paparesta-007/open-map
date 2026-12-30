import React, { type ComponentRef, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  BackHandler,
  Image,
  Keyboard,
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
  ArrowRight,
  ArrowUpDown,
  Bike,
  Briefcase,
  Bus,
  Car,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Clock,
  Footprints,
  Home,
  LocateFixed,
  Map as MapIcon,
  MapPin,
  Share2,
  TramFront,
  X,
} from 'lucide-react-native';
import {
  formatClockTime,
  isDuplicateStationPlace,
  resolveOperatorLogo,
  resolveTripLegVisual,
  scoreUnifiedSearchCandidate,
  type DepartureReminder,
  type ParkingRecord,
  type PlaceSearchResult,
  type RecentTripRecord,
  type TripLeg,
  type TripModeFilter,
  type TripOption,
  type TripPlanResponse,
  type TripPlannerPoint,
} from '@livetracking/shared';
import { apiClient } from '../api';
import { getBundledOperatorIcon } from '../assets/operatorIcons';
import { LIQUID_FONT } from '../theme/liquidGlass';
import { usePlatformTheme, type AppPalette } from '../theme/PlatformThemeContext';
import { planTripLocally } from '../utils/localTripPlanner';

function buildItineraryTheme(isAndroid: boolean, palette: AppPalette) {
  if (palette.isDark) {
    return {
      bg: palette.bg,
      surface: palette.surface,
      surfaceSoft: palette.surfaceAlt,
      border: palette.border,
      text: palette.text,
      textMuted: palette.textMuted,
      accent: palette.accent,
      accentFg: palette.accentFg,
      accentSoft: palette.accentSoft,
      accentSoftFg: palette.accentSoftFg,
      cardRadius: isAndroid ? 24 : 18,
      highlightRing: palette.accent,
      skeletonBar: palette.surfaceAlt,
      rose: '#FB7185',
      roseSoft: 'rgba(251, 113, 133, 0.2)',
      softGreen: '#34D399',
      softRed: '#F87171',
      softAmber: '#FBBF24',
      warnBg: 'rgba(217, 119, 6, 0.22)',
      lateBg: 'rgba(248, 113, 113, 0.2)',
      dottedLine: 'rgba(255, 255, 255, 0.22)',
    };
  }
  return isAndroid
    ? {
        bg: palette.bg,
        surface: palette.surface,
        surfaceSoft: palette.surfaceAlt,
        border: palette.border,
        text: palette.text,
        textMuted: palette.textMuted,
        accent: palette.accent,
        accentFg: palette.accentFg,
        accentSoft: palette.accentSoft,
        accentSoftFg: palette.accentSoftFg,
        cardRadius: 24,
        highlightRing: palette.accent,
        skeletonBar: palette.well,
        rose: '#E11D48',
        roseSoft: 'rgba(225, 29, 72, 0.14)',
        softGreen: palette.success,
        softRed: palette.danger,
        softAmber: '#B45309',
        warnBg: '#FCE8D5',
        lateBg: palette.dangerBg,
        dottedLine: palette.sep,
      }
    : {
        bg: palette.bg,
        surface: palette.surface,
        surfaceSoft: '#E9ECEF',
        border: palette.border,
        text: '#111827',
        textMuted: '#6B7280',
        accent: palette.accent,
        accentFg: palette.accentFg,
        accentSoft: palette.accentSoft,
        accentSoftFg: palette.accentSoftFg,
        cardRadius: 18,
        highlightRing: palette.accent,
        skeletonBar: '#E5E7EB',
        rose: '#F43F5E',
        roseSoft: 'rgba(244, 63, 94, 0.15)',
        softGreen: '#1F7A4C',
        softRed: '#C93B3B',
        softAmber: '#B76E14',
        warnBg: '#FFF3E0',
        lateBg: '#FDECEC',
        dottedLine: '#D1D5DB',
      };
}

type ItineraryTheme = ReturnType<typeof buildItineraryTheme>;

const MODE_FILTERS: { id: TripModeFilter; label: string }[] = [
  { id: 'all', label: 'Tutti' },
  { id: 'transit', label: 'Mezzi' },
  { id: 'train', label: 'Treni' },
  { id: 'car', label: 'Auto' },
  { id: 'bike', label: 'Bici' },
  { id: 'walk', label: 'A piedi' },
];

const QUICK_ROUTES: { from: TripPlannerPoint; to: TripPlannerPoint; label: string }[] = [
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
];

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatHm(d: Date): string {
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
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

function formatDurationHuman(sec: number): string {
  const totalMin = Math.max(1, Math.round(sec / 60));
  if (totalMin < 60) return `${totalMin} min`;
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

function formatPrice(eur?: number): string | null {
  if (eur === undefined || eur === null) return null;
  if (eur === 0) return 'Gratis';
  return `~${eur.toFixed(eur >= 10 ? 0 : 1).replace('.', ',')} €`;
}

function resolveCategorySummary(opt: TripOption): string {
  const transfersText =
    opt.transfers === 0
      ? 'Diretto · Nessun cambio'
      : opt.transfers === 1
        ? '1 cambio'
        : `${opt.transfers} cambi`;

  if (opt.modeSummary === 'walk') return 'A piedi';
  if (opt.modeSummary === 'bike') return 'In bici';
  if (opt.modeSummary === 'car') return 'In auto';
  if (opt.modeSummary === 'car_park') return `Auto + Mezzi · ${transfersText}`;
  if (opt.modeSummary === 'flight') return `Aereo · ${transfersText}`;
  const transitLegs = opt.legs.filter((l) => l.mode === 'transit');
  if (transitLegs.length > 0 && transitLegs.every((l) => l.vehicleType === 'train')) {
    return opt.transfers === 0 ? `Treno · ${transfersText}` : `Treno · ${transfersText}`;
  }
  return opt.transfers === 0 ? transfersText : `Mezzi pubblici · ${transfersText}`;
}

function sortOptionsByDeparture(opts: TripOption[]): TripOption[] {
  return [...opts].sort((a, b) => {
    const aInstant = a.modeBucket === 'instant' ? 1 : 0;
    const bInstant = b.modeBucket === 'instant' ? 1 : 0;
    if (aInstant !== bInstant) return aInstant - bInstant;
    return (
      (a.departureMs ?? Number.MAX_SAFE_INTEGER) - (b.departureMs ?? Number.MAX_SAFE_INTEGER) ||
      (a.arrivalMs ?? Number.MAX_SAFE_INTEGER) - (b.arrivalMs ?? Number.MAX_SAFE_INTEGER) ||
      a.totalDurationSec - b.totalDurationSec
    );
  });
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
  return sortOptionsByDeparture(out);
}

function renderPrivateModeIcon(mode: TripLeg['mode'], color: string, size = 13) {
  if (mode === 'car') return <Car size={size} color={color} />;
  if (mode === 'bike') return <Bike size={size} color={color} />;
  return <Footprints size={size} color={color} />;
}

function privateModeLabel(leg: TripLeg): string {
  const dur = formatDurationHuman(leg.durationSec);
  if (leg.mode === 'car') return `In auto · ${dur}`;
  if (leg.mode === 'bike') return `In bici · ${dur}`;
  return `A piedi · ${dur}`;
}

function getLiveDelayMin(opt: TripOption): number {
  const sec = opt.legs.reduce(
    (max, l) => (typeof l.delaySec === 'number' && Math.abs(l.delaySec) > Math.abs(max) ? l.delaySec : max),
    0,
  );
  return Math.round(sec / 60);
}

const STATION_NAME_RE =
  /\b(stazione|porta nuova|porta susa|centrale|termini|garibaldi|lingotto|smn|bovisa|tiburtina|ostien[sz]e|cadorna|brignole|principe)\b/i;
const METRO_NAME_RE = /\b(metro|metropolitana|m[1-5])\b/i;

function renderSuggestionIcon(s: PlaceSearchResult, fallbackColor: string) {
  const nameLower = `${s.name} ${s.subtitle || ''}`.toLowerCase();
  const isMetro = s.vehicleType === 'metro' || METRO_NAME_RE.test(nameLower);
  const isBusOrTram = s.vehicleType === 'bus' || s.vehicleType === 'tram';
  const isTrain =
    !isMetro &&
    !isBusOrTram &&
    (s.vehicleType === 'train' ||
      (s.kind === 'station' && !/fermata tpl|bus|tram/.test(nameLower)) ||
      STATION_NAME_RE.test(nameLower));

  if (isMetro) {
    const metroIcon = getBundledOperatorIcon('metro_it');
    if (metroIcon) {
      return <Image source={metroIcon} style={{ width: 18, height: 18 }} resizeMode="contain" />;
    }
  }

  // Match web /itinerario: use real operator logo (e.g. GTT, ATAC, ATM, Trenitalia) when available
  const logo = resolveOperatorLogo({
    vehicleType: s.vehicleType,
    feedId: s.feedId,
    operator: s.name,
  });
  if (logo?.key && (s.stopId || isTrain || s.vehicleType === 'bus' || s.vehicleType === 'tram')) {
    const opIcon = getBundledOperatorIcon(logo.key);
    if (opIcon) {
      return <Image source={opIcon} style={{ width: 20, height: 14 }} resizeMode="contain" />;
    }
  }

  if (isTrain) {
    const trainIcon = getBundledOperatorIcon('trenitalia');
    if (trainIcon) {
      return <Image source={trainIcon} style={{ width: 20, height: 14 }} resizeMode="contain" />;
    }
  }
  if (s.vehicleType === 'tram') return <TramFront size={15} color={fallbackColor} />;
  if (s.vehicleType === 'bus' || s.stopId) return <Bus size={15} color={fallbackColor} />;
  return <MapPin size={15} color={fallbackColor} />;
}

interface ItineraryScreenProps {
  visible: boolean;
  topInset: number;
  bottomInset: number;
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
  onToggleReminder?: (rem: DepartureReminder) => void;
  onRequestMapPick?: (target: 'from' | 'to') => void;
  onSelectParking?: (p: ParkingRecord) => void;
  onShowOptionOnMap?: (opt: TripOption) => void;
  onChangeFrom: (pt: TripPlannerPoint | null) => void;
  onChangeTo: (pt: TripPlannerPoint | null) => void;
  onSelectedOptionChange: (opt: TripOption | null) => void;
  onRequestCurrentLocation: () => Promise<TripPlannerPoint | null>;
  onSelectVehicleById: (vehicleId: string) => void;
  onClose: () => void;
}

export const ItineraryScreen = React.memo(function ItineraryScreen({
  visible,
  topInset,
  bottomInset,
  from,
  to,
  viewportCenter,
  homePlace,
  workPlace,
  recentTrips = [],
  onPushRecentTrip,
  onRequestMapPick,
  onShowOptionOnMap,
  onChangeFrom,
  onChangeTo,
  onSelectedOptionChange,
  onRequestCurrentLocation,
  onSelectVehicleById,
  onClose,
}: ItineraryScreenProps) {
  const { isAndroid: IS_ANDROID, palette } = usePlatformTheme();
  const T = useMemo(() => buildItineraryTheme(IS_ANDROID, palette), [IS_ANDROID, palette]);
  const styles = useMemo(() => createStyles(T, IS_ANDROID), [T, IS_ANDROID]);
  const [fromText, setFromText] = useState(from?.name || '');
  const [toText, setToText] = useState(to?.name || '');
  const [activeField, setActiveField] = useState<'from' | 'to' | null>(null);
  const [suggestions, setSuggestions] = useState<PlaceSearchResult[]>([]);
  const [searching, setSearching] = useState(false);

  const [dayOffset, setDayOffset] = useState(0);
  const [timeInput, setTimeInput] = useState(() => formatHm(new Date()));
  const [hasCustomTime, setHasCustomTime] = useState(false);
  const [showTimeEditor, setShowTimeEditor] = useState(false);
  const [mode, setMode] = useState<TripModeFilter>('all');

  const [planData, setPlanData] = useState<TripPlanResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState<'earlier' | 'later' | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [detailOpen, setDetailOpen] = useState(false);
  const [expandedStopsMap, setExpandedStopsMap] = useState<Record<number, boolean>>({});
  const [skeletonOpacity] = useState(() => new Animated.Value(0.5));

  const searchAbortRef = useRef<AbortController | null>(null);
  const planAbortRef = useRef<AbortController | null>(null);
  const moreAbortRef = useRef<AbortController | null>(null);
  const activeRouteKeyRef = useRef<string>('');
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      searchAbortRef.current?.abort();
      planAbortRef.current?.abort();
      moreAbortRef.current?.abort();
    };
  }, []);
  const planScrollRef = useRef<ComponentRef<typeof ScrollView> | null>(null);
  const detailScrollRef = useRef<ComponentRef<typeof ScrollView> | null>(null);
  const fromInputRef = useRef<ComponentRef<typeof TextInput> | null>(null);
  const toInputRef = useRef<ComponentRef<typeof TextInput> | null>(null);

  useEffect(() => {
    if (from?.name) setFromText(from.name);
  }, [from?.name]);

  useEffect(() => {
    if (to?.name) setToText(to.name);
  }, [to?.name]);

  useEffect(() => {
    if (!visible || Platform.OS !== 'android') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (detailOpen) {
        setDetailOpen(false);
        return true;
      }
      if (activeField) {
        setActiveField(null);
        Keyboard.dismiss();
        return true;
      }
      if (showTimeEditor) {
        setShowTimeEditor(false);
        return true;
      }
      if (onClose) {
        onClose();
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [visible, detailOpen, activeField, showTimeEditor, onClose]);

  useEffect(() => {
    setDetailOpen(false);
  }, [visible, from, to]);

  useEffect(() => {
    if (visible && !from && Boolean(to)) {
      const t = setTimeout(() => {
        setActiveField('from');
        fromInputRef.current?.focus();
      }, 120);
      return () => clearTimeout(t);
    }
  }, [visible, from, to]);

  useEffect(() => {
    if (!loading) {
      skeletonOpacity.setValue(1);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(skeletonOpacity, {
          toValue: 1,
          duration: 650,
          useNativeDriver: true,
        }),
        Animated.timing(skeletonOpacity, {
          toValue: 0.45,
          duration: 650,
          useNativeDriver: true,
        }),
      ]),
    );
    loop.start();
    return () => {
      loop.stop();
    };
  }, [loading, skeletonOpacity]);

  // Autocomplete search
  useEffect(() => {
    if (!activeField) {
      setSuggestions([]);
      setSearching(false);
      return;
    }
    const q = (activeField === 'from' ? fromText : toText).trim();
    if (q.length < 2) {
      setSuggestions([]);
      setSearching(false);
      return;
    }

    const timer = setTimeout(() => {
      searchAbortRef.current?.abort();
      const ac = new AbortController();
      searchAbortRef.current = ac;
      setSearching(true);
      apiClient
        .searchUnified(q, { lat: viewportCenter.lat, lon: viewportCenter.lon, limit: 7 }, ac.signal)
        .then((res) => {
          if (ac.signal.aborted) return;
          const rawStops = res.stops ?? [];
          const scored: Array<{ item: PlaceSearchResult; score: number }> = [];
          rawStops.forEach((s, idx) => {
            const isMetro = s.vehicleType === 'metro';
            const isTrain = s.vehicleType === 'train';
            const modeLabel = isMetro
              ? 'Stazione Metro'
              : isTrain
                ? 'Stazione ferroviaria'
                : s.vehicleType === 'tram'
                  ? 'Tram'
                  : 'Fermata';
            const subtitle =
              [s.city, s.operator, s.stopCode ? `#${s.stopCode}` : undefined]
                .filter(Boolean)
                .join(' · ') || modeLabel;
            scored.push({
              item: {
                id: `stop:${s.stopId}`,
                name: s.stopName,
                subtitle,
                kind: 'station' as const,
                lat: s.lat,
                lon: s.lon,
                feedId: s.feedId,
                stopId: s.stopId,
                stopCode: s.stopCode,
                vehicleType: isMetro ? ('metro' as const) : s.vehicleType,
              },
              score: scoreUnifiedSearchCandidate(q, {
                kind: 'stop',
                name: s.stopName,
                subtitle,
                vehicleType: s.vehicleType,
                originalIndex: idx,
              }),
            });
          });
          (res.places ?? []).forEach((p, idx) => {
            if (isDuplicateStationPlace(p, rawStops)) return;
            scored.push({
              item: p,
              score: scoreUnifiedSearchCandidate(q, {
                kind: 'place',
                name: p.name,
                subtitle: p.subtitle,
                placeKind: p.kind,
                originalIndex: idx,
              }),
            });
          });
          scored.sort((a, b) => b.score - a.score);
          setSuggestions(scored.slice(0, 8).map((entry) => entry.item));
        })
        .catch(() => {})
        .finally(() => {
          if (!ac.signal.aborted) setSearching(false);
        });
    }, 220);

    return () => {
      clearTimeout(timer);
      searchAbortRef.current?.abort();
    };
  }, [activeField, fromText, toText, viewportCenter.lat, viewportCenter.lon]);

  const runPlan = useCallback(
    async (
      f: TripPlannerPoint,
      t: TripPlannerPoint,
      nextMode: TripModeFilter,
      departureMs?: number,
    ) => {
      planAbortRef.current?.abort();
      const ac = new AbortController();
      planAbortRef.current = ac;
      setLoading(true);
      setErrorMsg(null);
      setExpandedStopsMap({});
      setSelectedIdx(0);

      try {
        const res = await apiClient.planTrip(
          {
            fromLat: f.lat,
            fromLon: f.lon,
            fromName: f.name,
            toLat: t.lat,
            toLon: t.lon,
            toName: t.name,
            departureMs,
            mode: nextMode,
          },
          ac.signal,
        );
        if (ac.signal.aborted) return;
        const sortedOptions = sortOptionsByDeparture(res.options);
        const sortedRes: TripPlanResponse = { ...res, options: sortedOptions };
        setPlanData(sortedRes);
        setSelectedIdx(0);
        onSelectedOptionChange(sortedOptions[0] ?? null);
        if (sortedOptions.length > 0) {
          onPushRecentTrip?.(f, t);
        }
      } catch {
        if (ac.signal.aborted) return;
        try {
          const fallback = await planTripLocally({
            from: f,
            to: t,
            mode: nextMode,
            sort: 'recommended',
            signal: ac.signal,
          });
          if (ac.signal.aborted) return;
          const sortedFallback = sortOptionsByDeparture(fallback.options);
          setPlanData({ ...fallback, options: sortedFallback });
          setSelectedIdx(0);
          onSelectedOptionChange(sortedFallback[0] ?? null);
        } catch {
          if (!ac.signal.aborted) {
            setErrorMsg('Impossibile calcolare il percorso in questo momento.');
            setPlanData(null);
          }
        }
      } finally {
        if (!ac.signal.aborted) setLoading(false);
      }
    },
    [onPushRecentTrip, onSelectedOptionChange],
  );

  // Auto-plan when both endpoints exist & screen becomes visible
  useEffect(() => {
    if (!visible) return;
    moreAbortRef.current?.abort();
    if (!from || !to) {
      activeRouteKeyRef.current = '';
      setPlanData(null);
      onSelectedOptionChange(null);
      return;
    }
    activeRouteKeyRef.current = `${from.lat.toFixed(4)},${from.lon.toFixed(4)}->${to.lat.toFixed(4)},${to.lon.toFixed(4)}:${mode}`;
    const targetMs =
      dayOffset === 0 && !hasCustomTime ? undefined : buildTargetMs(dayOffset, timeInput);
    void runPlan(from, to, mode, targetMs);
  }, [visible, from, to, mode, dayOffset, hasCustomTime, runPlan]); // eslint-disable-line react-hooks/exhaustive-deps

  const loadAdjacentWindow = useCallback(
    async (dir: 'earlier' | 'later') => {
      if (!from || !to || !planData) return;
      const routeKey = `${from.lat.toFixed(4)},${from.lon.toFixed(4)}->${to.lat.toFixed(4)},${to.lon.toFixed(4)}:${mode}`;
      const transitOptions = planData.options.filter((o) => o.modeBucket !== 'instant');
      const pool = transitOptions.length > 0 ? transitOptions : planData.options;
      const fallbackMs =
        dayOffset === 0 && !hasCustomTime ? Date.now() : buildTargetMs(dayOffset, timeInput);
      const times = pool
        .map((o) => o.departureMs)
        .filter((ms): ms is number => typeof ms === 'number' && Number.isFinite(ms));
      const baseMs =
        dir === 'earlier'
          ? (times.length > 0 ? Math.min(...times) : fallbackMs) - 45 * 60_000
          : (times.length > 0 ? Math.max(...times) : fallbackMs) + 20 * 60_000;

      moreAbortRef.current?.abort();
      const ac = new AbortController();
      moreAbortRef.current = ac;
      setLoadingMore(dir);
      try {
        const res = await apiClient.planTrip(
          {
            fromLat: from.lat,
            fromLon: from.lon,
            fromName: from.name,
            toLat: to.lat,
            toLon: to.lon,
            toName: to.name,
            departureMs: baseMs,
            mode,
          },
          ac.signal,
        );
        if (ac.signal.aborted || activeRouteKeyRef.current !== routeKey || !mountedRef.current) {
          return;
        }
        setPlanData((prev) =>
          prev
            ? { ...prev, options: mergeTripOptions(prev.options, res.options) }
            : res,
        );
      } catch {
        // silent fail
      } finally {
        if (!ac.signal.aborted && mountedRef.current) setLoadingMore(null);
      }
    },
    [dayOffset, from, hasCustomTime, mode, planData, timeInput, to],
  );

  const pickSuggestion = useCallback(
    (field: 'from' | 'to', place: PlaceSearchResult) => {
      const pt: TripPlannerPoint = {
        lat: place.lat,
        lon: place.lon,
        name: place.name,
        stopId: place.stopId,
        feedId: place.feedId,
      };
      setSuggestions([]);
      if (field === 'from') {
        setFromText(place.name);
        onChangeFrom(pt);
        if (!to) {
          setActiveField('to');
          requestAnimationFrame(() => {
            toInputRef.current?.focus();
          });
        } else {
          setActiveField(null);
          Keyboard.dismiss();
        }
      } else {
        setToText(place.name);
        onChangeTo(pt);
        setActiveField(null);
        Keyboard.dismiss();
      }
    },
    [onChangeFrom, onChangeTo, to],
  );

  const handleSwap = useCallback(() => {
    const prevFrom = from;
    const prevTo = to;
    onChangeFrom(prevTo);
    onChangeTo(prevFrom);
    setFromText(prevTo?.name || '');
    setToText(prevFrom?.name || '');
  }, [from, onChangeFrom, onChangeTo, to]);

  const handleGeolocate = useCallback(async () => {
    const pt = await onRequestCurrentLocation();
    if (pt && mountedRef.current) {
      setFromText(pt.name || 'Posizione attuale');
      onChangeFrom(pt);
      setActiveField(null);
    }
  }, [onChangeFrom, onRequestCurrentLocation]);

  const handleShare = useCallback(() => {
    if (!from || !to) return;
    const opt = planData?.options[selectedIdx];
    const summary = opt
      ? `${from.name} → ${to.name} (${formatDurationHuman(opt.totalDurationSec)}, ${formatClockTime(opt.departureMs)}–${formatClockTime(opt.arrivalMs)})`
      : `${from.name} → ${to.name}`;
    void Share.share({ message: summary }).catch(() => {});
  }, [from, planData?.options, selectedIdx, to]);

  const options = planData?.options ?? [];
  const safeIdx = Math.min(selectedIdx, Math.max(0, options.length - 1));
  const selected = options[safeIdx] ?? null;
  const bottomPad = Math.max(114, bottomInset + 96);
  const dayLabel = dayOffset === 0 ? 'Oggi' : dayOffset === 1 ? 'Domani' : `+${dayOffset}g`;

  const openDetailForOption = useCallback(
    (opt: TripOption, idx: number) => {
      setSelectedIdx(idx);
      setExpandedStopsMap({});
      onSelectedOptionChange(opt);
      setDetailOpen(true);
      requestAnimationFrame(() => {
        detailScrollRef.current?.scrollTo({ y: 0, animated: false });
      });
    },
    [onSelectedOptionChange],
  );

  // =========================================================================
  // VIEW 2: DETTAGLIO PERCORSO
  // =========================================================================
  if (detailOpen && selected) {
    const originTitle = planData?.from.name || from?.name || selected.legs[0]?.fromName || 'Partenza';
    const destTitle =
      planData?.to.name ||
      to?.name ||
      selected.legs[selected.legs.length - 1]?.toName ||
      'Destinazione';
    const selectedPrice = formatPrice(selected.estimatedCostEur);
    const lastLeg = selected.legs[selected.legs.length - 1];
    const endsWithTransit = lastLeg?.mode === 'transit';

    return (
      <View style={[styles.root, { paddingTop: Math.max(12, topInset + 6) }]}>
        <ScrollView
          ref={detailScrollRef}
          style={styles.scroll}
          contentContainerStyle={[styles.scrollContent, { paddingBottom: bottomPad }]}
          showsVerticalScrollIndicator={false}
        >
          {/* Topbar */}
          <View style={styles.detailTopbar}>
            <Pressable
              onPress={() => setDetailOpen(false)}
              style={({ pressed }) => [styles.backBtn, pressed && { opacity: 0.72 }]}
              accessibilityRole="button"
              accessibilityLabel="Torna ai percorsi"
            >
              <View style={styles.backCircle}>
                <ChevronLeft size={19} color={T.text} />
              </View>
              <Text style={styles.backLabel}>Percorsi</Text>
            </Pressable>

            {onShowOptionOnMap && (
              <Pressable
                onPress={() => onShowOptionOnMap(selected)}
                style={({ pressed }) => [styles.mapPillBtn, pressed && { opacity: 0.8 }]}
                accessibilityRole="button"
                accessibilityLabel="Mostra percorso su mappa"
              >
                <MapIcon size={15} color={T.accentSoftFg} />
                <Text style={styles.mapPillText}>Mappa</Text>
              </Pressable>
            )}
          </View>

          {/* Compact Recap Card */}
          <View style={styles.card}>
            <Text style={styles.recapTitle}>
              {originTitle} <Text style={styles.recapArrow}>→</Text> {destTitle}
            </Text>
            <View style={styles.recapMetaRow}>
              <View style={styles.durationPillAccent}>
                <Text style={styles.durationPillAccentText}>
                  {formatDurationHuman(selected.totalDurationSec)}
                </Text>
              </View>
              <Text style={styles.recapMetaText}>
                Arrivo {formatClockTime(selected.arrivalMs)}
              </Text>
              {selectedPrice ? (
                <>
                  <Text style={styles.recapDot}>·</Text>
                  <Text style={styles.recapMetaText}>{selectedPrice}</Text>
                </>
              ) : null}
            </View>
          </View>

          {/* Extended Vertical Itinerary Card (3-col grid, zero duplicated stops) */}
          <View style={[styles.card, styles.itineraryCard]}>
            {/* Origin Node */}
            <View style={styles.nodeRow}>
              <Text style={styles.nodeClock}>
                {formatClockTime(selected.departureMs) || ''}
              </Text>
              <View style={styles.trackCell}>
                <View style={styles.originDot} />
              </View>
              <Text style={styles.nodeTitle}>{selected.legs[0]?.fromName || originTitle}</Text>
            </View>

            {/* Legs */}
            {selected.legs.map((leg, lIdx) => {
              const isLastLeg = lIdx === selected.legs.length - 1;
              const nextLeg = selected.legs[lIdx + 1];

              if (leg.mode !== 'transit') {
                return (
                  <View key={lIdx} style={styles.walkRow}>
                    <View style={styles.clockCol} />
                    <View style={styles.walkTrackCell}>
                      <View style={styles.dottedLine} />
                    </View>
                    <View style={styles.walkLabelRow}>
                      {renderPrivateModeIcon(leg.mode, T.textMuted, 13)}
                      <Text style={styles.walkLabelText}>{privateModeLabel(leg)}</Text>
                    </View>
                  </View>
                );
              }

              const vis = resolveTripLegVisual(leg);
              const segColor = vis.lineBg || T.accent;
              const opIcon = vis.logo?.key ? getBundledOperatorIcon(vis.logo.key) : null;
              const interStops = leg.intermediateStops ?? [];
              const stopsExpanded = Boolean(expandedStopsMap[lIdx]);
              const waitMin =
                nextLeg &&
                nextLeg.mode === 'transit' &&
                leg.arrivalMs &&
                nextLeg.departureMs
                  ? Math.round((nextLeg.departureMs - leg.arrivalMs) / 60_000)
                  : null;
              const skipAlightingName =
                !isLastLeg &&
                nextLeg &&
                nextLeg.mode === 'transit' &&
                nextLeg.fromName === leg.toName;
              const delayMin =
                typeof leg.delaySec === 'number' && Math.abs(leg.delaySec) >= 60
                  ? Math.round(leg.delaySec / 60)
                  : 0;

              return (
                <React.Fragment key={lIdx}>
                  <View style={styles.transitRow}>
                    {/* Left Clock Column */}
                    <View style={styles.transitClockCol}>
                      <Text style={styles.nodeClock}>
                        {formatClockTime(leg.departureMs) || ''}
                      </Text>
                      <Text style={styles.arrClock}>
                        {formatClockTime(leg.arrivalMs) || ''}
                      </Text>
                    </View>

                    {/* Center Colored Track */}
                    <View style={styles.transitTrackCol}>
                      <View
                        style={[
                          styles.transitHalo,
                          { backgroundColor: `${segColor}24` },
                        ]}
                      >
                        <View
                          style={[
                            styles.transitStartDot,
                            { backgroundColor: segColor },
                          ]}
                        />
                      </View>
                      <View
                        style={[
                          styles.transitLine,
                          { backgroundColor: segColor },
                        ]}
                      />
                      {isLastLeg ? (
                        <View style={[styles.destHalo, { backgroundColor: T.roseSoft }]}>
                          <View style={[styles.destDot, { backgroundColor: T.rose }]} />
                        </View>
                      ) : (
                        <View
                          style={[
                            styles.transitEndDot,
                            { borderColor: segColor },
                          ]}
                        />
                      )}
                    </View>

                    {/* Right Leg Details */}
                    <View style={styles.transitBody}>
                      <View style={styles.transitTopBlock}>
                        <Text style={styles.stopTitle}>
                          {leg.fromName}
                          {leg.platformLabel ? (
                            <Text style={styles.stopPlatform}> · {leg.platformLabel}</Text>
                          ) : null}
                        </Text>

                        <View style={styles.lineMetaRow}>
                          {opIcon ? (
                            <Image
                              source={opIcon}
                              style={styles.opIcon}
                              resizeMode="contain"
                            />
                          ) : null}
                          <View style={[styles.lineBadge, { backgroundColor: segColor }]}>
                            <Text
                              style={[
                                styles.lineBadgeText,
                                { color: vis.lineFg || '#FFFFFF' },
                              ]}
                            >
                              {vis.lineCode || leg.line}
                            </Text>
                          </View>
                          {leg.headsign ? (
                            <Text numberOfLines={1} style={styles.headsignText}>
                              dir. {leg.headsign}
                            </Text>
                          ) : null}
                          {leg.isLive ? (
                            <Text
                              style={[
                                styles.liveInlineText,
                                {
                                  color:
                                    delayMin > 0
                                      ? T.softRed
                                      : delayMin < 0
                                        ? T.accent
                                        : T.softGreen,
                                },
                              ]}
                            >
                              {delayMin > 0
                                ? `+${delayMin}'`
                                : delayMin < 0
                                  ? `${delayMin}'`
                                  : 'Live'}
                            </Text>
                          ) : null}
                        </View>

                        {interStops.length > 0 && (
                          <View style={styles.stopsExpandWrap}>
                            <Pressable
                              onPress={() =>
                                setExpandedStopsMap((prev) => ({
                                  ...prev,
                                  [lIdx]: !prev[lIdx],
                                }))
                              }
                              style={styles.stopsToggleBtn}
                            >
                              <Text style={styles.stopsToggleText}>
                                {interStops.length}{' '}
                                {interStops.length === 1 ? 'fermata' : 'fermate'} ·{' '}
                                {formatDurationHuman(leg.durationSec)}
                              </Text>
                              {stopsExpanded ? (
                                <ChevronUp size={14} color={T.accent} />
                              ) : (
                                <ChevronDown size={14} color={T.accent} />
                              )}
                            </Pressable>

                            {stopsExpanded && (
                              <View style={styles.stopsList}>
                                {interStops.map((st, sIdx) => (
                                  <Text
                                    key={sIdx}
                                    numberOfLines={1}
                                    style={styles.stopListItem}
                                  >
                                    {st.name}
                                  </Text>
                                ))}
                              </View>
                            )}
                          </View>
                        )}

                        {leg.vehicleId && (
                          <Pressable
                            onPress={() => onSelectVehicleById(leg.vehicleId!)}
                            style={styles.liveTrackLink}
                          >
                            <Text style={styles.liveTrackLinkText}>Segui mezzo live</Text>
                            <ChevronRight size={13} color={T.accent} />
                          </Pressable>
                        )}
                      </View>

                      {!skipAlightingName && (
                        <Text style={[styles.stopTitle, styles.alightSpacing]}>
                          {isLastLeg ? destTitle : leg.toName}
                        </Text>
                      )}
                    </View>
                  </View>

                  {waitMin !== null && waitMin >= 0 && (
                    <View style={styles.walkRow}>
                      <View style={styles.clockCol} />
                      <View style={styles.walkTrackCell}>
                        <View style={styles.dottedLine} />
                      </View>
                      <View
                        style={[
                          styles.waitPill,
                          { backgroundColor: waitMin < 5 ? T.lateBg : T.warnBg },
                        ]}
                      >
                        <AlertTriangle
                          size={12}
                          color={waitMin < 5 ? T.softRed : T.softAmber}
                        />
                        <Text
                          style={[
                            styles.waitPillText,
                            { color: waitMin < 5 ? T.softRed : T.softAmber },
                          ]}
                        >
                          Cambio · {waitMin} min di attesa
                        </Text>
                      </View>
                    </View>
                  )}
                </React.Fragment>
              );
            })}

            {/* Final Destination Node (skip if already rendered as last transit leg's end) */}
            {!endsWithTransit && (
              <View style={styles.nodeRow}>
                <Text style={styles.nodeClock}>
                  {formatClockTime(selected.arrivalMs) || ''}
                </Text>
                <View style={styles.trackCell}>
                  <View style={[styles.destHalo, { backgroundColor: T.roseSoft }]}>
                    <View style={[styles.destDot, { backgroundColor: T.rose }]} />
                  </View>
                </View>
                <Text style={styles.nodeTitle}>{destTitle}</Text>
              </View>
            )}
          </View>
        </ScrollView>
      </View>
    );
  }

  // =========================================================================
  // VIEW 1: PIANIFICA VIAGGIO
  // =========================================================================
  return (
    <View style={[styles.root, { paddingTop: Math.max(12, topInset + 6) }]}>
      <ScrollView
        ref={planScrollRef}
        style={styles.scroll}
        contentContainerStyle={[styles.scrollContent, { paddingBottom: bottomPad }]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {/* Header */}
        <View style={styles.headerRow}>
          <Text style={styles.pageTitle}>Pianifica viaggio</Text>
          {from && to && (
            <Pressable
              onPress={handleShare}
              style={({ pressed }) => [styles.shareBtn, pressed && { opacity: 0.78 }]}
              accessibilityRole="button"
              accessibilityLabel="Condividi itinerario"
            >
              <Share2 size={16} color={T.accentSoftFg} />
            </Pressable>
          )}
        </View>

        {/* Search Card */}
        <View style={[styles.card, styles.searchCard]}>
          <View style={styles.fieldsWrap}>
            {/* Partenza */}
            <View style={styles.fieldRow}>
              <View style={styles.originIndicatorOuter}>
                <View style={styles.originIndicatorInner} />
              </View>
              <View style={styles.fieldCol}>
                <Text style={styles.fieldLabel}>PARTENZA</Text>
                <TextInput
                  ref={fromInputRef}
                  value={fromText}
                  onFocus={() => setActiveField('from')}
                  onChangeText={(txt) => {
                    setFromText(txt);
                    if (from) onChangeFrom(null);
                    setActiveField('from');
                  }}
                  placeholder="Cerca fermata o indirizzo"
                  placeholderTextColor={T.textMuted}
                  style={styles.fieldInput}
                />
              </View>
              <View style={styles.fieldIcons}>
                {fromText.length > 0 && (
                  <Pressable
                    onPress={() => {
                      setFromText('');
                      onChangeFrom(null);
                      setSuggestions([]);
                    }}
                    hitSlop={6}
                    style={styles.iconHit}
                    accessibilityLabel="Cancella partenza"
                  >
                    <X size={14} color={T.textMuted} />
                  </Pressable>
                )}
                <Pressable
                  onPress={() => void handleGeolocate()}
                  hitSlop={6}
                  style={styles.iconHit}
                  accessibilityLabel="Usa posizione attuale"
                >
                  <LocateFixed size={15} color={T.textMuted} />
                </Pressable>
                {onRequestMapPick && (
                  <Pressable
                    onPress={() => onRequestMapPick('from')}
                    hitSlop={6}
                    style={styles.iconHit}
                    accessibilityLabel="Scegli partenza su mappa"
                  >
                    <MapPin size={15} color={T.textMuted} />
                  </Pressable>
                )}
              </View>
            </View>

            <View style={styles.fieldDivider} />

            {/* Destinazione */}
            <View style={styles.fieldRow}>
              <View style={styles.destIndicator}>
                <MapPin size={16} color={T.rose} />
              </View>
              <View style={styles.fieldCol}>
                <Text style={styles.fieldLabel}>DESTINAZIONE</Text>
                <TextInput
                  ref={toInputRef}
                  value={toText}
                  onFocus={() => setActiveField('to')}
                  onChangeText={(txt) => {
                    setToText(txt);
                    if (to) onChangeTo(null);
                    setActiveField('to');
                  }}
                  placeholder="Dove vuoi andare?"
                  placeholderTextColor={T.textMuted}
                  style={styles.fieldInput}
                />
              </View>
              <View style={styles.fieldIcons}>
                {toText.length > 0 && (
                  <Pressable
                    onPress={() => {
                      setToText('');
                      onChangeTo(null);
                      setSuggestions([]);
                    }}
                    hitSlop={6}
                    style={styles.iconHit}
                    accessibilityLabel="Cancella destinazione"
                  >
                    <X size={14} color={T.textMuted} />
                  </Pressable>
                )}
                {onRequestMapPick && (
                  <Pressable
                    onPress={() => onRequestMapPick('to')}
                    hitSlop={6}
                    style={styles.iconHit}
                    accessibilityLabel="Scegli destinazione su mappa"
                  >
                    <MapPin size={15} color={T.textMuted} />
                  </Pressable>
                )}
              </View>
            </View>
          </View>

          {/* Floating Swap Button */}
          <Pressable
            onPress={handleSwap}
            accessibilityRole="button"
            accessibilityLabel="Inverti partenza e destinazione"
            style={({ pressed }) => [styles.swapBtn, pressed && { opacity: 0.78 }]}
          >
            <ArrowUpDown size={15} color={T.text} />
          </Pressable>

          {/* Inline Autocomplete Dropdown */}
          {activeField && (searching || suggestions.length > 0) && (
            <View style={styles.dropdownBox}>
              {searching && suggestions.length === 0 ? (
                <View style={styles.dropdownLoading}>
                  <ActivityIndicator size="small" color={T.accent} />
                  <Text style={styles.dropdownLoadingText}>Ricerca in corso…</Text>
                </View>
              ) : (
                <ScrollView
                  style={styles.dropdownScroll}
                  nestedScrollEnabled
                  keyboardShouldPersistTaps="handled"
                  showsVerticalScrollIndicator
                >
                  {suggestions.map((s, idx) => (
                    <Pressable
                      key={s.id}
                      onPress={() => pickSuggestion(activeField, s)}
                      style={({ pressed }) => [
                        styles.dropdownRow,
                        idx < suggestions.length - 1 && styles.rowBorder,
                        pressed && { backgroundColor: T.surfaceSoft },
                      ]}
                    >
                      <View style={styles.suggestionIconSlot}>
                        {renderSuggestionIcon(s, activeField === 'from' ? T.accent : T.rose)}
                      </View>
                      <View style={styles.dropdownTextCol}>
                        <Text numberOfLines={1} style={styles.dropdownTitle}>
                          {s.name}
                        </Text>
                        {s.subtitle ? (
                          <Text numberOfLines={1} style={styles.dropdownSub}>
                            {s.subtitle}
                          </Text>
                        ) : null}
                      </View>
                    </Pressable>
                  ))}
                </ScrollView>
              )}
            </View>
          )}

          {/* Bottom Row: Time Pill + Search Pill */}
          <View style={styles.searchFooter}>
            <Pressable
              onPress={() => setShowTimeEditor((v) => !v)}
              style={({ pressed }) => [styles.timePill, pressed && { opacity: 0.8 }]}
              accessibilityRole="button"
              accessibilityLabel="Modifica data e ora partenza"
            >
              <Clock size={15} color={T.textMuted} />
              <Text style={styles.timePillText}>
                {dayLabel} · {timeInput || formatHm(new Date())}
              </Text>
            </Pressable>

            <Pressable
              disabled={loading || !from || !to}
              onPress={() => {
                if (!from || !to) return;
                setActiveField(null);
                setShowTimeEditor(false);
                void runPlan(from, to, mode, buildTargetMs(dayOffset, timeInput));
              }}
              style={({ pressed }) => [
                styles.searchBtn,
                (loading || !from || !to) && styles.searchBtnDisabled,
                pressed && { opacity: 0.85 },
              ]}
              accessibilityRole="button"
              accessibilityLabel="Cerca percorso"
            >
              {loading ? (
                <ActivityIndicator size="small" color={T.accentFg} />
              ) : (
                <>
                  <Text style={styles.searchBtnText}>Cerca</Text>
                  <ChevronRight size={16} color={T.accentFg} />
                </>
              )}
            </Pressable>
          </View>

          {/* Inline Compact Time Editor */}
          {showTimeEditor && (
            <View style={styles.timeEditorRow}>
              <Pressable
                onPress={() => {
                  setDayOffset((d) => (d + 1) % 3);
                  setHasCustomTime(true);
                }}
                style={styles.timeEditorDayPill}
              >
                <Text style={styles.timeEditorDayText}>{dayLabel}</Text>
              </Pressable>
              <TextInput
                value={timeInput}
                onChangeText={(txt) => {
                  setTimeInput(txt);
                  setHasCustomTime(true);
                }}
                placeholder="HH:MM"
                placeholderTextColor={T.textMuted}
                keyboardType="numbers-and-punctuation"
                maxLength={5}
                style={styles.timeEditorInput}
              />
              <Pressable
                onPress={() => {
                  setDayOffset(0);
                  setHasCustomTime(false);
                  setTimeInput(formatHm(new Date()));
                  setShowTimeEditor(false);
                  if (from && to) {
                    void runPlan(from, to, mode, undefined);
                  }
                }}
                style={styles.timeEditorDayPill}
              >
                <Text style={styles.timeEditorDayText}>Adesso</Text>
              </Pressable>
              <Pressable
                onPress={() => {
                  setShowTimeEditor(false);
                  if (from && to) {
                    void runPlan(
                      from,
                      to,
                      mode,
                      dayOffset === 0 && !hasCustomTime
                        ? undefined
                        : buildTargetMs(dayOffset, timeInput),
                    );
                  }
                }}
                style={styles.timeEditorDone}
              >
                <Text style={styles.timeEditorDoneText}>Ok</Text>
              </Pressable>
            </View>
          )}
        </View>

        {/* Mode Filter Chips */}
        {planData && (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.chipsRow}
          >
            {MODE_FILTERS.map((mf) => {
              const info = planData.availableModes?.find((m) => m.id === mf.id);
              const active = mode === mf.id;
              const count = typeof info?.count === 'number' ? ` ${info.count}` : '';
              return (
                <Pressable
                  key={mf.id}
                  onPress={() => setMode(mf.id)}
                  style={[styles.chip, active ? styles.chipActive : styles.chipInactive]}
                >
                  <Text
                    style={[
                      styles.chipText,
                      active ? styles.chipTextActive : styles.chipTextInactive,
                    ]}
                  >
                    {active ? `✓ ${mf.label}${count}` : `${mf.label}${count}`}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
        )}

        {errorMsg && (
          <View style={styles.errorCard}>
            <Text style={styles.errorText}>{errorMsg}</Text>
          </View>
        )}

        {/* Loading Animated Skeleton */}
        {loading && (
          <View style={styles.skeletonWrap} accessibilityLabel="Caricamento percorsi">
            {[0, 1, 2].map((i) => (
              <Animated.View
                key={i}
                style={[styles.card, styles.skelCard, { opacity: skeletonOpacity }]}
              >
                <View style={styles.skelTopRow}>
                  <View style={styles.skelClockBar} />
                  <View style={styles.skelDurBar} />
                </View>
                <View style={styles.skelSegRow}>
                  <View style={styles.skelWalkBar} />
                  <View style={styles.skelLineBar} />
                  <View style={styles.skelWalkBar} />
                  <View style={styles.skelLineBarSm} />
                </View>
                <View style={styles.skelFootBar} />
              </Animated.View>
            ))}
          </View>
        )}

        {/* Vertical Results List */}
        {!loading && options.length > 0 && (
          <View style={styles.resultsSection}>
            <View style={styles.resultsHeader}>
              <Text style={styles.resultsCount}>
                {options.length} {options.length === 1 ? 'percorso' : 'percorsi'}
              </Text>
              <View style={styles.shiftRow}>
                <Pressable
                  disabled={Boolean(loadingMore)}
                  onPress={() => void loadAdjacentWindow('earlier')}
                  hitSlop={6}
                >
                  <Text style={styles.shiftText}>
                    {loadingMore === 'earlier' ? '…' : 'Prima'}
                  </Text>
                </Pressable>
                <Text style={styles.shiftSep}>·</Text>
                <Pressable
                  disabled={Boolean(loadingMore)}
                  onPress={() => void loadAdjacentWindow('later')}
                  hitSlop={6}
                >
                  <Text style={styles.shiftText}>
                    {loadingMore === 'later' ? '…' : 'Dopo'}
                  </Text>
                </Pressable>
              </View>
            </View>

            <View style={styles.resultsList}>
              {options.map((opt, idx) => {
                const isHighlighted = idx === safeIdx;
                const price = formatPrice(opt.estimatedCostEur);
                const delayMin = getLiveDelayMin(opt);

                return (
                  <Pressable
                    key={opt.id}
                    onPress={() => openDetailForOption(opt, idx)}
                    style={({ pressed }) => [
                      styles.card,
                      styles.routeCard,
                      isHighlighted && styles.routeCardHighlight,
                      !isHighlighted && styles.routeCardAlt,
                      pressed && { opacity: 0.9 },
                    ]}
                  >
                    {/* Row 1: Time Range | Duration Pill + Price */}
                    <View style={styles.routeTopRow}>
                      <Text style={styles.routeClock}>
                        {formatClockTime(opt.departureMs)} → {formatClockTime(opt.arrivalMs)}
                      </Text>
                      <View style={styles.routeMetricsRight}>
                        <View
                          style={
                            isHighlighted
                              ? styles.durationPillAccent
                              : styles.durationPillSoft
                          }
                        >
                          <Text
                            style={
                              isHighlighted
                                ? styles.durationPillAccentText
                                : styles.durationPillSoftText
                            }
                          >
                            {formatDurationHuman(opt.totalDurationSec)}
                          </Text>
                        </View>
                        {price ? <Text style={styles.routePrice}>{price}</Text> : null}
                      </View>
                    </View>

                    {/* Row 2: Leg Sequence */}
                    <View style={styles.legSeqRow}>
                      {opt.legs.map((leg, lIdx) => {
                        if (leg.mode !== 'transit') {
                          return (
                            <View key={lIdx} style={styles.walkSeqIcon}>
                              {renderPrivateModeIcon(leg.mode, T.textMuted, 13)}
                            </View>
                          );
                        }
                        const vis = resolveTripLegVisual(leg);
                        const opIcon = vis.logo?.key ? getBundledOperatorIcon(vis.logo.key) : null;
                        return (
                          <View key={lIdx} style={styles.transitSeqItem}>
                            {opIcon ? (
                              <Image
                                source={opIcon}
                                style={styles.seqOpIcon}
                                resizeMode="contain"
                              />
                            ) : null}
                            <View
                              style={[
                                styles.seqBadge,
                                { backgroundColor: vis.lineBg || T.accent },
                              ]}
                            >
                              <Text
                                numberOfLines={1}
                                style={[
                                  styles.seqBadgeText,
                                  { color: vis.lineFg || '#FFFFFF' },
                                ]}
                              >
                                {vis.lineCode || leg.line || leg.mode}
                              </Text>
                            </View>
                          </View>
                        );
                      })}
                    </View>

                    {/* Row 3: Summary + Detail Link */}
                    <View style={styles.routeFooterRow}>
                      <View style={styles.routeSummaryWrap}>
                        <Text numberOfLines={1} style={styles.routeSummary}>
                          {resolveCategorySummary(opt)}
                        </Text>
                        {opt.hasLiveData && delayMin !== 0 ? (
                          <Text
                            style={[
                              styles.routeDelayInline,
                              { color: delayMin > 0 ? T.softRed : T.accent },
                            ]}
                          >
                            {delayMin > 0 ? `+${delayMin}'` : `${delayMin}'`}
                          </Text>
                        ) : null}
                      </View>
                      {isHighlighted && (
                        <Text style={styles.detailLinkText}>Dettaglio →</Text>
                      )}
                    </View>
                  </Pressable>
                );
              })}
            </View>
          </View>
        )}

        {/* Empty State (before search) */}
        {!planData && !loading && (
          <View style={styles.emptySection}>
            {(homePlace || workPlace) && (
              <View style={styles.quickPlaceRow}>
                {homePlace && (
                  <Pressable
                    onPress={() =>
                      onChangeTo({ lat: homePlace.lat, lon: homePlace.lon, name: homePlace.name })
                    }
                    style={styles.quickPlacePill}
                  >
                    <Home size={14} color={T.accentSoftFg} />
                    <Text style={styles.quickPlaceText}>Casa</Text>
                  </Pressable>
                )}
                {workPlace && (
                  <Pressable
                    onPress={() =>
                      onChangeTo({ lat: workPlace.lat, lon: workPlace.lon, name: workPlace.name })
                    }
                    style={styles.quickPlacePill}
                  >
                    <Briefcase size={14} color={T.accentSoftFg} />
                    <Text style={styles.quickPlaceText}>Lavoro</Text>
                  </Pressable>
                )}
              </View>
            )}

            <View style={[styles.card, styles.groupCard]}>
              <Text style={styles.groupHeader}>TRATTE RAPIDE</Text>
              {QUICK_ROUTES.map((qr, idx) => (
                <Pressable
                  key={qr.label}
                  onPress={() => {
                    onChangeFrom(qr.from);
                    onChangeTo(qr.to);
                  }}
                  style={({ pressed }) => [
                    styles.groupRow,
                    idx < QUICK_ROUTES.length - 1 && styles.rowBorder,
                    pressed && { backgroundColor: T.surfaceSoft },
                  ]}
                >
                  <Text numberOfLines={1} style={styles.groupRowTitle}>
                    {qr.label}
                  </Text>
                  <ArrowRight size={15} color={T.accent} />
                </Pressable>
              ))}
            </View>

            {recentTrips.length > 0 && (
              <View style={[styles.card, styles.groupCard]}>
                <Text style={styles.groupHeader}>RECENTI</Text>
                {recentTrips.slice(0, 5).map((rt, idx, arr) => (
                  <Pressable
                    key={`${rt.savedAt}-${idx}`}
                    onPress={() => {
                      onChangeFrom(rt.from);
                      onChangeTo(rt.to);
                    }}
                    style={({ pressed }) => [
                      styles.groupRow,
                      idx < arr.length - 1 && styles.rowBorder,
                      pressed && { backgroundColor: T.surfaceSoft },
                    ]}
                  >
                    <Text numberOfLines={1} style={styles.groupRowTitle}>
                      {rt.from.name} → {rt.to.name}
                    </Text>
                    <ChevronRight size={16} color={T.textMuted} />
                  </Pressable>
                ))}
              </View>
            )}
          </View>
        )}

        {/* No results */}
        {!loading && planData && options.length === 0 && (
          <View style={[styles.card, styles.noResultsCard]}>
            <Text style={styles.noResultsTitle}>Nessun percorso trovato</Text>
            <Text style={styles.noResultsSub}>
              Prova a cambiare filtro modalità oppure sposta l&apos;orario di partenza.
            </Text>
          </View>
        )}
      </ScrollView>
    </View>
  );
});

function createStyles(T: ItineraryTheme, IS_ANDROID: boolean) {
  return StyleSheet.create({
  root: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 35,
    backgroundColor: T.bg,
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    paddingHorizontal: 16,
    paddingTop: 8,
    gap: 16,
  },
  card: {
    backgroundColor: T.surface,
    borderWidth: 1,
    borderColor: T.border,
    borderRadius: T.cardRadius,
  },
  // View 1 Header
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  pageTitle: {
    fontFamily: LIQUID_FONT,
    fontSize: 26,
    fontWeight: '700',
    color: T.text,
    letterSpacing: -0.6,
  },
  shareBtn: {
    width: 36,
    height: 36,
    borderRadius: 999,
    backgroundColor: T.accentSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  // Search Card
  searchCard: {
    padding: 16,
    position: 'relative',
    shadowColor: '#000000',
    shadowOpacity: 0.03,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 2 },
    elevation: IS_ANDROID ? 1 : 0,
  },
  fieldsWrap: {
    paddingRight: 44,
    gap: 10,
  },
  fieldRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    minHeight: 42,
  },
  originIndicatorOuter: {
    width: 16,
    height: 16,
    borderRadius: 999,
    backgroundColor: T.accentSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  originIndicatorInner: {
    width: 8,
    height: 8,
    borderRadius: 999,
    backgroundColor: T.accent,
  },
  destIndicator: {
    width: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  fieldCol: {
    flex: 1,
    minWidth: 0,
    gap: 1,
  },
  fieldLabel: {
    fontFamily: LIQUID_FONT,
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.6,
    color: T.textMuted,
  },
  fieldInput: {
    fontFamily: LIQUID_FONT,
    fontSize: 15,
    fontWeight: '600',
    color: T.text,
    paddingVertical: 0,
  },
  fieldIcons: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
  },
  iconHit: {
    width: 28,
    height: 28,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  fieldDivider: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: 'rgba(0, 0, 0, 0.06)',
    marginLeft: 28,
  },
  swapBtn: {
    position: 'absolute',
    right: 16,
    top: 40,
    width: 36,
    height: 36,
    borderRadius: 999,
    backgroundColor: T.surfaceSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dropdownBox: {
    marginTop: 10,
    backgroundColor: T.surface,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: T.border,
    overflow: 'hidden',
    maxHeight: 230,
  },
  dropdownScroll: {
    maxHeight: 230,
  },
  dropdownLoading: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 12,
  },
  dropdownLoadingText: {
    fontFamily: LIQUID_FONT,
    fontSize: 13,
    color: T.textMuted,
  },
  dropdownRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 11,
  },
  dropdownTextCol: {
    flex: 1,
    minWidth: 0,
  },
  suggestionIconSlot: {
    width: 22,
    height: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dropdownTitle: {
    fontFamily: LIQUID_FONT,
    fontSize: 14,
    fontWeight: '600',
    color: T.text,
  },
  dropdownSub: {
    fontFamily: LIQUID_FONT,
    fontSize: 12,
    color: T.textMuted,
  },
  rowBorder: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: T.border,
  },
  searchFooter: {
    marginTop: 14,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: 'rgba(0, 0, 0, 0.06)',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  timePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    backgroundColor: T.surfaceSoft,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 999,
  },
  timePillText: {
    fontFamily: LIQUID_FONT,
    fontSize: 13,
    fontWeight: '600',
    color: T.text,
    fontVariant: ['tabular-nums'],
  },
  searchBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: T.accent,
    paddingHorizontal: 20,
    paddingVertical: 9,
    borderRadius: 999,
    minWidth: 96,
    justifyContent: 'center',
  },
  searchBtnDisabled: {
    opacity: 0.45,
  },
  searchBtnText: {
    fontFamily: LIQUID_FONT,
    fontSize: 14,
    fontWeight: '700',
    color: T.accentFg,
  },
  timeEditorRow: {
    marginTop: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  timeEditorDayPill: {
    backgroundColor: T.accentSoft,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
  },
  timeEditorDayText: {
    fontFamily: LIQUID_FONT,
    fontSize: 13,
    fontWeight: '700',
    color: T.accentSoftFg,
  },
  timeEditorInput: {
    flex: 1,
    height: 34,
    backgroundColor: T.surfaceSoft,
    borderRadius: 10,
    paddingHorizontal: 12,
    fontFamily: LIQUID_FONT,
    fontSize: 14,
    fontWeight: '600',
    color: T.text,
    fontVariant: ['tabular-nums'],
  },
  timeEditorDone: {
    backgroundColor: T.accent,
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 999,
  },
  timeEditorDoneText: {
    fontFamily: LIQUID_FONT,
    fontSize: 13,
    fontWeight: '700',
    color: T.accentFg,
  },
  // Filter Chips
  chipsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 2,
  },
  chip: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 999,
  },
  chipActive: {
    backgroundColor: T.accentSoft,
  },
  chipInactive: {
    backgroundColor: T.surfaceSoft,
  },
  chipText: {
    fontFamily: LIQUID_FONT,
    fontSize: 13,
  },
  chipTextActive: {
    fontWeight: '700',
    color: T.accentSoftFg,
  },
  chipTextInactive: {
    fontWeight: '600',
    color: T.text,
  },
  // Error
  errorCard: {
    backgroundColor: T.lateBg,
    borderRadius: 14,
    padding: 12,
  },
  errorText: {
    fontFamily: LIQUID_FONT,
    fontSize: 13,
    fontWeight: '600',
    color: T.softRed,
  },
  // Loading Skeleton
  skeletonWrap: {
    gap: 12,
  },
  skelCard: {
    padding: 16,
    gap: 12,
  },
  skelTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  skelClockBar: {
    width: 118,
    height: 18,
    borderRadius: 6,
    backgroundColor: T.skeletonBar,
  },
  skelDurBar: {
    width: 60,
    height: 22,
    borderRadius: 999,
    backgroundColor: T.skeletonBar,
  },
  skelSegRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  skelWalkBar: {
    width: 16,
    height: 16,
    borderRadius: 999,
    backgroundColor: T.skeletonBar,
  },
  skelLineBar: {
    width: 44,
    height: 22,
    borderRadius: 6,
    backgroundColor: T.skeletonBar,
  },
  skelLineBarSm: {
    width: 34,
    height: 22,
    borderRadius: 6,
    backgroundColor: T.skeletonBar,
  },
  skelFootBar: {
    width: 140,
    height: 12,
    borderRadius: 5,
    backgroundColor: T.skeletonBar,
  },
  // Results List
  resultsSection: {
    gap: 12,
  },
  resultsHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 4,
  },
  resultsCount: {
    fontFamily: LIQUID_FONT,
    fontSize: 18,
    fontWeight: '700',
    color: T.text,
    letterSpacing: -0.3,
  },
  shiftRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  shiftText: {
    fontFamily: LIQUID_FONT,
    fontSize: 13,
    fontWeight: '600',
    color: T.textMuted,
  },
  shiftSep: {
    fontFamily: LIQUID_FONT,
    fontSize: 13,
    color: T.textMuted,
  },
  resultsList: {
    gap: 12,
  },
  routeCard: {
    padding: 16,
    gap: 12,
  },
  routeCardHighlight: {
    borderWidth: 1.5,
    borderColor: T.highlightRing,
  },
  routeCardAlt: {
    opacity: 0.94,
  },
  routeTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  routeClock: {
    fontFamily: LIQUID_FONT,
    fontSize: 17,
    fontWeight: '700',
    color: T.text,
    letterSpacing: -0.3,
    fontVariant: ['tabular-nums'],
  },
  routeMetricsRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  durationPillAccent: {
    backgroundColor: T.accentSoft,
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 999,
  },
  durationPillAccentText: {
    fontFamily: LIQUID_FONT,
    fontSize: 12,
    fontWeight: '700',
    color: T.accentSoftFg,
    fontVariant: ['tabular-nums'],
  },
  durationPillSoft: {
    backgroundColor: T.surfaceSoft,
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 999,
  },
  durationPillSoftText: {
    fontFamily: LIQUID_FONT,
    fontSize: 12,
    fontWeight: '700',
    color: T.text,
    fontVariant: ['tabular-nums'],
  },
  routePrice: {
    fontFamily: LIQUID_FONT,
    fontSize: 13,
    fontWeight: '600',
    color: T.textMuted,
    fontVariant: ['tabular-nums'],
  },
  legSeqRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 7,
  },
  walkSeqIcon: {
    paddingHorizontal: 1,
  },
  transitSeqItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  seqOpIcon: {
    width: 16,
    height: 11,
  },
  seqBadge: {
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 6,
  },
  seqBadgeText: {
    fontFamily: LIQUID_FONT,
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 0.2,
  },
  routeFooterRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  routeSummaryWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flex: 1,
    minWidth: 0,
  },
  routeSummary: {
    fontFamily: LIQUID_FONT,
    fontSize: 12,
    fontWeight: '500',
    color: T.textMuted,
    flexShrink: 1,
  },
  routeDelayInline: {
    fontFamily: LIQUID_FONT,
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  detailLinkText: {
    fontFamily: LIQUID_FONT,
    fontSize: 12.5,
    fontWeight: '700',
    color: T.accent,
  },
  // Empty State
  emptySection: {
    gap: 14,
  },
  quickPlaceRow: {
    flexDirection: 'row',
    gap: 8,
  },
  quickPlacePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: T.accentSoft,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
  },
  quickPlaceText: {
    fontFamily: LIQUID_FONT,
    fontSize: 13,
    fontWeight: '700',
    color: T.accentSoftFg,
  },
  groupCard: {
    overflow: 'hidden',
  },
  groupHeader: {
    fontFamily: LIQUID_FONT,
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.6,
    color: T.textMuted,
    paddingHorizontal: 16,
    paddingTop: 14,
    paddingBottom: 6,
  },
  groupRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 13,
  },
  groupRowTitle: {
    flex: 1,
    fontFamily: LIQUID_FONT,
    fontSize: 14,
    fontWeight: '600',
    color: T.text,
  },
  noResultsCard: {
    padding: 24,
    alignItems: 'center',
    gap: 6,
  },
  noResultsTitle: {
    fontFamily: LIQUID_FONT,
    fontSize: 16,
    fontWeight: '700',
    color: T.text,
  },
  noResultsSub: {
    fontFamily: LIQUID_FONT,
    fontSize: 13,
    color: T.textMuted,
    textAlign: 'center',
    lineHeight: 19,
  },
  // View 2: Detail Screen
  detailTopbar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  backBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  backCircle: {
    width: 36,
    height: 36,
    borderRadius: 999,
    backgroundColor: T.surfaceSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  backLabel: {
    fontFamily: LIQUID_FONT,
    fontSize: 15,
    fontWeight: '700',
    color: T.text,
  },
  mapPillBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: T.accentSoft,
    paddingHorizontal: 15,
    paddingVertical: 8,
    borderRadius: 999,
  },
  mapPillText: {
    fontFamily: LIQUID_FONT,
    fontSize: 13,
    fontWeight: '700',
    color: T.accentSoftFg,
  },
  recapTitle: {
    fontFamily: LIQUID_FONT,
    fontSize: 18,
    fontWeight: '700',
    color: T.text,
    letterSpacing: -0.3,
    lineHeight: 24,
    paddingHorizontal: 16,
    paddingTop: 16,
  },
  recapArrow: {
    color: T.textMuted,
    fontWeight: '400',
  },
  recapMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 16,
  },
  recapMetaText: {
    fontFamily: LIQUID_FONT,
    fontSize: 13,
    fontWeight: '600',
    color: T.textMuted,
    fontVariant: ['tabular-nums'],
  },
  recapDot: {
    fontFamily: LIQUID_FONT,
    fontSize: 13,
    color: T.textMuted,
  },
  // Extended Timeline Card
  itineraryCard: {
    paddingHorizontal: 16,
    paddingVertical: 20,
  },
  nodeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  nodeClock: {
    width: 48,
    fontFamily: LIQUID_FONT,
    fontSize: 14,
    fontWeight: '700',
    color: T.text,
    fontVariant: ['tabular-nums'],
  },
  arrClock: {
    width: 48,
    fontFamily: LIQUID_FONT,
    fontSize: 13,
    fontWeight: '600',
    color: T.textMuted,
    fontVariant: ['tabular-nums'],
  },
  trackCell: {
    width: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  originDot: {
    width: 12,
    height: 12,
    borderRadius: 999,
    borderWidth: 3,
    borderColor: T.accent,
    backgroundColor: '#FFFFFF',
  },
  destHalo: {
    width: 22,
    height: 22,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  destDot: {
    width: 12,
    height: 12,
    borderRadius: 999,
  },
  nodeTitle: {
    flex: 1,
    fontFamily: LIQUID_FONT,
    fontSize: 15,
    fontWeight: '700',
    color: T.text,
  },
  walkRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 10,
  },
  clockCol: {
    width: 48,
  },
  walkTrackCell: {
    width: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dottedLine: {
    width: 0,
    height: 30,
    borderLeftWidth: 2,
    borderStyle: 'dotted',
    borderLeftColor: T.dottedLine,
  },
  walkLabelRow: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  walkLabelText: {
    fontFamily: LIQUID_FONT,
    fontSize: 12.5,
    fontWeight: '500',
    color: T.textMuted,
  },
  transitRow: {
    flexDirection: 'row',
    alignItems: 'stretch',
    gap: 12,
  },
  transitClockCol: {
    width: 48,
    justifyContent: 'space-between',
    paddingVertical: 2,
  },
  transitTrackCol: {
    width: 24,
    alignItems: 'center',
  },
  transitHalo: {
    width: 22,
    height: 22,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  transitStartDot: {
    width: 12,
    height: 12,
    borderRadius: 999,
  },
  transitLine: {
    width: 3,
    flex: 1,
    minHeight: 68,
    borderRadius: 999,
    marginVertical: 2,
  },
  transitEndDot: {
    width: 10,
    height: 10,
    borderRadius: 999,
    borderWidth: 2,
    backgroundColor: '#FFFFFF',
    marginBottom: 2,
  },
  transitBody: {
    flex: 1,
    justifyContent: 'space-between',
    paddingVertical: 1,
  },
  transitTopBlock: {
    gap: 8,
  },
  stopTitle: {
    fontFamily: LIQUID_FONT,
    fontSize: 15,
    fontWeight: '700',
    color: T.text,
  },
  stopPlatform: {
    fontSize: 12,
    fontWeight: '500',
    color: T.textMuted,
  },
  lineMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 7,
  },
  opIcon: {
    width: 18,
    height: 12,
  },
  lineBadge: {
    paddingHorizontal: 9,
    paddingVertical: 2.5,
    borderRadius: 6,
  },
  lineBadgeText: {
    fontFamily: LIQUID_FONT,
    fontSize: 11,
    fontWeight: '700',
  },
  headsignText: {
    flexShrink: 1,
    fontFamily: LIQUID_FONT,
    fontSize: 12,
    fontWeight: '600',
    color: T.textMuted,
  },
  liveInlineText: {
    fontFamily: LIQUID_FONT,
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  stopsExpandWrap: {
    gap: 6,
  },
  stopsToggleBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    alignSelf: 'flex-start',
  },
  stopsToggleText: {
    fontFamily: LIQUID_FONT,
    fontSize: 12,
    fontWeight: '600',
    color: T.accent,
  },
  stopsList: {
    paddingLeft: 10,
    borderLeftWidth: 1,
    borderLeftColor: T.border,
    gap: 4,
  },
  stopListItem: {
    fontFamily: LIQUID_FONT,
    fontSize: 12,
    color: T.textMuted,
  },
  liveTrackLink: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    alignSelf: 'flex-start',
  },
  liveTrackLinkText: {
    fontFamily: LIQUID_FONT,
    fontSize: 12,
    fontWeight: '700',
    color: T.accent,
  },
  alightSpacing: {
    marginTop: 14,
  },
  waitPill: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
  },
  waitPillText: {
    fontFamily: LIQUID_FONT,
    fontSize: 11.5,
    fontWeight: '600',
  },
  });
}
