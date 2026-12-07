import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import {
  ArrowRight,
  Bus,
  ChevronDown,
  ChevronLeft,
  ChevronUp,
  Clock,
  Plane,
  Ship,
  TrainFront,
  X,
} from 'lucide-react-native';
import {
  CATEGORY_THEMES,
  formatClockTime,
  formatDelayStatus,
  resolveOperatorLogo,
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

interface VehicleDetailSheetProps {
  vehicle: VehicleRecord | null;
  route: VehicleRouteDetails | null;
  routeLoading: boolean;
  isFavorite?: boolean;
  sourceStopName?: string;
  onBackToStop?: () => void;
  onToggleFavorite?: () => void;
  onCenterVehicle?: (v: VehicleRecord) => void;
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
  const { scheduledStr, actualStr, isDelayed, showStruckScheduled } = computeStopTiming(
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

export function VehicleDetailSheet({
  vehicle,
  route,
  routeLoading,
  sourceStopName,
  onBackToStop,
  onSelectStop,
  onOpenTimetable,
  onClose,
}: VehicleDetailSheetProps) {
  const [showAllPrevious, setShowAllPrevious] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    setShowAllPrevious(false);
  }, [vehicle?.id]);

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 5_000);
    return () => clearInterval(id);
  }, []);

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

  const nextStop = useMemo(() => {
    return route?.nextStop ?? upcomingPreview[0] ?? null;
  }, [route?.nextStop, upcomingPreview]);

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

  const remotePhotoUrl =
    route?.flightInfo?.photoThumbUrl ||
    route?.flightInfo?.photoUrl ||
    route?.shipInfo?.photoThumbUrl ||
    route?.shipInfo?.photoUrl ||
    null;
  const bundledOpIcon = getBundledOperatorIcon(opLogo?.key);

  const feedId = vehicle.meta?.source;
  const canOpenTimetable =
    Boolean(feedId) &&
    vehicle.type !== 'aircraft' &&
    vehicle.type !== 'ship';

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
      ? '#DC2626'
      : delayStatus.tone === 'early'
        ? '#0284C7'
        : delayStatus.tone === 'scheduled'
          ? LIQUID_COLORS.inkMuted
          : '#15803D';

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

  const statusBannerText = route?.isCancelled
    ? 'Corsa annullata / soppressa'
    : isCompletedTrip
      ? 'Corsa conclusa · Arrivato al capolinea'
      : tripStatus === 'passed_stop'
        ? vehicle.meta?.lastDetectedStopName
          ? `Ultimo rilevamento: ${vehicle.meta.lastDetectedStopName}`
          : 'Corsa in viaggio (dato da orario)'
        : 'Posizione attuale';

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

  const titlePrefix =
    vehicle.type === 'bus' || vehicle.type === 'tram'
      ? `Linea ${lineLabel}`
      : lineLabel;

  // Web TelemetryCard-style Header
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
              {vehicle.type === 'aircraft' ? (
                <Plane size={16} color={theme.hex} />
              ) : vehicle.type === 'ship' ? (
                <Ship size={16} color={theme.hex} />
              ) : vehicle.type === 'train' || vehicle.type === 'metro' ? (
                <TrainFront size={16} color={theme.hex} />
              ) : (
                <Bus size={16} color={theme.hex} />
              )}
            </View>
          )}

          <View style={styles.headerTextWrap}>
            <View style={styles.titleLineRow}>
              <Text numberOfLines={1} style={styles.headerTitle}>
                {titlePrefix}
              </Text>
              {hasRealTime && <View style={styles.liveDot} />}
            </View>
            {delayStatus ? (
              <Text numberOfLines={1} style={[styles.delayHeadline, { color: delayColor }]}>
                {delayStatus.label}
              </Text>
            ) : vehicle.meta?.city ? (
              <Text numberOfLines={1} style={styles.headerMeta}>
                {vehicle.meta.city}
              </Text>
            ) : null}
          </View>
        </View>

        <Pressable onPress={onClose} style={styles.closeBtn} hitSlop={8}>
          <X size={16} color={LIQUID_COLORS.inkSecondary} />
        </Pressable>
      </View>

      {/* Direction + Last Updated row (matches web TelemetryCard) */}
      <View style={styles.directionRow}>
        <View style={styles.directionLeft}>
          <Text style={styles.directionLabel}>DIREZIONE</Text>
          <View style={styles.directionValueRow}>
            <ArrowRight size={13} color={LIQUID_COLORS.accent} />
            <Text numberOfLines={1} style={styles.directionValue}>
              {headerTitle}
            </Text>
          </View>
        </View>
        <View style={styles.directionRight}>
          <Text style={styles.updatedAgoText}>
            Ultimo agg. {formatUpdatedAgo(vehicle.updatedAt || nowMs, nowMs)}
          </Text>
          {canOpenTimetable && feedId && (
            <Pressable
              onPress={() =>
                onOpenTimetable({
                  feedId,
                  line: lineLabel,
                  label: lineLabel,
                  stopId: nextStop?.id,
                  stopName: nextStop?.name,
                  lat: vehicle.lat,
                  lon: vehicle.lon,
                })
              }
              style={styles.miniPillBtn}
            >
              <Clock size={11} color={LIQUID_COLORS.accent} />
              <Text style={styles.miniPillBtnText}>Orari</Text>
            </Pressable>
          )}
        </View>
      </View>
    </View>
  );

  return (
    <DraggableBottomSheet
      visible={Boolean(vehicle)}
      initialSnap="half"
      onClose={onClose}
      header={headerNode}
    >
      <View style={styles.sheetInner}>
        <ScrollView
          style={styles.bodyScroll}
          contentContainerStyle={styles.bodyContent}
          showsVerticalScrollIndicator
        >
          {/* Flight / Ship / Official Notice box (only when applicable) */}
          {(route?.flightInfo ||
            route?.shipInfo ||
            vehicle.meta?.origin ||
            vehicle.meta?.officialNotice) && (
            <View style={[styles.metaBox, liquidStyles.glassCard]}>
              {(vehicle.meta?.origin || route?.flightInfo?.originAirport) && (
                <Text style={styles.metaLine}>
                  <Text style={styles.metaBold}>Tratta: </Text>
                  {route?.flightInfo?.originAirport?.iata || vehicle.meta?.origin || '---'}{' '}
                  →{' '}
                  {route?.flightInfo?.destinationAirport?.iata ||
                    vehicle.meta?.destination ||
                    '---'}
                </Text>
              )}
              {route?.flightInfo && (
                <Text style={styles.metaLine}>
                  <Text style={styles.metaBold}>Volo: </Text>
                  {[
                    route.flightInfo.airline,
                    route.flightInfo.registration,
                    route.flightInfo.country,
                    route.flightInfo.totalDistanceKm
                      ? `${Math.round(route.flightInfo.totalDistanceKm)} km`
                      : '',
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </Text>
              )}
              {route?.shipInfo && (
                <Text style={styles.metaLine}>
                  <Text style={styles.metaBold}>Nave: </Text>
                  {[
                    route.shipInfo.shipTypeName,
                    route.shipInfo.flag,
                    route.shipInfo.lengthM ? `${route.shipInfo.lengthM}m` : '',
                    route.shipInfo.draughtM ? `Pesc. ${route.shipInfo.draughtM}m` : '',
                    route.shipInfo.eta ? `ETA ${route.shipInfo.eta}` : '',
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </Text>
              )}
              {vehicle.meta?.officialNotice && (
                <Text style={styles.noticeLine}>{vehicle.meta.officialNotice}</Text>
              )}
            </View>
          )}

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
                Telemetria live attiva · Nessuna lista fermate disponibile per questa corsa.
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
                    style={[styles.prevToggleBtn, liquidStyles.glassCard]}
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
                        <View style={styles.stopSubRow}>
                          <Text
                            style={[
                              styles.platformTag,
                              st.isPlatformConfirmed && styles.platformConfirmed,
                            ]}
                          >
                            {st.platformLabel}
                          </Text>
                        </View>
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

              {/* Unified Position / Status Row */}
              <View style={styles.roadmapRow}>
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
                  <View
                    style={[
                      styles.railDotLive,
                      {
                        backgroundColor: isCompletedTrip
                          ? '#6B7280'
                          : roadmapColor.hex,
                      },
                    ]}
                  />
                </View>
                <View
                  style={[
                    styles.statusBanner,
                    isCompletedTrip
                      ? styles.statusBannerCompleted
                      : { backgroundColor: roadmapColor.hex },
                  ]}
                >
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.statusBannerText,
                      {
                        color: isCompletedTrip ? '#1F2937' : roadmapColor.fgHex,
                      },
                    ]}
                  >
                    {statusBannerText}
                  </Text>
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
                      style={[
                        styles.stopCardUpcoming,
                        isNext && liquidStyles.glassCardActive,
                      ]}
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
                        {(st.platformLabel || st.atPlatform) && (
                          <View style={styles.stopSubRow}>
                            {st.platformLabel ? (
                              <Text
                                style={[
                                  styles.platformTag,
                                  st.isPlatformConfirmed && styles.platformConfirmed,
                                ]}
                              >
                                {st.platformLabel}
                              </Text>
                            ) : null}
                            {st.atPlatform ? (
                              <Text style={styles.atPlatform}>Al binario</Text>
                            ) : null}
                          </View>
                        )}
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
    </DraggableBottomSheet>
  );
}

const styles = StyleSheet.create({
  headerContainer: {
    gap: 8,
  },
  backPill: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: 'rgba(15, 23, 42, 0.05)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: LIQUID_COLORS.borderSubtle,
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
    width: 56,
    height: 36,
    borderRadius: 10,
    backgroundColor: '#FFFFFF',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: LIQUID_COLORS.borderSubtle,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 4,
  },
  headerLogo: {
    width: 46,
    height: 26,
  },
  typeAvatar: {
    width: 36,
    height: 36,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTextWrap: {
    flex: 1,
    minWidth: 0,
  },
  titleLineRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  headerTitle: {
    fontSize: 16,
    fontWeight: '800',
    color: LIQUID_COLORS.inkPrimary,
  },
  liveDot: {
    width: 8,
    height: 8,
    borderRadius: 999,
    backgroundColor: '#16A34A',
  },
  delayHeadline: {
    fontSize: 12.5,
    fontWeight: '700',
    marginTop: 1,
  },
  headerMeta: {
    fontSize: 11.5,
    color: LIQUID_COLORS.inkMuted,
    fontWeight: '600',
  },
  closeBtn: {
    width: 30,
    height: 30,
    borderRadius: 999,
    backgroundColor: 'rgba(15, 23, 42, 0.06)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  directionRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    gap: 8,
    paddingTop: 4,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: 'rgba(15, 23, 42, 0.07)',
  },
  directionLeft: {
    flex: 1,
    minWidth: 0,
  },
  directionLabel: {
    fontSize: 10,
    fontWeight: '700',
    color: LIQUID_COLORS.inkMuted,
    letterSpacing: 0.5,
  },
  directionValueRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    marginTop: 2,
  },
  directionValue: {
    fontSize: 13.5,
    fontWeight: '700',
    color: LIQUID_COLORS.inkPrimary,
    flex: 1,
  },
  directionRight: {
    alignItems: 'flex-end',
    gap: 4,
  },
  updatedAgoText: {
    fontSize: 10.5,
    color: LIQUID_COLORS.inkMuted,
    fontWeight: '500',
  },
  miniPillBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: 999,
    backgroundColor: LIQUID_COLORS.accentSoft,
    borderWidth: 1,
    borderColor: LIQUID_COLORS.accentBorder,
  },
  miniPillBtnText: {
    fontSize: 11,
    fontWeight: '700',
    color: LIQUID_COLORS.accent,
  },
  sheetInner: {
    flex: 1,
  },
  bodyScroll: {
    flex: 1,
  },
  bodyContent: {
    paddingHorizontal: 14,
    paddingTop: 10,
    paddingBottom: 16,
    gap: 8,
  },
  metaBox: {
    padding: 9,
    gap: 3,
  },
  metaLine: {
    fontSize: 11.5,
    color: LIQUID_COLORS.inkSecondary,
  },
  metaBold: {
    fontWeight: '700',
    color: LIQUID_COLORS.inkPrimary,
  },
  noticeLine: {
    fontSize: 11,
    color: '#B45309',
    fontWeight: '600',
  },
  sectionHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 2,
    marginBottom: 2,
  },
  sectionTitle: {
    fontSize: 11.5,
    fontWeight: '700',
    color: LIQUID_COLORS.inkMuted,
    letterSpacing: 0.4,
  },
  emptyBox: {
    padding: 12,
  },
  emptyText: {
    fontSize: 12,
    color: LIQUID_COLORS.inkMuted,
  },
  roadmapContainer: {
    paddingTop: 2,
  },
  prevToggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 8,
  },
  prevToggleBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
  },
  prevToggleText: {
    fontSize: 12,
    fontWeight: '600',
    color: LIQUID_COLORS.inkPrimary,
  },
  roadmapRow: {
    flexDirection: 'row',
    alignItems: 'stretch',
    minHeight: 40,
  },
  leftClockCol: {
    width: 46,
    paddingRight: 8,
    alignItems: 'flex-end',
    justifyContent: 'center',
  },
  leftClockSpacer: {
    width: 46,
    paddingRight: 8,
  },
  leftClockPrimary: {
    fontSize: 11.5,
    fontVariant: ['tabular-nums'],
  },
  leftClockUpcoming: {
    fontWeight: '700',
    color: LIQUID_COLORS.inkPrimary,
  },
  leftClockDelayed: {
    fontWeight: '800',
    color: '#DC2626',
  },
  leftClockPassed: {
    fontWeight: '500',
    color: '#94A3B8',
  },
  leftClockStruck: {
    fontSize: 9.5,
    color: '#94A3B8',
    textDecorationLine: 'line-through',
    fontVariant: ['tabular-nums'],
  },
  railCol: {
    width: 16,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  timelineColSpacer: {
    width: 16,
  },
  railLine: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: 3,
    borderRadius: 2,
  },
  railLineTopHalf: {
    position: 'absolute',
    top: 0,
    height: '50%',
    width: 3,
  },
  railLineBottomHalf: {
    position: 'absolute',
    top: '50%',
    bottom: 0,
    width: 3,
  },
  railDotPassed: {
    width: 10,
    height: 10,
    borderRadius: 999,
    borderWidth: 2,
    backgroundColor: '#FFFFFF',
    zIndex: 2,
  },
  railDotLive: {
    width: 14,
    height: 14,
    borderRadius: 999,
    borderWidth: 2,
    borderColor: '#FFFFFF',
    zIndex: 3,
  },
  railDotUpcoming: {
    width: 10,
    height: 10,
    borderRadius: 999,
    borderWidth: 2,
    zIndex: 2,
  },
  statusBanner: {
    flex: 1,
    marginLeft: 8,
    marginVertical: 5,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 12,
    justifyContent: 'center',
  },
  statusBannerCompleted: {
    backgroundColor: 'rgba(241, 245, 249, 0.9)',
  },
  statusBannerText: {
    fontSize: 12,
    fontWeight: '700',
  },
  stopCardPassed: {
    flex: 1,
    marginLeft: 8,
    marginVertical: 2,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    opacity: 0.65,
  },
  stopCardUpcoming: {
    flex: 1,
    marginLeft: 8,
    marginVertical: 2,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  stopInfo: {
    flex: 1,
    minWidth: 0,
  },
  stopName: {
    fontSize: 13,
    fontWeight: '600',
    color: LIQUID_COLORS.inkSecondary,
  },
  stopNameNext: {
    fontWeight: '800',
    color: LIQUID_COLORS.inkPrimary,
  },
  stopNamePassed: {
    fontSize: 12.5,
    fontWeight: '500',
    color: LIQUID_COLORS.inkMuted,
  },
  stopSubRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 2,
  },
  platformTag: {
    fontSize: 10,
    fontWeight: '800',
    color: '#475569',
    backgroundColor: 'rgba(15, 23, 42, 0.06)',
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 5,
  },
  platformConfirmed: {
    color: '#0F766E',
    backgroundColor: '#CCFBF1',
  },
  atPlatform: {
    fontSize: 10,
    fontWeight: '700',
    color: '#15803D',
  },
  stopMeta: {
    fontSize: 10.5,
    color: LIQUID_COLORS.inkMuted,
  },
  delayPill: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    borderWidth: 1,
  },
  delayPillLate: {
    backgroundColor: 'rgba(220, 38, 38, 0.10)',
    borderColor: 'rgba(220, 38, 38, 0.25)',
  },
  delayPillEarly: {
    backgroundColor: 'rgba(124, 58, 237, 0.10)',
    borderColor: 'rgba(124, 58, 237, 0.25)',
  },
  delayPillText: {
    fontSize: 10.5,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  delayPillTextLate: {
    color: '#DC2626',
  },
  delayPillTextEarly: {
    color: '#7C3AED',
  },
  bottomBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: 'rgba(15, 23, 42, 0.08)',
    backgroundColor: 'rgba(255, 255, 255, 0.5)',
  },
  bottomMainPill: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    height: 38,
    borderRadius: 999,
    backgroundColor: LIQUID_COLORS.surfaceStrong,
    borderWidth: 1,
    borderColor: LIQUID_COLORS.borderSubtle,
  },
  bottomMainPillText: {
    fontSize: 13,
    fontWeight: '700',
    color: LIQUID_COLORS.inkPrimary,
  },
  bottomCircleBtn: {
    width: 38,
    height: 38,
    borderRadius: 999,
    backgroundColor: LIQUID_COLORS.surfaceStrong,
    borderWidth: 1,
    borderColor: LIQUID_COLORS.borderSubtle,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bottomCircleBtnFav: {
    backgroundColor: 'rgba(254, 249, 195, 0.85)',
    borderColor: 'rgba(234, 179, 8, 0.4)',
  },
  skeletonWrap: {
    gap: 10,
    paddingVertical: 6,
  },
  skeletonRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  skeletonTime: {
    width: 38,
    height: 12,
    borderRadius: 6,
    backgroundColor: 'rgba(15,23,42,0.08)',
  },
  skeletonDot: {
    width: 10,
    height: 10,
    borderRadius: 999,
    backgroundColor: 'rgba(15,23,42,0.12)',
  },
  skeletonBar: {
    height: 28,
    borderRadius: 10,
    backgroundColor: 'rgba(15,23,42,0.06)',
  },
});
