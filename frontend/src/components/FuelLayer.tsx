import { useEffect, useRef, useState } from 'react';
import type { GeoJSONSource, Map as MapLibreMap } from 'maplibre-gl';
import { API_HTTP_BASE } from '../hooks/useStopArrivals';
import type { BoundingBox, FuelStationRecord, FuelStationsResponse } from '../types';
import {
  ensureOverlayAnchors,
  OVERLAY_ANCHORS,
  safeRemoveLayer,
  safeRemoveSource,
} from '../utils/mapStyles';
import { ensureStaticMapSprites, resolveFuelBrandSpriteId } from '../utils/vehicleIcons';

const FUEL_VISIBLE_ALTITUDE_M = 6_000;

const FUEL_SOURCE_ID = 'fuel-stations-source';
const FUEL_PINS_LAYER_ID = 'fuel-pins-layer';

const EMPTY_FC: GeoJSON.FeatureCollection = {
  type: 'FeatureCollection',
  features: [],
};

interface FuelLayerProps {
  map: MapLibreMap;
  bbox: BoundingBox;
  altitude: number;
  visible: boolean;
  fuelType: string;
  selfOnly: boolean;
  selectedStationId: string | null;
  onStationsCache?: (stations: FuelStationRecord[], extractedAt?: string) => void;
}

function pickPrimaryPrice(
  station: FuelStationRecord,
  fuelType: string,
  selfOnly: boolean,
): { price: number; fuel: string; isSelf: boolean } | null {
  const ft = fuelType.trim().toLowerCase();
  let best: { price: number; fuel: string; isSelf: boolean } | null = null;
  for (const p of station.prices) {
    if (selfOnly && !p.isSelf) continue;
    if (ft && !p.fuel.toLowerCase().includes(ft)) continue;
    if (!best || (p.isSelf && !best.isSelf) || p.price < best.price) {
      best = p;
    }
  }
  if (!best && !selfOnly) {
    for (const p of station.prices) {
      if (ft && !p.fuel.toLowerCase().includes(ft)) continue;
      if (!best || p.price < best.price) best = p;
    }
  }
  return best ?? station.prices[0] ?? null;
}

function pickBestFuelPrice(
  station: FuelStationRecord,
  matcher: RegExp,
  selfOnly: boolean,
): number | null {
  let best: { price: number; isSelf: boolean } | null = null;
  for (const p of station.prices) {
    if (selfOnly && !p.isSelf) continue;
    if (!matcher.test(p.fuel)) continue;
    if (!best || (p.isSelf && !best.isSelf) || p.price < best.price) {
      best = p;
    }
  }
  if (!best && !selfOnly) {
    for (const p of station.prices) {
      if (!matcher.test(p.fuel)) continue;
      if (!best || p.price < best.price) best = p;
    }
  }
  return best ? best.price : null;
}

function formatFuelLabelParts(
  station: FuelStationRecord,
  fuelType: string,
  selfOnly: boolean,
): {
  brandLabel: string;
  dieselText: string;
  sepText: string;
  petrolText: string;
  gplText: string;
  hoverSummary: string;
} {
  const benzina = pickBestFuelPrice(station, /^benzina$/i, selfOnly);
  const gasolio = pickBestFuelPrice(station, /^gasolio$/i, selfOnly);
  const gpl = pickBestFuelPrice(station, /^gpl$/i, selfOnly);

  let dieselText = gasolio !== null ? gasolio.toFixed(3) : '';
  let petrolText = benzina !== null ? benzina.toFixed(3) : '';

  if (!dieselText && !petrolText && gpl === null) {
    const fallback = pickPrimaryPrice(station, fuelType, selfOnly);
    if (fallback) {
      if (/gasolio|diesel/i.test(fallback.fuel)) {
        dieselText = fallback.price.toFixed(3);
      } else {
        petrolText = fallback.price.toFixed(3);
      }
    }
  }

  const sepText = dieselText && petrolText ? ' · ' : '';
  const gplText = gpl !== null ? `\nGPL ${gpl.toFixed(3)}` : '';

  const rawBrand = (station.brand || station.name || 'Distributore').trim();
  const brandLabel = rawBrand.length > 18 ? `${rawBrand.slice(0, 17)}…` : rawBrand;

  const hoverParts: string[] = [];
  if (dieselText) hoverParts.push(`G ${dieselText}`);
  if (petrolText) hoverParts.push(`B ${petrolText}`);
  if (gpl !== null) hoverParts.push(`GPL ${gpl.toFixed(3)}`);

  return {
    brandLabel,
    dieselText,
    sepText,
    petrolText,
    gplText,
    hoverSummary: hoverParts.join(' · '),
  };
}

export function FuelLayer({
  map,
  bbox,
  altitude,
  visible,
  fuelType,
  selfOnly,
  selectedStationId,
  onStationsCache,
}: FuelLayerProps) {
  const [stations, setStations] = useState<FuelStationRecord[]>([]);
  const fcRef = useRef<GeoJSON.FeatureCollection>(EMPTY_FC);
  const onCacheRef = useRef(onStationsCache);
  onCacheRef.current = onStationsCache;

  useEffect(() => {
    const latSpan = Math.abs(bbox.maxLat - bbox.minLat);
    const lonSpan = Math.abs(bbox.maxLon - bbox.minLon);
    const insideItaly =
      bbox.maxLat >= 35.0 && bbox.minLat <= 48.0 && bbox.maxLon >= 6.0 && bbox.minLon <= 19.0;

    if (!visible || !insideItaly || altitude > FUEL_VISIBLE_ALTITUDE_M) {
      setStations([]);
      return;
    }

    const centerLat = (bbox.minLat + bbox.maxLat) / 2;
    const centerLon = (bbox.minLon + bbox.maxLon) / 2;
    const halfLat = Math.min(0.28, latSpan / 2);
    const halfLon = Math.min(0.38, lonSpan / 2);
    const queryMinLat = centerLat - halfLat;
    const queryMaxLat = centerLat + halfLat;
    const queryMinLon = centerLon - halfLon;
    const queryMaxLon = centerLon + halfLon;

    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const params = new URLSearchParams({
          minLat: queryMinLat.toFixed(4),
          maxLat: queryMaxLat.toFixed(4),
          minLon: queryMinLon.toFixed(4),
          maxLon: queryMaxLon.toFixed(4),
          max: '200',
        });
        if (fuelType) params.set('fuelType', fuelType);
        if (selfOnly) params.set('selfOnly', 'true');

        const res = await fetch(`${API_HTTP_BASE}/api/fuel/bbox?${params.toString()}`, {
          signal: controller.signal,
        });
        if (!res.ok) return;
        const json = (await res.json()) as FuelStationsResponse;
        if (!controller.signal.aborted) {
          setStations(json.stations ?? []);
          if (json.stations?.length) {
            onCacheRef.current?.(json.stations, json.extractedAt);
          }
        }
      } catch {
        // Ignore abort/transient errors
      }
    }, 240);

    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [visible, bbox.minLat, bbox.maxLat, bbox.minLon, bbox.maxLon, altitude, fuelType, selfOnly]);

  useEffect(() => {
    const features: GeoJSON.Feature[] = [];

    for (let i = 0; i < stations.length; i++) {
      const s = stations[i];
      const isSelected = s.id === selectedStationId;
      const parts = formatFuelLabelParts(s, fuelType, selfOnly);
      const hasAnyPrice = Boolean(parts.dieselText || parts.petrolText || parts.gplText);
      const pickId = `fuel::${encodeURIComponent(s.id)}::${encodeURIComponent(s.brand)}::${encodeURIComponent(s.name)}::${encodeURIComponent(parts.hoverSummary)}`;
      const iconImage = resolveFuelBrandSpriteId(s.brand);

      const wantsLabel = isSelected || (hasAnyPrice && altitude <= 5_200);

      features.push({
        type: 'Feature',
        geometry: {
          type: 'Point',
          coordinates: [s.lon, s.lat],
        },
        properties: {
          pickId,
          iconImage,
          iconScale: isSelected ? 0.92 : 0.76,
          hasLabel: wantsLabel ? 1 : 0,
          brandLabel: wantsLabel ? parts.brandLabel : '',
          dieselText: wantsLabel ? parts.dieselText : '',
          sepText: wantsLabel ? parts.sepText : '',
          petrolText: wantsLabel ? parts.petrolText : '',
          gplText: wantsLabel ? parts.gplText : '',
          isSelected: isSelected ? 1 : 0,
        },
      });
    }

    fcRef.current = { type: 'FeatureCollection', features };
    if (!map.isStyleLoaded()) return;
    const src = map.getSource(FUEL_SOURCE_ID) as GeoJSONSource | undefined;
    if (src) {
      src.setData(fcRef.current);
    }
  }, [map, stations, altitude, fuelType, selfOnly, selectedStationId]);

  useEffect(() => {
    const syncLayers = () => {
      if (!map.isStyleLoaded()) return;
      ensureStaticMapSprites(map);
      ensureOverlayAnchors(map);

      if (!map.getSource(FUEL_SOURCE_ID)) {
        map.addSource(FUEL_SOURCE_ID, {
          type: 'geojson',
          data: fcRef.current,
        });
      }

      if (!map.getLayer(FUEL_PINS_LAYER_ID)) {
        map.addLayer(
          {
            id: FUEL_PINS_LAYER_ID,
            type: 'symbol',
            source: FUEL_SOURCE_ID,
            minzoom: 12.6,
            layout: {
              'icon-image': ['get', 'iconImage'],
              'icon-size': ['get', 'iconScale'],
              'icon-allow-overlap': ['step', ['zoom'], false, 15.2, true],
              'icon-ignore-placement': false,
              'text-field': [
                'case',
                ['==', ['get', 'hasLabel'], 1],
                [
                  'format',
                  ['get', 'brandLabel'],
                  { 'text-color': '#111827', 'font-scale': 0.96 },
                  '\n',
                  {},
                  ['get', 'dieselText'],
                  { 'text-color': '#CA8A04', 'font-scale': 1.04 },
                  ['get', 'sepText'],
                  { 'text-color': '#6B7280', 'font-scale': 0.95 },
                  ['get', 'petrolText'],
                  { 'text-color': '#15803D', 'font-scale': 1.04 },
                  ['get', 'gplText'],
                  { 'text-color': '#0369A1', 'font-scale': 0.92 },
                ],
                '',
              ],
              'text-size': 10,
              'text-font': ['Noto Sans Bold'],
              'text-anchor': 'top',
              'text-offset': [0, 1.48],
              'text-padding': 7,
              'text-allow-overlap': ['step', ['zoom'], false, 16.0, true],
              'text-optional': true,
              'symbol-sort-key': ['*', -1, ['get', 'isSelected']],
            },
            paint: {
              'text-color': '#111827',
              'text-halo-color': '#FFFFFF',
              'text-halo-width': 2.2,
            },
          },
          OVERLAY_ANCHORS.AIRPORTS,
        );
      }

      const src = map.getSource(FUEL_SOURCE_ID) as GeoJSONSource | undefined;
      if (src) {
        src.setData(fcRef.current);
      }
    };

    if (map.isStyleLoaded()) {
      syncLayers();
    }
    map.on('style.load', syncLayers);
    map.on('styledata', syncLayers);
    map.on('load', syncLayers);
    return () => {
      map.off('style.load', syncLayers);
      map.off('styledata', syncLayers);
      map.off('load', syncLayers);
      safeRemoveLayer(map, FUEL_PINS_LAYER_ID);
      safeRemoveSource(map, FUEL_SOURCE_ID);
    };
  }, [map]);

  return null;
}
