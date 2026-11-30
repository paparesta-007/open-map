import React, { useMemo } from 'react';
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
  Bus,
  Clock,
  Crosshair,
  Heart,
  Plane,
  Ship,
  TrainFront,
  X,
} from 'lucide-react-native';
import {
  CATEGORY_THEMES,
  formatClockTime,
  formatCompactMinutes,
  resolveOperatorLogo,
  type StopSelection,
  type TimetableTarget,
  type VehicleRecord,
  type VehicleRouteDetails,
} from '@livetracking/shared';
import { API_HTTP_BASE } from '../api';
import {
  CompactDelayBadge,
  CompactLineBadge,
  CompactOperatorBadge,
} from './CompactBadges';
import { DraggableBottomSheet } from './DraggableBottomSheet';

interface VehicleDetailSheetProps {
  vehicle: VehicleRecord | null;
  route: VehicleRouteDetails | null;
  routeLoading: boolean;
  isFavorite: boolean;
  isIsolated: boolean;
  onToggleFavorite: () => void;
  onToggleIsolate: () => void;
  onCenterVehicle: (v: VehicleRecord) => void;
  onSelectStop: (stop: StopSelection) => void;
  onOpenTimetable: (target: TimetableTarget) => void;
  onClose: () => void;
}

export function VehicleDetailSheet({
  vehicle,
  route,
  routeLoading,
  isFavorite,
  isIsolated,
  onToggleFavorite,
  onToggleIsolate,
  onCenterVehicle,
  onSelectStop,
  onOpenTimetable,
  onClose,
}: VehicleDetailSheetProps) {
  const theme = vehicle
    ? CATEGORY_THEMES[vehicle.type] ?? CATEGORY_THEMES.bus
    : CATEGORY_THEMES.bus;
  const stops = route?.allStops ?? [];

  const nextStop = useMemo(() => {
    return route?.nextStop ?? stops.find((s) => s.isNext) ?? null;
  }, [route?.nextStop, stops]);

  if (!vehicle) return null;

  const lineLabel = vehicle.meta?.routeId || route?.routeShortName || vehicle.callsign;
  const opLogo = resolveOperatorLogo({
    operator: vehicle.meta?.operator,
    callsign: vehicle.callsign,
    line: lineLabel,
    source: vehicle.meta?.source,
    vehicleType: vehicle.type,
  });

  const headerPhotoUrl =
    route?.flightInfo?.photoThumbUrl ||
    route?.flightInfo?.photoUrl ||
    route?.shipInfo?.photoThumbUrl ||
    route?.shipInfo?.photoUrl ||
    (opLogo?.iconUrl ? `${API_HTTP_BASE}${opLogo.iconUrl}` : null);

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

  // Grabber + ENTIRE Pinned Header (badge, operator/aircraft photo, line name, compact chip strip)
  // are draggable smoothly! Inner action buttons still respond to taps normally.
  const headerNode = (
    <View style={styles.headerContainer}>
      <View style={styles.headerTopRow}>
        <View style={styles.headerIdentity}>
          <CompactLineBadge
            line={lineLabel}
            callsign={vehicle.callsign}
            vehicleType={vehicle.type}
            operator={vehicle.meta?.operator}
            city={vehicle.meta?.city}
            source={vehicle.meta?.source}
            lat={vehicle.lat}
            lon={vehicle.lon}
          />
          {headerPhotoUrl ? (
            <Image
              source={{ uri: headerPhotoUrl }}
              style={styles.headerThumb}
              resizeMode="cover"
            />
          ) : (
            <View style={[styles.typeAvatar, { backgroundColor: `${theme.hex}18` }]}>
              {vehicle.type === 'aircraft' ? (
                <Plane size={15} color={theme.hex} />
              ) : vehicle.type === 'ship' ? (
                <Ship size={15} color={theme.hex} />
              ) : vehicle.type === 'train' || vehicle.type === 'metro' ? (
                <TrainFront size={15} color={theme.hex} />
              ) : (
                <Bus size={15} color={theme.hex} />
              )}
            </View>
          )}
          <View style={styles.headerTextWrap}>
            <Text numberOfLines={1} style={styles.headerTitle}>
              {headerTitle}
            </Text>
            <View style={styles.headerSubRow}>
              <CompactOperatorBadge
                operator={vehicle.meta?.operator || route?.flightInfo?.airline || route?.shipInfo?.operator}
                callsign={vehicle.callsign}
                line={lineLabel}
                source={vehicle.meta?.source}
                vehicleType={vehicle.type}
              />
              {vehicle.meta?.city ? (
                <Text numberOfLines={1} style={styles.headerMeta}>
                  {vehicle.meta.city}
                </Text>
              ) : null}
            </View>
          </View>
        </View>

        <View style={styles.headerActions}>
          <Pressable
            onPress={onToggleFavorite}
            style={[styles.iconCircle, isFavorite && styles.iconCircleFav]}
            hitSlop={6}
          >
            <Heart
              size={14}
              color={isFavorite ? '#E11D48' : '#64748B'}
              fill={isFavorite ? '#E11D48' : 'transparent'}
            />
          </Pressable>
          <Pressable
            onPress={() => onCenterVehicle(vehicle)}
            style={styles.iconCircle}
            hitSlop={6}
          >
            <Crosshair size={14} color="#007AFF" />
          </Pressable>
          <Pressable onPress={onClose} style={styles.iconCircle} hitSlop={6}>
            <X size={15} color="#475569" />
          </Pressable>
        </View>
      </View>

      {/* Compact inline status + quick actions inside pinned header */}
      <View style={styles.headerChipBar}>
        <CompactDelayBadge
          delaySec={route?.delaySec}
          isCancelled={route?.isCancelled}
          isScheduled={vehicle.meta?.isScheduled}
        />
        <Text style={styles.speedInline}>{Math.round(vehicle.speed)} km/h</Text>
        {nextStop ? (
          <Text numberOfLines={1} style={styles.nextInline}>
            Pross: {nextStop.name}{' '}
            {formatCompactMinutes(nextStop.realTimeMs ?? nextStop.arrivalTimeMs ?? nextStop.scheduledTimeMs) ?? ''}
          </Text>
        ) : null}
        <View style={{ flex: 1 }} />
        <Pressable
          onPress={onToggleIsolate}
          style={[styles.miniPillBtn, isIsolated && styles.miniPillBtnActive]}
        >
          <Text
            style={[
              styles.miniPillBtnText,
              isIsolated && styles.miniPillBtnTextActive,
            ]}
          >
            {isIsolated ? 'Mostra tutti' : 'Isola'}
          </Text>
        </Pressable>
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
            <Clock size={11} color="#007AFF" />
            <Text style={styles.miniPillBtnText}>Orari</Text>
          </Pressable>
        )}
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
      {/* Scrollable route + telemetry below header ("sotto route"): scrolls freely without dragging sheet */}
      <ScrollView
        style={styles.bodyScroll}
        contentContainerStyle={styles.bodyContent}
        showsVerticalScrollIndicator
      >
        {/* Compact 4-tile telemetry strip preserving all info */}
        <View style={styles.statsGrid}>
          <View style={styles.statCell}>
            <Text style={styles.statLabel}>Velocità</Text>
            <Text style={styles.statVal}>{Math.round(vehicle.speed)} km/h</Text>
          </View>
          <View style={styles.statCell}>
            <Text style={styles.statLabel}>Rotta</Text>
            <Text style={styles.statVal}>{Math.round(vehicle.heading)}°</Text>
          </View>
          <View style={styles.statCell}>
            <Text style={styles.statLabel}>
              {vehicle.type === 'aircraft' ? 'Quota' : 'Fonte'}
            </Text>
            <Text numberOfLines={1} style={styles.statVal}>
              {vehicle.type === 'aircraft'
                ? `${Math.round(vehicle.altitude)} m`
                : vehicle.meta?.isScheduled
                  ? 'Programmato'
                  : 'Live GPS/RT'}
            </Text>
          </View>
          <View style={styles.statCell}>
            <Text style={styles.statLabel}>
              {vehicle.type === 'aircraft'
                ? 'Modello'
                : vehicle.type === 'ship'
                  ? 'MMSI'
                  : 'Corsa'}
            </Text>
            <Text numberOfLines={1} style={styles.statVal}>
              {vehicle.type === 'aircraft'
                ? route?.flightInfo?.aircraftModel || vehicle.meta?.aircraftType || vehicle.meta?.registration || vehicle.callsign
                : vehicle.type === 'ship'
                  ? vehicle.meta?.mmsi || route?.shipInfo?.mmsi || vehicle.callsign
                  : vehicle.callsign}
            </Text>
          </View>
        </View>

        {/* Flight / Ship / Official Notice box */}
        {(route?.flightInfo || route?.shipInfo || vehicle.meta?.origin || vehicle.meta?.officialNotice) && (
          <View style={styles.metaBox}>
            {(vehicle.meta?.origin || route?.flightInfo?.originAirport) && (
              <Text style={styles.metaLine}>
                <Text style={styles.metaBold}>Tratta: </Text>
                {route?.flightInfo?.originAirport?.iata || vehicle.meta?.origin || '---'} →{' '}
                {route?.flightInfo?.destinationAirport?.iata || vehicle.meta?.destination || '---'}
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

        {/* Stops / Route Timeline */}
        <View style={styles.sectionHead}>
          <Text style={styles.sectionTitle}>Fermate ({stops.length})</Text>
          {routeLoading && <ActivityIndicator size="small" color="#007AFF" />}
        </View>

        {stops.length === 0 && !routeLoading ? (
          <View style={styles.emptyBox}>
            <Text style={styles.emptyText}>
              Telemetria live attiva · Nessuna lista fermate statica disponibile per questa corsa.
            </Text>
          </View>
        ) : (
          stops.map((st, idx) => {
            const passed = Boolean(st.isPassed);
            const isNext = Boolean(st.isNext);
            const effMs = st.realTimeMs ?? st.arrivalTimeMs ?? st.scheduledTimeMs;
            return (
              <Pressable
                key={`${st.id}-${idx}`}
                style={[
                  styles.stopRow,
                  passed && styles.stopRowPassed,
                  isNext && styles.stopRowNext,
                ]}
                onPress={() =>
                  onSelectStop({
                    stopId: st.id,
                    stopName: st.name,
                    stopCode: st.code,
                    lat: st.lat,
                    lon: st.lon,
                    feedId: vehicle.meta?.source,
                  })
                }
              >
                <View style={styles.timelineCol}>
                  <View
                    style={[
                      styles.timelineDot,
                      passed && { backgroundColor: '#CBD5E1' },
                      isNext && { backgroundColor: theme.hex, width: 10, height: 10 },
                    ]}
                  />
                </View>
                <View style={styles.stopInfo}>
                  <Text
                    numberOfLines={1}
                    style={[styles.stopName, passed && styles.stopNamePassed]}
                  >
                    {st.name}
                  </Text>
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
                    {st.code ? <Text style={styles.stopMeta}>#{st.code}</Text> : null}
                    {st.atPlatform ? <Text style={styles.atPlatform}>Al binario</Text> : null}
                  </View>
                </View>
                <View style={styles.stopTimeCol}>
                  <Text style={[styles.stopClock, isNext && { color: '#007AFF' }]}>
                    {formatClockTime(effMs) ?? '--:--'}
                  </Text>
                  {effMs ? (
                    <Text style={styles.stopEta}>{formatCompactMinutes(effMs) ?? ''}</Text>
                  ) : null}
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
  headerContainer: {
    gap: 6,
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
    gap: 8,
  },
  headerThumb: {
    width: 30,
    height: 30,
    borderRadius: 9,
    backgroundColor: '#F1F5F9',
  },
  typeAvatar: {
    width: 28,
    height: 28,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTextWrap: {
    flex: 1,
    minWidth: 0,
  },
  headerTitle: {
    fontSize: 15,
    fontWeight: '800',
    color: '#0F172A',
  },
  headerSubRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 2,
  },
  headerMeta: {
    fontSize: 11.5,
    color: '#64748B',
    fontWeight: '600',
  },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  iconCircle: {
    width: 28,
    height: 28,
    borderRadius: 999,
    backgroundColor: '#F1F5F9',
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconCircleFav: {
    backgroundColor: '#FFE4E6',
  },
  headerChipBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexWrap: 'wrap',
  },
  speedInline: {
    fontSize: 11.5,
    fontWeight: '700',
    color: '#334155',
  },
  nextInline: {
    fontSize: 11.5,
    color: '#475569',
    maxWidth: 130,
  },
  miniPillBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    backgroundColor: '#EFF6FF',
    borderWidth: 1,
    borderColor: '#BFDBFE',
  },
  miniPillBtnActive: {
    backgroundColor: '#007AFF',
    borderColor: '#007AFF',
  },
  miniPillBtnText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#007AFF',
  },
  miniPillBtnTextActive: {
    color: '#FFFFFF',
  },
  bodyScroll: {
    flex: 1,
  },
  bodyContent: {
    paddingHorizontal: 14,
    paddingTop: 10,
    paddingBottom: 28,
    gap: 8,
  },
  statsGrid: {
    flexDirection: 'row',
    gap: 6,
  },
  statCell: {
    flex: 1,
    backgroundColor: '#F8FAFC',
    borderRadius: 12,
    paddingHorizontal: 8,
    paddingVertical: 6,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: '#E2E8F0',
  },
  statLabel: {
    fontSize: 10,
    fontWeight: '700',
    color: '#64748B',
    textTransform: 'uppercase',
  },
  statVal: {
    fontSize: 12,
    fontWeight: '800',
    color: '#0F172A',
    marginTop: 1,
  },
  metaBox: {
    backgroundColor: '#F8FAFC',
    borderRadius: 12,
    padding: 9,
    gap: 3,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: '#E2E8F0',
  },
  metaLine: {
    fontSize: 11.5,
    color: '#334155',
  },
  metaBold: {
    fontWeight: '700',
    color: '#0F172A',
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
    marginTop: 4,
  },
  sectionTitle: {
    fontSize: 12,
    fontWeight: '800',
    color: '#475569',
    textTransform: 'uppercase',
  },
  emptyBox: {
    padding: 12,
    borderRadius: 12,
    backgroundColor: '#F8FAFC',
  },
  emptyText: {
    fontSize: 12,
    color: '#64748B',
  },
  stopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 7,
    paddingHorizontal: 8,
    borderRadius: 10,
    gap: 8,
  },
  stopRowPassed: {
    opacity: 0.52,
  },
  stopRowNext: {
    backgroundColor: '#EFF6FF',
  },
  timelineCol: {
    width: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  timelineDot: {
    width: 8,
    height: 8,
    borderRadius: 999,
    backgroundColor: '#64748B',
  },
  stopInfo: {
    flex: 1,
    minWidth: 0,
  },
  stopName: {
    fontSize: 13,
    fontWeight: '700',
    color: '#0F172A',
  },
  stopNamePassed: {
    fontWeight: '600',
  },
  stopSubRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 1,
  },
  platformTag: {
    fontSize: 10,
    fontWeight: '800',
    color: '#475569',
    backgroundColor: '#F1F5F9',
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 4,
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
    fontSize: 11,
    color: '#64748B',
  },
  stopTimeCol: {
    alignItems: 'flex-end',
  },
  stopClock: {
    fontSize: 12.5,
    fontWeight: '800',
    color: '#0F172A',
  },
  stopEta: {
    fontSize: 10.5,
    fontWeight: '700',
    color: '#16A34A',
  },
});
