import React, { useEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import {
  ActivityIndicator,
  Animated,
  BackHandler,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { ArrowLeft, Info, MapPin, RefreshCw } from 'lucide-react-native';
import { formatClockTime, type RouteStopInfo, type VehicleRouteDetails } from '@livetracking/shared';
import { LIQUID_FONT } from '../theme/liquidGlass';
import { usePlatformTheme, type AppPalette } from '../theme/PlatformThemeContext';

export interface RfiTrainStop {
  stazione: string;
  orario: string | null;
}

export interface RfiTrainEntry {
  vettore: string;
  vettoreImg?: string | null;
  categoria: string;
  categoriaImg?: string | null;
  numero: string;
  destinazione: string;
  orario: string;
  ritardo: string | null;
  binario: string | null;
  inPartenza: boolean;
  fermate: RfiTrainStop[];
  note: string | null;
}

export interface RfiTrackVehicle {
  id: string;
  lat: number;
  lon: number;
}

export interface RfiTrainTrackResponse {
  found: boolean;
  vehicle?: RfiTrackVehicle;
  route?: VehicleRouteDetails | null;
}

function buildDetailTheme(isAndroid: boolean, palette: AppPalette) {
  return isAndroid
    ? {
        bg: palette.bg,
        surface: palette.surface,
        surfaceAlt: palette.surfaceAlt,
        control: palette.well,
        cardBorder: palette.isDark ? palette.border : 'transparent',
        cardBorderWidth: palette.isDark ? 1 : 0,
        text: palette.text,
        textSecondary: palette.textMuted,
        textTertiary: palette.textTertiary,
        separator: palette.isDark ? palette.sep : 'transparent',
        lineColor: palette.accent,
        nodeEnd: palette.accent,
        live: palette.success,
        liveRing: palette.isDark ? 'rgba(52, 211, 153, 0.28)' : 'rgba(45, 106, 79, 0.22)',
        liveBg: palette.successBg,
        platConfBg: palette.accentSoft,
        platConfFg: palette.accentSoftFg,
        platProgBg: 'transparent',
        platProgFg: palette.textMuted,
        platProgBorder: palette.isDark ? 'rgba(255, 255, 255, 0.28)' : '#AEBDB4',
        warnBg: palette.isDark ? '#3B2818' : '#FCE8D5',
        warnFg: palette.isDark ? '#FCD34D' : '#7A4408',
        lateBg: palette.dangerBg,
        lateFg: palette.danger,
        earlyBg: palette.isDark ? '#1A3047' : '#D7E8F7',
        earlyFg: palette.isDark ? '#93C5FD' : '#174B7A',
        radiusCard: 24,
        radiusRow: 8,
        radiusFirstLast: 22,
        cardGap: 3,
        pillRadius: 999,
        backBg: palette.well,
        refreshBg: palette.accentSoft,
        refreshFg: palette.accentSoftFg,
        skeletonBar: palette.isDark ? 'rgba(255, 255, 255, 0.12)' : palette.well,
      }
    : {
        bg: palette.bg,
        surface: palette.surface,
        surfaceAlt: palette.surfaceAlt,
        control: palette.well,
        cardBorder: palette.border,
        cardBorderWidth: 1,
        text: palette.text,
        textSecondary: palette.textMuted,
        textTertiary: palette.textTertiary,
        separator: palette.sep,
        lineColor: palette.accent,
        nodeEnd: palette.accent,
        live: palette.success,
        liveRing: palette.isDark ? 'rgba(52, 211, 153, 0.28)' : 'rgba(34, 160, 85, 0.24)',
        liveBg: palette.successBg,
        platConfBg: palette.accentSoft,
        platConfFg: palette.accentSoftFg,
        platProgBg: 'transparent',
        platProgFg: palette.textMuted,
        platProgBorder: palette.isDark ? 'rgba(255, 255, 255, 0.28)' : '#C7C7CC',
        warnBg: palette.isDark ? '#3B2818' : '#FFF3E0',
        warnFg: palette.isDark ? '#FCD34D' : '#B85D00',
        lateBg: palette.dangerBg,
        lateFg: palette.danger,
        earlyBg: palette.isDark ? '#1A3047' : '#E8F1FD',
        earlyFg: palette.isDark ? '#93C5FD' : '#1453B8',
        radiusCard: 16,
        radiusRow: 0,
        radiusFirstLast: 16,
        cardGap: 0,
        pillRadius: 8,
        backBg: 'transparent',
        refreshBg: 'transparent',
        refreshFg: palette.text,
        skeletonBar: palette.isDark ? 'rgba(255, 255, 255, 0.12)' : 'rgba(118, 118, 128, 0.14)',
      };
}

type DetailTheme = ReturnType<typeof buildDetailTheme>;

const STOP_SKELETON_WIDTHS = ['64%', '52%', '46%', '58%', '48%', '56%'] as const;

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
const ACRONYMS = new Set(['FS', 'AV', 'FN', 'SBB', 'CFF', 'FFS', 'DB', 'SNCF']);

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

function shortCatCode(categoria: string): string {
  const c = categoria.trim().toUpperCase().replace(/['’`\s]/g, '');
  if (c === 'FRECCIAROSSA') return 'FR';
  if (c === 'FRECCIARGENTO') return 'FA';
  if (c === 'FRECCIABIANCA') return 'FB';
  if (c === 'REGIONALEVELOCE') return 'RV';
  if (c === 'REGIOEXPRESS') return 'RE';
  if (c === 'REGIONALE' || c === 'REG') return 'R';
  if (c === 'INTERCITY') return 'IC';
  if (c === 'INTERCITYNOTTE') return 'ICN';
  if (c === 'EUROCITY') return 'EC';
  if (c === 'EURONIGHT') return 'EN';
  return c || 'TR';
}

function formatPlatformLabel(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '—') return null;
  return /^bin\.?/i.test(trimmed) ? trimmed : `Bin. ${trimmed}`;
}

interface NormalizedStop {
  key: string;
  name: string;
  arrSched: string | null;
  depSched: string | null;
  mainSched: string | null;
  mainReal: string | null;
  delayMin: number;
  platform: string | null;
  confirmed: boolean;
  role: 'current' | 'intermediate' | 'destination';
}

function buildStopsFromRoute(
  allStops: RouteStopInfo[],
  overallDelayMin: number | null,
  currentStationName: string,
  boardPlatform?: string | null,
): NormalizedStop[] {
  const normCur = currentStationName.trim().toLowerCase();
  const hasExplicitNext = allStops.some((s) => s.isNext);

  return allStops.map((s, idx) => {
    const isFirst = idx === 0;
    const isLast = idx === allStops.length - 1;
    const role: NormalizedStop['role'] = isLast
      ? 'destination'
      : s.isNext || (!hasExplicitNext && isFirst)
        ? 'current'
        : 'intermediate';

    const rawDelayMin =
      typeof s.delaySec === 'number' && Number.isFinite(s.delaySec)
        ? Math.round(s.delaySec / 60)
        : !s.isPassed && overallDelayMin !== null
          ? overallDelayMin
          : 0;

    const arrSchedMs = isFirst ? undefined : (s.scheduledArrivalMs ?? s.scheduledTimeMs);
    const depSchedMs = isLast ? undefined : (s.scheduledDepartureMs ?? s.scheduledTimeMs);
    const arrRealMs = isFirst
      ? undefined
      : (s.realArrivalMs ?? s.arrivalTimeMs ?? s.realTimeMs ?? (arrSchedMs && rawDelayMin ? arrSchedMs + rawDelayMin * 60_000 : arrSchedMs));
    const depRealMs = isLast
      ? undefined
      : (s.realDepartureMs ?? s.realTimeMs ?? (depSchedMs && rawDelayMin ? depSchedMs + rawDelayMin * 60_000 : depSchedMs));

    const arrSched = formatClockTime(arrSchedMs) ?? null;
    const depSched = formatClockTime(depSchedMs) ?? null;
    const mainSched = isLast ? arrSched : depSched ?? arrSched;
    const mainReal = isLast
      ? (formatClockTime(arrRealMs) ?? arrSched)
      : (formatClockTime(depRealMs) ?? formatClockTime(arrRealMs) ?? mainSched);

    const normStop = s.name.trim().toLowerCase();
    const isBoardStation = Boolean(normCur && normStop === normCur);
    const rawPlat = s.confirmedPlatform || s.platformLabel || s.scheduledPlatform || (isBoardStation ? boardPlatform : null);
    const platform = formatPlatformLabel(rawPlat);
    const confirmed = Boolean(
      s.confirmedPlatform ||
        s.isPlatformConfirmed === true ||
        (s.isPlatformConfirmed === undefined && isBoardStation && boardPlatform),
    );

    return {
      key: `${s.id}-${idx}`,
      name: formatStationName(s.name) || s.name,
      arrSched,
      depSched,
      mainSched,
      mainReal,
      delayMin: mainSched && mainReal && mainSched !== mainReal ? rawDelayMin : 0,
      platform,
      confirmed,
      role,
    };
  });
}

function buildStopsFromBoard(
  train: RfiTrainEntry,
  stationName: string,
  arrivals: boolean,
  overallDelayMin?: number | null,
): NormalizedStop[] {
  const boardPlat = formatPlatformLabel(train.binario);
  const formattedCur = formatStationName(stationName) || stationName;
  const norm = (v: string) =>
    v.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');
  const curNorm = norm(formattedCur);
  const delayMin = typeof overallDelayMin === 'number' && Number.isFinite(overallDelayMin) ? overallDelayMin : 0;
  const stops: NormalizedStop[] = [];
  const hasCurInFermate = train.fermate.some((f) => norm(formatStationName(f.stazione) || f.stazione) === curNorm);

  if (!arrivals && !hasCurInFermate) {
    stops.push({
      key: 'cur-station',
      name: formattedCur,
      arrSched: null,
      depSched: train.orario,
      mainSched: train.orario,
      mainReal: train.orario,
      delayMin,
      platform: boardPlat,
      confirmed: Boolean(boardPlat),
      role: 'current',
    });
  }
  train.fermate.forEach((f, idx) => {
    const isLast = idx === train.fermate.length - 1;
    const name = formatStationName(f.stazione) || f.stazione;
    const isCur = norm(name) === curNorm;
    stops.push({
      key: `${f.stazione}-${idx}`,
      name,
      arrSched: isLast ? f.orario : null,
      depSched: isLast ? null : f.orario,
      mainSched: f.orario,
      mainReal: f.orario,
      delayMin,
      platform: isCur ? boardPlat : null,
      confirmed: isCur ? Boolean(boardPlat) : false,
      role: isLast && !arrivals ? 'destination' : isCur ? 'current' : idx === 0 && arrivals ? 'current' : 'intermediate',
    });
  });
  if (arrivals && !hasCurInFermate) {
    stops.push({
      key: 'cur-station-arr',
      name: formattedCur,
      arrSched: train.orario,
      depSched: null,
      mainSched: train.orario,
      mainReal: train.orario,
      delayMin,
      platform: boardPlat,
      confirmed: Boolean(boardPlat),
      role: 'destination',
    });
  }
  if (stops.length === 1 && train.destinazione && norm(train.destinazione) !== curNorm) {
    stops.push({
      key: 'fallback-dest',
      name: formatStationName(train.destinazione) || train.destinazione,
      arrSched: null,
      depSched: null,
      mainSched: null,
      mainReal: null,
      delayMin,
      platform: null,
      confirmed: false,
      role: 'destination',
    });
  }
  return stops;
}

interface TrainDetailViewProps {
  topInset: number;
  bottomInset: number;
  stationName: string;
  arrivals: boolean;
  train: RfiTrainEntry;
  trackInfo?: RfiTrainTrackResponse;
  loadingTrack: boolean;
  updatedAt?: string | null;
  onBack: () => void;
  onRefresh: () => void;
  onOpenStation?: (stationName: string) => void;
  onTrackOnMap?: (vehicleId: string, lat?: number, lon?: number) => void;
}

export const TrainDetailView = React.memo(function TrainDetailView({
  topInset,
  bottomInset,
  stationName,
  arrivals,
  train,
  trackInfo,
  loadingTrack,
  updatedAt,
  onBack,
  onRefresh,
  onOpenStation,
  onTrackOnMap,
}: TrainDetailViewProps) {
  const { isAndroid: IS_ANDROID, palette } = usePlatformTheme();
  const T = useMemo(() => buildDetailTheme(IS_ANDROID, palette), [IS_ANDROID, palette]);
  const styles = useMemo(() => createStyles(T, IS_ANDROID), [T, IS_ANDROID]);
  const catCode = shortCatCode(train.categoria);
  const titleLabel = `${catCode} ${train.numero}`;
  const showStopsSkeleton = loadingTrack && !trackInfo;
  const scrollRef = useRef<ComponentRef<typeof ScrollView> | null>(null);
  const [skeletonOpacity] = useState(() => new Animated.Value(0.5));

  useEffect(() => {
    scrollRef.current?.scrollTo({ y: 0, animated: false });
  }, [train.numero]);

  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      onBack();
      return true;
    });
    return () => sub.remove();
  }, [onBack]);

  useEffect(() => {
    if (!showStopsSkeleton) {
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
  }, [showStopsSkeleton, skeletonOpacity]);

  const overallDelayMin =
    typeof trackInfo?.route?.delaySec === 'number' && Number.isFinite(trackInfo.route.delaySec)
      ? Math.round(trackInfo.route.delaySec / 60)
      : (() => {
          const parsed = parseInt((train.ritardo || '').replace(/[^\d-]/g, ''), 10);
          return Number.isFinite(parsed) ? parsed : null;
        })();

  const isCancelled = Boolean(
    trackInfo?.route?.isCancelled || /cancell|soppr/i.test(train.ritardo || ''),
  );

  const hasVtStops = Boolean(
    trackInfo?.found && trackInfo.route?.allStops && trackInfo.route.allStops.length > 0,
  );

  const stops = useMemo<NormalizedStop[]>(() => {
    const vtStops = trackInfo?.found ? trackInfo.route?.allStops : undefined;
    if (vtStops && vtStops.length > 0) {
      // Keep ViaggiaTreno 100% pure: never mix iechub's boardPlatform into VT stops.
      return buildStopsFromRoute(vtStops, overallDelayMin, stationName, undefined);
    }
    return buildStopsFromBoard(train, stationName, arrivals, overallDelayMin);
  }, [arrivals, overallDelayMin, stationName, trackInfo, train]);

  const originName = stops[0]?.name || formatStationName(stationName);
  const destName = stops[stops.length - 1]?.name || formatStationName(train.destinazione);
  const depTime = stops[0]?.mainSched || train.orario;
  const arrTime = stops[stops.length - 1]?.mainReal || stops[stops.length - 1]?.mainSched || '—';
  const normStationKey = (val: string) =>
    val
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]/g, '');
  const normBoardStation = normStationKey(stationName);
  const matchedVtStop = hasVtStops
    ? stops.find((s) => normStationKey(s.name) === normBoardStation) ??
      stops.find((s) => s.role === 'current')
    : undefined;
  const fallbackBoardPlatform = formatPlatformLabel(train.binario);
  const boardPlatform = matchedVtStop?.platform ?? fallbackBoardPlatform;
  const isBoardPlatConfirmed = matchedVtStop?.platform
    ? Boolean(matchedVtStop.confirmed)
    : Boolean(fallbackBoardPlatform);

  const statusMeta = useMemo(() => {
    if (isCancelled) {
      return { bg: T.lateBg, fg: T.lateFg, dot: T.lateFg, text: 'Cancellato' };
    }
    if (overallDelayMin !== null && overallDelayMin > 0) {
      const isMinor = overallDelayMin <= 3;
      const prefix = train.inPartenza ? (arrivals ? 'In arrivo · ' : 'In partenza · ') : '';
      return {
        bg: isMinor ? T.warnBg : T.lateBg,
        fg: isMinor ? T.warnFg : T.lateFg,
        dot: isMinor ? T.warnFg : T.lateFg,
        text: `${prefix}+${overallDelayMin} min ritardo`,
      };
    }
    if (overallDelayMin !== null && overallDelayMin < 0) {
      return {
        bg: T.earlyBg,
        fg: T.earlyFg,
        dot: T.earlyFg,
        text: `${overallDelayMin} min anticipo`,
      };
    }
    if (overallDelayMin === null) {
      return {
        bg: T.control,
        fg: T.textSecondary,
        dot: T.textTertiary,
        text: train.inPartenza
          ? arrivals
            ? 'In arrivo · Orario programmato'
            : 'In partenza · Orario programmato'
          : 'Orario programmato',
      };
    }
    return {
      bg: T.liveBg,
      fg: T.live,
      dot: T.live,
      text: train.inPartenza ? (arrivals ? 'In arrivo · In orario' : 'In partenza · In orario') : 'In orario',
    };
  }, [T, arrivals, isCancelled, overallDelayMin, train.inPartenza]);

  const bottomPad = Math.max(114, bottomInset + 96);

  return (
    <View style={[styles.root, { paddingTop: Math.max(12, topInset + 6) }]}>
      {/* Topbar */}
      <View style={styles.topbar}>
        <View style={styles.navLeft}>
          <Pressable
            onPress={onBack}
            hitSlop={10}
            style={({ pressed }) => [styles.btnBack, pressed && { opacity: 0.7 }]}
            accessibilityRole="button"
            accessibilityLabel="Indietro"
          >
            <ArrowLeft size={20} color={T.text} />
          </Pressable>
          <Text style={styles.navTitle}>{titleLabel}</Text>
        </View>

        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          {trackInfo?.found && trackInfo.vehicle && onTrackOnMap ? (
            <Pressable
              onPress={() =>
                onTrackOnMap(
                  trackInfo.vehicle!.id,
                  trackInfo.vehicle!.lat,
                  trackInfo.vehicle!.lon,
                )
              }
              hitSlop={8}
              style={({ pressed }) => [
                styles.btnRefresh,
                { width: 'auto', paddingHorizontal: 11, flexDirection: 'row', gap: 5 },
                pressed && { opacity: 0.75 },
              ]}
              accessibilityRole="button"
              accessibilityLabel="Segui treno su mappa"
            >
              <MapPin size={14} color={T.refreshFg} />
              <Text style={{ fontSize: 12.5, fontWeight: '700', color: T.refreshFg }}>Mappa</Text>
            </Pressable>
          ) : null}
          <Pressable
            onPress={onRefresh}
            disabled={loadingTrack}
            hitSlop={10}
            style={({ pressed }) => [styles.btnRefresh, pressed && { opacity: 0.75 }]}
            accessibilityRole="button"
            accessibilityLabel="Aggiorna"
          >
            {loadingTrack ? (
              <ActivityIndicator size="small" color={T.refreshFg} />
            ) : (
              <RefreshCw size={17} color={T.refreshFg} />
            )}
          </Pressable>
        </View>
      </View>

      <ScrollView
        ref={scrollRef}
        style={styles.scroll}
        contentContainerStyle={[styles.content, { paddingBottom: bottomPad }]}
        showsVerticalScrollIndicator={false}
      >
        {/* Recap Card */}
        <View style={styles.recapCard}>
          <View style={styles.recapTop}>
            <Text numberOfLines={1} style={styles.trainMeta}>
              {[train.vettore || train.categoria, train.numero].filter(Boolean).join(' · ')}
            </Text>
            {updatedAt ? <Text style={styles.updatedTime}>Agg. {updatedAt}</Text> : null}
          </View>

          <Text style={styles.routeTitle}>
            {originName} → {destName}
          </Text>

          {showStopsSkeleton ? (
            <Animated.View
              style={{
                width: 108,
                height: 28,
                borderRadius: 999,
                backgroundColor: T.skeletonBar,
                opacity: skeletonOpacity,
                marginTop: 2,
                marginBottom: 14,
              }}
            />
          ) : (
            <View style={[styles.statusPill, { backgroundColor: statusMeta.bg }]}>
              <View style={[styles.liveDot, { backgroundColor: statusMeta.dot }]} />
              <Text style={[styles.statusPillText, { color: statusMeta.fg }]}>
                {statusMeta.text}
              </Text>
            </View>
          )}

          {/* 3-Column Metrics Grid */}
          <View style={styles.recapGrid}>
            <View style={styles.metric}>
              <Text style={styles.metricLabel}>Partenza</Text>
              <Text style={styles.metricValue}>{depTime}</Text>
            </View>
            <View style={[styles.metric, styles.metricSep]}>
              <Text style={styles.metricLabel}>Arrivo</Text>
              {showStopsSkeleton ? (
                <Animated.View style={[styles.skelArrValue, { opacity: skeletonOpacity }]} />
              ) : (
                <Text style={styles.metricValue}>{arrTime}</Text>
              )}
            </View>
            <View style={[styles.metric, styles.metricSep]}>
              <Text style={styles.metricLabel}>Binario</Text>
              {boardPlatform ? (
                <View style={[styles.platPill, isBoardPlatConfirmed ? styles.platConf : styles.platProg]}>
                  <Text
                    style={[
                      styles.platPillText,
                      isBoardPlatConfirmed ? styles.platConfText : styles.platProgText,
                    ]}
                  >
                    {boardPlatform}
                  </Text>
                </View>
              ) : (
                <Text style={[styles.metricValue, { color: T.textTertiary }]}>—</Text>
              )}
            </View>
          </View>
        </View>

        {/* Stops Section Header + Platform Legend */}
        <View style={styles.sectionHead}>
          <Text style={styles.sectionTitle}>FERMATE</Text>
          <View style={styles.legend}>
            <View style={styles.legendItem}>
              <View style={styles.dotConf} />
              <Text style={styles.legendText}>Confermato</Text>
            </View>
            <View style={styles.legendItem}>
              <View style={styles.dotProg} />
              <Text style={styles.legendText}>Programmato</Text>
            </View>
          </View>
        </View>

        {/* Stops List (Exact 4-column layout, skeleton while loading ViaggiaTreno) */}
        <View style={styles.stopsList}>
          {showStopsSkeleton
            ? STOP_SKELETON_WIDTHS.map((nameWidth, idx) => {
                const isFirst = idx === 0;
                const isLast = idx === STOP_SKELETON_WIDTHS.length - 1;
                return (
                  <View
                    key={`skel-${idx}`}
                    style={[
                      styles.stopRow,
                      IS_ANDROID && isFirst && styles.m3First,
                      IS_ANDROID && isLast && styles.m3Last,
                    ]}
                  >
                    <View style={styles.trackCol}>
                      {!isFirst && <View style={styles.skelTrackTop} />}
                      {!isLast && <View style={styles.skelTrackBottom} />}
                      <View style={styles.skelNode} />
                    </View>

                    <Animated.View style={[styles.timeStack, { opacity: skeletonOpacity }]}>
                      <View style={styles.skelTimeBar} />
                    </Animated.View>

                    <Animated.View style={[styles.stopInfo, { opacity: skeletonOpacity }]}>
                      <View style={[styles.skelNameBar, { width: nameWidth }]} />
                    </Animated.View>

                    <Animated.View style={[styles.skelPlatBar, { opacity: skeletonOpacity }]} />

                    {!IS_ANDROID && !isLast && <View style={styles.iosRowSep} />}
                  </View>
                );
              })
            : stops.map((s, idx) => {
            const isFirst = idx === 0;
            const isLast = idx === stops.length - 1;
            const isDest = s.role === 'destination';
            const isCurrent = s.role === 'current';
            const hasDelay = s.delayMin > 0;
            const hasEarly = s.delayMin < 0;
            const showSubArr = !isDest && Boolean(s.arrSched);

            return (
              <Pressable
                key={s.key}
                disabled={!onOpenStation}
                onPress={() => onOpenStation?.(s.name)}
                style={({ pressed }) => [
                  styles.stopRow,
                  IS_ANDROID && isFirst && styles.m3First,
                  IS_ANDROID && isLast && styles.m3Last,
                  pressed && onOpenStation && { opacity: 0.65 },
                ]}
              >
                {/* 1. Timeline Track */}
                <View style={styles.trackCol}>
                  {!isFirst && <View style={styles.trackTopLine} />}
                  {!isLast && <View style={styles.trackBottomLine} />}
                  <View
                    style={[
                      styles.node,
                      isCurrent && styles.nodeCurrent,
                      isDest && styles.nodeDest,
                    ]}
                  />
                </View>

                {/* 2. Time Stack (arr. secondary above dep. primary) */}
                <View style={styles.timeStack}>
                  {showSubArr ? <Text style={styles.tSub}>arr. {s.arrSched}</Text> : null}
                  <Text
                    style={[
                      styles.tMain,
                      (isCurrent || isDest) && styles.tMainBold,
                      hasDelay && { color: T.lateFg },
                      hasEarly && { color: T.earlyFg },
                    ]}
                  >
                    {s.mainReal || s.mainSched || '--:--'}
                  </Text>
                </View>

                {/* 3. Station Name + Conditional Delay */}
                <View style={styles.stopInfo}>
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.stopName,
                      (isCurrent || isDest) && styles.stopNameBold,
                    ]}
                  >
                    {s.name}
                  </Text>
                  {(hasDelay || hasEarly) && (
                    <View style={styles.delayRow}>
                      <View
                        style={[
                          styles.delayBadge,
                          {
                            backgroundColor: hasEarly
                              ? T.earlyBg
                              : s.delayMin <= 3
                                ? T.warnBg
                                : T.lateBg,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.delayBadgeText,
                            {
                              color: hasEarly
                                ? T.earlyFg
                                : s.delayMin <= 3
                                  ? T.warnFg
                                  : T.lateFg,
                            },
                          ]}
                        >
                          {s.delayMin > 0 ? `+${s.delayMin}'` : `${s.delayMin}'`}
                        </Text>
                      </View>
                      {s.mainSched ? (
                        <Text style={styles.schedStrike}>{s.mainSched}</Text>
                      ) : null}
                    </View>
                  )}
                </View>

                {/* 4. Platform Pill (Confermato vs Programmato) */}
                {s.platform ? (
                  <View style={[styles.platPill, s.confirmed ? styles.platConf : styles.platProg]}>
                    <Text
                      style={[
                        styles.platPillText,
                        s.confirmed ? styles.platConfText : styles.platProgText,
                      ]}
                    >
                      {s.platform}
                    </Text>
                  </View>
                ) : (
                  <View style={{ width: 10 }} />
                )}

                {!IS_ANDROID && !isLast && <View style={styles.iosRowSep} />}
              </Pressable>
            );
          })}
        </View>

        {/* Train Note & Live Tracking below stops */}
        {(train.note || trackInfo?.route?.lastDetectedStopName) && (
          <View style={styles.noteCard}>
            {trackInfo?.route?.lastDetectedStopName ? (
              <Text style={styles.beaconText}>
                Ultimo rilevamento:{' '}
                <Text style={styles.beaconStrong}>
                  {formatStationName(trackInfo.route.lastDetectedStopName)}
                </Text>
              </Text>
            ) : null}
            {train.note ? (
              <View style={styles.noteRow}>
                <Info size={14} color={T.lineColor} />
                <Text style={styles.noteText}>{train.note}</Text>
              </View>
            ) : null}
          </View>
        )}

        {trackInfo?.found && trackInfo.vehicle && onTrackOnMap ? (
          <Pressable
            onPress={() =>
              onTrackOnMap(
                trackInfo.vehicle!.id,
                trackInfo.vehicle!.lat,
                trackInfo.vehicle!.lon,
              )
            }
            style={({ pressed }) => [styles.trackBtn, pressed && { opacity: 0.82 }]}
          >
            <MapPin size={15} color="#FFFFFF" />
            <Text style={styles.trackBtnText}>Segui treno su mappa</Text>
          </Pressable>
        ) : null}
      </ScrollView>
    </View>
  );
});

function createStyles(T: DetailTheme, IS_ANDROID: boolean) {
  return StyleSheet.create({
  root: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 36,
    backgroundColor: T.bg,
  },
  topbar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    marginBottom: 14,
  },
  navLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  btnBack: {
    width: 34,
    height: 34,
    borderRadius: 999,
    backgroundColor: T.backBg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  navTitle: {
    fontFamily: LIQUID_FONT,
    fontSize: 18,
    fontWeight: '700',
    letterSpacing: -0.3,
    color: T.text,
  },
  btnRefresh: {
    width: 34,
    height: 34,
    borderRadius: 999,
    backgroundColor: T.refreshBg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scroll: {
    flex: 1,
  },
  content: {
    paddingHorizontal: 16,
  },
  recapCard: {
    backgroundColor: T.surface,
    borderWidth: T.cardBorderWidth,
    borderColor: T.cardBorder,
    borderRadius: T.radiusCard,
    padding: 16,
    marginBottom: 18,
  },
  recapTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    marginBottom: 4,
  },
  trainMeta: {
    flex: 1,
    fontFamily: LIQUID_FONT,
    fontSize: 12,
    fontWeight: '600',
    color: T.textSecondary,
  },
  updatedTime: {
    fontFamily: LIQUID_FONT,
    fontSize: 11,
    color: T.textTertiary,
    fontVariant: ['tabular-nums'],
  },
  routeTitle: {
    fontFamily: LIQUID_FONT,
    fontSize: 21,
    fontWeight: '800',
    letterSpacing: -0.45,
    color: T.text,
    marginBottom: 10,
  },
  statusPill: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: T.pillRadius,
    marginBottom: 14,
  },
  liveDot: {
    width: 7,
    height: 7,
    borderRadius: 999,
  },
  statusPillText: {
    fontFamily: LIQUID_FONT,
    fontSize: 12,
    fontWeight: '700',
  },
  recapGrid: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    ...(IS_ANDROID
      ? {
          backgroundColor: T.surfaceAlt,
          borderRadius: 16,
          paddingHorizontal: 12,
          paddingVertical: 10,
        }
      : {
          paddingTop: 12,
          borderTopWidth: StyleSheet.hairlineWidth,
          borderTopColor: T.separator,
        }),
  },
  metric: {
    flex: 1,
    gap: 4,
  },
  metricSep: {
    paddingLeft: 12,
    borderLeftWidth: IS_ANDROID ? 0 : StyleSheet.hairlineWidth,
    borderLeftColor: T.separator,
  },
  metricLabel: {
    fontFamily: LIQUID_FONT,
    fontSize: 11,
    fontWeight: '500',
    color: T.textSecondary,
  },
  metricValue: {
    fontFamily: LIQUID_FONT,
    fontSize: 16,
    fontWeight: '700',
    color: T.text,
    fontVariant: ['tabular-nums'],
    letterSpacing: -0.3,
  },
  platPill: {
    alignSelf: 'flex-start',
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 999,
  },
  platConf: {
    backgroundColor: T.platConfBg,
    borderWidth: 1,
    borderColor: 'transparent',
  },
  platProg: {
    backgroundColor: T.platProgBg,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: T.platProgBorder,
  },
  platPillText: {
    fontFamily: LIQUID_FONT,
    fontSize: 12,
    fontVariant: ['tabular-nums'],
  },
  platConfText: {
    color: T.platConfFg,
    fontWeight: '700',
  },
  platProgText: {
    color: T.platProgFg,
    fontWeight: '500',
  },
  sectionHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 4,
    marginBottom: 8,
  },
  sectionTitle: {
    fontFamily: LIQUID_FONT,
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 0.5,
    color: T.textSecondary,
  },
  legend: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  legendItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  legendText: {
    fontFamily: LIQUID_FONT,
    fontSize: 10,
    fontWeight: '600',
    color: T.textTertiary,
  },
  dotConf: {
    width: 8,
    height: 8,
    borderRadius: 999,
    backgroundColor: T.platConfFg,
  },
  dotProg: {
    width: 8,
    height: 8,
    borderRadius: 999,
    borderWidth: 1.5,
    borderStyle: 'dashed',
    borderColor: T.platProgFg,
  },
  stopsList: {
    gap: T.cardGap,
    ...(IS_ANDROID
      ? null
      : {
          backgroundColor: T.surface,
          borderWidth: T.cardBorderWidth,
          borderColor: T.cardBorder,
          borderRadius: T.radiusCard,
          overflow: 'hidden',
        }),
  },
  stopRow: {
    position: 'relative',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    minHeight: 52,
    backgroundColor: T.surface,
    borderRadius: T.radiusRow,
  },
  m3First: {
    borderTopLeftRadius: T.radiusFirstLast,
    borderTopRightRadius: T.radiusFirstLast,
  },
  m3Last: {
    borderBottomLeftRadius: T.radiusFirstLast,
    borderBottomRightRadius: T.radiusFirstLast,
  },
  iosRowSep: {
    position: 'absolute',
    left: 98,
    right: 14,
    bottom: 0,
    height: StyleSheet.hairlineWidth,
    backgroundColor: T.separator,
  },
  trackCol: {
    width: 20,
    alignSelf: 'stretch',
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  trackTopLine: {
    position: 'absolute',
    top: -12,
    bottom: '50%',
    width: 2,
    backgroundColor: T.lineColor,
  },
  trackBottomLine: {
    position: 'absolute',
    top: '50%',
    bottom: -12,
    width: 2,
    backgroundColor: T.lineColor,
  },
  node: {
    position: 'relative',
    zIndex: 2,
    width: 11,
    height: 11,
    borderRadius: 999,
    backgroundColor: T.surface,
    borderWidth: 2,
    borderColor: T.lineColor,
  },
  nodeCurrent: {
    width: 12,
    height: 12,
    backgroundColor: T.live,
    borderColor: T.live,
    shadowColor: T.live,
    shadowOpacity: 0.35,
    shadowRadius: 5,
    shadowOffset: { width: 0, height: 0 },
  },
  nodeDest: {
    backgroundColor: T.nodeEnd,
    borderColor: T.nodeEnd,
  },
  timeStack: {
    width: 56,
    alignItems: 'flex-start',
  },
  tSub: {
    fontFamily: LIQUID_FONT,
    fontSize: 10.5,
    fontWeight: '500',
    color: T.textTertiary,
    fontVariant: ['tabular-nums'],
    marginBottom: 1,
  },
  tMain: {
    fontFamily: LIQUID_FONT,
    fontSize: 15,
    fontWeight: '600',
    color: T.text,
    fontVariant: ['tabular-nums'],
  },
  tMainBold: {
    fontWeight: '700',
  },
  stopInfo: {
    flex: 1,
    minWidth: 0,
  },
  stopName: {
    fontFamily: LIQUID_FONT,
    fontSize: 15,
    fontWeight: '500',
    letterSpacing: -0.2,
    color: T.text,
  },
  stopNameBold: {
    fontWeight: '700',
  },
  delayRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 3,
  },
  delayBadge: {
    paddingHorizontal: 6,
    paddingVertical: 1.5,
    borderRadius: 6,
  },
  delayBadgeText: {
    fontFamily: LIQUID_FONT,
    fontSize: 10,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  schedStrike: {
    fontFamily: LIQUID_FONT,
    fontSize: 11,
    color: T.textTertiary,
    textDecorationLine: 'line-through',
    fontVariant: ['tabular-nums'],
  },
  noteCard: {
    marginTop: 14,
    backgroundColor: T.surface,
    borderWidth: T.cardBorderWidth,
    borderColor: T.cardBorder,
    borderRadius: IS_ANDROID ? 18 : 12,
    padding: 13,
    gap: 6,
  },
  beaconText: {
    fontFamily: LIQUID_FONT,
    fontSize: 12.5,
    color: T.textSecondary,
  },
  beaconStrong: {
    fontWeight: '700',
    color: T.text,
  },
  noteRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
  },
  noteText: {
    flex: 1,
    fontFamily: LIQUID_FONT,
    fontSize: 12.5,
    lineHeight: 18,
    color: T.textSecondary,
    fontWeight: '500',
  },
  trackBtn: {
    marginTop: 14,
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    backgroundColor: T.lineColor,
    paddingHorizontal: 16,
    paddingVertical: 11,
    borderRadius: IS_ANDROID ? 999 : 12,
  },
  trackBtnText: {
    fontFamily: LIQUID_FONT,
    fontSize: 13.5,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  // Loading skeleton placeholders
  skelArrValue: {
    width: 48,
    height: 18,
    borderRadius: 6,
    backgroundColor: T.skeletonBar,
    marginTop: 1,
  },
  skelTrackTop: {
    position: 'absolute',
    top: -12,
    bottom: '50%',
    width: 2,
    backgroundColor: T.skeletonBar,
  },
  skelTrackBottom: {
    position: 'absolute',
    top: '50%',
    bottom: -12,
    width: 2,
    backgroundColor: T.skeletonBar,
  },
  skelNode: {
    position: 'relative',
    zIndex: 2,
    width: 11,
    height: 11,
    borderRadius: 999,
    backgroundColor: T.skeletonBar,
  },
  skelTimeBar: {
    width: 42,
    height: 15,
    borderRadius: 5,
    backgroundColor: T.skeletonBar,
  },
  skelNameBar: {
    height: 15,
    borderRadius: 5,
    backgroundColor: T.skeletonBar,
  },
  skelPlatBar: {
    width: 48,
    height: 22,
    borderRadius: 999,
    backgroundColor: T.skeletonBar,
  },
  });
}
