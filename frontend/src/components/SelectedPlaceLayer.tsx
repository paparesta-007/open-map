import { memo, useEffect } from 'react';
import type { GeoJSONSource, Map as MapLibreMap } from 'maplibre-gl';
import type { PlaceSearchResult } from '../types';
import {
  ensureOverlayAnchors,
  OVERLAY_ANCHORS,
  safeRemoveLayer,
  safeRemoveSource,
} from '../utils/mapStyles';

const PLACE_SOURCE_ID = 'selected-place-source';
const PLACE_HALO_LAYER_ID = 'selected-place-halo-layer';
const PLACE_PIN_LAYER_ID = 'selected-place-pin-layer';
const PLACE_LABEL_LAYER_ID = 'selected-place-label-layer';
const PLACE_PIN_IMAGE_ID = 'selected-place-pin-sprite';

const EMPTY_FC: GeoJSON.FeatureCollection = {
  type: 'FeatureCollection',
  features: [],
};

let cachedPlacePinImage: { width: number; height: number; data: Uint8Array; dpr: number } | null =
  null;

function createLocationPinCanvas(dpr: number): HTMLCanvasElement {
  const logicalW = 36;
  const logicalH = 44;
  const canvas = document.createElement('canvas');
  canvas.width = logicalW * dpr;
  canvas.height = logicalH * dpr;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;
  ctx.scale(dpr / 2, dpr / 2);

  const w = 72;
  const cx = w / 2;
  const cy = 32;
  const r = 24;

  // Ground drop shadow
  ctx.save();
  ctx.fillStyle = 'rgba(15, 23, 42, 0.24)';
  ctx.beginPath();
  ctx.ellipse(cx, 79, 11, 4.2, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Outer teardrop pin path with crisp white border
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(cx, 77);
  ctx.bezierCurveTo(cx - 10, 62, cx - r, 46, cx - r, cy);
  ctx.arc(cx, cy, r, Math.PI, 0, false);
  ctx.bezierCurveTo(cx + r, 46, cx + 10, 62, cx, 77);
  ctx.closePath();

  const grad = ctx.createLinearGradient(cx, cy - r, cx, 77);
  grad.addColorStop(0, '#007AFF');
  grad.addColorStop(1, '#1D4ED8');
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.lineWidth = 3.2;
  ctx.strokeStyle = '#FFFFFF';
  ctx.stroke();

  // Inner white dot
  ctx.beginPath();
  ctx.arc(cx, cy, 9.2, 0, Math.PI * 2);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();

  ctx.beginPath();
  ctx.arc(cx, cy, 3.6, 0, Math.PI * 2);
  ctx.fillStyle = '#1D4ED8';
  ctx.fill();
  ctx.restore();

  return canvas;
}

function ensurePlacePinImage(map: MapLibreMap): void {
  if (map.hasImage(PLACE_PIN_IMAGE_ID)) return;
  const dpr = typeof window !== 'undefined' ? Math.min(3, Math.ceil(window.devicePixelRatio || 2)) : 2;
  if (!cachedPlacePinImage || cachedPlacePinImage.dpr !== dpr) {
    const canvas = createLocationPinCanvas(dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    cachedPlacePinImage = {
      width: canvas.width,
      height: canvas.height,
      data: new Uint8Array(imageData.data),
      dpr,
    };
  }
  map.addImage(
    PLACE_PIN_IMAGE_ID,
    {
      width: cachedPlacePinImage.width,
      height: cachedPlacePinImage.height,
      data: cachedPlacePinImage.data,
    },
    { pixelRatio: cachedPlacePinImage.dpr },
  );
}

export function buildSelectedPlaceGeoJson(
  place: PlaceSearchResult | null,
): GeoJSON.FeatureCollection {
  if (!place || place.stopId) {
    return EMPTY_FC;
  }
  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        geometry: {
          type: 'Point',
          coordinates: [place.lon, place.lat],
        },
        properties: {
          name: place.name,
        },
      },
    ],
  };
}

interface SelectedPlaceLayerProps {
  map: MapLibreMap;
  place: PlaceSearchResult | null;
}

function SelectedPlaceLayerImpl({ map, place }: SelectedPlaceLayerProps) {
  useEffect(() => {
    const data = buildSelectedPlaceGeoJson(place);

    const ensureLayers = () => {
      try {
        if (!ensureOverlayAnchors(map)) return;
        ensurePlacePinImage(map);

        if (!map.getSource(PLACE_SOURCE_ID)) {
          if (data.features.length === 0) return;
          map.addSource(PLACE_SOURCE_ID, {
            type: 'geojson',
            data,
          });
        } else {
          (map.getSource(PLACE_SOURCE_ID) as GeoJSONSource).setData(data);
        }

        if (!map.getLayer(PLACE_HALO_LAYER_ID)) {
          map.addLayer(
            {
              id: PLACE_HALO_LAYER_ID,
              type: 'circle',
              source: PLACE_SOURCE_ID,
              paint: {
                'circle-radius': 18,
                'circle-color': '#007AFF',
                'circle-opacity': 0.16,
                'circle-stroke-width': 1.5,
                'circle-stroke-color': '#007AFF',
                'circle-stroke-opacity': 0.35,
              },
            },
            OVERLAY_ANCHORS.VEHICLES,
          );
        }

        if (!map.getLayer(PLACE_PIN_LAYER_ID)) {
          map.addLayer({
            id: PLACE_PIN_LAYER_ID,
            type: 'symbol',
            source: PLACE_SOURCE_ID,
            layout: {
              'icon-image': PLACE_PIN_IMAGE_ID,
              'icon-size': 1,
              'icon-anchor': 'bottom',
              'icon-offset': [0, 3],
              'icon-allow-overlap': true,
              'icon-ignore-placement': true,
            },
          });
        }

        if (!map.getLayer(PLACE_LABEL_LAYER_ID)) {
          map.addLayer({
            id: PLACE_LABEL_LAYER_ID,
            type: 'symbol',
            source: PLACE_SOURCE_ID,
            layout: {
              'text-field': ['get', 'name'],
              'text-font': ['Noto Sans Bold'],
              'text-size': 12.5,
              'text-offset': [0, 0.85],
              'text-anchor': 'top',
              'text-max-width': 16,
              'text-allow-overlap': false,
            },
            paint: {
              'text-color': '#1D4ED8',
              'text-halo-color': 'rgba(255, 255, 255, 0.96)',
              'text-halo-width': 2.2,
            },
          });
        }
      } catch {
        // Style may still be initializing; event listeners below will retry.
      }
    };

    const handleStyleData = () => {
      try {
        if (!map.getStyle()) return;
        if (
          map.getSource(PLACE_SOURCE_ID) &&
          map.getLayer(PLACE_HALO_LAYER_ID) &&
          map.getLayer(PLACE_PIN_LAYER_ID) &&
          map.getLayer(PLACE_LABEL_LAYER_ID)
        ) {
          return;
        }
        ensureLayers();
      } catch {
        // Style may still be initializing
      }
    };

    ensureLayers();
    map.on('style.load', ensureLayers);
    map.on('styledata', handleStyleData);
    map.on('load', ensureLayers);

    return () => {
      map.off('style.load', ensureLayers);
      map.off('styledata', handleStyleData);
      map.off('load', ensureLayers);
      safeRemoveLayer(map, PLACE_LABEL_LAYER_ID);
      safeRemoveLayer(map, PLACE_PIN_LAYER_ID);
      safeRemoveLayer(map, PLACE_HALO_LAYER_ID);
      safeRemoveSource(map, PLACE_SOURCE_ID);
    };
  }, [map, place]);

  return null;
}

export const SelectedPlaceLayer = memo(SelectedPlaceLayerImpl);
