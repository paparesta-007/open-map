import { memo, useEffect, useRef, useState } from 'react';
import type { GeoJSONSource, Map as MapLibreMap, SymbolLayerSpecification } from 'maplibre-gl';
import { snapBBoxToGrid } from '../utils/bboxSnap';
import { API_HTTP_BASE } from '../hooks/useStopArrivals';
import type { BoundingBox, ParkingRecord, ParkingsResponse } from '../types';
import {
  ensureOverlayAnchors,
  OVERLAY_ANCHORS,
  safeRemoveLayer,
  safeRemoveSource,
} from '../utils/mapStyles';
import { ensureStaticMapSprites } from '../utils/vehicleIcons';
import { getTightViewportBounds } from '../utils/cameraBounds';
import { selectParkingsForAltitude } from '../utils/parkingDensity';

const PARKING_SOURCE_ID = 'parking-source';
export const PARKING_PINS_LAYER_ID = 'parking-pins-layer';

const MAX_PARKING_ALTITUDE_M = 24_000;
const PARKING_LABEL_MAX_ALTITUDE_M = 2_600;
const EMPTY_FC: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };

export function buildParkingFeatures(
  parkings: ParkingRecord[],
  altitude: number,
  selectedParkingId?: string | null,
): GeoJSON.FeatureCollection {
  if (parkings.length === 0) return EMPTY_FC;
  const showLabels = altitude <= PARKING_LABEL_MAX_ALTITUDE_M;
  const baseScale = altitude < 3_500 ? 0.84 : altitude < 12_000 ? 0.72 : 0.58;
  return {
    type: 'FeatureCollection',
    features: parkings.map((p, idx) => {
      const isSelected = p.id === selectedParkingId;
      const freeLabel =
        p.freeSpots !== null
          ? p.freeSpots === 0
            ? 'Pieno'
            : `${p.freeSpots} lib.`
          : '';
      const shortName = p.name.length > 18 ? `${p.name.slice(0, 17)}…` : p.name;
      const pickId = [
        'parking',
        encodeURIComponent(p.id),
        encodeURIComponent(p.name),
        encodeURIComponent(p.city),
        encodeURIComponent(freeLabel),
      ].join('::');

      const labelText =
        isSelected || (showLabels && idx < 24)
          ? freeLabel
            ? `${shortName} (${freeLabel})`
            : shortName
          : '';

      return {
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [p.lon, p.lat] },
        properties: {
          pickId,
          id: p.id,
          sprite: `parking:${p.availability}`,
          iconScale: isSelected ? 0.96 : baseScale,
          isSelected: isSelected ? 1 : 0,
          labelText,
        },
      };
    }),
  };
}

export function buildParkingLayerSpec(): SymbolLayerSpecification {
  return {
    id: PARKING_PINS_LAYER_ID,
    type: 'symbol',
    source: PARKING_SOURCE_ID,
    minzoom: 11.2,
    layout: {
      'icon-image': ['get', 'sprite'],
      'icon-size': ['get', 'iconScale'],
      'icon-allow-overlap': true,
      'icon-ignore-placement': true,
      'text-field': ['get', 'labelText'],
      'text-font': ['Noto Sans Bold'],
      'text-size': 10,
      'text-offset': [0, 1.35],
      'text-anchor': 'top',
      'text-max-width': 12,
      'text-padding': 8,
      'text-optional': true,
      'text-allow-overlap': false,
      'symbol-sort-key': ['*', -1, ['get', 'isSelected']],
    },
    paint: {
      'text-color': '#1E3A8A',
      'text-halo-color': '#FFFFFF',
      'text-halo-width': 1.8,
    },
  };
}

interface ParkingLayerProps {
  map: MapLibreMap;
  visible: boolean;
  bbox: BoundingBox;
  altitude: number;
  selectedParkingId?: string | null;
  onParkingsCache?: (parkings: ParkingRecord[]) => void;
}

function ParkingLayerImpl({
  map,
  visible,
  bbox,
  altitude,
  selectedParkingId,
  onParkingsCache,
}: ParkingLayerProps) {
  const [parkings, setParkings] = useState<ParkingRecord[]>([]);
  const [pollTick, setPollTick] = useState(0);
  const emptyPollsRef = useRef(0);
  const fcRef = useRef<GeoJSON.FeatureCollection>(EMPTY_FC);
  const onCacheRef = useRef(onParkingsCache);
  onCacheRef.current = onParkingsCache;

  // Reset empty-poll backoff whenever camera bbox changes
  useEffect(() => {
    emptyPollsRef.current = 0;
  }, [bbox.minLat, bbox.maxLat, bbox.minLon, bbox.maxLon]);

  useEffect(() => {
    if (!visible || altitude > MAX_PARKING_ALTITUDE_M) return;
    const EMPTY_BACKOFF_MS = [3_000, 10_000, 30_000, 60_000];
    const delayMs =
      parkings.length === 0
        ? EMPTY_BACKOFF_MS[Math.min(emptyPollsRef.current, EMPTY_BACKOFF_MS.length - 1)]
        : 60_000;
    const timer = window.setTimeout(() => {
      if (parkings.length === 0) emptyPollsRef.current += 1;
      setPollTick((t) => t + 1);
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [visible, altitude, parkings.length, pollTick]);

  useEffect(() => {
    if (!visible || altitude > MAX_PARKING_ALTITUDE_M) {
      setParkings((prev) => (prev.length === 0 ? prev : []));
      return;
    }

    const fetchBounds = getTightViewportBounds(map, bbox, 0.2);
    if (
      fetchBounds.maxLat < 35 ||
      fetchBounds.minLat > 47.6 ||
      fetchBounds.maxLon < 6.4 ||
      fetchBounds.minLon > 19.0
    ) {
      setParkings((prev) => (prev.length === 0 ? prev : []));
      return;
    }

    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const snapped = snapBBoxToGrid(fetchBounds);
        const params = new URLSearchParams({
          ...snapped.params,
          max: altitude <= 4_000 ? '250' : '90',
        });

        const res = await fetch(`${API_HTTP_BASE}/api/parkings/bbox?${params.toString()}`, {
          signal: controller.signal,
        });
        if (!res.ok) return;
        const json = (await res.json()) as ParkingsResponse;
        if (!controller.signal.aborted) {
          const list = json.parkings ?? [];
          if (list.length > 0) {
            emptyPollsRef.current = 0;
            setParkings(list);
            onCacheRef.current?.(list);
          } else {
            setParkings((prev) => (prev.length === 0 ? prev : []));
          }
        }
      } catch {
        // Ignore transient or aborted fetch errors
      }
    }, 180);

    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [
    map,
    visible,
    altitude,
    bbox.minLat,
    bbox.maxLat,
    bbox.minLon,
    bbox.maxLon,
    pollTick,
  ]);

  useEffect(() => {
    let viewBounds: BoundingBox | null = null;
    try {
      const b = map.getBounds();
      viewBounds = {
        minLat: b.getSouth(),
        maxLat: b.getNorth(),
        minLon: b.getWest(),
        maxLon: b.getEast(),
      };
    } catch {
      viewBounds = bbox;
    }
    const visibleParkings = selectParkingsForAltitude(
      parkings,
      altitude,
      viewBounds,
      selectedParkingId,
    );
    fcRef.current = !visible
      ? EMPTY_FC
      : buildParkingFeatures(visibleParkings, altitude, selectedParkingId);

    if (visible && parkings.length > 0 && map.getStyle() && !map.getLayer(PARKING_PINS_LAYER_ID)) {
      try {
        ensureStaticMapSprites(map);
        ensureOverlayAnchors(map);
        if (!map.getSource(PARKING_SOURCE_ID)) {
          map.addSource(PARKING_SOURCE_ID, {
            type: 'geojson',
            data: fcRef.current,
            maxzoom: 14,
            buffer: 32,
          });
        }
        map.addLayer(buildParkingLayerSpec(), OVERLAY_ANCHORS.AIRPORTS);
      } catch {
        // Style may still be initializing; listener below handles it
      }
    }

    const src = map.getSource(PARKING_SOURCE_ID) as GeoJSONSource | undefined;
    if (src) {
      src.setData(fcRef.current);
    }
  }, [
    map,
    visible,
    parkings,
    altitude,
    selectedParkingId,
    bbox.minLat,
    bbox.maxLat,
    bbox.minLon,
    bbox.maxLon,
  ]);

  useEffect(() => {
    const syncLayers = () => {
      try {
        if (!map.getStyle()) return;
        ensureStaticMapSprites(map);
        ensureOverlayAnchors(map);

        if (!map.getSource(PARKING_SOURCE_ID)) {
          map.addSource(PARKING_SOURCE_ID, {
            type: 'geojson',
            data: fcRef.current,
            maxzoom: 14,
            buffer: 32,
          });
        }

        if (!map.getLayer(PARKING_PINS_LAYER_ID)) {
          map.addLayer(buildParkingLayerSpec(), OVERLAY_ANCHORS.AIRPORTS);
        }

        if (map.getLayer(PARKING_PINS_LAYER_ID)) {
          map.setLayoutProperty(PARKING_PINS_LAYER_ID, 'visibility', visible ? 'visible' : 'none');
        }

        const src = map.getSource(PARKING_SOURCE_ID) as GeoJSONSource | undefined;
        if (src) {
          src.setData(fcRef.current);
        }
      } catch (err) {
        console.warn('[ParkingLayer] Errore sincronizzazione layer:', err);
      }
    };

    const onIdleEnsure = () => {
      if (!map.getLayer(PARKING_PINS_LAYER_ID) || !map.getSource(PARKING_SOURCE_ID)) {
        syncLayers();
      }
    };

    const handleStyleData = () => {
      try {
        if (!map.getStyle()) return;
        if (!map.getSource(PARKING_SOURCE_ID) || !map.getLayer(PARKING_PINS_LAYER_ID)) {
          syncLayers();
        }
      } catch {
        // Ignore transient style errors during transitions
      }
    };

    if (map.getStyle()) {
      syncLayers();
    }
    map.on('style.load', syncLayers);
    map.on('styledata', handleStyleData);
    map.on('load', syncLayers);
    map.on('idle', onIdleEnsure);

    return () => {
      map.off('style.load', syncLayers);
      map.off('styledata', handleStyleData);
      map.off('load', syncLayers);
      map.off('idle', onIdleEnsure);
      safeRemoveLayer(map, PARKING_PINS_LAYER_ID);
      safeRemoveSource(map, PARKING_SOURCE_ID);
    };
  }, [map, visible]);

  return null;
}

export const ParkingLayer = memo(ParkingLayerImpl);
