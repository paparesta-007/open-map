import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  Dimensions,
  Easing,
  Image,
  Linking,
  Modal,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  ArrowRight,
  Bell,
  Bus,
  CalendarClock,
  ChevronDown,
  ChevronLeft,
  ChevronUp,
  ExternalLink,
  Info,
  Maximize2,
  MoreHorizontal,
  Plane,
  Share2,
  Ship,
  Star,
  TrainFront,
  X,
} from 'lucide-react-native';
import { useAppActive } from '../hooks/useAppActive';
import {
  CATEGORY_THEMES,
  formatClockTime,
  formatDelayStatus,
  resolveOperatorLogo,
  resolveRailServiceLabel,
  resolveRoadmapColor,
  type RouteStopInfo,
  type StopSelection,
  type TimetableTarget,
  type VehicleRecord,
  type VehicleRouteDetails,
} from '@livetracking/shared';
import { getBundledOperatorIcon } from '../assets/operatorIcons';
import { LIQUID_COLORS, liquidStyles } from '../theme/liquidGlass';
import { usePlatformTheme } from '../theme/PlatformThemeContext';
import { CompactOperatorBadge } from './CompactBadges';
import { DraggableBottomSheet } from './DraggableBottomSheet';
import { ConfirmActionModal } from './ConfirmActionModal';

interface VehicleDetailSheetProps {
  vehicle: VehicleRecord | null;
  route: VehicleRouteDetails | null;
  routeLoading: boolean;
  isFavorite?: boolean;
  sourceStopName?: string;
  onBackToStop?: () => void;
  onToggleFavorite?: () => void;
  onCenterVehicle?: (v: VehicleRecord) => void;
  onFitRoute?: () => void;
  onSelectStop: (stop: StopSelection) => void;
  onOpenTimetable: (target: TimetableTarget) => void;
  onClose: () => void;
}

function formatUpdatedAgo(updatedAtMs: number, nowMs: number): string {
  const diffSec = Math.max(0, Math.floor((nowMs - updatedAtMs) / 1000));
  if (diffSec < 60) return `${diffSec}s fa`;
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins} min fa`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hrs}h ${remMins}m fa` : `${hrs}h fa`;
}

function computeStopTiming(
  stop: RouteStopInfo,
  isCancelled?: boolean,
  routeDelaySec?: number,
) {
  const scheduledStr = formatClockTime(
    stop.scheduledTimeMs ?? stop.arrivalTimeMs ?? stop.realTimeMs,
  );
  const actualStr = formatClockTime(
    stop.realTimeMs ?? stop.arrivalTimeMs ?? stop.scheduledTimeMs,
  );
  const rawDelaySec =
    stop.delaySec ??
    (stop.realTimeMs != null && stop.scheduledTimeMs != null
      ? Math.round((stop.realTimeMs - stop.scheduledTimeMs) / 1000)
      : stop.realTimeMs == null && stop.scheduledTimeMs == null
        ? routeDelaySec
        : undefined);
  const delayMin =
    rawDelaySec !== undefined && Math.abs(rawDelaySec) >= 60
      ? Math.round(rawDelaySec / 60)
      : 0;
  const isDelayed = Boolean(isCancelled) || delayMin > 0;
  const isEarly = !isCancelled && delayMin < 0;
  const showStruckScheduled =
    (isDelayed || isEarly) &&
    Boolean(scheduledStr && actualStr && scheduledStr !== actualStr);
  return { scheduledStr, actualStr, delayMin, isDelayed, isEarly, showStruckScheduled };
}

const StopLeftClock = React.memo(function StopLeftClock({
  stop,
  mode,
  isCancelled,
  routeDelaySec,
}: {
  stop: RouteStopInfo;
  mode: 'passed' | 'upcoming';
  isCancelled?: boolean;
  routeDelaySec?: number;
}) {
  const { palette } = usePlatformTheme();
  const { scheduledStr, actualStr, isDelayed, isEarly, showStruckScheduled } = computeStopTiming(
    stop,
    isCancelled,
    routeDelaySec,
  );
  const schedArrStr = formatClockTime(stop.scheduledArrivalMs);
  const realArrStr = formatClockTime(stop.realArrivalMs);
  const schedDepStr = formatClockTime(stop.scheduledDepartureMs);
  const realDepStr = formatClockTime(stop.realDepartureMs);
  const hasDistinctArrDep = Boolean(
    (schedArrStr || realArrStr) &&
      (schedDepStr || realDepStr) &&
      (schedArrStr !== schedDepStr || realArrStr !== realDepStr),
  );
  const timeColor =
    mode === 'passed'
      ? palette.textTertiary
      : isDelayed
        ? palette.danger
        : isEarly
          ? palette.isDark
            ? palette.accentSoftFg
            : palette.accent
          : palette.text;

  if (hasDistinctArrDep) {
    const arrPrimary = realArrStr ?? schedArrStr;
    const depPrimary = realDepStr ?? schedDepStr;
    const arrChanged = Boolean(schedArrStr && realArrStr && schedArrStr !== realArrStr);
    const depChanged = Boolean(schedDepStr && realDepStr && schedDepStr !== realDepStr);
    return (
      <View style={styles.leftClockCol}>
        <Text style={[styles.leftClockSub, { color: timeColor }]}>
          A {arrPrimary}
        </Text>
        {arrChanged && (
          <Text style={[styles.leftClockStruck, { color: palette.textTertiary }]}>
            {schedArrStr}
          </Text>
        )}
        <Text style={[styles.leftClockPrimary, { color: timeColor }]}>
          P {depPrimary}
        </Text>
        {depChanged && (
          <Text style={[styles.leftClockStruck, { color: palette.textTertiary }]}>
            {schedDepStr}
          </Text>
        )}
      </View>
    );
  }

  const primaryTime = actualStr ?? scheduledStr ?? '--:--';

  return (
    <View style={styles.leftClockCol}>
      <Text style={[styles.leftClockPrimary, { color: timeColor }]}>
        {primaryTime}
      </Text>
      {showStruckScheduled && (
        <Text style={[styles.leftClockStruck, { color: palette.textTertiary }]}>
          {scheduledStr}
        </Text>
      )}
    </View>
  );
});

function VehicleMarkerIcon({ type, color }: { type: VehicleRecord['type']; color: string }) {
  if (type === 'aircraft') return <Plane size={14} color={color} />;
  if (type === 'ship') return <Ship size={14} color={color} />;
  if (type === 'train' || type === 'metro') return <TrainFront size={14} color={color} />;
  return <Bus size={14} color={color} />;
}

export const VehicleDetailSheet = React.memo(function VehicleDetailSheet({
  vehicle,
  route,
  routeLoading,
  isFavorite = false,
  sourceStopName,
  onBackToStop,
  onToggleFavorite,
  onFitRoute,
  onCenterVehicle,
  onSelectStop,
  onOpenTimetable,
  onClose,
}: VehicleDetailSheetProps) {
  const { isAndroid, palette } = usePlatformTheme();
  const insets = useSafeAreaInsets();
  const appActive = useAppActive();
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const validRoute =
    vehicle && route && (!route.vehicleId || route.vehicleId === vehicle.id) ? route : null;

  const [showAllPrevious, setShowAllPrevious] = useState(false);
  const [infoPopoverOpen, setInfoPopoverOpen] = useState(false);
  const [pendingExternalUrl, setPendingExternalUrl] = useState<string | null>(null);
  const infoSlideX = useRef(new Animated.Value(Dimensions.get('window').width)).current;
  useEffect(() => {
    const screenW = Dimensions.get('window').width;
    if (infoPopoverOpen) {
      infoSlideX.setValue(screenW);
      Animated.timing(infoSlideX, {
        toValue: 0,
        duration: 240,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }).start();
    }
  }, [infoPopoverOpen, infoSlideX]);
  const closeInfoPage = () => {
    const screenW = Dimensions.get('window').width;
    Animated.timing(infoSlideX, {
      toValue: screenW,
      duration: 200,
      easing: Easing.in(Easing.cubic),
      useNativeDriver: true,
    }).start(({ finished }) => {
      if (finished && mountedRef.current) setInfoPopoverOpen(false);
    });
  };
  const [trailingCollapsed, setTrailingCollapsed] = useState(false);
  const [actionsExpanded, setActionsExpanded] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const compactRef = useRef(false);
  const actionsExpandedRef = useRef(false);
  const hasSecondTrailingRef = useRef(false);
  const trailingCompactAnim = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    return () => {
      infoSlideX.stopAnimation();
      trailingCompactAnim.stopAnimation();
    };
  }, [infoSlideX, trailingCompactAnim]);

  useEffect(() => {
    setShowAllPrevious(false);
    setInfoPopoverOpen(false);
    setPendingExternalUrl(null);
    setTrailingCollapsed(false);
    setActionsExpanded(false);
    compactRef.current = false;
    actionsExpandedRef.current = false;
    trailingCompactAnim.setValue(0);
  }, [vehicle?.id, trailingCompactAnim]);

  const vehiclePresent = Boolean(vehicle);
  useEffect(() => {
    if (!vehiclePresent || !appActive) return;
    const id = setInterval(() => setNowMs(Date.now()), 5_000);
    return () => clearInterval(id);
  }, [vehiclePresent, appActive]);

  const runTrailingAnim = (toCollapsed: boolean, syncStateAfter = true) => {
    Animated.timing(trailingCompactAnim, {
      toValue: hasSecondTrailingRef.current && toCollapsed ? 1 : 0,
      duration: 240,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start(({ finished }) => {
      if (finished && mountedRef.current && syncStateAfter && hasSecondTrailingRef.current) {
        setTrailingCollapsed(toCollapsed);
      }
    });
  };

  const handleScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const nextTop = e.nativeEvent.contentOffset.y;
    const nextCompact = nextTop > 24;
    if (nextCompact !== compactRef.current) {
      compactRef.current = nextCompact;
      if (!nextCompact && actionsExpandedRef.current) {
        actionsExpandedRef.current = false;
        setActionsExpanded(false);
      }
      runTrailingAnim(nextCompact, true);
    }
  };

  const theme = vehicle
    ? CATEGORY_THEMES[vehicle.type] ?? CATEGORY_THEMES.bus
    : CATEGORY_THEMES.bus;

  const { previousStops, upcomingPreview } = useMemo(() => {
    const prev = validRoute?.previousStops ?? [];
    const up = validRoute?.upcomingStops ?? [];
    if (prev.length > 0 || up.length > 0) {
      return { previousStops: prev, upcomingPreview: up };
    }
    const all = validRoute?.allStops ?? [];
    return {
      previousStops: all.filter((s) => s.isPassed),
      upcomingPreview: all.filter((s) => !s.isPassed),
    };
  }, [validRoute?.allStops, validRoute?.previousStops, validRoute?.upcomingStops]);

  const unifiedNotices = useMemo(() => {
    const list: Array<{
      source: string;
      title?: string;
      text: string;
      url?: string;
      timestampMs?: number;
      priority?: 'high' | 'normal';
    }> = [];
    const seen = new Set<string>();
    for (const sc of validRoute?.smartCaringNotices ?? vehicle?.meta?.smartCaringNotices ?? []) {
      const k = sc.text.trim().toLowerCase();
      if (!k || seen.has(k)) continue;
      seen.add(k);
      list.push({
        source: 'Smart Caring',
        text: sc.text,
        timestampMs: sc.timestampMs,
        priority: 'high',
      });
    }
    for (const al of validRoute?.serviceAlerts ?? []) {
      const k = `${al.title}|${al.text}`.trim().toLowerCase();
      if (!k || seen.has(k)) continue;
      seen.add(k);
      list.push({
        source: al.source,
        title: al.title,
        text: al.text,
        url: al.url,
        timestampMs: al.timestampMs,
        priority: al.priority,
      });
    }
    const officialNotice = (validRoute?.officialNotice ?? vehicle?.meta?.officialNotice)?.trim();
    const anomalyType = (validRoute?.anomalyType ?? vehicle?.meta?.anomalyType)?.trim();
    const isCancelled = Boolean(validRoute?.isCancelled);
    if (officialNotice || anomalyType || isCancelled) {
      const fallbackText =
        officialNotice ||
        (isCancelled ? 'Treno cancellato.' : anomalyType || '');
      const k = fallbackText.trim().toLowerCase();
      if (k && !seen.has(k)) {
        seen.add(k);
        list.push({
          source: 'ViaggiaTreno',
          title: anomalyType || (isCancelled ? 'Cancellazione' : undefined),
          text: fallbackText,
          priority: 'high',
        });
      }
    }
    return list;
  }, [
    validRoute?.anomalyType,
    validRoute?.isCancelled,
    validRoute?.officialNotice,
    validRoute?.serviceAlerts,
    validRoute?.smartCaringNotices,
    vehicle?.meta?.anomalyType,
    vehicle?.meta?.officialNotice,
    vehicle?.meta?.smartCaringNotices,
  ]);

  const lineLabel = vehicle
    ? vehicle.meta?.routeId || validRoute?.routeShortName || vehicle.callsign
    : '';
  const isSurfaceTransit = Boolean(
    vehicle &&
      (vehicle.type === 'bus' ||
        vehicle.type === 'tram' ||
        vehicle.type === 'metro' ||
        vehicle.type === 'train'),
  );
  const viaggiatrenoUrl = validRoute?.viaggiatrenoUrl ?? vehicle?.meta?.viaggiatrenoUrl;
  const hasInfoBtn = unifiedNotices.length > 0 || Boolean(viaggiatrenoUrl);
  const canOpenTimetable = Boolean(
    isSurfaceTransit && vehicle?.meta?.source && lineLabel,
  );
  const hasSecondTrailingBtn = hasInfoBtn || canOpenTimetable || Boolean(onToggleFavorite);
  useEffect(() => {
    hasSecondTrailingRef.current = hasSecondTrailingBtn;
  }, [hasSecondTrailingBtn]);

  const roadmapColor = useMemo(() => {
    if (!vehicle) return { hex: '#007AFF', fgHex: '#FFFFFF' };
    return resolveRoadmapColor({
      line: lineLabel,
      callsign: vehicle.callsign,
      vehicleType: vehicle.type,
      operator: vehicle.meta?.operator,
      source: vehicle.meta?.source,
      city: vehicle.meta?.city,
      lat: vehicle.lat,
      lon: vehicle.lon,
    });
  }, [
    lineLabel,
    vehicle?.callsign,
    vehicle?.lat,
    vehicle?.lon,
    vehicle?.meta?.city,
    vehicle?.meta?.operator,
    vehicle?.meta?.source,
    vehicle?.type,
  ]);

  const opLogo = useMemo(() => {
    if (!vehicle) return null;
    return resolveOperatorLogo({
      operator: vehicle.meta?.operator,
      callsign: vehicle.callsign,
      line: lineLabel,
      source: vehicle.meta?.source,
      vehicleType: vehicle.type,
    });
  }, [
    lineLabel,
    vehicle?.callsign,
    vehicle?.meta?.operator,
    vehicle?.meta?.source,
    vehicle?.type,
  ]);

  const railServiceLabel = useMemo(() => {
    if (!vehicle) return null;
    return resolveRailServiceLabel({
      vehicleType: vehicle.type,
      operator: vehicle.meta?.operator,
      callsign: vehicle.callsign,
      line: validRoute?.routeShortName || vehicle.meta?.routeId,
      routeId: vehicle.meta?.rawRouteId,
      source: vehicle.meta?.source,
    });
  }, [
    validRoute?.routeShortName,
    vehicle?.callsign,
    vehicle?.meta?.operator,
    vehicle?.meta?.rawRouteId,
    vehicle?.meta?.routeId,
    vehicle?.meta?.source,
    vehicle?.type,
  ]);

  // GTT often sends top-level tripUpdate.delay = 0 even when upcoming stopTimeUpdates
  // are -2/-3 min early or late. Prefer the next upcoming stop's real deviation when top-level is 0/missing.
  const nextStopDerivedDelaySec = useMemo(() => {
    const first = upcomingPreview[0];
    if (!first) return undefined;
    if (typeof first.delaySec === 'number' && Number.isFinite(first.delaySec)) {
      return first.delaySec;
    }
    if (first.realTimeMs != null && first.scheduledTimeMs != null) {
      return Math.round((first.realTimeMs - first.scheduledTimeMs) / 1000);
    }
    return undefined;
  }, [upcomingPreview]);

  if (!vehicle) return null;

  const remotePhotoUrl =
    validRoute?.flightInfo?.photoThumbUrl ||
    validRoute?.flightInfo?.photoUrl ||
    validRoute?.shipInfo?.photoThumbUrl ||
    validRoute?.shipInfo?.photoUrl ||
    null;
  const bundledOpIcon = getBundledOperatorIcon(opLogo?.key);

  const headerTitle =
    validRoute?.destination ||
    vehicle.meta?.destination ||
    validRoute?.routeLongName ||
    vehicle.callsign ||
    'Corsa live';

  const effectiveDelaySec =
    typeof validRoute?.delaySec === 'number' && Math.abs(validRoute.delaySec) >= 60
      ? validRoute.delaySec
      : typeof nextStopDerivedDelaySec === 'number' && Math.abs(nextStopDerivedDelaySec) >= 60
        ? nextStopDerivedDelaySec
        : validRoute?.delaySec;

  const hasRealTime = isSurfaceTransit
    ? (!vehicle.meta?.isScheduled && vehicle.meta?.tripStatus !== 'scheduled') ||
      typeof effectiveDelaySec === 'number' ||
      Boolean(validRoute?.isCancelled)
    : true;

  const delayStatus = isSurfaceTransit
    ? formatDelayStatus(effectiveDelaySec, validRoute?.isCancelled, {
        isScheduled: !hasRealTime,
        hasLivePosition: hasRealTime,
      })
    : null;

  const delayColor = !delayStatus
    ? palette.textMuted
    : delayStatus.tone === 'cancelled' || delayStatus.tone === 'late'
      ? palette.danger
      : delayStatus.tone === 'early'
        ? '#0284C7'
        : delayStatus.tone === 'scheduled' || delayStatus.tone === 'unknown'
          ? palette.textMuted
          : palette.success;

  const hiddenPreviousCount = previousStops.length > 1 ? previousStops.length - 1 : 0;
  const visiblePreviousStops =
    hiddenPreviousCount > 0 && !showAllPrevious
      ? previousStops.slice(-1)
      : previousStops;

  const tripStatus = vehicle.meta?.tripStatus;
  const isCompletedTrip =
    tripStatus === 'completed' ||
    (Boolean(vehicle.meta?.isScheduled) &&
      upcomingPreview.length === 0 &&
      previousStops.length > 0);

  const anomalyType = validRoute?.anomalyType ?? vehicle.meta?.anomalyType;
  const rawOfficialNotice = validRoute?.officialNotice ?? vehicle.meta?.officialNotice;
  const isRedundantDelayNotice = Boolean(
    rawOfficialNotice &&
      /^(?:in orario|ritardo|anticipo|in ritardo|in anticipo)\b/i.test(
        rawOfficialNotice.trim(),
      ),
  );
  const officialNotice = isRedundantDelayNotice ? undefined : rawOfficialNotice;
  const isNotDeparted = Boolean(
    (officialNotice && /non\s+partito/i.test(officialNotice)) ||
      (anomalyType && /non\s+partito/i.test(anomalyType)),
  );
  const visibleAnomalyType =
    anomalyType && !/non\s+partito/i.test(anomalyType) ? anomalyType : undefined;
  const visibleOfficialNotice =
    officialNotice && !/non\s+partito/i.test(officialNotice) ? officialNotice : undefined;
  const lastDetectedStopName =
    validRoute?.lastDetectedStopName ?? vehicle.meta?.lastDetectedStopName;
  const lastDetectedTimeMs =
    validRoute?.lastDetectedTimeMs ?? vehicle.meta?.lastDetectedTimeMs;
  const isProblem = Boolean(
    unifiedNotices.length > 0 || validRoute?.isCancelled || anomalyType,
  );

  const totalStopsCount = previousStops.length + upcomingPreview.length;

  const handleStopPress = (st: RouteStopInfo) => {
    onSelectStop({
      stopId: st.id,
      stopName: st.name,
      stopCode: st.code,
      lat: st.lat,
      lon: st.lon,
      feedId: vehicle.meta?.source,
    });
  };

  const handleShare = () => {
    const hasCoords = Number.isFinite(vehicle.lat) && Number.isFinite(vehicle.lon);
    const mapsUrl = hasCoords
      ? `\nhttps://www.google.com/maps/search/?api=1&query=${vehicle.lat.toFixed(6)},${vehicle.lon.toFixed(6)}`
      : '';
    void Share.share({
      message: `${vehicle.callsign} — ${headerTitle}${mapsUrl}`,
    }).catch(() => {});
  };

  const canFitRoute = Boolean(
    onFitRoute || (validRoute && (validRoute.shape.length >= 2 || validRoute.allStops.length >= 2)),
  );

  const isDelayedStatus = Boolean(
    delayStatus && (delayStatus.tone === 'late' || delayStatus.tone === 'cancelled'),
  );
  const logoBoxBg = palette.isDark ? '#FFFFFF' : isAndroid ? '#EFF1EC' : '#FFFFFF';
  const closeCircleBg = palette.well;
  const inkMain = palette.text;
  const inkMuted = palette.textMuted;
  const amberPillBg = palette.isDark ? 'rgba(245, 158, 11, 0.22)' : isAndroid ? '#F8E7B9' : '#FEF3D6';
  const amberPillFg = palette.isDark ? '#FCD34D' : isAndroid ? '#7C5308' : '#9A6B16';
  const platConfBg = palette.accentSoft;
  const platConfFg = palette.accentSoftFg;
  const platPlanBg = palette.well;
  const platPlanFg = palette.textMuted;
  const footerPrimaryBg = palette.accentSoft;
  const footerPrimaryFg = palette.accentSoftFg;
  const footerCircleBg = palette.isDark ? palette.surfaceAlt : palette.surface;
  const footerCircleFg = palette.isDark ? palette.text : isAndroid ? '#1B241E' : '#007AFF';

  const headerNode = (
    <View style={styles.headerContainer}>
      {onBackToStop && (
        <Pressable
          onPress={onBackToStop}
          style={[styles.backPill, { backgroundColor: closeCircleBg }]}
        >
          <ChevronLeft size={14} color={inkMain} />
          <Text numberOfLines={1} style={[styles.backPillText, { color: inkMain }]}>
            Torna a {sourceStopName || 'fermata'}
          </Text>
        </Pressable>
      )}

      <View style={styles.headerTopRow}>
        <View style={styles.headerIdentity}>
          {bundledOpIcon ? (
            <View
              style={[
                styles.logoCard,
                {
                  backgroundColor: logoBoxBg,
                  borderWidth: isAndroid ? 0 : StyleSheet.hairlineWidth,
                  borderColor: 'rgba(0,0,0,0.08)',
                },
              ]}
            >
              <Image
                source={bundledOpIcon}
                style={styles.headerLogo}
                resizeMode="contain"
              />
            </View>
          ) : remotePhotoUrl ? (
            <View style={[styles.logoCard, { backgroundColor: logoBoxBg }]}>
              <Image
                source={{ uri: remotePhotoUrl }}
                style={styles.headerLogo}
                resizeMode="cover"
              />
            </View>
          ) : opLogo ? (
            <CompactOperatorBadge
              operator={vehicle.meta?.operator || route?.flightInfo?.airline || route?.shipInfo?.operator}
              callsign={vehicle.callsign}
              line={lineLabel}
              source={vehicle.meta?.source}
              vehicleType={vehicle.type}
            />
          ) : (
            <View style={[styles.typeAvatar, { backgroundColor: `${theme.hex}18` }]}>
              <VehicleMarkerIcon type={vehicle.type} color={theme.hex} />
            </View>
          )}

          <View style={styles.headerTextWrap}>
            <View style={styles.titleLineRow}>
              <Text numberOfLines={1} style={[styles.headerTitle, { color: inkMain }]}>
                {vehicle.callsign}
              </Text>
              {isDelayedStatus && delayStatus ? (
                <View style={[styles.delayPillSoft, { backgroundColor: palette.dangerBg }]}>
                  <View style={[styles.delayDotRed, { backgroundColor: palette.danger }]} />
                  <Text numberOfLines={1} style={[styles.delayPillSoftText, { color: palette.danger }]}>
                    {delayStatus.label}
                  </Text>
                </View>
              ) : null}
            </View>
            {(railServiceLabel || (!isDelayedStatus && delayStatus) || isCompletedTrip) && (
              <View style={styles.subtitleRow}>
                {railServiceLabel && (
                  <Text style={[styles.headerMeta, { color: inkMuted }]}>{railServiceLabel}</Text>
                )}
                {railServiceLabel && ((!isDelayedStatus && delayStatus) || isCompletedTrip) && (
                  <Text style={styles.metaSep}>·</Text>
                )}
                {isCompletedTrip && (
                  <Text style={[styles.headerMeta, { color: inkMuted }]}>Corsa conclusa</Text>
                )}
                {isCompletedTrip && !isDelayedStatus && delayStatus && (
                  <Text style={styles.metaSep}>·</Text>
                )}
                {!isDelayedStatus && delayStatus && (
                  routeLoading && totalStopsCount === 0 ? (
                    <View
                      style={{
                        width: 92,
                        height: 14,
                        borderRadius: 999,
                        backgroundColor: palette.well,
                        marginTop: 2,
                      }}
                    />
                  ) : (
                    <Text numberOfLines={1} style={[styles.delayHeadline, { color: delayColor }]}>
                      {delayStatus.label}
                    </Text>
                  )
                )}
              </View>
            )}
          </View>
        </View>

        <Pressable
          onPress={onClose}
          style={({ pressed }) => [
            styles.closeBtn,
            { backgroundColor: closeCircleBg },
            pressed && { opacity: 0.72 },
          ]}
          hitSlop={6}
          accessibilityRole="button"
          accessibilityLabel="Chiudi scheda mezzo"
        >
          <X size={17} color={inkMain} />
        </Pressable>
      </View>

      {/* Clean Direction + Soft Amber Non partito pill or quiet timestamp */}
      <View style={styles.directionBlock}>
        <View style={styles.directionValueRow}>
          <ArrowRight size={15} color={inkMain} />
          <Text
            numberOfLines={2}
            ellipsizeMode="tail"
            style={[styles.directionValue, { color: inkMain }]}
          >
            {headerTitle}
          </Text>
          {isNotDeparted ? (
            <View style={[styles.statusChipAmber, { backgroundColor: amberPillBg }]}>
              <Text style={[styles.statusChipAmberText, { color: amberPillFg }]}>
                Non partito
              </Text>
            </View>
          ) : (
            <Text style={[styles.updatedAgoText, { color: inkMuted }]}>
              {formatUpdatedAgo(vehicle.updatedAt || nowMs, nowMs)}
            </Text>
          )}
        </View>

        {(visibleAnomalyType ||
          (lastDetectedStopName && !isCompletedTrip) ||
          (visibleOfficialNotice && !visibleAnomalyType)) && (
          <View style={styles.metaStatusRow}>
            {visibleAnomalyType && (
              <Text style={styles.anomalyText}>{visibleAnomalyType}</Text>
            )}
            {visibleAnomalyType && lastDetectedStopName && !isCompletedTrip && (
              <Text style={styles.metaSep}>·</Text>
            )}
            {lastDetectedStopName && !isCompletedTrip && (
              <Text numberOfLines={1} style={[styles.beaconText, { color: inkMuted }]}>
                Ultima boa:{' '}
                <Text style={[styles.beaconStrong, { color: inkMain }]}>
                  {lastDetectedStopName}
                </Text>
                {lastDetectedTimeMs ? ` (${formatClockTime(lastDetectedTimeMs)})` : ''}
              </Text>
            )}
            {visibleOfficialNotice && !visibleAnomalyType && (
              <Text numberOfLines={1} style={[styles.officialNoticeText, { color: amberPillFg }]}>
                {visibleOfficialNotice}
              </Text>
            )}
          </View>
        )}
      </View>
    </View>
  );

  const trailingExpandedOpacity = trailingCompactAnim.interpolate({
    inputRange: [0, 0.55],
    outputRange: [1, 0],
    extrapolate: 'clamp',
  });
  const trailingExpandedScale = trailingCompactAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [1, 0.92],
    extrapolate: 'clamp',
  });
  const trailingCollapsedOpacity = trailingCompactAnim.interpolate({
    inputRange: [0.45, 1],
    outputRange: [0, 1],
    extrapolate: 'clamp',
  });

  const floatingFooterNode = (
    <>
      {/* Single Right-Aligned Icon Action Group (collapses smoothly on UI thread) */}
      <View
        style={[styles.floatingBar, { bottom: Math.max(12, insets.bottom + 8) }]}
        pointerEvents="box-none"
      >
        <Animated.View
          style={[
            styles.trailingOuter,
            {
              backgroundColor: footerCircleBg,
              shadowOpacity: isAndroid ? 0.08 : 0.14,
              opacity: hasSecondTrailingBtn || canFitRoute ? trailingExpandedOpacity : 1,
              transform: hasSecondTrailingBtn || canFitRoute ? [{ scale: trailingExpandedScale }] : undefined,
            },
          ]}
          pointerEvents={
            (hasSecondTrailingBtn || canFitRoute) && trailingCollapsed && !actionsExpanded
              ? 'none'
              : 'auto'
          }
        >
          <View style={styles.trailingExpandedRow}>
            {hasInfoBtn && (
              <Pressable
                onPress={() => setInfoPopoverOpen((o) => !o)}
                style={({ pressed }) => [
                  styles.trailingBtn,
                  infoPopoverOpen && styles.trailingBtnActiveDanger,
                  pressed && { opacity: 0.72 },
                ]}
                accessibilityLabel={
                  unifiedNotices.length > 0
                    ? `Avvisi e infomobilità (${unifiedNotices.length})`
                    : 'Infomobilità e avvisi'
                }
              >
                <Info
                  size={17}
                  color={
                    infoPopoverOpen
                      ? '#FFFFFF'
                      : unifiedNotices.length > 0 || isProblem
                        ? palette.danger
                        : footerCircleFg
                  }
                />
              </Pressable>
            )}

            {canOpenTimetable && (
              <Pressable
                onPress={() =>
                  onOpenTimetable({
                    feedId: vehicle.meta!.source!,
                    line: lineLabel,
                    lat: vehicle.lat,
                    lon: vehicle.lon,
                  })
                }
                style={({ pressed }) => [styles.trailingBtn, pressed && { opacity: 0.72 }]}
                accessibilityLabel="Apri orari linea"
              >
                <CalendarClock size={17} color={footerCircleFg} />
              </Pressable>
            )}

            {onToggleFavorite && (
              <Pressable
                onPress={onToggleFavorite}
                style={({ pressed }) => [
                  styles.trailingBtn,
                  isFavorite && {
                    backgroundColor: palette.isDark ? 'rgba(234, 179, 8, 0.22)' : '#FEF9C3',
                  },
                  pressed && { opacity: 0.72 },
                ]}
                accessibilityLabel={isFavorite ? 'Rimuovi dai preferiti' : 'Aggiungi ai preferiti'}
              >
                <Star
                  size={16}
                  color={isFavorite ? '#EAB308' : footerCircleFg}
                  fill={isFavorite ? '#EAB308' : 'transparent'}
                />
              </Pressable>
            )}

            {canFitRoute && (
              <Pressable
                onPress={() => {
                  if (onFitRoute) onFitRoute();
                  else onCenterVehicle?.(vehicle);
                }}
                style={({ pressed }) => [styles.trailingBtn, pressed && { opacity: 0.72 }]}
                accessibilityLabel="Inquadra linea"
              >
                <Maximize2 size={17} color={footerCircleFg} />
              </Pressable>
            )}

            <Pressable
              onPress={handleShare}
              style={({ pressed }) => [styles.trailingBtn, pressed && { opacity: 0.72 }]}
              accessibilityLabel="Condividi posizione"
            >
              <Share2 size={16} color={footerCircleFg} />
            </Pressable>
          </View>

          {unifiedNotices.length > 0 && (
            <View
              pointerEvents="none"
              style={[
                styles.infoBadge,
                { left: 0 },
                infoPopoverOpen && { backgroundColor: '#FFFFFF' },
              ]}
            >
              <Text
                style={[
                  styles.infoBadgeText,
                  infoPopoverOpen && { color: LIQUID_COLORS.danger },
                ]}
              >
                {unifiedNotices.length > 9 ? '9+' : unifiedNotices.length}
              </Text>
            </View>
          )}
        </Animated.View>

        {hasSecondTrailingBtn && (
          <Animated.View
            pointerEvents={trailingCollapsed && !actionsExpanded ? 'auto' : 'none'}
            style={[
              styles.trailingCompactBtn,
              {
                position: 'absolute',
                right: 0,
                backgroundColor: footerCircleBg,
                shadowColor: '#000000',
                shadowOpacity: isAndroid ? 0.08 : 0.14,
                shadowRadius: 12,
                shadowOffset: { width: 0, height: 3 },
                elevation: 4,
                opacity: trailingCollapsedOpacity,
              },
            ]}
          >
            <Pressable
              onPress={() => {
                actionsExpandedRef.current = true;
                setActionsExpanded(true);
                runTrailingAnim(false);
              }}
              style={({ pressed }) => [
                styles.trailingCompactBtn,
                pressed && { opacity: 0.72 },
              ]}
              accessibilityLabel="Espandi azioni"
            >
              <MoreHorizontal size={18} color={inkMain} />
            </Pressable>
          </Animated.View>
        )}
      </View>
      {/* Dedicated full-screen Infomobilità & Avvisi page with right-to-left slide animation */}
      <Modal
        visible={Boolean(infoPopoverOpen && (unifiedNotices.length > 0 || viaggiatrenoUrl))}
        transparent
        animationType="none"
        statusBarTranslucent
        onRequestClose={closeInfoPage}
      >
        <Animated.View
          style={{
            flex: 1,
            backgroundColor: palette.bg,
            transform: [{ translateX: infoSlideX }],
          }}
        >
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              paddingTop: Math.max(16, insets.top + 8),
              paddingBottom: 14,
              paddingHorizontal: 16,
              backgroundColor: palette.surface,
              borderBottomWidth: StyleSheet.hairlineWidth,
              borderBottomColor: palette.sep,
            }}
          >
            <Pressable
              onPress={closeInfoPage}
              style={({ pressed }) => [
                {
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 6,
                  paddingVertical: 6,
                  paddingRight: 10,
                },
                pressed && { opacity: 0.7 },
              ]}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="Indietro"
            >
              <X size={20} color={inkMain} />
              <Text style={{ fontSize: 15, fontWeight: '600', color: inkMain }}>Chiudi</Text>
            </Pressable>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
              <Bell size={16} color={palette.danger} />
              <Text style={[styles.popoverTitle, { color: inkMain }]}>
                Infomobilità
              </Text>
              {unifiedNotices.length > 0 && (
                <View
                  style={[
                    styles.popoverCountPill,
                    { backgroundColor: palette.dangerBg },
                  ]}
                >
                  <Text style={[styles.popoverCountText, { color: palette.danger }]}>
                    {unifiedNotices.length}
                  </Text>
                </View>
              )}
            </View>
            <View style={{ width: 62 }} />
          </View>

          <ScrollView
            style={{ flex: 1 }}
            contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: Math.max(32, insets.bottom + 24) }}
            showsVerticalScrollIndicator
          >
            {unifiedNotices.length > 0 ? (
              unifiedNotices.map((n, idx) => (
                <View
                  key={`${n.source}-${n.timestampMs ?? idx}-${idx}`}
                  style={[
                    styles.noticeCard,
                    n.priority === 'high'
                      ? [
                          {
                            backgroundColor: palette.surface,
                            borderColor: palette.isDark
                              ? 'rgba(248, 113, 113, 0.28)'
                              : palette.border,
                          },
                        ]
                      : [
                          styles.noticeCardNormal,
                          { backgroundColor: palette.surface, borderColor: palette.border },
                        ],
                  ]}
                >
                  <View style={styles.noticeMetaRow}>
                    <Text
                      style={[
                        styles.noticeSource,
                        n.priority === 'high'
                          ? { color: palette.danger }
                          : { color: inkMuted },
                      ]}
                    >
                      {n.source}
                    </Text>
                    {n.timestampMs ? (
                      <Text style={[styles.noticeTime, { color: palette.textTertiary }]}>
                        {formatClockTime(n.timestampMs)}
                      </Text>
                    ) : null}
                  </View>
                  {n.title && n.title !== n.text ? (
                    <Text style={[styles.noticeTitle, { color: inkMain }]}>{n.title}</Text>
                  ) : null}
                  <Text style={[styles.noticeBody, { color: inkMuted }]}>{n.text}</Text>
                  {n.url ? (
                    <Pressable
                      onPress={() => setPendingExternalUrl(n.url!)}
                      style={styles.noticeLinkRow}
                    >
                      <Text
                        style={[
                          styles.noticeLinkText,
                          { color: palette.isDark ? palette.accentSoftFg : palette.accent },
                        ]}
                      >
                        Dettagli
                      </Text>
                      <ExternalLink
                        size={11}
                        color={palette.isDark ? palette.accentSoftFg : palette.accent}
                      />
                    </Pressable>
                  ) : null}
                </View>
              ))
            ) : (
              <View
                style={[
                  styles.noticeCard,
                  styles.noticeCardNormal,
                  { backgroundColor: palette.surface, borderColor: palette.border },
                ]}
              >
                <Text style={[styles.noticeBody, { color: inkMuted }]}>
                  Nessun avviso di infomobilità disponibile al momento per questo treno.
                </Text>
              </View>
            )}

            {viaggiatrenoUrl && (
              <Pressable
                onPress={() => setPendingExternalUrl(viaggiatrenoUrl)}
                style={({ pressed }) => [
                  styles.vtFullBtn,
                  { backgroundColor: palette.surface, borderColor: palette.border },
                  pressed && { opacity: 0.78 },
                ]}
              >
                <Text style={[styles.vtFullBtnText, { color: inkMain }]}>
                  Apri scheda ufficiale su ViaggiaTreno
                </Text>
                <ExternalLink size={14} color={palette.danger} />
              </Pressable>
            )}
          </ScrollView>
        </Animated.View>
      </Modal>
      <ConfirmActionModal
        visible={Boolean(pendingExternalUrl)}
        title="Aprire link esterno?"
        message="Stai per uscire dall'app e aprire questa pagina nel browser."
        confirmLabel="Apri"
        cancelLabel="Annulla"
        onCancel={() => setPendingExternalUrl(null)}
        onConfirm={() => {
          const url = pendingExternalUrl;
          setPendingExternalUrl(null);
          if (url) void Linking.openURL(url);
        }}
      />
    </>
  );

  return (
    <DraggableBottomSheet
      visible={Boolean(vehicle)}
      initialSnap="half"
      onClose={onClose}
      header={headerNode}
      floatingFooter={floatingFooterNode}
    >
      {({ bottomPadding, onContentScroll }) => (
      <View style={styles.sheetInner}>
        <ScrollView
          style={styles.bodyScroll}
          contentContainerStyle={[styles.bodyContent, { paddingBottom: bottomPadding }]}
          showsVerticalScrollIndicator
          scrollEnabled={!infoPopoverOpen}
          onScroll={(e) => {
            onContentScroll(e.nativeEvent.contentOffset.y);
            handleScroll(e);
          }}
          scrollEventThrottle={16}
        >
          {/* Stops / Roadmap */}
          <View style={styles.sectionHead}>
            <Text style={[styles.sectionTitle, { color: inkMuted }]}>
              {routeLoading && totalStopsCount === 0
                ? 'FERMATE'
                : `FERMATE · ${totalStopsCount}`}
            </Text>
            {routeLoading && (
              <ActivityIndicator size="small" color={LIQUID_COLORS.accent} />
            )}
          </View>

          {routeLoading && (!validRoute || totalStopsCount === 0) ? (
            <View style={styles.skeletonWrap}>
              {[0, 1, 2, 3].map((i) => (
                <View key={i} style={styles.skeletonRow}>
                  <View style={[styles.skeletonTime, { backgroundColor: palette.well }]} />
                  <View style={[styles.skeletonDot, { backgroundColor: palette.well }]} />
                  <View
                    style={[
                      styles.skeletonBar,
                      { width: i % 2 === 0 ? '68%' : '52%', backgroundColor: palette.well },
                    ]}
                  />
                </View>
              ))}
            </View>
          ) : totalStopsCount === 0 ? (
            <View style={[styles.emptyBox, { backgroundColor: palette.surface, borderRadius: 16, borderColor: palette.border, borderWidth: 1 }]}>
              <Text style={[styles.emptyText, { color: inkMuted }]}>
                {validRoute?.routeLongName || 'Telemetria live attiva · Nessuna lista fermate disponibile.'}
              </Text>
            </View>
          ) : (
            <View style={styles.roadmapContainer}>
              {hiddenPreviousCount > 0 && (
                <View style={styles.prevToggleRow}>
                  <View style={styles.leftClockSpacer} />
                  <View style={styles.timelineColSpacer} />
                  <Pressable
                    onPress={() => setShowAllPrevious((v) => !v)}
                    style={({ pressed }) => [styles.prevToggleBtn, pressed && { opacity: 0.7 }]}
                  >
                    {showAllPrevious ? (
                      <ChevronUp size={13} color={palette.accent} />
                    ) : (
                      <ChevronDown size={13} color={palette.accent} />
                    )}
                    <Text style={[styles.prevToggleText, { color: palette.accent }]}>
                      {showAllPrevious
                        ? `Nascondi ${hiddenPreviousCount} ${
                            hiddenPreviousCount === 1
                              ? 'fermata precedente'
                              : 'fermate precedenti'
                          }`
                        : `Mostra altre ${hiddenPreviousCount} ${
                            hiddenPreviousCount === 1
                              ? 'fermata precedente'
                              : 'fermate precedenti'
                          }`}
                    </Text>
                  </Pressable>
                </View>
              )}

              {visiblePreviousStops.map((st, idx) => (
                <View key={`prev-${st.id}-${idx}`} style={styles.roadmapRow}>
                  <StopLeftClock
                    stop={st}
                    mode="passed"
                    isCancelled={validRoute?.isCancelled}
                    routeDelaySec={validRoute?.delaySec}
                  />
                  <View style={styles.railCol}>
                    <View
                      style={[
                        styles.railLine,
                        { backgroundColor: `${roadmapColor.hex}4D` },
                      ]}
                    />
                    <View
                      style={[
                        styles.railDotPassed,
                        {
                          borderColor: `${roadmapColor.hex}75`,
                          backgroundColor: palette.bg,
                        },
                      ]}
                    />
                  </View>
                  <Pressable
                    onPress={() => handleStopPress(st)}
                    style={({ pressed }) => [styles.stopCardPassed, pressed && { opacity: 0.45 }]}
                  >
                    <View style={styles.stopInfo}>
                      <Text
                        numberOfLines={2}
                        ellipsizeMode="tail"
                        style={[styles.stopNamePassed, { color: inkMuted }]}
                      >
                        {st.name}
                      </Text>
                      {st.platformLabel ? (
                        <View
                          style={[
                            styles.platformPill,
                            {
                              backgroundColor: st.isPlatformConfirmed ? platConfBg : platPlanBg,
                            },
                          ]}
                        >
                          <Text
                            style={[
                              styles.platformPillText,
                              {
                                color: st.isPlatformConfirmed ? platConfFg : platPlanFg,
                              },
                            ]}
                          >
                            {st.platformLabel}
                          </Text>
                        </View>
                      ) : null}
                    </View>
                  </Pressable>
                </View>
              ))}

              {/* Browser-identical Live Vehicle Circular Marker directly on vertical rail */}
              <View style={styles.markerRow}>
                <View style={styles.leftClockSpacer} />
                <View style={styles.railCol}>
                  {visiblePreviousStops.length > 0 && (
                    <View
                      style={[
                        styles.railLineTopHalf,
                        { backgroundColor: `${roadmapColor.hex}4D` },
                      ]}
                    />
                  )}
                  {upcomingPreview.length > 0 && (
                    <View
                      style={[
                        styles.railLineBottomHalf,
                        {
                          backgroundColor: isCompletedTrip
                            ? '#9CA3AF'
                            : roadmapColor.hex,
                        },
                      ]}
                    />
                  )}
                  {validRoute?.isCancelled ? (
                    <View style={styles.cancelledDot} />
                  ) : isCompletedTrip ? (
                    <View style={styles.completedDot} />
                  ) : (
                    <View
                      style={[
                        styles.vehicleRailCircle,
                        {
                          backgroundColor: palette.accentSoft,
                          borderColor: palette.accent,
                        },
                      ]}
                    >
                      <VehicleMarkerIcon
                        type={vehicle.type}
                        color={palette.accentSoftFg}
                      />
                    </View>
                  )}
                </View>
                <View style={styles.markerTextWrap}>
                  {validRoute?.isCancelled && (
                    <Text style={styles.cancelledBadgeText}>Corsa annullata</Text>
                  )}
                  {!validRoute?.isCancelled && isCompletedTrip && (
                    <Text style={styles.completedBadgeText}>Arrivato al capolinea</Text>
                  )}
                </View>
              </View>

              {upcomingPreview.map((st, idx) => {
                const isNext = idx === 0;
                return (
                  <View key={`next-${st.id}-${idx}`} style={styles.roadmapRow}>
                    <StopLeftClock
                      stop={st}
                      mode="upcoming"
                      isCancelled={validRoute?.isCancelled}
                      routeDelaySec={validRoute?.delaySec}
                    />
                    <View style={styles.railCol}>
                      <View
                        style={[
                          idx === upcomingPreview.length - 1
                            ? styles.railLineTopHalf
                            : styles.railLine,
                          { backgroundColor: roadmapColor.hex },
                        ]}
                      />
                      <View
                        style={[
                          styles.railDotUpcoming,
                          {
                            borderColor: roadmapColor.hex,
                            backgroundColor: isNext ? roadmapColor.hex : palette.bg,
                          },
                        ]}
                      />
                    </View>
                    <Pressable
                      onPress={() => handleStopPress(st)}
                      style={({ pressed }) => [styles.stopCardUpcoming, pressed && { opacity: 0.65 }]}
                    >
                      <View style={styles.stopInfo}>
                        <Text
                          numberOfLines={2}
                          ellipsizeMode="tail"
                          style={[
                            styles.stopName,
                            { color: inkMain },
                            isNext && styles.stopNameNext,
                          ]}
                        >
                          {st.name}
                        </Text>
                        {st.platformLabel ? (
                          <View
                            style={[
                              styles.platformPill,
                              st.isPlatformConfirmed
                                ? { backgroundColor: platConfBg }
                                : {
                                    backgroundColor: 'transparent',
                                    borderWidth: 1,
                                    borderStyle: 'dashed',
                                    borderColor: palette.isDark
                                      ? 'rgba(255, 255, 255, 0.28)'
                                      : 'rgba(60, 60, 67, 0.34)',
                                  },
                            ]}
                          >
                            <Text
                              style={[
                                styles.platformPillText,
                                {
                                  color: st.isPlatformConfirmed ? platConfFg : palette.textMuted,
                                },
                              ]}
                            >
                              {st.platformLabel}
                            </Text>
                          </View>
                        ) : null}
                      </View>
                    </Pressable>
                  </View>
                );
              })}
            </View>
          )}
        </ScrollView>

      </View>
      )}
    </DraggableBottomSheet>
  );
});

const styles = StyleSheet.create({
  headerContainer: { gap: 8 },
  backPill: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: 'rgba(15,23,42,0.05)',
  },
  backPillText: {
    fontSize: 12,
    fontWeight: '600',
    color: LIQUID_COLORS.inkPrimary,
    maxWidth: 260,
  },
  headerTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  headerIdentity: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  logoCard: {
    width: 42,
    height: 42,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 4,
  },
  headerLogo: { width: 32, height: 24 },
  typeAvatar: {
    width: 40,
    height: 40,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTextWrap: { flex: 1, minWidth: 0 },
  titleLineRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 7 },
  delayPillSoft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: '#FCE8E8',
    paddingHorizontal: 8,
    paddingVertical: 2.5,
    borderRadius: 999,
  },
  delayDotRed: {
    width: 6,
    height: 6,
    borderRadius: 999,
    backgroundColor: '#B91C1C',
  },
  delayPillSoftText: {
    fontSize: 11.5,
    fontWeight: '700',
    color: '#B91C1C',
  },
  statusChipAmber: {
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: 999,
  },
  statusChipAmberText: {
    fontSize: 11.5,
    fontWeight: '700',
  },
  headerTitle: {
    fontSize: 20,
    fontWeight: '700',
    color: LIQUID_COLORS.inkPrimary,
    letterSpacing: -0.4,
    flexShrink: 1,
  },
  subtitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 2,
    flexWrap: 'wrap',
  },
  headerMeta: { fontSize: 13, fontWeight: '500', color: LIQUID_COLORS.inkMuted },
  metaSep: { color: LIQUID_COLORS.inkSubtle, fontSize: 12 },
  delayHeadline: { fontSize: 13, fontWeight: '600' },
  closeBtn: {
    width: 36,
    height: 36,
    borderRadius: 999,
    backgroundColor: 'rgba(15,23,42,0.06)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  directionBlock: { gap: 4, paddingTop: 2 },
  updatedAgoText: {
    fontSize: 12,
    fontWeight: '500',
    color: LIQUID_COLORS.inkSubtle,
    fontVariant: ['tabular-nums'],
  },
  directionValueRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  directionValue: {
    fontSize: 15.5,
    fontWeight: '600',
    color: LIQUID_COLORS.inkPrimary,
    flex: 1,
  },
  notDepartedText: {
    fontSize: 12.5,
    fontWeight: '600',
    color: LIQUID_COLORS.warn,
  },
  metaStatusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 4,
  },
  anomalyText: { fontSize: 12, fontWeight: '600', color: LIQUID_COLORS.danger },
  beaconText: { fontSize: 11.5, color: LIQUID_COLORS.inkMuted },
  beaconStrong: { fontWeight: '600', color: LIQUID_COLORS.inkPrimary },
  officialNoticeText: { fontSize: 11.5, fontWeight: '600', color: '#92400E' },
  sheetInner: { flex: 1, position: 'relative' },
  bodyScroll: { flex: 1 },
  bodyContent: { paddingHorizontal: 16, paddingTop: 14, paddingBottom: 82 },
  sectionHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
  },
  sectionTitle: {
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 0.5,
    color: LIQUID_COLORS.inkMuted,
  },
  skeletonWrap: { gap: 12, paddingVertical: 8 },
  skeletonRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  skeletonTime: { width: 42, height: 14, borderRadius: 6, backgroundColor: 'rgba(15,23,42,0.06)' },
  skeletonDot: { width: 10, height: 10, borderRadius: 999, backgroundColor: 'rgba(15,23,42,0.10)' },
  skeletonBar: { height: 14, borderRadius: 6, backgroundColor: 'rgba(15,23,42,0.06)' },
  emptyBox: { padding: 14 },
  emptyText: { fontSize: 13, color: LIQUID_COLORS.inkMuted },
  roadmapContainer: { gap: 0 },
  prevToggleRow: { flexDirection: 'row', alignItems: 'center', marginBottom: 8 },
  leftClockSpacer: { width: 54 },
  timelineColSpacer: { width: 32 },
  prevToggleBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 5,
  },
  prevToggleText: { fontSize: 13, fontWeight: '600', color: LIQUID_COLORS.accent },
  roadmapRow: { flexDirection: 'row', alignItems: 'center', minHeight: 46 },
  markerRow: { flexDirection: 'row', alignItems: 'center', minHeight: 38 },
  leftClockCol: { width: 54, alignItems: 'flex-end', paddingRight: 6 },
  leftClockPrimary: { fontSize: 12.5, fontWeight: '700', fontVariant: ['tabular-nums'] },
  leftClockSub: { fontSize: 10.5, fontWeight: '600', fontVariant: ['tabular-nums'], opacity: 0.85 },
  leftClockPassed: { color: LIQUID_COLORS.inkSubtle },
  leftClockUpcoming: { color: LIQUID_COLORS.inkPrimary },
  leftClockDelayed: { color: '#B91C1C' },
  leftClockEarly: { color: LIQUID_COLORS.accent },
  leftClockStruck: {
    fontSize: 11.5,
    color: LIQUID_COLORS.inkSubtle,
    textDecorationLine: 'line-through',
    fontVariant: ['tabular-nums'],
  },
  railCol: {
    width: 32,
    alignSelf: 'stretch',
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  railLine: { position: 'absolute', top: 0, bottom: 0, width: 3 },
  railLineTopHalf: { position: 'absolute', top: 0, bottom: '50%', width: 3 },
  railLineBottomHalf: { position: 'absolute', top: '50%', bottom: 0, width: 3 },
  railDotPassed: {
    width: 10,
    height: 10,
    borderRadius: 999,
    borderWidth: 2,
    backgroundColor: '#FFFFFF',
  },
  railDotUpcoming: {
    width: 11,
    height: 11,
    borderRadius: 999,
    borderWidth: 2.5,
  },
  vehicleRailCircle: {
    width: 28,
    height: 28,
    borderRadius: 999,
    borderWidth: 2,
    borderColor: '#1D1D1F',
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#0F172A',
    shadowOpacity: 0.14,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 1 },
    elevation: 3,
  },
  cancelledDot: {
    width: 14,
    height: 14,
    borderRadius: 999,
    borderWidth: 2,
    borderColor: '#FFFFFF',
    backgroundColor: LIQUID_COLORS.dangerBright,
  },
  completedDot: {
    width: 14,
    height: 14,
    borderRadius: 999,
    borderWidth: 2,
    borderColor: '#FFFFFF',
    backgroundColor: '#6B7280',
  },
  markerTextWrap: { flex: 1, paddingLeft: 6 },
  cancelledBadgeText: { fontSize: 12.5, fontWeight: '600', color: LIQUID_COLORS.danger },
  completedBadgeText: { fontSize: 12.5, fontWeight: '600', color: LIQUID_COLORS.inkMuted },
  stopCardPassed: {
    flex: 1,
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingHorizontal: 8,
    paddingVertical: 10,
    opacity: 0.72,
  },
  stopCardUpcoming: {
    flex: 1,
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingHorizontal: 8,
    paddingVertical: 10,
    borderRadius: 12,
  },
  stopInfo: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
  stopNamePassed: { fontSize: 14, fontWeight: '500', color: LIQUID_COLORS.inkMuted, flexShrink: 1 },
  stopName: { fontSize: 14.5, fontWeight: '500', flexShrink: 1 },
  stopNameNext: { fontSize: 15, fontWeight: '700' },
  platformTag: {
    fontSize: 12.5,
    fontWeight: '500',
    color: LIQUID_COLORS.inkMuted,
  },
  platformPill: {
    paddingHorizontal: 8,
    paddingVertical: 2.5,
    borderRadius: 999,
  },
  platformPillText: {
    fontSize: 11.5,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  platformConfirmed: { color: LIQUID_COLORS.success, fontWeight: '600' },
  popoverOverlayLayer: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 50,
    justifyContent: 'flex-end',
  },
  popoverDismissScrim: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(0, 0, 0, 0.22)',
  },
  inlinePopover: {
    position: 'absolute',
    left: 12,
    right: 12,
    bottom: 64,
    zIndex: 30,
    maxHeight: 290,
    borderRadius: 22,
    borderWidth: 1,
    padding: 14,
    shadowColor: '#0F172A',
    shadowOpacity: 0.16,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: 8 },
    elevation: 14,
  },
  inlinePopoverScroll: {
    flexGrow: 0,
  },
  inlinePopoverContent: {
    gap: 8,
    paddingBottom: 2,
  },
  popoverCloseBtnSm: {
    width: 28,
    height: 28,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  infoModalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.36)',
    justifyContent: 'flex-end',
    paddingHorizontal: 12,
    paddingBottom: 16,
    paddingTop: 48,
  },
  infoModalCard: {
    maxHeight: '78%',
    backgroundColor: '#FFFFFF',
    borderRadius: 26,
    borderWidth: 1,
    borderColor: 'rgba(15, 23, 42, 0.08)',
    paddingTop: 16,
    paddingHorizontal: 16,
    paddingBottom: 14,
    shadowColor: '#0F172A',
    shadowOpacity: 0.22,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: 10 },
    elevation: 16,
  },
  popoverHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
  },
  popoverTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  popoverTitle: {
    fontSize: 16,
    fontWeight: '700',
    letterSpacing: -0.2,
    color: LIQUID_COLORS.inkPrimary,
  },
  popoverCountPill: {
    borderRadius: 999,
    backgroundColor: '#FEE2E2',
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  popoverCountText: { fontSize: 11.5, fontWeight: '700', color: LIQUID_COLORS.danger },
  popoverCloseBtn: {
    width: 36,
    height: 36,
    borderRadius: 999,
    backgroundColor: 'rgba(15,23,42,0.06)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  infoModalScroll: { flexGrow: 0 },
  infoModalContent: { gap: 14, paddingBottom: 8 },
  noticeGroup: { gap: 8 },
  noticeGroupTitle: {
    fontSize: 13,
    fontWeight: '600',
    color: LIQUID_COLORS.inkMuted,
  },
  noticeCard: { borderRadius: 14, padding: 13, borderWidth: 1, gap: 4 },
  noticeCardHigh: {
    backgroundColor: '#FFFFFF',
    borderColor: 'rgba(31, 36, 33, 0.08)',
  },
  noticeCardNormal: { backgroundColor: 'rgba(15,23,42,0.035)', borderColor: 'rgba(15,23,42,0.08)' },
  noticeMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  noticeSource: { fontSize: 12, fontWeight: '700', color: LIQUID_COLORS.inkMuted },
  noticeTime: { fontSize: 11.5, color: LIQUID_COLORS.inkSubtle, fontVariant: ['tabular-nums'] },
  noticeTitle: { fontSize: 14.5, fontWeight: '700', color: LIQUID_COLORS.inkPrimary },
  noticeBody: { fontSize: 13.5, lineHeight: 19, color: LIQUID_COLORS.inkSecondary },
  noticeLinkRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 5 },
  noticeLinkText: { fontSize: 11.5, fontWeight: '600', color: LIQUID_COLORS.accent },
  vtFullBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: 'rgba(15,23,42,0.08)',
    backgroundColor: 'rgba(15,23,42,0.03)',
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginTop: 2,
  },
  vtFullBtnText: { fontSize: 12.5, fontWeight: '600', color: LIQUID_COLORS.inkPrimary },
  floatingBar: {
    position: 'absolute',
    left: 12,
    right: 12,
    bottom: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 8,
    zIndex: 25,
  },
  pillClip: {
    flex: 1,
    borderRadius: 999,
    overflow: 'hidden',
  },
  inquadraOuter: {
    height: 44,
    borderRadius: 999,
    shadowColor: '#000000',
    shadowOpacity: 0.14,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 3 },
    elevation: 4,
  },
  inquadraInner: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: 14,
    gap: 7,
  },
  inquadraText: { fontSize: 13, fontWeight: '700', color: LIQUID_COLORS.inkPrimary },
  trailingOuter: {
    height: 44,
    borderRadius: 999,
    position: 'relative',
    shadowColor: '#000000',
    shadowOpacity: 0.14,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 3 },
    elevation: 4,
  },
  trailingExpandedRow: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 4,
    gap: 4,
  },
  trailingCompactFill: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  trailingCompactBtn: {
    width: 44,
    height: 44,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  trailingBtn: {
    width: 36,
    height: 36,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  trailingBtnActiveDanger: { backgroundColor: LIQUID_COLORS.danger },
  infoBadge: {
    position: 'absolute',
    top: -2,
    minWidth: 17,
    height: 17,
    borderRadius: 999,
    backgroundColor: LIQUID_COLORS.dangerBright,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 3.5,
    borderWidth: 1.5,
    borderColor: '#FFFFFF',
    zIndex: 4,
  },
  infoBadgeText: { fontSize: 9.5, fontWeight: '700', color: '#FFFFFF' },
});
