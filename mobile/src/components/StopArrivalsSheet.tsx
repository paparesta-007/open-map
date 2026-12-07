import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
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
import { LIQUID_COLORS } from '../theme/liquidGlass';
import { CompactLineBadge } from './CompactBadges';
import { DraggableBottomSheet } from './DraggableBottomSheet';

export interface ScheduledTripSelection {
  feedId: string;
  tripId: string;
  line: string;
  destination?: string;
  vehicleType?: VehicleType;
  operator?: string;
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

export function StopArrivalsSheet({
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
        includeSiblings: false,
      });
      setData(res);
      return res.arrivals?.length ?? 0;
    } catch {
      // Keep last data on transient errors
      return -1;
    } finally {
      setLoading(false);
    }
  }, [selection]);

  useEffect(() => {
    setLineFilter(null);
    setData(null);
  }, [selectionKey]);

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
    if (raw && raw !== '?') return raw;
    if (arr.vehicleType === 'train') return 'TRENO';
    if (arr.vehicleType === 'metro') return 'M';
    if (arr.vehicleType === 'tram') return 'TRAM';
    return 'BUS';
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

      return (
        <Pressable
          style={styles.arrivalRow}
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
            <Text numberOfLines={1} style={styles.arrivalDest}>
              {arr.destination || arr.origin || arr.line}
            </Text>
            {arr.platformLabel ? (
              <Text style={styles.platformTag}>{arr.platformLabel}</Text>
            ) : null}
          </View>

          <View style={styles.arrivalRight}>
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
            <View style={styles.clockRow}>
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
      {/* Title + Close X row (without redundant MapPin #stopCode) */}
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
        <Pressable onPress={onClose} style={styles.closeBtn} hitSlop={10}>
          <X size={16} color={LIQUID_COLORS.inkSecondary} />
        </Pressable>
      </View>

      {/* Action Bar: Blue Vai pill + Star + Refresh */}
      <View style={styles.actionsRow}>
        <Pressable
          onPress={() => onNavigateToStop(selection)}
          style={styles.vaiPill}
        >
          <Send size={13} color="#FFFFFF" />
          <Text style={styles.vaiPillText}>Vai</Text>
        </Pressable>
        <Pressable
          onPress={onToggleFavorite}
          style={[styles.circleBtn, isFavorite && styles.circleBtnFav]}
        >
          <Star
            size={15}
            color={isFavorite ? '#EAB308' : LIQUID_COLORS.inkSecondary}
            fill={isFavorite ? '#EAB308' : 'transparent'}
          />
        </Pressable>
        <Pressable onPress={() => void load()} style={styles.circleBtn}>
          <RefreshCw size={14} color={LIQUID_COLORS.inkSecondary} />
        </Pressable>
      </View>

      {/* Line Filter Pills */}
      {distinctLines.length > 0 && (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.filterRow}
        >
          <Pressable
            onPress={() => setLineFilter(null)}
            style={[styles.filterPill, !lineFilter && styles.filterPillActive]}
          >
            <Text style={[styles.filterText, !lineFilter && styles.filterTextActive]}>
              Tutte ({allArrivals.length})
            </Text>
          </Pressable>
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
      )}
    </View>
  );

  return (
    <DraggableBottomSheet
      visible={Boolean(selection)}
      initialSnap="half"
      onClose={onClose}
      header={headerNode}
    >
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
          contentContainerStyle={styles.listContent}
          initialNumToRender={14}
          maxToRenderPerBatch={14}
          windowSize={5}
          removeClippedSubviews
        />
      )}
    </DraggableBottomSheet>
  );
}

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
    fontSize: 12,
    fontWeight: '600',
    color: LIQUID_COLORS.inkMuted,
  },
  closeBtn: {
    width: 30,
    height: 30,
    borderRadius: 999,
    backgroundColor: '#F1F5F9',
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    fontSize: 17,
    fontWeight: '800',
    color: LIQUID_COLORS.inkPrimary,
    letterSpacing: -0.2,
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
    gap: 6,
    paddingRight: 10,
    paddingTop: 2,
  },
  filterPill: {
    paddingHorizontal: 11,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  filterPillActive: {
    backgroundColor: LIQUID_COLORS.inkPrimary,
    borderColor: LIQUID_COLORS.inkPrimary,
  },
  filterText: {
    fontSize: 12,
    fontWeight: '700',
    color: LIQUID_COLORS.inkPrimary,
  },
  filterTextActive: {
    color: '#FFFFFF',
  },
  scroll: {
    flex: 1,
    backgroundColor: '#FFFFFF',
  },
  listContent: {
    paddingHorizontal: 14,
    paddingVertical: 4,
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
    gap: 8,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#E2E8F0',
  },
  opLogoImg: {
    width: 28,
    height: 18,
  },
  arrivalMid: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  arrivalDest: {
    fontSize: 13.5,
    fontWeight: '600',
    color: LIQUID_COLORS.inkPrimary,
  },
  platformTag: {
    alignSelf: 'flex-start',
    fontSize: 10,
    fontWeight: '800',
    color: '#0F766E',
    backgroundColor: '#CCFBF1',
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 4,
  },
  arrivalRight: {
    alignItems: 'flex-end',
    gap: 2,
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
    backgroundColor: '#16A34A',
  },
  etaMain: {
    fontSize: 13,
    fontWeight: '800',
    color: LIQUID_COLORS.inkPrimary,
    fontVariant: ['tabular-nums'],
  },
  delayInline: {
    fontSize: 11.5,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  delayLate: {
    color: '#DC2626',
  },
  delayEarly: {
    color: '#7C3AED',
  },
  clockRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  clockStruck: {
    fontSize: 11.5,
    color: '#94A3B8',
    textDecorationLine: 'line-through',
    fontVariant: ['tabular-nums'],
  },
  clockMain: {
    fontSize: 12,
    fontWeight: '700',
    color: LIQUID_COLORS.inkMuted,
    fontVariant: ['tabular-nums'],
  },
});
