import { memo, useEffect, useMemo, useRef, useState } from 'react';
import type { GeoJSONSource, LayerSpecification, Map as MapLibreMap } from 'maplibre-gl';
import { snapBBoxToGrid } from '../utils/bboxSnap';
import { API_HTTP_BASE } from '../hooks/useStopArrivals';
import type {
  BoundingBox,
  EverydayEssentialsSubfilter,
  EverydayLayerKey,
  EverydayOverlayResponse,
  EverydayPoiRecord,
  ZtlZonePolygon,
} from '../types';
import { ensureOverlayAnchors, OVERLAY_ANCHORS } from '../utils/mapStyles';
import { getTightViewportBounds } from '../utils/cameraBounds';
import { buildFeatureSignature, spatialThinByAltitude } from '../utils/spatialThin';
import { ensureEverydayPoiSprite } from '../utils/vehicleIcons';

interface EverydayPoiLayerProps {
  map: MapLibreMap | null;
  bbox: BoundingBox | null;
  altitude: number;
  activeLayers: EverydayLayerKey[];
  essentialsSubfilter: EverydayEssentialsSubfilter;
  selectedPoiId: string | null;
  onPoisCache?: (items: EverydayPoiRecord[]) => void;
}

const POI_SOURCE_ID = 'everyday-poi-src';
const POI_CLUSTERS_LAYER_ID = 'everyday-poi-clusters-layer';
const POI_CLUSTER_COUNT_LAYER_ID = 'everyday-poi-cluster-count-layer';
const POI_PINS_LAYER_ID = 'everyday-poi-pins-layer';

const ZTL_SOURCE_ID = 'everyday-ztl-src';
const ZTL_FILL_LAYER_ID = 'everyday-ztl-fill-layer';
const ZTL_LINE_LAYER_ID = 'everyday-ztl-line-layer';

const EMPTY_FC: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };

export function buildEverydayPoiPinLayerSpec(): LayerSpecification {
  return {
    id: POI_PINS_LAYER_ID,
    type: 'symbol',
    source: POI_SOURCE_ID,
    filter: ['!', ['has', 'point_count']],
    layout: {
      'icon-image': ['get', 'iconImage'],
      'icon-size': [
        'interpolate',
        ['linear'],
        ['zoom'],
        4,
        0.58,
        10,
        0.74,
        15,
        0.9,
      ],
      'icon-allow-overlap': true,
      'icon-ignore-placement': false,
      'icon-padding': 2,
      'text-field': ['get', 'badgeLabel'],
      'text-font': ['Noto Sans Bold'],
      'text-size': 10.5,
      'text-offset': [0, 1.5],
      'text-anchor': 'top',
      'text-optional': true,
      'text-allow-overlap': false,
    },
    paint: {
      'text-color': '#111827',
      'text-halo-color': '#FFFFFF',
      'text-halo-width': 1.8,
    },
  };
}

/**
 * Single batched + clustered MapLibre overlay for all everyday services
 * (EV chargers, air/weather sensors, traffic sensors, ZTL polygons, parcel lockers, alerts, pharmacies/AED/water).
 */
function EverydayPoiLayerImpl({
  map,
  bbox,
  altitude,
  activeLayers,
  essentialsSubfilter,
  selectedPoiId,
  onPoisCache,
}: EverydayPoiLayerProps) {
  const [items, setItems] = useState<EverydayPoiRecord[]>([]);
  const [ztlZones, setZtlZones] = useState<ZtlZonePolygon[]>([]);
  const abortRef = useRef<AbortController | null>(null);
  const altitudeRef = useRef(altitude);
  altitudeRef.current = altitude;
  const lastQueryKeyRef = useRef('');
  const lastPoiSigRef = useRef('');
  const lastZtlSigRef = useRef('');
  const fcPoiRef = useRef<GeoJSON.FeatureCollection>(EMPTY_FC);
  const fcZtlRef = useRef<GeoJSON.FeatureCollection>(EMPTY_FC);
  const onCacheRef = useRef(onPoisCache);
  onCacheRef.current = onPoisCache;

  const layersKey = useMemo(() => [...activeLayers].sort().join(','), [activeLayers]);
  const isVisible = activeLayers.length > 0;

  const queryKey = useMemo(() => {
    if (!isVisible || !bbox) return '';
    return `${layersKey}|${essentialsSubfilter}|${bbox.minLat.toFixed(2)},${bbox.maxLat.toFixed(2)},${bbox.minLon.toFixed(2)},${bbox.maxLon.toFixed(2)}`;
  }, [isVisible, bbox, layersKey, essentialsSubfilter]);

  useEffect(() => {
    if (!isVisible || !bbox || !queryKey) {
      abortRef.current?.abort();
      setItems([]);
      setZtlZones([]);
      lastQueryKeyRef.current = '';
      return;
    }

    const tightBounds = getTightViewportBounds(map, bbox, 0.2);
    const snapped = snapBBoxToGrid(tightBounds);
    const snappedQueryKey = `${snapped.key}|${layersKey}|${essentialsSubfilter}`;
    if (lastQueryKeyRef.current === snappedQueryKey) return;

    const timer = window.setTimeout(() => {
      abortRef.current?.abort();
      const ac = new AbortController();
      abortRef.current = ac;

      const params = new URLSearchParams({
        ...snapped.params,
        layers: layersKey,
        essentialsType: essentialsSubfilter,
        max: altitudeRef.current > 120_000 ? '180' : '300',
      });

      fetch(`${API_HTTP_BASE}/api/everyday/bbox?${params.toString()}`, {
        signal: ac.signal,
      })
        .then((res) => (res.ok ? (res.json() as Promise<EverydayOverlayResponse>) : null))
        .then((data) => {
          if (!data || ac.signal.aborted) return;
          lastQueryKeyRef.current = snappedQueryKey;
          const loaded = Array.isArray(data.items) ? data.items : [];
          setItems(loaded);
          setZtlZones(Array.isArray(data.ztlZones) ? data.ztlZones : []);
          if (loaded.length > 0) {
            onCacheRef.current?.(loaded);
          }
        })
        .catch(() => {
          // Ignore aborted pans or offline endpoints
        });
    }, 220);

    return () => window.clearTimeout(timer);
  }, [isVisible, bbox, queryKey, layersKey, essentialsSubfilter]);

  useEffect(() => {
    if (!map) return;

    const ensureSourcesAndLayers = () => {
      if (!map.getStyle()) return;
      ensureOverlayAnchors(map);

      if (!map.getSource(ZTL_SOURCE_ID)) {
        map.addSource(ZTL_SOURCE_ID, { type: 'geojson', data: fcZtlRef.current });
      }
      const ztlBeforeAnchor = map.getLayer(OVERLAY_ANCHORS.STOPS)
        ? OVERLAY_ANCHORS.STOPS
        : undefined;
      const pinBeforeAnchor = map.getLayer(OVERLAY_ANCHORS.VEHICLES)
        ? OVERLAY_ANCHORS.VEHICLES
        : undefined;

      if (!map.getLayer(ZTL_FILL_LAYER_ID)) {
        map.addLayer(
          {
            id: ZTL_FILL_LAYER_ID,
            type: 'fill',
            source: ZTL_SOURCE_ID,
            paint: {
              'fill-color': '#F59E0B',
              'fill-opacity': 0.14,
            },
          },
          ztlBeforeAnchor,
        );
      }
      if (!map.getLayer(ZTL_LINE_LAYER_ID)) {
        map.addLayer(
          {
            id: ZTL_LINE_LAYER_ID,
            type: 'line',
            source: ZTL_SOURCE_ID,
            paint: {
              'line-color': '#D97706',
              'line-width': 2.2,
              'line-dasharray': [2.5, 1.5],
            },
          },
          ztlBeforeAnchor,
        );
      }

      if (!map.getSource(POI_SOURCE_ID)) {
        map.addSource(POI_SOURCE_ID, {
          type: 'geojson',
          data: fcPoiRef.current,
          cluster: true,
          clusterMaxZoom: 11,
          clusterRadius: 36,
        });
      }
      if (!map.getLayer(POI_CLUSTERS_LAYER_ID)) {
        map.addLayer(
          {
            id: POI_CLUSTERS_LAYER_ID,
            type: 'circle',
            source: POI_SOURCE_ID,
            filter: ['has', 'point_count'],
            paint: {
              'circle-color': '#0F766E',
              'circle-radius': ['step', ['get', 'point_count'], 14, 15, 18, 45, 22],
              'circle-stroke-width': 2,
              'circle-stroke-color': '#FFFFFF',
            },
          },
          pinBeforeAnchor,
        );
      }
      if (!map.getLayer(POI_CLUSTER_COUNT_LAYER_ID)) {
        map.addLayer(
          {
            id: POI_CLUSTER_COUNT_LAYER_ID,
            type: 'symbol',
            source: POI_SOURCE_ID,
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
          pinBeforeAnchor,
        );
      }
      if (!map.getLayer(POI_PINS_LAYER_ID)) {
        map.addLayer(buildEverydayPoiPinLayerSpec(), pinBeforeAnchor);
      }

      const vis = isVisible ? 'visible' : 'none';
      for (const id of [
        ZTL_FILL_LAYER_ID,
        ZTL_LINE_LAYER_ID,
        POI_CLUSTERS_LAYER_ID,
        POI_CLUSTER_COUNT_LAYER_ID,
        POI_PINS_LAYER_ID,
      ]) {
        if (map.getLayer(id)) {
          map.setLayoutProperty(id, 'visibility', vis);
        }
      }
    };

    try {
      ensureSourcesAndLayers();

      const thinned = isVisible
        ? spatialThinByAltitude(items, altitude, {
            selectedId: selectedPoiId,
            maxItems: 180,
          })
        : [];
      const showBadges = altitude <= 18_000;
      const poiSig = buildFeatureSignature(
        thinned,
        `${selectedPoiId ?? ''}|${showBadges ? 'B' : 'N'}|${isVisible ? 1 : 0}`,
      );
      if (poiSig !== lastPoiSigRef.current) {
        lastPoiSigRef.current = poiSig;
        fcPoiRef.current = {
          type: 'FeatureCollection',
          features: thinned.map((item) => {
            const isSelected = item.id === selectedPoiId;
            return {
              type: 'Feature' as const,
              geometry: { type: 'Point' as const, coordinates: [item.lon, item.lat] },
              properties: {
                pickId: `poi::${encodeURIComponent(item.id)}::${item.category}::${encodeURIComponent(item.title)}::${encodeURIComponent(item.subtitle || '')}::${encodeURIComponent(item.badge || '')}`,
                iconImage: ensureEverydayPoiSprite(map, item.category, item.status),
                badgeLabel: isSelected || (showBadges && item.badge) ? (item.badge || '') : '',
                isSelected: isSelected ? 1 : 0,
              },
            };
          }),
        };
        const poiSrc = map.getSource(POI_SOURCE_ID) as GeoJSONSource | undefined;
        poiSrc?.setData(fcPoiRef.current);
      }

      const showZtl = isVisible && activeLayers.includes('traffic');
      const ztlSig = buildFeatureSignature(showZtl ? ztlZones : [], showZtl ? '1' : '0');
      if (ztlSig !== lastZtlSigRef.current) {
        lastZtlSigRef.current = ztlSig;
        fcZtlRef.current = {
          type: 'FeatureCollection',
          features: showZtl
            ? ztlZones.map((z) => ({
                type: 'Feature' as const,
                geometry: z.geometry,
                properties: { id: z.id, name: z.name, city: z.city },
              }))
            : [],
        };
        const ztlSrc = map.getSource(ZTL_SOURCE_ID) as GeoJSONSource | undefined;
        ztlSrc?.setData(fcZtlRef.current);
      }
    } catch {
      // Ignore transient style state transitions
    }

    const handleStyleLoad = () => {
      lastPoiSigRef.current = '';
      lastZtlSigRef.current = '';
      try {
        ensureSourcesAndLayers();
      } catch {
        // Ignore style init race
      }
    };

    const handleStyleData = () => {
      try {
        if (!map.getStyle()) return;
        if (!map.getSource(POI_SOURCE_ID) || !map.getLayer(POI_PINS_LAYER_ID)) {
          ensureSourcesAndLayers();
        }
      } catch {
        // Ignore mid-destroy style calls
      }
    };

    const handleClusterClick = async (e: maplibregl.MapMouseEvent) => {
      if (!map.getLayer(POI_CLUSTERS_LAYER_ID)) return;
      const feats = map.queryRenderedFeatures(e.point, { layers: [POI_CLUSTERS_LAYER_ID] });
      if (!feats.length) return;
      const clusterId = feats[0].properties?.cluster_id as number | undefined;
      if (clusterId == null) return;
      const src = map.getSource(POI_SOURCE_ID) as GeoJSONSource | undefined;
      if (!src) return;
      try {
        const zoom = await src.getClusterExpansionZoom(clusterId);
        const coords = (feats[0].geometry as GeoJSON.Point).coordinates as [number, number];
        map.easeTo({ center: coords, zoom });
      } catch {
        // Ignore cluster expansion error
      }
    };

    map.on('style.load', handleStyleLoad);
    map.on('styledata', handleStyleData);
    map.on('click', POI_CLUSTERS_LAYER_ID, handleClusterClick);

    return () => {
      map.off('style.load', handleStyleLoad);
      map.off('styledata', handleStyleData);
      map.off('click', POI_CLUSTERS_LAYER_ID, handleClusterClick);
    };
  }, [map, items, ztlZones, altitude, isVisible, activeLayers, selectedPoiId]);

  return null;
}

export const EverydayPoiLayer = memo(EverydayPoiLayerImpl);
