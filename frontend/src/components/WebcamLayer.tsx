import { memo, useEffect, useRef, useState } from 'react';
import type { GeoJSONSource, Map as MapLibreMap } from 'maplibre-gl';
import { snapBBoxToGrid } from '../utils/bboxSnap';
import { API_HTTP_BASE } from '../hooks/useStopArrivals';
import type { BoundingBox, WebcamRecord, WebcamsResponse } from '../types';
import { ensureOverlayAnchors, OVERLAY_ANCHORS } from '../utils/mapStyles';
import { ensureWebcamSprite } from '../utils/vehicleIcons';

const WEBCAM_SOURCE_ID = 'webcam-source';
const WEBCAM_CLUSTERS_LAYER_ID = 'webcam-clusters-layer';
const WEBCAM_CLUSTER_COUNT_LAYER_ID = 'webcam-cluster-count-layer';
export const WEBCAM_PINS_LAYER_ID = 'webcam-pins-layer';

const MAX_WEBCAM_ALTITUDE_M = 2_500_000;
const EMPTY_FC: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };

interface WebcamLayerProps {
  map: MapLibreMap;
  visible: boolean;
  bbox: BoundingBox;
  altitude: number;
  selectedWebcamId?: string | null;
  onWebcamsCache?: (webcams: WebcamRecord[]) => void;
}

function WebcamLayerImpl({
  map,
  visible,
  bbox,
  altitude,
  selectedWebcamId,
  onWebcamsCache,
}: WebcamLayerProps) {
  const [webcams, setWebcams] = useState<WebcamRecord[]>([]);
  const fcRef = useRef<GeoJSON.FeatureCollection>(EMPTY_FC);
  const onCacheRef = useRef(onWebcamsCache);
  const lastFetchKeyRef = useRef('');
  onCacheRef.current = onWebcamsCache;

  useEffect(() => {
    if (!visible || altitude > MAX_WEBCAM_ALTITUDE_M) {
      lastFetchKeyRef.current = '';
      setWebcams([]);
      return;
    }

    const snapped = snapBBoxToGrid(bbox);
    const zoomLevel = Math.round(map.getZoom());
    const fetchKey = `${snapped.key}|${zoomLevel}`;
    if (lastFetchKeyRef.current === fetchKey) return;

    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const params = new URLSearchParams({
          ...snapped.params,
          zoom: String(zoomLevel),
          limit: '150',
        });

        const res = await fetch(`${API_HTTP_BASE}/api/webcams/bbox?${params.toString()}`, {
          signal: controller.signal,
        });
        if (!res.ok) return;
        const json = (await res.json()) as WebcamsResponse;
        if (!controller.signal.aborted) {
          lastFetchKeyRef.current = fetchKey;
          const list = json.webcams ?? [];
          setWebcams(list);
          if (list.length > 0) {
            onCacheRef.current?.(list);
          }
        }
      } catch {
        // Ignore abort/transient errors
      }
    }, 260);

    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [map, visible, bbox.minLat, bbox.maxLat, bbox.minLon, bbox.maxLon, altitude]);

  useEffect(() => {
    const features: GeoJSON.Feature[] = webcams.map((cam) => {
      const isSelected = cam.id === selectedWebcamId;
      const pickId = `webcam::${encodeURIComponent(cam.id)}::${encodeURIComponent(cam.title)}::${encodeURIComponent(cam.city ?? '')}`;
      return {
        type: 'Feature',
        geometry: {
          type: 'Point',
          coordinates: [cam.lon, cam.lat],
        },
        properties: {
          pickId,
          title: cam.title,
          city: cam.city ?? '',
          iconScale: isSelected ? 0.86 : 0.68,
          isSelected: isSelected ? 1 : 0,
        },
      };
    });

    fcRef.current = { type: 'FeatureCollection', features };
    try {
      if (!map.getStyle()) return;
      ensureWebcamSprite(map);
      ensureOverlayAnchors(map);
      const src = map.getSource(WEBCAM_SOURCE_ID) as GeoJSONSource | undefined;
      if (src) {
        src.setData(fcRef.current);
      }
    } catch {
      // Style may still be initializing; syncLayers listener below handles it
    }
  }, [map, webcams, selectedWebcamId]);

  useEffect(() => {
    const syncLayers = () => {
      try {
        if (!map.getStyle()) return;
        ensureWebcamSprite(map);
        ensureOverlayAnchors(map);

        if (!map.getSource(WEBCAM_SOURCE_ID)) {
          map.addSource(WEBCAM_SOURCE_ID, {
            type: 'geojson',
            data: fcRef.current,
            cluster: true,
            clusterMaxZoom: 9,
            clusterRadius: 42,
          });
        }

        if (!map.getLayer(WEBCAM_CLUSTERS_LAYER_ID)) {
          map.addLayer(
            {
              id: WEBCAM_CLUSTERS_LAYER_ID,
              type: 'circle',
              source: WEBCAM_SOURCE_ID,
              filter: ['has', 'point_count'],
              paint: {
                'circle-color': '#0284C7',
                'circle-radius': ['step', ['get', 'point_count'], 15, 10, 19, 30, 23],
                'circle-stroke-width': 2,
                'circle-stroke-color': '#FFFFFF',
              },
            },
            OVERLAY_ANCHORS.STOPS,
          );
        }

        if (!map.getLayer(WEBCAM_CLUSTER_COUNT_LAYER_ID)) {
          map.addLayer(
            {
              id: WEBCAM_CLUSTER_COUNT_LAYER_ID,
              type: 'symbol',
              source: WEBCAM_SOURCE_ID,
              filter: ['has', 'point_count'],
              layout: {
                'text-field': ['get', 'point_count_abbreviated'],
                'text-font': ['Noto Sans Bold'],
                'text-size': 11,
              },
              paint: {
                'text-color': '#FFFFFF',
              },
            },
            OVERLAY_ANCHORS.STOPS,
          );
        }

        if (!map.getLayer(WEBCAM_PINS_LAYER_ID)) {
          map.addLayer(
            {
              id: WEBCAM_PINS_LAYER_ID,
              type: 'symbol',
              source: WEBCAM_SOURCE_ID,
              filter: ['!', ['has', 'point_count']],
              layout: {
                'icon-image': 'webcam:pin',
                'icon-size': ['get', 'iconScale'],
                'icon-allow-overlap': true,
                'icon-ignore-placement': true,
                'text-field': ['step', ['zoom'], '', 11.5, ['get', 'title']],
                'text-font': ['Noto Sans Regular'],
                'text-size': 10.5,
                'text-offset': [0, 1.35],
                'text-anchor': 'top',
                'text-max-width': 13,
                'text-optional': true,
              },
              paint: {
                'text-color': '#0C4A6E',
                'text-halo-color': '#FFFFFF',
                'text-halo-width': 1.5,
              },
            },
            OVERLAY_ANCHORS.STOPS,
          );
        }

        const vis = visible ? 'visible' : 'none';
        for (const layerId of [
          WEBCAM_CLUSTERS_LAYER_ID,
          WEBCAM_CLUSTER_COUNT_LAYER_ID,
          WEBCAM_PINS_LAYER_ID,
        ]) {
          if (map.getLayer(layerId)) {
            map.setLayoutProperty(layerId, 'visibility', vis);
          }
        }

        const src = map.getSource(WEBCAM_SOURCE_ID) as GeoJSONSource | undefined;
        if (src) {
          src.setData(fcRef.current);
        }
      } catch {
        // Ignore transient style errors during style switches
      }
    };

    const handleClusterClick = async (e: maplibregl.MapMouseEvent) => {
      if (!map.getLayer(WEBCAM_CLUSTERS_LAYER_ID)) return;
      const features = map.queryRenderedFeatures(e.point, {
        layers: [WEBCAM_CLUSTERS_LAYER_ID],
      });
      if (!features.length) return;
      const clusterId = features[0].properties?.cluster_id as number | undefined;
      if (clusterId == null) return;
      const src = map.getSource(WEBCAM_SOURCE_ID) as GeoJSONSource | undefined;
      if (!src) return;
      try {
        const zoom = await src.getClusterExpansionZoom(clusterId);
        const coords = (features[0].geometry as GeoJSON.Point).coordinates as [number, number];
        map.easeTo({ center: coords, zoom });
      } catch {
        // ignore cluster zoom errors
      }
    };

    const handleStyleData = () => {
      try {
        if (!map.getStyle()) return;
        if (!map.getSource(WEBCAM_SOURCE_ID) || !map.getLayer(WEBCAM_PINS_LAYER_ID)) {
          syncLayers();
        }
      } catch {
        // Ignore transient style state during transitions
      }
    };

    syncLayers();
    map.on('style.load', syncLayers);
    map.on('styledata', handleStyleData);
    map.on('load', syncLayers);
    map.on('click', WEBCAM_CLUSTERS_LAYER_ID, handleClusterClick);

    return () => {
      map.off('style.load', syncLayers);
      map.off('styledata', handleStyleData);
      map.off('load', syncLayers);
      map.off('click', WEBCAM_CLUSTERS_LAYER_ID, handleClusterClick);
    };
  }, [map, visible]);

  return null;
}

export const WebcamLayer = memo(WebcamLayerImpl);
