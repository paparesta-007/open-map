import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  Easing,
  FlatList,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import { RefreshCw, Send, Star, X } from 'lucide-react-native';
import {
  formatClockTime,
  formatCompactMinutes,
  resolveOperatorLogo,
  type StopArrivalInfo,
  type StopArrivalsResponse,
  type StopSelection,
  type TimetableTarget,
  type VehicleType,
} from '@livetracking/shared';
import { apiClient } from '../api';
import { getBundledOperatorIcon } from '../assets/operatorIcons';
import { LIQUID_COLORS, liquidStyles } from '../theme/liquidGlass';
import { CompactLineBadge } from './CompactBadges';
import { DraggableBottomSheet } from './DraggableBottomSheet';
import { LiquidGlassBackdrop } from './LiquidGlassSurface';

export interface ScheduledTripSelection {
  feedId: string;
  tripId: string;
  line: string;
  destination?: string;
  vehicleType?: VehicleType;
  operator?: string;
  lat?: number;
  lon?: number;
  scheduledTimeMs?: number;
  realTimeMs?: number;
  delaySec?: number;
  platformLabel?: string;
}

interface StopArrivalsSheetProps {
  selection: StopSelection | null;
  isFavorite: boolean;
  onToggleFavorite: () => void;
  onNavigateToStop: (stop: StopSelection) => void;
  onOpenTimetable: (target: TimetableTarget) => void;
  onSelectVehicleById: (vehicleId: string | null, tripFallback?: ScheduledTripSelection) => void;
  onClose: () => void;
}

export const StopArrivalsSheet = React.memo(function StopArrivalsSheet({
  selection,
  isFavorite,
  onToggleFavorite,
  onNavigateToStop,
  onOpenTimetable,
  onSelectVehicleById,
  onClose,
}: StopArrivalsSheetProps) {
  const [data, setData] = useState<StopArrivalsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [lineFilter, setLineFilter] = useState<string | null>(null);
  const [includeSiblings, setIncludeSiblings] = useState(false);
  const compactRef = useRef(false);
  const compactAnim = useRef(new Animated.Value(0)).current;

  const selectionKey = selection ? `${selection.feedId ?? ''}:${selection.stopId}` : '';

  const load = useCallback(async (): Promise<number> => {
    if (!selection) return -1;
    setLoading(true);
    try {
      const res = await apiClient.getStopArrivals(selection.stopId, {
        feedId: selection.feedId,
        lat: selection.lat,
        lon: selection.lon,
        name: selection.stopName,
        includeSiblings,
      });
      setData(res);
      return res.arrivals?.length ?? 0;
    } catch {
      // Keep last data on transient errors
      return -1;
    } finally {
      setLoading(false);
    }
  }, [selection, includeSiblings]);

  useEffect(() => {
    setLineFilter(null);
    setIncludeSiblings(false);
    setData(null);
    compactRef.current = false;
    compactAnim.setValue(0);
  }, [selectionKey, compactAnim]);

  const handleScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const nextTop = e.nativeEvent.contentOffset.y;
    const nextCompact = nextTop > 24;
    if (nextCompact !== compactRef.current) {
      compactRef.current = nextCompact;
      Animated.timing(compactAnim, {
        toValue: nextCompact ? 1 : 0,
        duration: 280,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: false,
      }).start();
    }
  }, [compactAnim]);

  useEffect(() => {
    if (!selectionKey) return;
    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let retries = 0;

    const runWithFastRetry = async () => {
      const count = await load();
      if (!cancelled && count === 0 && retries < 3) {
        retries += 1;
        retryTimer = setTimeout(() => {
          if (!cancelled) void runWithFastRetry();
        }, 2_500);
      }
    };

    void runWithFastRetry();
    const id = setInterval(() => void load(), 20_000);
    return () => {
      cancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
      clearInterval(id);
    };
  }, [selectionKey, load]);

  const allArrivals = useMemo(
    () => (data?.arrivals ?? []).filter((a) => !a.isPassed),
    [data?.arrivals],
  );

  const resolveDisplayLine = useCallback((arr: StopArrivalInfo): string => {
    const raw = (arr.line || '').trim();
    const base =
      raw && raw !== '?'
        ? raw
        : arr.vehicleType === 'train'
          ? 'TRENO'
          : arr.vehicleType === 'metro'
            ? 'M'
            : arr.vehicleType === 'tram'
              ? 'TRAM'
              : 'BUS';
    if (arr.vehicleType === 'train' && !/\d/.test(base)) {
      const tripStr = (arr.tripId || '').trim();
      const destStr = (arr.destination || '').trim();
      const numFromTrip = tripStr.match(
        /(?:^|[:_\-\s])(?:IT|FR|FA|FB|ICN?|EC|EN|RV|REG|SFM|TGV|SNCF)?\s*(\d{3,5})(?=$|[:_\-\s])/i,
      )?.[1];
      const numFromDest = /^\d{3,5}$/.test(destStr) ? destStr : undefined;
      const num = numFromTrip || numFromDest;
      if (num) return base === 'TRENO' ? num : `${base} ${num}`;
    }
    return base;
  }, []);

  const distinctLines = useMemo(() => {
    const out: Array<{ line: string; count: number }> = [];
    const counts = new Map<string, number>();
    for (const a of allArrivals) {
      const raw = (a.line || '').trim();
      if (!raw || raw === '?') continue;
      counts.set(raw, (counts.get(raw) ?? 0) + 1);
    }
    for (const [line, count] of counts.entries()) {
      out.push({ line, count });
    }
    return out;
  }, [allArrivals]);

  const filtered = useMemo<StopArrivalInfo[]>(() => {
    if (!lineFilter) return allArrivals;
    return allArrivals.filter((a) => a.line.toUpperCase() === lineFilter.toUpperCase());
  }, [allArrivals, lineFilter]);

  const renderArrivalItem = useCallback(
    ({ item: arr }: { item: StopArrivalInfo }) => {
      if (!selection) return null;
      const effMs = arr.realTimeMs ?? arr.scheduledTimeMs;
      const feedId = arr.source || data?.feedId || selection.feedId;
      const scheduledStr = formatClockTime(arr.scheduledTimeMs);
      const actualStr = formatClockTime(effMs);
      const delayMin =
        typeof arr.delaySec === 'number' && Math.abs(arr.delaySec) >= 45
          ? Math.round(arr.delaySec / 60)
          : 0;
      const isLate = delayMin > 0;
      const isEarly = delayMin < 0;
      const showStruck =
        (isLate || isEarly) &&
        Boolean(scheduledStr && actualStr && scheduledStr !== actualStr);

      const opLogo = resolveOperatorLogo({
        operator: arr.operator,
        line: arr.line,
        source: arr.source,
        feedId: data?.feedId || selection.feedId,
        vehicleType: arr.vehicleType,
      });
      const bundledIcon = getBundledOperatorIcon(opLogo?.key);

      const isCancelled = Boolean(arr.isCancelled);
      return (
        <Pressable
          style={[styles.arrivalRow, isCancelled && styles.arrivalRowCancelled]}
          onPress={() => {
            const tripFallback: ScheduledTripSelection | undefined =
              feedId && arr.tripId
                ? {
                    feedId,
                    tripId: arr.tripId,
                    line: arr.line,
                    destination: arr.destination || arr.origin,
                    vehicleType: arr.vehicleType,
                    operator: arr.operator,
                    lat: selection.lat,
                    lon: selection.lon,
                    scheduledTimeMs: arr.scheduledTimeMs,
                    realTimeMs: arr.realTimeMs,
                    delaySec: arr.delaySec,
                    platformLabel: arr.platformLabel,
                  }
                : undefined;

            if (arr.vehicleId || tripFallback) {
              onSelectVehicleById(arr.vehicleId ?? null, tripFallback);
            } else if (feedId) {
              onOpenTimetable({
                feedId,
                line: arr.line,
                stopId: selection.stopId,
                stopName: selection.stopName,
                lat: selection.lat,
                lon: selection.lon,
              });
            }
          }}
        >
          {bundledIcon ? (
            <Image
              source={bundledIcon}
              style={styles.opLogoImg}
              resizeMode="contain"
            />
          ) : null}
          <CompactLineBadge
            line={resolveDisplayLine(arr)}
            vehicleType={arr.vehicleType}
            operator={arr.operator}
            source={arr.source}
            feedId={feedId}
            lat={selection.lat}
            lon={selection.lon}
            compact
          />
          <View style={styles.arrivalMid}>
            <Text numberOfLines={2} ellipsizeMode="tail" style={styles.arrivalDest}>
              {arr.destination || arr.origin || arr.line}
            </Text>
            {arr.platformLabel ? (
              <Text style={styles.platformTag}>{arr.platformLabel}</Text>
            ) : null}
          </View>

          <View style={styles.arrivalRight}>
            {isCancelled ? (
              <View style={styles.cancelledPill}>
                <Text style={styles.cancelledPillText}>Soppresso</Text>
              </View>
            ) : (
              <View style={styles.etaTopRow}>
                {arr.isLive && <View style={styles.liveDot} />}
                <Text style={styles.etaMain}>
                  {formatCompactMinutes(effMs) ?? '--'}
                </Text>
                {delayMin !== 0 && (
                  <Text
                    style={[
                      styles.delayInline,
                      isLate ? styles.delayLate : styles.delayEarly,
                    ]}
                  >
                    ({delayMin > 0 ? `+${delayMin}` : delayMin})
                  </Text>
                )}
              </View>
            )}
            <View style={styles.clockRow}>
              {isCancelled ? (
                <Text style={styles.clockStruck}>{scheduledStr ?? actualStr ?? '--:--'}</Text>
              ) : (
                <>
                  {showStruck && (
                    <Text style={styles.clockStruck}>{scheduledStr}</Text>
                  )}
                  <Text
                    style={[
                      styles.clockMain,
                      isLate
                        ? styles.delayLate
                        : isEarly
                          ? styles.delayEarly
                          : undefined,
                    ]}
                  >
                    {actualStr ?? '--:--'}
                  </Text>
                </>
              )}
            </View>
          </View>
        </Pressable>
      );
    },
    [data?.feedId, onOpenTimetable, onSelectVehicleById, selection],
  );

  if (!selection) return null;

  const headerNode = (
    <View style={styles.header}>
      {/* Header: title + close X (action pills moved to floating bottom bar matching browser) */}
      <View style={styles.topMicroRow}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text numberOfLines={2} style={styles.title}>
            {data?.stopName || selection.stopName}
          </Text>
          {data?.directionLabel ? (
            <Text numberOfLines={1} style={styles.codeText}>
              {data.directionLabel}
            </Text>
          ) : null}
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Pressable
            onPress={() => void load()}
            style={({ pressed }) => [styles.closeBtn, pressed && { opacity: 0.72 }]}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel="Aggiorna arrivi"
          >
            <RefreshCw size={15} color={LIQUID_COLORS.inkSecondary} />
          </Pressable>
          <Pressable
            onPress={onClose}
            style={({ pressed }) => [styles.closeBtn, pressed && { opacity: 0.72 }]}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel="Chiudi fermata"
          >
            <X size={17} color={LIQUID_COLORS.inkSecondary} />
          </Pressable>
        </View>
      </View>

      {/* Line Filter Pills + Entrambi i sensi toggle */}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.filterRow}
      >
        <Pressable
          onPress={() => setIncludeSiblings((v) => !v)}
          accessibilityRole="button"
          accessibilityState={{ selected: includeSiblings }}
          style={({ pressed }) => [
            styles.filterPill,
            includeSiblings && {
              backgroundColor: LIQUID_COLORS.accent,
              borderColor: LIQUID_COLORS.accent,
            },
            pressed && { opacity: 0.78 },
          ]}
        >
          <Text style={[styles.filterText, includeSiblings && styles.filterTextActive]}>
            Entrambi i sensi
          </Text>
        </Pressable>
        {distinctLines.length > 0 && (
          <Pressable
            onPress={() => setLineFilter(null)}
            style={[styles.filterPill, !lineFilter && styles.filterPillActive]}
          >
            <Text style={[styles.filterText, !lineFilter && styles.filterTextActive]}>
              Tutte ({allArrivals.length})
            </Text>
          </Pressable>
        )}
        {distinctLines.map((item) => {
          const active = lineFilter === item.line;
          return (
            <Pressable
              key={item.line}
              onPress={() => setLineFilter(active ? null : item.line)}
              style={[styles.filterPill, active && styles.filterPillActive]}
            >
              <Text style={[styles.filterText, active && styles.filterTextActive]}>
                {item.line}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );

  const vaiWidth = compactAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [72, 44],
  });
  const vaiLabelOpacity = compactAnim.interpolate({
    inputRange: [0, 0.45],
    outputRange: [1, 0],
    extrapolate: 'clamp',
  });

  const floatingFooterNode = (
    <View style={styles.floatingBar} pointerEvents="box-none">
      <Animated.View style={[styles.vaiOuter, { width: vaiWidth }]}>
        <View style={styles.pillClip}>
          <Pressable
            onPress={() => onNavigateToStop(selection)}
            style={({ pressed }) => [styles.vaiInner, pressed && { opacity: 0.78 }]}
            accessibilityLabel="Vai alla fermata"
          >
            <Send size={14} color="#FFFFFF" />
            <Animated.Text
              numberOfLines={1}
              style={[styles.vaiPillText, { opacity: vaiLabelOpacity }]}
            >
              Vai
            </Animated.Text>
          </Pressable>
        </View>
      </Animated.View>
      <Pressable
        onPress={onToggleFavorite}
        style={({ pressed }) => [
          styles.favFloatingBtn,
          liquidStyles.floatingIsland,
          isFavorite && styles.circleBtnFav,
          pressed && { opacity: 0.72 },
        ]}
      >
        {!isFavorite && <LiquidGlassBackdrop variant="floating" borderRadius={999} />}
        <Star
          size={16}
          color={isFavorite ? '#EAB308' : LIQUID_COLORS.inkSecondary}
          fill={isFavorite ? '#EAB308' : 'transparent'}
        />
      </Pressable>
    </View>
  );

  return (
    <DraggableBottomSheet
      visible={Boolean(selection)}
      initialSnap="half"
      onClose={onClose}
      header={headerNode}
      floatingFooter={floatingFooterNode}
    >
      {({ bottomPadding }) => (
      <View style={{ flex: 1, position: 'relative' }}>
        {loading && !data ? (
          <View style={styles.loadingWrap}>
            <ActivityIndicator size="small" color={LIQUID_COLORS.accent} />
            <Text style={styles.loadingText}>Caricamento arrivi...</Text>
          </View>
        ) : filtered.length === 0 ? (
          <View style={styles.emptyWrap}>
            <Text style={styles.emptyText}>
              Nessun passaggio live o programmato trovato per questa fermata.
            </Text>
          </View>
        ) : (
          <FlatList
            data={filtered}
            renderItem={renderArrivalItem}
            keyExtractor={(item, idx) => `${item.tripId || item.line}-${idx}`}
            style={styles.scroll}
            contentContainerStyle={[styles.listContent, { paddingBottom: bottomPadding }]}
            onScroll={handleScroll}
            scrollEventThrottle={16}
            initialNumToRender={14}
            maxToRenderPerBatch={14}
            windowSize={5}
            removeClippedSubviews
          />
        )}
      </View>
      )}
    </DraggableBottomSheet>
  );
});

const styles = StyleSheet.create({
  header: {
    gap: 8,
  },
  topMicroRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  codeWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  codeText: {
    fontSize: 13,
    fontWeight: '600',
    color: LIQUID_COLORS.inkMuted,
  },
  closeBtn: {
    width: 36,
    height: 36,
    borderRadius: 999,
    backgroundColor: LIQUID_COLORS.well,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    fontSize: 20,
    fontWeight: '700',
    color: LIQUID_COLORS.inkPrimary,
    letterSpacing: -0.4,
  },
  arrivalRowCancelled: {
    opacity: 0.5,
    backgroundColor: LIQUID_COLORS.dangerSoft,
  },
  cancelledPill: {
    borderRadius: 999,
    backgroundColor: LIQUID_COLORS.dangerSoft,
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  cancelledPillText: {
    fontSize: 10.5,
    fontWeight: '700',
    color: LIQUID_COLORS.danger,
  },
  floatingBar: {
    position: 'absolute',
    left: 12,
    right: 12,
    bottom: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    zIndex: 20,
  },
  pillClip: {
    flex: 1,
    borderRadius: 999,
    overflow: 'hidden',
  },
  vaiOuter: {
    height: 44,
    borderRadius: 999,
    backgroundColor: LIQUID_COLORS.accent,
    shadowColor: LIQUID_COLORS.accent,
    shadowOpacity: 0.24,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
    elevation: 6,
  },
  vaiInner: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: 15,
    gap: 6,
  },
  favFloatingBtn: {
    width: 44,
    height: 44,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  vaiPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: LIQUID_COLORS.accent,
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 999,
  },
  vaiPillText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  circleBtn: {
    width: 34,
    height: 34,
    borderRadius: 999,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    alignItems: 'center',
    justifyContent: 'center',
  },
  circleBtnFav: {
    backgroundColor: '#FEF9C3',
    borderColor: '#FDE047',
  },
  filterRow: {
    gap: 8,
    paddingRight: 10,
    paddingTop: 2,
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
  },
  scroll: {
    flex: 1,
    backgroundColor: 'transparent',
  },
  listContent: {
    paddingHorizontal: 16,
    paddingVertical: 6,
    paddingBottom: 28,
  },
  loadingWrap: {
    padding: 20,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  loadingText: {
    fontSize: 12.5,
    color: LIQUID_COLORS.inkMuted,
  },
  emptyWrap: {
    padding: 14,
    borderRadius: 12,
  },
  emptyText: {
    fontSize: 12.5,
    color: LIQUID_COLORS.inkMuted,
  },
  arrivalRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    minHeight: 54,
    paddingVertical: 13,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'rgba(15,23,42,0.08)',
  },
  opLogoImg: {
    width: 28,
    height: 18,
  },
  arrivalMid: {
    flex: 1,
    minWidth: 0,
    gap: 3,
  },
  arrivalDest: {
    fontSize: 14.5,
    fontWeight: '600',
    color: LIQUID_COLORS.inkPrimary,
  },
  platformTag: {
    alignSelf: 'flex-start',
    fontSize: 11,
    fontWeight: '700',
    color: LIQUID_COLORS.inkSecondary,
    backgroundColor: LIQUID_COLORS.well,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
  },
  arrivalRight: {
    alignItems: 'flex-end',
    gap: 3,
  },
  etaTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  liveDot: {
    width: 7,
    height: 7,
    borderRadius: 999,
    backgroundColor: LIQUID_COLORS.successBright,
  },
  etaMain: {
    fontSize: 14,
    fontWeight: '700',
    color: LIQUID_COLORS.inkPrimary,
    fontVariant: ['tabular-nums'],
  },
  delayInline: {
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  delayLate: {
    color: LIQUID_COLORS.danger,
  },
  delayEarly: {
    color: '#6D28D9',
  },
  clockRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  clockStruck: {
    fontSize: 12,
    color: LIQUID_COLORS.inkSubtle,
    textDecorationLine: 'line-through',
    fontVariant: ['tabular-nums'],
  },
  clockMain: {
    fontSize: 12.5,
    fontWeight: '600',
    color: LIQUID_COLORS.inkMuted,
    fontVariant: ['tabular-nums'],
  },
});
