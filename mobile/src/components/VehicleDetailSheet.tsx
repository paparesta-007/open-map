import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  Easing,
  Image,
  Linking,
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
  onClose,
}: VehicleDetailSheetProps) {
  const [showAllPrevious, setShowAllPrevious] = useState(false);
  const [infoPopoverOpen, setInfoPopoverOpen] = useState(false);
  const [compactActions, setCompactActions] = useState(false);
  const [actionsExpanded, setActionsExpanded] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const compactRef = useRef(false);
  const compactAnim = useRef(new Animated.Value(0)).current;
  const trailingCompactAnim = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    setShowAllPrevious(false);
    setInfoPopoverOpen(false);
    setCompactActions(false);
    setActionsExpanded(false);
    compactRef.current = false;
    compactAnim.setValue(0);
    trailingCompactAnim.setValue(0);
  }, [vehicle?.id, compactAnim, trailingCompactAnim]);

  useEffect(() => {
    Animated.timing(trailingCompactAnim, {
      toValue: compactActions && !actionsExpanded ? 1 : 0,
      duration: 300,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start();
  }, [compactActions, actionsExpanded, trailingCompactAnim]);

  const vehiclePresent = Boolean(vehicle);
  useEffect(() => {
    if (!vehiclePresent) return;
    const id = setInterval(() => setNowMs(Date.now()), 5_000);
    return () => clearInterval(id);
  }, [vehiclePresent]);

  const handleScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const nextTop = e.nativeEvent.contentOffset.y;
    const nextCompact = nextTop > 24;
    if (nextCompact !== compactRef.current) {
      compactRef.current = nextCompact;
      setCompactActions(nextCompact);
      if (!nextCompact) setActionsExpanded(false);
      Animated.timing(compactAnim, {
        toValue: nextCompact ? 1 : 0,
        duration: 300,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }).start();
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

  if (!vehicle) return null;

  const lineLabel = vehicle.meta?.routeId || route?.routeShortName || vehicle.callsign;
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

  const isSurfaceTransit =
    vehicle.type === 'bus' ||
    vehicle.type === 'tram' ||
    vehicle.type === 'metro' ||
    vehicle.type === 'train';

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
  const viaggiatrenoUrl = route?.viaggiatrenoUrl ?? vehicle.meta?.viaggiatrenoUrl;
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

        <Pressable onPress={onClose} style={styles.closeBtn} hitSlop={8}>
          <X size={16} color={LIQUID_COLORS.inkSecondary} />
        </Pressable>
      </View>

      {/* Direction + Last Updated + Clean 1-line status/beacon metadata row */}
      <View style={styles.directionBlock}>
        <View style={styles.directionHeadRow}>
          <Text style={styles.directionLabel}>DIREZIONE</Text>
          <Text style={styles.updatedAgoText}>
            Ultimo agg. {formatUpdatedAgo(vehicle.updatedAt || nowMs, nowMs)}
          </Text>
        </View>
        <View style={styles.directionValueRow}>
          <ArrowRight size={14} color={roadmapColor.hex} />
          <Text numberOfLines={1} style={styles.directionValue}>
            {headerTitle}
          </Text>
          {isNotDeparted && (
            <View style={styles.notDepartedPill}>
              <Text style={styles.notDepartedText}>Non partito</Text>
            </View>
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

  const floatingFooterNode = (
    <>
      {/* Browser-identical Floating Liquid Glass Infomobility & Smart Caring Popover */}
      {infoPopoverOpen && (unifiedNotices.length > 0 || viaggiatrenoUrl) && (
        <View style={styles.infoPopover}>
          <LiquidGlassBackdrop variant="sheet" borderRadius={22} />
          <View style={styles.popoverHeader}>
            <View style={styles.popoverTitleRow}>
              <Bell size={14} color={LIQUID_COLORS.danger} />
              <Text style={styles.popoverTitle}>INFOMOBILITÀ E AVVISI</Text>
              {unifiedNotices.length > 0 && (
                <View style={styles.popoverCountPill}>
                  <Text style={styles.popoverCountText}>{unifiedNotices.length}</Text>
                </View>
              )}
            </View>
            <Pressable
              onPress={() => setInfoPopoverOpen(false)}
              style={styles.popoverCloseBtn}
              hitSlop={8}
            >
              <X size={13} color={LIQUID_COLORS.inkMuted} />
            </Pressable>
          </View>
          <ScrollView style={styles.popoverScroll} showsVerticalScrollIndicator>
            {unifiedNotices.map((n, idx) => (
              <View
                key={`${n.source}-${n.timestampMs ?? idx}-${idx}`}
                style={[
                  styles.noticeCard,
                  n.priority === 'high' ? styles.noticeCardHigh : styles.noticeCardNormal,
                ]}
              >
                <View style={styles.noticeMetaRow}>
                  <Text
                    style={[
                      styles.noticeSource,
                      n.priority === 'high' && { color: LIQUID_COLORS.danger },
                    ]}
                  >
                    {n.source}
                  </Text>
                  {n.timestampMs && (
                    <Text style={styles.noticeTime}>
                      {formatClockTime(n.timestampMs)}
                    </Text>
                  )}
                </View>
                {n.title && n.title !== n.text && (
                  <Text style={styles.noticeTitle}>{n.title}</Text>
                )}
                <Text style={styles.noticeBody}>{n.text}</Text>
                {n.url && (
                  <Pressable
                    onPress={() => void Linking.openURL(n.url!)}
                    style={styles.noticeLinkRow}
                  >
                    <Text style={styles.noticeLinkText}>Dettagli</Text>
                    <ExternalLink size={11} color={LIQUID_COLORS.accent} />
                  </Pressable>
                )}
              </View>
            ))}
            {viaggiatrenoUrl && (
              <Pressable
                onPress={() => void Linking.openURL(viaggiatrenoUrl)}
                style={styles.vtFullBtn}
              >
                <Text style={styles.vtFullBtnText}>Apri scheda ufficiale su ViaggiaTreno</Text>
                <ExternalLink size={14} color={LIQUID_COLORS.danger} />
              </Pressable>
            )}
          </ScrollView>
        </View>
      )}

      {/* Browser-identical Floating Liquid Glass Bottom Action Bar (300ms GPU Animated) */}
      <View style={styles.floatingBar} pointerEvents="box-none">
        {canFitRoute ? (
          <View style={styles.leftActionSlot} pointerEvents="box-none">
            <Animated.View
              pointerEvents={compactActions ? 'none' : 'auto'}
              style={{
                opacity: compactAnim.interpolate({ inputRange: [0, 1], outputRange: [1, 0] }),
                transform: [
                  { scale: compactAnim.interpolate({ inputRange: [0, 1], outputRange: [1, 0.88] }) },
                ],
              }}
            >
              <Pressable
                onPress={() => {
                  if (onFitRoute) onFitRoute();
                  else onCenterVehicle?.(vehicle);
                }}
                style={[styles.inquadraPill, liquidStyles.floatingIsland]}
                accessibilityLabel="Inquadra linea"
              >
                <LiquidGlassBackdrop variant="floating" borderRadius={999} />
                <Maximize2 size={16} color={LIQUID_COLORS.accent} />
                <Text style={styles.inquadraText}>Inquadra</Text>
              </Pressable>
            </Animated.View>

            <Animated.View
              pointerEvents={compactActions ? 'auto' : 'none'}
              style={[
                styles.leftCompactOverlay,
                {
                  opacity: compactAnim,
                  transform: [
                    { scale: compactAnim.interpolate({ inputRange: [0, 1], outputRange: [0.88, 1] }) },
                  ],
                },
              ]}
            >
              <Pressable
                onPress={() => {
                  if (onFitRoute) onFitRoute();
                  else onCenterVehicle?.(vehicle);
                }}
                style={[styles.inquadraPill, liquidStyles.floatingIsland, styles.inquadraPillCompact]}
                accessibilityLabel="Inquadra linea"
              >
                <LiquidGlassBackdrop variant="floating" borderRadius={999} />
                <Maximize2 size={16} color={LIQUID_COLORS.accent} />
              </Pressable>
            </Animated.View>
          </View>
        ) : (
          <View />
        )}

        <View style={styles.rightActionSlot} pointerEvents="box-none">
          <Animated.View
            pointerEvents={compactActions && !actionsExpanded ? 'none' : 'auto'}
            style={{
              opacity: trailingCompactAnim.interpolate({ inputRange: [0, 1], outputRange: [1, 0] }),
              transform: [
                {
                  scale: trailingCompactAnim.interpolate({
                    inputRange: [0, 1],
                    outputRange: [1, 0.88],
                  }),
                },
              ],
            }}
          >
            <View style={[styles.trailingIsland, liquidStyles.floatingIsland]}>
              <LiquidGlassBackdrop variant="floating" borderRadius={999} />
              {(unifiedNotices.length > 0 || viaggiatrenoUrl) &&
                (unifiedNotices.length === 0 && viaggiatrenoUrl ? (
                  <Pressable
                    onPress={() => void Linking.openURL(viaggiatrenoUrl)}
                    style={styles.trailingBtn}
                    accessibilityLabel="Apri info treno su ViaggiaTreno"
                  >
                    <Info
                      size={17}
                      color={
                        isProblem ? LIQUID_COLORS.danger : LIQUID_COLORS.success
                      }
                    />
                  </Pressable>
                ) : (
                  <Pressable
                    onPress={() => setInfoPopoverOpen((o) => !o)}
                    style={[
                      styles.trailingBtn,
                      infoPopoverOpen && styles.trailingBtnActiveDanger,
                    ]}
                    accessibilityLabel={`Avvisi e infomobilità (${unifiedNotices.length})`}
                  >
                    <Info
                      size={17}
                      color={infoPopoverOpen ? '#FFFFFF' : LIQUID_COLORS.danger}
                    />
                    {unifiedNotices.length > 0 && (
                      <View
                        style={[
                          styles.infoBadge,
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
                  </Pressable>
                ))}

              <Pressable
                onPress={handleShare}
                style={styles.trailingBtn}
                accessibilityLabel="Condividi posizione"
              >
                <Share2 size={16} color={LIQUID_COLORS.inkSecondary} />
              </Pressable>
            </View>
          </Animated.View>

          <Animated.View
            pointerEvents={compactActions && !actionsExpanded ? 'auto' : 'none'}
            style={[
              styles.rightCompactOverlay,
              {
                opacity: trailingCompactAnim,
                transform: [
                  {
                    scale: trailingCompactAnim.interpolate({
                      inputRange: [0, 1],
                      outputRange: [0.88, 1],
                    }),
                  },
                ],
              },
            ]}
          >
            <Pressable
              onPress={() => setActionsExpanded(true)}
              style={[
                styles.trailingIsland,
                liquidStyles.floatingIsland,
                styles.trailingIslandCompact,
              ]}
              accessibilityLabel="Espandi azioni"
            >
              <LiquidGlassBackdrop variant="floating" borderRadius={999} />
              <MoreHorizontal size={18} color={LIQUID_COLORS.inkPrimary} />
              {unifiedNotices.length > 0 && (
                <View style={styles.infoBadge}>
                  <Text style={styles.infoBadgeText}>
                    {unifiedNotices.length > 9 ? '9+' : unifiedNotices.length}
                  </Text>
                </View>
              )}
            </Pressable>
          </Animated.View>
        </View>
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
                ? 'PERCORSO E FERMATE'
                : `PERCORSO E FERMATE (${totalStopsCount})`}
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
                      <Text numberOfLines={1} style={styles.stopNamePassed}>
                        {st.name}
                      </Text>
                      {st.platformLabel ? (
                        <Text
                          style={[
                            styles.platformTag,
                            st.isPlatformConfirmed && styles.platformConfirmed,
                          ]}
                        >
                          {st.isPlatformConfirmed ? '✓ ' : '🕒 '}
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
                          numberOfLines={1}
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
                            {st.isPlatformConfirmed ? '✓ ' : '🕒 '}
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
    fontSize: 18,
    fontWeight: '700',
    color: LIQUID_COLORS.inkPrimary,
    flexShrink: 1,
  },
  liveDot: { width: 9, height: 9, borderRadius: 999 },
  subtitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 1,
    flexWrap: 'wrap',
  },
  headerMeta: { fontSize: 12.5, fontWeight: '500', color: LIQUID_COLORS.inkMuted },
  metaSep: { color: '#CBD5E1', fontSize: 12 },
  delayHeadline: { fontSize: 12.5, fontWeight: '600' },
  closeBtn: {
    width: 32,
    height: 32,
    borderRadius: 999,
    backgroundColor: 'rgba(15,23,42,0.06)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  directionBlock: { gap: 2 },
  directionHeadRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  directionLabel: {
    fontSize: 10.5,
    fontWeight: '700',
    letterSpacing: 0.5,
    color: LIQUID_COLORS.inkMuted,
  },
  updatedAgoText: {
    fontSize: 11,
    fontWeight: '500',
    color: LIQUID_COLORS.inkSubtle,
    fontVariant: ['tabular-nums'],
  },
  directionValueRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  directionValue: {
    fontSize: 15,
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
  bodyContent: { paddingHorizontal: 14, paddingTop: 12, paddingBottom: 82 },
  sectionHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 10,
  },
  sectionTitle: {
    fontSize: 11,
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

  prevToggleText: { fontSize: 12, fontWeight: '500', color: LIQUID_COLORS.inkPrimary },
  roadmapRow: { flexDirection: 'row', alignItems: 'center', minHeight: 42 },
  markerRow: { flexDirection: 'row', alignItems: 'center', minHeight: 36 },
  leftClockCol: { width: 48, alignItems: 'flex-end', paddingRight: 6 },
  leftClockPrimary: { fontSize: 12.5, fontWeight: '600', fontVariant: ['tabular-nums'] },
  leftClockPassed: { color: LIQUID_COLORS.inkSubtle },
  leftClockUpcoming: { color: LIQUID_COLORS.inkPrimary },
  leftClockDelayed: { color: LIQUID_COLORS.dangerBright },
  leftClockEarly: { color: '#7C3AED' },
  leftClockStruck: {
    fontSize: 10.5,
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
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingHorizontal: 8,
    paddingVertical: 7,
    opacity: 0.55,
  },
  stopCardUpcoming: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingHorizontal: 8,
    paddingVertical: 7,
    borderRadius: 12,
  },
  stopInfo: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
  stopNamePassed: { fontSize: 13, fontWeight: '500', color: LIQUID_COLORS.inkMuted, flexShrink: 1 },
  stopName: { fontSize: 13.5, fontWeight: '500', color: LIQUID_COLORS.inkPrimary, flexShrink: 1 },
  stopNameNext: { fontWeight: '700', color: LIQUID_COLORS.inkPrimary },
  platformTag: {
    fontSize: 11,
    fontWeight: '600',
    color: LIQUID_COLORS.inkMuted,
    backgroundColor: 'rgba(15,23,42,0.055)',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  platformConfirmed: { color: LIQUID_COLORS.success, backgroundColor: '#ECFDF5' },
  delayPill: { borderRadius: 6, paddingHorizontal: 6, paddingVertical: 2 },
  delayPillLate: { backgroundColor: '#FEF2F2' },
  delayPillEarly: { backgroundColor: '#F5F3FF' },
  delayPillText: { fontSize: 11, fontWeight: '700', fontVariant: ['tabular-nums'] },
  delayPillTextLate: { color: LIQUID_COLORS.dangerBright },
  delayPillTextEarly: { color: '#7C3AED' },
  infoPopover: {
    position: 'absolute',
    left: 12,
    right: 12,
    bottom: 66,
    maxHeight: 280,
    backgroundColor: 'rgba(255,255,255,0.93)',
    borderRadius: 22,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.88)',
    padding: 13,
    shadowColor: '#0F172A',
    shadowOpacity: 0.16,
    shadowRadius: 20,
    shadowOffset: { width: 0, height: 8 },
    elevation: 14,
    zIndex: 30,
  },
  popoverHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  popoverTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  popoverTitle: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.4,
    color: LIQUID_COLORS.inkPrimary,
  },
  popoverCountPill: {
    borderRadius: 999,
    backgroundColor: '#FEE2E2',
    paddingHorizontal: 6,
    paddingVertical: 1,
  },
  popoverCountText: { fontSize: 10, fontWeight: '700', color: LIQUID_COLORS.danger },
  popoverCloseBtn: {
    width: 24,
    height: 24,
    borderRadius: 999,
    backgroundColor: 'rgba(15,23,42,0.06)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  popoverScroll: { maxHeight: 220 },
  noticeCard: { borderRadius: 12, padding: 10, marginBottom: 8, borderWidth: 1 },
  noticeCardHigh: { backgroundColor: '#FEF2F2', borderColor: '#FECACA' },
  noticeCardNormal: { backgroundColor: 'rgba(15,23,42,0.03)', borderColor: 'rgba(15,23,42,0.06)' },
  noticeMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 2,
  },
  noticeSource: { fontSize: 10.5, fontWeight: '700', color: LIQUID_COLORS.inkMuted },
  noticeTime: { fontSize: 10.5, color: LIQUID_COLORS.inkSubtle, fontVariant: ['tabular-nums'] },
  noticeTitle: { fontSize: 12.5, fontWeight: '700', color: LIQUID_COLORS.inkPrimary, marginBottom: 2 },
  noticeBody: { fontSize: 12, lineHeight: 16, color: LIQUID_COLORS.inkSecondary },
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
  leftActionSlot: {
    position: 'relative',
    height: 44,
    justifyContent: 'center',
  },
  leftCompactOverlay: {
    position: 'absolute',
    left: 0,
    top: 0,
  },
  rightActionSlot: {
    position: 'relative',
    height: 44,
    alignItems: 'flex-end',
    justifyContent: 'center',
  },
  rightCompactOverlay: {
    position: 'absolute',
    right: 0,
    top: 0,
  },
  inquadraPill: {
    height: 44,
    paddingHorizontal: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  inquadraPillCompact: {
    width: 44,
    paddingHorizontal: 0,
    justifyContent: 'center',
  },
  inquadraText: { fontSize: 13, fontWeight: '600', color: LIQUID_COLORS.inkPrimary },
  trailingIsland: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 4,
    gap: 2,
  },
  trailingIslandCompact: {
    padding: 0,
    width: 44,
    height: 44,
    justifyContent: 'center',
  },
  trailingCompactBtn: {
    width: 44,
    height: 44,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  trailingBtn: {
    width: 36,
    height: 36,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  trailingBtnActiveDanger: { backgroundColor: LIQUID_COLORS.danger },
  infoBadge: {
    position: 'absolute',
    right: -1,
    top: -1,
    minWidth: 16,
    height: 16,
    borderRadius: 999,
    backgroundColor: LIQUID_COLORS.dangerBright,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 3,
  },
  infoBadgeText: { fontSize: 9.5, fontWeight: '700', color: '#FFFFFF' },
});
