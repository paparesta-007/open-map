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
import { zoomToAltitudeMeters } from '../utils/cameraBounds';

const STOP_LAYER_MAX_ALTITUDE_M = 7_000;
const RAIL_STATION_MAX_ALTITUDE_M = 55_000;
const STOP_LABEL_MAX_ALTITUDE_M = 1_750;
const RAIL_LABEL_MAX_ALTITUDE_M = 8_500;
const STOP_UNIFORM_ALTITUDE_M = 1_200;
const STOP_CROWD_CELL_PX = 52;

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
    truncated: boolean;
    fetchedAt: number;
  } | null>(null);
  const lastPrewarmRef = useRef<{ key: string; at: number } | null>(null);
  const zoomModeRef = useRef<'all' | 'rail' | 'hidden' | null>(null);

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

    // Proactively warm backend SQLite/GTFS-RT/stop_times as soon as the user zooms near a city
    if (altitude <= 12_000) {
      let pLat = (bbox.minLat + bbox.maxLat) / 2;
      let pLon = (bbox.minLon + bbox.maxLon) / 2;
      try {
        const c = map.getCenter();
        if (c) {
          pLat = c.lat;
          pLon = c.lng;
        }
      } catch {
        // fallback to bbox center
      }
      const pKey = `${(Math.round(pLat * 20) / 20).toFixed(2)},${(Math.round(pLon * 20) / 20).toFixed(2)}`;
      const now = Date.now();
      const prevWarm = lastPrewarmRef.current;
      if (!prevWarm || prevWarm.key !== pKey || now - prevWarm.at >= 15_000) {
        lastPrewarmRef.current = { key: pKey, at: now };
        fetch(`${HTTP_BASE}/api/prewarm?lat=${pLat.toFixed(3)}&lon=${pLon.toFixed(3)}`).catch(
          () => undefined,
        );
      }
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

    // Reuse already-fetched padded area on small pans, but always re-fetch when zooming into a truncated box
    const cached = fetchedCacheRef.current;
    const viewLatSpan = Math.max(0.0001, viewBBox.maxLat - viewBBox.minLat);
    const viewLonSpan = Math.max(0.0001, viewBBox.maxLon - viewBBox.minLon);
    const cachedLatSpan = cached ? Math.max(0.0001, cached.bbox.maxLat - cached.bbox.minLat) : 0;
    const cachedLonSpan = cached ? Math.max(0.0001, cached.bbox.maxLon - cached.bbox.minLon) : 0;
    if (
      cached &&
      cached.onlyTrainStations === onlyTrainStations &&
      Date.now() - cached.fetchedAt < 60_000 &&
      viewBBox.minLat >= cached.bbox.minLat &&
      viewBBox.maxLat <= cached.bbox.maxLat &&
      viewBBox.minLon >= cached.bbox.minLon &&
      viewBBox.maxLon <= cached.bbox.maxLon &&
      (!cached.truncated ||
        (viewLatSpan >= cachedLatSpan * 0.75 && viewLonSpan >= cachedLonSpan * 0.75))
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
    let retryTimer: number | null = null;
    let attempt = 0;

    const runFetch = async () => {
      if (controller.signal.aborted) return;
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
        if (!res.ok || controller.signal.aborted) return;
        const json = (await res.json()) as {
          stops?: MapStopPin[];
          partial?: boolean;
          truncated?: boolean;
        };
        if (controller.signal.aborted) return;

        const nextStops = json.stops ?? [];
        const isPartial = Boolean(json.partial);
        if (!isPartial && (nextStops.length > 0 || onlyTrainStations)) {
          fetchedCacheRef.current = {
            bbox: snappedBBox,
            onlyTrainStations,
            truncated: Boolean(json.truncated),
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

        if (isPartial && attempt < 6 && !controller.signal.aborted) {
          attempt += 1;
          retryTimer = window.setTimeout(() => {
            void runFetch();
          }, 2_000);
        }
      } catch {
        // Ignore abort / transient errors
      }
    };

    const timer = window.setTimeout(() => {
      void runFetch();
    }, isCoarseMobile ? 50 : 30);

    return () => {
      controller.abort();
      window.clearTimeout(timer);
      if (retryTimer !== null) window.clearTimeout(retryTimer);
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
              'icon-size': [
                'interpolate',
                ['linear'],
                ['zoom'],
                11.8,
                ['*', 0.52, ['get', 'iconScale']],
                13.8,
                ['*', 0.92, ['get', 'iconScale']],
                15.0,
                ['get', 'iconScale'],
              ],
              'icon-allow-overlap': false,
              'icon-ignore-placement': false,
              'icon-padding': 2,
              'symbol-sort-key': ['get', 'sortKey'],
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

    // Group stops into world-anchored Web Mercator pixel cells at quantized zoom so dense clusters
    // thin deterministically at wider zoom without ever flipping winners on tiny pans.
    const zoom = map.getZoom();
    const gridZoom = Math.max(8, Math.floor(zoom));
    const worldPx = 512 * Math.pow(2, gridZoom);

    type IndexedStop = {
      stop: MapStopPin;
      index: number;
      isSelected: boolean;
      score: number;
      cellKey: string;
    };

    const indexed: IndexedStop[] = stops.map((s, idx) => {
      const isSelected = s.stopId === selectedStopId;
      const wx = ((s.lon + 180) / 360) * worldPx;
      const latRad = (Math.max(-85, Math.min(85, s.lat)) * Math.PI) / 180;
      const wy =
        ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * worldPx;
      const cx = Math.floor(wx / STOP_CROWD_CELL_PX);
      const cy = Math.floor(wy / STOP_CROWD_CELL_PX);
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
          arr.sort((a, b) => b.score - a.score || a.stop.stopId.localeCompare(b.stop.stopId));
        }
      }
    }

    const altScale =
      altitude <= STOP_UNIFORM_ALTITUDE_M ? 1 : Math.max(0.84, 1 - 0.16 * crowdWeight);

    const features: GeoJSON.Feature[] = [];
    for (let i = 0; i < indexed.length; i++) {
      const item = indexed[i];
      const s = item.stop;
      const isSelected = item.isSelected;

      let cellRank = 0;
      if (crowdWeight > 0 && !isSelected) {
        const cell = cells.get(item.cellKey);
        if (cell && cell.length > 1) {
          cellRank = cell.indexOf(item);
        }
      }
      const densityMult = isSelected ? 1 : altScale;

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
          sortKey: isSelected ? -10_000 : -item.score,
          isRail: s.vehicleType === 'train' ? 1 : 0,
        },
      });
    }

    fcRef.current = { type: 'FeatureCollection', features };
    if (visible && stops.length > 0 && map.getStyle() && !map.getLayer(STOPS_ICONS_LAYER_ID)) {
      syncLayers();
    }
    const src = map.getSource(STOPS_SOURCE_ID) as GeoJSONSource | undefined;
    if (src) {
      src.setData(fcRef.current);
    }
  }, [map, stops, altitude, selectedStopId, visible, syncLayers]);

  const syncZoomVisibility = useCallback(() => {
    try {
      const iconsExists = Boolean(map.getLayer(STOPS_ICONS_LAYER_ID));
      const labelsExists = Boolean(map.getLayer(STOPS_LABELS_LAYER_ID));
      if (!iconsExists && !labelsExists) return;

      const liveAlt = zoomToAltitudeMeters(map.getZoom(), map.getCenter().lat);
      const nextMode: 'all' | 'rail' | 'hidden' =
        !visible || liveAlt > RAIL_STATION_MAX_ALTITUDE_M
          ? 'hidden'
          : liveAlt > STOP_LAYER_MAX_ALTITUDE_M
            ? 'rail'
            : 'all';

      if (zoomModeRef.current === nextMode) return;
      zoomModeRef.current = nextMode;

      if (iconsExists) {
        if (nextMode === 'hidden') {
          map.setLayoutProperty(STOPS_ICONS_LAYER_ID, 'visibility', 'none');
        } else {
          map.setFilter(
            STOPS_ICONS_LAYER_ID,
            nextMode === 'rail' ? ['==', ['get', 'isRail'], 1] : null,
          );
          map.setLayoutProperty(STOPS_ICONS_LAYER_ID, 'visibility', 'visible');
        }
      }
      if (labelsExists) {
        map.setLayoutProperty(
          STOPS_LABELS_LAYER_ID,
          'visibility',
          nextMode === 'all' ? 'visible' : 'none',
        );
      }
    } catch {
      // Ignore while style is transitioning
    }
  }, [map, visible]);

  useEffect(() => {
    syncZoomVisibility();
  }, [syncZoomVisibility, stops]);

  useEffect(() => {
    const onStyleLoad = () => {
      zoomModeRef.current = null;
      syncLayers();
      syncZoomVisibility();
    };
    if (map.getStyle()) {
      onStyleLoad();
    }
    map.on('style.load', onStyleLoad);
    map.on('zoom', syncZoomVisibility);

    return () => {
      map.off('style.load', onStyleLoad);
      map.off('zoom', syncZoomVisibility);
      safeRemoveLayer(map, STOPS_LABELS_LAYER_ID);
      safeRemoveLayer(map, STOPS_ICONS_LAYER_ID);
      safeRemoveSource(map, STOPS_SOURCE_ID);
    };
  }, [map, syncLayers, syncZoomVisibility]);

  return null;
}
