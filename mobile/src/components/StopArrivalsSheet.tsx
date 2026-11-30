import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Heart, MapPin, RefreshCw, Route, X } from 'lucide-react-native';
import {
  formatClockTime,
  formatCompactMinutes,
  type StopArrivalInfo,
  type StopArrivalsResponse,
  type StopSelection,
  type TimetableTarget,
} from '@livetracking/shared';
import { apiClient } from '../api';
import { CompactDelayBadge, CompactLineBadge } from './CompactBadges';
import { DraggableBottomSheet } from './DraggableBottomSheet';

interface StopArrivalsSheetProps {
  selection: StopSelection | null;
  isFavorite: boolean;
  onToggleFavorite: () => void;
  onNavigateToStop: (stop: StopSelection) => void;
  onOpenTimetable: (target: TimetableTarget) => void;
  onSelectVehicleById: (vehicleId: string) => void;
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

  const load = useCallback(async () => {
    if (!selection) return;
    setLoading(true);
    try {
      const res = await apiClient.getStopArrivals(selection.stopId, {
        feedId: selection.feedId,
        lat: selection.lat,
        lon: selection.lon,
        name: selection.stopName,
        includeSiblings: true,
      });
      setData(res);
    } catch {
      // Keep last data on transient errors
    } finally {
      setLoading(false);
    }
  }, [selection]);

  useEffect(() => {
    setLineFilter(null);
    setData(null);
    void load();
    const id = setInterval(() => void load(), 20_000);
    return () => clearInterval(id);
  }, [load]);

  const allArrivals = useMemo(
    () => (data?.arrivals ?? []).filter((a) => !a.isPassed),
    [data?.arrivals],
  );

  const distinctLines = useMemo(() => {
    const out: Array<{ line: string; count: number }> = [];
    const counts = new Map<string, number>();
    for (const a of allArrivals) {
      counts.set(a.line, (counts.get(a.line) ?? 0) + 1);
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

  if (!selection) return null;

  const headerNode = (
    <View style={styles.header}>
      <View style={styles.headerRow}>
        <View style={styles.pinBadge}>
          <MapPin size={15} color="#007AFF" />
        </View>
        <View style={styles.headerMain}>
          <Text numberOfLines={1} style={styles.title}>
            {data?.stopName || selection.stopName}
          </Text>
          <Text numberOfLines={1} style={styles.subtitle}>
            {[
              (data?.stopCode || selection.stopCode) ? `#${data?.stopCode || selection.stopCode}` : '',
              data?.directionLabel,
              data?.desc,
            ]
              .filter(Boolean)
              .join(' · ')}
          </Text>
        </View>

        <View style={styles.actions}>
          <Pressable
            onPress={onToggleFavorite}
            style={[styles.iconBtn, isFavorite && styles.iconBtnFav]}
          >
            <Heart
              size={14}
              color={isFavorite ? '#E11D48' : '#64748B'}
              fill={isFavorite ? '#E11D48' : 'transparent'}
            />
          </Pressable>
          <Pressable onPress={() => onNavigateToStop(selection)} style={styles.iconBtn}>
            <Route size={14} color="#007AFF" />
          </Pressable>
          <Pressable onPress={() => void load()} style={styles.iconBtn}>
            <RefreshCw size={14} color="#475569" />
          </Pressable>
          <Pressable onPress={onClose} style={styles.iconBtn}>
            <X size={15} color="#475569" />
          </Pressable>
        </View>
      </View>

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
                  {item.line} ({item.count})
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
      <ScrollView style={styles.scroll} contentContainerStyle={styles.listContent}>
        {loading && !data ? (
          <View style={styles.loadingWrap}>
            <ActivityIndicator size="small" color="#007AFF" />
            <Text style={styles.loadingText}>Caricamento arrivi...</Text>
          </View>
        ) : filtered.length === 0 ? (
          <View style={styles.emptyWrap}>
            <Text style={styles.emptyText}>
              Nessun passaggio imminente trovato per questa fermata.
            </Text>
          </View>
        ) : (
          filtered.map((arr, idx) => {
            const effMs = arr.realTimeMs ?? arr.scheduledTimeMs;
            const feedId = arr.source || data?.feedId || selection.feedId;
            return (
              <Pressable
                key={`${arr.tripId || arr.line}-${idx}`}
                style={styles.arrivalRow}
                onPress={() => {
                  if (arr.vehicleId) {
                    onSelectVehicleById(arr.vehicleId);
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
                <CompactLineBadge
                  line={arr.line}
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
                  <View style={styles.arrivalMetaRow}>
                    <CompactDelayBadge
                      delaySec={arr.delaySec}
                      isCancelled={arr.isCancelled}
                      isScheduled={!arr.isLive}
                      compact
                    />
                    {arr.platformLabel ? (
                      <Text style={styles.platformTag}>{arr.platformLabel}</Text>
                    ) : null}
                    {arr.operator ? (
                      <Text numberOfLines={1} style={styles.opText}>
                        {arr.operator}
                      </Text>
                    ) : null}
                  </View>
                </View>
                <View style={styles.arrivalRight}>
                  <Text style={styles.etaMain}>
                    {formatCompactMinutes(effMs) ?? '--'}
                  </Text>
                  <Text style={styles.clockSub}>
                    {formatClockTime(effMs) ?? '--:--'}
                  </Text>
                </View>
              </Pressable>
            );
          })
        )}
      </ScrollView>
    </DraggableBottomSheet>
  );
}

const styles = StyleSheet.create({
  header: {
    gap: 6,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  pinBadge: {
    width: 30,
    height: 30,
    borderRadius: 10,
    backgroundColor: '#EFF6FF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerMain: {
    flex: 1,
    minWidth: 0,
  },
  title: {
    fontSize: 15,
    fontWeight: '800',
    color: '#0F172A',
  },
  subtitle: {
    fontSize: 11.5,
    color: '#64748B',
    marginTop: 1,
  },
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  iconBtn: {
    width: 28,
    height: 28,
    borderRadius: 999,
    backgroundColor: '#F1F5F9',
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconBtnFav: {
    backgroundColor: '#FFE4E6',
  },
  filterRow: {
    gap: 6,
    paddingRight: 10,
  },
  filterPill: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
    backgroundColor: '#F1F5F9',
  },
  filterPillActive: {
    backgroundColor: '#0F172A',
  },
  filterText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#475569',
  },
  filterTextActive: {
    color: '#FFFFFF',
  },
  scroll: {
    flex: 1,
  },
  listContent: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    paddingBottom: 28,
    gap: 6,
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
    color: '#64748B',
  },
  emptyWrap: {
    padding: 14,
    borderRadius: 12,
    backgroundColor: '#F8FAFC',
  },
  emptyText: {
    fontSize: 12.5,
    color: '#64748B',
  },
  arrivalRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    backgroundColor: '#F8FAFC',
    borderRadius: 12,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: '#E2E8F0',
  },
  arrivalMid: {
    flex: 1,
    minWidth: 0,
    gap: 3,
  },
  arrivalDest: {
    fontSize: 13.5,
    fontWeight: '700',
    color: '#0F172A',
  },
  arrivalMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    flexWrap: 'wrap',
  },
  platformTag: {
    fontSize: 10,
    fontWeight: '800',
    color: '#0F766E',
    backgroundColor: '#CCFBF1',
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 4,
  },
  opText: {
    fontSize: 10.5,
    color: '#64748B',
  },
  arrivalRight: {
    alignItems: 'flex-end',
  },
  etaMain: {
    fontSize: 13.5,
    fontWeight: '800',
    color: '#007AFF',
  },
  clockSub: {
    fontSize: 11,
    color: '#64748B',
    fontWeight: '600',
  },
});
