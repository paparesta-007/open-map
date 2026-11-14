import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AirportBoardCard } from './components/AirportBoardCard';
import { AirportLayer } from './components/AirportLayer';
import { FilterHUD } from './components/FilterHUD';
import { FuelLayer } from './components/FuelLayer';
import { FuelStationCard } from './components/FuelStationCard';
import { WebcamCard } from './components/WebcamCard';
import { WebcamLayer } from './components/WebcamLayer';
import { ParkingCard } from './components/ParkingCard';
import { ParkingLayer } from './components/ParkingLayer';
import { MicromobilityCard } from './components/MicromobilityCard';
import { MicromobilityLayer } from './components/MicromobilityLayer';
import {
  GlobeViewer,
  type CameraTarget,
  type HoverPickEvent,
  type MapCoordinateClickQuery,
} from './components/GlobeViewer';
import { HoverTooltip } from './components/HoverTooltip';
import { RouteLayer } from './components/RouteLayer';
import { StopArrivalsCard } from './components/StopArrivalsCard';
import { StopLayer } from './components/StopLayer';
import { TelemetryCard } from './components/TelemetryCard';
import { VehicleLayer } from './components/VehicleLayer';
import { ALL_VEHICLE_TYPES } from './config/theme';
import { useAirportBoard } from './hooks/useAirportBoard';
import { useLiveStream } from './hooks/useLiveStream';
import {
  API_HTTP_BASE,
  fetchLineShape,
  lookupNearbyStop,
  useStopArrivals,
} from './hooks/useStopArrivals';
import { useVehicleRoute } from './hooks/useVehicleRoute';
import type {
  AirportPin,
  BoundingBox,
  FitBoundsTarget,
  FuelStationRecord,
  WebcamRecord,
  HoveredItemInfo,
  MapStopPin,
  MapStyle,
  MicromobilityRecord,
  ParkingRecord,
  RegionPreset,
  StopSelection,
  VehicleRecord,
  VehicleType,
} from './types';

const INITIAL_ITALY_BBOX: BoundingBox = {
  minLat: 35.0,
  maxLat: 48.5,
  minLon: 5.5,
  maxLon: 19.5,
};

export default function App() {
  const [activeFilters, setActiveFilters] = useState<VehicleType[]>(ALL_VEHICLE_TYPES);
  const [search, setSearch] = useState('');
  const [mapStyle, setMapStyle] = useState<MapStyle>('normal');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedStop, setSelectedStop] = useState<StopSelection | null>(null);
  const [selectedAirportCode, setSelectedAirportCode] = useState<string | null>(null);
  const [selectedFuelStation, setSelectedFuelStation] = useState<FuelStationRecord | null>(null);
  const [selectedWebcam, setSelectedWebcam] = useState<WebcamRecord | null>(null);
  const [showWebcams, setShowWebcams] = useState(false);
  const [selectedParking, setSelectedParking] = useState<ParkingRecord | null>(null);
  const [showParkings, setShowParkings] = useState(true);
  const [selectedMicromobility, setSelectedMicromobility] = useState<MicromobilityRecord | null>(null);
  const [showMicromobility, setShowMicromobility] = useState(true);
  const [fuelExtractedAt, setFuelExtractedAt] = useState<string | undefined>(undefined);
  const [showFuel, setShowFuel] = useState(true);
  const [fuelType, setFuelType] = useState('Benzina');
  const [fuelSelfOnly, setFuelSelfOnly] = useState(true);
  const [show3dModels, setShow3dModels] = useState(true);
  const [showMapLabels, setShowMapLabels] = useState(true);
  const [locatingUser, setLocatingUser] = useState(false);
  const [selectedStopLine, setSelectedStopLine] = useState<string | null>(null);
  const [highlightedLineShape, setHighlightedLineShape] = useState<
    Array<[number, number]> | null
  >(null);
  const [liveSelectedVehicle, setLiveSelectedVehicle] = useState<VehicleRecord | null>(null);
  const [hoverPick, setHoverPick] = useState<HoverPickEvent | null>(null);
  const [followSelected, setFollowSelected] = useState(false);
  const [flyToTarget, setFlyToTarget] = useState<CameraTarget | null>(null);
  const [fitBoundsTarget, setFitBoundsTarget] = useState<FitBoundsTarget | null>(null);

  const [cameraBBox, setCameraBBox] = useState<BoundingBox>(INITIAL_ITALY_BBOX);
  const [cameraAltitude, setCameraAltitude] = useState<number>(1_550_000);

  const bboxRef = useRef<BoundingBox>(INITIAL_ITALY_BBOX);
  const altitudeRef = useRef<number>(1_550_000);
  const fuelCacheRef = useRef<Map<string, FuelStationRecord>>(new Map());
  const parkingCacheRef = useRef<Map<string, ParkingRecord>>(new Map());
  const micromobilityCacheRef = useRef<Map<string, MicromobilityRecord>>(new Map());
  const webcamCacheRef = useRef<Map<string, WebcamRecord>>(new Map());

  const { status, vehicles, stats, sendSubscription } = useLiveStream({
    bbox: INITIAL_ITALY_BBOX,
    altitude: 1_550_000,
    filters: activeFilters,
    search,
  });

  const { route: selectedRoute, loading: routeLoading } = useVehicleRoute(selectedId);
  const { data: stopArrivals, loading: stopArrivalsLoading } = useStopArrivals(selectedStop);
  const { board: airportBoard, loading: airportBoardLoading } =
    useAirportBoard(selectedAirportCode);

  // Escape key closes active selection or clears search
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (selectedStop) {
          setSelectedStop(null);
          setSelectedStopLine(null);
          setHighlightedLineShape(null);
        } else if (selectedFuelStation) {
          setSelectedFuelStation(null);
        } else if (selectedParking) {
          setSelectedParking(null);
        } else if (selectedMicromobility) {
          setSelectedMicromobility(null);
        } else if (selectedWebcam) {
          setSelectedWebcam(null);
        } else if (selectedAirportCode) {
          setSelectedAirportCode(null);
        } else if (selectedId) {
          setSelectedId(null);
          setFollowSelected(false);
          setLiveSelectedVehicle(null);
        } else if (search) {
          setSearch('');
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    selectedId,
    selectedStop,
    selectedAirportCode,
    selectedFuelStation,
    selectedParking,
    selectedMicromobility,
    selectedWebcam,
    search,
  ]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      sendSubscription({
        bbox: bboxRef.current,
        altitude: altitudeRef.current,
        filters: activeFilters,
        search,
      });
    }, 120);
    return () => window.clearTimeout(timer);
  }, [activeFilters, search, sendSubscription]);

  const handleCameraChange = useCallback(
    (bbox: BoundingBox, altitude: number) => {
      bboxRef.current = bbox;
      altitudeRef.current = altitude;
      setCameraBBox(bbox);
      setCameraAltitude(altitude);
      sendSubscription({
        bbox,
        altitude,
        filters: activeFilters,
        search,
      });
    },
    [activeFilters, search, sendSubscription],
  );

  const handleToggleFilter = useCallback((type: VehicleType) => {
    setActiveFilters((prev) =>
      prev.includes(type) ? prev.filter((item) => item !== type) : [...prev, type],
    );
  }, []);

  const handleResetFilters = useCallback(() => {
    setActiveFilters(ALL_VEHICLE_TYPES);
  }, []);

  const handleSelectVehicle = useCallback((id: string | null) => {
    setSelectedId(id);
    if (id) {
      setSelectedAirportCode(null);
      setSelectedStop(null);
      setSelectedFuelStation(null);
      setSelectedParking(null);
      setSelectedMicromobility(null);
    } else {
      setFollowSelected(false);
      setLiveSelectedVehicle(null);
    }
  }, []);

  const handleSelectAirport = useCallback((code: string | null) => {
    setSelectedAirportCode(code);
    if (code) {
      setSelectedId(null);
      setSelectedStop(null);
      setSelectedFuelStation(null);
      setSelectedParking(null);
      setSelectedMicromobility(null);
      setFollowSelected(false);
      setLiveSelectedVehicle(null);
    }
  }, []);

  const handleSelectStop = useCallback((stop: StopSelection | null) => {
    setSelectedStop(stop);
    setSelectedStopLine(null);
    setHighlightedLineShape(null);
    if (stop) {
      setSelectedAirportCode(null);
      setSelectedFuelStation(null);
      setSelectedParking(null);
      setSelectedMicromobility(null);
    }
  }, []);

  const handleStationsCache = useCallback(
    (stations: FuelStationRecord[], extractedAt?: string) => {
      const cache = fuelCacheRef.current;
      for (const s of stations) {
        if (cache.has(s.id)) cache.delete(s.id);
        cache.set(s.id, s);
      }
      while (cache.size > 500) {
        const oldestKey = cache.keys().next().value;
        if (!oldestKey) break;
        cache.delete(oldestKey);
      }
      if (extractedAt) setFuelExtractedAt(extractedAt);
    },
    [],
  );

  const handleSelectFuelStation = useCallback((stationId: string | null) => {
    if (!stationId) {
      setSelectedFuelStation(null);
      return;
    }
    setSelectedId(null);
    setSelectedStop(null);
    setSelectedAirportCode(null);
    setSelectedParking(null);
    setSelectedMicromobility(null);
    setSelectedStopLine(null);
    setHighlightedLineShape(null);
    setFollowSelected(false);
    setLiveSelectedVehicle(null);

    const cached = fuelCacheRef.current.get(stationId);
    if (cached) {
      setSelectedFuelStation(cached);
      return;
    }

    fetch(`${API_HTTP_BASE}/api/fuel/${encodeURIComponent(stationId)}`)
      .then((res) => (res.ok ? (res.json() as Promise<{ extractedAt?: string; station: FuelStationRecord }>) : null))
      .then((data) => {
        if (!data?.station) return;
        fuelCacheRef.current.set(data.station.id, data.station);
        if (data.extractedAt) setFuelExtractedAt(data.extractedAt);
        setSelectedFuelStation(data.station);
      })
      .catch(() => {
        // ignore transient errors
      });
  }, []);

  const handleWebcamsCache = useCallback((webcams: WebcamRecord[]) => {
    const cache = webcamCacheRef.current;
    for (const cam of webcams) {
      if (cache.has(cam.id)) cache.delete(cam.id);
      cache.set(cam.id, cam);
    }
    while (cache.size > 400) {
      const oldestKey = cache.keys().next().value;
      if (!oldestKey) break;
      cache.delete(oldestKey);
    }
  }, []);

  const handleSelectWebcam = useCallback((webcamId: string | null) => {
    if (!webcamId) {
      setSelectedWebcam(null);
      return;
    }
    setSelectedId(null);
    setSelectedStop(null);
    setSelectedAirportCode(null);
    setSelectedFuelStation(null);
    setSelectedParking(null);
    setSelectedMicromobility(null);
    setSelectedStopLine(null);
    setHighlightedLineShape(null);
    setFollowSelected(false);
    setLiveSelectedVehicle(null);

    const found = webcamCacheRef.current.get(webcamId);
    if (found) setSelectedWebcam(found);

    fetch(`${API_HTTP_BASE}/api/webcams/${encodeURIComponent(webcamId)}`)
      .then((res) => (res.ok ? (res.json() as Promise<WebcamRecord>) : null))
      .then((cam) => {
        if (!cam) return;
        webcamCacheRef.current.set(cam.id, cam);
        setSelectedWebcam(cam);
      })
      .catch(() => {
        // ignore transient errors
      });
  }, []);

  const handleUpdateWebcam = useCallback((updated: WebcamRecord) => {
    webcamCacheRef.current.set(updated.id, updated);
    setSelectedWebcam(updated);
  }, []);

  const handleParkingsCache = useCallback((parkings: ParkingRecord[]) => {
    const cache = parkingCacheRef.current;
    for (const pk of parkings) {
      if (cache.has(pk.id)) cache.delete(pk.id);
      cache.set(pk.id, pk);
    }
    while (cache.size > 400) {
      const oldestKey = cache.keys().next().value;
      if (!oldestKey) break;
      cache.delete(oldestKey);
    }
  }, []);

  const handleSelectParking = useCallback((parkingId: string | null) => {
    if (!parkingId) {
      setSelectedParking(null);
      return;
    }
    setSelectedId(null);
    setSelectedStop(null);
    setSelectedAirportCode(null);
    setSelectedFuelStation(null);
    setSelectedMicromobility(null);
    setSelectedWebcam(null);
    setSelectedStopLine(null);
    setHighlightedLineShape(null);
    setFollowSelected(false);
    setLiveSelectedVehicle(null);

    const cached = parkingCacheRef.current.get(parkingId);
    if (cached) {
      setSelectedParking(cached);
    }

    fetch(`${API_HTTP_BASE}/api/parkings/${encodeURIComponent(parkingId)}`)
      .then((res) => (res.ok ? (res.json() as Promise<{ parking?: ParkingRecord }>) : null))
      .then((data) => {
        if (!data?.parking) return;
        parkingCacheRef.current.set(data.parking.id, data.parking);
        setSelectedParking(data.parking);
      })
      .catch(() => {
        // ignore transient errors
      });
  }, []);

  const handleUpdateParking = useCallback((updated: ParkingRecord) => {
    parkingCacheRef.current.set(updated.id, updated);
    setSelectedParking(updated);
  }, []);

  const handleMicromobilityCache = useCallback((items: MicromobilityRecord[]) => {
    const cache = micromobilityCacheRef.current;
    for (const item of items) {
      if (cache.has(item.id)) cache.delete(item.id);
      cache.set(item.id, item);
    }
    while (cache.size > 500) {
      const oldestKey = cache.keys().next().value;
      if (!oldestKey) break;
      cache.delete(oldestKey);
    }
  }, []);

  const handleSelectMicromobility = useCallback((itemId: string | null) => {
    if (!itemId) {
      setSelectedMicromobility(null);
      return;
    }
    setSelectedId(null);
    setSelectedStop(null);
    setSelectedAirportCode(null);
    setSelectedFuelStation(null);
    setSelectedParking(null);
    setSelectedWebcam(null);
    setSelectedStopLine(null);
    setHighlightedLineShape(null);
    setFollowSelected(false);
    setLiveSelectedVehicle(null);

    const cached = micromobilityCacheRef.current.get(itemId);
    if (cached) {
      setSelectedMicromobility(cached);
    }

    fetch(`${API_HTTP_BASE}/api/micromobility/${encodeURIComponent(itemId)}`)
      .then((res) => (res.ok ? (res.json() as Promise<{ item?: MicromobilityRecord }>) : null))
      .then((data) => {
        if (!data?.item) return;
        micromobilityCacheRef.current.set(data.item.id, data.item);
        setSelectedMicromobility(data.item);
      })
      .catch(() => {
        // Keep cached snapshot if upstream refresh fails
      });
  }, []);

  const handleSelectParkingFromSearch = useCallback((parking: ParkingRecord) => {
    parkingCacheRef.current.set(parking.id, parking);
    setSelectedParking(parking);
    setSelectedId(null);
    setSelectedStop(null);
    setSelectedAirportCode(null);
    setSelectedFuelStation(null);
    setSelectedMicromobility(null);
    setSelectedWebcam(null);
    setSelectedStopLine(null);
    setHighlightedLineShape(null);
    setFollowSelected(false);
    setLiveSelectedVehicle(null);
    setSearch('');
    setFlyToTarget({
      lat: parking.lat,
      lon: parking.lon,
      altitude: 1_800,
      nonce: Date.now(),
    });
  }, []);

  const handleSelectFuelFromSearch = useCallback((station: FuelStationRecord) => {
    fuelCacheRef.current.set(station.id, station);
    setSelectedFuelStation(station);
    setSelectedParking(null);
    setSelectedId(null);
    setSelectedStop(null);
    setSelectedAirportCode(null);
    setSelectedStopLine(null);
    setHighlightedLineShape(null);
    setFollowSelected(false);
    setLiveSelectedVehicle(null);
    setSearch('');
    setFlyToTarget({
      lat: station.lat,
      lon: station.lon,
      altitude: 1_600,
      nonce: Date.now(),
    });
  }, []);

  const handleSelectStopLine = useCallback(async (line: string | null, feedId?: string) => {
    setSelectedStopLine(line);
    if (!line || !feedId) {
      setHighlightedLineShape(null);
      return;
    }
    const shape = await fetchLineShape(feedId, line);
    setHighlightedLineShape(shape.length >= 2 ? shape : null);
  }, []);

  const handleMapCoordinateClick = useCallback(
    async (query: MapCoordinateClickQuery) => {
      const nearby = await lookupNearbyStop(
        query.lat,
        query.lon,
        query.radiusMeters ?? 65,
        {
          name: query.name,
          preferType: query.preferType,
        },
      );
      if (nearby) {
        handleSelectStop({
          stopId: nearby.stopId,
          stopCode: nearby.stopCode,
          stopName: nearby.stopName,
          feedId: nearby.feedId,
          lat: nearby.lat,
          lon: nearby.lon,
        });
      } else {
        handleSelectStop(null);
      }
    },
    [handleSelectStop],
  );

  const handleFuelCoordinateClick = useCallback(async (lat: number, lon: number) => {
    try {
      const params = new URLSearchParams({
        lat: lat.toFixed(6),
        lon: lon.toFixed(6),
        radius: '180',
      });
      const res = await fetch(`${API_HTTP_BASE}/api/fuel/nearby?${params.toString()}`);
      if (!res.ok) return;
      const data = (await res.json()) as {
        extractedAt?: string;
        station?: FuelStationRecord | null;
      };
      if (!data.station) return;
      fuelCacheRef.current.set(data.station.id, data.station);
      if (data.extractedAt) setFuelExtractedAt(data.extractedAt);
      setSelectedId(null);
      setSelectedStop(null);
      setSelectedAirportCode(null);
      setSelectedStopLine(null);
      setHighlightedLineShape(null);
      setFollowSelected(false);
      setLiveSelectedVehicle(null);
      setSelectedFuelStation(data.station);
    } catch {
      // ignore transient network errors
    }
  }, []);

  const handleUserPanStart = useCallback(() => {
    setFollowSelected(false);
  }, []);

  const handleFlyToPreset = useCallback((preset: RegionPreset) => {
    setFollowSelected(false);
    setFlyToTarget({
      lat: preset.lat,
      lon: preset.lon,
      altitude: preset.altitude,
      nonce: Date.now(),
    });
  }, []);

  const handleLocateMe = useCallback(() => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) return;
    setLocatingUser(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocatingUser(false);
        setFollowSelected(false);
        setFlyToTarget({
          lat: pos.coords.latitude,
          lon: pos.coords.longitude,
          altitude: 2_500,
          nonce: Date.now(),
        });
      },
      () => {
        setLocatingUser(false);
      },
      { enableHighAccuracy: true, timeout: 7_000, maximumAge: 60_000 },
    );
  }, []);

  const handleSelectFromSearch = useCallback(
    (vehicle: VehicleRecord) => {
      handleSelectVehicle(vehicle.id);
      setFollowSelected(false);
      setSearch('');
      const targetAlt =
        vehicle.type === 'aircraft' ? Math.max(45_000, vehicle.altitude * 4) : 4_200;
      setFlyToTarget({
        lat: vehicle.lat,
        lon: vehicle.lon,
        altitude: targetAlt,
        nonce: Date.now(),
      });
    },
    [handleSelectVehicle],
  );

  const handleSelectAirportFromSearch = useCallback(
    (airport: AirportPin) => {
      setSearch('');
      handleSelectAirport(airport.iata || airport.icao);
      setFlyToTarget({
        lat: airport.lat,
        lon: airport.lon,
        altitude: 42_000,
        nonce: Date.now(),
      });
    },
    [handleSelectAirport],
  );

  const handleSelectStopFromSearch = useCallback(
    (stop: MapStopPin) => {
      setSearch('');
      handleSelectStop({
        stopId: stop.stopId,
        stopCode: stop.stopCode,
        stopName: stop.stopName,
        feedId: stop.feedId,
        lat: stop.lat,
        lon: stop.lon,
      });
      setFlyToTarget({
        lat: stop.lat,
        lon: stop.lon,
        altitude: 1_800,
        nonce: Date.now(),
      });
    },
    [handleSelectStop],
  );

  const vehicleMap = useMemo(() => {
    const map = new Map<string, VehicleRecord>();
    for (const v of vehicles) map.set(v.id, v);
    return map;
  }, [vehicles]);

  const selectedVehicle = useMemo(() => {
    if (!selectedId) return null;
    if (liveSelectedVehicle && liveSelectedVehicle.id === selectedId) {
      return liveSelectedVehicle;
    }
    return vehicleMap.get(selectedId) ?? null;
  }, [selectedId, liveSelectedVehicle, vehicleMap]);

  const handleFitRoute = useCallback(() => {
    if (!selectedRoute) return;
    const pts =
      selectedRoute.shape.length >= 2 ? selectedRoute.shape : selectedRoute.trail;
    if (pts.length < 2) return;
    setFollowSelected(false);
    setFitBoundsTarget({ points: pts, nonce: Date.now() });
  }, [selectedRoute]);

  const viewportCenter = useMemo(
    () => ({
      lat: (cameraBBox.minLat + cameraBBox.maxLat) / 2,
      lon: (cameraBBox.minLon + cameraBBox.maxLon) / 2,
    }),
    [cameraBBox],
  );

  const hoveredInfo: HoveredItemInfo | null = useMemo(() => {
    if (!hoverPick) return null;
    if (hoverPick.id.startsWith('stop::')) {
      const [, , rawStopName = '', rawCode = ''] = hoverPick.id.split('::');
      const stopName = decodeURIComponent(rawStopName);
      const stopCode = rawCode ? `#${decodeURIComponent(rawCode)}` : '';
      return {
        kind: 'stop',
        stopName,
        etaLabel: stopCode || undefined,
        x: hoverPick.x,
        y: hoverPick.y,
      };
    }
    if (hoverPick.id.startsWith('airport::')) {
      const [, rawApCode = '', rawApName = '', rawApCity = ''] = hoverPick.id.split('::');
      const iata = decodeURIComponent(rawApCode);
      const name = rawApName ? decodeURIComponent(rawApName) : `Aeroporto ${iata}`;
      const city = rawApCity ? decodeURIComponent(rawApCity) : '';
      return {
        kind: 'airport',
        iata,
        name,
        city,
        x: hoverPick.x,
        y: hoverPick.y,
      };
    }
    if (hoverPick.id.startsWith('fuel::')) {
      const [, rawStationId = '', rawBrand = '', rawName = '', rawPrice = ''] =
        hoverPick.id.split('::');
      const id = decodeURIComponent(rawStationId);
      const brand = rawBrand ? decodeURIComponent(rawBrand) : 'Distributore';
      const name = rawName ? decodeURIComponent(rawName) : brand;
      const priceLabel = rawPrice ? decodeURIComponent(rawPrice) : '';
      return {
        kind: 'fuel',
        id,
        brand,
        name,
        priceLabel: priceLabel || undefined,
        x: hoverPick.x,
        y: hoverPick.y,
      };
    }
    if (hoverPick.id.startsWith('webcam::')) {
      const [, rawWebcamId = '', rawTitle = '', rawCity = ''] = hoverPick.id.split('::');
      return {
        kind: 'webcam',
        id: decodeURIComponent(rawWebcamId),
        title: decodeURIComponent(rawTitle) || 'Webcam Live',
        city: rawCity ? decodeURIComponent(rawCity) : undefined,
        x: hoverPick.x,
        y: hoverPick.y,
      };
    }
    if (hoverPick.id.startsWith('parking::')) {
      const [, rawParkingId = '', rawName = '', rawCity = '', rawFreeLabel = ''] =
        hoverPick.id.split('::');
      return {
        kind: 'parking',
        id: decodeURIComponent(rawParkingId),
        name: decodeURIComponent(rawName) || 'Parcheggio',
        city: rawCity ? decodeURIComponent(rawCity) : 'Italia',
        freeLabel: rawFreeLabel ? decodeURIComponent(rawFreeLabel) : undefined,
        x: hoverPick.x,
        y: hoverPick.y,
      };
    }
    if (hoverPick.id.startsWith('micro::')) {
      const [, rawId = '', rawOperator = '', rawTitle = '', rawSubtitle = ''] =
        hoverPick.id.split('::');
      return {
        kind: 'micromobility',
        id: decodeURIComponent(rawId),
        operator: rawOperator ? decodeURIComponent(rawOperator) : 'Sharing',
        title: rawTitle ? decodeURIComponent(rawTitle) : 'Monopattino / Bici',
        subtitle: rawSubtitle ? decodeURIComponent(rawSubtitle) : undefined,
        x: hoverPick.x,
        y: hoverPick.y,
      };
    }
    if (hoverPick.id === selectedId) return null;
    const found = vehicleMap.get(hoverPick.id);
    if (!found) return null;
    return { kind: 'vehicle', vehicle: found, x: hoverPick.x, y: hoverPick.y };
  }, [hoverPick, selectedId, vehicleMap]);

  // When a railway station or bus/tram stop is selected, display ALL its routes on map
  // and isolate ONLY the trains/buses/trams operating on those routes.
  const stationRouteShapes = useMemo(() => {
    if (!selectedStop || !stopArrivals?.lineShapes || stopArrivals.lineShapes.length === 0) {
      return null;
    }
    if (!selectedStopLine) return stopArrivals.lineShapes;
    const upper = selectedStopLine.trim().toUpperCase();
    return stopArrivals.lineShapes.filter((s) => s.line.trim().toUpperCase() === upper);
  }, [selectedStop, stopArrivals?.lineShapes, selectedStopLine]);

  const stationWhitelistVehicleIds = useMemo(() => {
    if (!selectedStop || !stopArrivals) return null;
    if (selectedStopLine) {
      const upper = selectedStopLine.trim().toUpperCase();
      const set = new Set<string>();
      for (const ls of stopArrivals.lineShapes ?? []) {
        if (ls.line.trim().toUpperCase() === upper) {
          for (const vid of ls.vehicleIds) set.add(vid);
        }
      }
      for (const a of stopArrivals.arrivals) {
        if (a.line.trim().toUpperCase() === upper && a.vehicleId) {
          set.add(a.vehicleId);
        }
      }
      return set;
    }
    const ids = new Set<string>(stopArrivals.servingVehicleIds ?? []);
    for (const a of stopArrivals.arrivals) {
      if (a.vehicleId) ids.add(a.vehicleId);
    }
    return ids;
  }, [selectedStop, stopArrivals, selectedStopLine]);

  return (
    <main className="relative h-screen w-screen overflow-hidden bg-[#ffffff] select-none">
      <GlobeViewer
        mapStyle={mapStyle}
        onCameraChange={handleCameraChange}
        onSelectVehicle={handleSelectVehicle}
        onSelectStop={handleSelectStop}
        onSelectAirport={handleSelectAirport}
        onSelectFuelStation={handleSelectFuelStation}
        onSelectParking={handleSelectParking}
        onSelectMicromobility={handleSelectMicromobility}
        onSelectWebcam={handleSelectWebcam}
        onFuelCoordinateClick={handleFuelCoordinateClick}
        onMapCoordinateClick={handleMapCoordinateClick}
        onHoverPick={setHoverPick}
        onUserPanStart={handleUserPanStart}
        flyToTarget={flyToTarget}
        fitBoundsTarget={fitBoundsTarget}
      >
        {(map) => (
          <>
            <RouteLayer
              map={map}
              vehicle={selectedVehicle}
              route={selectedRoute}
              selectedStop={selectedStop}
              highlightedLineShape={highlightedLineShape}
              stationRouteShapes={stationRouteShapes}
              hasFocusedStopLine={Boolean(selectedStopLine)}
            />
            <AirportLayer
              map={map}
              bbox={cameraBBox}
              altitude={cameraAltitude}
              selectedAirportCode={selectedAirportCode}
            />
            <StopLayer
              map={map}
              bbox={cameraBBox}
              altitude={cameraAltitude}
              selectedStopId={selectedStop?.stopId ?? null}
            />
            <FuelLayer
              map={map}
              bbox={cameraBBox}
              altitude={cameraAltitude}
              visible={showFuel}
              fuelType={fuelType}
              selfOnly={fuelSelfOnly}
              selectedStationId={selectedFuelStation?.id ?? null}
              onStationsCache={handleStationsCache}
            />
            <ParkingLayer
              map={map}
              bbox={cameraBBox}
              altitude={cameraAltitude}
              visible={showParkings}
              selectedParkingId={selectedParking?.id ?? null}
              onParkingsCache={handleParkingsCache}
            />
            <MicromobilityLayer
              map={map}
              bbox={cameraBBox}
              altitude={cameraAltitude}
              visible={showMicromobility}
              selectedMicromobilityId={selectedMicromobility?.id ?? null}
              onMicromobilityCache={handleMicromobilityCache}
            />
            <WebcamLayer
              map={map}
              bbox={cameraBBox}
              altitude={cameraAltitude}
              visible={showWebcams}
              selectedWebcamId={selectedWebcam?.id ?? null}
              onWebcamsCache={handleWebcamsCache}
            />
            <VehicleLayer
              map={map}
              vehicles={vehicles}
              mapStyle={mapStyle}
              selectedId={selectedId}
              hoveredId={
                hoverPick &&
                !hoverPick.id.startsWith('stop::') &&
                !hoverPick.id.startsWith('airport::') &&
                !hoverPick.id.startsWith('fuel::') &&
                !hoverPick.id.startsWith('parking::') &&
                !hoverPick.id.startsWith('micro::') &&
                !hoverPick.id.startsWith('webcam::')
                  ? hoverPick.id
                  : null
              }
              followSelected={followSelected}
              show3dModels={show3dModels}
              showLabels={showMapLabels}
              whitelistVehicleIds={stationWhitelistVehicleIds}
              selectedRouteShape={selectedRoute?.shape ?? null}
              onLiveTelemetry={setLiveSelectedVehicle}
            />
          </>
        )}
      </GlobeViewer>

      <FilterHUD
        status={status}
        activeFilters={activeFilters}
        onToggleFilter={handleToggleFilter}
        onResetFilters={handleResetFilters}
        search={search}
        onSearchChange={setSearch}
        vehicles={vehicles}
        onSelectFromSearch={handleSelectFromSearch}
        onSelectStopFromSearch={handleSelectStopFromSearch}
        onSelectAirportFromSearch={handleSelectAirportFromSearch}
        onSelectFuelFromSearch={handleSelectFuelFromSearch}
        onSelectParkingFromSearch={handleSelectParkingFromSearch}
        showFuel={showFuel}
        showParkings={showParkings}
        showMicromobility={showMicromobility}
        showWebcams={showWebcams}
        fuelType={fuelType}
        fuelSelfOnly={fuelSelfOnly}
        onToggleFuel={() => setShowFuel((prev) => !prev)}
        onToggleParkings={() => setShowParkings((prev) => !prev)}
        onToggleMicromobility={() => setShowMicromobility((prev) => !prev)}
        onToggleWebcams={() => setShowWebcams((prev) => !prev)}
        onFuelTypeChange={setFuelType}
        onToggleFuelSelf={() => setFuelSelfOnly((prev) => !prev)}
        viewportCenter={viewportCenter}
        cameraAltitude={cameraAltitude}
        stats={stats}
        mapStyle={mapStyle}
        hasRightDrawer={Boolean(
          selectedVehicle || selectedStop || selectedAirportCode || selectedFuelStation,
        )}
        onMapStyleChange={setMapStyle}
        onFlyToPreset={handleFlyToPreset}
        show3dModels={show3dModels}
        showMapLabels={showMapLabels}
        onToggle3dModels={() => setShow3dModels((prev) => !prev)}
        onToggleMapLabels={() => setShowMapLabels((prev) => !prev)}
        onLocateMe={handleLocateMe}
        locatingUser={locatingUser}
      />

      <HoverTooltip info={hoveredInfo} />

      {selectedVehicle && (
        <TelemetryCard
          vehicle={selectedVehicle}
          route={selectedRoute}
          routeLoading={routeLoading}
          followSelected={followSelected}
          onToggleFollow={() => setFollowSelected((prev) => !prev)}
          onFitRoute={handleFitRoute}
          onSelectStop={(stop) => handleSelectStop(stop)}
          onSelectAirport={(code) => handleSelectAirport(code)}
          onClose={() => handleSelectVehicle(null)}
        />
      )}

      {selectedAirportCode && !selectedVehicle && !selectedStop && (
        <AirportBoardCard
          airportCode={selectedAirportCode}
          board={airportBoard}
          loading={airportBoardLoading}
          onSelectFlight={(vehicleId) => handleSelectVehicle(vehicleId)}
          onClose={() => handleSelectAirport(null)}
        />
      )}

      {selectedStop && (
        <StopArrivalsCard
          stop={selectedStop}
          data={stopArrivals}
          loading={stopArrivalsLoading}
          selectedLine={selectedStopLine}
          onSelectLine={handleSelectStopLine}
          onSelectStop={handleSelectStop}
          onSelectVehicle={(vehicleId) => {
            handleSelectStop(null);
            handleSelectVehicle(vehicleId);
          }}
          onClose={() => handleSelectStop(null)}
        />
      )}

      {selectedFuelStation && (
        <FuelStationCard
          station={selectedFuelStation}
          extractedAt={fuelExtractedAt}
          onClose={() => setSelectedFuelStation(null)}
        />
      )}

      {selectedWebcam && (
        <WebcamCard
          webcam={selectedWebcam}
          onUpdateWebcam={handleUpdateWebcam}
          onClose={() => setSelectedWebcam(null)}
        />
      )}

      {selectedParking && (
        <ParkingCard
          parking={selectedParking}
          onUpdateParking={handleUpdateParking}
          onClose={() => setSelectedParking(null)}
        />
      )}

      {selectedMicromobility && (
        <MicromobilityCard
          item={selectedMicromobility}
          onClose={() => setSelectedMicromobility(null)}
        />
      )}
    </main>
  );
}
