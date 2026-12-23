import React, { useCallback, useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import * as Location from 'expo-location';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { LocateFixed, X } from 'lucide-react-native';
import {
  ALL_VEHICLE_TYPES,
  CATEGORY_THEMES,
  resolveMetroLineVisual,
  resolveOperatorLogo,
  resolveRoadmapColor,
  resolveTripLegVisual,
  splitRouteAtVehicle,
  type BoundingBox,
  type FavoriteItem,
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
import { apiClient } from '../api';
import { useLiveStream, type MobileOverlaysState } from '../hooks/useLiveStream';
import { useUserPreferences } from '../hooks/useUserPreferences';
import {
  MapLibreWebView,
  type MapLibreHandle,
  type MapLibreRegionEvent,
  type MapPolylineData,
  type MapSelectedPlaceData,
  type MapVehiclePinData,
  type MobileMapStyle,
} from './MapLibreWebView';
import {
  LineTimetableSheet,
  NearbyHubSheet,
  PoiDetailSheet,
  TripPlannerSheet,
  type SelectedMobilePoi,
} from './PlannerTimetableSheet';
import {
  StopArrivalsSheet,
  type ScheduledTripSelection,
} from './StopArrivalsSheet';
import { TopSearchHud } from './TopSearchHud';
import { BottomTabBar, type MobileNavTab } from './BottomTabBar';
import { VehicleDetailSheet } from './VehicleDetailSheet';
import { LIQUID_COLORS, liquidStyles } from '../theme/liquidGlass';

const INITIAL_CENTER = { lat: 45.0703, lon: 7.6869 };
const INITIAL_ZOOM = 12.6;
const INITIAL_BOUNDS: BoundingBox = {
  minLat: 45.03,
  maxLat: 45.11,
  minLon: 7.64,
  maxLon: 7.73,
};

function deltaToZoom(delta: number): number {
  return Math.max(3, Math.min(18, Math.log2(360 / Math.max(0.002, delta))));
}

function zoomAndLatToAltitudeM(zoom: number, lat: number): number {
  const latDelta = 360 / Math.pow(2, Math.max(2, zoom));
  const cosLat = Math.max(0.25, Math.cos((lat * Math.PI) / 180));
  return Math.max(300, Math.round(latDelta * 111_000 * 1.45 * cosLat));
}

const EMPTY_STOPS: MapStopPin[] = [];

export function LiveMapScreen() {
  const insets = useSafeAreaInsets();
  const mapRef = useRef<MapLibreHandle | null>(null);

  const {
    favorites,
    homePlace,
    workPlace,
    recentTrips,
    reminders,
    trackingMode,
    recentSearches,
    isFavorite,
    toggleFavorite,
    setHomePlace,
    setWorkPlace,
    pushRecentSearch,
    pushRecentTrip,
    toggleReminder,
    setTrackingMode,
  } = useUserPreferences();

  const [viewport, setViewport] = useState<MapLibreRegionEvent>({
    center: INITIAL_CENTER,
    bounds: INITIAL_BOUNDS,
    zoom: INITIAL_ZOOM,
  });
  const [mapStyle, setMapStyle] = useState<MobileMapStyle>('normal');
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

  const [activeTab, setActiveTab] = useState<MobileNavTab>('map');
  const [selectedVehicleId, setSelectedVehicleId] = useState<string | null>(null);
  const [selectedTripFallback, setSelectedTripFallback] =
    useState<ScheduledTripSelection | null>(null);
  const [selectedStop, setSelectedStop] = useState<StopSelection | null>(null);
  const [sourceStop, setSourceStop] = useState<StopSelection | null>(null);
  const [selectedPoi, setSelectedPoi] = useState<SelectedMobilePoi | null>(null);

  const [tripFrom, setTripFrom] = useState<TripPlannerPoint | null>(null);
  const [tripTo, setTripTo] = useState<TripPlannerPoint | null>(null);
  const [activeTripOption, setActiveTripOption] = useState<TripOption | null>(null);
  const [mapPickTarget, setMapPickTarget] = useState<'from' | 'to' | null>(null);

  const [timetableTarget, setTimetableTarget] = useState<TimetableTarget | null>(null);
  const [lineFocus, setLineFocus] = useState<LineMapFocus | null>(null);

  type CachedPinMeta = {
    metaKey: string;
    label: string;
    bg: string;
    fg: string;
    isPriority: boolean;
    operatorKey?: string;
    operatorShort?: string;
    ringColor?: string;
  };
  const vehicleMetaCacheRef = useRef<Map<string, CachedPinMeta>>(new Map());

  const altitudeM = useMemo(
    () => zoomAndLatToAltitudeM(viewport.zoom, viewport.center.lat),
    [viewport.zoom, viewport.center.lat],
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
    bounds: viewport.bounds,
    altitudeM,
    zoom: viewport.zoom,
    enabledTypes,
    trackingMode,
    selectedVehicleId,
    selectedTripFallback,
    lineFocus,
    isolateSelectedVehicle: false,
    overlays,
  });

  const clearSheets = useCallback(() => {
    setSelectedVehicleId(null);
    setSelectedTripFallback(null);
    setSelectedStop(null);
    setSourceStop(null);
    setSelectedPoi(null);
  }, []);

  const openTab = useCallback(
    (tab: MobileNavTab) => {
      if (tab === 'routes' && !tripFrom) {
        setTripFrom({
          lat: viewport.center.lat,
          lon: viewport.center.lon,
          name: 'Centro mappa',
        });
      }
      if (tab !== 'map') {
        clearSheets();
      }
      setActiveTab(tab);
    },
    [clearSheets, tripFrom, viewport.center.lat, viewport.center.lon],
  );

  const animateTo = useCallback((lat: number, lon: number, delta = 0.035) => {
    mapRef.current?.flyTo(lat, lon, deltaToZoom(delta));
  }, []);

  const handleLocateMe = useCallback(async (): Promise<TripPlannerPoint | null> => {
    try {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== 'granted') return null;
      const pos = await Location.getCurrentPositionAsync({
        accuracy: Location.Accuracy.Balanced,
      });
      mapRef.current?.setUserLocation(pos.coords.latitude, pos.coords.longitude);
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

  const vehiclePins = useMemo<MapVehiclePinData[]>(() => {
    const cache = vehicleMetaCacheRef.current;
    return vehicles.map((v) => {
      const line = v.meta?.routeId || v.callsign || '';
      const metaKey = `${v.type}|${line}|${v.meta?.operator || ''}|${v.meta?.source || ''}|${v.meta?.city || ''}`;
      let cached = cache.get(v.id);
      if (!cached || cached.metaKey !== metaKey) {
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
        const roadColor = resolveRoadmapColor({
          line,
          callsign: v.callsign,
          vehicleType: v.type,
          operator: v.meta?.operator,
          source: v.meta?.source,
          city: v.meta?.city,
          lat: v.lat,
          lon: v.lon,
        });
        const opLogo = resolveOperatorLogo({
          vehicleType: v.type,
          operator: v.meta?.operator,
          callsign: v.callsign,
          line,
          source: v.meta?.source,
        });
        const isOperatorMedallion = Boolean(
          opLogo && (v.type === 'train' || opLogo.key === 'flixbus' || opLogo.isRailOrCoach),
        );
        const bg = metro?.hex ?? roadColor.hex ?? theme.hex;
        const fg = metro?.fgHex ?? roadColor.fgHex ?? '#FFFFFF';
        const label =
          metro?.code ??
          (line.length > 5 ? line.slice(0, 5) : line || theme.label.slice(0, 3));
        cached = {
          metaKey,
          label,
          bg,
          fg,
          isPriority: v.type === 'aircraft' || v.type === 'train',
          operatorKey: isOperatorMedallion ? opLogo!.key : undefined,
          operatorShort: isOperatorMedallion ? opLogo!.shortCode : undefined,
          ringColor: isOperatorMedallion ? opLogo!.ringColor : undefined,
        };
        if (cache.size > 1200) cache.clear();
        cache.set(v.id, cached);
      }
      return {
        id: v.id,
        lat: v.lat,
        lon: v.lon,
        heading: v.heading,
        speed: v.speed,
        label: cached.label,
        bg: cached.bg,
        fg: cached.fg,
        isSelected: selectedVehicleId === v.id,
        isPriority: cached.isPriority,
        vehicleType: v.type,
        operatorKey: cached.operatorKey,
        operatorShort: cached.operatorShort,
        ringColor: cached.ringColor,
      };
    });
  }, [selectedVehicleId, vehicles]);

  const polylines = useMemo<MapPolylineData[]>(() => {
    const out: MapPolylineData[] = [];
    if (splitActiveShape?.passed && splitActiveShape.passed.length > 1) {
      out.push({
        coordinates: splitActiveShape.passed,
        color: '#64748B',
        width: 4,
        dashed: true,
      });
    }
    if (splitActiveShape?.remaining && splitActiveShape.remaining.length > 1) {
      out.push({
        coordinates: splitActiveShape.remaining,
        color: activeRouteColor,
        width: 5,
      });
    }
    for (const sh of lineFocus?.shapes ?? []) {
      if (sh.shape.length < 2) continue;
      out.push({
        coordinates: sh.shape,
        color: resolveRoadmapColor({
          line: sh.line,
          vehicleType: sh.vehicleType,
          operator: sh.operator,
          feedId: sh.feedId,
        }).hex,
        width: 4,
      });
    }
    for (const leg of activeTripOption?.legs ?? []) {
      if (!leg.shape || leg.shape.length < 2) continue;
      const vis = resolveTripLegVisual(leg);
      out.push({
        coordinates: leg.shape,
        color: leg.mode === 'walk' ? '#475569' : vis.lineBg || '#007AFF',
        width: leg.mode === 'walk' ? 3 : 5,
        dashed: leg.mode === 'walk',
      });
    }
    return out;
  }, [activeRouteColor, activeTripOption?.legs, lineFocus?.shapes, splitActiveShape]);

  const handleSelectPoiFromMap = useCallback(
    (kind: string, id: string) => {
      clearSheets();
      if (kind === 'airport') {
        const item = airports.find((a) => (a.icao || a.iata) === id);
        if (item) setSelectedPoi({ kind: 'airport', item });
      } else if (kind === 'parking') {
        const item = parkings.find((p) => p.id === id);
        if (item) setSelectedPoi({ kind: 'parking', item });
      } else if (kind === 'fuel') {
        const item = fuelStations.find((f) => f.id === id);
        if (item) setSelectedPoi({ kind: 'fuel', item });
      } else if (kind === 'micromobility') {
        const item = micromobility.find((m) => m.id === id);
        if (item) setSelectedPoi({ kind: 'micromobility', item });
      } else if (kind === 'webcam') {
        const item = webcams.find((w) => w.id === id);
        if (item) setSelectedPoi({ kind: 'webcam', item });
      } else if (kind === 'everyday') {
        const item = (everyday?.items ?? []).find((ev) => ev.id === id);
        if (item) setSelectedPoi({ kind: 'everyday', item });
      }
    },
    [airports, clearSheets, everyday?.items, fuelStations, micromobility, parkings, webcams],
  );

  const visibleStops = useMemo(
    () => (viewport.zoom >= 11.2 ? stops : EMPTY_STOPS),
    [stops, viewport.zoom],
  );

  const handleSelectVehicleFromMap = useCallback(
    (id: string) => {
      clearSheets();
      setSelectedVehicleId(id);
    },
    [clearSheets],
  );

  const handleSelectStopFromMap = useCallback(
    (stop: StopSelection) => {
      clearSheets();
      setSelectedStop(stop);
    },
    [clearSheets],
  );

  const handleTapEmptyFromMap = useCallback(
    (coords?: { lat: number; lon: number }) => {
      if (mapPickTarget && coords) {
        const pickedTarget = mapPickTarget;
        setMapPickTarget(null);
        const fallbackName = `${coords.lat.toFixed(4)}, ${coords.lon.toFixed(4)}`;
        const initialPt: TripPlannerPoint = {
          lat: coords.lat,
          lon: coords.lon,
          name: fallbackName,
        };
        if (pickedTarget === 'from') setTripFrom(initialPt);
        else setTripTo(initialPt);
        setActiveTab('routes');
        void apiClient
          .reverseGeocode(coords.lat, coords.lon)
          .then((place) => {
            if (!place?.name) return;
            const resolved: TripPlannerPoint = {
              lat: coords.lat,
              lon: coords.lon,
              name: place.name,
            };
            if (pickedTarget === 'from') setTripFrom(resolved);
            else setTripTo(resolved);
          })
          .catch(() => {});
        return;
      }
      if (selectedVehicleId || selectedTripFallback || selectedStop || selectedPoi) {
        clearSheets();
      }
    },
    [clearSheets, mapPickTarget, selectedPoi, selectedStop, selectedTripFallback, selectedVehicleId],
  );

  const selectedPlacePin = useMemo<MapSelectedPlaceData | null>(() => {
    if (selectedPoi?.kind === 'place') {
      return {
        lat: selectedPoi.item.lat,
        lon: selectedPoi.item.lon,
        name: selectedPoi.item.name,
      };
    }
    if (activeTripOption && tripTo) {
      return {
        lat: tripTo.lat,
        lon: tripTo.lon,
        name: tripTo.name || 'Destinazione',
      };
    }
    return null;
  }, [activeTripOption, selectedPoi, tripTo]);

  const handleSelectFavorite = useCallback(
    (fav: FavoriteItem) => {
      clearSheets();
      setActiveTab('map');
      if (fav.kind === 'stop' && fav.stopId) {
        setSelectedStop({
          stopId: fav.stopId,
          stopName: fav.title,
          stopCode: fav.stopCode,
          feedId: fav.feedId,
          lat: fav.lat,
          lon: fav.lon,
        });
        animateTo(fav.lat, fav.lon, 0.015);
      } else if (fav.kind === 'vehicle' && fav.vehicleId) {
        setSelectedVehicleId(fav.vehicleId);
        animateTo(fav.lat, fav.lon, 0.02);
      } else if (fav.kind === 'line' && fav.feedId && fav.line) {
        setTimetableTarget({
          feedId: fav.feedId,
          line: fav.line,
          lat: fav.lat,
          lon: fav.lon,
        });
        setActiveTab('timetables');
        animateTo(fav.lat, fav.lon, 0.045);
      } else {
        setSelectedPoi({
          kind: 'place',
          item: {
            id: fav.id,
            name: fav.title,
            subtitle: fav.subtitle,
            kind: 'point',
            lat: fav.lat,
            lon: fav.lon,
          },
        });
        animateTo(fav.lat, fav.lon, 0.02);
      }
    },
    [animateTo, clearSheets],
  );

  const handleShowOptionOnMap = useCallback((opt: TripOption) => {
    setActiveTripOption(opt);
    setActiveTab('map');
    const pts: Array<[number, number]> = [];
    for (const leg of opt.legs) {
      if (leg.shape && leg.shape.length > 0) {
        for (const pt of leg.shape) pts.push(pt);
      } else {
        pts.push([leg.fromLat, leg.fromLon], [leg.toLat, leg.toLon]);
      }
    }
    if (pts.length >= 2) {
      let minLat = Infinity,
        maxLat = -Infinity,
        minLon = Infinity,
        maxLon = -Infinity;
      for (const [lat, lon] of pts) {
        if (lat < minLat) minLat = lat;
        if (lat > maxLat) maxLat = lat;
        if (lon < minLon) minLon = lon;
        if (lon > maxLon) maxLon = lon;
      }
      setTimeout(() => {
        mapRef.current?.fitBounds(minLat, minLon, maxLat, maxLon);
      }, 80);
    }
  }, []);

  const handleShowLineOnMap = useCallback(() => {
    setActiveTab('map');
    const pts = (lineFocus?.shapes ?? []).flatMap((s) => s.shape);
    if (pts.length >= 2) {
      let minLat = Infinity,
        maxLat = -Infinity,
        minLon = Infinity,
        maxLon = -Infinity;
      for (const [lat, lon] of pts) {
        if (lat < minLat) minLat = lat;
        if (lat > maxLat) maxLat = lat;
        if (lon < minLon) minLon = lon;
        if (lon > maxLon) maxLon = lon;
      }
      setTimeout(() => {
        mapRef.current?.fitBounds(minLat, minLon, maxLat, maxLon);
      }, 80);
    }
  }, [lineFocus?.shapes]);

  const handleFitRoute = useCallback(() => {
    const pts: Array<[number, number]> =
      selectedRoute?.shape && selectedRoute.shape.length >= 2
        ? selectedRoute.shape
        : (selectedRoute?.allStops ?? [])
            .filter((s) => Number.isFinite(s.lat) && Number.isFinite(s.lon))
            .map((s) => [s.lat!, s.lon!]);
    if (pts.length >= 2) {
      let minLat = Infinity;
      let maxLat = -Infinity;
      let minLon = Infinity;
      let maxLon = -Infinity;
      for (const [lat, lon] of pts) {
        if (lat < minLat) minLat = lat;
        if (lat > maxLat) maxLat = lat;
        if (lon < minLon) minLon = lon;
        if (lon > maxLon) maxLon = lon;
      }
      mapRef.current?.fitBounds(minLat, minLon, maxLat, maxLon);
    } else if (selectedVehicle) {
      animateTo(selectedVehicle.lat, selectedVehicle.lon, 0.02);
    }
  }, [animateTo, selectedRoute, selectedVehicle]);

  const anyDetailSheetOpen = Boolean(selectedVehicle || selectedStop || selectedPoi);
  const showBottomTabBar = activeTab !== 'map' || (!anyDetailSheetOpen && !mapPickTarget);

  return (
    <View style={styles.root}>
      <MapLibreWebView
        ref={mapRef}
        initialCenter={INITIAL_CENTER}
        initialZoom={INITIAL_ZOOM}
        mapStyle={mapStyle}
        vehicles={vehiclePins}
        stops={visibleStops}
        airports={airports}
        parkings={parkings}
        fuelStations={fuelStations}
        micromobility={micromobility}
        webcams={webcams}
        everyday={everyday}
        polylines={polylines}
        selectedPlace={selectedPlacePin}
        onRegionChange={setViewport}
        onSelectVehicle={handleSelectVehicleFromMap}
        onSelectStop={handleSelectStopFromMap}
        onSelectPoi={handleSelectPoiFromMap}
        onTapEmpty={handleTapEmptyFromMap}
      />

      {/* Top Search + Category Filter HUD (visible on Mappa tab) */}
      {activeTab === 'map' && (
        <TopSearchHud
          topInset={insets.top}
          viewportCenter={viewport.center}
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
          favorites={favorites}
          homePlace={homePlace}
          workPlace={workPlace}
          reminders={reminders}
          onSelectFavorite={handleSelectFavorite}
          onRemoveFavorite={(fav) => toggleFavorite(fav)}
          onRemoveReminder={(rem) => toggleReminder(rem)}
          onSelectTrainResult={(tripFallback) => {
            clearSheets();
            setSelectedVehicleId(`trip:${tripFallback.feedId}:${tripFallback.tripId}`);
            setSelectedTripFallback(tripFallback);
          }}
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
              lat: l.center?.lat ?? viewport.center.lat,
              lon: l.center?.lon ?? viewport.center.lon,
            });
            setActiveTab('timetables');
            if (l.center) animateTo(l.center.lat, l.center.lon, 0.045);
          }}
          onSelectPlaceResult={(p: PlaceSearchResult) => {
            pushRecentSearch(p);
            clearSheets();
            setSelectedPoi({ kind: 'place', item: p });
            animateTo(p.lat, p.lon, 0.025);
          }}
        />
      )}

      {/* Floating banner while picking a point directly on the map */}
      {activeTab === 'map' && mapPickTarget && (
        <View
          style={[
            styles.mapPickBanner,
            liquidStyles.floatingIsland,
            { top: Math.max(66, insets.top + 56) },
          ]}
        >
          <Text style={styles.mapPickText}>
            Tocca la mappa per scegliere {mapPickTarget === 'from' ? 'partenza' : 'destinazione'}
          </Text>
          <Pressable
            onPress={() => {
              setMapPickTarget(null);
              setActiveTab('routes');
            }}
            hitSlop={8}
          >
            <Text style={styles.mapPickCancel}>Annulla</Text>
          </Pressable>
        </View>
      )}

      {/* Active Trip / Focused Line return chip on Mappa */}
      {activeTab === 'map' && !anyDetailSheetOpen && !mapPickTarget && activeTripOption && (
        <View
          style={[
            styles.activeOverlayChip,
            liquidStyles.floatingIsland,
            { bottom: Math.max(128, insets.bottom + 122) },
          ]}
        >
          <Pressable
            onPress={() => setActiveTab('routes')}
            style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 6 }}
          >
            <Text numberOfLines={1} style={styles.activeOverlayText}>
              Percorso · {Math.max(1, Math.round(activeTripOption.totalDurationSec / 60))} min (
              {activeTripOption.transfers})
            </Text>
            <Text style={styles.mapPickCancel}>Dettagli</Text>
          </Pressable>
          <Pressable onPress={() => setActiveTripOption(null)} hitSlop={8}>
            <X size={14} color={LIQUID_COLORS.inkMuted} />
          </Pressable>
        </View>
      )}

      {activeTab === 'map' &&
        !anyDetailSheetOpen &&
        !mapPickTarget &&
        !activeTripOption &&
        lineFocus && (
          <View
            style={[
              styles.activeOverlayChip,
              liquidStyles.floatingIsland,
              { bottom: Math.max(128, insets.bottom + 122) },
            ]}
          >
            <Pressable
              onPress={() => setActiveTab('timetables')}
              style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 6 }}
            >
              <Text numberOfLines={1} style={styles.activeOverlayText}>
                Linea {lineFocus.line} in mappa
              </Text>
              <Text style={styles.mapPickCancel}>Orari</Text>
            </Pressable>
            <Pressable onPress={() => setLineFocus(null)} hitSlop={8}>
              <X size={14} color={LIQUID_COLORS.inkMuted} />
            </Pressable>
          </View>
        )}

      {/* Browser-Identical Style Selector + GPS above BottomTabBar on Mappa */}
      {activeTab === 'map' && !anyDetailSheetOpen && (
        <View
          style={[
            styles.bottomBar,
            { bottom: Math.max(76, insets.bottom + 70) },
          ]}
          pointerEvents="box-none"
        >
          <View style={[styles.stylePill, liquidStyles.floatingIsland]}>
            {(
              [
                { id: 'normal', label: 'Normale' },
                { id: 'satellite', label: 'Satellite' },
                { id: '3d', label: '3D' },
              ] as Array<{ id: MobileMapStyle; label: string }>
            ).map((opt) => {
              const active = mapStyle === opt.id;
              return (
                <Pressable
                  key={opt.id}
                  onPress={() => setMapStyle(opt.id)}
                  style={[styles.styleSegBtn, active && styles.styleSegBtnActive]}
                >
                  <Text
                    style={[
                      styles.styleSegText,
                      active && styles.styleSegTextActive,
                    ]}
                  >
                    {opt.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <Pressable
            onPress={() => void handleLocateMe()}
            style={[styles.gpsFabBtn, liquidStyles.floatingIsland]}
            accessibilityLabel="La mia posizione"
          >
            <LocateFixed size={18} color={LIQUID_COLORS.accent} />
          </Pressable>
        </View>
      )}

      {/* 3 Dedicated Full-Page Views: Percorsi | Vicino | Orari */}
      <TripPlannerSheet
        visible={activeTab === 'routes'}
        fullPage
        topInset={insets.top}
        bottomInset={insets.bottom}
        from={tripFrom}
        to={tripTo}
        viewportCenter={viewport.center}
        homePlace={homePlace}
        workPlace={workPlace}
        recentTrips={recentTrips}
        reminders={reminders}
        onSetHomePlace={setHomePlace}
        onSetWorkPlace={setWorkPlace}
        onPushRecentTrip={pushRecentTrip}
        onToggleReminder={toggleReminder}
        onRequestMapPick={(target) => {
          setActiveTab('map');
          setMapPickTarget(target);
        }}
        onSelectParking={(p) => {
          clearSheets();
          setActiveTab('map');
          setSelectedPoi({ kind: 'parking', item: p });
          animateTo(p.lat, p.lon, 0.018);
        }}
        onShowOptionOnMap={handleShowOptionOnMap}
        onChangeFrom={setTripFrom}
        onChangeTo={setTripTo}
        onSelectedOptionChange={setActiveTripOption}
        onRequestCurrentLocation={handleLocateMe}
        onSelectVehicleById={(id) => {
          clearSheets();
          setActiveTab('map');
          setSelectedVehicleId(id);
        }}
        onClose={() => {
          setActiveTab('map');
        }}
      />

      <NearbyHubSheet
        visible={activeTab === 'nearby'}
        fullPage
        topInset={insets.top}
        bottomInset={insets.bottom}
        lat={viewport.center.lat}
        lon={viewport.center.lon}
        onRecenterGps={() => void handleLocateMe()}
        onSelectStop={(stop) => {
          clearSheets();
          setActiveTab('map');
          setSelectedStop(stop);
          if (stop.lat && stop.lon) animateTo(stop.lat, stop.lon, 0.015);
        }}
        onSelectParking={(p) => {
          clearSheets();
          setActiveTab('map');
          setSelectedPoi({ kind: 'parking', item: p });
          animateTo(p.lat, p.lon, 0.018);
        }}
        onSelectFuel={(f) => {
          clearSheets();
          setActiveTab('map');
          setSelectedPoi({ kind: 'fuel', item: f });
          animateTo(f.lat, f.lon, 0.018);
        }}
        onSelectMicromobility={(m) => {
          clearSheets();
          setActiveTab('map');
          setSelectedPoi({ kind: 'micromobility', item: m });
          animateTo(m.lat, m.lon, 0.015);
        }}
        onSelectAirport={(a) => {
          clearSheets();
          setActiveTab('map');
          setSelectedPoi({ kind: 'airport', item: a });
          animateTo(a.lat, a.lon, 0.08);
        }}
        onClose={() => setActiveTab('map')}
      />

      <LineTimetableSheet
        visible={activeTab === 'timetables'}
        fullPage
        topInset={insets.top}
        bottomInset={insets.bottom}
        target={timetableTarget}
        viewportCenter={viewport.center}
        reminders={reminders}
        onToggleReminder={toggleReminder}
        onShowLineOnMap={handleShowLineOnMap}
        onSelectTarget={setTimetableTarget}
        onLineMapFocusChange={setLineFocus}
        onSelectStop={(stop) => {
          clearSheets();
          setActiveTab('map');
          setSelectedStop(stop);
          if (stop.lat && stop.lon) animateTo(stop.lat, stop.lon, 0.015);
        }}
        onSelectVehicleById={(id, tripFallback) => {
          clearSheets();
          setActiveTab('map');
          if (id) {
            setSelectedVehicleId(id);
          } else if (tripFallback) {
            setSelectedVehicleId(`trip:${tripFallback.feedId}:${tripFallback.tripId}`);
          }
          if (tripFallback) {
            setSelectedTripFallback(tripFallback);
          }
        }}
        onClose={() => {
          setActiveTab('map');
        }}
      />

      {/* Detail Bottom Sheets (conditionally mounted only when selected on Mappa) */}
      {selectedVehicle && (
        <VehicleDetailSheet
          vehicle={selectedVehicle}
          route={selectedRoute}
          routeLoading={routeLoading}
          isFavorite={isFavorite(`veh:${selectedVehicle.id}`)}
          sourceStopName={sourceStop?.stopName}
          onBackToStop={
            sourceStop
              ? () => {
                  const back = sourceStop;
                  clearSheets();
                  setSelectedStop(back);
                }
              : undefined
          }
          onToggleFavorite={() => {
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
          onCenterVehicle={(v) => animateTo(v.lat, v.lon, 0.02)}
          onFitRoute={handleFitRoute}
          onSelectStop={(stop) => {
            clearSheets();
            setSelectedStop(stop);
            if (stop.lat && stop.lon) animateTo(stop.lat, stop.lon, 0.015);
          }}
          onOpenTimetable={(t) => {
            clearSheets();
            setTimetableTarget(t);
            setActiveTab('timetables');
          }}
          onClose={() => {
            setSelectedVehicleId(null);
            setSelectedTripFallback(null);
          }}
        />
      )}

      {selectedStop && (
        <StopArrivalsSheet
          selection={selectedStop}
          isFavorite={isFavorite(`stop:${selectedStop.stopId}`)}
          onToggleFavorite={() => {
            toggleFavorite({
              id: `stop:${selectedStop.stopId}`,
              kind: 'stop',
              title: selectedStop.stopName,
              subtitle: selectedStop.stopCode ? `#${selectedStop.stopCode}` : undefined,
              lat: selectedStop.lat ?? viewport.center.lat,
              lon: selectedStop.lon ?? viewport.center.lon,
              feedId: selectedStop.feedId,
              stopId: selectedStop.stopId,
              stopCode: selectedStop.stopCode,
            });
          }}
          onNavigateToStop={(stop) => {
            clearSheets();
            if (!tripFrom) {
              setTripFrom({
                lat: viewport.center.lat,
                lon: viewport.center.lon,
                name: 'Centro mappa',
              });
            }
            setTripTo({
              lat: stop.lat ?? viewport.center.lat,
              lon: stop.lon ?? viewport.center.lon,
              name: stop.stopName,
              stopId: stop.stopId,
              feedId: stop.feedId,
            });
            setActiveTab('routes');
          }}
          onOpenTimetable={(t) => {
            clearSheets();
            setTimetableTarget(t);
            setActiveTab('timetables');
          }}
          onSelectVehicleById={(id, tripFallback) => {
            const prevStop = selectedStop;
            clearSheets();
            setSourceStop(prevStop);
            if (id) {
              setSelectedVehicleId(id);
            } else if (tripFallback) {
              setSelectedVehicleId(`trip:${tripFallback.feedId}:${tripFallback.tripId}`);
            }
            if (tripFallback) {
              setSelectedTripFallback(tripFallback);
            }
          }}
          onClose={() => setSelectedStop(null)}
        />
      )}

      {selectedPoi && (
        <PoiDetailSheet
          poi={selectedPoi}
          onNavigateHere={(pt) => {
            clearSheets();
            if (!tripFrom) {
              setTripFrom({
                lat: viewport.center.lat,
                lon: viewport.center.lon,
                name: 'Centro mappa',
              });
            }
            setTripTo(pt);
            setActiveTab('routes');
          }}
          onSelectVehicleById={(id) => {
            clearSheets();
            setSelectedVehicleId(id);
          }}
          onClose={() => setSelectedPoi(null)}
        />
      )}

      {/* Floating Bottom Liquid Glass Navigation Bar: Mappa | Percorsi | Vicino | Orari */}
      {showBottomTabBar && (
        <BottomTabBar
          activeTab={activeTab}
          bottomInset={insets.bottom}
          onSelectTab={openTab}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#FFFFFF',
  },
  bottomBar: {
    position: 'absolute',
    left: 12,
    right: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    zIndex: 20,
  },
  stylePill: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 3,
    gap: 2,
  },
  styleSegBtn: {
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: 999,
  },
  styleSegBtnActive: {
    backgroundColor: LIQUID_COLORS.pillActive,
  },
  styleSegText: {
    fontSize: 12,
    fontWeight: '600',
    color: LIQUID_COLORS.inkMuted,
  },
  styleSegTextActive: {
    color: '#FFFFFF',
  },
  gpsFabBtn: {
    width: 42,
    height: 42,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  mapPickBanner: {
    position: 'absolute',
    left: 16,
    right: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
    zIndex: 40,
  },
  mapPickText: {
    flex: 1,
    fontSize: 12.5,
    fontWeight: '600',
    color: LIQUID_COLORS.inkPrimary,
  },
  mapPickCancel: {
    fontSize: 12.5,
    fontWeight: '700',
    color: LIQUID_COLORS.accent,
  },
  activeOverlayChip: {
    position: 'absolute',
    left: 14,
    right: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 9,
    zIndex: 25,
  },
  activeOverlayText: {
    flex: 1,
    fontSize: 12.5,
    fontWeight: '600',
    color: LIQUID_COLORS.inkPrimary,
  },
});
