import { memo, useEffect, useMemo, useRef, useState } from 'react';
import type { GeoJSONSource, LayerSpecification, Map as MapLibreMap } from 'maplibre-gl';
import type { BoundingBox, MicromobilityRecord, MicromobilityResponse } from '../types';
import { snapBBoxToGrid } from '../utils/bboxSnap';
import { API_HTTP_BASE } from '../hooks/useStopArrivals';
import { OVERLAY_ANCHORS } from '../utils/mapStyles';
import { buildFeatureSignature, spatialThinByAltitude } from '../utils/spatialThin';
import { ensureMicromobilitySprite } from '../utils/vehicleIcons';
import { getTightViewportBounds } from '../utils/cameraBounds';

interface MicromobilityLayerProps {
  map: MapLibreMap | null;
  bbox: BoundingBox | null;
  altitude: number;
  visible: boolean;
  selectedMicromobilityId: string | null;
  onMicromobilityCache?: (items: MicromobilityRecord[]) => void;
}

const SOURCE_ID = 'micromobility-pins-src';
const SYMBOL_LAYER_ID = 'micromobility-pins-symbol';
const MAX_MICRO_ALTITUDE_M = 8_500;

export function formatMicromobilityHoverSubtitle(item: MicromobilityRecord): string {
  if (item.category === 'station') {
    const bikes = item.freeBikes !== null ? `${item.freeBikes} bici` : 'Stazione';
    const docks = item.freeDocks !== null ? ` · ${item.freeDocks} stalli` : '';
    return `${bikes}${docks}`;
  }
  const catLabel =
    item.category === 'car'
      ? 'Auto sharing'
      : item.category === 'ebike'
        ? 'E-Bike'
        : item.category === 'bike'
          ? 'Bici'
          : item.category === 'moped'
            ? 'Scooter'
            : 'Monopattino';
  const bat = item.batteryPct !== null ? ` · ${item.batteryPct}%` : '';
  const km =
    item.rangeMeters !== null && item.rangeMeters > 0
      ? ` (~${(item.rangeMeters / 1000).toFixed(1)} km)`
      : '';
  return `${catLabel}${bat}${km}`;
}

export function buildMicromobilityFeatures(
  items: MicromobilityRecord[],
  selectedId: string | null,
  resolveSprite: (item: MicromobilityRecord) => string,
) {
  return items.map((item) => {
    const isSelected = selectedId === item.id;
    const label =
      item.category === 'station' && item.freeBikes !== null
        ? `${item.freeBikes}`
        : '';
    const title = item.name || item.operator;
    const subtitle = formatMicromobilityHoverSubtitle(item);

    return {
      type: 'Feature' as const,
      id: item.id,
      geometry: {
        type: 'Point' as const,
        coordinates: [item.lon, item.lat],
      },
      properties: {
        pickId: `micro::${encodeURIComponent(item.id)}::${encodeURIComponent(item.operator)}::${encodeURIComponent(title)}::${encodeURIComponent(subtitle)}`,
        itemId: item.id,
        spriteId: resolveSprite(item),
        iconScale: isSelected ? 0.92 : item.category === 'station' ? 0.78 : 0.68,
        label,
      },
    };
  });
}

export function buildMicromobilityLayerSpec(): LayerSpecification {
  return {
    id: SYMBOL_LAYER_ID,
    type: 'symbol',
    source: SOURCE_ID,
    minzoom: 12.8,
    layout: {
      'icon-image': ['get', 'spriteId'],
      'icon-size': ['get', 'iconScale'],
      'icon-allow-overlap': true,
      'icon-ignore-placement': true,
      'text-field': ['get', 'label'],
      'text-font': ['Noto Sans Bold'],
      'text-size': 9.5,
      'text-offset': [0, 1.35],
      'text-anchor': 'top',
      'text-padding': 6,
      'text-optional': true,
      'text-allow-overlap': false,
    },
    paint: {
      'text-color': '#0f172a',
      'text-halo-color': '#ffffff',
      'text-halo-width': 1.5,
    },
  };
}

function MicromobilityLayerImpl({
  map,
  bbox,
  altitude,
  visible,
  selectedMicromobilityId,
  onMicromobilityCache,
}: MicromobilityLayerProps) {
  const [items, setItems] = useState<MicromobilityRecord[]>([]);
  const fetchAbortRef = useRef<AbortController | null>(null);
  const lastFetchKeyRef = useRef('');
  const lastRenderSigRef = useRef('');
  const onCacheRef = useRef(onMicromobilityCache);
  onCacheRef.current = onMicromobilityCache;

  const shouldShow = Boolean(visible && bbox && altitude <= MAX_MICRO_ALTITUDE_M);

  const bboxKey = useMemo(() => {
    if (!shouldShow || !bbox) return '';
    return [
      bbox.minLat.toFixed(3),
      bbox.maxLat.toFixed(3),
      bbox.minLon.toFixed(3),
      bbox.maxLon.toFixed(3),
    ].join(',');
  }, [shouldShow, bbox]);

  useEffect(() => {
    if (!shouldShow || !bbox || !bboxKey) {
      fetchAbortRef.current?.abort();
      setItems([]);
      lastFetchKeyRef.current = '';
      return;
    }

    if (!bbox) return;
    const tightBounds = getTightViewportBounds(map, bbox, 0.2);
    const snapped = snapBBoxToGrid(tightBounds);
    if (lastFetchKeyRef.current === snapped.key) return;

    const timer = window.setTimeout(() => {
      fetchAbortRef.current?.abort();
      const ac = new AbortController();
      fetchAbortRef.current = ac;

      const params = new URLSearchParams({
        ...snapped.params,
        max: '90',
      });

      fetch(`${API_HTTP_BASE}/api/micromobility/bbox?${params.toString()}`, {
        signal: ac.signal,
      })
        .then((res) => (res.ok ? res.json() : null))
        .then((data: MicromobilityResponse | null) => {
          if (data && Array.isArray(data.items)) {
            lastFetchKeyRef.current = snapped.key;
            setItems(data.items);
            onCacheRef.current?.(data.items);
          }
        })
        .catch(() => {
          // Ignore aborted viewport transitions
        });
    }, 220);

    return () => {
      clearTimeout(timer);
    };
  }, [shouldShow, bbox, bboxKey]);

  useEffect(() => {
    if (!map) return;

    const syncLayers = () => {
      try {
        if (!map.getStyle()) return;
      } catch {
        return;
      }

      if (!map.getSource(SOURCE_ID)) {
        map.addSource(SOURCE_ID, {
          type: 'geojson',
          data: { type: 'FeatureCollection', features: [] },
        });
      }
      if (!map.getLayer(SYMBOL_LAYER_ID)) {
        const beforeId = map.getLayer(OVERLAY_ANCHORS.AIRPORTS)
          ? OVERLAY_ANCHORS.AIRPORTS
          : undefined;
        map.addLayer(buildMicromobilityLayerSpec(), beforeId);
      }

      const src = map.getSource(SOURCE_ID) as GeoJSONSource | undefined;
      if (!src) return;

      if (!shouldShow || items.length === 0) {
        if (lastRenderSigRef.current !== 'EMPTY') {
          lastRenderSigRef.current = 'EMPTY';
          src.setData({ type: 'FeatureCollection', features: [] });
        }
        return;
      }

      const thinnedItems = spatialThinByAltitude(items, altitude, {
        selectedId: selectedMicromobilityId,
        maxItems: 65,
      });
      const sig = buildFeatureSignature(thinnedItems, selectedMicromobilityId ?? '');
      if (sig === lastRenderSigRef.current) return;
      lastRenderSigRef.current = sig;

      const features = buildMicromobilityFeatures(thinnedItems, selectedMicromobilityId, (item) =>
        ensureMicromobilitySprite(map, item.brandKey, item.category),
      );
      src.setData({ type: 'FeatureCollection', features });
    };

    const handleStyleData = () => {
      try {
        if (!map.getStyle()) return;
        if (!map.getSource(SOURCE_ID) || !map.getLayer(SYMBOL_LAYER_ID)) {
          lastRenderSigRef.current = '';
          syncLayers();
        }
      } catch {
        // Ignore mid-destroy style calls
      }
    };

    const handleStyleLoad = () => {
      lastRenderSigRef.current = '';
      syncLayers();
    };

    syncLayers();
    map.on('style.load', handleStyleLoad);
    map.on('styledata', handleStyleData);

    return () => {
      map.off('style.load', handleStyleLoad);
      map.off('styledata', handleStyleData);
    };
  }, [map, items, altitude, shouldShow, selectedMicromobilityId]);

  return null;
}

export const MicromobilityLayer = memo(MicromobilityLayerImpl);
