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
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { RefreshCw, Send, Star, X } from 'lucide-react-native';
import {
  formatClockTime,
  formatCompactMinutes,
  resolveOperatorLogo,
  type StopArrivalInfo,
  type StopArrivalsResponse,
  type StopLineShape,
  type StopSelection,
  type TimetableTarget,
  type VehicleType,
} from '@livetracking/shared';
import { API_HTTP_BASE, apiClient } from '../api';
import { getBundledOperatorIcon } from '../assets/operatorIcons';
import { LIQUID_COLORS } from '../theme/liquidGlass';
import { useAppActive } from '../hooks/useAppActive';
import { usePlatformTheme } from '../theme/PlatformThemeContext';
import { CompactLineBadge } from './CompactBadges';
import { DraggableBottomSheet } from './DraggableBottomSheet';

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
  onStopMapStateChange?: (
    state: {
      lineShapes: StopLineShape[];
      selectedLine: string | null;
      servingVehicleIds: string[];
    } | null,
  ) => void;
  onClose: () => void;
}

export const StopArrivalsSheet = React.memo(function StopArrivalsSheet({
  selection,
  isFavorite,
  onToggleFavorite,
  onNavigateToStop,
  onOpenTimetable,
  onSelectVehicleById,
  onStopMapStateChange,
  onClose,
}: StopArrivalsSheetProps) {
  const { palette } = usePlatformTheme();
  const insets = useSafeAreaInsets();
  const appActive = useAppActive();
  const [data, setData] = useState<StopArrivalsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [lineFilter, setLineFilter] = useState<string | null>(null);
  const [includeSiblings, setIncludeSiblings] = useState(false);
  const reqIdRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const includeSiblingsRef = useRef(includeSiblings);
  includeSiblingsRef.current = includeSiblings;

  const stopId = selection?.stopId ?? '';
  const feedIdProp = selection?.feedId;
  const latProp = selection?.lat;
  const lonProp = selection?.lon;
  const stopNameProp = selection?.stopName ?? '';
  const selectionKey = stopId ? `${feedIdProp ?? ''}:${stopId}` : '';

  const load = useCallback(async (overrideSiblings?: boolean): Promise<number> => {
    if (!stopId) return -1;
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    const reqId = ++reqIdRef.current;
    const siblings = overrideSiblings !== undefined ? overrideSiblings : includeSiblingsRef.current;
    setLoading(true);
    try {
      const res = await apiClient.getStopArrivals(
        stopId,
        {
          feedId: feedIdProp,
          lat: latProp,
          lon: lonProp,
          name: stopNameProp,
          includeSiblings: siblings,
        },
        ctrl.signal,
      );
      if (ctrl.signal.aborted || reqId !== reqIdRef.current) return -1;
      setData(res);
      return res.arrivals?.length ?? 0;
    } catch {
      return -1;
    } finally {
      if (!ctrl.signal.aborted && reqId === reqIdRef.current) {
        setLoading(false);
      }
    }
  }, [stopId, feedIdProp, latProp, lonProp, stopNameProp]);

  const prevSelectionKeyRef = useRef(selectionKey);
  useEffect(() => {
    const changedStop = prevSelectionKeyRef.current !== selectionKey;
    prevSelectionKeyRef.current = selectionKey;
    if (changedStop) {
      setLineFilter(null);
      setIncludeSiblings(false);
      includeSiblingsRef.current = false;
      setData(null);
    }
    if (!selectionKey || !appActive) {
      abortRef.current?.abort();
      return;
    }
    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let retries = 0;

    const runWithFastRetry = async () => {
      const count = await load(changedStop ? false : undefined);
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
      abortRef.current?.abort();
      if (retryTimer) clearTimeout(retryTimer);
      clearInterval(id);
    };
  }, [selectionKey, appActive, load]);

  useEffect(() => {
    if (!onStopMapStateChange) return;
    if (!selectionKey) {
      onStopMapStateChange(null);
      return;
    }
    const baseShapes = data?.lineShapes ?? [];
    const servingVehicleIds = data?.servingVehicleIds ?? [];
    const feedId = data?.feedId || feedIdProp || '';

    const emit = (shapes: StopLineShape[]) => {
      onStopMapStateChange({
        lineShapes: shapes,
        selectedLine: lineFilter,
        servingVehicleIds,
      });
    };

    if (!lineFilter) {
      emit(baseShapes);
      return;
    }

    const normLine = lineFilter.trim().replace(/U$/i, '').toLowerCase();
    const hasMatching = baseShapes.some(
      (ls) =>
        Array.isArray(ls.shape) &&
        ls.shape.length >= 2 &&
        (ls.line.trim().toLowerCase() === lineFilter.trim().toLowerCase() ||
          ls.line.trim().replace(/U$/i, '').toLowerCase() === normLine),
    );
    emit(baseShapes);

    if (hasMatching || !feedId) return;
    let cancelled = false;
    fetch(
      `${API_HTTP_BASE}/api/lines/shape?feedId=${encodeURIComponent(feedId)}&line=${encodeURIComponent(lineFilter)}`,
    )
      .then((r) => (r.ok ? (r.json() as Promise<{ shape?: Array<[number, number]> }>) : null))
      .then((json) => {
        if (cancelled || !json?.shape || json.shape.length < 2) return;
        emit([
          ...baseShapes,
          {
            line: lineFilter,
            feedId,
            vehicleType: 'bus',
            shape: json.shape,
            vehicleIds: [],
          },
        ]);
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [data?.feedId, data?.lineShapes, data?.servingVehicleIds, feedIdProp, lineFilter, onStopMapStateChange, selectionKey]);

  useEffect(() => {
    return () => {
      onStopMapStateChange?.(null);
    };
  }, [onStopMapStateChange]);

  const handleToggleSiblings = useCallback(() => {
    setIncludeSiblings((prev) => {
      const next = !prev;
      includeSiblingsRef.current = next;
      void load(next);
      return next;
    });
  }, [load]);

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
          style={({ pressed }) => [
            styles.arrivalRow,
            { borderBottomColor: palette.sep },
            isCancelled && styles.arrivalRowCancelled,
            pressed && { opacity: 0.7 },
          ]}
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
            <Text
              numberOfLines={2}
              ellipsizeMode="tail"
              style={[styles.arrivalDest, { color: palette.text }]}
            >
              {(() => {
                const curNorm = (data?.stopName || selection.stopName || '')
                  .toLowerCase()
                  .replace(/[^a-z0-9]/g, '');
                const destNorm = (arr.destination || '').toLowerCase().replace(/[^a-z0-9]/g, '');
                const isTerminatingHere = Boolean(curNorm && destNorm && destNorm === curNorm);
                if (isTerminatingHere && arr.origin) {
                  return `da ${arr.origin}`;
                }
                return arr.destination || arr.origin || arr.line;
              })()}
            </Text>
            {arr.platformLabel ? (
              arr.vehicleType === 'train' && !arr.isPlatformConfirmed ? (
                <View
                  style={[
                    styles.platformPill,
                    {
                      backgroundColor: 'transparent',
                      borderWidth: 1,
                      borderColor: palette.isDark
                        ? 'rgba(255, 255, 255, 0.16)'
                        : 'rgba(60, 60, 67, 0.18)',
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.platformPillText,
                      { color: palette.textMuted },
                    ]}
                  >
                    Bin. —
                  </Text>
                </View>
              ) : (
                <View
                  style={[
                    styles.platformPill,
                    arr.isPlatformConfirmed
                      ? { backgroundColor: palette.accentSoft }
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
                        color: arr.isPlatformConfirmed
                          ? palette.accentSoftFg
                          : palette.textMuted,
                      },
                    ]}
                  >
                    {arr.platformLabel}
                  </Text>
                </View>
              )
            ) : null}
          </View>

          <View style={styles.arrivalRight}>
            {isCancelled ? (
              <Text style={[styles.cancelledText, { color: palette.danger }]}>
                Soppresso
              </Text>
            ) : (
              <View style={styles.etaTopRow}>
                {arr.isLive && (
                  <View style={[styles.liveDot, { backgroundColor: palette.success }]} />
                )}
                <Text style={[styles.etaMain, { color: palette.text }]}>
                  {formatCompactMinutes(effMs) ?? '--'}
                </Text>
                {delayMin !== 0 && (
                  <Text
                    style={[
                      styles.delayInline,
                      {
                        color: isLate
                          ? palette.danger
                          : palette.isDark
                            ? '#34D399'
                            : '#1F7A4C',
                      },
                    ]}
                  >
                    {delayMin > 0 ? `+${delayMin}'` : `${delayMin}'`}
                  </Text>
                )}
              </View>
            )}
            <View style={styles.clockRow}>
              {isCancelled ? (
                <Text style={[styles.clockStruck, { color: palette.textTertiary }]}>
                  {scheduledStr ?? actualStr ?? '--:--'}
                </Text>
              ) : (
                <>
                  {showStruck && (
                    <Text style={[styles.clockStruck, { color: palette.textTertiary }]}>
                      {scheduledStr}
                    </Text>
                  )}
                  <Text
                    style={[
                      styles.clockMain,
                      { color: palette.textMuted },
                      isLate
                        ? { color: palette.danger }
                        : isEarly
                          ? { color: palette.isDark ? '#34D399' : '#1F7A4C' }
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
    [data?.feedId, data?.stopName, onOpenTimetable, onSelectVehicleById, palette, resolveDisplayLine, selection],
  );

  if (!selection) return null;

  const primaryBg = palette.accent;
  const activeChipBg = palette.accent;
  const activeChipFg = palette.accentFg;
  const softChipBg = palette.well;
  const inkMain = palette.text;
  const inkMuted = palette.textMuted;

  const headerNode = (
    <View style={styles.header}>
      {/* Header: title + Refresh + Close X */}
      <View style={styles.topMicroRow}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text numberOfLines={2} style={[styles.title, { color: inkMain }]}>
            {data?.stopName || selection.stopName}
          </Text>
          {data?.directionLabel ? (
            <Text numberOfLines={1} style={[styles.codeText, { color: inkMuted }]}>
              {data.directionLabel}
            </Text>
          ) : null}
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Pressable
            onPress={() => void load()}
            disabled={loading}
            style={({ pressed }) => [
              styles.closeBtn,
              { backgroundColor: softChipBg },
              pressed && { opacity: 0.72 },
            ]}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel="Aggiorna arrivi"
          >
            {loading ? (
              <ActivityIndicator size="small" color={inkMain} />
            ) : (
              <RefreshCw size={15} color={inkMain} />
            )}
          </Pressable>
          <Pressable
            onPress={onClose}
            style={({ pressed }) => [
              styles.closeBtn,
              { backgroundColor: softChipBg },
              pressed && { opacity: 0.72 },
            ]}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel="Chiudi fermata"
          >
            <X size={17} color={inkMain} />
          </Pressable>
        </View>
      </View>
    </View>
  );

  const filterBarNode = (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={styles.filterRow}
    >
      <Pressable
        onPress={handleToggleSiblings}
        accessibilityRole="button"
        accessibilityState={{ selected: includeSiblings }}
        style={({ pressed }) => [
          styles.filterPill,
          { backgroundColor: includeSiblings ? activeChipBg : softChipBg },
          pressed && { opacity: 0.78 },
        ]}
      >
        <Text
          style={[
            styles.filterText,
            { color: includeSiblings ? activeChipFg : inkMain },
          ]}
        >
          Entrambi i sensi
        </Text>
      </Pressable>
      {distinctLines.length > 0 && (
        <Pressable
          onPress={() => setLineFilter(null)}
          accessibilityRole="button"
          accessibilityState={{ selected: !lineFilter }}
          style={({ pressed }) => [
            styles.filterPill,
            { backgroundColor: !lineFilter ? activeChipBg : softChipBg },
            pressed && { opacity: 0.78 },
          ]}
        >
          <Text
            style={[
              styles.filterText,
              { color: !lineFilter ? activeChipFg : inkMain },
            ]}
          >
            Tutte
          </Text>
        </Pressable>
      )}
      {distinctLines.map((item) => {
        const active = lineFilter === item.line;
        return (
          <Pressable
            key={item.line}
            onPress={() => setLineFilter(active ? null : item.line)}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
            style={({ pressed }) => [
              styles.filterPill,
              { backgroundColor: active ? activeChipBg : softChipBg },
              pressed && { opacity: 0.78 },
            ]}
          >
            <Text
              style={[
                styles.filterText,
                { color: active ? activeChipFg : inkMain },
              ]}
            >
              {item.line}
            </Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );

  const floatingFooterNode = (
    <View
      style={[styles.floatingBar, { bottom: Math.max(12, insets.bottom + 8) }]}
      pointerEvents="box-none"
    >
      <View
        style={[
          styles.groupedPill,
          {
            backgroundColor: palette.surfaceAlt,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: palette.border,
          },
        ]}
      >
        <Pressable
          onPress={() => onNavigateToStop(selection)}
          style={({ pressed }) => [styles.groupedBtn, pressed && { opacity: 0.72 }]}
          accessibilityLabel="Vai alla fermata"
        >
          <Send size={16} color={primaryBg} />
        </Pressable>
        <View
          style={[
            styles.groupedSep,
            { backgroundColor: palette.sep },
          ]}
        />
        <Pressable
          onPress={onToggleFavorite}
          style={({ pressed }) => [
            styles.groupedBtn,
            isFavorite && {
              backgroundColor: palette.isDark ? 'rgba(234, 179, 8, 0.22)' : '#FEF9C3',
            },
            pressed && { opacity: 0.72 },
          ]}
          accessibilityLabel={isFavorite ? 'Rimuovi dai preferiti' : 'Aggiungi ai preferiti'}
        >
          <Star
            size={16}
            color={isFavorite ? '#EAB308' : inkMain}
            fill={isFavorite ? '#EAB308' : 'transparent'}
          />
        </Pressable>
      </View>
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
      {({ bottomPadding, onContentScroll }) => (
      <View style={{ flex: 1, position: 'relative' }}>
        <View style={{ paddingHorizontal: 16, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: palette.sep }}>
          {filterBarNode}
        </View>
        {loading && !data ? (
          <View style={styles.loadingWrap}>
            <ActivityIndicator size="small" color={palette.accent} />
            <Text style={[styles.loadingText, { color: palette.textMuted }]}>
              Caricamento arrivi...
            </Text>
          </View>
        ) : filtered.length === 0 ? (
          <View style={styles.emptyWrap}>
            <Text style={[styles.emptyText, { color: palette.textMuted }]}>
              {lineFilter
                ? `Nessun passaggio trovato per la linea ${lineFilter}.`
                : 'Nessun passaggio live o programmato trovato per questa fermata.'}
            </Text>
            {lineFilter && (
              <Pressable
                onPress={() => setLineFilter(null)}
                style={({ pressed }) => [
                  styles.filterPill,
                  { backgroundColor: activeChipBg, marginTop: 10 },
                  pressed && { opacity: 0.78 },
                ]}
              >
                <Text style={[styles.filterText, { color: activeChipFg }]}>
                  Mostra tutte le linee
                </Text>
              </Pressable>
            )}
          </View>
        ) : (
          <FlatList
            data={filtered}
            renderItem={renderArrivalItem}
            keyExtractor={(item, idx) =>
              item.tripId || `${item.line}-${item.scheduledTimeMs ?? idx}`
            }
            style={styles.scroll}
            contentContainerStyle={[styles.listContent, { paddingBottom: bottomPadding }]}
            onScroll={(e) => {
              onContentScroll(e.nativeEvent.contentOffset.y);
            }}
            scrollEventThrottle={16}
            initialNumToRender={14}
            maxToRenderPerBatch={14}
            windowSize={5}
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
    opacity: 0.55,
  },
  cancelledText: {
    fontSize: 12.5,
    fontWeight: '600',
    color: LIQUID_COLORS.danger,
  },
  floatingBar: {
    position: 'absolute',
    left: 14,
    right: 14,
    bottom: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    zIndex: 20,
  },
  groupedPill: {
    height: 44,
    borderRadius: 999,
    flexDirection: 'row',
    alignItems: 'center',
    overflow: 'hidden',
    paddingHorizontal: 3,
    shadowColor: '#000000',
    shadowOpacity: 0.14,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 3 },
    elevation: 4,
  },
  groupedBtn: {
    width: 38,
    height: 38,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  groupedSep: {
    width: StyleSheet.hairlineWidth,
    height: 18,
    marginHorizontal: 2,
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
    backgroundColor: LIQUID_COLORS.well,
    alignItems: 'center',
    justifyContent: 'center',
  },
  circleBtnFav: {
    backgroundColor: '#FEF9C3',
  },
  filterRow: {
    gap: 8,
    paddingRight: 10,
    paddingTop: 2,
  },
  filterPill: {
    minHeight: 34,
    justifyContent: 'center',
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: LIQUID_COLORS.well,
  },
  filterPillActive: {
    backgroundColor: LIQUID_COLORS.pillActive,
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
    fontSize: 12.5,
    fontWeight: '500',
    color: LIQUID_COLORS.inkMuted,
  },
  platformPill: {
    alignSelf: 'flex-start',
    paddingHorizontal: 7,
    paddingVertical: 1.5,
    borderRadius: 999,
    marginTop: 2,
  },
  platformPillText: {
    fontSize: 11,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  liveDot: {
    width: 6,
    height: 6,
    borderRadius: 999,
  },
  arrivalRight: {
    alignItems: 'flex-end',
    gap: 3,
  },
  etaTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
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
    color: '#1F7A4C',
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
