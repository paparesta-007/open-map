import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  BackHandler,
  Image,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {
  ArrowLeft,
  Bell,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Map as MapIcon,
  MapPin,
  Search,
  X,
} from 'lucide-react-native';
import {
  formatClockTime,
  groupTimetableStops,
  resolveOperatorLogo,
  type DepartureReminder,
  type LineMapFocus,
  type LineSearchResult,
  type LineTimetableResponse,
  type MapStopPin,
  type OperatorLogoKey,
  type StopSelection,
  type TimetableTarget,
  type VehicleType,
} from '@livetracking/shared';
import { API_HTTP_BASE, apiClient } from '../api';
import { getBundledOperatorIcon } from '../assets/operatorIcons';
import { LIQUID_FONT } from '../theme/liquidGlass';
import { usePlatformTheme, type AppPalette } from '../theme/PlatformThemeContext';
import { CompactLineBadge } from './CompactBadges';
import { DraggableBottomSheet } from './DraggableBottomSheet';
import type { ScheduledTripSelection } from './StopArrivalsSheet';

function buildOrariTheme(isAndroid: boolean, palette: AppPalette) {
  return isAndroid
    ? {
        bg: palette.bg,
        card: palette.surface,
        cardAlt: palette.surfaceAlt,
        well: palette.well,
        wellActive: palette.accentSoft,
        wellActiveText: palette.accentSoftFg,
        accent: palette.accent,
        accentSoft: palette.accentSoft,
        accentSoftFg: palette.accentSoftFg,
        text: palette.text,
        textMuted: palette.textMuted,
        textTertiary: palette.textTertiary,
        border: palette.isDark ? palette.border : 'transparent',
        separator: palette.isDark ? palette.sep : 'transparent',
        outerRadius: 24,
        innerRadius: 8,
        cardGap: 3,
        searchRadius: 999,
        searchBg: palette.surface,
        searchHeight: 44,
        liveBg: palette.successBg,
        liveFg: palette.success,
        lateBg: palette.dangerBg,
        lateFg: palette.danger,
        earlyFg: palette.isDark ? '#7DD3FC' : '#174B7A',
        skeletonBar: palette.isDark ? 'rgba(255,255,255,0.12)' : '#DCE5DF',
      }
    : {
        bg: palette.bg,
        card: palette.surface,
        cardAlt: palette.surfaceAlt,
        well: palette.well,
        wellActive: palette.isDark ? palette.surfaceAlt : palette.surface,
        wellActiveText: palette.text,
        accent: palette.accent,
        accentSoft: palette.accentSoft,
        accentSoftFg: palette.accentSoftFg,
        text: palette.text,
        textMuted: palette.textMuted,
        textTertiary: palette.textTertiary,
        border: palette.border,
        separator: palette.sep,
        outerRadius: 14,
        innerRadius: 0,
        cardGap: 0,
        searchRadius: 10,
        searchBg: palette.well,
        searchHeight: 36,
        liveBg: palette.successBg,
        liveFg: palette.success,
        lateBg: palette.dangerBg,
        lateFg: palette.danger,
        earlyFg: palette.isDark ? '#7DD3FC' : '#0066CC',
        skeletonBar: palette.isDark ? 'rgba(255,255,255,0.12)' : 'rgba(118, 118, 128, 0.14)',
      };
}

type OrariTheme = ReturnType<typeof buildOrariTheme>;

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

const MODE_OPTIONS: { id: DirectoryModeFilter; label: string }[] = [
  { id: 'all', label: 'Tutte' },
  { id: 'metro', label: 'Metro' },
  { id: 'tram', label: 'Tram' },
  { id: 'train', label: 'Treni' },
  { id: 'bus', label: 'Bus' },
  { id: 'ship', label: 'Navi' },
];

const SKELETON_ROWS = ['58%', '70%', '48%', '64%', '54%', '66%'] as const;

function StackedOperatorBadge({
  operatorKey,
  badge,
  styles,
}: {
  operatorKey?: OperatorLogoKey | null;
  badge: React.ReactNode;
  styles: ReturnType<typeof createStyles>;
}) {
  const icon = getBundledOperatorIcon(operatorKey);
  return (
    <View style={styles.stackedBadgeCol}>
      {icon ? (
        <Image source={icon} style={styles.stackedOpIcon} resizeMode="contain" />
      ) : null}
      {badge}
    </View>
  );
}

export interface OrariScreenProps {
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

export const OrariScreen = React.memo(function OrariScreen({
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
}: OrariScreenProps) {
  const { isAndroid: IS_ANDROID, palette } = usePlatformTheme();
  const T = useMemo(() => buildOrariTheme(IS_ANDROID, palette), [IS_ANDROID, palette]);
  const styles = useMemo(() => createStyles(T, IS_ANDROID), [T, IS_ANDROID]);
  const [lineQuery, setLineQuery] = useState('');
  const [lineResults, setLineResults] = useState<LineSearchResult[]>([]);
  const [stopResults, setStopResults] = useState<MapStopPin[]>([]);
  const [trainResults, setTrainResults] = useState<MobileTrainSearchResult[]>([]);
  const [searching, setSearching] = useState(false);

  const [areaLines, setAreaLines] = useState<LineSearchResult[]>([]);
  const [areaLoading, setAreaLoading] = useState(false);
  const [dirModeFilter, setDirModeFilter] = useState<DirectoryModeFilter>('all');

  const [timetable, setTimetable] = useState<LineTimetableResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [dirIdx, setDirIdx] = useState(-1);
  const [showAllDay, setShowAllDay] = useState(false);
  const [stopPickerOpen, setStopPickerOpen] = useState(false);
  const [stopsExpanded, setStopsExpanded] = useState(false);
  const [wizardDismissed, setWizardDismissed] = useState(false);
  const [wizardStopQuery, setWizardStopQuery] = useState('');
  const [skeletonOpacity] = useState(() => new Animated.Value(0.5));

  const targetFeedId = target?.feedId ?? null;
  const targetLine = target?.line ?? null;

  useEffect(() => {
    setWizardDismissed(false);
    setWizardStopQuery('');
  }, [targetFeedId, targetLine]);

  const [timetableError, setTimetableError] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);
  const [tripLimit, setTripLimit] = useState(80);
  const prevTargetLineKeyRef = useRef<string>('');
  const areaLinesRef = useRef<LineSearchResult[]>([]);
  areaLinesRef.current = areaLines;
  const reminderIdSet = useMemo(() => new Set(reminders.map((r) => r.id)), [reminders]);

  // Android Hardware Back: close stopPicker -> clear target back to directory -> onClose
  useEffect(() => {
    if (!visible || Platform.OS !== 'android') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (stopPickerOpen) {
        setStopPickerOpen(false);
        return true;
      }
      if (target) {
        onSelectTarget(null);
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [visible, stopPickerOpen, target, onSelectTarget]);

  // Load nearby lines when browsing directory (debounced)
  useEffect(() => {
    if (!visible || target) return;
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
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
    }, 250);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [visible, target, viewportCenter.lat, viewportCenter.lon, refreshTick]);

  // Search lines, stops & train numbers
  useEffect(() => {
    if (!visible || target) return;
    const q = lineQuery.trim();
    if (q.length < 1) {
      setLineResults([]);
      setStopResults([]);
      setTrainResults([]);
      setSearching(false);
      return;
    }
    const routeQ = q.replace(/^(?:linea|line)\s+/i, '').trim() || q;
    const ctrl = new AbortController();
    setSearching(true);
    const looksLikeTrainNumber =
      /^(?:REG|RV|SFM\d*|FR|FA|FB|ICN?|EC|EN|TGV|IT|ITALO|TRENO)?\s*\d{1,6}$/i.test(q);
    const t = setTimeout(async () => {
      try {
        const [routeRes, stopRes, trainRes] = await Promise.all([
          fetch(
            `${API_HTTP_BASE}/api/routes/search?q=${encodeURIComponent(routeQ)}&lat=${viewportCenter.lat}&lon=${viewportCenter.lon}`,
            { signal: ctrl.signal },
          ).catch(() => null),
          q.length >= 2
            ? fetch(
                `${API_HTTP_BASE}/api/stops/search?q=${encodeURIComponent(q)}&lat=${viewportCenter.lat}&lon=${viewportCenter.lon}&limit=8`,
                { signal: ctrl.signal },
              ).catch(() => null)
            : Promise.resolve(null),
          looksLikeTrainNumber
            ? fetch(`${API_HTTP_BASE}/api/trains/search?q=${encodeURIComponent(q)}`, {
                signal: ctrl.signal,
              }).catch(() => null)
            : Promise.resolve(null),
        ]);
        if (ctrl.signal.aborted) return;
        const ql = routeQ.toLowerCase();
        const localMatches = areaLinesRef.current.filter(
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
        if (stopRes && stopRes.ok) {
          const sJson = (await stopRes.json()) as { stops?: MapStopPin[] };
          if (ctrl.signal.aborted) return;
          setStopResults(Array.isArray(sJson.stops) ? sJson.stops : []);
        } else {
          setStopResults([]);
        }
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
  }, [visible, target, lineQuery, viewportCenter.lat, viewportCenter.lon]);

  // Fetch line timetable when target selected
  useEffect(() => {
    if (!visible || !target) {
      setTimetable(null);
      setTimetableError(false);
      setStopPickerOpen(false);
      onLineMapFocusChange(null);
      return;
    }
    const lineKey = `${target.feedId}|${target.line}`;
    const lineChanged = prevTargetLineKeyRef.current !== lineKey;
    prevTargetLineKeyRef.current = lineKey;
    const ctrl = new AbortController();
    setLoading(true);
    setTimetableError(false);
    if (lineChanged) {
      setDirIdx(-1);
      setShowAllDay(false);
      setTripLimit(80);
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
          activeDirectionFilter: res.directions[0]?.headsign ?? '',
        });
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setTimetableError(true);
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setLoading(false);
      });
    return () => ctrl.abort();
  }, [visible, target, onLineMapFocusChange, refreshTick]);

  // Keep map direction filter synced with selected direction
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
    const groups: { id: VehicleType; label: string; lines: LineSearchResult[] }[] = [];
    const order: { id: VehicleType; label: string }[] = [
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

  const showDirSkeleton = !target && lineQuery.trim().length === 0 && areaLoading && filteredAreaLines.length === 0;
  const showTtSkeleton = Boolean(target) && loading && !timetable;
  const anySkeleton = showDirSkeleton || showTtSkeleton;

  useEffect(() => {
    if (!anySkeleton) {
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
  }, [anySkeleton, skeletonOpacity]);

  if (!visible) return null;

  const targetOpLogo = target
    ? resolveOperatorLogo({
        operator: timetable?.operator,
        line: target.line,
        feedId: target.feedId,
        vehicleType: timetable?.vehicleType,
      })
    : null;

  const renderSkeletonList = () => (
    <View style={IS_ANDROID ? styles.m3ListGap : styles.iosGroupedCard}>
      {SKELETON_ROWS.map((titleW, idx) => {
        const isFirst = idx === 0;
        const isLast = idx === SKELETON_ROWS.length - 1;
        return (
          <View
            key={`skel-${idx}`}
            style={[
              IS_ANDROID ? styles.m3RowCard : styles.iosRowWrap,
              IS_ANDROID && isFirst && styles.m3First,
              IS_ANDROID && isLast && styles.m3Last,
            ]}
          >
            <Animated.View style={[styles.skelRowInner, { opacity: skeletonOpacity }]}>
              <View style={styles.skelStackCol}>
                <View style={styles.skelOpBar} />
                <View style={styles.skelBadgeBar} />
              </View>
              <View style={styles.skelTextCol}>
                <View style={[styles.skelTitleBar, { width: titleW }]} />
                <View style={styles.skelSubBar} />
              </View>
            </Animated.View>
            {!IS_ANDROID && !isLast && <View style={styles.iosSeparator} />}
          </View>
        );
      })}
    </View>
  );

  const renderDirLineRow = (l: LineSearchResult, idx: number, total: number) => {
    const isFirst = idx === 0;
    const isLast = idx === total - 1;
    const cityOp =
      l.operator && l.city && l.operator.toLowerCase() !== l.city.toLowerCase()
        ? `${l.operator} · ${l.city}`
        : l.operator || l.city;
    const opLogo = resolveOperatorLogo({
      operator: l.operator,
      line: l.line,
      feedId: l.feedId,
      vehicleType: l.vehicleType,
    });

    return (
      <View
        key={`area-${l.feedId}-${l.routeId}-${l.line}-${idx}`}
        style={[
          IS_ANDROID ? styles.m3RowCard : styles.iosRowWrap,
          IS_ANDROID && isFirst && styles.m3First,
          IS_ANDROID && isLast && styles.m3Last,
        ]}
      >
        <Pressable
          android_ripple={IS_ANDROID ? { color: palette.accentSoft } : undefined}
          style={({ pressed }) => [
            styles.lineRowPressable,
            !IS_ANDROID && pressed && styles.iosRowPressed,
          ]}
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
          <StackedOperatorBadge
            styles={styles}
            operatorKey={opLogo?.key}
            badge={
              <CompactLineBadge
                line={l.line}
                vehicleType={l.vehicleType}
                operator={l.operator}
                feedId={l.feedId}
                city={l.city}
                compact
              />
            }
          />
          <View style={styles.rowTextCol}>
            <Text numberOfLines={1} style={styles.rowTitle}>
              {l.longName || `Linea ${l.line}`}
            </Text>
            {cityOp ? (
              <Text numberOfLines={1} style={styles.rowSub}>
                {cityOp}
              </Text>
            ) : null}
          </View>
          <View style={styles.rowRight}>
            {l.liveCount > 0 && (
              <View style={styles.livePill}>
                <View style={styles.liveDot} />
                <Text style={styles.livePillText}>{l.liveCount}</Text>
              </View>
            )}
            <ChevronRight size={16} color={T.textTertiary} />
          </View>
        </Pressable>
        {!IS_ANDROID && !isLast && <View style={styles.iosSeparator} />}
      </View>
    );
  };

  const bottomPad = fullPage ? Math.max(114, bottomInset + 96) : 24;

  const contentNode = (
    <View style={fullPage ? [styles.root, { paddingTop: Math.max(12, topInset + 6) }] : styles.sheetRoot}>
      {/* Top Header Area */}
      <View style={styles.headerPad}>
        {!target ? (
          <>
            <View style={styles.titleBlock}>
              <Text style={styles.pageTitle}>Orari</Text>
              <Text style={styles.pageSubtitle}>Linee vicine, fermate e treni</Text>
            </View>

            <View style={styles.searchWrap}>
              <Search size={IS_ANDROID ? 17 : 15} color={T.textMuted} />
              <TextInput
                value={lineQuery}
                onChangeText={setLineQuery}
                placeholder={
                  IS_ANDROID
                    ? 'Cerca fermata, linea o n. treno...'
                    : 'Cerca fermata, linea o n. treno'
                }
                placeholderTextColor={T.textMuted}
                style={styles.searchInput}
              />
              {searching ? (
                <ActivityIndicator size="small" color={T.accent} />
              ) : lineQuery.length > 0 ? (
                <Pressable onPress={() => setLineQuery('')} hitSlop={8}>
                  <X size={15} color={T.textMuted} />
                </Pressable>
              ) : null}
            </View>

            {lineQuery.trim().length === 0 && (
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.chipsRow}
              >
                {MODE_OPTIONS.map((mf) => {
                  const active = dirModeFilter === mf.id;
                  return (
                    <Pressable
                      key={mf.id}
                      onPress={() => setDirModeFilter(mf.id)}
                      accessibilityRole="button"
                      accessibilityState={{ selected: active }}
                      style={[styles.chip, active ? styles.chipActive : styles.chipInactive]}
                    >
                      <Text
                        numberOfLines={1}
                        style={[
                          styles.chipText,
                          active ? styles.chipTextActive : styles.chipTextInactive,
                        ]}
                      >
                        {mf.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </ScrollView>
            )}
          </>
        ) : (
          <>
            <View style={styles.detailTopbar}>
              {IS_ANDROID ? (
                <Pressable
                  onPress={() => onSelectTarget(null)}
                  style={({ pressed }) => [styles.m3BackPill, pressed && { opacity: 0.78 }]}
                >
                  <ArrowLeft size={16} color={T.text} />
                  <Text style={styles.m3BackPillText}>Orari</Text>
                </Pressable>
              ) : (
                <Pressable
                  onPress={() => onSelectTarget(null)}
                  style={({ pressed }) => [styles.iosBackBtn, pressed && { opacity: 0.65 }]}
                >
                  <ChevronLeft size={22} color={T.accent} />
                  <Text style={styles.iosBackText}>Orari</Text>
                </Pressable>
              )}

              <View style={styles.rowRight}>
                {onShowLineOnMap && (
                  <Pressable
                    onPress={onShowLineOnMap}
                    style={({ pressed }) => [styles.mapPillBtn, pressed && { opacity: 0.8 }]}
                  >
                    <MapIcon size={14} color={T.accentSoftFg} />
                    <Text style={styles.mapPillText}>Mappa</Text>
                  </Pressable>
                )}
                {!fullPage && (
                  <Pressable onPress={onClose} style={styles.closeIconBtn}>
                    <X size={16} color={T.textMuted} />
                  </Pressable>
                )}
              </View>
            </View>

            {/* Line Recap Header Card with stacked Operator Icon + Badge */}
            <View style={styles.lineHeroCard}>
              <StackedOperatorBadge
                styles={styles}
                operatorKey={targetOpLogo?.key}
                badge={
                  <CompactLineBadge
                    line={target.line}
                    vehicleType={timetable?.vehicleType}
                    operator={timetable?.operator}
                    feedId={target.feedId}
                    city={timetable?.city}
                    compact
                  />
                }
              />
              <View style={styles.rowTextCol}>
                <Text numberOfLines={1} style={styles.heroLineTitle}>
                  Linea {target.line}
                </Text>
                {timetable ? (
                  <Text numberOfLines={1} style={styles.heroLineSub}>
                    {[timetable.city, timetable.operator].filter(Boolean).join(' · ')}
                    {timetable.liveVehiclesCount > 0
                      ? ` · ${timetable.liveVehiclesCount} live`
                      : ''}
                  </Text>
                ) : target.label ? (
                  <Text numberOfLines={1} style={styles.heroLineSub}>
                    {target.label}
                  </Text>
                ) : null}
              </View>
            </View>

            {timetable && !wizardActive && timetable.directions.length > 1 && (
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.dirWell}
              >
                <Pressable
                  onPress={() => setDirIdx(-1)}
                  style={[styles.dirItem, dirIdx === -1 && styles.dirItemActive]}
                >
                  <Text
                    style={[
                      styles.dirItemText,
                      dirIdx === -1 && styles.dirItemTextActive,
                    ]}
                  >
                    Tutte
                  </Text>
                </Pressable>
                {timetable.directions.map((d, idx) => (
                  <Pressable
                    key={`${d.directionId}-${idx}`}
                    onPress={() => setDirIdx(idx)}
                    style={[styles.dirItem, dirIdx === idx && styles.dirItemActive]}
                  >
                    <Text
                      numberOfLines={1}
                      style={[
                        styles.dirItemText,
                        dirIdx === idx && styles.dirItemTextActive,
                      ]}
                    >
                      → {d.headsign || idx + 1}
                    </Text>
                  </Pressable>
                ))}
              </ScrollView>
            )}

            {timetable && !wizardActive && (
              <View style={styles.controlsRow}>
                <Pressable
                  onPress={() => {
                    if (target.stopId) {
                      setWizardDismissed(false);
                      onSelectTarget({ ...target, stopId: undefined, stopName: undefined });
                    } else {
                      setStopPickerOpen((v) => !v);
                    }
                  }}
                  style={styles.stopFilterBtn}
                >
                  <MapPin size={13} color={T.accent} />
                  <Text numberOfLines={1} style={styles.stopFilterText}>
                    {target.stopName ? `Da: ${target.stopName}` : 'Scegli fermata'}
                  </Text>
                  <ChevronDown size={13} color={T.textMuted} />
                </Pressable>

                <View style={styles.segSmall}>
                  <Pressable
                    onPress={() => setShowAllDay(false)}
                    style={[styles.segSmallBtn, !showAllDay && styles.segSmallBtnActive]}
                  >
                    <Text
                      style={[
                        styles.segSmallText,
                        !showAllDay && styles.segSmallTextActive,
                      ]}
                    >
                      Prossime
                    </Text>
                  </Pressable>
                  <Pressable
                    onPress={() => setShowAllDay(true)}
                    style={[styles.segSmallBtn, showAllDay && styles.segSmallBtnActive]}
                  >
                    <Text
                      style={[
                        styles.segSmallText,
                        showAllDay && styles.segSmallTextActive,
                      ]}
                    >
                      Oggi
                    </Text>
                  </Pressable>
                </View>
              </View>
            )}
          </>
        )}
      </View>

      {/* Scrollable Body */}
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[styles.bodyContent, { paddingBottom: bottomPad }]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={target ? loading : areaLoading}
            onRefresh={() => setRefreshTick((v) => v + 1)}
            tintColor={T.accent}
            colors={[T.accent]}
          />
        }
      >
        {!target ? (
          lineQuery.trim().length === 0 ? (
            showDirSkeleton ? (
              renderSkeletonList()
            ) : filteredAreaLines.length === 0 ? (
              <View style={styles.emptyCard}>
                <Text style={styles.emptyText}>
                  Nessuna linea trovata in quest&apos;area. Sposta la mappa o cerca una linea.
                </Text>
              </View>
            ) : dirModeFilter === 'all' ? (
              <View style={styles.sectionsGap}>
                {groupedAreaLines.map((grp) => (
                  <View key={grp.id} style={styles.sectionBlock}>
                    <Text style={styles.sectionLabel}>{grp.label}</Text>
                    <View style={IS_ANDROID ? styles.m3ListGap : styles.iosGroupedCard}>
                      {grp.lines.map((l, idx) => renderDirLineRow(l, idx, grp.lines.length))}
                    </View>
                  </View>
                ))}
              </View>
            ) : (
              <View style={styles.sectionBlock}>
                <Text style={styles.sectionLabel}>
                  Linee vicine ({filteredAreaLines.length})
                </Text>
                <View style={IS_ANDROID ? styles.m3ListGap : styles.iosGroupedCard}>
                  {filteredAreaLines.map((l, idx) =>
                    renderDirLineRow(l, idx, filteredAreaLines.length),
                  )}
                </View>
              </View>
            )
          ) : (
            <View style={styles.sectionsGap}>
              {trainResults.length > 0 && (
                <View style={styles.sectionBlock}>
                  <Text style={styles.sectionLabel}>Treni</Text>
                  <View style={IS_ANDROID ? styles.m3ListGap : styles.iosGroupedCard}>
                    {trainResults.map((tr, trIdx) => {
                      const isFirst = trIdx === 0;
                      const isLast = trIdx === trainResults.length - 1;
                      const opLogo = resolveOperatorLogo({
                        vehicleType: 'train',
                        line: tr.line,
                        feedId: tr.feedId,
                      });
                      const delayMin =
                        typeof tr.delaySec === 'number' && Math.abs(tr.delaySec) >= 60
                          ? Math.round(tr.delaySec / 60)
                          : 0;
                      return (
                        <View
                          key={`${tr.feedId}-${tr.trainNumber}`}
                          style={[
                            IS_ANDROID ? styles.m3RowCard : styles.iosRowWrap,
                            IS_ANDROID && isFirst && styles.m3First,
                            IS_ANDROID && isLast && styles.m3Last,
                          ]}
                        >
                          <Pressable
                            android_ripple={
                              IS_ANDROID ? { color: palette.accentSoft } : undefined
                            }
                            style={({ pressed }) => [
                              styles.lineRowPressable,
                              !IS_ANDROID && pressed && styles.iosRowPressed,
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
                            <StackedOperatorBadge
                              styles={styles}
                              operatorKey={opLogo?.key}
                              badge={
                                <View
                                  style={[
                                    styles.trainBadge,
                                    {
                                      backgroundColor: tr.cancelled ? T.lateFg : '#00695C',
                                    },
                                  ]}
                                >
                                  <Text numberOfLines={1} style={styles.trainBadgeText}>
                                    {tr.line}
                                  </Text>
                                </View>
                              }
                            />
                            <View style={styles.rowTextCol}>
                              <Text numberOfLines={1} style={styles.rowTitle}>
                                {[tr.origin, tr.destination].filter(Boolean).join(' → ') ||
                                  'Treno Trenitalia'}
                              </Text>
                              <View style={styles.trainStatusRow}>
                                <Text
                                  style={[
                                    styles.rowSub,
                                    tr.cancelled && { color: T.lateFg, fontWeight: '700' },
                                  ]}
                                >
                                  {tr.cancelled
                                    ? tr.anomalyType || 'Soppresso'
                                    : tr.arrived
                                      ? 'Arrivato'
                                      : 'Orario live'}
                                </Text>
                                {!tr.cancelled && delayMin !== 0 && (
                                  <Text
                                    style={[
                                      styles.inlineDelay,
                                      { color: delayMin > 0 ? T.lateFg : T.earlyFg },
                                    ]}
                                  >
                                    {delayMin > 0 ? `+${delayMin}'` : `${delayMin}'`}
                                  </Text>
                                )}
                              </View>
                            </View>
                            <ChevronRight size={16} color={T.textTertiary} />
                          </Pressable>
                          {!IS_ANDROID && !isLast && <View style={styles.iosSeparator} />}
                        </View>
                      );
                    })}
                  </View>
                </View>
              )}

              {lineResults.length > 0 && (
                <View style={styles.sectionBlock}>
                  {(trainResults.length > 0 || stopResults.length > 0) && (
                    <Text style={styles.sectionLabel}>Linee</Text>
                  )}
                  <View style={IS_ANDROID ? styles.m3ListGap : styles.iosGroupedCard}>
                    {lineResults.map((l, idx) => renderDirLineRow(l, idx, lineResults.length))}
                  </View>
                </View>
              )}

              {stopResults.length > 0 && (
                <View style={styles.sectionBlock}>
                  <Text style={styles.sectionLabel}>Fermate</Text>
                  <View style={IS_ANDROID ? styles.m3ListGap : styles.iosGroupedCard}>
                    {stopResults.map((st, sIdx) => {
                      const isFirst = sIdx === 0;
                      const isLast = sIdx === stopResults.length - 1;
                      return (
                        <View
                          key={`stop-${st.feedId}-${st.stopId}-${sIdx}`}
                          style={[
                            IS_ANDROID ? styles.m3RowCard : styles.iosRowWrap,
                            IS_ANDROID && isFirst && styles.m3First,
                            IS_ANDROID && isLast && styles.m3Last,
                          ]}
                        >
                          <Pressable
                            android_ripple={
                              IS_ANDROID ? { color: palette.accentSoft } : undefined
                            }
                            style={({ pressed }) => [
                              styles.lineRowPressable,
                              !IS_ANDROID && pressed && styles.iosRowPressed,
                            ]}
                            onPress={() =>
                              onSelectStop({
                                stopId: st.stopId,
                                stopName: st.stopName,
                                stopCode: st.stopCode,
                                feedId: st.feedId,
                                lat: st.lat,
                                lon: st.lon,
                              })
                            }
                          >
                            <View style={styles.stackedBadgeCol}>
                              <MapPin size={18} color={T.accent} />
                            </View>
                            <View style={styles.rowTextCol}>
                              <Text numberOfLines={1} style={styles.rowTitle}>
                                {st.stopName}
                              </Text>
                              {(st.city || st.operator || st.stopCode || st.twinCount) ? (
                                <Text numberOfLines={1} style={styles.rowSub}>
                                  {[
                                    st.city || '',
                                    st.operator || '',
                                    st.stopCode ? `Fermata ${st.stopCode}` : '',
                                    st.twinCount && st.twinCount > 1
                                      ? `${st.twinCount} banchine`
                                      : '',
                                  ]
                                    .filter(Boolean)
                                    .join(' · ')}
                                </Text>
                              ) : null}
                            </View>
                            <ChevronRight size={16} color={T.textTertiary} />
                          </Pressable>
                          {!IS_ANDROID && !isLast && <View style={styles.iosSeparator} />}
                        </View>
                      );
                    })}
                  </View>
                </View>
              )}

              {!searching &&
                trainResults.length === 0 &&
                lineResults.length === 0 &&
                stopResults.length === 0 && (
                  <View style={styles.emptyCard}>
                    <Text style={styles.emptyText}>Nessuna fermata, linea o treno trovato</Text>
                  </View>
                )}
            </View>
          )
        ) : showTtSkeleton ? (
          renderSkeletonList()
        ) : wizardActive && timetable ? (
          <View style={styles.sectionsGap}>
            {timetable.directions.length > 1 && (
              <View style={styles.wizardCard}>
                <Text style={styles.wizardStep}>Passaggio 1 · Direzione</Text>
                <View style={styles.wizardDirList}>
                  {timetable.directions.map((d, idx) => {
                    const active = dirIdx === idx || (dirIdx === -1 && idx === 0);
                    return (
                      <Pressable
                        key={`wiz-dir-${d.directionId}-${idx}`}
                        onPress={() => setDirIdx(idx)}
                        style={[styles.wizardDirBtn, active && styles.wizardDirBtnActive]}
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
              <Text style={styles.wizardStep}>
                {timetable.directions.length > 1 ? 'Passaggio 2 · Fermata' : 'Scegli fermata'}
              </Text>
              <Text style={styles.wizardTitle}>Da quale fermata parti?</Text>
              <View style={styles.wizardSearchWrap}>
                <Search size={15} color={T.textMuted} />
                <TextInput
                  value={wizardStopQuery}
                  onChangeText={setWizardStopQuery}
                  placeholder="Cerca fermata sulla linea…"
                  placeholderTextColor={T.textMuted}
                  style={styles.searchInput}
                />
                {wizardStopQuery.length > 0 && (
                  <Pressable onPress={() => setWizardStopQuery('')} hitSlop={8}>
                    <X size={14} color={T.textMuted} />
                  </Pressable>
                )}
              </View>
              <Pressable
                onPress={() => setWizardDismissed(true)}
                style={styles.wizardAllBtn}
              >
                <Text style={styles.wizardAllText}>
                  Mostra tutte le corse dal capolinea
                </Text>
                <ChevronRight size={15} color={T.accent} />
              </Pressable>
            </View>

            <View style={IS_ANDROID ? styles.m3ListGap : styles.iosGroupedCard}>
              {filteredWizardStops.map((gs, idx, arr) => {
                const isFirst = idx === 0;
                const isLast = idx === arr.length - 1;
                return (
                  <View
                    key={`wiz-${gs.baseKey}-${idx}`}
                    style={[
                      IS_ANDROID ? styles.m3RowCard : styles.iosRowWrap,
                      IS_ANDROID && isFirst && styles.m3First,
                      IS_ANDROID && isLast && styles.m3Last,
                    ]}
                  >
                    <Pressable
                      style={({ pressed }) => [
                        styles.lineRowPressable,
                        !IS_ANDROID && pressed && styles.iosRowPressed,
                      ]}
                      onPress={() =>
                        onSelectTarget({
                          ...target,
                          stopId: Array.from(gs.stopIds)[0] ?? gs.meta.stopId,
                          stopName: gs.displayName,
                          lat: gs.meta.lat,
                          lon: gs.meta.lon,
                        })
                      }
                    >
                      <Text style={styles.wizardNum}>{idx + 1}</Text>
                      <Text numberOfLines={1} style={[styles.rowTitle, { flex: 1 }]}>
                        {gs.displayName}
                      </Text>
                      <ChevronRight size={15} color={T.textTertiary} />
                    </Pressable>
                    {!IS_ANDROID && !isLast && <View style={styles.iosSeparator} />}
                  </View>
                );
              })}
            </View>
          </View>
        ) : visibleTrips.length > 0 || groupedStops.length > 0 ? (
          <View style={styles.sectionsGap}>
            {stopPickerOpen && (
              <View style={IS_ANDROID ? styles.m3ListGap : styles.iosGroupedCard}>
                <Pressable
                  style={styles.pickerRow}
                  onPress={() => {
                    setStopPickerOpen(false);
                    onSelectTarget({
                      ...target,
                      stopId: undefined,
                      stopName: undefined,
                    });
                  }}
                >
                  <MapPin size={14} color={T.accent} />
                  <Text style={styles.rowTitle}>Capolinea (inizio corsa)</Text>
                </Pressable>
                {groupedStops.map((gs, idx) => (
                  <Pressable
                    key={`pick-${gs.baseKey}-${idx}`}
                    style={styles.pickerRow}
                    onPress={() => {
                      setStopPickerOpen(false);
                      onSelectTarget({
                        ...target,
                        stopId: Array.from(gs.stopIds)[0] ?? gs.meta.stopId,
                        stopName: gs.displayName,
                        lat: gs.meta.lat,
                        lon: gs.meta.lon,
                      });
                    }}
                  >
                    <View style={styles.stopDotSmall} />
                    <Text numberOfLines={1} style={styles.rowTitle}>
                      {gs.displayName}
                    </Text>
                  </Pressable>
                ))}
              </View>
            )}

            <View style={styles.sectionBlock}>
              <Text style={styles.sectionLabel}>
                {showAllDay ? 'Corse di oggi' : 'Prossime partenze'} ({visibleTrips.length})
              </Text>

              {visibleTrips.length === 0 ? (
                <View style={styles.emptyCard}>
                  <Text style={styles.emptyText}>
                    Nessuna corsa rimanente. Prova a selezionare &quot;Oggi&quot;.
                  </Text>
                </View>
              ) : (
                <View style={IS_ANDROID ? styles.m3ListGap : styles.iosGroupedCard}>
                  {visibleTrips.slice(0, tripLimit).map((tr, trIdx, arr) => {
                    const isFirst = trIdx === 0;
                    const isLast = trIdx === arr.length - 1;
                    const effMs = tr.targetStopMs ?? tr.realTimeDepartureMs;
                    const delayMin =
                      typeof tr.delaySec === 'number' && Math.abs(tr.delaySec) >= 45
                        ? Math.round(tr.delaySec / 60)
                        : 0;
                    const remId = `tt:${timetable?.feedId}:${tr.tripId}`;
                    const isRemSaved = reminderIdSet.has(remId);

                    return (
                      <View
                        key={`${tr.tripId}-${tr.targetStopMs ?? tr.realTimeDepartureMs ?? trIdx}`}
                        style={[
                          IS_ANDROID ? styles.m3RowCard : styles.iosRowWrap,
                          IS_ANDROID && isFirst && styles.m3First,
                          IS_ANDROID && isLast && styles.m3Last,
                          tr.isPassed && showAllDay && { opacity: 0.55 },
                        ]}
                      >
                        <Pressable
                          android_ripple={
                            IS_ANDROID ? { color: palette.accentSoft } : undefined
                          }
                          style={({ pressed }) => [
                            styles.tripRowPressable,
                            !IS_ANDROID && pressed && styles.iosRowPressed,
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
                              styles.tripClock,
                              tr.isCancelled && {
                                textDecorationLine: 'line-through',
                                color: T.lateFg,
                              },
                            ]}
                          >
                            {formatClockTime(effMs) ?? '--:--'}
                          </Text>

                          <View style={styles.rowTextCol}>
                            <View style={styles.tripMetaRow}>
                              {tr.isCancelled ? (
                                <Text style={[styles.statusBadgeText, { color: T.lateFg }]}>
                                  Soppresso
                                </Text>
                              ) : tr.isLive ? (
                                <View style={styles.liveInlineRow}>
                                  <View style={styles.liveDot} />
                                  <Text style={[styles.statusBadgeText, { color: T.liveFg }]}>
                                    LIVE
                                  </Text>
                                </View>
                              ) : (
                                <Text style={styles.schedText}>Programmato</Text>
                              )}
                              {delayMin !== 0 && !tr.isCancelled && (
                                <Text
                                  style={[
                                    styles.inlineDelay,
                                    { color: delayMin > 0 ? T.lateFg : T.earlyFg },
                                  ]}
                                >
                                  {delayMin > 0 ? `+${delayMin}'` : `${delayMin}'`}
                                </Text>
                              )}
                              {tr.platformLabel ? (
                                <View style={styles.platMiniChip}>
                                  <Text style={styles.platMiniText}>{tr.platformLabel}</Text>
                                </View>
                              ) : null}
                            </View>
                            <Text numberOfLines={1} style={styles.rowSub}>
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
                                  stopName:
                                    target.stopName || timetable?.filterStopName || 'Capolinea',
                                  targetMs: effMs,
                                  notifyBeforeMin: 10,
                                });
                              }}
                              style={[
                                styles.bellBtn,
                                isRemSaved && { backgroundColor: T.accentSoft },
                              ]}
                            >
                              <Bell
                                size={14}
                                color={isRemSaved ? T.accentSoftFg : T.textMuted}
                                fill={isRemSaved ? T.accentSoftFg : 'transparent'}
                              />
                            </Pressable>
                          )}
                          <ChevronRight size={15} color={T.textTertiary} />
                        </Pressable>
                        {!IS_ANDROID && !isLast && <View style={styles.iosSeparator} />}
                      </View>
                    );
                  })}
                  {visibleTrips.length > tripLimit && (
                    <Pressable
                      onPress={() => setTripLimit((v) => v + 80)}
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
                      <Text style={{ fontSize: 13.5, fontWeight: '700', color: T.accent }}>
                        Mostra altre corse ({visibleTrips.length - tripLimit} rimanenti)
                      </Text>
                    </Pressable>
                  )}
                </View>
              )}
            </View>

            <Pressable
              onPress={() => setStopsExpanded((v) => !v)}
              style={styles.stopsCollapseHeader}
            >
              <Text style={styles.sectionLabel}>
                Fermate del percorso ({groupedStops.length})
              </Text>
              <Text style={styles.toggleActionText}>
                {stopsExpanded ? 'Nascondi' : 'Mostra'}
              </Text>
            </Pressable>
            {stopsExpanded && (
              <View style={IS_ANDROID ? styles.m3ListGap : styles.iosGroupedCard}>
                {groupedStops.map((gs, idx) => {
                  const isFirst = idx === 0;
                  const isLast = idx === groupedStops.length - 1;
                  return (
                    <View
                      key={`${gs.baseKey}-${idx}`}
                      style={[
                        IS_ANDROID ? styles.m3RowCard : styles.iosRowWrap,
                        IS_ANDROID && isFirst && styles.m3First,
                        IS_ANDROID && isLast && styles.m3Last,
                      ]}
                    >
                      <Pressable
                        style={({ pressed }) => [
                          styles.lineRowPressable,
                          !IS_ANDROID && pressed && styles.iosRowPressed,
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
                        <Text numberOfLines={1} style={[styles.rowTitle, { flex: 1 }]}>
                          {gs.displayName}
                        </Text>
                        <ChevronRight size={15} color={T.textTertiary} />
                      </Pressable>
                      {!IS_ANDROID && !isLast && <View style={styles.iosSeparator} />}
                    </View>
                  );
                })}
              </View>
            )}
          </View>
        ) : timetableError ? (
          <View style={styles.emptyCard}>
            <Text style={styles.emptyText}>
              Impossibile caricare gli orari in questo momento.
            </Text>
            <Pressable
              onPress={() => setRefreshTick((v) => v + 1)}
              style={({ pressed }) => [
                { marginTop: 10, paddingVertical: 8, paddingHorizontal: 14, borderRadius: 999, backgroundColor: T.accent, alignSelf: 'center' },
                pressed && { opacity: 0.78 },
              ]}
            >
              <Text style={{ fontSize: 13, fontWeight: '700', color: '#FFFFFF' }}>Riprova</Text>
            </Pressable>
          </View>
        ) : (
          <View style={styles.emptyCard}>
            <Text style={styles.emptyText}>
              Nessuna direzione disponibile per questa linea.
            </Text>
          </View>
        )}
      </ScrollView>
    </View>
  );

  if (fullPage) {
    return contentNode;
  }

  return (
    <DraggableBottomSheet visible={visible} initialSnap="half" onClose={onClose} header={<View />}>
      {contentNode}
    </DraggableBottomSheet>
  );
});

function createStyles(T: OrariTheme, IS_ANDROID: boolean) {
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
  sheetRoot: {
    flex: 1,
    backgroundColor: T.bg,
  },
  headerPad: {
    paddingHorizontal: 16,
    paddingBottom: 10,
    gap: 10,
  },
  titleBlock: {
    gap: 2,
    paddingHorizontal: IS_ANDROID ? 4 : 0,
  },
  pageTitle: {
    fontFamily: LIQUID_FONT,
    fontSize: 26,
    fontWeight: '700',
    color: T.text,
    letterSpacing: -0.5,
  },
  pageSubtitle: {
    fontFamily: LIQUID_FONT,
    fontSize: 13,
    fontWeight: '500',
    color: T.textMuted,
  },
  searchWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    height: T.searchHeight,
    borderRadius: T.searchRadius,
    backgroundColor: T.searchBg,
    paddingHorizontal: IS_ANDROID ? 14 : 10,
  },
  searchInput: {
    flex: 1,
    fontFamily: LIQUID_FONT,
    fontSize: IS_ANDROID ? 14 : 15,
    fontWeight: '500',
    color: T.text,
    paddingVertical: 0,
  },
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
    backgroundColor: T.well,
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
  // Detail topbar
  detailTopbar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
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
    fontWeight: '500',
    color: T.accent,
  },
  m3BackPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    height: 36,
    paddingLeft: 10,
    paddingRight: 14,
    borderRadius: 999,
    backgroundColor: T.well,
  },
  m3BackPillText: {
    fontFamily: LIQUID_FONT,
    fontSize: 13,
    fontWeight: '700',
    color: T.text,
  },
  mapPillBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: T.accentSoft,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
  },
  mapPillText: {
    fontFamily: LIQUID_FONT,
    fontSize: 13,
    fontWeight: '700',
    color: T.accentSoftFg,
  },
  closeIconBtn: {
    width: 34,
    height: 34,
    borderRadius: 999,
    backgroundColor: T.well,
    alignItems: 'center',
    justifyContent: 'center',
  },
  lineHeroCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: T.card,
    borderRadius: T.outerRadius,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  heroLineTitle: {
    fontFamily: LIQUID_FONT,
    fontSize: 18,
    fontWeight: '700',
    color: T.text,
    letterSpacing: -0.3,
  },
  heroLineSub: {
    fontFamily: LIQUID_FONT,
    fontSize: 12.5,
    fontWeight: '500',
    color: T.textMuted,
    marginTop: 1,
  },
  // Stacked operator icon above badge
  stackedBadgeCol: {
    minWidth: 58,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 3,
  },
  stackedOpIcon: {
    width: 26,
    height: 14,
  },
  trainBadge: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  trainBadgeText: {
    fontFamily: LIQUID_FONT,
    fontSize: 11,
    fontWeight: '700',
    color: '#FFFFFF',
    fontVariant: ['tabular-nums'],
  },
  // Direction well
  dirWell: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: T.well,
    padding: 3,
    borderRadius: IS_ANDROID ? 999 : 10,
    gap: 3,
  },
  dirItem: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: IS_ANDROID ? 999 : 8,
  },
  dirItemActive: {
    backgroundColor: T.wellActive,
    ...(IS_ANDROID
      ? null
      : {
          shadowColor: '#000000',
          shadowOpacity: 0.1,
          shadowRadius: 3,
          shadowOffset: { width: 0, height: 1 },
        }),
  },
  dirItemText: {
    fontFamily: LIQUID_FONT,
    fontSize: 12.5,
    fontWeight: '600',
    color: T.textMuted,
    maxWidth: 160,
  },
  dirItemTextActive: {
    color: T.wellActiveText,
    fontWeight: '700',
  },
  controlsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  stopFilterBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: T.card,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 999,
  },
  stopFilterText: {
    flex: 1,
    fontFamily: LIQUID_FONT,
    fontSize: 12.5,
    fontWeight: '600',
    color: T.text,
  },
  segSmall: {
    flexDirection: 'row',
    backgroundColor: T.well,
    padding: 2,
    borderRadius: IS_ANDROID ? 999 : 8,
  },
  segSmallBtn: {
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: IS_ANDROID ? 999 : 6,
  },
  segSmallBtnActive: {
    backgroundColor: T.wellActive,
  },
  segSmallText: {
    fontFamily: LIQUID_FONT,
    fontSize: 12,
    fontWeight: '600',
    color: T.textMuted,
  },
  segSmallTextActive: {
    color: T.wellActiveText,
    fontWeight: '700',
  },
  // Body & Lists
  scroll: {
    flex: 1,
  },
  bodyContent: {
    paddingHorizontal: 16,
    paddingTop: 2,
  },
  sectionsGap: {
    gap: 16,
  },
  sectionBlock: {
    gap: 6,
  },
  sectionLabel: {
    fontFamily: LIQUID_FONT,
    fontSize: 12,
    fontWeight: '700',
    color: T.textMuted,
    paddingHorizontal: 4,
    textTransform: 'uppercase',
    letterSpacing: 0.4,
  },
  m3ListGap: {
    gap: T.cardGap,
  },
  iosGroupedCard: {
    backgroundColor: T.card,
    borderRadius: T.outerRadius,
    overflow: 'hidden',
  },
  m3RowCard: {
    backgroundColor: T.card,
    borderRadius: T.innerRadius,
    overflow: 'hidden',
  },
  m3First: {
    borderTopLeftRadius: T.outerRadius,
    borderTopRightRadius: T.outerRadius,
  },
  m3Last: {
    borderBottomLeftRadius: T.outerRadius,
    borderBottomRightRadius: T.outerRadius,
  },
  iosRowWrap: {
    backgroundColor: T.card,
  },
  iosRowPressed: {
    backgroundColor: 'rgba(0, 0, 0, 0.03)',
  },
  iosSeparator: {
    height: StyleSheet.hairlineWidth,
    marginLeft: 14,
    backgroundColor: T.separator,
  },
  lineRowPressable: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 11,
    minHeight: 54,
  },
  tripRowPressable: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 11,
  },
  rowTextCol: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  rowTitle: {
    fontFamily: LIQUID_FONT,
    fontSize: 15,
    fontWeight: '600',
    color: T.text,
  },
  rowSub: {
    fontFamily: LIQUID_FONT,
    fontSize: 12,
    fontWeight: '500',
    color: T.textMuted,
  },
  rowRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  livePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: T.liveBg,
    paddingHorizontal: 7,
    paddingVertical: 2.5,
    borderRadius: 999,
  },
  liveDot: {
    width: 6,
    height: 6,
    borderRadius: 999,
    backgroundColor: T.liveFg,
  },
  livePillText: {
    fontFamily: LIQUID_FONT,
    fontSize: 11,
    fontWeight: '700',
    color: T.liveFg,
    fontVariant: ['tabular-nums'],
  },
  liveInlineRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  trainStatusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  inlineDelay: {
    fontFamily: LIQUID_FONT,
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  tripClock: {
    width: 48,
    fontFamily: LIQUID_FONT,
    fontSize: 16,
    fontWeight: '700',
    color: T.text,
    fontVariant: ['tabular-nums'],
  },
  tripMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
  },
  statusBadgeText: {
    fontFamily: LIQUID_FONT,
    fontSize: 11.5,
    fontWeight: '700',
  },
  schedText: {
    fontFamily: LIQUID_FONT,
    fontSize: 11.5,
    fontWeight: '500',
    color: T.textMuted,
  },
  platMiniChip: {
    backgroundColor: T.well,
    paddingHorizontal: 6,
    paddingVertical: 1.5,
    borderRadius: 5,
  },
  platMiniText: {
    fontFamily: LIQUID_FONT,
    fontSize: 11,
    fontWeight: '600',
    color: T.text,
    fontVariant: ['tabular-nums'],
  },
  bellBtn: {
    width: 30,
    height: 30,
    borderRadius: 999,
    backgroundColor: T.well,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stopsCollapseHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 4,
  },
  toggleActionText: {
    fontFamily: LIQUID_FONT,
    fontSize: 13,
    fontWeight: '600',
    color: T.accent,
  },
  stopDotSmall: {
    width: 8,
    height: 8,
    borderRadius: 999,
    backgroundColor: T.accent,
  },
  pickerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 11,
    backgroundColor: T.card,
  },
  // Wizard
  wizardCard: {
    backgroundColor: T.card,
    borderRadius: T.outerRadius,
    padding: 14,
    gap: 8,
  },
  wizardStep: {
    fontFamily: LIQUID_FONT,
    fontSize: 11,
    fontWeight: '700',
    color: T.accent,
    textTransform: 'uppercase',
    letterSpacing: 0.4,
  },
  wizardTitle: {
    fontFamily: LIQUID_FONT,
    fontSize: 16,
    fontWeight: '700',
    color: T.text,
  },
  wizardDirList: {
    gap: 6,
  },
  wizardDirBtn: {
    backgroundColor: T.well,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 12,
  },
  wizardDirBtnActive: {
    backgroundColor: T.accentSoft,
  },
  wizardDirText: {
    fontFamily: LIQUID_FONT,
    fontSize: 13,
    fontWeight: '600',
    color: T.text,
  },
  wizardDirTextActive: {
    color: T.accentSoftFg,
    fontWeight: '700',
  },
  wizardSearchWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    height: 38,
    borderRadius: 12,
    backgroundColor: T.well,
    paddingHorizontal: 12,
  },
  wizardAllBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: 4,
  },
  wizardAllText: {
    fontFamily: LIQUID_FONT,
    fontSize: 13,
    fontWeight: '700',
    color: T.accent,
  },
  wizardNum: {
    width: 24,
    fontFamily: LIQUID_FONT,
    fontSize: 13,
    fontWeight: '700',
    color: T.textMuted,
    fontVariant: ['tabular-nums'],
    textAlign: 'center',
  },
  // Empty
  emptyCard: {
    backgroundColor: T.card,
    borderRadius: T.outerRadius,
    padding: 24,
    alignItems: 'center',
  },
  emptyText: {
    fontFamily: LIQUID_FONT,
    fontSize: 14,
    color: T.textMuted,
    textAlign: 'center',
    lineHeight: 20,
  },
  // Skeleton
  skelRowInner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  skelStackCol: {
    width: 58,
    alignItems: 'center',
    gap: 4,
  },
  skelOpBar: {
    width: 26,
    height: 12,
    borderRadius: 4,
    backgroundColor: T.skeletonBar,
  },
  skelBadgeBar: {
    width: 40,
    height: 18,
    borderRadius: 6,
    backgroundColor: T.skeletonBar,
  },
  skelTextCol: {
    flex: 1,
    gap: 6,
  },
  skelTitleBar: {
    height: 14,
    borderRadius: 5,
    backgroundColor: T.skeletonBar,
  },
  skelSubBar: {
    width: '38%',
    height: 11,
    borderRadius: 5,
    backgroundColor: T.skeletonBar,
  },
  });
}
