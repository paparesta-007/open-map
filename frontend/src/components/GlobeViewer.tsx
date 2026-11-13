import { useEffect, useRef, useState } from 'react';
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import type { BoundingBox, FitBoundsTarget, MapStyle, StopSelection } from '../types';
import { altitudeMetersToZoom, computeCameraBounds } from '../utils/cameraBounds';
import {
  applyLightGlobeAtmosphere,
  ensureOverlayAnchors,
  resolveMapLibreStyle,
} from '../utils/mapStyles';
import { ensureStaticMapSprites } from '../utils/vehicleIcons';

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

interface GlobeViewerProps {
  mapStyle: MapStyle;
  onCameraChange: (bbox: BoundingBox, altitude: number) => void;
  onSelectVehicle: (vehicleId: string | null) => void;
  onSelectStop?: (stop: StopSelection | null) => void;
  onSelectAirport?: (code: string | null) => void;
  onMapCoordinateClick?: (lat: number, lon: number) => void;
  onHoverPick: (pick: HoverPickEvent | null) => void;
  onUserPanStart?: () => void;
  flyToTarget: CameraTarget | null;
  fitBoundsTarget: FitBoundsTarget | null;
  children?: (map: maplibregl.Map) => React.ReactNode;
}

const INTERACTIVE_LAYER_IDS = [
  'vehicles-icons-layer',
  'vehicles-circles-layer',
  'vehicles-labels-layer',
  'vehicles-dots-layer',
  'vehicles-3d-layer',
  'airports-icons-layer',
  'airports-labels-layer',
  'stops-icons-layer',
  'stops-labels-layer',
  'route-stops-layer',
];

function queryTopInteractivePickId(
  map: maplibregl.Map,
  point: maplibregl.Point,
): string | null {
  const activeLayers = INTERACTIVE_LAYER_IDS.filter((id) => Boolean(map.getLayer(id)));
  if (activeLayers.length === 0) return null;

  const features = map.queryRenderedFeatures(point, { layers: activeLayers });
  for (const feat of features) {
    const pickId = feat.properties?.pickId;
    if (typeof pickId === 'string' && pickId.length > 0) {
      return pickId;
    }
  }
  return null;
}

export function GlobeViewer({
  mapStyle,
  onCameraChange,
  onSelectVehicle,
  onSelectStop,
  onSelectAirport,
  onMapCoordinateClick,
  onHoverPick,
  onUserPanStart,
  flyToTarget,
  fitBoundsTarget,
  children,
}: GlobeViewerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [mapInstance, setMapInstance] = useState<maplibregl.Map | null>(null);
  const appliedMapStyleRef = useRef<MapStyle>(mapStyle);

  const onCameraChangeRef = useRef(onCameraChange);
  const onSelectVehicleRef = useRef(onSelectVehicle);
  const onSelectStopRef = useRef(onSelectStop);
  const onSelectAirportRef = useRef(onSelectAirport);
  const onMapCoordinateClickRef = useRef(onMapCoordinateClick);
  const onHoverPickRef = useRef(onHoverPick);
  const onUserPanStartRef = useRef(onUserPanStart);

  onCameraChangeRef.current = onCameraChange;
  onSelectVehicleRef.current = onSelectVehicle;
  onSelectStopRef.current = onSelectStop;
  onSelectAirportRef.current = onSelectAirport;
  onMapCoordinateClickRef.current = onMapCoordinateClick;
  onHoverPickRef.current = onHoverPick;
  onUserPanStartRef.current = onUserPanStart;

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const initialZoom = altitudeMetersToZoom(1_550_000, 42.6);
    const map = new maplibregl.Map({
      container,
      style: 'https://tiles.openfreemap.org/styles/liberty',
      center: [11.8, 42.6],
      zoom: initialZoom,
      pitch: appliedMapStyleRef.current === '3d' ? 48 : 0,
      bearing: 0,
      maxPitch: 75,
      pixelRatio: Math.min(window.devicePixelRatio || 1, 2),
      attributionControl: { compact: true },
    });

    map.addControl(
      new maplibregl.NavigationControl({ showCompass: true, showZoom: true, visualizePitch: true }),
      'bottom-left',
    );

    let destroyed = false;

    const handleStyleLoad = () => {
      if (destroyed) return;
      applyLightGlobeAtmosphere(map);
      if (appliedMapStyleRef.current === 'normal' && map.getLayer('building-3d')) {
        try {
          map.setLayoutProperty('building-3d', 'visibility', 'none');
        } catch {
          // Ignore if layer is absent in fallback styles
        }
      }
      ensureStaticMapSprites(map);
      ensureOverlayAnchors(map);
    };

    map.on('style.load', handleStyleLoad);

    let debounceTimer: number | null = null;
    const emitBounds = () => {
      if (debounceTimer !== null) window.clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(() => {
        if (destroyed) return;
        const { bbox, altitude } = computeCameraBounds(map);
        onCameraChangeRef.current(bbox, altitude);
      }, 150);
    };

    map.on('moveend', emitBounds);
    map.on('zoomend', emitBounds);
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
      const pickId = queryTopInteractivePickId(map, e.point);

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
            onSelectAirportRef.current?.(decodeURIComponent(rawCode).toUpperCase());
          }
        } else {
          onSelectAirportRef.current?.(null);
          onSelectVehicleRef.current(pickId);
        }
        return;
      }

      onSelectVehicleRef.current(null);
      onSelectAirportRef.current?.(null);

      const { altitude } = computeCameraBounds(map);
      if (altitude < 25_000 && onMapCoordinateClickRef.current) {
        // Also check base-map transit POIs (rail/metro/bus labels on OpenFreeMap vector tiles) for exact coordinates
        const baseFeatures = map.queryRenderedFeatures(e.point).filter(
          (f) =>
            f.source === 'openmaptiles' &&
            (f.sourceLayer === 'poi' || f.sourceLayer === 'transportation_name') &&
            (f.properties?.class === 'railway' ||
              f.properties?.class === 'bus' ||
              f.properties?.subclass === 'station' ||
              f.properties?.subclass === 'halt' ||
              f.properties?.subclass === 'tram_stop' ||
              f.properties?.subclass === 'bus_stop' ||
              f.properties?.subclass === 'subway'),
        );
        const poiFeat = baseFeatures[0];
        if (poiFeat?.geometry?.type === 'Point') {
          const [lng, lat] = poiFeat.geometry.coordinates as [number, number];
          onMapCoordinateClickRef.current(lat, lng);
          return;
        }
        onMapCoordinateClickRef.current(e.lngLat.lat, e.lngLat.lng);
      } else {
        onSelectStopRef.current?.(null);
      }
    });

    let lastHoverMs = 0;
    map.on('mousemove', (e) => {
      if (destroyed) return;
      const now = performance.now();
      if (now - lastHoverMs < 40) return;
      lastHoverMs = now;

      const pickId = queryTopInteractivePickId(map, e.point);
      if (pickId) {
        map.getCanvas().style.cursor = 'pointer';
        onHoverPickRef.current({
          id: pickId,
          x: e.point.x,
          y: e.point.y,
        });
      } else {
        map.getCanvas().style.cursor = 'grab';
        onHoverPickRef.current(null);
      }
    });

    setMapInstance(map);

    return () => {
      destroyed = true;
      if (debounceTimer !== null) window.clearTimeout(debounceTimer);
      setMapInstance(null);
      map.remove();
    };
  }, []);

  // Swap styles ('normal' | 'satellite' | '3d') & smoothly tilt camera for 3D buildings
  useEffect(() => {
    if (!mapInstance) return;
    if (appliedMapStyleRef.current === mapStyle) return;
    appliedMapStyleRef.current = mapStyle;

    let cancelled = false;
    void resolveMapLibreStyle(mapStyle).then((spec) => {
      if (cancelled) return;
      mapInstance.setStyle(spec);
      const want3d = mapStyle === '3d';
      const currentPitch = mapInstance.getPitch();
      if (want3d && currentPitch < 18) {
        mapInstance.easeTo({ pitch: 48, duration: 700 });
      } else if (!want3d && currentPitch > 5) {
        mapInstance.easeTo({ pitch: 0, duration: 550 });
      }
    });

    return () => {
      cancelled = true;
    };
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

    mapInstance.fitBounds(
      [
        [minLon, minLat],
        [maxLon, maxLat],
      ],
      {
        padding: { top: 80, bottom: 90, left: 70, right: 420 },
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
