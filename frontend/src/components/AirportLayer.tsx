import { memo, useEffect, useRef, useState } from 'react';
import type { GeoJSONSource, Map as MapLibreMap } from 'maplibre-gl';
import { fetchAirportsInBounds } from '../hooks/useAirportBoard';
import type { AirportPin, BoundingBox } from '../types';
import {
  ensureOverlayAnchors,
  OVERLAY_ANCHORS,
  safeRemoveLayer,
  safeRemoveSource,
} from '../utils/mapStyles';
import { ensureStaticMapSprites } from '../utils/vehicleIcons';

const AIRPORT_VISIBLE_ALTITUDE_M = 55_000;
const AIRPORT_LABEL_ALTITUDE_M = 8_500;

const AIRPORTS_SOURCE_ID = 'airports-source';
const AIRPORTS_ICONS_LAYER_ID = 'airports-icons-layer';
const AIRPORTS_LABELS_LAYER_ID = 'airports-labels-layer';

interface AirportLayerProps {
  map: MapLibreMap;
  bbox: BoundingBox;
  altitude: number;
  selectedAirportCode: string | null;
  visible?: boolean;
}

const EMPTY_FC: GeoJSON.FeatureCollection = {
  type: 'FeatureCollection',
  features: [],
};

function AirportLayerImpl({
  map,
  bbox,
  altitude,
  selectedAirportCode,
  visible = true,
}: AirportLayerProps) {
  const [airports, setAirports] = useState<AirportPin[]>([]);
  const fcRef = useRef<GeoJSON.FeatureCollection>(EMPTY_FC);

  useEffect(() => {
    if (!visible || altitude > AIRPORT_VISIBLE_ALTITUDE_M) {
      setAirports([]);
      return;
    }

    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      const list = await fetchAirportsInBounds(bbox, controller.signal);
      if (!controller.signal.aborted) {
        setAirports(list);
      }
    }, 200);

    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [bbox.minLat, bbox.maxLat, bbox.minLon, bbox.maxLon, altitude, visible]);

  useEffect(() => {
    const showLabel = altitude <= AIRPORT_LABEL_ALTITUDE_M;
    const baseScale = altitude < 18_000 ? 0.72 : 0.62;
    const selectedUpper = (selectedAirportCode || '').toUpperCase();

    const features: GeoJSON.Feature[] = airports.map((ap) => {
      const isSelected = selectedUpper === ap.iata || selectedUpper === ap.icao;
      const pickId = `airport::${encodeURIComponent(ap.iata)}::${encodeURIComponent(ap.name)}::${ap.city ? encodeURIComponent(ap.city) : ''}`;
      return {
        type: 'Feature',
        geometry: {
          type: 'Point',
          coordinates: [ap.lon, ap.lat],
        },
        properties: {
          pickId,
          iconScale: isSelected ? baseScale * 1.25 : baseScale,
          label: showLabel || isSelected ? ap.iata : '',
          isSelected: isSelected ? 1 : 0,
        },
      };
    });

    fcRef.current = { type: 'FeatureCollection', features };
    const src = map.getSource(AIRPORTS_SOURCE_ID) as GeoJSONSource | undefined;
    if (src) {
      src.setData(fcRef.current);
    }
  }, [map, airports, altitude, selectedAirportCode]);

  useEffect(() => {
    const syncLayers = () => {
      ensureStaticMapSprites(map);
      ensureOverlayAnchors(map);

      if (!map.getSource(AIRPORTS_SOURCE_ID)) {
        map.addSource(AIRPORTS_SOURCE_ID, {
          type: 'geojson',
          data: fcRef.current,
        });
      }

      if (!map.getLayer(AIRPORTS_ICONS_LAYER_ID)) {
        map.addLayer(
          {
            id: AIRPORTS_ICONS_LAYER_ID,
            type: 'symbol',
            source: AIRPORTS_SOURCE_ID,
            layout: {
              'icon-image': 'airport:pin',
              'icon-size': ['get', 'iconScale'],
              'icon-allow-overlap': true,
              'icon-ignore-placement': true,
            },
          },
          OVERLAY_ANCHORS.AIRPORTS,
        );
      }

      if (!map.getLayer(AIRPORTS_LABELS_LAYER_ID)) {
        map.addLayer(
          {
            id: AIRPORTS_LABELS_LAYER_ID,
            type: 'symbol',
            source: AIRPORTS_SOURCE_ID,
            filter: ['!=', ['get', 'label'], ''],
            layout: {
              'text-field': ['get', 'label'],
              'text-font': ['Noto Sans Bold'],
              'text-size': 11,
              'text-offset': [0, 1.45],
              'text-anchor': 'top',
              'text-allow-overlap': false,
              'text-optional': true,
            },
            paint: {
              'text-color': '#9F1239',
              'text-halo-color': 'rgba(255,255,255,0.96)',
              'text-halo-width': 2.2,
              'text-halo-blur': 0.2,
            },
          },
          OVERLAY_ANCHORS.AIRPORTS,
        );
      }
    };

    if (map.isStyleLoaded()) {
      syncLayers();
    }
    map.on('style.load', syncLayers);

    return () => {
      map.off('style.load', syncLayers);
      safeRemoveLayer(map, AIRPORTS_LABELS_LAYER_ID);
      safeRemoveLayer(map, AIRPORTS_ICONS_LAYER_ID);
      safeRemoveSource(map, AIRPORTS_SOURCE_ID);
    };
  }, [map]);

  return null;
}

export const AirportLayer = memo(AirportLayerImpl);
