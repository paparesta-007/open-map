import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  BackHandler,
  Dimensions,
  FlatList,
  Image,
  PanResponder,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {
  AlertTriangle,
  ArrowLeft,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  RefreshCw,
  Search,
  TrainFront,
  X,
} from 'lucide-react-native';
import { resolveOperatorLogo } from '@livetracking/shared';
import { API_HTTP_BASE } from '../api';
import { getBundledOperatorIcon } from '../assets/operatorIcons';
import { LIQUID_FONT } from '../theme/liquidGlass';
import { useAppActive } from '../hooks/useAppActive';
import { usePlatformTheme, type AppPalette } from '../theme/PlatformThemeContext';
import { AnimatedSegmentedControl } from './AnimatedSegmentedControl';
import type { RfiStationShortcut } from './HomeWelcomeScreen';
import {
  TrainDetailView,
  type RfiTrainEntry,
  type RfiTrainTrackResponse,
} from './TrainDetailView';

interface RfiStationEntry {
  id: number;
  name: string;
}

interface RfiBoardResult {
  placeId: number;
  stationName: string;
  arrivals: boolean;
  updatedAt: string | null;
  fetchedAt: number;
  avvisi?: string[];
  count: number;
  trains: RfiTrainEntry[];
}

function buildTheme(isAndroid: boolean, palette: AppPalette) {
  if (palette.isDark) {
    return {
      bg: palette.bg,
      card: palette.surface,
      expandedBg: palette.surfaceAlt,
      well: palette.well,
      wellActive: isAndroid ? palette.accentSoft : palette.surfaceAlt,
      wellActiveText: isAndroid ? palette.accentSoftFg : palette.text,
      primary: palette.accent,
      primaryContainer: palette.accentSoft,
      onPrimaryContainer: palette.accentSoftFg,
      secondaryContainer: palette.surfaceAlt,
      onSecondaryContainer: palette.text,
      alertBg: '#3B2818',
      alertFg: '#FCD34D',
      updatedChipBg: palette.surfaceAlt,
      text: palette.text,
      textSecondary: palette.textMuted,
      textTertiary: palette.textTertiary,
      separator: palette.sep,
      liveDot: '#34D399',
      late: '#FCA5A5',
      lateBg: '#3D1E20',
      early: '#93C5FD',
      earlyBg: '#1A3047',
      onTime: '#6EE7B7',
      onTimeBg: '#193829',
      warn: '#FCD34D',
      badgeRadius: 999,
      platformRadius: 999,
      platformBg: palette.accentSoft,
      platformFg: palette.accentSoftFg,
      emptyPlatBg: palette.surfaceAlt,
      opBoxBg: '#FFFFFF',
      searchRadius: isAndroid ? 999 : 10,
      searchBg: palette.surface,
      searchHeight: isAndroid ? 44 : 36,
      segRadius: isAndroid ? 999 : 9,
      alertRadius: isAndroid ? 18 : 10,
      railPast: palette.accent,
      railNext: palette.sep,
      stationIconBg: palette.accentSoft,
      stationIconFg: palette.accentSoftFg,
      skeletonBar: palette.surfaceAlt,
    };
  }
  return isAndroid
    ? {
        bg: palette.bg,
        card: palette.surface,
        expandedBg: palette.surfaceAlt,
        well: palette.well,
        wellActive: palette.accentSoft,
        wellActiveText: palette.accentSoftFg,
        primary: palette.accent,
        primaryContainer: palette.accentSoft,
        onPrimaryContainer: palette.accentSoftFg,
        secondaryContainer: palette.accentSoft,
        onSecondaryContainer: palette.accentSoftFg,
        alertBg: palette.isDark ? '#3B2818' : '#FCE8D5',
        alertFg: palette.isDark ? '#FCD34D' : '#5C3409',
        updatedChipBg: palette.surfaceAlt,
        text: palette.text,
        textSecondary: palette.textMuted,
        textTertiary: palette.textTertiary,
        separator: palette.sep,
        liveDot: palette.accent,
        late: palette.isDark ? '#FCA5A5' : '#8C1D18',
        lateBg: palette.isDark ? '#3D1E20' : '#F9DEDC',
        early: palette.isDark ? '#93C5FD' : '#174B7A',
        earlyBg: palette.isDark ? '#1A3047' : '#D7E8F7',
        onTime: palette.isDark ? '#6EE7B7' : '#185136',
        onTimeBg: palette.isDark ? '#193829' : '#D8EFE2',
        warn: palette.isDark ? '#FCD34D' : '#5C3409',
        badgeRadius: 999,
        platformRadius: 999,
        platformBg: palette.isDark ? palette.surfaceAlt : palette.accentSoft,
        platformFg: palette.isDark ? palette.text : palette.accentSoftFg,
        emptyPlatBg: palette.well,
        opBoxBg: palette.isDark ? '#FFFFFF' : palette.surfaceAlt,
        searchRadius: 999,
        searchBg: palette.surface,
        searchHeight: 44,
        segRadius: 999,
        alertRadius: 18,
        railPast: palette.accent,
        railNext: palette.isDark ? 'rgba(255,255,255,0.22)' : palette.border,
        stationIconBg: palette.accentSoft,
        stationIconFg: palette.accentSoftFg,
        skeletonBar: palette.isDark ? 'rgba(255,255,255,0.12)' : palette.well,
      }
    : {
        bg: palette.bg,
        card: palette.surface,
        expandedBg: 'transparent',
        well: palette.well,
        wellActive: palette.surface,
        wellActiveText: palette.text,
        primary: palette.accent,
        primaryContainer: palette.well,
        onPrimaryContainer: palette.text,
        secondaryContainer: palette.bg,
        onSecondaryContainer: palette.text,
        alertBg: palette.surface,
        alertFg: palette.text,
        updatedChipBg: 'transparent',
        text: palette.text,
        textSecondary: palette.textMuted,
        textTertiary: palette.textTertiary,
        separator: palette.sep,
        liveDot: '#34C759',
        late: palette.isDark ? '#FCA5A5' : '#D70015',
        lateBg: palette.isDark ? '#3D1E20' : '#FFE5E5',
        early: palette.isDark ? '#93C5FD' : '#0066CC',
        earlyBg: palette.isDark ? '#1A3047' : '#E3F0FF',
        onTime: palette.isDark ? '#6EE7B7' : '#1F8A3D',
        onTimeBg: palette.isDark ? '#193829' : '#E0F5E7',
        warn: '#FF9500',
        badgeRadius: 999,
        platformRadius: 999,
        platformBg: palette.isDark ? palette.surfaceAlt : palette.bg,
        platformFg: palette.text,
        emptyPlatBg: palette.isDark ? palette.well : palette.bg,
        opBoxBg: palette.isDark ? '#FFFFFF' : palette.bg,
        searchRadius: 10,
        searchBg: palette.well,
        searchHeight: 36,
        segRadius: 9,
        alertRadius: 10,
        railPast: palette.accent,
        railNext: 'rgba(60, 60, 67, 0.16)',
        stationIconBg: 'rgba(255, 59, 48, 0.12)',
        stationIconFg: '#D70015',
        skeletonBar: 'rgba(118, 118, 128, 0.14)',
      };
}

type StationTheme = ReturnType<typeof buildTheme>;

const CLIENT_BOARD_TTL_MS = 20_000;
const AUTO_REFRESH_MS = 120_000;
const SEARCH_DEBOUNCE_MS = 350;

const LOWERCASE_WORDS = new Set([
  'di',
  'del',
  'della',
  'dello',
  'dei',
  'degli',
  'delle',
  'da',
  'a',
  'in',
  'su',
  'sul',
  'sulla',
  'e',
  'al',
  'alla',
]);

const ACRONYMS = new Set([
  'FS',
  'AV',
  'FN',
  'M1',
  'M2',
  'M3',
  'M4',
  'M5',
  'SBB',
  'CFF',
  'FFS',
  'DB',
  'SNCF',
]);

const FALLBACK_STATIONS: RfiStationEntry[] = [
  { id: 1728, name: 'MILANO CENTRALE' },
  { id: 2876, name: 'TORINO PORTA NUOVA' },
  { id: 3163, name: 'TORINO PORTA SUSA' },
  { id: 2855, name: 'TORINO LINGOTTO' },
  { id: 2416, name: 'ROMA TERMINI' },
  { id: 683, name: 'BOLOGNA CENTRALE' },
  { id: 3009, name: 'VENEZIA S.LUCIA' },
  { id: 1888, name: 'NAPOLI CENTRALE' },
  { id: 1715, name: 'MILANO PORTA GARIBALDI' },
];

const BOARD_SKELETON_WIDTHS = ['52%', '66%', '44%', '60%', '54%', '70%', '48%'] as const;

const boardCache = new Map<string, RfiBoardResult>();

function formatStationName(raw: string): string {
  const cleaned = raw.trim().replace(/\s+/g, ' ');
  if (!cleaned) return '';
  return cleaned
    .split(' ')
    .map((word, idx) => {
      const upper = word.toUpperCase();
      if (ACRONYMS.has(upper)) return upper;
      const lower = word.toLowerCase();
      if (idx > 0 && LOWERCASE_WORDS.has(lower)) return lower;
      return lower
        .split('.')
        .map((part) => (part ? part.charAt(0).toUpperCase() + part.slice(1) : ''))
        .join('.');
    })
    .join(' ');
}

function formatRelativeAge(fetchedAt: number, nowMs: number): string {
  const diffSec = Math.max(0, Math.floor((nowMs - fetchedAt) / 1000));
  if (diffSec < 10) return 'Ora';
  if (diffSec < 60) return `${diffSec}s fa`;
  const diffMin = Math.floor(diffSec / 60);
  return `${diffMin} min fa`;
}

function getPlatformCategoryStyle(
  categoria: string,
  THEME: StationTheme,
  IS_ANDROID: boolean,
): { code: string; bg: string; fg: string } {
  const c = categoria
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toUpperCase()
    .replace(/['’`\s]/g, '');
  if (
    c === 'FR' ||
    c === 'FRECCIAROSSA' ||
    c === 'AV' ||
    c === 'ALTAVELOCITA' ||
    c === 'ITALO' ||
    c === 'NTV' ||
    c.startsWith('ALTAVEL')
  ) {
    const code = c === 'FRECCIAROSSA' ? 'FR' : c === 'ITALO' || c === 'NTV' ? 'AV' : c.startsWith('ALTAVEL') ? 'AV' : c;
    return { code, bg: THEME.lateBg, fg: THEME.late };
  }
  if (c === 'FA' || c === 'FRECCIARGENTO' || c === 'FB' || c === 'FRECCIABIANCA') {
    return {
      code: c === 'FRECCIARGENTO' ? 'FA' : c === 'FRECCIABIANCA' ? 'FB' : c,
      bg: IS_ANDROID ? THEME.platformBg : THEME.earlyBg,
      fg: THEME.textSecondary,
    };
  }
  if (
    c === 'RV' ||
    c === 'REGIONALEVELOCE' ||
    c === 'RE' ||
    c === 'REGIOEXPRESS' ||
    c === 'R' ||
    c === 'REG' ||
    c === 'REGIONALE'
  ) {
    const code =
      c === 'REGIONALEVELOCE'
        ? 'RV'
        : c === 'REGIOEXPRESS'
          ? 'RE'
          : c === 'REGIONALE' || c === 'REG'
            ? 'R'
            : c;
    return { code, bg: THEME.onTimeBg, fg: THEME.onTime };
  }
  if (c.startsWith('SFM') || c.startsWith('FM') || c === 'S' || /^S\d+$/.test(c) || c === 'IC' || c === 'INTERCITY') {
    const code = c.startsWith('FM') ? c.replace(/^FM/, 'SFM') : c === 'INTERCITY' ? 'IC' : c;
    return { code, bg: THEME.earlyBg, fg: THEME.early };
  }
  if (c === 'ICN' || c === 'INTERCITYNOTTE' || c === 'EN' || c === 'EURONIGHT' || c === 'NJ') {
    const code = c === 'INTERCITYNOTTE' ? 'ICN' : c === 'EURONIGHT' ? 'EN' : c;
    return {
      code,
      bg: THEME.platformBg,
      fg: THEME.text,
    };
  }
  if (c === 'MXP' || c === 'LEO') {
    return {
      code: c,
      bg: THEME.alertBg,
      fg: THEME.warn,
    };
  }
  return {
    code: (c || 'TR').slice(0, 5),
    bg: THEME.platformBg,
    fg: THEME.textSecondary,
  };
}

function getDelayDisplay(
  train: RfiTrainEntry,
  THEME: StationTheme,
): { text: string; color: string; isCancelled: boolean } | null {
  const delayRaw = (train.ritardo || '').trim();
  const isCancelled = /cancell|soppr/i.test(delayRaw);
  if (isCancelled) {
    return { text: 'Cancellato', color: THEME.late, isCancelled: true };
  }
  if (delayRaw) {
    const lower = delayRaw.toLowerCase();
    if (lower === '0' || lower === 'in orario') return null;
    const mins = parseInt(delayRaw.replace(/[^\d-]/g, ''), 10);
    if (Number.isFinite(mins)) {
      if (mins > 0) return { text: `+${mins}'`, color: THEME.late, isCancelled: false };
      if (mins < 0) return { text: `${mins}'`, color: THEME.early, isCancelled: false };
      return null;
    }
    return { text: delayRaw, color: THEME.warn, isCancelled: false };
  }
  return null;
}

interface StationMonitorScreenProps {
  visible?: boolean;
  topInset: number;
  bottomInset: number;
  initialStation?: RfiStationShortcut | null;
  onClearInitialStation?: () => void;
  onTrackTrainOnMap: (vehicleId: string, lat?: number, lon?: number) => void;
}

export const StationMonitorScreen = React.memo(function StationMonitorScreen({
  visible = true,
  topInset,
  bottomInset,
  initialStation,
  onClearInitialStation,
  onTrackTrainOnMap,
}: StationMonitorScreenProps) {
  const appActive = useAppActive();
  const { isAndroid: IS_ANDROID, palette } = usePlatformTheme();
  const THEME = useMemo(() => buildTheme(IS_ANDROID, palette), [IS_ANDROID, palette]);
  const styles = useMemo(() => createStyles(THEME, IS_ANDROID), [THEME, IS_ANDROID]);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const [featuredStations, setFeaturedStations] = useState<RfiStationEntry[]>(FALLBACK_STATIONS);
  const [query, setQuery] = useState('');
  const [suggestions, setSuggestions] = useState<RfiStationEntry[]>(FALLBACK_STATIONS);
  const [searchLoading, setSearchLoading] = useState(false);

  const [selectedStation, setSelectedStation] = useState<RfiStationEntry | null>(
    initialStation ? { id: initialStation.id, name: initialStation.name } : null,
  );
  const [arrivals, setArrivals] = useState(false);
  const [trainFilter, setTrainFilter] = useState('');
  const [depBoard, setDepBoard] = useState<RfiBoardResult | null>(null);
  const [arrBoard, setArrBoard] = useState<RfiBoardResult | null>(null);
  const [depLoading, setDepLoading] = useState(false);
  const [arrLoading, setArrLoading] = useState(false);
  const [depError, setDepError] = useState<string | null>(null);
  const [arrError, setArrError] = useState<string | null>(null);
  const [forceRefreshing, setForceRefreshing] = useState(false);
  const [selectedTrain, setSelectedTrain] = useState<RfiTrainEntry | null>(null);
  const [trackState, setTrackState] = useState<Record<string, RfiTrainTrackResponse>>({});
  const [trackLoadingNum, setTrackLoadingNum] = useState<string | null>(null);
  const [showAvvisi, setShowAvvisi] = useState(false);
  const [skeletonOpacity] = useState(() => new Animated.Value(0.5));
  const [boardWidth, setBoardWidth] = useState(() => Dimensions.get('window').width);
  const [boardSlideX] = useState(() => new Animated.Value(0));

  const depAbortRef = useRef<AbortController | null>(null);
  const arrAbortRef = useRef<AbortController | null>(null);
  const searchAbortRef = useRef<AbortController | null>(null);
  const trackAbortRef = useRef<AbortController | null>(null);
  const stationLookupAbortRef = useRef<AbortController | null>(null);
  const boardFetchedAtLocalRef = useRef<Map<string, number>>(new Map());
  const trackStateRef = useRef<Record<string, RfiTrainTrackResponse>>({});
  trackStateRef.current = trackState;
  const arrivalsRef = useRef(arrivals);
  arrivalsRef.current = arrivals;
  const boardWidthRef = useRef(boardWidth);
  boardWidthRef.current = boardWidth;
  const [swipeX] = useState(() => new Animated.Value(0));

  const animateToTab = useCallback(
    (nextArrivals: boolean) => {
      const w = Math.max(240, boardWidthRef.current);
      arrivalsRef.current = nextArrivals;
      setArrivals(nextArrivals);
      setSelectedTrain((cur) => (cur ? null : cur));
      Animated.spring(swipeX, {
        toValue: nextArrivals ? -w : 0,
        useNativeDriver: true,
        tension: 210,
        friction: 26,
      }).start();
    },
    [swipeX],
  );

  const swipePanResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => false,
        onMoveShouldSetPanResponder: (_evt, gs) =>
          Math.abs(gs.dx) > 14 && Math.abs(gs.dx) > Math.abs(gs.dy) * 1.4,
        onPanResponderMove: (_evt, gs) => {
          const w = Math.max(240, boardWidthRef.current);
          const base = arrivalsRef.current ? -w : 0;
          const raw = base + gs.dx;
          // Rubber-band resistance outside [−w, 0]
          if (raw > 0) {
            swipeX.setValue(raw * 0.22);
          } else if (raw < -w) {
            swipeX.setValue(-w + (raw + w) * 0.22);
          } else {
            swipeX.setValue(raw);
          }
        },
        onPanResponderRelease: (_evt, gs) => {
          const w = Math.max(240, boardWidthRef.current);
          const threshold = w * 0.25;
          const isArr = arrivalsRef.current;
          if (!isArr && (gs.dx < -threshold || gs.vx < -0.45)) {
            animateToTab(true);
          } else if (isArr && (gs.dx > threshold || gs.vx > 0.45)) {
            animateToTab(false);
          } else {
            Animated.spring(swipeX, {
              toValue: isArr ? -w : 0,
              useNativeDriver: true,
              tension: 200,
              friction: 24,
            }).start();
          }
        },
        onPanResponderTerminate: () => {
          const w = Math.max(240, boardWidthRef.current);
          Animated.spring(swipeX, {
            toValue: arrivalsRef.current ? -w : 0,
            useNativeDriver: true,
            tension: 200,
            friction: 24,
          }).start();
        },
      }),
    [animateToTab, swipeX],
  );

  const selectStation = useCallback(
    (st: RfiStationEntry) => {
      depAbortRef.current?.abort();
      arrAbortRef.current?.abort();
      setDepBoard(null);
      setArrBoard(null);
      setDepError(null);
      setArrError(null);
      setDepLoading(true);
      setArrLoading(true);
      setForceRefreshing(false);
      setSelectedTrain(null);
      setTrainFilter('');
      setShowAvvisi(false);
      setArrivals(false);
      swipeX.setValue(0);
      boardSlideX.setValue(0);
      setSelectedStation(st);
    },
    [boardSlideX, swipeX],
  );

  const handleChangeStation = useCallback(() => {
    depAbortRef.current?.abort();
    arrAbortRef.current?.abort();
    trackAbortRef.current?.abort();
    setSelectedStation(null);
    setDepBoard(null);
    setArrBoard(null);
    setDepError(null);
    setArrError(null);
    setDepLoading(false);
    setArrLoading(false);
    setForceRefreshing(false);
    setSelectedTrain(null);
    setTrainFilter('');
    setShowAvvisi(false);
    onClearInitialStation?.();
  }, [onClearInitialStation]);

  // System back swipe / hardware back button (only when visible)
  useEffect(() => {
    if (!visible) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (selectedTrain) {
        setSelectedTrain(null);
        return true;
      }
      if (selectedStation) {
        handleChangeStation();
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [visible, handleChangeStation, selectedStation, selectedTrain]);

  const handleOpenStationByName = useCallback(
    (rawName: string) => {
      const clean = rawName.trim();
      if (!clean) return;
      const targetNorm = clean.toLowerCase();
      // Immediate check against already-loaded stations list
      const localMatch = [...featuredStations, ...suggestions].find(
        (st) => st.name.trim().toLowerCase() === targetNorm,
      );
      if (localMatch) {
        selectStation(localMatch);
        return;
      }

      stationLookupAbortRef.current?.abort();
      const ac = new AbortController();
      stationLookupAbortRef.current = ac;
      fetch(`${API_HTTP_BASE}/api/rfi/stations?q=${encodeURIComponent(clean)}&limit=6`, {
        signal: ac.signal,
      })
        .then((r) => (r.ok ? r.json() : { stations: [] }))
        .then((data: { stations?: RfiStationEntry[] }) => {
          if (ac.signal.aborted) return;
          const list = Array.isArray(data.stations) ? data.stations : [];
          if (list.length === 0) return;
          const exact = list.find((st) => st.name.trim().toLowerCase() === targetNorm);
          const contains = list.find((st) => st.name.trim().toLowerCase().includes(targetNorm));
          selectStation(exact ?? contains ?? list[0]);
        })
        .catch(() => {});
    },
    [featuredStations, selectStation, suggestions],
  );

  useEffect(() => {
    return () => {
      stationLookupAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (initialStation) {
      selectStation({ id: initialStation.id, name: initialStation.name });
    }
  }, [initialStation, selectStation]);

  useEffect(() => {
    const ac = new AbortController();
    fetch(`${API_HTTP_BASE}/api/rfi/stations?limit=12`, { signal: ac.signal })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((data: { stations?: RfiStationEntry[] }) => {
        if (Array.isArray(data.stations) && data.stations.length > 0) {
          setFeaturedStations(data.stations);
          setSuggestions((prev) => (prev === FALLBACK_STATIONS ? data.stations! : prev));
        }
      })
      .catch(() => {});
    return () => ac.abort();
  }, []);

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      setSuggestions(featuredStations);
      setSearchLoading(false);
      return;
    }

    setSearchLoading(true);
    const timer = setTimeout(() => {
      searchAbortRef.current?.abort();
      const ac = new AbortController();
      searchAbortRef.current = ac;
      fetch(
        `${API_HTTP_BASE}/api/rfi/stations?q=${encodeURIComponent(trimmed)}&limit=24`,
        { signal: ac.signal },
      )
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
        .then((data: { stations?: RfiStationEntry[] }) => {
          setSuggestions(Array.isArray(data.stations) ? data.stations : []);
        })
        .catch((err: unknown) => {
          if ((err as { name?: string })?.name !== 'AbortError') {
            setSuggestions([]);
          }
        })
        .finally(() => {
          if (!ac.signal.aborted) setSearchLoading(false);
        });
    }, SEARCH_DEBOUNCE_MS);

    return () => {
      clearTimeout(timer);
      searchAbortRef.current?.abort();
    };
  }, [query, featuredStations]);

  const fetchBoard = useCallback(async (placeId: number, isArrivals: boolean, force = false, silent = false) => {
    const key = `${placeId}:${isArrivals ? '1' : '0'}`;
    const cached = boardCache.get(key);
    const localCachedAt = boardFetchedAtLocalRef.current.get(key) ?? 0;
    const setTargetBoard = isArrivals ? setArrBoard : setDepBoard;
    const setTargetLoading = isArrivals ? setArrLoading : setDepLoading;
    const setTargetError = isArrivals ? setArrError : setDepError;
    const abortRef = isArrivals ? arrAbortRef : depAbortRef;

    if (!force && cached && Date.now() - localCachedAt < CLIENT_BOARD_TTL_MS) {
      setTargetBoard(cached);
      setTargetError(null);
      setTargetLoading(false);
      return;
    }

    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    if (!silent) {
      setTargetLoading(true);
      setTargetError(null);
    }

    try {
      const refreshParam = force ? '&refresh=1' : '';
      const res = await fetch(
        `${API_HTTP_BASE}/api/rfi/monitor?placeId=${placeId}&arrivals=${isArrivals ? 'true' : 'false'}${refreshParam}`,
        { signal: ac.signal },
      );
      if (!res.ok) {
        const errBody = await res.json().catch(() => null);
        throw new Error(errBody?.error || `Errore server (${res.status})`);
      }
      const data: RfiBoardResult = await res.json();
      if (ac.signal.aborted) return;
      const normalized: RfiBoardResult = {
        ...data,
        placeId: data.placeId || placeId,
        fetchedAt: typeof data.fetchedAt === 'number' ? data.fetchedAt : Date.now(),
      };
      boardCache.set(key, normalized);
      boardFetchedAtLocalRef.current.set(key, Date.now());
      if (boardCache.size > 16) {
        const firstKey = boardCache.keys().next().value;
        if (firstKey) {
          boardCache.delete(firstKey);
          boardFetchedAtLocalRef.current.delete(firstKey);
        }
      }
      setTargetBoard(normalized);
      setTargetError(null);
    } catch (err: unknown) {
      if ((err as { name?: string })?.name === 'AbortError' || ac.signal.aborted) return;
      if (!silent) {
        setTargetError(err instanceof Error ? err.message : 'Impossibile caricare il tabellone');
      }
    } finally {
      if (!ac.signal.aborted) {
        setTargetLoading(false);
      }
    }
  }, []);

  const fetchBothBoards = useCallback(
    async (placeId: number, force = false, silent = false) => {
      if (force && !silent) setForceRefreshing(true);
      await Promise.all([
        fetchBoard(placeId, false, force, silent),
        fetchBoard(placeId, true, force, silent),
      ]);
      if (force && !silent) setForceRefreshing(false);
    },
    [fetchBoard],
  );

  const selectedStationId = selectedStation?.id ?? null;

  useEffect(() => {
    if (selectedStationId === null || !visible || !appActive) return;
    // Fetch both Partenze and Arrivi asynchronously in parallel for instant 2-page carousel swipe!
    void fetchBothBoards(selectedStationId, false, false);
    const id = setInterval(() => {
      // Silent refresh in background so the list never flashes into skeleton or resets scroll
      void fetchBothBoards(selectedStationId, true, true);
    }, AUTO_REFRESH_MS);
    const tickId = setInterval(() => {
      setNowMs(Date.now());
    }, 15_000);
    return () => {
      clearInterval(id);
      clearInterval(tickId);
      depAbortRef.current?.abort();
      arrAbortRef.current?.abort();
    };
  }, [selectedStationId, visible, appActive, fetchBothBoards]);

  const fetchTrainTrack = useCallback((num: string, force = false) => {
    const cleanNum = num.trim();
    if (!cleanNum) return;
    if (!force && trackStateRef.current[cleanNum]) return;

    trackAbortRef.current?.abort();
    const ac = new AbortController();
    trackAbortRef.current = ac;
    setTrackLoadingNum(cleanNum);

    fetch(`${API_HTTP_BASE}/api/rfi/train-track?numero=${encodeURIComponent(cleanNum)}`, {
      signal: ac.signal,
    })
      .then((r) => (r.ok ? r.json() : { found: false }))
      .then((data: RfiTrainTrackResponse) => {
        if (!ac.signal.aborted) {
          setTrackState((prev) => {
            const keys = Object.keys(prev);
            if (keys.length >= 40) {
              const next = { ...prev };
              delete next[keys[0]];
              next[cleanNum] = data;
              return next;
            }
            return { ...prev, [cleanNum]: data };
          });
        }
      })
      .catch((err: unknown) => {
        if ((err as { name?: string })?.name !== 'AbortError' && !ac.signal.aborted) {
          setTrackState((prev) => ({ ...prev, [cleanNum]: { found: false } }));
        }
      })
      .finally(() => {
        if (!ac.signal.aborted) setTrackLoadingNum(null);
      });
  }, []);

  const selectedTrainNum = selectedTrain?.numero ?? null;
  useEffect(() => {
    if (!selectedTrainNum) return;
    fetchTrainTrack(selectedTrainNum);
    return () => trackAbortRef.current?.abort();
  }, [selectedTrainNum, fetchTrainTrack]);

  const validDepBoard =
    depBoard && selectedStation && depBoard.placeId === selectedStation.id ? depBoard : null;
  const validArrBoard =
    arrBoard && selectedStation && arrBoard.placeId === selectedStation.id ? arrBoard : null;
  const activeBoard = arrivals ? validArrBoard : validDepBoard;

  const showDepSkeleton = (depLoading && !validDepBoard) || forceRefreshing;
  const showArrSkeleton = (arrLoading && !validArrBoard) || forceRefreshing;
  const showBoardSkeleton = showDepSkeleton || showArrSkeleton;

  useEffect(() => {
    if (!showBoardSkeleton) {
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
  }, [showBoardSkeleton, skeletonOpacity]);

  const handleSelectTrain = useCallback(
    (train: RfiTrainEntry) => {
      if (!trackState[train.numero]) {
        setTrackLoadingNum(train.numero);
      }
      setSelectedTrain(train);
    },
    [trackState],
  );

  const filterList = useCallback(
    (list: RfiTrainEntry[] | undefined) => {
      const items = list ?? [];
      const q = trainFilter.trim().toLowerCase();
      if (!q) return items;
      return items.filter(
        (t) =>
          t.numero.toLowerCase().includes(q) ||
          t.destinazione.toLowerCase().includes(q) ||
          t.categoria.toLowerCase().includes(q) ||
          t.vettore.toLowerCase().includes(q),
      );
    },
    [trainFilter],
  );

  const filteredDepTrains = useMemo(
    () => filterList(validDepBoard?.trains),
    [filterList, validDepBoard?.trains],
  );
  const filteredArrTrains = useMemo(
    () => filterList(validArrBoard?.trains),
    [filterList, validArrBoard?.trains],
  );

  const bottomPad = Math.max(114, bottomInset + 96);

  const renderTrainRowForPage = useCallback(
    (
      train: RfiTrainEntry,
      index: number,
      totalCount: number,
      isArrPage: boolean,
    ) => {
      const catStyle = getPlatformCategoryStyle(train.categoria, THEME, IS_ANDROID);
      const delayInfo = getDelayDisplay(train, THEME);
      const isCancelled = Boolean(delayInfo?.isCancelled);
      const isFirst = index === 0;
      const isLast = index === totalCount - 1;
      const opLogo = resolveOperatorLogo({
        operator: train.vettore,
        line: `${train.categoria} ${train.numero}`,
        vehicleType: 'train',
      });
      const opIcon = getBundledOperatorIcon(opLogo?.key);
      const isFullBleedOp =
        opLogo?.key === 'italo' || opLogo?.key === 'frecciarossa' || opLogo?.key === 'trenord';
      const isWideOp = opLogo?.key === 'intercity';
      const hasPlatform = Boolean(train.binario && train.binario.trim() !== '—');

      return (
        <View
          style={[
            IS_ANDROID ? styles.m3TrainCard : styles.iosTrainRowWrap,
            IS_ANDROID && isFirst && styles.m3First,
            IS_ANDROID && isLast && styles.m3Last,
            !IS_ANDROID && isFirst && styles.iosFirst,
            !IS_ANDROID && isLast && styles.iosLast,
          ]}
        >
          <Pressable
            onPress={() => {
              if (arrivalsRef.current !== isArrPage) animateToTab(isArrPage);
              handleSelectTrain(train);
            }}
            android_ripple={IS_ANDROID ? { color: 'rgba(128, 128, 128, 0.10)' } : undefined}
            style={({ pressed }) => [
              styles.rowPressable,
              !IS_ANDROID && pressed && styles.iosRowPressed,
            ]}
          >
            {/* Screenshot layout: Rounded Op Box + Overlapping Category Pill | Destination + Meta | Time + Platform */}
            <View style={styles.rowMain}>
              <View style={styles.opBadgeWrap}>
                <View style={styles.opLogoBox}>
                  {opIcon ? (
                    <Image
                      source={opIcon}
                      style={[
                        styles.opIconMain,
                        isWideOp && styles.opIconWide,
                        isFullBleedOp && styles.opIconFullBleed,
                      ]}
                      resizeMode={isFullBleedOp ? 'cover' : 'contain'}
                    />
                  ) : (
                    <TrainFront size={17} color={THEME.textSecondary} />
                  )}
                </View>
                <View style={[styles.catPillOverlay, { backgroundColor: catStyle.bg }]}>
                  <Text numberOfLines={1} style={[styles.catBadgeText, { color: catStyle.fg }]}>
                    {catStyle.code}
                  </Text>
                </View>
              </View>

              <View style={styles.trainLeft}>
                <Text
                  numberOfLines={1}
                  style={[styles.destination, isCancelled && styles.cancelledStrike]}
                >
                  {formatStationName(train.destinazione) || train.destinazione}
                </Text>

                <View style={styles.metaRow}>
                  <Text style={styles.trainNum}>{train.numero}</Text>
                  {train.inPartenza && !isCancelled && (
                    <View style={styles.statusLive}>
                      <Text style={styles.metaDot}>·</Text>
                      <View style={styles.statusDot} />
                      <Text style={styles.statusLiveText}>
                        {isArrPage ? 'In arrivo' : 'In partenza'}
                      </Text>
                    </View>
                  )}
                  {delayInfo && (
                    <Text style={[styles.delayInline, { color: delayInfo.color }]}>
                      {delayInfo.text}
                    </Text>
                  )}
                </View>
              </View>

              <View style={styles.trainRight}>
                <Text style={[styles.timeText, isCancelled && styles.cancelledStrike]}>
                  {train.orario}
                </Text>
                {hasPlatform ? (
                  <View style={styles.platformAssigned}>
                    <Text style={styles.platformAssignedText}>Bin. {train.binario}</Text>
                  </View>
                ) : (
                  <View style={styles.platformEmptyPill}>
                    <Text style={styles.platformEmpty}>—</Text>
                  </View>
                )}
              </View>
            </View>
          </Pressable>

          {/* iOS inset hairline separator */}
          {!IS_ANDROID && !isLast && <View style={styles.iosSeparator} />}
        </View>
      );
    },
    [IS_ANDROID, THEME, animateToTab, handleSelectTrain, styles],
  );

  // Station Picker View (matching same platform theme)
  if (!selectedStation) {
    return (
      <View style={[styles.root, { paddingTop: Math.max(12, topInset + 6) }]}>
        <View style={styles.pickerHeader}>
          <Text style={styles.stationTitle}>Stazioni</Text>
          <View style={styles.searchWrap}>
            <Search size={IS_ANDROID ? 17 : 15} color={THEME.textSecondary} />
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder={IS_ANDROID ? 'Cerca stazione RFI...' : 'Cerca stazione RFI'}
              placeholderTextColor={THEME.textSecondary}
              returnKeyType="search"
              style={styles.searchInput}
            />
            {searchLoading ? (
              <ActivityIndicator size="small" color={THEME.primary} />
            ) : query.length > 0 ? (
              <Pressable onPress={() => setQuery('')} hitSlop={8}>
                <X size={16} color={THEME.textSecondary} />
              </Pressable>
            ) : null}
          </View>
        </View>

        <ScrollView
          style={styles.scroll}
          contentContainerStyle={[styles.scrollContent, { paddingBottom: bottomPad }]}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          <Text style={styles.sectionLabel}>
            {query.trim() ? 'Risultati' : 'Stazioni principali'}
          </Text>
          {suggestions.length === 0 ? (
            <View style={styles.emptyCard}>
              <Text style={styles.emptyText}>Nessuna stazione trovata</Text>
            </View>
          ) : (
            <View style={IS_ANDROID ? styles.m3ListGap : styles.iosGroupedList}>
              {suggestions.map((st, idx) => {
                const isFirst = idx === 0;
                const isLast = idx === suggestions.length - 1;
                return (
                  <View
                    key={st.id}
                    style={[
                      IS_ANDROID ? styles.m3TrainCard : styles.iosTrainRowWrap,
                      IS_ANDROID && isFirst && styles.m3First,
                      IS_ANDROID && isLast && styles.m3Last,
                    ]}
                  >
                    <Pressable
                      onPress={() => selectStation(st)}
                      android_ripple={IS_ANDROID ? { color: palette.accentSoft } : undefined}
                      style={({ pressed }) => [
                        styles.stationPickerRow,
                        !IS_ANDROID && pressed && styles.iosRowPressed,
                      ]}
                    >
                      <View style={styles.stationIcon}>
                        <TrainFront size={16} color={THEME.stationIconFg} />
                      </View>
                      <Text numberOfLines={1} style={styles.stationName}>
                        {formatStationName(st.name)}
                      </Text>
                      <ChevronRight size={16} color={THEME.textTertiary} />
                    </Pressable>
                    {!IS_ANDROID && !isLast && <View style={styles.iosSeparator} />}
                  </View>
                );
              })}
            </View>
          )}
        </ScrollView>
      </View>
    );
  }

  // Live Station Board View
  const stationTitle = formatStationName(activeBoard?.stationName || selectedStation.name);
  const avvisiList = activeBoard?.avvisi ?? [];

  if (selectedTrain) {
    return (
      <TrainDetailView
        topInset={topInset}
        bottomInset={bottomInset}
        stationName={stationTitle}
        arrivals={arrivals}
        train={selectedTrain}
        trackInfo={trackState[selectedTrain.numero]}
        loadingTrack={trackLoadingNum === selectedTrain.numero}
        updatedAt={activeBoard ? formatRelativeAge(activeBoard.fetchedAt, nowMs) : null}
        onBack={() => setSelectedTrain(null)}
        onRefresh={() => {
          fetchTrainTrack(selectedTrain.numero, true);
          void fetchBothBoards(selectedStation.id, true);
        }}
        onOpenStation={handleOpenStationByName}
        onTrackOnMap={onTrackTrainOnMap}
      />
    );
  }

  return (
    <View style={[styles.root, { backgroundColor: palette.bg }]}>
      <Animated.View
        style={[
          styles.root,
          {
            paddingTop: Math.max(12, topInset + 6),
            transform: [{ translateX: boardSlideX }],
          },
        ]}
      >
      <View style={styles.boardTopPad}>
        {/* Top Bar: iOS borderless < Stazioni vs M3 pill ← Cambia stazione */}
        <View style={styles.topbar}>
          {IS_ANDROID ? (
            <Pressable
              onPress={handleChangeStation}
              style={({ pressed }) => [styles.m3BackPill, pressed && { opacity: 0.78 }]}
              accessibilityRole="button"
              accessibilityLabel="Cambia stazione"
            >
              <ArrowLeft size={16} color={THEME.text} />
              <Text style={styles.m3BackPillText}>Cambia stazione</Text>
            </Pressable>
          ) : (
            <Pressable
              onPress={handleChangeStation}
              style={({ pressed }) => [styles.iosBackBtn, pressed && { opacity: 0.65 }]}
              accessibilityRole="button"
              accessibilityLabel="Torna a Stazioni"
            >
              <ChevronLeft size={22} color={THEME.primary} />
              <Text style={styles.iosBackText}>Stazioni</Text>
            </Pressable>
          )}

          <Pressable
            onPress={() => {
              void fetchBothBoards(selectedStation.id, true);
            }}
            style={({ pressed }) => [styles.refreshBtn, pressed && { opacity: 0.75 }]}
            accessibilityRole="button"
            accessibilityLabel="Aggiorna"
          >
            <RefreshCw size={IS_ANDROID ? 17 : 15} color={THEME.onPrimaryContainer} />
          </Pressable>
        </View>

        {/* Station Header */}
        <Pressable onPress={handleChangeStation} style={styles.headerRow}>
          <Text numberOfLines={2} style={styles.stationTitle}>
            {stationTitle}
          </Text>
          {activeBoard ? (
            <View style={IS_ANDROID ? styles.m3UpdatedChip : undefined}>
              <Text style={styles.updatedText}>
                {formatRelativeAge(activeBoard.fetchedAt, nowMs)}
              </Text>
            </View>
          ) : null}
        </Pressable>

        {/* Animated Segmented Control: Partenze | Arrivi */}
        <View style={styles.segmentedWrap}>
          <AnimatedSegmentedControl
            options={[
              { id: 'dep', label: 'Partenze' },
              { id: 'arr', label: 'Arrivi' },
            ]}
            value={arrivals ? 'arr' : 'dep'}
            onChange={(id) => {
              const nextArrivals = id === 'arr';
              if (nextArrivals === arrivals) return;
              animateToTab(nextArrivals);
            }}
            isAndroid={IS_ANDROID}
            progress={swipeX.interpolate({
              inputRange: [-Math.max(1, boardWidth), 0],
              outputRange: [1, 0],
              extrapolate: 'clamp',
            })}
            trackBg={THEME.well}
            activeBg={THEME.wellActive}
            activeTextColor={THEME.wellActiveText}
            inactiveTextColor={IS_ANDROID ? THEME.textSecondary : THEME.text}
            height={IS_ANDROID ? 44 : 34}
            radius={THEME.segRadius}
          />
        </View>

        {/* Search Input */}
        <View style={styles.searchWrap}>
          <Search size={IS_ANDROID ? 17 : 15} color={THEME.textSecondary} />
          <TextInput
            value={trainFilter}
            onChangeText={setTrainFilter}
            placeholder={
              IS_ANDROID ? 'Filtra treno o destinazione...' : 'Filtra treno o destinazione'
            }
            placeholderTextColor={THEME.textSecondary}
            style={styles.searchInput}
          />
          {trainFilter.length > 0 ? (
            <Pressable onPress={() => setTrainFilter('')} hitSlop={8}>
              <X size={15} color={THEME.textSecondary} />
            </Pressable>
          ) : null}
        </View>

        {/* Pinned station alerts banner (never slides with Partenze/Arrivi carousel) */}
        {avvisiList.length > 0 && (
          <View style={[styles.alertCard, { marginTop: 10, marginBottom: 0 }]}>
            <Pressable
              onPress={() => setShowAvvisi((v) => !v)}
              style={styles.alertHeader}
            >
              <View style={styles.alertLeft}>
                {IS_ANDROID ? (
                  <AlertTriangle size={16} color={THEME.alertFg} />
                ) : (
                  <View style={styles.iosAlertIcon}>
                    <Text style={styles.iosAlertIconText}>!</Text>
                  </View>
                )}
                <Text style={styles.alertTitle}>
                  Avvisi stazione ({avvisiList.length})
                </Text>
              </View>
              {showAvvisi ? (
                <ChevronUp size={16} color={IS_ANDROID ? THEME.alertFg : THEME.textTertiary} />
              ) : (
                <ChevronDown size={16} color={IS_ANDROID ? THEME.alertFg : THEME.textTertiary} />
              )}
            </Pressable>
            {showAvvisi && (
              <View style={styles.alertBody}>
                {avvisiList.map((txt, idx) => (
                  <Text key={idx} style={styles.alertBodyText}>
                    {txt}
                  </Text>
                ))}
              </View>
            )}
          </View>
        )}
      </View>

      <View
        style={styles.boardSwipeArea}
        onLayout={(e) => {
          const w = e.nativeEvent.layout.width;
          if (w > 0 && Math.abs(w - boardWidth) > 1) {
            setBoardWidth(w);
            boardWidthRef.current = w;
            swipeX.setValue(arrivalsRef.current ? -w : 0);
          }
        }}
        {...swipePanResponder.panHandlers}
      >
        <Animated.View
          renderToHardwareTextureAndroid
          style={[
            styles.carouselTrack,
            {
              width: boardWidth * 2,
              transform: [{ translateX: swipeX }],
            },
          ]}
        >
          {([false, true] as const).map((isArrPage) => {
            const pageBoard = isArrPage ? validArrBoard : validDepBoard;
            const pageError = isArrPage ? arrError : depError;
            const pageSkeleton = isArrPage ? showArrSkeleton : showDepSkeleton;
            const pageTrains = isArrPage ? filteredArrTrains : filteredDepTrains;
            const pageAvvisi = pageBoard?.avvisi ?? [];

            return (
              <View key={isArrPage ? 'arr' : 'dep'} style={{ width: boardWidth, flex: 1 }}>
                {pageSkeleton ? (
                  <ScrollView
                    style={styles.scroll}
                    contentContainerStyle={[styles.scrollContent, { paddingBottom: bottomPad }]}
                    showsVerticalScrollIndicator={false}
                    scrollEnabled={false}
                    accessibilityLabel="Caricamento tabellone"
                  >
                    <View style={IS_ANDROID ? styles.m3ListGap : styles.iosGroupedList}>
                      {BOARD_SKELETON_WIDTHS.map((destWidth, idx) => {
                        const isFirst = idx === 0;
                        const isLast = idx === BOARD_SKELETON_WIDTHS.length - 1;
                        return (
                          <View
                            key={idx}
                            style={[
                              IS_ANDROID ? styles.m3TrainCard : styles.iosTrainRowWrap,
                              IS_ANDROID && isFirst && styles.m3First,
                              IS_ANDROID && isLast && styles.m3Last,
                              !IS_ANDROID && isFirst && styles.iosFirst,
                              !IS_ANDROID && isLast && styles.iosLast,
                            ]}
                          >
                            <Animated.View style={[styles.rowPressable, { opacity: skeletonOpacity }]}>
                              <View style={styles.rowMain}>
                                <View style={styles.trainLeft}>
                                  <View style={[styles.skelDest, { width: destWidth }]} />
                                  <View style={styles.skelMetaRow}>
                                    <View style={styles.skelBadge} />
                                    <View style={styles.skelNum} />
                                  </View>
                                </View>
                                <View style={styles.trainRight}>
                                  <View style={styles.skelTime} />
                                  <View style={styles.skelPlatform} />
                                </View>
                              </View>
                            </Animated.View>
                            {!IS_ANDROID && !isLast && <View style={styles.iosSeparator} />}
                          </View>
                        );
                      })}
                    </View>
                  </ScrollView>
                ) : pageError && !pageBoard ? (
                  <View style={styles.centeredState}>
                    <Text style={styles.errorText}>{pageError}</Text>
                    <Pressable
                      onPress={() => void fetchBoard(selectedStation.id, isArrPage, true)}
                      style={styles.retryBtn}
                    >
                      <Text style={styles.retryText}>Riprova</Text>
                    </Pressable>
                  </View>
                ) : (
                  <FlatList
                    data={pageTrains}
                    renderItem={({ item, index }) =>
                      renderTrainRowForPage(item, index, pageTrains.length, isArrPage)
                    }
                    keyExtractor={(item, idx) => `${isArrPage ? 'a' : 'd'}-${item.numero}-${item.orario}-${idx}`}
                    style={styles.scroll}
                    contentContainerStyle={[styles.scrollContent, { paddingBottom: bottomPad }]}
                    showsVerticalScrollIndicator={false}
                    initialNumToRender={16}
                    maxToRenderPerBatch={16}
                    windowSize={6}
                    refreshControl={
                      <RefreshControl
                        refreshing={forceRefreshing}
                        onRefresh={() => void fetchBothBoards(selectedStation.id, true, false)}
                        tintColor={THEME.primary}
                        colors={[THEME.primary]}
                      />
                    }
                    ListEmptyComponent={
                      <View style={styles.emptyCard}>
                        <Text style={styles.emptyText}>
                          {trainFilter.trim()
                            ? 'Nessun treno trovato'
                            : `Nessun treno in ${isArrPage ? 'arrivo' : 'partenza'} al momento`}
                        </Text>
                      </View>
                    }
                  />
                )}
              </View>
            );
          })}
        </Animated.View>
      </View>
      </Animated.View>
    </View>
  );
});

function createStyles(THEME: StationTheme, IS_ANDROID: boolean) {
  return StyleSheet.create({
  root: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 35,
    backgroundColor: THEME.bg,
  },
  pickerHeader: {
    paddingHorizontal: 16,
    paddingBottom: 10,
    gap: 10,
  },
  boardTopPad: {
    paddingHorizontal: 16,
    paddingBottom: 10,
  },
  topbar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: IS_ANDROID ? 10 : 8,
  },
  iosBackBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    marginLeft: -6,
    paddingVertical: 4,
  },
  iosBackText: {
    fontFamily: LIQUID_FONT,
    fontSize: 16,
    fontWeight: '400',
    color: THEME.primary,
  },
  m3BackPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    height: 36,
    paddingLeft: 10,
    paddingRight: 14,
    borderRadius: 999,
    backgroundColor: THEME.well,
  },
  m3BackPillText: {
    fontFamily: LIQUID_FONT,
    fontSize: 13,
    fontWeight: '600',
    color: THEME.text,
  },
  refreshBtn: {
    width: IS_ANDROID ? 38 : 34,
    height: IS_ANDROID ? 38 : 34,
    borderRadius: 999,
    backgroundColor: THEME.primaryContainer,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: IS_ANDROID ? 'flex-end' : 'baseline',
    justifyContent: 'space-between',
    gap: 8,
    paddingHorizontal: IS_ANDROID ? 4 : 0,
    marginBottom: IS_ANDROID ? 14 : 12,
  },
  stationTitle: {
    flex: 1,
    fontFamily: LIQUID_FONT,
    fontSize: IS_ANDROID ? 25 : 24,
    fontWeight: IS_ANDROID ? '800' : '700',
    letterSpacing: IS_ANDROID ? -0.6 : -0.5,
    color: THEME.text,
    lineHeight: IS_ANDROID ? 28 : 28,
  },
  m3UpdatedChip: {
    backgroundColor: THEME.updatedChipBg,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
  },
  updatedText: {
    fontFamily: LIQUID_FONT,
    fontSize: 11,
    fontWeight: IS_ANDROID ? '600' : '400',
    color: THEME.textSecondary,
    fontVariant: ['tabular-nums'],
  },
  segmentedWrap: {
    marginBottom: 10,
  },
  segmented: {
    flexDirection: 'row',
    backgroundColor: THEME.well,
    padding: IS_ANDROID ? 4 : 2,
    borderRadius: THEME.segRadius,
    gap: IS_ANDROID ? 4 : 0,
    marginBottom: 10,
  },
  segBtn: {
    flex: 1,
    height: IS_ANDROID ? 36 : 30,
    borderRadius: IS_ANDROID ? 999 : 7,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segBtnActive: {
    backgroundColor: THEME.wellActive,
    ...(IS_ANDROID
      ? null
      : {
          shadowColor: '#000000',
          shadowOpacity: 0.12,
          shadowRadius: 3,
          shadowOffset: { width: 0, height: 1 },
        }),
  },
  segText: {
    fontFamily: LIQUID_FONT,
    fontSize: 13,
    fontWeight: IS_ANDROID ? '700' : '600',
    color: IS_ANDROID ? THEME.textSecondary : THEME.text,
  },
  segTextActive: {
    color: THEME.wellActiveText,
  },
  searchWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    height: THEME.searchHeight,
    borderRadius: THEME.searchRadius,
    backgroundColor: THEME.searchBg,
    paddingHorizontal: IS_ANDROID ? 14 : 10,
  },
  searchInput: {
    flex: 1,
    fontFamily: LIQUID_FONT,
    fontSize: IS_ANDROID ? 14 : 15,
    fontWeight: IS_ANDROID ? '500' : '400',
    color: THEME.text,
    paddingVertical: 0,
  },
  scroll: {
    flex: 1,
  },
  boardSwipeArea: {
    flex: 1,
    position: 'relative',
    overflow: 'hidden',
  },
  carouselTrack: {
    flex: 1,
    flexDirection: 'row',
  },
  scrollContent: {
    paddingHorizontal: 16,
    paddingTop: 2,
  },
  sectionLabel: {
    fontFamily: LIQUID_FONT,
    fontSize: 12,
    fontWeight: '600',
    color: THEME.textSecondary,
    paddingHorizontal: 4,
    marginBottom: 8,
  },
  alertCard: {
    backgroundColor: THEME.alertBg,
    borderRadius: THEME.alertRadius,
    marginBottom: 12,
    overflow: 'hidden',
  },
  alertHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: IS_ANDROID ? 14 : 12,
    paddingVertical: 10,
  },
  alertLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  iosAlertIcon: {
    width: 20,
    height: 20,
    borderRadius: 6,
    backgroundColor: 'rgba(255, 149, 0, 0.12)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  iosAlertIconText: {
    fontFamily: LIQUID_FONT,
    fontSize: 12,
    fontWeight: '700',
    color: '#FF9500',
  },
  alertTitle: {
    fontFamily: LIQUID_FONT,
    fontSize: 13,
    fontWeight: IS_ANDROID ? '700' : '500',
    color: THEME.alertFg,
  },
  alertBody: {
    paddingHorizontal: IS_ANDROID ? 38 : 40,
    paddingBottom: 12,
    gap: 5,
  },
  alertBodyText: {
    fontFamily: LIQUID_FONT,
    fontSize: 12,
    lineHeight: 17,
    color: IS_ANDROID ? THEME.alertFg : THEME.textSecondary,
  },
  // List container styles
  m3ListGap: {
    gap: 3,
  },
  iosGroupedList: {
    backgroundColor: THEME.card,
    borderRadius: 14,
    overflow: 'hidden',
  },
  m3TrainCard: {
    backgroundColor: THEME.card,
    borderRadius: 8,
    marginBottom: 2.5,
    overflow: 'hidden',
  },
  m3First: {
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
  },
  m3Last: {
    borderBottomLeftRadius: 24,
    borderBottomRightRadius: 24,
  },
  m3Expanded: {
    borderRadius: 20,
    marginVertical: 4,
  },
  iosTrainRowWrap: {
    backgroundColor: THEME.card,
  },
  iosFirst: {
    borderTopLeftRadius: 14,
    borderTopRightRadius: 14,
  },
  iosLast: {
    borderBottomLeftRadius: 14,
    borderBottomRightRadius: 14,
  },
  iosSeparator: {
    height: StyleSheet.hairlineWidth,
    marginLeft: 14,
    backgroundColor: THEME.separator,
  },
  rowPressable: {
    paddingHorizontal: IS_ANDROID ? 14 : 13,
    paddingVertical: IS_ANDROID ? 9 : 8,
  },
  iosRowPressed: {
    backgroundColor: 'rgba(0, 0, 0, 0.03)',
  },
  rowMain: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  trainLeft: {
    flex: 1,
    minWidth: 0,
  },
  destination: {
    fontFamily: LIQUID_FONT,
    fontSize: 15.5,
    fontWeight: IS_ANDROID ? '700' : '600',
    letterSpacing: -0.3,
    color: THEME.text,
    marginBottom: IS_ANDROID ? 2.5 : 2,
  },
  cancelledStrike: {
    textDecorationLine: 'line-through',
    color: THEME.late,
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
  },
  opBadgeWrap: {
    width: 42,
    alignItems: 'center',
    justifyContent: 'flex-start',
    paddingBottom: 4,
  },
  opLogoBox: {
    width: 38,
    height: 38,
    borderRadius: 11,
    backgroundColor: THEME.opBoxBg,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  opIconMain: {
    width: 28,
    height: 22,
  },
  opIconWide: {
    width: 33,
    height: 20,
  },
  opIconFullBleed: {
    width: 38,
    height: 38,
    borderRadius: 11,
  },
  catPillOverlay: {
    marginTop: -8,
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 999,
    borderWidth: 1.5,
    borderColor: THEME.card,
    minWidth: 26,
    alignItems: 'center',
    justifyContent: 'center',
  },
  metaDot: {
    fontFamily: LIQUID_FONT,
    fontSize: 12,
    color: THEME.textTertiary,
    marginRight: 2,
  },
  platformEmptyPill: {
    backgroundColor: THEME.emptyPlatBg,
    paddingHorizontal: 10,
    paddingVertical: IS_ANDROID ? 2 : 1.5,
    borderRadius: 999,
  },
  catBadge: {
    paddingHorizontal: IS_ANDROID ? 8 : 6,
    paddingVertical: IS_ANDROID ? 2 : 1.5,
    borderRadius: THEME.badgeRadius,
  },
  catBadgeText: {
    fontFamily: LIQUID_FONT,
    fontSize: 9.5,
    fontWeight: IS_ANDROID ? '800' : '700',
    letterSpacing: 0.2,
  },
  opIconMini: {
    width: 18,
    height: 11,
  },
  trainNum: {
    fontFamily: LIQUID_FONT,
    fontSize: 12,
    fontWeight: IS_ANDROID ? '600' : '500',
    color: THEME.textSecondary,
    fontVariant: ['tabular-nums'],
  },
  statusLive: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  statusDot: {
    width: IS_ANDROID ? 7 : 6,
    height: IS_ANDROID ? 7 : 6,
    borderRadius: 999,
    backgroundColor: THEME.liveDot,
  },
  statusLiveText: {
    fontFamily: LIQUID_FONT,
    fontSize: 12,
    fontWeight: IS_ANDROID ? '700' : '600',
    color: IS_ANDROID ? THEME.primary : THEME.onTime,
  },
  delayInline: {
    fontFamily: LIQUID_FONT,
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  trainRight: {
    alignItems: 'flex-end',
    flexShrink: 0,
  },
  timeText: {
    fontFamily: LIQUID_FONT,
    fontSize: IS_ANDROID ? 16.5 : 16,
    fontWeight: IS_ANDROID ? '800' : '700',
    letterSpacing: IS_ANDROID ? -0.4 : -0.3,
    color: THEME.text,
    fontVariant: ['tabular-nums'],
    marginBottom: IS_ANDROID ? 2 : 2,
  },
  platformAssigned: {
    backgroundColor: THEME.platformBg,
    paddingHorizontal: IS_ANDROID ? 9 : 7,
    paddingVertical: IS_ANDROID ? 2 : 1.5,
    borderRadius: THEME.platformRadius,
  },
  platformAssignedText: {
    fontFamily: LIQUID_FONT,
    fontSize: IS_ANDROID ? 11 : 12,
    fontWeight: IS_ANDROID ? '700' : '600',
    color: THEME.platformFg,
    fontVariant: ['tabular-nums'],
  },
  platformEmpty: {
    fontFamily: LIQUID_FONT,
    fontSize: IS_ANDROID ? 11 : 12,
    fontWeight: IS_ANDROID ? '700' : '600',
    color: THEME.textSecondary,
  },
  // Expanded Details
  m3DetailsBox: {
    marginHorizontal: 14,
    marginBottom: 12,
    padding: 12,
    borderRadius: 14,
    backgroundColor: THEME.expandedBg,
    gap: 10,
  },
  iosDetailsBox: {
    marginHorizontal: 14,
    paddingTop: 10,
    paddingBottom: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: THEME.separator,
    gap: 10,
  },
  loadingTrackRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  loadingTrackText: {
    fontFamily: LIQUID_FONT,
    fontSize: 12,
    color: THEME.textSecondary,
  },
  overallStatusText: {
    fontFamily: LIQUID_FONT,
    fontSize: 12.5,
    fontWeight: '700',
  },
  stopsSection: {
    gap: 6,
  },
  stopsHeaderLabel: {
    fontFamily: LIQUID_FONT,
    fontSize: 12,
    fontWeight: '700',
    color: THEME.textSecondary,
  },
  stopsInlineText: {
    fontFamily: LIQUID_FONT,
    fontSize: 12.5,
    lineHeight: 18,
    color: THEME.textSecondary,
  },
  vtStopRow: {
    flexDirection: 'row',
    gap: 9,
  },
  railCol: {
    width: 12,
    alignItems: 'center',
  },
  railSeg: {
    width: 2.5,
    flex: 1,
    minHeight: 7,
  },
  railNode: {
    width: 8,
    height: 8,
    borderRadius: 999,
  },
  railNodeNext: {
    width: 10,
    height: 10,
    backgroundColor: THEME.primary,
  },
  railNodeEnd: {
    backgroundColor: THEME.text,
  },
  railNodePast: {
    backgroundColor: THEME.railPast,
  },
  railNodeUpcoming: {
    backgroundColor: '#FFFFFF',
    borderWidth: 2,
    borderColor: THEME.textTertiary,
  },
  vtStopContent: {
    flex: 1,
    paddingVertical: 3,
    gap: 2,
  },
  vtStationRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  vtStationName: {
    flex: 1,
    fontFamily: LIQUID_FONT,
    fontSize: 13.5,
    fontWeight: '700',
    color: THEME.text,
  },
  vtPlatformText: {
    fontFamily: LIQUID_FONT,
    fontSize: 11.5,
    fontWeight: '600',
    color: THEME.textSecondary,
  },
  detailSubBlock: {
    paddingLeft: 8,
    borderLeftWidth: 1.5,
    borderLeftColor: THEME.separator,
    gap: 1,
  },
  detailSubLine: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  detailSubLabel: {
    fontFamily: LIQUID_FONT,
    fontSize: 11.5,
    color: THEME.textSecondary,
  },
  detailSubStruck: {
    fontFamily: LIQUID_FONT,
    fontSize: 11.5,
    color: THEME.textTertiary,
    textDecorationLine: 'line-through',
    fontVariant: ['tabular-nums'],
  },
  detailSubTime: {
    fontFamily: LIQUID_FONT,
    fontSize: 11.5,
    fontWeight: '500',
    color: THEME.textSecondary,
    fontVariant: ['tabular-nums'],
  },
  detailSubLiveLabel: {
    fontFamily: LIQUID_FONT,
    fontSize: 11.5,
    fontWeight: '600',
    color: THEME.textSecondary,
  },
  detailSubLiveTime: {
    fontFamily: LIQUID_FONT,
    fontSize: 11.5,
    fontWeight: '700',
    color: THEME.text,
    fontVariant: ['tabular-nums'],
  },
  noteRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 7,
    paddingTop: 4,
  },
  noteText: {
    flex: 1,
    fontFamily: LIQUID_FONT,
    fontSize: 12,
    lineHeight: 17,
    color: THEME.textSecondary,
    fontWeight: '500',
  },
  trackBtn: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: THEME.primary,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: IS_ANDROID ? 999 : 10,
  },
  trackBtnText: {
    fontFamily: LIQUID_FONT,
    fontSize: 12.5,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  // Station picker rows
  stationPickerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    minHeight: 52,
    paddingHorizontal: IS_ANDROID ? 16 : 14,
    paddingVertical: 11,
  },
  stationIcon: {
    width: 32,
    height: 32,
    borderRadius: IS_ANDROID ? 999 : 9,
    backgroundColor: THEME.stationIconBg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stationName: {
    flex: 1,
    fontFamily: LIQUID_FONT,
    fontSize: 15.5,
    fontWeight: IS_ANDROID ? '700' : '600',
    color: THEME.text,
  },
  centeredState: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
    gap: 10,
  },
  stateText: {
    fontFamily: LIQUID_FONT,
    fontSize: 14,
    color: THEME.textSecondary,
  },
  errorText: {
    fontFamily: LIQUID_FONT,
    fontSize: 14,
    color: THEME.late,
    textAlign: 'center',
  },
  retryBtn: {
    backgroundColor: THEME.primary,
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: IS_ANDROID ? 999 : 10,
  },
  retryText: {
    fontFamily: LIQUID_FONT,
    fontSize: 14,
    fontWeight: '600',
    color: '#FFFFFF',
  },
  emptyCard: {
    backgroundColor: THEME.card,
    borderRadius: IS_ANDROID ? 24 : 14,
    padding: 28,
    alignItems: 'center',
  },
  emptyText: {
    fontFamily: LIQUID_FONT,
    fontSize: 14,
    fontWeight: IS_ANDROID ? '600' : '400',
    color: THEME.textSecondary,
    textAlign: 'center',
  },
  // Loading skeleton bars
  skelDest: {
    height: 16,
    borderRadius: 6,
    backgroundColor: THEME.skeletonBar,
    marginBottom: IS_ANDROID ? 8 : 6,
  },
  skelMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  skelBadge: {
    width: 30,
    height: 15,
    borderRadius: THEME.badgeRadius,
    backgroundColor: THEME.skeletonBar,
  },
  skelNum: {
    width: 42,
    height: 12,
    borderRadius: 5,
    backgroundColor: THEME.skeletonBar,
  },
  skelTime: {
    width: 48,
    height: 18,
    borderRadius: 6,
    backgroundColor: THEME.skeletonBar,
    marginBottom: IS_ANDROID ? 6 : 5,
  },
  skelPlatform: {
    width: 40,
    height: 16,
    borderRadius: THEME.platformRadius,
    backgroundColor: THEME.skeletonBar,
  },
  });
}
