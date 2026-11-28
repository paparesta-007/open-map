import { useCallback, useEffect, useRef, useState } from 'react';
import type { GeoJSONSource, Map as MapLibreMap } from 'maplibre-gl';
import type { BoundingBox, MapStopPin } from '../types';
import {
  ensureOverlayAnchors,
  OVERLAY_ANCHORS,
  safeRemoveLayer,
  safeRemoveSource,
} from '../utils/mapStyles';
import { ensureStaticMapSprites } from '../utils/vehicleIcons';

import { API_HTTP_BASE as HTTP_BASE } from '../hooks/useStopArrivals';

const STOP_LAYER_MAX_ALTITUDE_M = 8_500;
const RAIL_STATION_MAX_ALTITUDE_M = 55_000;
const STOP_LABEL_MAX_ALTITUDE_M = 1_750;
const RAIL_LABEL_MAX_ALTITUDE_M = 8_500;
const STOP_UNIFORM_ALTITUDE_M = 1_200;
const STOP_CROWD_CELL_PX = 52;

function hashStopId(stopId: string): number {
  let h = 0;
  for (let i = 0; i < stopId.length; i++) {
    h = (h * 31 + stopId.charCodeAt(i)) >>> 0;
  }
  return h;
}

function formatStopMapLabel(rawName: string): string {
  const trimmed = rawName.trim();
  const fermataWithId = trimmed.match(/^fermata\s+\d+\s*[-–:]\s*(.+)$/i);
  if (fermataWithId?.[1]) {
    return `Fermata ${fermataWithId[1].trim()}`;
  }
  const bareIdPrefix = trimmed.match(/^\d{2,6}\s*[-–:]\s*(.+)$/);
  if (bareIdPrefix?.[1]) {
    return `Fermata ${bareIdPrefix[1].trim()}`;
  }
  return trimmed;
}

function getStopHierarchyScore(stop: MapStopPin, isSelected: boolean): number {
  if (isSelected) return 10_000;
  switch (stop.vehicleType) {
    case 'train':
      return 400;
    case 'metro':
      return 300;
    case 'tram':
      return 200;
    case 'bus':
      return 100;
    default:
      return 50;
  }
}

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
  const fetchedCacheRef = useRef<{
    bbox: BoundingBox;
    onlyTrainStations: boolean;
    fetchedAt: number;
  } | null>(null);

  useEffect(() => {
    if (altitude > RAIL_STATION_MAX_ALTITUDE_M) {
      fetchedCacheRef.current = null;
      setStops([]);
      return;
    }
    if (!visible) {
      // Preserve loaded stops across brief UI isolation (e.g. clicking a stop) so exiting restores them in 0ms
      return;
    }

    const onlyTrainStations = altitude > STOP_LAYER_MAX_ALTITUDE_M;

    // Compute actual viewport bounds (not the 50km-padded aircraft bbox)
    let viewBBox = bbox;
    let centerLat = (bbox.minLat + bbox.maxLat) / 2;
    let centerLon = (bbox.minLon + bbox.maxLon) / 2;
    try {
      const b = map.getBounds();
      const c = map.getCenter();
      if (b && c) {
        centerLat = c.lat;
        centerLon = c.lng;
        if (onlyTrainStations) {
          viewBBox = {
            minLat: b.getSouth(),
            maxLat: b.getNorth(),
            minLon: b.getWest(),
            maxLon: b.getEast(),
          };
        } else {
          viewBBox = {
            minLat: Math.max(b.getSouth(), c.lat - 0.12),
            maxLat: Math.min(b.getNorth(), c.lat + 0.12),
            minLon: Math.max(b.getWest(), c.lng - 0.16),
            maxLon: Math.min(b.getEast(), c.lng + 0.16),
          };
        }
      }
    } catch {
      // Fallback to provided bbox
    }

    // Reuse already-fetched padded area on small pans so StopLayer doesn't spam HTTP requests
    const cached = fetchedCacheRef.current;
    if (
      cached &&
      cached.onlyTrainStations === onlyTrainStations &&
      Date.now() - cached.fetchedAt < 60_000 &&
      viewBBox.minLat >= cached.bbox.minLat &&
      viewBBox.maxLat <= cached.bbox.maxLat &&
      viewBBox.minLon >= cached.bbox.minLon &&
      viewBBox.maxLon <= cached.bbox.maxLon
    ) {
      return;
    }

    // Pad fetch box by 25% (capped safely below backend's 0.35°x0.45° regional rail threshold)
    const latPad = (viewBBox.maxLat - viewBBox.minLat) * 0.25;
    const lonPad = (viewBBox.maxLon - viewBBox.minLon) * 0.25;
    const queryBBox: BoundingBox = onlyTrainStations
      ? {
          minLat: viewBBox.minLat - latPad,
          maxLat: viewBBox.maxLat + latPad,
          minLon: viewBBox.minLon - lonPad,
          maxLon: viewBBox.maxLon + lonPad,
        }
      : {
          minLat: Math.max(viewBBox.minLat - latPad, centerLat - 0.15),
          maxLat: Math.min(viewBBox.maxLat + latPad, centerLat + 0.15),
          minLon: Math.max(viewBBox.minLon - lonPad, centerLon - 0.2),
          maxLon: Math.min(viewBBox.maxLon + lonPad, centerLon + 0.2),
        };

    const isCoarseMobile =
      typeof window !== 'undefined' && Boolean(window.matchMedia?.('(pointer: coarse)').matches);
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const snapDown = (v: number) => Math.floor(v * 100) / 100;
        const snapUp = (v: number) => Math.ceil(v * 100) / 100;
        const snappedBBox: BoundingBox = {
          minLat: snapDown(queryBBox.minLat),
          maxLat: snapUp(queryBBox.maxLat),
          minLon: snapDown(queryBBox.minLon),
          maxLon: snapUp(queryBBox.maxLon),
        };
        const params = new URLSearchParams({
          minLat: snappedBBox.minLat.toFixed(2),
          maxLat: snappedBBox.maxLat.toFixed(2),
          minLon: snappedBBox.minLon.toFixed(2),
          maxLon: snappedBBox.maxLon.toFixed(2),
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
          const nextStops = json.stops ?? [];
          if (nextStops.length > 0 || onlyTrainStations) {
            fetchedCacheRef.current = {
              bbox: snappedBBox,
              onlyTrainStations,
              fetchedAt: Date.now(),
            };
          }
          setStops((prev) => {
            if (nextStops.length > 0 || onlyTrainStations) return nextStops;
            // Avoid wiping existing urban stops inside the current viewport on transient empty backend timeouts
            const hasLocalPrev = prev.some(
              (s) =>
                s.lat >= snappedBBox.minLat &&
                s.lat <= snappedBBox.maxLat &&
                s.lon >= snappedBBox.minLon &&
                s.lon <= snappedBBox.maxLon,
            );
            return hasLocalPrev ? prev : nextStops;
          });
        }
      } catch {
        // Ignore abort / transient errors
      }
    }, isCoarseMobile ? 260 : 180);

    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [bbox.minLat, bbox.maxLat, bbox.minLon, bbox.maxLon, altitude, visible]);

  const syncLayers = useCallback(() => {
    try {
      if (!map.getStyle()) return;
      ensureStaticMapSprites(map);
      ensureOverlayAnchors(map);

      if (!map.getSource(STOPS_SOURCE_ID)) {
        map.addSource(STOPS_SOURCE_ID, {
          type: 'geojson',
          data: fcRef.current,
          maxzoom: 14,
          buffer: 32,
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
    } catch {
      // Style may still be initializing; style.load listener below will retry
    }
  }, [map]);

  useEffect(() => {
    const showStreetLabels = altitude <= STOP_LABEL_MAX_ALTITUDE_M;
    const showRailLabels = altitude <= RAIL_LABEL_MAX_ALTITUDE_M;
    const crowdWeight =
      altitude <= STOP_UNIFORM_ALTITUDE_M
        ? 0
        : Math.min(
            1,
            (altitude - STOP_UNIFORM_ALTITUDE_M) /
              (STOP_LAYER_MAX_ALTITUDE_M - STOP_UNIFORM_ALTITUDE_M),
          );

    // Group stops into approximate screen-pixel cells so dense stop clusters shrink & thin at wider zoom,
    // then expand cleanly back to full size when zoomed in.
    const center = map.getCenter();
    const zoom = map.getZoom();
    const cosLat = Math.max(0.2, Math.cos((center.lat * Math.PI) / 180));
    const worldPx = 512 * Math.pow(2, zoom);
    const pxPerLon = worldPx / 360;
    const pxPerLat = (worldPx / 360) / cosLat;

    type IndexedStop = {
      stop: MapStopPin;
      index: number;
      isSelected: boolean;
      score: number;
      cellKey: string;
    };

    const indexed: IndexedStop[] = stops.map((s, idx) => {
      const isSelected = s.stopId === selectedStopId;
      const sx = (s.lon - center.lng) * pxPerLon;
      const sy = -(s.lat - center.lat) * pxPerLat;
      const cx = Math.floor(sx / STOP_CROWD_CELL_PX);
      const cy = Math.floor(sy / STOP_CROWD_CELL_PX);
      return {
        stop: s,
        index: idx,
        isSelected,
        score: getStopHierarchyScore(s, isSelected),
        cellKey: `${cx},${cy}`,
      };
    });

    const cells = new Map<string, IndexedStop[]>();
    if (crowdWeight > 0) {
      for (const item of indexed) {
        let arr = cells.get(item.cellKey);
        if (!arr) {
          arr = [];
          cells.set(item.cellKey, arr);
        }
        arr.push(item);
      }
      for (const arr of cells.values()) {
        if (arr.length > 1) {
          arr.sort((a, b) => b.score - a.score || a.index - b.index);
        }
      }
    }

    const features: GeoJSON.Feature[] = [];
    for (let i = 0; i < indexed.length; i++) {
      const item = indexed[i];
      const s = item.stop;
      const isSelected = item.isSelected;

      let densityMult = 1;
      let cellRank = 0;
      if (crowdWeight > 0 && !isSelected) {
        const isSurfaceStop = s.vehicleType !== 'train' && s.vehicleType !== 'metro';
        if (isSurfaceStop && altitude > 3_500 && hashStopId(s.stopId) % 4 === 0) {
          continue;
        }
        const cell = cells.get(item.cellKey);
        if (cell && cell.length > 1) {
          cellRank = cell.indexOf(item);
          if (
            isSurfaceStop &&
            ((cellRank >= 2 && altitude > 1_800) || (cellRank >= 1 && altitude > 2_400))
          ) {
            continue;
          }
          if (cellRank >= 1) {
            const shrink = Math.min(0.48, 0.22 + cellRank * 0.14);
            densityMult = 1 - crowdWeight * shrink;
          }
        }
      }

      const maxStreetLabels =
        typeof window !== 'undefined' && Boolean(window.matchMedia?.('(pointer: coarse)').matches)
          ? 12
          : 20;
      const pickId = `stop::${encodeURIComponent(s.stopId)}::${encodeURIComponent(s.stopName)}::${encodeURIComponent(s.stopCode || '')}::${encodeURIComponent(s.feedId)}::${s.lat}::${s.lon}`;
      const wantsLabel =
        isSelected ||
        (cellRank === 0 &&
          ((showStreetLabels && i < maxStreetLabels) ||
            (s.vehicleType === 'train' && showRailLabels && i < 16)));
      const cleanName = formatStopMapLabel(s.stopName);
      const label = wantsLabel
        ? cleanName.length > 28
          ? `${cleanName.slice(0, 27)}…`
          : cleanName
        : '';

      const isValidType = s.vehicleType in { aircraft: 1, train: 1, tram: 1, metro: 1, bus: 1, ship: 1 };
      const isItalianMetro =
        s.vehicleType === 'metro' &&
        (s.lat >= 36.4 && s.lat <= 47.2 && s.lon >= 6.5 && s.lon <= 18.8);
      const iconId = isItalianMetro
        ? 'stop:metro_it'
        : `stop:${isValidType ? s.vehicleType : 'bus'}`;

      const baseScale = isSelected
        ? 0.72
        : isItalianMetro
          ? 0.58
          : s.vehicleType === 'train'
            ? 0.56
            : 0.52;

      features.push({
        type: 'Feature',
        geometry: {
          type: 'Point',
          coordinates: [s.lon, s.lat],
        },
        properties: {
          pickId,
          iconId,
          iconScale: Number((baseScale * densityMult).toFixed(3)),
          label,
          isSelected: isSelected ? 1 : 0,
        },
      });
    }

    fcRef.current = { type: 'FeatureCollection', features };
    if (visible && stops.length > 0 && map.getStyle() && !map.getLayer(STOPS_ICONS_LAYER_ID)) {
      syncLayers();
    }
    try {
      const visVal = visible ? 'visible' : 'none';
      if (map.getLayer(STOPS_ICONS_LAYER_ID)) {
        map.setLayoutProperty(STOPS_ICONS_LAYER_ID, 'visibility', visVal);
      }
      if (map.getLayer(STOPS_LABELS_LAYER_ID)) {
        map.setLayoutProperty(STOPS_LABELS_LAYER_ID, 'visibility', visVal);
      }
    } catch {
      // Layer not yet attached
    }
    const src = map.getSource(STOPS_SOURCE_ID) as GeoJSONSource | undefined;
    if (src) {
      src.setData(fcRef.current);
    }
  }, [map, stops, altitude, selectedStopId, visible, syncLayers]);

  useEffect(() => {
    if (map.getStyle()) {
      syncLayers();
    }
    map.on('style.load', syncLayers);

    return () => {
      map.off('style.load', syncLayers);
      safeRemoveLayer(map, STOPS_LABELS_LAYER_ID);
      safeRemoveLayer(map, STOPS_ICONS_LAYER_ID);
      safeRemoveSource(map, STOPS_SOURCE_ID);
    };
  }, [map, syncLayers]);

  return null;
}
