import { useEffect, useRef } from 'react';
import * as Cesium from 'cesium';
import type { BoundingBox, MapStopPin } from '../types';
import { getStopPinIconMap } from '../utils/vehicleIcons';

const HTTP_BASE =
  (import.meta.env.VITE_API_URL as string | undefined) ||
  ((import.meta.env.VITE_WS_URL as string | undefined)
    ? (import.meta.env.VITE_WS_URL as string)
        .replace(/^ws:/i, 'http:')
        .replace(/^wss:/i, 'https:')
        .replace(/\/ws\/?$/i, '')
    : 'http://localhost:4000');

const STOP_LAYER_MAX_ALTITUDE_M = 8_500;
const RAIL_STATION_MAX_ALTITUDE_M = 55_000;
const STOP_LABEL_MAX_ALTITUDE_M = 2_400;
const RAIL_LABEL_MAX_ALTITUDE_M = 12_000;
const DEPTH_BYPASS_M = 2_500_000;

interface StopLayerProps {
  viewer: Cesium.Viewer;
  bbox: BoundingBox;
  altitude: number;
  selectedStopId: string | null;
}

export function StopLayer({ viewer, bbox, altitude, selectedStopId }: StopLayerProps) {
  const billboardsRef = useRef<Cesium.BillboardCollection | null>(null);
  const labelsRef = useRef<Cesium.LabelCollection | null>(null);

  useEffect(() => {
    if (viewer.isDestroyed()) return;

    const billboards = new Cesium.BillboardCollection({ scene: viewer.scene });
    const labels = new Cesium.LabelCollection({ scene: viewer.scene });
    viewer.scene.primitives.add(billboards);
    viewer.scene.primitives.add(labels);

    billboardsRef.current = billboards;
    labelsRef.current = labels;

    return () => {
      if (!viewer.isDestroyed()) {
        viewer.scene.primitives.remove(billboards);
        viewer.scene.primitives.remove(labels);
      }
      billboardsRef.current = null;
      labelsRef.current = null;
    };
  }, [viewer]);

  useEffect(() => {
    const billboards = billboardsRef.current;
    const labels = labelsRef.current;
    if (!billboards || !labels || viewer.isDestroyed()) return;

    if (altitude > RAIL_STATION_MAX_ALTITUDE_M) {
      billboards.removeAll();
      labels.removeAll();
      return;
    }

    const onlyTrainStations = altitude > STOP_LAYER_MAX_ALTITUDE_M;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const params = new URLSearchParams({
          minLat: bbox.minLat.toFixed(5),
          maxLat: bbox.maxLat.toFixed(5),
          minLon: bbox.minLon.toFixed(5),
          maxLon: bbox.maxLon.toFixed(5),
        });
        if (onlyTrainStations) {
          params.set('onlyTrainStations', 'true');
        }
        const res = await fetch(`${HTTP_BASE}/api/stops/bbox?${params.toString()}`, {
          signal: controller.signal,
        });
        if (!res.ok) return;
        const json = (await res.json()) as { stops?: MapStopPin[] };
        const stops = json.stops ?? [];

        if (viewer.isDestroyed() || !billboardsRef.current || !labelsRef.current) return;

        billboards.removeAll();
        labels.removeAll();

        const icons = getStopPinIconMap();
        const scratchCarto = new Cesium.Cartographic();
        const showStreetLabels = altitude <= STOP_LABEL_MAX_ALTITUDE_M;
        const showRailLabels = altitude <= RAIL_LABEL_MAX_ALTITUDE_M;

        for (let i = 0; i < stops.length; i++) {
          const s = stops[i];
          Cesium.Cartographic.fromDegrees(s.lon, s.lat, 0, scratchCarto);
          const ground = Math.max(0, viewer.scene.globe.getHeight(scratchCarto) ?? 0);
          const pos = Cesium.Cartesian3.fromDegrees(s.lon, s.lat, ground + 8);
          const isSelected = s.stopId === selectedStopId;
          const pickId = `stop::${encodeURIComponent(s.stopId)}::${encodeURIComponent(s.stopName)}::${encodeURIComponent(s.stopCode || '')}::${encodeURIComponent(s.feedId)}::${s.lat}::${s.lon}`;

          billboards.add({
            id: pickId,
            position: pos,
            image: icons[s.vehicleType] ?? icons.bus,
            scale: isSelected ? 0.44 : s.vehicleType === 'train' ? 0.36 : 0.32,
            verticalOrigin: Cesium.VerticalOrigin.CENTER,
            horizontalOrigin: Cesium.HorizontalOrigin.CENTER,
            disableDepthTestDistance: DEPTH_BYPASS_M,
          });

          const wantsLabel =
            isSelected || (showStreetLabels && i < 45) || (s.vehicleType === 'train' && showRailLabels && i < 25);
          if (wantsLabel) {
            const labelText = s.stopCode ? `${s.stopName} (#${s.stopCode})` : s.stopName;
            labels.add({
              id: pickId,
              position: pos,
              text: labelText.length > 26 ? `${labelText.slice(0, 25)}…` : labelText,
              font: isSelected
                ? '600 11px Inter, system-ui, sans-serif'
                : '500 10px Inter, system-ui, sans-serif',
              fillColor: Cesium.Color.fromCssColorString('#171717'),
              showBackground: true,
              backgroundColor: Cesium.Color.fromCssColorString(
                isSelected ? 'rgba(255,255,255,0.96)' : 'rgba(255,255,255,0.84)',
              ),
              backgroundPadding: new Cesium.Cartesian2(4, 2),
              pixelOffset: new Cesium.Cartesian2(0, 14),
              verticalOrigin: Cesium.VerticalOrigin.TOP,
              horizontalOrigin: Cesium.HorizontalOrigin.CENTER,
              disableDepthTestDistance: DEPTH_BYPASS_M,
            });
          }
        }
      } catch {
        // Ignore abort / network errors
      }
    }, 220);

    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [
    viewer,
    bbox.minLat,
    bbox.maxLat,
    bbox.minLon,
    bbox.maxLon,
    altitude,
    selectedStopId,
  ]);

  return null;
}
