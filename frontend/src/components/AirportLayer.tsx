import { useEffect, useRef, useState } from 'react';
import * as Cesium from 'cesium';
import { fetchAirportsInBounds } from '../hooks/useAirportBoard';
import type { AirportPin, BoundingBox } from '../types';
import { getAirportPinUrl } from '../utils/vehicleIcons';

const AIRPORT_VISIBLE_ALTITUDE_M = 1_850_000;
const AIRPORT_LABEL_ALTITUDE_M = 450_000;
const DEPTH_BYPASS_M = 2_500_000;

interface AirportLayerProps {
  viewer: Cesium.Viewer;
  bbox: BoundingBox;
  altitude: number;
  selectedAirportCode: string | null;
}

export function AirportLayer({
  viewer,
  bbox,
  altitude,
  selectedAirportCode,
}: AirportLayerProps) {
  const billboardsRef = useRef<Cesium.BillboardCollection | null>(null);
  const labelsRef = useRef<Cesium.LabelCollection | null>(null);
  const [airports, setAirports] = useState<AirportPin[]>([]);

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
    if (altitude > AIRPORT_VISIBLE_ALTITUDE_M) {
      setAirports([]);
      return;
    }

    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      const list = await fetchAirportsInBounds(bbox, controller.signal);
      if (!controller.signal.aborted) {
        setAirports(list);
      }
    }, 220);

    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [bbox.minLat, bbox.maxLat, bbox.minLon, bbox.maxLon, altitude]);

  useEffect(() => {
    const billboards = billboardsRef.current;
    const labels = labelsRef.current;
    if (!billboards || !labels || viewer.isDestroyed()) return;

    billboards.removeAll();
    labels.removeAll();

    if (airports.length === 0 || altitude > AIRPORT_VISIBLE_ALTITUDE_M) return;

    const pinUrl = getAirportPinUrl();
    const showLabel = altitude < AIRPORT_LABEL_ALTITUDE_M;
    const baseScale = altitude < 120_000 ? 0.50 : 0.40;
    const selectedUpper = (selectedAirportCode || '').toUpperCase();

    for (const ap of airports) {
      const entityId = `airport::${encodeURIComponent(ap.iata)}::${encodeURIComponent(ap.name)}::${ap.city ? encodeURIComponent(ap.city) : ''}`;
      const pos = Cesium.Cartesian3.fromDegrees(ap.lon, ap.lat, 35);
      const isSelected = selectedUpper === ap.iata || selectedUpper === ap.icao;

      billboards.add({
        id: entityId,
        position: pos,
        image: pinUrl,
        scale: isSelected ? baseScale * 1.28 : baseScale,
        verticalOrigin: Cesium.VerticalOrigin.CENTER,
        horizontalOrigin: Cesium.HorizontalOrigin.CENTER,
        disableDepthTestDistance: DEPTH_BYPASS_M,
      });

      if (showLabel || isSelected) {
        labels.add({
          id: entityId,
          position: pos,
          text: ap.iata,
          font: '700 11px Inter, system-ui, -apple-system, sans-serif',
          style: Cesium.LabelStyle.FILL,
          fillColor: Cesium.Color.fromCssColorString('#9F1239'),
          showBackground: true,
          backgroundColor: Cesium.Color.fromCssColorString('rgba(255, 255, 255, 0.95)'),
          backgroundPadding: new Cesium.Cartesian2(5, 2.5),
          pixelOffset: new Cesium.Cartesian2(0, 18),
          verticalOrigin: Cesium.VerticalOrigin.TOP,
          horizontalOrigin: Cesium.HorizontalOrigin.CENTER,
          disableDepthTestDistance: DEPTH_BYPASS_M,
        });
      }
    }
  }, [viewer, airports, altitude, selectedAirportCode]);

  return null;
}
