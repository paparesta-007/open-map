import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  Easing,
  Image,
  Linking,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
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
  TrainFront,
  X,
} from 'lucide-react-native';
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
import { CompactOperatorBadge } from './CompactBadges';
import { DraggableBottomSheet } from './DraggableBottomSheet';
import { LiquidGlassBackdrop } from './LiquidGlassSurface';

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
    rawDelaySec !== undefined && Math.abs(rawDelaySec) >= 45
      ? Math.round(rawDelaySec / 60)
      : 0;
  const isDelayed = Boolean(isCancelled) || delayMin > 0;
  const isEarly = !isCancelled && delayMin < 0;
  const showStruckScheduled =
    (isDelayed || isEarly) &&
    Boolean(scheduledStr && actualStr && scheduledStr !== actualStr);
  return { scheduledStr, actualStr, delayMin, isDelayed, isEarly, showStruckScheduled };
}

function StopLeftClock({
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
  const { scheduledStr, actualStr, isDelayed, isEarly, showStruckScheduled } = computeStopTiming(
    stop,
    isCancelled,
    routeDelaySec,
  );
  const primaryTime = actualStr ?? scheduledStr ?? '--:--';

  return (
    <View style={styles.leftClockCol}>
      <Text
        style={[
          styles.leftClockPrimary,
          mode === 'passed'
            ? styles.leftClockPassed
            : isDelayed
              ? styles.leftClockDelayed
              : isEarly
                ? styles.leftClockEarly
                : styles.leftClockUpcoming,
        ]}
      >
        {primaryTime}
      </Text>
      {showStruckScheduled && (
        <Text style={styles.leftClockStruck}>{scheduledStr}</Text>
      )}
    </View>
  );
}

function StopDelayBadge({
  stop,
  isCancelled,
  routeDelaySec,
}: {
  stop: RouteStopInfo;
  isCancelled?: boolean;
  routeDelaySec?: number;
}) {
  const { delayMin, isDelayed, isEarly } = computeStopTiming(
    stop,
    isCancelled,
    routeDelaySec,
  );
  if (!isDelayed && !isEarly) return null;
  if (isCancelled) {
    return (
      <View style={[styles.delayPill, styles.delayPillLate]}>
        <Text style={[styles.delayPillText, styles.delayPillTextLate]}>Sopp.</Text>
      </View>
    );
  }
  return (
    <View
      style={[
        styles.delayPill,
        isDelayed ? styles.delayPillLate : styles.delayPillEarly,
      ]}
    >
      <Text
        style={[
          styles.delayPillText,
          isDelayed ? styles.delayPillTextLate : styles.delayPillTextEarly,
        ]}
      >
        {delayMin > 0 ? `+${delayMin}'` : `${delayMin}'`}
      </Text>
    </View>
  );
}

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
  sourceStopName,
  onBackToStop,
  onFitRoute,
  onCenterVehicle,
  onSelectStop,
  onOpenTimetable,
  onClose,
}: VehicleDetailSheetProps) {
  const [showAllPrevious, setShowAllPrevious] = useState(false);
  const [infoPopoverOpen, setInfoPopoverOpen] = useState(false);
  const [trailingCollapsed, setTrailingCollapsed] = useState(false);
  const [actionsExpanded, setActionsExpanded] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const compactRef = useRef(false);
  const actionsExpandedRef = useRef(false);
  const hasSecondTrailingRef = useRef(false);
  const compactAnim = useRef(new Animated.Value(0)).current;
  const trailingCompactAnim = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    setShowAllPrevious(false);
    setInfoPopoverOpen(false);
    setTrailingCollapsed(false);
    setActionsExpanded(false);
    compactRef.current = false;
    actionsExpandedRef.current = false;
    compactAnim.setValue(0);
    trailingCompactAnim.setValue(0);
  }, [vehicle?.id, compactAnim, trailingCompactAnim]);

  const vehiclePresent = Boolean(vehicle);
  useEffect(() => {
    if (!vehiclePresent) return;
    const id = setInterval(() => setNowMs(Date.now()), 5_000);
    return () => clearInterval(id);
  }, [vehiclePresent]);

  const runTrailingAnim = (toCollapsed: boolean, syncStateAfter = true) => {
    Animated.timing(trailingCompactAnim, {
      toValue: hasSecondTrailingRef.current && toCollapsed ? 1 : 0,
      duration: 280,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: false,
    }).start(({ finished }) => {
      if (finished && syncStateAfter && hasSecondTrailingRef.current) {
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
      Animated.timing(compactAnim, {
        toValue: nextCompact ? 1 : 0,
        duration: 280,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: false,
      }).start();
      runTrailingAnim(nextCompact, true);
    }
  };

  const theme = vehicle
    ? CATEGORY_THEMES[vehicle.type] ?? CATEGORY_THEMES.bus
    : CATEGORY_THEMES.bus;

  const { previousStops, upcomingPreview } = useMemo(() => {
    const prev = route?.previousStops ?? [];
    const up = route?.upcomingStops ?? [];
    if (prev.length > 0 || up.length > 0) {
      return { previousStops: prev, upcomingPreview: up };
    }
    const all = route?.allStops ?? [];
    return {
      previousStops: all.filter((s) => s.isPassed),
      upcomingPreview: all.filter((s) => !s.isPassed),
    };
  }, [route?.allStops, route?.previousStops, route?.upcomingStops]);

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
    for (const sc of route?.smartCaringNotices ?? vehicle?.meta?.smartCaringNotices ?? []) {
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
    for (const al of route?.serviceAlerts ?? []) {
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
    return list;
  }, [route?.serviceAlerts, route?.smartCaringNotices, vehicle?.meta?.smartCaringNotices]);

  const lineLabel = vehicle
    ? vehicle.meta?.routeId || route?.routeShortName || vehicle.callsign
    : '';
  const isSurfaceTransit = Boolean(
    vehicle &&
      (vehicle.type === 'bus' ||
        vehicle.type === 'tram' ||
        vehicle.type === 'metro' ||
        vehicle.type === 'train'),
  );
  const viaggiatrenoUrl = route?.viaggiatrenoUrl ?? vehicle?.meta?.viaggiatrenoUrl;
  const hasInfoBtn = unifiedNotices.length > 0 || Boolean(viaggiatrenoUrl);
  const canOpenTimetable = Boolean(
    isSurfaceTransit && vehicle?.meta?.source && lineLabel,
  );
  const hasSecondTrailingBtn = hasInfoBtn || canOpenTimetable;
  hasSecondTrailingRef.current = hasSecondTrailingBtn;

  if (!vehicle) return null;

  const roadmapColor = resolveRoadmapColor({
    line: lineLabel,
    callsign: vehicle.callsign,
    vehicleType: vehicle.type,
    operator: vehicle.meta?.operator,
    source: vehicle.meta?.source,
    city: vehicle.meta?.city,
    lat: vehicle.lat,
    lon: vehicle.lon,
  });

  const opLogo = resolveOperatorLogo({
    operator: vehicle.meta?.operator,
    callsign: vehicle.callsign,
    line: lineLabel,
    source: vehicle.meta?.source,
    vehicleType: vehicle.type,
  });

  const railServiceLabel = resolveRailServiceLabel({
    vehicleType: vehicle.type,
    operator: vehicle.meta?.operator,
    callsign: vehicle.callsign,
    line: route?.routeShortName || vehicle.meta?.routeId,
    routeId: vehicle.meta?.rawRouteId,
    source: vehicle.meta?.source,
  });

  const remotePhotoUrl =
    route?.flightInfo?.photoThumbUrl ||
    route?.flightInfo?.photoUrl ||
    route?.shipInfo?.photoThumbUrl ||
    route?.shipInfo?.photoUrl ||
    null;
  const bundledOpIcon = getBundledOperatorIcon(opLogo?.key);

  const headerTitle =
    route?.destination ||
    vehicle.meta?.destination ||
    route?.routeLongName ||
    vehicle.callsign ||
    'Corsa live';

  const hasRealTime = isSurfaceTransit
    ? (!vehicle.meta?.isScheduled && vehicle.meta?.tripStatus !== 'scheduled') ||
      typeof route?.delaySec === 'number' ||
      Boolean(route?.isCancelled)
    : true;

  const delayStatus = isSurfaceTransit
    ? formatDelayStatus(route?.delaySec, route?.isCancelled, {
        isScheduled: !hasRealTime,
      })
    : null;

  const delayColor = !delayStatus
    ? LIQUID_COLORS.inkMuted
    : delayStatus.tone === 'cancelled' || delayStatus.tone === 'late'
      ? LIQUID_COLORS.dangerBright
      : delayStatus.tone === 'early'
        ? '#0284C7'
        : delayStatus.tone === 'scheduled'
          ? LIQUID_COLORS.inkMuted
          : LIQUID_COLORS.success;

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

  const anomalyType = route?.anomalyType ?? vehicle.meta?.anomalyType;
  const rawOfficialNotice = route?.officialNotice ?? vehicle.meta?.officialNotice;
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
    route?.lastDetectedStopName ?? vehicle.meta?.lastDetectedStopName;
  const lastDetectedTimeMs =
    route?.lastDetectedTimeMs ?? vehicle.meta?.lastDetectedTimeMs;
  const isProblem = Boolean(
    unifiedNotices.length > 0 || route?.isCancelled || anomalyType,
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
    const mapsUrl = `https://www.google.com/maps/search/?api=1&query=${vehicle.lat.toFixed(6)},${vehicle.lon.toFixed(6)}`;
    void Share.share({
      message: `${vehicle.callsign} — ${headerTitle}\n${mapsUrl}`,
    }).catch(() => {});
  };

  const canFitRoute = Boolean(
    onFitRoute || (route && (route.shape.length >= 2 || route.allStops.length >= 2)),
  );

  const headerNode = (
    <View style={styles.headerContainer}>
      {onBackToStop && (
        <Pressable onPress={onBackToStop} style={styles.backPill}>
          <ChevronLeft size={14} color={LIQUID_COLORS.inkPrimary} />
          <Text numberOfLines={1} style={styles.backPillText}>
            Torna a {sourceStopName || 'fermata'}
          </Text>
        </Pressable>
      )}

      <View style={styles.headerTopRow}>
        <View style={styles.headerIdentity}>
          {bundledOpIcon ? (
            <View style={styles.logoCard}>
              <Image
                source={bundledOpIcon}
                style={styles.headerLogo}
                resizeMode="contain"
              />
            </View>
          ) : remotePhotoUrl ? (
            <View style={styles.logoCard}>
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
              <Text numberOfLines={1} style={styles.headerTitle}>
                {vehicle.callsign}
              </Text>
              <View
                style={[
                  styles.liveDot,
                  {
                    backgroundColor: hasRealTime
                      ? LIQUID_COLORS.successBright
                      : LIQUID_COLORS.inkSubtle,
                  },
                ]}
              />
            </View>
            {(railServiceLabel || delayStatus || isCompletedTrip) && (
              <View style={styles.subtitleRow}>
                {railServiceLabel && (
                  <Text style={styles.headerMeta}>{railServiceLabel}</Text>
                )}
                {railServiceLabel && (delayStatus || isCompletedTrip) && (
                  <Text style={styles.metaSep}>·</Text>
                )}
                {isCompletedTrip && (
                  <Text style={styles.headerMeta}>Corsa conclusa</Text>
                )}
                {isCompletedTrip && delayStatus && (
                  <Text style={styles.metaSep}>·</Text>
                )}
                {delayStatus && (
                  <Text numberOfLines={1} style={[styles.delayHeadline, { color: delayColor }]}>
                    {delayStatus.label}
                  </Text>
                )}
              </View>
            )}
          </View>
        </View>

        <Pressable
          onPress={onClose}
          style={({ pressed }) => [styles.closeBtn, pressed && { opacity: 0.72 }]}
          hitSlop={6}
          accessibilityRole="button"
          accessibilityLabel="Chiudi scheda mezzo"
        >
          <X size={17} color={LIQUID_COLORS.inkSecondary} />
        </Pressable>
      </View>

      {/* Clean Direction + Quiet Timestamp + Non partito inline */}
      <View style={styles.directionBlock}>
        <View style={styles.directionValueRow}>
          <ArrowRight size={15} color={roadmapColor.hex} />
          <Text numberOfLines={2} ellipsizeMode="tail" style={styles.directionValue}>
            {headerTitle}
          </Text>
          {isNotDeparted ? (
            <View style={styles.notDepartedPill}>
              <Text style={styles.notDepartedText}>Non partito</Text>
            </View>
          ) : (
            <Text style={styles.updatedAgoText}>
              {formatUpdatedAgo(vehicle.updatedAt || nowMs, nowMs)}
            </Text>
          )}
        </View>

        {(visibleAnomalyType ||
          (lastDetectedStopName && !isCompletedTrip) ||
          (visibleOfficialNotice && !visibleAnomalyType)) && (
          <View style={styles.metaStatusRow}>
            {visibleAnomalyType && (
              <View style={styles.anomalyInline}>
                <View style={styles.anomalyDot} />
                <Text style={styles.anomalyText}>{visibleAnomalyType}</Text>
              </View>
            )}
            {visibleAnomalyType && lastDetectedStopName && !isCompletedTrip && (
              <Text style={styles.metaSep}>·</Text>
            )}
            {lastDetectedStopName && !isCompletedTrip && (
              <Text numberOfLines={1} style={styles.beaconText}>
                Ultima boa:{' '}
                <Text style={styles.beaconStrong}>{lastDetectedStopName}</Text>
                {lastDetectedTimeMs ? ` (${formatClockTime(lastDetectedTimeMs)})` : ''}
              </Text>
            )}
            {visibleOfficialNotice && !visibleAnomalyType && (
              <Text numberOfLines={1} style={styles.officialNoticeText}>
                {visibleOfficialNotice}
              </Text>
            )}
          </View>
        )}
      </View>
    </View>
  );

  const inquadraWidth = compactAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [108, 44],
  });
  const inquadraLabelOpacity = compactAnim.interpolate({
    inputRange: [0, 0.45],
    outputRange: [1, 0],
    extrapolate: 'clamp',
  });
  const trailingWidth = trailingCompactAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [86, 44],
  });
  const trailingExpandedOpacity = trailingCompactAnim.interpolate({
    inputRange: [0, 0.45],
    outputRange: [1, 0],
    extrapolate: 'clamp',
  });
  const trailingCollapsedOpacity = trailingCompactAnim.interpolate({
    inputRange: [0.45, 1],
    outputRange: [0, 1],
    extrapolate: 'clamp',
  });
  const trailingBadgeRight = trailingCompactAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [44, -2],
  });

  const highPriorityNotices = useMemo(
    () => unifiedNotices.filter((n) => n.priority === 'high'),
    [unifiedNotices],
  );
  const normalNotices = useMemo(
    () => unifiedNotices.filter((n) => n.priority !== 'high'),
    [unifiedNotices],
  );

  const floatingFooterNode = (
    <>
      {/* Full-Height Scrollable Liquid Glass Infomobility & Smart Caring Modal */}
      <Modal
        visible={Boolean(infoPopoverOpen && (unifiedNotices.length > 0 || viaggiatrenoUrl))}
        transparent
        animationType="fade"
        onRequestClose={() => setInfoPopoverOpen(false)}
      >
        <View style={styles.infoModalBackdrop}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={() => setInfoPopoverOpen(false)}
          />
          <View style={styles.infoModalCard}>
            <View style={styles.popoverHeader}>
              <View style={styles.popoverTitleRow}>
                <Bell size={16} color={LIQUID_COLORS.danger} />
                <Text style={styles.popoverTitle}>Avvisi e infomobilità</Text>
                {unifiedNotices.length > 0 && (
                  <View style={styles.popoverCountPill}>
                    <Text style={styles.popoverCountText}>{unifiedNotices.length}</Text>
                  </View>
                )}
              </View>
              <Pressable
                onPress={() => setInfoPopoverOpen(false)}
                style={({ pressed }) => [styles.popoverCloseBtn, pressed && { opacity: 0.72 }]}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel="Chiudi avvisi"
              >
                <X size={16} color={LIQUID_COLORS.inkMuted} />
              </Pressable>
            </View>

            <ScrollView
              style={styles.infoModalScroll}
              contentContainerStyle={styles.infoModalContent}
              showsVerticalScrollIndicator
            >
              {highPriorityNotices.length > 0 && (
                <View style={styles.noticeGroup}>
                  <Text style={styles.noticeGroupTitle}>Avvisi prioritari</Text>
                  {highPriorityNotices.map((n, idx) => (
                    <View
                      key={`hi-${n.source}-${n.timestampMs ?? idx}-${idx}`}
                      style={[styles.noticeCard, styles.noticeCardHigh]}
                    >
                      <View style={styles.noticeMetaRow}>
                        <Text style={[styles.noticeSource, { color: LIQUID_COLORS.danger }]}>
                          {n.source}
                        </Text>
                        {n.timestampMs ? (
                          <Text style={styles.noticeTime}>{formatClockTime(n.timestampMs)}</Text>
                        ) : null}
                      </View>
                      {n.title && n.title !== n.text ? (
                        <Text style={styles.noticeTitle}>{n.title}</Text>
                      ) : null}
                      <Text style={styles.noticeBody}>{n.text}</Text>
                      {n.url ? (
                        <Pressable
                          onPress={() => void Linking.openURL(n.url!)}
                          style={styles.noticeLinkRow}
                        >
                          <Text style={styles.noticeLinkText}>Apri dettagli</Text>
                          <ExternalLink size={12} color={LIQUID_COLORS.accent} />
                        </Pressable>
                      ) : null}
                    </View>
                  ))}
                </View>
              )}

              {normalNotices.length > 0 && (
                <View style={styles.noticeGroup}>
                  <Text style={styles.noticeGroupTitle}>
                    {highPriorityNotices.length > 0 ? 'Altri aggiornamenti' : 'Aggiornamenti'}
                  </Text>
                  {normalNotices.map((n, idx) => (
                    <View
                      key={`norm-${n.source}-${n.timestampMs ?? idx}-${idx}`}
                      style={[styles.noticeCard, styles.noticeCardNormal]}
                    >
                      <View style={styles.noticeMetaRow}>
                        <Text style={styles.noticeSource}>{n.source}</Text>
                        {n.timestampMs ? (
                          <Text style={styles.noticeTime}>{formatClockTime(n.timestampMs)}</Text>
                        ) : null}
                      </View>
                      {n.title && n.title !== n.text ? (
                        <Text style={styles.noticeTitle}>{n.title}</Text>
                      ) : null}
                      <Text style={styles.noticeBody}>{n.text}</Text>
                      {n.url ? (
                        <Pressable
                          onPress={() => void Linking.openURL(n.url!)}
                          style={styles.noticeLinkRow}
                        >
                          <Text style={styles.noticeLinkText}>Apri dettagli</Text>
                          <ExternalLink size={12} color={LIQUID_COLORS.accent} />
                        </Pressable>
                      ) : null}
                    </View>
                  ))}
                </View>
              )}

              {viaggiatrenoUrl && (
                <Pressable
                  onPress={() => void Linking.openURL(viaggiatrenoUrl)}
                  style={({ pressed }) => [styles.vtFullBtn, pressed && { opacity: 0.78 }]}
                >
                  <Text style={styles.vtFullBtnText}>Apri scheda ufficiale su ViaggiaTreno</Text>
                  <ExternalLink size={15} color={LIQUID_COLORS.danger} />
                </Pressable>
              )}
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* Single-pill Floating Bottom Action Bar (280ms width morph, zero re-render during animation) */}
      <View style={styles.floatingBar} pointerEvents="box-none">
        {canFitRoute ? (
          <Animated.View
            style={[
              styles.inquadraOuter,
              { width: inquadraWidth },
            ]}
          >
            <View style={styles.pillClip}>
              {Platform.OS === 'ios' && (
                <LiquidGlassBackdrop variant="floating" borderRadius={999} />
              )}
              <Pressable
                onPress={() => {
                  if (onFitRoute) onFitRoute();
                  else onCenterVehicle?.(vehicle);
                }}
                style={({ pressed }) => [
                  styles.inquadraInner,
                  pressed && { opacity: 0.72 },
                ]}
                accessibilityLabel="Inquadra linea"
              >
                <Maximize2 size={16} color={LIQUID_COLORS.accent} />
                <Animated.Text
                  numberOfLines={1}
                  style={[styles.inquadraText, { opacity: inquadraLabelOpacity }]}
                >
                  Inquadra
                </Animated.Text>
              </Pressable>
            </View>
          </Animated.View>
        ) : (
          <View />
        )}

        <Animated.View
          style={[
            styles.trailingOuter,
            { width: hasSecondTrailingBtn ? trailingWidth : 44 },
          ]}
        >
          <View style={styles.pillClip}>
            {Platform.OS === 'ios' && (
              <LiquidGlassBackdrop variant="floating" borderRadius={999} />
            )}
            <Animated.View
              pointerEvents={
                hasSecondTrailingBtn && trailingCollapsed && !actionsExpanded ? 'none' : 'auto'
              }
              style={[
                styles.trailingExpandedRow,
                hasSecondTrailingBtn && { opacity: trailingExpandedOpacity },
              ]}
            >
              {hasInfoBtn ? (
                unifiedNotices.length === 0 && viaggiatrenoUrl ? (
                  <Pressable
                    onPress={() => void Linking.openURL(viaggiatrenoUrl)}
                    style={({ pressed }) => [styles.trailingBtn, pressed && { opacity: 0.72 }]}
                    accessibilityLabel="Apri info treno su ViaggiaTreno"
                  >
                    <Info
                      size={17}
                      color={isProblem ? LIQUID_COLORS.danger : LIQUID_COLORS.success}
                    />
                  </Pressable>
                ) : (
                  <Pressable
                    onPress={() => setInfoPopoverOpen((o) => !o)}
                    style={({ pressed }) => [
                      styles.trailingBtn,
                      infoPopoverOpen && styles.trailingBtnActiveDanger,
                      pressed && { opacity: 0.72 },
                    ]}
                    accessibilityLabel={`Avvisi e infomobilità (${unifiedNotices.length})`}
                  >
                    <Info
                      size={17}
                      color={infoPopoverOpen ? '#FFFFFF' : LIQUID_COLORS.danger}
                    />
                  </Pressable>
                )
              ) : canOpenTimetable ? (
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
                  <CalendarClock size={17} color={LIQUID_COLORS.accent} />
                </Pressable>
              ) : null}

              <Pressable
                onPress={handleShare}
                style={({ pressed }) => [styles.trailingBtn, pressed && { opacity: 0.72 }]}
                accessibilityLabel="Condividi posizione"
              >
                <Share2 size={16} color={LIQUID_COLORS.inkSecondary} />
              </Pressable>
            </Animated.View>

            {hasSecondTrailingBtn && (
              <Animated.View
                pointerEvents={trailingCollapsed && !actionsExpanded ? 'auto' : 'none'}
                style={[styles.trailingCompactFill, { opacity: trailingCollapsedOpacity }]}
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
                  <MoreHorizontal size={18} color={LIQUID_COLORS.inkPrimary} />
                </Pressable>
              </Animated.View>
            )}
          </View>

          {unifiedNotices.length > 0 && (
            <Animated.View
              pointerEvents="none"
              style={[
                styles.infoBadge,
                { right: trailingBadgeRight },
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
            </Animated.View>
          )}
        </Animated.View>
      </View>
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
      {({ bottomPadding }) => (
      <View style={styles.sheetInner}>
        <ScrollView
          style={styles.bodyScroll}
          contentContainerStyle={[styles.bodyContent, { paddingBottom: bottomPadding }]}
          showsVerticalScrollIndicator
          onScroll={handleScroll}
          scrollEventThrottle={16}
        >
          {/* Stops / Roadmap */}
          <View style={styles.sectionHead}>
            <Text style={styles.sectionTitle}>
              {routeLoading && totalStopsCount === 0
                ? 'Fermate'
                : `Fermate · ${totalStopsCount}`}
            </Text>
            {routeLoading && (
              <ActivityIndicator size="small" color={LIQUID_COLORS.accent} />
            )}
          </View>

          {routeLoading && (!route || route.vehicleId !== vehicle.id || totalStopsCount === 0) ? (
            <View style={styles.skeletonWrap}>
              {[0, 1, 2, 3].map((i) => (
                <View key={i} style={styles.skeletonRow}>
                  <View style={styles.skeletonTime} />
                  <View style={styles.skeletonDot} />
                  <View
                    style={[
                      styles.skeletonBar,
                      { width: i % 2 === 0 ? '68%' : '52%' },
                    ]}
                  />
                </View>
              ))}
            </View>
          ) : totalStopsCount === 0 ? (
            <View style={[styles.emptyBox, liquidStyles.glassCard]}>
              <Text style={styles.emptyText}>
                {route?.routeLongName || 'Telemetria live attiva · Nessuna lista fermate disponibile.'}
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
                    style={[styles.prevToggleBtn, liquidStyles.glassPill]}
                  >
                    {showAllPrevious ? (
                      <ChevronUp size={13} color={LIQUID_COLORS.inkMuted} />
                    ) : (
                      <ChevronDown size={13} color={LIQUID_COLORS.inkMuted} />
                    )}
                    <Text style={styles.prevToggleText}>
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
                    isCancelled={route?.isCancelled}
                    routeDelaySec={route?.delaySec}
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
                        { borderColor: `${roadmapColor.hex}75` },
                      ]}
                    />
                  </View>
                  <Pressable
                    onPress={() => handleStopPress(st)}
                    style={styles.stopCardPassed}
                  >
                    <View style={styles.stopInfo}>
                      <Text numberOfLines={2} ellipsizeMode="tail" style={styles.stopNamePassed}>
                        {st.name}
                      </Text>
                      {st.platformLabel ? (
                        <Text
                          style={[
                            styles.platformTag,
                            st.isPlatformConfirmed && styles.platformConfirmed,
                          ]}
                        >
                          {st.isPlatformConfirmed ? '✓ ' : ''}
                          {st.platformLabel}
                        </Text>
                      ) : null}
                    </View>
                    <StopDelayBadge
                      stop={st}
                      isCancelled={route?.isCancelled}
                      routeDelaySec={route?.delaySec}
                    />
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
                  {route?.isCancelled ? (
                    <View style={styles.cancelledDot} />
                  ) : isCompletedTrip ? (
                    <View style={styles.completedDot} />
                  ) : (
                    <View style={styles.vehicleRailCircle}>
                      <VehicleMarkerIcon type={vehicle.type} color={LIQUID_COLORS.inkPrimary} />
                    </View>
                  )}
                </View>
                <View style={styles.markerTextWrap}>
                  {route?.isCancelled && (
                    <View style={styles.cancelledBadge}>
                      <Text style={styles.cancelledBadgeText}>Corsa annullata</Text>
                    </View>
                  )}
                  {!route?.isCancelled && isCompletedTrip && (
                    <View style={styles.completedBadge}>
                      <Text style={styles.completedBadgeText}>Arrivato al capolinea</Text>
                    </View>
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
                      isCancelled={route?.isCancelled}
                      routeDelaySec={route?.delaySec}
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
                            backgroundColor: isNext ? roadmapColor.hex : '#FFFFFF',
                          },
                        ]}
                      />
                    </View>
                    <Pressable
                      onPress={() => handleStopPress(st)}
                      style={styles.stopCardUpcoming}
                    >
                      <View style={styles.stopInfo}>
                        <Text
                          numberOfLines={2}
                          ellipsizeMode="tail"
                          style={[
                            styles.stopName,
                            isNext && styles.stopNameNext,
                          ]}
                        >
                          {st.name}
                        </Text>
                        {st.platformLabel ? (
                          <Text
                            style={[
                              styles.platformTag,
                              st.isPlatformConfirmed && styles.platformConfirmed,
                            ]}
                          >
                            {st.isPlatformConfirmed ? '✓ ' : ''}
                            {st.platformLabel}
                          </Text>
                        ) : null}
                      </View>
                      <StopDelayBadge
                        stop={st}
                        isCancelled={route?.isCancelled}
                        routeDelaySec={route?.delaySec}
                      />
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
    width: 48,
    height: 40,
    borderRadius: 10,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E5E7EB',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 4,
  },
  headerLogo: { width: 38, height: 28 },
  typeAvatar: {
    width: 40,
    height: 40,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTextWrap: { flex: 1, minWidth: 0 },
  titleLineRow: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  headerTitle: {
    fontSize: 20,
    fontWeight: '700',
    color: LIQUID_COLORS.inkPrimary,
    letterSpacing: -0.4,
    flexShrink: 1,
  },
  liveDot: { width: 9, height: 9, borderRadius: 999 },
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
  notDepartedPill: {
    borderRadius: 999,
    backgroundColor: '#FFFBEB',
    borderWidth: 1,
    borderColor: '#FDE68A',
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  notDepartedText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#92400E',
  },
  metaStatusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 4,
  },
  anomalyInline: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  anomalyDot: { width: 6, height: 6, borderRadius: 999, backgroundColor: LIQUID_COLORS.dangerBright },
  anomalyText: { fontSize: 11.5, fontWeight: '700', color: LIQUID_COLORS.danger },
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
    fontSize: 13.5,
    fontWeight: '600',
    letterSpacing: -0.1,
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
  leftClockSpacer: { width: 48 },
  timelineColSpacer: { width: 32 },
  prevToggleBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: 'rgba(255, 255, 255, 0.72)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.92)',
  },

  prevToggleText: { fontSize: 13, fontWeight: '500', color: LIQUID_COLORS.inkPrimary },
  roadmapRow: { flexDirection: 'row', alignItems: 'center', minHeight: 46 },
  markerRow: { flexDirection: 'row', alignItems: 'center', minHeight: 38 },
  leftClockCol: { width: 48, alignItems: 'flex-end', paddingRight: 6 },
  leftClockPrimary: { fontSize: 13.5, fontWeight: '600', fontVariant: ['tabular-nums'] },
  leftClockPassed: { color: LIQUID_COLORS.inkSubtle },
  leftClockUpcoming: { color: LIQUID_COLORS.inkPrimary },
  leftClockDelayed: { color: LIQUID_COLORS.dangerBright },
  leftClockEarly: { color: '#6D28D9' },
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
  cancelledBadge: {
    alignSelf: 'flex-start',
    borderRadius: 999,
    backgroundColor: '#FEF2F2',
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  cancelledBadgeText: { fontSize: 11.5, fontWeight: '600', color: LIQUID_COLORS.danger },
  completedBadge: {
    alignSelf: 'flex-start',
    borderRadius: 999,
    backgroundColor: 'rgba(15,23,42,0.06)',
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  completedBadgeText: { fontSize: 11.5, fontWeight: '600', color: LIQUID_COLORS.inkSecondary },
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
  stopName: { fontSize: 14.5, fontWeight: '500', color: LIQUID_COLORS.inkPrimary, flexShrink: 1 },
  stopNameNext: { fontSize: 15, fontWeight: '700', color: LIQUID_COLORS.inkPrimary },
  platformTag: {
    fontSize: 11.5,
    fontWeight: '600',
    color: LIQUID_COLORS.inkMuted,
    backgroundColor: 'rgba(15,23,42,0.055)',
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
  },
  platformConfirmed: { color: LIQUID_COLORS.success, backgroundColor: '#ECFDF5' },
  delayPill: { borderRadius: 6, paddingHorizontal: 6, paddingVertical: 2 },
  delayPillLate: { backgroundColor: '#FEF2F2' },
  delayPillEarly: { backgroundColor: '#F5F3FF' },
  delayPillText: { fontSize: 11.5, fontWeight: '700', fontVariant: ['tabular-nums'] },
  delayPillTextLate: { color: LIQUID_COLORS.dangerBright },
  delayPillTextEarly: { color: '#6D28D9' },
  infoModalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.36)',
    justifyContent: 'flex-end',
    paddingHorizontal: 12,
    paddingBottom: 16,
    paddingTop: 48,
  },
  infoModalCard: {
    maxHeight: '85%',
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
    backgroundColor: '#FEF2F2',
    borderColor: '#FECACA',
    borderLeftWidth: 3.5,
    borderLeftColor: LIQUID_COLORS.danger,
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
    justifyContent: 'space-between',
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
    backgroundColor: Platform.OS === 'android' ? '#FFFFFF' : 'rgba(255,255,255,0.82)',
    borderWidth: 1,
    borderColor: 'rgba(15,23,42,0.08)',
    shadowColor: '#0F172A',
    shadowOpacity: 0.14,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
    elevation: 4,
  },
  inquadraInner: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: 14,
    gap: 7,
  },
  inquadraText: { fontSize: 13, fontWeight: '600', color: LIQUID_COLORS.inkPrimary },
  trailingOuter: {
    height: 44,
    borderRadius: 999,
    position: 'relative',
    backgroundColor: Platform.OS === 'android' ? '#FFFFFF' : 'rgba(255,255,255,0.82)',
    borderWidth: 1,
    borderColor: 'rgba(15,23,42,0.08)',
    shadowColor: '#0F172A',
    shadowOpacity: 0.14,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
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
