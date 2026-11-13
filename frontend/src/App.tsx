import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FilterHUD } from './components/FilterHUD';
import {
  GlobeViewer,
  type CameraTarget,
  type HoverPickEvent,
} from './components/GlobeViewer';
import { HoverTooltip } from './components/HoverTooltip';
import { RouteLayer } from './components/RouteLayer';
import { StopArrivalsCard } from './components/StopArrivalsCard';
import { TelemetryCard } from './components/TelemetryCard';
import { VehicleLayer } from './components/VehicleLayer';
import { ALL_VEHICLE_TYPES } from './config/theme';
import { useLiveStream } from './hooks/useLiveStream';
import { useStopArrivals } from './hooks/useStopArrivals';
import { useVehicleRoute } from './hooks/useVehicleRoute';
import type {
  BoundingBox,
  FitBoundsTarget,
  HoveredItemInfo,
  MapStyle,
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
  const [liveSelectedVehicle, setLiveSelectedVehicle] = useState<VehicleRecord | null>(null);
  const [hoverPick, setHoverPick] = useState<HoverPickEvent | null>(null);
  const [followSelected, setFollowSelected] = useState(false);
  const [flyToTarget, setFlyToTarget] = useState<CameraTarget | null>(null);
  const [fitBoundsTarget, setFitBoundsTarget] = useState<FitBoundsTarget | null>(null);

  const bboxRef = useRef<BoundingBox>(INITIAL_ITALY_BBOX);
  const altitudeRef = useRef<number>(1_550_000);

  const { status, vehicles, stats, sendSubscription } = useLiveStream({
    bbox: INITIAL_ITALY_BBOX,
    altitude: 1_550_000,
    filters: activeFilters,
    search,
  });

  const { route: selectedRoute, loading: routeLoading } = useVehicleRoute(selectedId);
  const { data: stopArrivals, loading: stopArrivalsLoading } = useStopArrivals(selectedStop);

  // Escape key closes active selection or clears search
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (selectedStop) {
          setSelectedStop(null);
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
  }, [selectedId, selectedStop, search]);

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
    if (!id) {
      setFollowSelected(false);
      setLiveSelectedVehicle(null);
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

  const hoveredInfo: HoveredItemInfo | null = useMemo(() => {
    if (!hoverPick) return null;
    if (hoverPick.id.startsWith('stop::')) {
      const [, , rawStopName = '', rawEta = ''] = hoverPick.id.split('::');
      const stopName = decodeURIComponent(rawStopName);
      const etaLabel = rawEta ? decodeURIComponent(rawEta) : '';
      return {
        kind: 'stop',
        stopName,
        etaLabel: etaLabel || undefined,
        x: hoverPick.x,
        y: hoverPick.y,
      };
    }
    if (hoverPick.id === selectedId) return null;
    const found = vehicleMap.get(hoverPick.id);
    if (!found) return null;
    return { kind: 'vehicle', vehicle: found, x: hoverPick.x, y: hoverPick.y };
  }, [hoverPick, selectedId, vehicleMap]);

  return (
    <main className="relative h-screen w-screen overflow-hidden bg-slate-100 select-none">
      <GlobeViewer
        mapStyle={mapStyle}
        onCameraChange={handleCameraChange}
        onSelectVehicle={handleSelectVehicle}
        onSelectStop={setSelectedStop}
        onHoverPick={setHoverPick}
        onUserPanStart={handleUserPanStart}
        flyToTarget={flyToTarget}
        fitBoundsTarget={fitBoundsTarget}
      >
        {(viewer) => (
          <>
            <RouteLayer
              viewer={viewer}
              vehicle={selectedVehicle}
              route={selectedRoute}
            />
            <VehicleLayer
              viewer={viewer}
              vehicles={vehicles}
              mapStyle={mapStyle}
              selectedId={selectedId}
              hoveredId={hoverPick && !hoverPick.id.startsWith('stop::') ? hoverPick.id : null}
              followSelected={followSelected}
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
        stats={stats}
        mapStyle={mapStyle}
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
          onClose={() => handleSelectVehicle(null)}
        />
      )}

      {selectedStop && (
        <StopArrivalsCard
          stop={selectedStop}
          data={stopArrivals}
          loading={stopArrivalsLoading}
          onSelectVehicle={(vehicleId) => {
            setSelectedStop(null);
            handleSelectVehicle(vehicleId);
          }}
          onClose={() => setSelectedStop(null)}
        />
      )}
    </main>
  );
}
