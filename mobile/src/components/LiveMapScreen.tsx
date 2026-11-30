import React, { useCallback, useMemo, useRef, useState } from 'react';
import {
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import MapView, { Marker, Polyline, type Region } from 'react-native-maps';
import * as Location from 'expo-location';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Layers, LocateFixed } from 'lucide-react-native';
import {
  ALL_VEHICLE_TYPES,
  CATEGORY_THEMES,
  altitudeMetersToZoom,
  resolveMetroLineVisual,
  resolveRoadmapColor,
  resolveTripLegVisual,
  splitRouteAtVehicle,
  type BoundingBox,
  type LineMapFocus,
  type LineSearchResult,
  type MapStopPin,
  type PlaceSearchResult,
  type RegionPreset,
  type StopSelection,
  type TimetableTarget,
  type TripOption,
  type TripPlannerPoint,
  type VehicleRecord,
  type VehicleType,
} from '@livetracking/shared';
import { useLiveStream, type MobileOverlaysState } from '../hooks/useLiveStream';
import { useUserPreferences } from '../hooks/useUserPreferences';
import {
  LineTimetableSheet,
  NearbyHubSheet,
  PoiDetailSheet,
  TripPlannerSheet,
  type SelectedMobilePoi,
} from './PlannerTimetableSheet';
import { StopArrivalsSheet } from './StopArrivalsSheet';
import { TopSearchHud } from './TopSearchHud';
import { VehicleDetailSheet } from './VehicleDetailSheet';

const INITIAL_REGION: Region = {
  latitude: 45.0703,
  longitude: 7.6869,
  latitudeDelta: 0.08,
  longitudeDelta: 0.08,
};

function regionToBounds(r: Region): BoundingBox {
  const halfLat = Math.max(0.002, r.latitudeDelta / 2);
  const halfLon = Math.max(0.002, r.longitudeDelta / 2);
  return {
    minLat: r.latitude - halfLat,
    maxLat: r.latitude + halfLat,
    minLon: r.longitude - halfLon,
    maxLon: r.longitude + halfLon,
  };
}

function regionToAltitudeM(r: Region): number {
  return Math.max(300, Math.round(r.latitudeDelta * 111_000 * 1.45));
}

export function LiveMapScreen() {
  const insets = useSafeAreaInsets();
  const mapRef = useRef<MapView | null>(null);

  const {
    trackingMode,
    recentSearches,
    isFavorite,
    toggleFavorite,
    pushRecentSearch,
    setTrackingMode,
  } = useUserPreferences();

  const [region, setRegion] = useState<Region>(INITIAL_REGION);
  const [mapType, setMapType] = useState<'standard' | 'hybrid'>('standard');
  const [enabledTypes, setEnabledTypes] = useState<Set<VehicleType>>(
    () => new Set(ALL_VEHICLE_TYPES),
  );
  const [overlays, setOverlays] = useState<MobileOverlaysState>({
    airports: true,
    parking: false,
    fuel: false,
    micromobility: false,
    webcams: false,
    ev: false,
    air: false,
    traffic: false,
    locker: false,
    alerts: false,
    essentials: false,
  });

  // Active drawer / bottom sheet state (only one major sheet active at a time for crisp mobile UX)
  const [selectedVehicleId, setSelectedVehicleId] = useState<string | null>(null);
  const [isolateVehicle, setIsolateVehicle] = useState(false);
  const [selectedStop, setSelectedStop] = useState<StopSelection | null>(null);
  const [selectedPoi, setSelectedPoi] = useState<SelectedMobilePoi | null>(null);
  const [nearbyOpen, setNearbyOpen] = useState(false);

  // Trip Planner + Timetable
  const [tripOpen, setTripOpen] = useState(false);
  const [tripFrom, setTripFrom] = useState<TripPlannerPoint | null>(null);
  const [tripTo, setTripTo] = useState<TripPlannerPoint | null>(null);
  const [activeTripOption, setActiveTripOption] = useState<TripOption | null>(null);

  const [timetableOpen, setTimetableOpen] = useState(false);
  const [timetableTarget, setTimetableTarget] = useState<TimetableTarget | null>(null);
  const [lineFocus, setLineFocus] = useState<LineMapFocus | null>(null);

  const bounds = useMemo(() => regionToBounds(region), [region]);
  const altitudeM = useMemo(() => regionToAltitudeM(region), [region]);
  const zoom = useMemo(
    () => altitudeMetersToZoom(altitudeM, region.latitude),
    [altitudeM, region.latitude],
  );

  const {
    vehicles,
    selectedVehicle,
    selectedRoute,
    routeLoading,
    stops,
    airports,
    parkings,
    fuelStations,
    micromobility,
    webcams,
    everyday,
    connected,
    reconnecting,
  } = useLiveStream({
    bounds,
    altitudeM,
    zoom,
    enabledTypes,
    trackingMode,
    selectedVehicleId,
    lineFocus,
    isolateSelectedVehicle: isolateVehicle,
    overlays,
  });

  const clearSheets = useCallback(() => {
    setSelectedVehicleId(null);
    setIsolateVehicle(false);
    setSelectedStop(null);
    setSelectedPoi(null);
    setNearbyOpen(false);
    setTripOpen(false);
    setTimetableOpen(false);
  }, []);

  const animateTo = useCallback((lat: number, lon: number, delta = 0.035) => {
    mapRef.current?.animateToRegion(
      {
        latitude: lat,
        longitude: lon,
        latitudeDelta: delta,
        longitudeDelta: delta,
      },
      450,
    );
  }, []);

  const handleLocateMe = useCallback(async (): Promise<TripPlannerPoint | null> => {
    try {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== 'granted') return null;
      const pos = await Location.getCurrentPositionAsync({
        accuracy: Location.Accuracy.Balanced,
      });
      animateTo(pos.coords.latitude, pos.coords.longitude, 0.025);
      return {
        lat: pos.coords.latitude,
        lon: pos.coords.longitude,
        name: 'La mia posizione GPS',
      };
    } catch {
      return null;
    }
  }, [animateTo]);

  const splitActiveShape = useMemo(() => {
    if (!selectedVehicle || !selectedRoute?.shape || selectedRoute.shape.length < 2) {
      return null;
    }
    return splitRouteAtVehicle(
      selectedRoute.shape,
      selectedVehicle.lat,
      selectedVehicle.lon,
    );
  }, [selectedRoute?.shape, selectedVehicle]);

  const activeRouteColor = useMemo(() => {
    if (!selectedVehicle) return '#007AFF';
    return resolveRoadmapColor({
      line: selectedVehicle.meta?.routeId || selectedVehicle.callsign,
      callsign: selectedVehicle.callsign,
      vehicleType: selectedVehicle.type,
      operator: selectedVehicle.meta?.operator,
      source: selectedVehicle.meta?.source,
      city: selectedVehicle.meta?.city,
      lat: selectedVehicle.lat,
      lon: selectedVehicle.lon,
    }).hex;
  }, [selectedVehicle]);

  const showStopsOnMap = zoom >= 12.6;

  return (
    <View style={styles.root}>
      <MapView
        ref={mapRef}
        style={StyleSheet.absoluteFill}
        initialRegion={INITIAL_REGION}
        mapType={mapType}
        showsUserLocation
        showsMyLocationButton={false}
        showsCompass={false}
        onRegionChangeComplete={(r) => setRegion(r)}
        onPress={() => {
          // Tapping empty map closes active detail drawer cleanly
          if (selectedVehicleId || selectedStop || selectedPoi || nearbyOpen) {
            clearSheets();
          }
        }}
      >
        {/* Active vehicle route polyline (passed muted + remaining colored) */}
        {splitActiveShape && splitActiveShape.passed.length > 1 && (
          <Polyline
            coordinates={splitActiveShape.passed.map(([lat, lon]) => ({
              latitude: lat,
              longitude: lon,
            }))}
            strokeColor="rgba(100,116,139,0.55)"
            strokeWidth={4}
            lineDashPattern={[6, 4]}
          />
        )}
        {splitActiveShape && splitActiveShape.remaining.length > 1 && (
          <Polyline
            coordinates={splitActiveShape.remaining.map(([lat, lon]) => ({
              latitude: lat,
              longitude: lon,
            }))}
            strokeColor={activeRouteColor}
            strokeWidth={5}
          />
        )}

        {/* Focused line shapes from Timetable */}
        {lineFocus?.shapes.map((sh, i) => (
          <Polyline
            key={`focus-${sh.line}-${i}`}
            coordinates={sh.shape.map(([lat, lon]) => ({
              latitude: lat,
              longitude: lon,
            }))}
            strokeColor={
              resolveRoadmapColor({
                line: sh.line,
                vehicleType: sh.vehicleType,
                operator: sh.operator,
                feedId: sh.feedId,
              }).hex
            }
            strokeWidth={4}
          />
        ))}

        {/* Active Planned Trip Route Legs */}
        {activeTripOption?.legs.map((leg, idx) => {
          if (!leg.shape || leg.shape.length < 2) return null;
          const vis = resolveTripLegVisual(leg);
          return (
            <Polyline
              key={`trip-leg-${idx}`}
              coordinates={leg.shape.map(([lat, lon]) => ({
                latitude: lat,
                longitude: lon,
              }))}
              strokeColor={leg.mode === 'walk' ? '#475569' : vis.lineBg || '#007AFF'}
              strokeWidth={leg.mode === 'walk' ? 3 : 5}
              lineDashPattern={leg.mode === 'walk' ? [4, 4] : undefined}
            />
          );
        })}

        {/* Transit Stops */}
        {showStopsOnMap &&
          stops.map((s) => (
            <Marker
              key={`stop-${s.feedId}-${s.stopId}`}
              coordinate={{ latitude: s.lat, longitude: s.lon }}
              anchor={{ x: 0.5, y: 0.5 }}
              tracksViewChanges={false}
              onPress={(e) => {
                e.stopPropagation();
                clearSheets();
                setSelectedStop({
                  stopId: s.stopId,
                  stopName: s.stopName,
                  stopCode: s.stopCode,
                  feedId: s.feedId,
                  lat: s.lat,
                  lon: s.lon,
                });
              }}
            >
              <View style={styles.stopMarkerDot} />
            </Marker>
          ))}

        {/* Airports */}
        {airports.map((a) => (
          <Marker
            key={`ap-${a.icao}-${a.iata}`}
            coordinate={{ latitude: a.lat, longitude: a.lon }}
            tracksViewChanges={false}
            onPress={(e) => {
              e.stopPropagation();
              clearSheets();
              setSelectedPoi({ kind: 'airport', item: a });
            }}
          >
            <View style={[styles.poiBadge, { backgroundColor: '#E11D48' }]}>
              <Text style={styles.poiBadgeText}>{a.iata || a.icao}</Text>
            </View>
          </Marker>
        ))}

        {/* Parkings / Fuel / Micromobility / Webcams / Everyday POIs */}
        {parkings.map((p) => (
          <Marker
            key={`pk-${p.id}`}
            coordinate={{ latitude: p.lat, longitude: p.lon }}
            tracksViewChanges={false}
            onPress={(e) => {
              e.stopPropagation();
              clearSheets();
              setSelectedPoi({ kind: 'parking', item: p });
            }}
          >
            <View style={[styles.poiBadge, { backgroundColor: '#0284C7' }]}>
              <Text style={styles.poiBadgeText}>
                P {p.freeSpots != null ? p.freeSpots : ''}
              </Text>
            </View>
          </Marker>
        ))}

        {fuelStations.map((f) => (
          <Marker
            key={`fuel-${f.id}`}
            coordinate={{ latitude: f.lat, longitude: f.lon }}
            tracksViewChanges={false}
            onPress={(e) => {
              e.stopPropagation();
              clearSheets();
              setSelectedPoi({ kind: 'fuel', item: f });
            }}
          >
            <View style={[styles.poiBadge, { backgroundColor: '#EA580C' }]}>
              <Text style={styles.poiBadgeText}>
                {f.prices[0] ? `${f.prices[0].price.toFixed(2)}` : 'Fuel'}
              </Text>
            </View>
          </Marker>
        ))}

        {micromobility.map((m) => (
          <Marker
            key={`micro-${m.id}`}
            coordinate={{ latitude: m.lat, longitude: m.lon }}
            tracksViewChanges={false}
            onPress={(e) => {
              e.stopPropagation();
              clearSheets();
              setSelectedPoi({ kind: 'micromobility', item: m });
            }}
          >
            <View style={[styles.poiBadge, { backgroundColor: '#16A34A' }]}>
              <Text style={styles.poiBadgeText}>{m.operator.slice(0, 4)}</Text>
            </View>
          </Marker>
        ))}

        {webcams.map((w) => (
          <Marker
            key={`cam-${w.id}`}
            coordinate={{ latitude: w.lat, longitude: w.lon }}
            tracksViewChanges={false}
            onPress={(e) => {
              e.stopPropagation();
              clearSheets();
              setSelectedPoi({ kind: 'webcam', item: w });
            }}
          >
            <View style={[styles.poiBadge, { backgroundColor: '#0369A1' }]}>
              <Text style={styles.poiBadgeText}>CAM</Text>
            </View>
          </Marker>
        ))}

        {(everyday?.items ?? []).map((ev) => (
          <Marker
            key={`ev-${ev.id}`}
            coordinate={{ latitude: ev.lat, longitude: ev.lon }}
            tracksViewChanges={false}
            onPress={(e) => {
              e.stopPropagation();
              clearSheets();
              setSelectedPoi({ kind: 'everyday', item: ev });
            }}
          >
            <View style={[styles.poiBadge, { backgroundColor: '#7C3AED' }]}>
              <Text style={styles.poiBadgeText}>{ev.category.slice(0, 3).toUpperCase()}</Text>
            </View>
          </Marker>
        ))}

        {/* Live Vehicles */}
        {vehicles.map((v) => {
          const isSelected = selectedVehicleId === v.id;
          const line = v.meta?.routeId || v.callsign || '';
          const metro = resolveMetroLineVisual({
            line,
            vehicleType: v.type,
            operator: v.meta?.operator,
            source: v.meta?.source,
            city: v.meta?.city,
            lat: v.lat,
            lon: v.lon,
          });
          const theme = CATEGORY_THEMES[v.type] ?? CATEGORY_THEMES.bus;
          const bg = metro?.hex ?? theme.hex;
          const fg = metro?.fgHex ?? '#FFFFFF';
          const shortLabel =
            metro?.code ??
            (line.length > 6 ? line.slice(0, 5) : line || theme.label.slice(0, 3));

          return (
            <Marker
              key={v.id}
              coordinate={{ latitude: v.lat, longitude: v.lon }}
              anchor={{ x: 0.5, y: 0.5 }}
              tracksViewChanges={isSelected}
              zIndex={isSelected ? 99 : v.type === 'aircraft' ? 50 : 20}
              onPress={(e) => {
                e.stopPropagation();
                clearSheets();
                setSelectedVehicleId(v.id);
              }}
            >
              <View
                style={[
                  styles.vehiclePin,
                  { backgroundColor: bg },
                  isSelected && styles.vehiclePinSelected,
                ]}
              >
                <Text numberOfLines={1} style={[styles.vehiclePinText, { color: fg }]}>
                  {shortLabel}
                </Text>
              </View>
            </Marker>
          );
        })}
      </MapView>

      {/* Top Search + Category Filter HUD */}
      <TopSearchHud
        topInset={insets.top}
        viewportCenter={{ lat: region.latitude, lon: region.longitude }}
        enabledTypes={enabledTypes}
        onToggleType={(t) => {
          setEnabledTypes((prev) => {
            const next = new Set(prev);
            if (next.has(t)) next.delete(t);
            else next.add(t);
            return next;
          });
        }}
        overlays={overlays}
        onToggleOverlay={(key) => {
          setOverlays((prev) => ({ ...prev, [key]: !prev[key] }));
        }}
        trackingMode={trackingMode}
        onChangeTrackingMode={setTrackingMode}
        connected={connected}
        reconnecting={reconnecting}
        totalInViewport={vehicles.length}
        recentSearches={recentSearches}
        onSelectRegion={(r: RegionPreset) => {
          const delta = Math.max(0.02, Math.min(18, r.altitude / 150_000));
          animateTo(r.lat, r.lon, delta);
        }}
        onSelectVehicleResult={(v: VehicleRecord) => {
          clearSheets();
          setSelectedVehicleId(v.id);
          animateTo(v.lat, v.lon, 0.025);
        }}
        onSelectStopResult={(s: MapStopPin) => {
          clearSheets();
          setSelectedStop({
            stopId: s.stopId,
            stopName: s.stopName,
            stopCode: s.stopCode,
            feedId: s.feedId,
            lat: s.lat,
            lon: s.lon,
          });
          animateTo(s.lat, s.lon, 0.015);
        }}
        onSelectLineResult={(l: LineSearchResult) => {
          clearSheets();
          setTimetableTarget({
            feedId: l.feedId,
            line: l.line,
            label: l.longName,
            lat: l.center?.lat ?? region.latitude,
            lon: l.center?.lon ?? region.longitude,
          });
          setTimetableOpen(true);
          if (l.center) animateTo(l.center.lat, l.center.lon, 0.045);
        }}
        onSelectPlaceResult={(p: PlaceSearchResult) => {
          pushRecentSearch(p);
          clearSheets();
          setSelectedPoi({ kind: 'place', item: p });
          animateTo(p.lat, p.lon, 0.025);
        }}
        onOpenTripPlanner={() => {
          clearSheets();
          if (!tripFrom) {
            setTripFrom({
              lat: region.latitude,
              lon: region.longitude,
              name: 'Centro mappa',
            });
          }
          setTripOpen(true);
        }}
        onOpenTimetable={() => {
          clearSheets();
          setTimetableTarget(null);
          setTimetableOpen(true);
        }}
        onOpenNearby={() => {
          clearSheets();
          setNearbyOpen(true);
        }}
      />

      {/* Compact Right Floating Map Controls */}
      <View
        style={[
          styles.mapControls,
          { bottom: Math.max(24, insets.bottom + 18) },
        ]}
      >
        <Pressable
          onPress={() =>
            setMapType((prev) => (prev === 'standard' ? 'hybrid' : 'standard'))
          }
          style={styles.fabBtn}
          accessibilityLabel="Cambia stile mappa"
        >
          <Layers size={18} color="#0F172A" />
        </Pressable>
        <Pressable
          onPress={() => void handleLocateMe()}
          style={styles.fabBtn}
          accessibilityLabel="La mia posizione"
        >
          <LocateFixed size={18} color="#007AFF" />
        </Pressable>
      </View>

      {/* Bottom Sheets (each draggable from grabber + full pinned header!) */}
      <VehicleDetailSheet
        vehicle={selectedVehicle}
        route={selectedRoute}
        routeLoading={routeLoading}
        isFavorite={selectedVehicle ? isFavorite(`veh:${selectedVehicle.id}`) : false}
        isIsolated={isolateVehicle}
        onToggleFavorite={() => {
          if (!selectedVehicle) return;
          toggleFavorite({
            id: `veh:${selectedVehicle.id}`,
            kind: 'vehicle',
            title: selectedVehicle.meta?.routeId || selectedVehicle.callsign,
            subtitle: selectedVehicle.meta?.destination,
            lat: selectedVehicle.lat,
            lon: selectedVehicle.lon,
            vehicleId: selectedVehicle.id,
            vehicleType: selectedVehicle.type,
            line: selectedVehicle.meta?.routeId,
          });
        }}
        onToggleIsolate={() => setIsolateVehicle((prev) => !prev)}
        onCenterVehicle={(v) => animateTo(v.lat, v.lon, 0.02)}
        onSelectStop={(stop) => {
          clearSheets();
          setSelectedStop(stop);
          if (stop.lat && stop.lon) animateTo(stop.lat, stop.lon, 0.015);
        }}
        onOpenTimetable={(t) => {
          clearSheets();
          setTimetableTarget(t);
          setTimetableOpen(true);
        }}
        onClose={() => {
          setSelectedVehicleId(null);
          setIsolateVehicle(false);
        }}
      />

      <StopArrivalsSheet
        selection={selectedStop}
        isFavorite={selectedStop ? isFavorite(`stop:${selectedStop.stopId}`) : false}
        onToggleFavorite={() => {
          if (!selectedStop) return;
          toggleFavorite({
            id: `stop:${selectedStop.stopId}`,
            kind: 'stop',
            title: selectedStop.stopName,
            subtitle: selectedStop.stopCode ? `#${selectedStop.stopCode}` : undefined,
            lat: selectedStop.lat ?? region.latitude,
            lon: selectedStop.lon ?? region.longitude,
            feedId: selectedStop.feedId,
            stopId: selectedStop.stopId,
            stopCode: selectedStop.stopCode,
          });
        }}
        onNavigateToStop={(stop) => {
          clearSheets();
          if (!tripFrom) {
            setTripFrom({
              lat: region.latitude,
              lon: region.longitude,
              name: 'Centro mappa',
            });
          }
          setTripTo({
            lat: stop.lat ?? region.latitude,
            lon: stop.lon ?? region.longitude,
            name: stop.stopName,
            stopId: stop.stopId,
            feedId: stop.feedId,
          });
          setTripOpen(true);
        }}
        onOpenTimetable={(t) => {
          clearSheets();
          setTimetableTarget(t);
          setTimetableOpen(true);
        }}
        onSelectVehicleById={(id) => {
          clearSheets();
          setSelectedVehicleId(id);
        }}
        onClose={() => setSelectedStop(null)}
      />

      <TripPlannerSheet
        visible={tripOpen}
        from={tripFrom}
        to={tripTo}
        viewportCenter={{ lat: region.latitude, lon: region.longitude }}
        onChangeFrom={setTripFrom}
        onChangeTo={setTripTo}
        onSelectedOptionChange={setActiveTripOption}
        onRequestCurrentLocation={handleLocateMe}
        onSelectVehicleById={(id) => {
          clearSheets();
          setSelectedVehicleId(id);
        }}
        onClose={() => {
          setTripOpen(false);
          setActiveTripOption(null);
        }}
      />

      <LineTimetableSheet
        visible={timetableOpen}
        target={timetableTarget}
        viewportCenter={{ lat: region.latitude, lon: region.longitude }}
        onSelectTarget={setTimetableTarget}
        onLineMapFocusChange={setLineFocus}
        onSelectStop={(stop) => {
          clearSheets();
          setSelectedStop(stop);
          if (stop.lat && stop.lon) animateTo(stop.lat, stop.lon, 0.015);
        }}
        onSelectVehicleById={(id) => {
          clearSheets();
          setSelectedVehicleId(id);
        }}
        onClose={() => {
          setTimetableOpen(false);
          setLineFocus(null);
        }}
      />

      <NearbyHubSheet
        visible={nearbyOpen}
        lat={region.latitude}
        lon={region.longitude}
        onSelectStop={(stop) => {
          clearSheets();
          setSelectedStop(stop);
          if (stop.lat && stop.lon) animateTo(stop.lat, stop.lon, 0.015);
        }}
        onSelectParking={(p) => {
          clearSheets();
          setSelectedPoi({ kind: 'parking', item: p });
          animateTo(p.lat, p.lon, 0.018);
        }}
        onSelectFuel={(f) => {
          clearSheets();
          setSelectedPoi({ kind: 'fuel', item: f });
          animateTo(f.lat, f.lon, 0.018);
        }}
        onSelectMicromobility={(m) => {
          clearSheets();
          setSelectedPoi({ kind: 'micromobility', item: m });
          animateTo(m.lat, m.lon, 0.015);
        }}
        onSelectAirport={(a) => {
          clearSheets();
          setSelectedPoi({ kind: 'airport', item: a });
          animateTo(a.lat, a.lon, 0.08);
        }}
        onClose={() => setNearbyOpen(false)}
      />

      <PoiDetailSheet
        poi={selectedPoi}
        onNavigateHere={(pt) => {
          clearSheets();
          if (!tripFrom) {
            setTripFrom({
              lat: region.latitude,
              lon: region.longitude,
              name: 'Centro mappa',
            });
          }
          setTripTo(pt);
          setTripOpen(true);
        }}
        onSelectVehicleById={(id) => {
          clearSheets();
          setSelectedVehicleId(id);
        }}
        onClose={() => setSelectedPoi(null)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#E2E8F0',
  },
  stopMarkerDot: {
    width: 10,
    height: 10,
    borderRadius: 999,
    backgroundColor: '#FFFFFF',
    borderWidth: 2.5,
    borderColor: '#007AFF',
  },
  vehiclePin: {
    minWidth: 26,
    paddingHorizontal: 6,
    paddingVertical: 3,
    borderRadius: 8,
    borderWidth: 1.5,
    borderColor: '#FFFFFF',
    shadowColor: '#000',
    shadowOpacity: 0.25,
    shadowRadius: 3,
    shadowOffset: { width: 0, height: 1 },
    elevation: Platform.OS === 'android' ? 4 : 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  vehiclePinSelected: {
    transform: [{ scale: 1.2 }],
    borderColor: '#0F172A',
    borderWidth: 2,
  },
  vehiclePinText: {
    fontSize: 10.5,
    fontWeight: '800',
    letterSpacing: -0.2,
  },
  poiBadge: {
    paddingHorizontal: 6,
    paddingVertical: 3,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#FFFFFF',
  },
  poiBadgeText: {
    fontSize: 10,
    fontWeight: '800',
    color: '#FFFFFF',
  },
  mapControls: {
    position: 'absolute',
    right: 12,
    gap: 8,
    zIndex: 20,
  },
  fabBtn: {
    width: 42,
    height: 42,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.96)',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(15,23,42,0.14)',
    shadowColor: '#0F172A',
    shadowOpacity: 0.16,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
    elevation: 5,
  },
});
