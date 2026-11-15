import { useEffect, useRef, useState } from 'react';
import type { GeoJSONSource, Map as MapLibreMap } from 'maplibre-gl';
import type { BoundingBox, MapStopPin } from '../types';
import {
  ensureOverlayAnchors,
  OVERLAY_ANCHORS,
  safeRemoveLayer,
  safeRemoveSource,
} from '../utils/mapStyles';
import { ensureStaticMapSprites } from '../utils/vehicleIcons';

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
const STOP_LABEL_MAX_ALTITUDE_M = 1_750;
const RAIL_LABEL_MAX_ALTITUDE_M = 8_500;

const STOPS_SOURCE_ID = 'stops-source';
const STOPS_ICONS_LAYER_ID = 'stops-icons-layer';
const STOPS_LABELS_LAYER_ID = 'stops-labels-layer';

interface StopLayerProps {
  map: MapLibreMap;
  bbox: BoundingBox;
  altitude: number;
  selectedStopId: string | null;
  visible?: boolean;
}

const EMPTY_FC: GeoJSON.FeatureCollection = {
  type: 'FeatureCollection',
  features: [],
};

export function StopLayer({ map, bbox, altitude, selectedStopId, visible = true }: StopLayerProps) {
  const [stops, setStops] = useState<MapStopPin[]>([]);
  const fcRef = useRef<GeoJSON.FeatureCollection>(EMPTY_FC);

  useEffect(() => {
    if (!visible || altitude > RAIL_STATION_MAX_ALTITUDE_M) {
      setStops([]);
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
        if (!controller.signal.aborted) {
          setStops(json.stops ?? []);
        }
      } catch {
        // Ignore abort / transient errors
      }
    }, 180);

    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [bbox.minLat, bbox.maxLat, bbox.minLon, bbox.maxLon, altitude, visible]);

  useEffect(() => {
    const showStreetLabels = altitude <= STOP_LABEL_MAX_ALTITUDE_M;
    const showRailLabels = altitude <= RAIL_LABEL_MAX_ALTITUDE_M;

    const features: GeoJSON.Feature[] = [];
    for (let i = 0; i < stops.length; i++) {
      const s = stops[i];
      const isSelected = s.stopId === selectedStopId;
      const pickId = `stop::${encodeURIComponent(s.stopId)}::${encodeURIComponent(s.stopName)}::${encodeURIComponent(s.stopCode || '')}::${encodeURIComponent(s.feedId)}::${s.lat}::${s.lon}`;
      const wantsLabel =
        isSelected ||
        (showStreetLabels && i < 20) ||
        (s.vehicleType === 'train' && showRailLabels && i < 16);
      const rawLabel = s.stopName;
      const label = wantsLabel
        ? rawLabel.length > 22
          ? `${rawLabel.slice(0, 21)}…`
          : rawLabel
        : '';

      const isValidType = s.vehicleType in { aircraft: 1, train: 1, tram: 1, metro: 1, bus: 1, ship: 1 };
      const isItalianMetro =
        s.vehicleType === 'metro' &&
        (s.lat >= 36.4 && s.lat <= 47.2 && s.lon >= 6.5 && s.lon <= 18.8);
      const iconId = isItalianMetro
        ? 'stop:metro_it'
        : `stop:${isValidType ? s.vehicleType : 'bus'}`;

      features.push({
        type: 'Feature',
        geometry: {
          type: 'Point',
          coordinates: [s.lon, s.lat],
        },
        properties: {
          pickId,
          iconId,
          iconScale: isSelected ? 0.72 : isItalianMetro ? 0.58 : s.vehicleType === 'train' ? 0.56 : 0.48,
          label,
          isSelected: isSelected ? 1 : 0,
        },
      });
    }

    fcRef.current = { type: 'FeatureCollection', features };
    const src = map.getSource(STOPS_SOURCE_ID) as GeoJSONSource | undefined;
    if (src) {
      src.setData(fcRef.current);
    }
  }, [map, stops, altitude, selectedStopId]);

  useEffect(() => {
    const syncLayers = () => {
      ensureStaticMapSprites(map);
      ensureOverlayAnchors(map);

      if (!map.getSource(STOPS_SOURCE_ID)) {
        map.addSource(STOPS_SOURCE_ID, {
          type: 'geojson',
          data: fcRef.current,
        });
      }

      if (!map.getLayer(STOPS_ICONS_LAYER_ID)) {
        map.addLayer(
          {
            id: STOPS_ICONS_LAYER_ID,
            type: 'symbol',
            source: STOPS_SOURCE_ID,
            layout: {
              'icon-image': ['get', 'iconId'],
              'icon-size': ['get', 'iconScale'],
              'icon-allow-overlap': true,
              'icon-ignore-placement': true,
              'symbol-sort-key': ['*', -1, ['get', 'isSelected']],
            },
          },
          OVERLAY_ANCHORS.STOPS,
        );
      }

      if (!map.getLayer(STOPS_LABELS_LAYER_ID)) {
        map.addLayer(
          {
            id: STOPS_LABELS_LAYER_ID,
            type: 'symbol',
            source: STOPS_SOURCE_ID,
            minzoom: 12.2,
            filter: ['!=', ['get', 'label'], ''],
            layout: {
              'text-field': ['get', 'label'],
              'text-font': ['Noto Sans Bold'],
              'text-size': 10.2,
              'text-offset': [0, 1.35],
              'text-anchor': 'top',
              'text-optional': true,
              'text-allow-overlap': false,
              'text-padding': 8,
            },
            paint: {
              'text-color': '#171717',
              'text-halo-color': 'rgba(255,255,255,0.95)',
              'text-halo-width': 2.0,
              'text-halo-blur': 0.3,
            },
          },
          OVERLAY_ANCHORS.STOPS,
        );
      }
    };

    if (map.isStyleLoaded()) {
      syncLayers();
    }
    map.on('style.load', syncLayers);

    return () => {
      map.off('style.load', syncLayers);
      safeRemoveLayer(map, STOPS_LABELS_LAYER_ID);
      safeRemoveLayer(map, STOPS_ICONS_LAYER_ID);
      safeRemoveSource(map, STOPS_SOURCE_ID);
    };
  }, [map]);

  return null;
}
