import { useEffect, useRef, useState } from 'react';
import type { GeoJSONSource, Map as MapLibreMap, SymbolLayerSpecification } from 'maplibre-gl';
import { API_HTTP_BASE } from '../hooks/useStopArrivals';
import type { BoundingBox, FuelStationRecord, FuelStationsResponse } from '../types';
import {
  ensureOverlayAnchors,
  OVERLAY_ANCHORS,
  safeRemoveLayer,
  safeRemoveSource,
} from '../utils/mapStyles';
import { selectFuelStationsForAltitude } from '../utils/fuelDensity';
import { ensureFuelBrandSprite, ensureStaticMapSprites } from '../utils/vehicleIcons';
import { fetchOverpassFuelFallback } from '../../../shared/utils/fuelFallback';

const FUEL_VISIBLE_ALTITUDE_M = 45_000;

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

    if (!visible || altitude > FUEL_VISIBLE_ALTITUDE_M) {
      setStations([]);
      return;
    }

    const centerLat = (bbox.minLat + bbox.maxLat) / 2;
    const centerLon = (bbox.minLon + bbox.maxLon) / 2;
    // cameraBounds adds >=0.45° lat padding; scale query half-span from camera altitude so stations in viewport aren't starved
    const halfLat = Math.min(latSpan / 2, Math.min(0.22, Math.max(0.025, (altitude / 111_000) * 1.45)));
    const halfLon = Math.min(lonSpan / 2, Math.min(0.30, Math.max(0.035, (altitude / 78_000) * 1.45)));
    const queryMinLat = centerLat - halfLat;
    const queryMaxLat = centerLat + halfLat;
    const queryMinLon = centerLon - halfLon;
    const queryMaxLon = centerLon + halfLon;

    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const snapDown = (v: number) => (Math.floor(v * 100) / 100).toFixed(2);
        const snapUp = (v: number) => (Math.ceil(v * 100) / 100).toFixed(2);
        const params = new URLSearchParams({
          minLat: snapDown(queryMinLat),
          maxLat: snapUp(queryMaxLat),
          minLon: snapDown(queryMinLon),
          maxLon: snapUp(queryMaxLon),
          max: altitude <= 4_000 ? '300' : '180',
        });
        if (fuelType) params.set('fuelType', fuelType);
        if (selfOnly) params.set('selfOnly', 'true');

        let nextStations: FuelStationRecord[] = [];
        let extractedAt: string | undefined;
        if (insideItaly) {
          try {
            const res = await fetch(`${API_HTTP_BASE}/api/fuel/bbox?${params.toString()}`, {
              signal: controller.signal,
            });
            if (res.ok) {
              const json = (await res.json()) as FuelStationsResponse;
              nextStations = json.stations ?? [];
              extractedAt = json.extractedAt;
            }
          } catch {
            // Fall through to Overpass fallback
          }
        }
        if (nextStations.length === 0 && !controller.signal.aborted) {
          nextStations = await fetchOverpassFuelFallback(
            {
              minLat: queryMinLat,
              maxLat: queryMaxLat,
              minLon: queryMinLon,
              maxLon: queryMaxLon,
            },
            altitude <= 4_000 ? 180 : 120,
            controller.signal,
          );
        }
        if (!controller.signal.aborted) {
          setStations(nextStations);
          if (nextStations.length) {
            onCacheRef.current?.(nextStations, extractedAt);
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

  function buildFuelLayerSpec(): SymbolLayerSpecification {
    return {
      id: FUEL_PINS_LAYER_ID,
      type: 'symbol',
      source: FUEL_SOURCE_ID,
      minzoom: 10.0,
      layout: {
        'icon-image': ['get', 'iconImage'],
        'icon-size': ['get', 'iconScale'],
        'icon-allow-overlap': true,
        'icon-ignore-placement': true,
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
    };
  }

  useEffect(() => {
    const features: GeoJSON.Feature[] = [];

    if (visible) {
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
      const visibleStations = selectFuelStationsForAltitude(
        stations,
        altitude,
        viewBounds,
        selectedStationId,
      );

      for (let i = 0; i < visibleStations.length; i++) {
        const s = visibleStations[i];
        const isSelected = s.id === selectedStationId;
        const parts = formatFuelLabelParts(s, fuelType, selfOnly);
        const hasAnyPrice = Boolean(parts.dieselText || parts.petrolText || parts.gplText);
        const pickId = `fuel::${encodeURIComponent(s.id)}::${encodeURIComponent(s.brand)}::${encodeURIComponent(s.name)}::${encodeURIComponent(parts.hoverSummary)}`;
        const iconImage = ensureFuelBrandSprite(map, s.brand);

        const wantsLabel = isSelected || (hasAnyPrice && altitude <= 3_400);

        features.push({
          type: 'Feature',
          geometry: {
            type: 'Point',
            coordinates: [s.lon, s.lat],
          },
          properties: {
            pickId,
            iconImage,
            iconScale: isSelected ? 0.94 : 0.78,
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
    }

    fcRef.current = { type: 'FeatureCollection', features };
    try {
      if (!map.getStyle()) return;
      ensureStaticMapSprites(map);
      ensureOverlayAnchors(map);
      if (!map.getSource(FUEL_SOURCE_ID)) {
        map.addSource(FUEL_SOURCE_ID, {
          type: 'geojson',
          data: fcRef.current,
          maxzoom: 14,
          buffer: 32,
        });
      }
      if (!map.getLayer(FUEL_PINS_LAYER_ID)) {
        map.addLayer(buildFuelLayerSpec(), OVERLAY_ANCHORS.AIRPORTS);
      }
      if (map.getLayer(FUEL_PINS_LAYER_ID)) {
        map.setLayoutProperty(FUEL_PINS_LAYER_ID, 'visibility', visible ? 'visible' : 'none');
      }
      const src = map.getSource(FUEL_SOURCE_ID) as GeoJSONSource | undefined;
      if (src) {
        src.setData(fcRef.current);
      }
    } catch {
      // Style may still be initializing; listener below handles it
    }
  }, [
    map,
    visible,
    stations,
    bbox.minLat,
    bbox.maxLat,
    bbox.minLon,
    bbox.maxLon,
    altitude,
    fuelType,
    selfOnly,
    selectedStationId,
  ]);

  useEffect(() => {
    const syncLayers = () => {
      try {
        if (!map.getStyle()) return;
        ensureStaticMapSprites(map);
        ensureOverlayAnchors(map);

        if (!map.getSource(FUEL_SOURCE_ID)) {
          map.addSource(FUEL_SOURCE_ID, {
            type: 'geojson',
            data: fcRef.current,
            maxzoom: 14,
            buffer: 32,
          });
        }

        if (!map.getLayer(FUEL_PINS_LAYER_ID)) {
          map.addLayer(buildFuelLayerSpec(), OVERLAY_ANCHORS.AIRPORTS);
        }

        const src = map.getSource(FUEL_SOURCE_ID) as GeoJSONSource | undefined;
        if (src) {
          src.setData(fcRef.current);
        }
      } catch {
        // Ignore transient style errors during map init/reload
      }
    };

    const handleStyleData = () => {
      try {
        if (!map.getStyle()) return;
        if (!map.getSource(FUEL_SOURCE_ID) || !map.getLayer(FUEL_PINS_LAYER_ID)) {
          syncLayers();
        }
      } catch {
        // Ignore mid-destroy style calls
      }
    };

    syncLayers();
    map.on('style.load', syncLayers);
    map.on('styledata', handleStyleData);
    map.on('load', syncLayers);
    return () => {
      map.off('style.load', syncLayers);
      map.off('styledata', handleStyleData);
      map.off('load', syncLayers);
      safeRemoveLayer(map, FUEL_PINS_LAYER_ID);
      safeRemoveSource(map, FUEL_SOURCE_ID);
    };
  }, [map]);

  return null;
}
