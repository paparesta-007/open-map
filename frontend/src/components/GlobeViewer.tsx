import { useEffect, useRef, useState } from 'react';
import * as Cesium from 'cesium';
import 'cesium/Build/Cesium/Widgets/widgets.css';
import type { BoundingBox, FitBoundsTarget, MapStyle, StopSelection } from '../types';
import { computeCameraBounds } from '../utils/cameraBounds';

const ENV_ION_TOKEN = (import.meta.env.VITE_CESIUM_ION_TOKEN || '').trim();
if (ENV_ION_TOKEN) {
  Cesium.Ion.defaultAccessToken = ENV_ION_TOKEN;
}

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
  children?: (viewer: Cesium.Viewer) => React.ReactNode;
}

function createBaseImageryLayer(style: MapStyle, hasIonToken: boolean): Cesium.ImageryLayer {
  if (hasIonToken) {
    return Cesium.ImageryLayer.fromProviderAsync(
      Cesium.createWorldImageryAsync({
        style:
          style === 'satellite'
            ? Cesium.IonWorldImageryStyle.AERIAL_WITH_LABELS
            : Cesium.IonWorldImageryStyle.ROAD,
      }),
    );
  }

  return new Cesium.ImageryLayer(
    new Cesium.UrlTemplateImageryProvider({
      url:
        style === 'satellite'
          ? 'https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'
          : 'https://services.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
      maximumLevel: 19,
      credit: 'Esri World Map',
    }),
  );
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
  const [viewer, setViewer] = useState<Cesium.Viewer | null>(null);
  const appliedMapStyleRef = useRef<MapStyle>(mapStyle);
  const osmBuildingsRef = useRef<Cesium.Cesium3DTileset | null>(null);
  const osmBuildingsLoadingRef = useRef(false);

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

    const ionToken = (import.meta.env.VITE_CESIUM_ION_TOKEN || '').trim();
    if (ionToken) {
      Cesium.Ion.defaultAccessToken = ionToken;
    }

    const initialStyle = appliedMapStyleRef.current;
    const initialLayer = createBaseImageryLayer(initialStyle, Boolean(ionToken));

    const cesiumViewer = new Cesium.Viewer(container, {
      animation: false,
      baseLayerPicker: false,
      fullscreenButton: false,
      geocoder: false,
      homeButton: false,
      infoBox: false,
      sceneModePicker: false,
      selectionIndicator: false,
      timeline: false,
      navigationHelpButton: false,
      skyBox: false,
      shouldAnimate: true,
      requestRenderMode: false,
      useBrowserRecommendedResolution: false,
      msaaSamples: 1,
      baseLayer: initialLayer,
      ...(ionToken
        ? { terrain: Cesium.Terrain.fromWorldTerrain() }
        : { terrainProvider: new Cesium.EllipsoidTerrainProvider() }),
    });

    cesiumViewer.resolutionScale = Math.min(window.devicePixelRatio || 1, 1.5);
    cesiumViewer.scene.backgroundColor = Cesium.Color.fromCssColorString('#f5f5f4');
    cesiumViewer.scene.globe.baseColor = Cesium.Color.fromCssColorString('#e7e5e4');
    cesiumViewer.scene.globe.enableLighting = false;
    cesiumViewer.scene.globe.depthTestAgainstTerrain = false;
    cesiumViewer.scene.globe.showGroundAtmosphere = true;
    cesiumViewer.scene.globe.maximumScreenSpaceError = 2.8;
    cesiumViewer.scene.globe.tileCacheSize = 200;
    if (cesiumViewer.scene.skyAtmosphere) {
      cesiumViewer.scene.skyAtmosphere.hueShift = 0;
      cesiumViewer.scene.skyAtmosphere.saturationShift = -0.65;
      cesiumViewer.scene.skyAtmosphere.brightnessShift = 0.25;
    }

    const controller = cesiumViewer.scene.screenSpaceCameraController;
    controller.inertiaSpin = 0.9;
    controller.inertiaTranslate = 0.9;
    controller.inertiaZoom = 0.84;
    controller.minimumZoomDistance = 150;
    controller.maximumZoomDistance = 24_000_000;

    cesiumViewer.camera.setView({
      destination: Cesium.Cartesian3.fromDegrees(11.8, 42.6, 1_550_000),
    });

    let debounceTimer: number | null = null;
    const emitBounds = () => {
      if (debounceTimer !== null) window.clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(() => {
        if (cesiumViewer.isDestroyed()) return;
        const { bbox, altitude } = computeCameraBounds(cesiumViewer);
        onCameraChangeRef.current(bbox, altitude);
      }, 180);
    };

    const removeMoveEnd = cesiumViewer.camera.moveEnd.addEventListener(emitBounds);
    const removeChanged = cesiumViewer.camera.changed.addEventListener(emitBounds);
    cesiumViewer.camera.percentageChanged = 0.12;

    const initial = computeCameraBounds(cesiumViewer);
    onCameraChangeRef.current(initial.bbox, initial.altitude);

    const handler = new Cesium.ScreenSpaceEventHandler(cesiumViewer.scene.canvas);
    let pointerDownPos: Cesium.Cartesian2 | null = null;

    handler.setInputAction((e: Cesium.ScreenSpaceEventHandler.PositionedEvent) => {
      pointerDownPos = Cesium.Cartesian2.clone(e.position);
    }, Cesium.ScreenSpaceEventType.LEFT_DOWN);

    handler.setInputAction(() => {
      pointerDownPos = null;
    }, Cesium.ScreenSpaceEventType.LEFT_UP);

    handler.setInputAction((movement: Cesium.ScreenSpaceEventHandler.PositionedEvent) => {
      const picked = cesiumViewer.scene.pick(movement.position);
      if (Cesium.defined(picked) && typeof picked.id === 'string') {
        if (picked.id.startsWith('stop::')) {
          const [, rawStopId = '', rawName = '', rawCode = '', rawFeedId = '', rawLat = '', rawLon = ''] =
            picked.id.split('::');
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
        } else if (picked.id.startsWith('airport::')) {
          const [, rawCode = ''] = picked.id.split('::');
          if (rawCode) {
            onSelectVehicleRef.current(null);
            onSelectStopRef.current?.(null);
            onSelectAirportRef.current?.(decodeURIComponent(rawCode).toUpperCase());
          }
        } else {
          onSelectAirportRef.current?.(null);
          onSelectVehicleRef.current(picked.id);
        }
      } else {
        onSelectVehicleRef.current(null);
        onSelectAirportRef.current?.(null);
        if (cesiumViewer.camera.positionCartographic.height < 25_000 && onMapCoordinateClickRef.current) {
          const ray = cesiumViewer.camera.getPickRay(movement.position);
          const cartesian = ray ? cesiumViewer.scene.globe.pick(ray, cesiumViewer.scene) : undefined;
          if (cartesian) {
            const carto = Cesium.Cartographic.fromCartesian(cartesian);
            onMapCoordinateClickRef.current(
              Cesium.Math.toDegrees(carto.latitude),
              Cesium.Math.toDegrees(carto.longitude),
            );
          } else {
            onSelectStopRef.current?.(null);
          }
        } else {
          onSelectStopRef.current?.(null);
        }
      }
    }, Cesium.ScreenSpaceEventType.LEFT_CLICK);

    let lastHoverMs = 0;
    handler.setInputAction((movement: Cesium.ScreenSpaceEventHandler.MotionEvent) => {
      if (
        pointerDownPos &&
        Cesium.Cartesian2.distance(pointerDownPos, movement.endPosition) > 8
      ) {
        pointerDownPos = null;
        onUserPanStartRef.current?.();
      }

      const now = performance.now();
      if (now - lastHoverMs < 45) return;
      lastHoverMs = now;

      const picked = cesiumViewer.scene.pick(movement.endPosition);
      if (Cesium.defined(picked) && typeof picked.id === 'string') {
        cesiumViewer.scene.canvas.style.cursor = 'pointer';
        onHoverPickRef.current({
          id: picked.id,
          x: movement.endPosition.x,
          y: movement.endPosition.y,
        });
      } else {
        cesiumViewer.scene.canvas.style.cursor = 'grab';
        onHoverPickRef.current(null);
      }
    }, Cesium.ScreenSpaceEventType.MOUSE_MOVE);

    setViewer(cesiumViewer);

    return () => {
      if (debounceTimer !== null) window.clearTimeout(debounceTimer);
      removeMoveEnd();
      removeChanged();
      handler.destroy();
      if (osmBuildingsRef.current) {
        if (!cesiumViewer.isDestroyed()) {
          cesiumViewer.scene.primitives.remove(osmBuildingsRef.current);
        }
        if (!osmBuildingsRef.current.isDestroyed()) {
          osmBuildingsRef.current.destroy();
        }
        osmBuildingsRef.current = null;
      }
      osmBuildingsLoadingRef.current = false;
      setViewer(null);
      if (!cesiumViewer.isDestroyed()) {
        cesiumViewer.destroy();
      }
    };
  }, []);

  // Swap imagery layers & manage 3D buildings tileset cleanly
  useEffect(() => {
    if (!viewer || viewer.isDestroyed()) return;

    if (appliedMapStyleRef.current !== mapStyle) {
      appliedMapStyleRef.current = mapStyle;
      const layers = viewer.imageryLayers;
      layers.removeAll(true);
      layers.add(createBaseImageryLayer(mapStyle, Boolean(ENV_ION_TOKEN)));
    }

    const want3d = mapStyle === '3d';
    if (osmBuildingsRef.current) {
      osmBuildingsRef.current.show = want3d;
    } else if (want3d && ENV_ION_TOKEN && !osmBuildingsLoadingRef.current) {
      osmBuildingsLoadingRef.current = true;
      void Cesium.createOsmBuildingsAsync()
        .then((tileset) => {
          if (viewer.isDestroyed()) {
            tileset.destroy();
            return;
          }
          tileset.style = new Cesium.Cesium3DTileStyle({
            color: "color('rgba(250, 250, 249, 0.95)')",
          });
          tileset.show = appliedMapStyleRef.current === '3d';
          viewer.scene.primitives.add(tileset);
          osmBuildingsRef.current = tileset;
        })
        .catch(() => {
          // Graceful fallback if Cesium Ion 3D buildings cannot be loaded
        })
        .finally(() => {
          osmBuildingsLoadingRef.current = false;
        });
    }

    // Gently tilt camera when enabling 3D buildings while zoomed in top-down
    if (want3d) {
      const alt = viewer.camera.positionCartographic.height;
      if (alt < 25_000 && viewer.camera.pitch < -1.15) {
        viewer.camera.flyTo({
          destination: viewer.camera.positionWC,
          orientation: {
            heading: viewer.camera.heading,
            pitch: Cesium.Math.toRadians(-38),
            roll: 0,
          },
          duration: 0.85,
        });
      }
    }
  }, [viewer, mapStyle]);

  useEffect(() => {
    if (!viewer || viewer.isDestroyed() || !flyToTarget) return;
    viewer.camera.flyTo({
      destination: Cesium.Cartesian3.fromDegrees(
        flyToTarget.lon,
        flyToTarget.lat,
        flyToTarget.altitude,
      ),
      duration: 1.2,
      easingFunction: Cesium.EasingFunction.CUBIC_IN_OUT,
    });
  }, [viewer, flyToTarget]);

  // Smoothly frame an entire route polyline on screen
  useEffect(() => {
    if (!viewer || viewer.isDestroyed() || !fitBoundsTarget) return;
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

    const latPad = Math.max(0.008, (maxLat - minLat) * 0.28);
    const lonPad = Math.max(0.01, (maxLon - minLon) * 0.28);

    const rect = Cesium.Rectangle.fromDegrees(
      Math.max(-180, minLon - lonPad),
      Math.max(-85, minLat - latPad),
      Math.min(180, maxLon + lonPad),
      Math.min(85, maxLat + latPad),
    );

    viewer.camera.flyTo({
      destination: rect,
      duration: 1.15,
      easingFunction: Cesium.EasingFunction.CUBIC_IN_OUT,
    });
  }, [viewer, fitBoundsTarget]);

  return (
    <div className="relative w-full h-full">
      <div ref={containerRef} className="w-full h-full" />
      {viewer && children ? children(viewer) : null}
    </div>
  );
}
