import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AirportBoardCard } from './components/AirportBoardCard';
import { AirportLayer } from './components/AirportLayer';
import { FilterHUD } from './components/FilterHUD';
import {
  GlobeViewer,
  type CameraTarget,
  type HoverPickEvent,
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
  fetchLineShape,
  lookupNearbyStop,
  useStopArrivals,
} from './hooks/useStopArrivals';
import { useVehicleRoute } from './hooks/useVehicleRoute';
import type {
  AirportPin,
  BoundingBox,
  FitBoundsTarget,
  HoveredItemInfo,
  MapStopPin,
  MapStyle,
  RegionPreset,
  SiblingStopInfo,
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
  const [includeSiblings, setIncludeSiblings] = useState(false);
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

  const { status, vehicles, stats, sendSubscription } = useLiveStream({
    bbox: INITIAL_ITALY_BBOX,
    altitude: 1_550_000,
    filters: activeFilters,
    search,
  });

  const { route: selectedRoute, loading: routeLoading } = useVehicleRoute(selectedId);
  const { data: stopArrivals, loading: stopArrivalsLoading } = useStopArrivals(
    selectedStop,
    includeSiblings,
  );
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
  }, [selectedId, selectedStop, selectedAirportCode, search]);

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
    } else {
      setIncludeSiblings(false);
    }
  }, []);

  const handleSwitchSiblingStop = useCallback((sib: SiblingStopInfo) => {
    setSelectedStop({
      stopId: sib.stopId,
      stopCode: sib.stopCode,
      stopName: sib.stopName,
      feedId: sib.feedId,
      lat: sib.lat,
      lon: sib.lon,
    });
    setSelectedStopLine(null);
    setHighlightedLineShape(null);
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
    async (lat: number, lon: number) => {
      const nearby = await lookupNearbyStop(lat, lon, 55);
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

  const handleSelectFromSearch = useCallback((vehicle: VehicleRecord) => {
    setSelectedId(vehicle.id);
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
  }, []);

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
            <VehicleLayer
              map={map}
              vehicles={vehicles}
              mapStyle={mapStyle}
              selectedId={selectedId}
              hoveredId={
                hoverPick &&
                !hoverPick.id.startsWith('stop::') &&
                !hoverPick.id.startsWith('airport::')
                  ? hoverPick.id
                  : null
              }
              followSelected={followSelected}
              whitelistVehicleIds={stationWhitelistVehicleIds}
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
        viewportCenter={viewportCenter}
        stats={stats}
        mapStyle={mapStyle}
        hasRightDrawer={Boolean(selectedVehicle || selectedStop || selectedAirportCode)}
        onMapStyleChange={setMapStyle}
        onFlyToPreset={handleFlyToPreset}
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
          includeSiblings={includeSiblings}
          onToggleIncludeSiblings={() => setIncludeSiblings((v) => !v)}
          onSelectLine={handleSelectStopLine}
          onSwitchSiblingStop={handleSwitchSiblingStop}
          onSelectVehicle={(vehicleId) => {
            handleSelectStop(null);
            handleSelectVehicle(vehicleId);
          }}
          onClose={() => handleSelectStop(null)}
        />
      )}
    </main>
  );
}
