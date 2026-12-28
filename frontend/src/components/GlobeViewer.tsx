import { memo, useEffect, useRef, useState } from 'react';
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import type {
  BoundingBox,
  FitBoundsTarget,
  MapStyle,
  StopSelection,
  VehicleType,
} from '../types';
import { altitudeMetersToZoom, computeCameraBounds } from '../utils/cameraBounds';
import {
  applyLightGlobeAtmosphere,
  applySatelliteModeOnMap,
  ensureOverlayAnchors,
  optimize3dBuildingLayersOnMap,
  setBuilding3dVisibilityOnMap,
  suppressBaseTransitPoisOnMap,
  syncProjectionForZoom,
} from '../utils/mapStyles';
import { cleanupMapSpriteListeners, ensureStaticMapSprites } from '../utils/vehicleIcons';

export interface CameraTarget {
  lat: number;
  lon: number;
  altitude: number;
  nonce: number;
}

export interface HoverPickEvent {
  id: string;
  x: number;
  y: number;
}

export interface MapCoordinateClickQuery {
  lat: number;
  lon: number;
  name?: string;
  preferType?: VehicleType;
  radiusMeters?: number;
  isTransitPoi?: boolean;
}

interface GlobeViewerProps {
  mapStyle: MapStyle;
  onMapStyleChange?: (style: MapStyle) => void;
  onCameraChange: (bbox: BoundingBox, altitude: number) => void;
  onSelectVehicle: (vehicleId: string | null) => void;
  onSelectStop?: (stop: StopSelection | null) => void;
  onSelectAirport?: (code: string | null) => void;
  onSelectFuelStation?: (stationId: string | null) => void;
  onSelectParking?: (parkingId: string | null) => void;
  onSelectMicromobility?: (itemId: string | null) => void;
  onSelectWebcam?: (webcamId: string | null) => void;
  onSelectEverydayPoi?: (poiId: string | null) => void;
  onFuelCoordinateClick?: (lat: number, lon: number) => void;
  onMapCoordinateClick?: (query: MapCoordinateClickQuery) => void;
  mapPickActive?: boolean;
  onPickCoordinate?: (lat: number, lon: number, label?: string) => void;
  onHoverPick: (pick: HoverPickEvent | null) => void;
  onUserPanStart?: () => void;
  flyToTarget: CameraTarget | null;
  fitBoundsTarget: FitBoundsTarget | null;
  children?: (map: maplibregl.Map) => React.ReactNode;
}

const INTERACTIVE_LAYER_IDS = [
  'vehicles-icons-layer',
  'vehicles-circles-layer',
  'vehicles-badge-circles-layer',
  'vehicles-badge-texts-layer',
  'vehicles-labels-layer',
  'vehicles-dots-layer',
  'vehicles-3d-layer',
  'airports-icons-layer',
  'airports-labels-layer',
  'stops-icons-layer',
  'stops-labels-layer',
  'fuel-pins-layer',
  'fuel-labels-layer',
  'parking-pins-layer',
  'micromobility-pins-symbol',
  'everyday-poi-pins-layer',
  'webcam-pins-layer',
  'route-stops-layer',
];

const STOP_INTERACTIVE_LAYERS = new Set([
  'stops-icons-layer',
  'stops-labels-layer',
  'route-stops-layer',
]);

function isLayerQueryable(map: maplibregl.Map, layerId: string): boolean {
  if (!map.getLayer(layerId)) return false;
  try {
    return map.getLayoutProperty(layerId, 'visibility') !== 'none';
  } catch {
    return true;
  }
}

function queryTopInteractivePickId(
  map: maplibregl.Map,
  point: maplibregl.Point,
  hitRadiusPx = 5,
  stopHitRadiusPx = 1,
): string | null {
  const nonStopLayers = INTERACTIVE_LAYER_IDS.filter(
    (id) => !STOP_INTERACTIVE_LAYERS.has(id) && isLayerQueryable(map, id),
  );
  const stopLayers = INTERACTIVE_LAYER_IDS.filter(
    (id) => STOP_INTERACTIVE_LAYERS.has(id) && isLayerQueryable(map, id),
  );

  // Query vehicles, airports & overlays with comfortable click tolerance,
  // while stops require a direct hit on the rendered stop dot/label itself.
  const queryPickFromLayers = (layers: string[], radiusPx: number): string | null => {
    if (layers.length === 0) return null;
    const area: [maplibregl.PointLike, maplibregl.PointLike] = [
      [point.x - radiusPx, point.y - radiusPx],
      [point.x + radiusPx, point.y + radiusPx],
    ];
    const features = map.queryRenderedFeatures(area, { layers });
    for (const feat of features) {
      const pickId = feat.properties?.pickId;
      if (typeof pickId === 'string' && pickId.length > 0) {
        return pickId;
      }
    }
    return null;
  };

  return (
    queryPickFromLayers(nonStopLayers, hitRadiusPx) ??
    queryPickFromLayers(stopLayers, stopHitRadiusPx)
  );
}

function GlobeViewerImpl({
  mapStyle,
  onMapStyleChange,
  onCameraChange,
  onSelectVehicle,
  onSelectStop,
  onSelectAirport,
  onSelectFuelStation,
  onSelectParking,
  onSelectMicromobility,
  onSelectWebcam,
  onSelectEverydayPoi,
  onFuelCoordinateClick,
  onMapCoordinateClick,
  mapPickActive = false,
  onPickCoordinate,
  onHoverPick,
  onUserPanStart,
  flyToTarget,
  fitBoundsTarget,
  children,
}: GlobeViewerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [mapInstance, setMapInstance] = useState<maplibregl.Map | null>(null);
  const appliedMapStyleRef = useRef<MapStyle>(mapStyle);
  const programmaticPitchUntilRef = useRef<number>(0);

  const onMapStyleChangeRef = useRef(onMapStyleChange);
  const onCameraChangeRef = useRef(onCameraChange);
  const onSelectVehicleRef = useRef(onSelectVehicle);
  const onSelectStopRef = useRef(onSelectStop);
  const onSelectAirportRef = useRef(onSelectAirport);
  const onSelectFuelStationRef = useRef(onSelectFuelStation);
  const onSelectParkingRef = useRef(onSelectParking);
  const onSelectMicromobilityRef = useRef(onSelectMicromobility);
  const onSelectWebcamRef = useRef(onSelectWebcam);
  const onSelectEverydayPoiRef = useRef(onSelectEverydayPoi);
  const onFuelCoordinateClickRef = useRef(onFuelCoordinateClick);
  const onMapCoordinateClickRef = useRef(onMapCoordinateClick);
  const mapPickActiveRef = useRef(mapPickActive);
  const onPickCoordinateRef = useRef(onPickCoordinate);
  const onHoverPickRef = useRef(onHoverPick);
  const onUserPanStartRef = useRef(onUserPanStart);

  onMapStyleChangeRef.current = onMapStyleChange;
  onCameraChangeRef.current = onCameraChange;
  onSelectVehicleRef.current = onSelectVehicle;
  onSelectStopRef.current = onSelectStop;
  onSelectAirportRef.current = onSelectAirport;
  onSelectFuelStationRef.current = onSelectFuelStation;
  onSelectParkingRef.current = onSelectParking;
  onSelectMicromobilityRef.current = onSelectMicromobility;
  onSelectWebcamRef.current = onSelectWebcam;
  onSelectEverydayPoiRef.current = onSelectEverydayPoi;
  onFuelCoordinateClickRef.current = onFuelCoordinateClick;
  onMapCoordinateClickRef.current = onMapCoordinateClick;
  mapPickActiveRef.current = mapPickActive;
  onPickCoordinateRef.current = onPickCoordinate;
  onHoverPickRef.current = onHoverPick;
  onUserPanStartRef.current = onUserPanStart;

  useEffect(() => {
    if (!mapInstance) return;
    mapInstance.getCanvas().style.cursor = mapPickActive ? 'crosshair' : '';
  }, [mapInstance, mapPickActive]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const initialZoom = altitudeMetersToZoom(1_550_000, 42.6);
    const isInitialSatellite = appliedMapStyleRef.current === 'satellite';
    const isTouchDevice =
      typeof window !== 'undefined' &&
      Boolean(window.matchMedia?.('(pointer: coarse)').matches);
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    const maxPitchCap = isTouchDevice ? 64 : 75;
    const map = new maplibregl.Map({
      container,
      style: 'https://tiles.openfreemap.org/styles/liberty',
      center: [11.8, 42.6],
      zoom: initialZoom,
      pitch: appliedMapStyleRef.current === '3d' ? 48 : 0,
      bearing: 0,
      maxPitch: isInitialSatellite ? 0 : maxPitchCap,
      pixelRatio: Math.min(dpr, isTouchDevice ? 1.5 : 2),
      canvasContextAttributes: {
        antialias: !isTouchDevice && dpr <= 1.5,
        powerPreference: 'high-performance',
      },
      validateStyle: import.meta.env.DEV,
      refreshExpiredTiles: false,
      maxTileCacheZoomLevels: isTouchDevice ? 3 : 5,
      fadeDuration: 0,
      cancelPendingTileRequestsWhileZooming: true,
      renderWorldCopies: false,
      attributionControl: { compact: true },
    });

    let resizeRafId: number | null = null;
    const handleViewportResize = () => {
      if (destroyed || resizeRafId !== null) return;
      resizeRafId = window.requestAnimationFrame(() => {
        resizeRafId = null;
        if (!destroyed) map.resize();
      });
    };
    const resizeObserver =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(handleViewportResize) : null;
    resizeObserver?.observe(container);
    window.visualViewport?.addEventListener('resize', handleViewportResize);

    map.addControl(
      new maplibregl.NavigationControl({ showCompass: true, showZoom: true, visualizePitch: true }),
      'bottom-left',
    );
    map.addControl(
      new maplibregl.ScaleControl({ maxWidth: 120, unit: 'metric' }),
      'bottom-left',
    );

    let destroyed = false;

    const syncBuildingsWithPitch = () => {
      if (destroyed) return;
      const isSatellite = appliedMapStyleRef.current === 'satellite';
      const showBuildings =
        !isSatellite && (appliedMapStyleRef.current === '3d' || map.getPitch() > 8);
      setBuilding3dVisibilityOnMap(map, showBuildings);
    };

    const handlePitch = (ev: { originalEvent?: unknown }) => {
      if (destroyed) return;
      const now = Date.now();
      const currentPitch = map.getPitch();
      const isUserGesture = Boolean(ev?.originalEvent);
      if (isUserGesture || now >= programmaticPitchUntilRef.current) {
        if (appliedMapStyleRef.current === 'normal' && currentPitch >= 10 && isUserGesture) {
          appliedMapStyleRef.current = '3d';
          onMapStyleChangeRef.current?.('3d');
        } else if (appliedMapStyleRef.current === '3d' && currentPitch <= 3) {
          appliedMapStyleRef.current = 'normal';
          onMapStyleChangeRef.current?.('normal');
        }
      }
      syncBuildingsWithPitch();
    };

    const handleStyleLoad = () => {
      if (destroyed) return;
      applyLightGlobeAtmosphere(map);
      suppressBaseTransitPoisOnMap(map);
      map.setMaxPitch(appliedMapStyleRef.current === 'satellite' ? 0 : maxPitchCap);
      const showBuildings =
        appliedMapStyleRef.current !== 'satellite' &&
        (appliedMapStyleRef.current === '3d' || map.getPitch() > 8);
      optimize3dBuildingLayersOnMap(map, showBuildings);
      ensureStaticMapSprites(map);
      ensureOverlayAnchors(map);
      if (appliedMapStyleRef.current === 'satellite') {
        applySatelliteModeOnMap(map, true);
      }
    };

    map.on('style.load', handleStyleLoad);
    map.on('pitch', handlePitch);
    map.on('pitchend', handlePitch);

    let debounceTimer: number | null = null;
    let mapMovingTimer: number | null = null;
    const handleMoveStart = () => {
      if (mapMovingTimer !== null) {
        window.clearTimeout(mapMovingTimer);
        mapMovingTimer = null;
      }
      document.documentElement.classList.add('map-moving');
    };
    const handleMoveEndForBlur = () => {
      if (mapMovingTimer !== null) window.clearTimeout(mapMovingTimer);
      mapMovingTimer = window.setTimeout(() => {
        mapMovingTimer = null;
        document.documentElement.classList.remove('map-moving');
      }, 120);
    };
    const emitBounds = () => {
      if (debounceTimer !== null) window.clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(() => {
        if (destroyed) return;
        const { bbox, altitude } = computeCameraBounds(map);
        onCameraChangeRef.current(bbox, altitude);
      }, 150);
    };
    const handleZoomEnd = () => {
      if (!destroyed) syncProjectionForZoom(map);
      emitBounds();
    };

    map.on('movestart', handleMoveStart);
    map.on('moveend', () => {
      handleMoveEndForBlur();
      emitBounds();
    });
    map.on('zoomend', handleZoomEnd);
    map.on('dragstart', () => {
      onUserPanStartRef.current?.();
    });
    map.on('wheel', () => {
      onUserPanStartRef.current?.();
    });

    map.on('load', () => {
      if (destroyed) return;
      handleStyleLoad();
      const initial = computeCameraBounds(map);
      onCameraChangeRef.current(initial.bbox, initial.altitude);
    });

    map.on('click', (e) => {
      if (destroyed) return;
      if (mapPickActiveRef.current && onPickCoordinateRef.current) {
        onPickCoordinateRef.current(e.lngLat.lat, e.lngLat.lng);
        return;
      }
      const isTouch =
        typeof window !== 'undefined' &&
        Boolean(window.matchMedia?.('(pointer: coarse)').matches);
      const pickId = queryTopInteractivePickId(
        map,
        e.point,
        isTouch ? 14 : 5,
        isTouch ? 8 : 3,
      );

      if (pickId) {
        if (pickId.startsWith('stop::')) {
          const [, rawStopId = '', rawName = '', rawCode = '', rawFeedId = '', rawLat = '', rawLon = ''] =
            pickId.split('::');
          const lat = Number(rawLat);
          const lon = Number(rawLon);
          onSelectStopRef.current?.({
            stopId: decodeURIComponent(rawStopId),
            stopName: decodeURIComponent(rawName),
            stopCode: rawCode ? decodeURIComponent(rawCode) : undefined,
            feedId: rawFeedId ? decodeURIComponent(rawFeedId) : undefined,
            lat: Number.isFinite(lat) ? lat : undefined,
            lon: Number.isFinite(lon) ? lon : undefined,
          });
        } else if (pickId.startsWith('airport::')) {
          const [, rawCode = ''] = pickId.split('::');
          if (rawCode) {
            onSelectVehicleRef.current(null);
            onSelectStopRef.current?.(null);
            onSelectFuelStationRef.current?.(null);
            onSelectParkingRef.current?.(null);
            onSelectMicromobilityRef.current?.(null);
            onSelectAirportRef.current?.(decodeURIComponent(rawCode).toUpperCase());
          }
        } else if (pickId.startsWith('fuel::')) {
          const [, rawStationId = ''] = pickId.split('::');
          if (rawStationId) {
            onSelectVehicleRef.current(null);
            onSelectStopRef.current?.(null);
            onSelectAirportRef.current?.(null);
            onSelectParkingRef.current?.(null);
            onSelectMicromobilityRef.current?.(null);
            onSelectWebcamRef.current?.(null);
            onSelectFuelStationRef.current?.(decodeURIComponent(rawStationId));
          }
        } else if (pickId.startsWith('parking::')) {
          const [, rawParkingId = ''] = pickId.split('::');
          if (rawParkingId) {
            onSelectVehicleRef.current(null);
            onSelectStopRef.current?.(null);
            onSelectAirportRef.current?.(null);
            onSelectFuelStationRef.current?.(null);
            onSelectMicromobilityRef.current?.(null);
            onSelectWebcamRef.current?.(null);
            onSelectEverydayPoiRef.current?.(null);
            onSelectParkingRef.current?.(decodeURIComponent(rawParkingId));
          }
        } else if (pickId.startsWith('micro::')) {
          const [, rawMicroId = ''] = pickId.split('::');
          if (rawMicroId) {
            onSelectVehicleRef.current(null);
            onSelectStopRef.current?.(null);
            onSelectAirportRef.current?.(null);
            onSelectFuelStationRef.current?.(null);
            onSelectParkingRef.current?.(null);
            onSelectWebcamRef.current?.(null);
            onSelectEverydayPoiRef.current?.(null);
            onSelectMicromobilityRef.current?.(decodeURIComponent(rawMicroId));
          }
        } else if (pickId.startsWith('webcam::')) {
          const [, rawWebcamId = ''] = pickId.split('::');
          if (rawWebcamId) {
            onSelectVehicleRef.current(null);
            onSelectStopRef.current?.(null);
            onSelectAirportRef.current?.(null);
            onSelectFuelStationRef.current?.(null);
            onSelectParkingRef.current?.(null);
            onSelectMicromobilityRef.current?.(null);
            onSelectEverydayPoiRef.current?.(null);
            onSelectWebcamRef.current?.(decodeURIComponent(rawWebcamId));
          }
        } else if (pickId.startsWith('poi::')) {
          const [, rawPoiId = ''] = pickId.split('::');
          if (rawPoiId) {
            onSelectVehicleRef.current(null);
            onSelectStopRef.current?.(null);
            onSelectAirportRef.current?.(null);
            onSelectFuelStationRef.current?.(null);
            onSelectParkingRef.current?.(null);
            onSelectMicromobilityRef.current?.(null);
            onSelectWebcamRef.current?.(null);
            onSelectEverydayPoiRef.current?.(decodeURIComponent(rawPoiId));
          }
        } else {
          onSelectAirportRef.current?.(null);
          onSelectFuelStationRef.current?.(null);
          onSelectParkingRef.current?.(null);
          onSelectMicromobilityRef.current?.(null);
          onSelectWebcamRef.current?.(null);
          onSelectEverydayPoiRef.current?.(null);
          onSelectVehicleRef.current(pickId);
        }
        return;
      }

      onSelectVehicleRef.current(null);
      onSelectAirportRef.current?.(null);
      onSelectFuelStationRef.current?.(null);
      onSelectParkingRef.current?.(null);
      onSelectMicromobilityRef.current?.(null);
      onSelectWebcamRef.current?.(null);
      onSelectEverydayPoiRef.current?.(null);

      const { altitude } = computeCameraBounds(map);
      if (altitude < 65_000 && onMapCoordinateClickRef.current) {
        // Match base-map transit & railway icons/labels only when clicked directly under cursor (±3px)
        const hitBox: [maplibregl.PointLike, maplibregl.PointLike] = [
          [e.point.x - 3, e.point.y - 3],
          [e.point.x + 3, e.point.y + 3],
        ];
        const baseFeatures = map.queryRenderedFeatures(hitBox).filter((f) => {
          if (f.source !== 'openmaptiles') return false;
          const layerId = (f.layer?.id || '').toLowerCase();
          const cls = String(f.properties?.class || '').toLowerCase();
          const sub = String(f.properties?.subclass || '').toLowerCase();
          const inPoiLayer =
            f.sourceLayer === 'poi' ||
            f.sourceLayer === 'transportation_name' ||
            layerId.includes('poi') ||
            layerId.includes('rail') ||
            layerId.includes('station') ||
            layerId.includes('transit');
          if (!inPoiLayer) return false;
          return (
            cls === 'fuel' ||
            sub === 'fuel' ||
            cls === 'railway' ||
            cls === 'rail' ||
            cls === 'bus' ||
            sub === 'station' ||
            sub === 'halt' ||
            sub === 'light_rail' ||
            sub === 'tram_stop' ||
            sub === 'bus_stop' ||
            sub === 'bus_station' ||
            sub === 'subway' ||
            sub === 'railway'
          );
        });

        const poiFeat = baseFeatures[0];
        if (poiFeat) {
          const props = poiFeat.properties ?? {};
          const cls = String(props.class || '').toLowerCase();
          const sub = String(props.subclass || '').toLowerCase();
          const [lng, lat] =
            poiFeat.geometry?.type === 'Point'
              ? (poiFeat.geometry.coordinates as [number, number])
              : [e.lngLat.lng, e.lngLat.lat];

          if ((cls === 'fuel' || sub === 'fuel') && onFuelCoordinateClickRef.current) {
            onFuelCoordinateClickRef.current(lat, lng);
            return;
          }

          const isRailPoi =
            cls === 'railway' ||
            cls === 'rail' ||
            sub === 'station' ||
            sub === 'halt' ||
            sub === 'railway' ||
            sub === 'light_rail';
          const isSubwayPoi = sub === 'subway';
          const preferType: VehicleType | undefined = isRailPoi
            ? 'train'
            : isSubwayPoi
              ? 'metro'
              : undefined;
          const poiName = String(
            props.name || props['name:it'] || props['name:en'] || props['name:latin'] || '',
          ).trim();

          onMapCoordinateClickRef.current({
            lat,
            lon: lng,
            name: poiName || undefined,
            preferType,
            radiusMeters: isRailPoi ? 280 : isSubwayPoi ? 120 : 65,
            isTransitPoi: true,
          });
          return;
        }

        if (altitude < 45_000) {
          onMapCoordinateClickRef.current({
            lat: e.lngLat.lat,
            lon: e.lngLat.lng,
            isTransitPoi: false,
          });
          return;
        }
      }
      onSelectStopRef.current?.(null);
    });

    let lastHoverMs = 0;
    let lastHoverPickId: string | null = null;
    let lastHoverX = 0;
    let lastHoverY = 0;
    if (!isTouchDevice) {
      map.on('mousemove', (e) => {
        if (destroyed || mapPickActiveRef.current) return;
        if (
          (e.originalEvent && e.originalEvent.buttons !== 0) ||
          map.isMoving() ||
          map.isZooming() ||
          map.isRotating()
        ) {
          return;
        }
        const now = performance.now();
        if (now - lastHoverMs < 160) return;
        lastHoverMs = now;

        const pickId = queryTopInteractivePickId(map, e.point, 3);
        if (pickId) {
          if (
            pickId === lastHoverPickId &&
            Math.abs(e.point.x - lastHoverX) < 4 &&
            Math.abs(e.point.y - lastHoverY) < 4
          ) {
            return;
          }
          lastHoverPickId = pickId;
          lastHoverX = e.point.x;
          lastHoverY = e.point.y;
          map.getCanvas().style.cursor = 'pointer';
          onHoverPickRef.current({
            id: pickId,
            x: e.point.x,
            y: e.point.y,
          });
        } else if (lastHoverPickId !== null) {
          lastHoverPickId = null;
          map.getCanvas().style.cursor = 'grab';
          onHoverPickRef.current(null);
        }
      });
    }

    setMapInstance(map);

    return () => {
      destroyed = true;
      resizeObserver?.disconnect();
      window.visualViewport?.removeEventListener('resize', handleViewportResize);
      if (resizeRafId !== null) {
        window.cancelAnimationFrame(resizeRafId);
        resizeRafId = null;
      }
      if (debounceTimer !== null) window.clearTimeout(debounceTimer);
      if (mapMovingTimer !== null) window.clearTimeout(mapMovingTimer);
      document.documentElement.classList.remove('map-moving');
      cleanupMapSpriteListeners(map);
      setMapInstance(null);
      map.remove();
    };
  }, []);

  // Swap styles ('normal' | 'satellite' | '3d') & smoothly tilt camera for 3D buildings
  useEffect(() => {
    if (!mapInstance) return;
    const prevStyle = appliedMapStyleRef.current;
    if (prevStyle === mapStyle) return;
    appliedMapStyleRef.current = mapStyle;

    const wasSatellite = prevStyle === 'satellite';
    const isSatellite = mapStyle === 'satellite';
    const want3d = mapStyle === '3d';
    const currentPitch = mapInstance.getPitch();

    const isTouchDevice =
      typeof window !== 'undefined' &&
      Boolean(window.matchMedia?.('(pointer: coarse)').matches);
    const maxPitchCap = isTouchDevice ? 64 : 75;

    if (!wasSatellite && !isSatellite) {
      mapInstance.setMaxPitch(maxPitchCap);
      setBuilding3dVisibilityOnMap(mapInstance, want3d || currentPitch > 8);
      if (want3d && currentPitch < 18) {
        programmaticPitchUntilRef.current = Date.now() + 850;
        mapInstance.easeTo({ pitch: 48, duration: 700 });
      } else if (!want3d && currentPitch > 1) {
        programmaticPitchUntilRef.current = Date.now() + 700;
        mapInstance.easeTo({ pitch: 0, duration: 550 });
      }
      return;
    }

    // Zero-rebuild instant toggle between normal/3d and satellite
    mapInstance.setMaxPitch(isSatellite ? 0 : maxPitchCap);
    applySatelliteModeOnMap(mapInstance, isSatellite);
    setBuilding3dVisibilityOnMap(mapInstance, !isSatellite && (want3d || currentPitch > 8));
    if (want3d && currentPitch < 18) {
      programmaticPitchUntilRef.current = Date.now() + 850;
      mapInstance.easeTo({ pitch: 48, duration: 700 });
    } else if (!want3d && currentPitch > 1) {
      programmaticPitchUntilRef.current = Date.now() + 500;
      mapInstance.easeTo({ pitch: 0, duration: isSatellite ? 350 : 550 });
    }
  }, [mapInstance, mapStyle]);

  useEffect(() => {
    if (!mapInstance || !flyToTarget) return;
    const targetZoom = altitudeMetersToZoom(flyToTarget.altitude, flyToTarget.lat);
    mapInstance.flyTo({
      center: [flyToTarget.lon, flyToTarget.lat],
      zoom: targetZoom,
      duration: 950,
      essential: true,
    });
  }, [mapInstance, flyToTarget]);

  useEffect(() => {
    if (!mapInstance || !fitBoundsTarget) return;
    const pts = fitBoundsTarget.points;
    if (pts.length < 2) return;

    let minLat = 90;
    let maxLat = -90;
    let minLon = 180;
    let maxLon = -180;

    for (const [lat, lon] of pts) {
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
      if (lon < minLon) minLon = lon;
      if (lon > maxLon) maxLon = lon;
    }

    const isMobile = typeof window !== 'undefined' && window.innerWidth < 768;
    mapInstance.fitBounds(
      [
        [minLon, minLat],
        [maxLon, maxLat],
      ],
      {
        padding: isMobile
          ? {
              top: 104,
              bottom: Math.round(window.innerHeight * 0.46),
              left: 28,
              right: 28,
            }
          : { top: 80, bottom: 90, left: 70, right: 440 },
        maxZoom: 15.6,
        duration: 950,
      },
    );
  }, [mapInstance, fitBoundsTarget]);

  return (
    <div className="relative w-full h-full">
      <div ref={containerRef} className="w-full h-full" />
      {mapInstance && children ? children(mapInstance) : null}
    </div>
  );
}

export const GlobeViewer = memo(GlobeViewerImpl);
