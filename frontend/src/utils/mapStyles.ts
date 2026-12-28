import type {
  FillExtrusionLayerSpecification,
  Map as MapLibreMap,
  StyleSpecification,
} from 'maplibre-gl';
import type { MapStyle } from '../types';

const OPENFREEMAP_LIBERTY_URL = 'https://tiles.openfreemap.org/styles/liberty';
const ESRI_SATELLITE_TILES =
  'https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';

let cachedBaseLibertyStyle: StyleSpecification | null = null;
let pendingFetch: Promise<StyleSpecification> | null = null;

function buildMinimalFallbackStyle(satellite: boolean): StyleSpecification {
  const glyphs = 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf';
  if (satellite) {
    return {
      version: 8,
      glyphs,
      sources: {
        'esri-satellite': {
          type: 'raster',
          tiles: [ESRI_SATELLITE_TILES],
          tileSize: 256,
          maxzoom: 19,
          attribution: 'Tiles © Esri World Imagery',
        },
      },
      layers: [
        {
          id: 'esri-satellite-layer',
          type: 'raster',
          source: 'esri-satellite',
        },
      ],
    };
  }

  return {
    version: 8,
    glyphs,
    sources: {
      'esri-street': {
        type: 'raster',
        tiles: [
          'https://services.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
        ],
        tileSize: 256,
        maxzoom: 19,
        attribution: 'Tiles © Esri World Street Map',
      },
    },
    layers: [
      {
        id: 'esri-street-layer',
        type: 'raster',
        source: 'esri-street',
      },
    ],
  };
}

async function loadLibertyBaseStyle(): Promise<StyleSpecification> {
  if (cachedBaseLibertyStyle) return cachedBaseLibertyStyle;
  if (!pendingFetch) {
    pendingFetch = fetch(OPENFREEMAP_LIBERTY_URL)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json() as Promise<StyleSpecification>;
      })
      .then((style) => {
        cachedBaseLibertyStyle = style;
        return style;
      })
      .finally(() => {
        pendingFetch = null;
      });
  }
  return pendingFetch;
}

function cloneStyle(style: StyleSpecification): StyleSpecification {
  return JSON.parse(JSON.stringify(style)) as StyleSpecification;
}

const SHOP_ONLY_POI_CLASSES = [
  'shop',
  'grocery',
  'supermarket',
  'convenience',
  'bakery',
  'butcher',
  'beverages',
  'clothes',
  'clothing_store',
  'shoes',
  'shoe',
  'department_store',
  'electronics',
  'hardware',
  'furniture',
  'florist',
  'jewelry',
  'books',
  'book',
  'gift',
  'mall',
  'shopping_mall',
  'pharmacy',
  'optician',
  'hairdresser',
  'beauty',
  'cafe',
  'restaurant',
  'fast_food',
  'bar',
  'pub',
  'ice_cream',
];

const SHOP_ONLY_POI_CONDITION = [
  'all',
  ['has', 'name'],
  [
    'any',
    ['in', ['get', 'class'], ['literal', SHOP_ONLY_POI_CLASSES]],
    ['in', ['get', 'subclass'], ['literal', SHOP_ONLY_POI_CLASSES]],
  ],
];

function buildShopOnlyPoiFilter(existingFilter: unknown): unknown {
  return existingFilter
    ? ['all', existingFilter, SHOP_ONLY_POI_CONDITION]
    : SHOP_ONLY_POI_CONDITION;
}

function suppressBaseTransitPoiLayer(layer: StyleSpecification['layers'][number]): void {
  if (layer.type !== 'symbol') return;
  const sourceLayer = (layer as { 'source-layer'?: string })['source-layer'];
  if (sourceLayer !== 'poi') return;
  const existingFilter = (layer as { filter?: unknown }).filter;
  (layer as { filter?: unknown }).filter = buildShopOnlyPoiFilter(existingFilter);
  if (layer.layout && typeof layer.layout === 'object') {
    delete (layer.layout as Record<string, unknown>)['icon-image'];
  }
}

/**
 * Removes OpenFreeMap's built-in transit POI layers (`poi_transit`) and restricts
 * generic `poi_r*` layers to shop/commercial names only (hiding shelters, fountains, benches, etc.).
 */
export function suppressBaseTransitPoisOnMap(map: MapLibreMap): void {
  try {
    if (map.getLayer('poi_transit')) {
      map.removeLayer('poi_transit');
    }
    for (const poiLayerId of ['poi_r1', 'poi_r7', 'poi_r20']) {
      if (!map.getLayer(poiLayerId)) continue;
      const existing = map.getFilter(poiLayerId);
      const serialized = JSON.stringify(existing ?? '');
      if (!serialized.includes('clothing_store')) {
        map.setFilter(
          poiLayerId,
          buildShopOnlyPoiFilter(existing) as Parameters<MapLibreMap['setFilter']>[1],
        );
      }
      map.setLayoutProperty(poiLayerId, 'icon-image', undefined);
    }
  } catch {
    // Ignore if style is still transitioning
  }
}

export async function resolveMapLibreStyle(mode: MapStyle): Promise<StyleSpecification> {
  let base: StyleSpecification;
  try {
    base = cloneStyle(await loadLibertyBaseStyle());
  } catch {
    return buildMinimalFallbackStyle(mode === 'satellite');
  }

  base.projection = { type: 'globe' };

  if (mode === 'satellite') {
    const labelAndTransitLayers = base.layers.filter((layer) => {
      if (layer.id === 'poi_transit') return false;
      if (layer.type === 'symbol') return true;
      if (layer.id.includes('boundary')) return true;
      return false;
    });

    // Enhance halo contrast on labels over satellite imagery and suppress base transit POIs
    for (const layer of labelAndTransitLayers) {
      suppressBaseTransitPoiLayer(layer);
      if (layer.type === 'symbol') {
        layer.paint = {
          ...(layer.paint ?? {}),
          'text-halo-color': 'rgba(255,255,255,0.94)',
          'text-halo-width': 1.6,
          'text-halo-blur': 0.5,
        };
      }
    }

    return {
      ...base,
      sources: {
        ...base.sources,
        'esri-satellite': {
          type: 'raster',
          tiles: [ESRI_SATELLITE_TILES],
          tileSize: typeof window !== 'undefined' && (window.devicePixelRatio || 1) >= 2 ? 128 : 256,
          maxzoom: 19,
          attribution: 'Tiles © Esri World Imagery • Labels © OpenFreeMap',
        },
      },
      layers: [
        {
          id: 'esri-satellite-base',
          type: 'raster',
          source: 'esri-satellite',
          paint: {
            'raster-saturation': -0.08,
            'raster-contrast': 0.04,
          },
        },
        ...labelAndTransitLayers,
      ],
    };
  }

  // 'normal' or '3d': suppress base map poi_transit and poi transit icons (our StopLayer/AirportLayer handles stops cleanly without duplicates)
  base.layers = base.layers.filter((l) => l.id !== 'poi_transit');
  for (const layer of base.layers) {
    suppressBaseTransitPoiLayer(layer);
  }
  const has3dLayer = base.layers.some(
    (l) => l.type === 'fill-extrusion' || l.id === 'building-3d',
  );

  for (const layer of base.layers) {
    if (layer.type === 'fill-extrusion') {
      layer.minzoom = 13.2;
      layer.filter = ['!=', ['get', 'hide_3d'], true];
      layer.layout = {
        ...(layer.layout ?? {}),
        visibility: mode === '3d' ? 'visible' : 'none',
      };
      layer.paint = {
        ...(layer.paint ?? {}),
        'fill-extrusion-color': [
          'interpolate',
          ['linear'],
          ['coalesce', ['get', 'render_height'], 12],
          0,
          '#F5F5F4',
          35,
          '#E7E5E4',
          120,
          '#D6D3D1',
        ],
        'fill-extrusion-opacity': 0.88,
      };
    }
  }

  if (!has3dLayer && base.sources?.openmaptiles) {
    const firstSymbolIdx = base.layers.findIndex((l) => l.type === 'symbol');
    const extrusionLayer: FillExtrusionLayerSpecification = {
      id: 'building-3d',
      type: 'fill-extrusion',
      source: 'openmaptiles',
      'source-layer': 'building',
      minzoom: 13.2,
      filter: ['!=', ['get', 'hide_3d'], true],
      layout: {
        visibility: mode === '3d' ? 'visible' : 'none',
      },
      paint: {
        'fill-extrusion-color': [
          'interpolate',
          ['linear'],
          ['coalesce', ['get', 'render_height'], 12],
          0,
          '#F5F5F4',
          35,
          '#E7E5E4',
          120,
          '#D6D3D1',
        ],
        'fill-extrusion-height': [
          'interpolate',
          ['linear'],
          ['zoom'],
          13.2,
          0,
          13.9,
          ['coalesce', ['get', 'render_height'], ['get', 'height'], 10],
        ],
        'fill-extrusion-base': [
          'interpolate',
          ['linear'],
          ['zoom'],
          13.2,
          0,
          13.9,
          ['coalesce', ['get', 'render_min_height'], ['get', 'min_height'], 0],
        ],
        'fill-extrusion-opacity': 0.88,
      },
    };
    if (firstSymbolIdx >= 0) {
      base.layers.splice(firstSymbolIdx, 0, extrusionLayer);
    } else {
      base.layers.push(extrusionLayer);
    }
  }

  return base;
}

export const BUILDING_3D_SKYLINE_LAYER_ID = 'building-3d-skyline';
export const BUILDING_3D_LAYER_ID = 'building-3d';

/**
 * Two-tier LOD 3D buildings for MapLibre GL JS:
 * - `building-3d-skyline` (z11.5–z13.4): extrudes only tall buildings/landmarks (>= 18m)
 *   using a worker-side `filter`, so distant skylines appear early at <5% of the triangle cost.
 * - `building-3d` (z13.2+): extrudes all visible buildings (excluding `hide_3d`) with a smooth
 *   height ramp so geometry fades in cleanly without popping.
 */
export function optimize3dBuildingLayersOnMap(map: maplibregl.Map, visible: boolean): void {
  const style = map.getStyle();
  if (!style?.sources) return;
  const sources = style.sources as Record<string, { type?: string }>;
  const buildingSource = sources.openmaptiles
    ? 'openmaptiles'
    : Object.keys(sources).find((k) => sources[k]?.type === 'vector');
  if (!buildingSource) return;

  const layers = style.layers ?? [];
  const firstSymbolId = layers.find((l) => l.type === 'symbol')?.id;
  const vis = visible ? 'visible' : 'none';
  const buildingColor = [
    'interpolate',
    ['linear'],
    ['coalesce', ['get', 'render_height'], ['get', 'height'], 12],
    0,
    '#F5F5F4',
    35,
    '#E7E5E4',
    120,
    '#D6D3D1',
  ] as unknown as maplibregl.ExpressionSpecification;

  if (!map.getLayer(BUILDING_3D_SKYLINE_LAYER_ID)) {
    try {
      map.addLayer(
        {
          id: BUILDING_3D_SKYLINE_LAYER_ID,
          type: 'fill-extrusion',
          source: buildingSource,
          'source-layer': 'building',
          minzoom: 11.5,
          maxzoom: 13.4,
          filter: [
            'all',
            ['!=', ['get', 'hide_3d'], true],
            ['>=', ['coalesce', ['get', 'render_height'], ['get', 'height'], 0], 18],
          ],
          layout: { visibility: vis },
          paint: {
            'fill-extrusion-color': buildingColor,
            'fill-extrusion-height': [
              'interpolate',
              ['linear'],
              ['zoom'],
              11.5,
              0,
              12.3,
              ['coalesce', ['get', 'render_height'], ['get', 'height'], 18],
            ],
            'fill-extrusion-base': [
              'interpolate',
              ['linear'],
              ['zoom'],
              11.5,
              0,
              12.3,
              ['coalesce', ['get', 'render_min_height'], ['get', 'min_height'], 0],
            ],
            'fill-extrusion-opacity': 0.84,
            'fill-extrusion-vertical-gradient': true,
          },
        },
        firstSymbolId,
      );
    } catch {
      // Ignore if style is transitioning
    }
  } else {
    try {
      map.setLayoutProperty(BUILDING_3D_SKYLINE_LAYER_ID, 'visibility', vis);
    } catch {
      // Ignore
    }
  }

  if (map.getLayer(BUILDING_3D_LAYER_ID)) {
    try {
      map.setLayerZoomRange(BUILDING_3D_LAYER_ID, 13.2, 24);
      map.setFilter(BUILDING_3D_LAYER_ID, ['!=', ['get', 'hide_3d'], true]);
      map.setPaintProperty(BUILDING_3D_LAYER_ID, 'fill-extrusion-color', buildingColor);
      map.setPaintProperty(BUILDING_3D_LAYER_ID, 'fill-extrusion-height', [
        'interpolate',
        ['linear'],
        ['zoom'],
        13.2,
        0,
        13.9,
        ['coalesce', ['get', 'render_height'], ['get', 'height'], 10],
      ]);
      map.setPaintProperty(BUILDING_3D_LAYER_ID, 'fill-extrusion-base', [
        'interpolate',
        ['linear'],
        ['zoom'],
        13.2,
        0,
        13.9,
        ['coalesce', ['get', 'render_min_height'], ['get', 'min_height'], 0],
      ]);
      map.setPaintProperty(BUILDING_3D_LAYER_ID, 'fill-extrusion-opacity', 0.88);
      map.setPaintProperty(BUILDING_3D_LAYER_ID, 'fill-extrusion-vertical-gradient', true);
      map.setLayoutProperty(BUILDING_3D_LAYER_ID, 'visibility', vis);
    } catch {
      // Ignore if layer is absent during style swaps
    }
  } else {
    try {
      map.addLayer(
        {
          id: BUILDING_3D_LAYER_ID,
          type: 'fill-extrusion',
          source: buildingSource,
          'source-layer': 'building',
          minzoom: 13.2,
          filter: ['!=', ['get', 'hide_3d'], true],
          layout: { visibility: vis },
          paint: {
            'fill-extrusion-color': buildingColor,
            'fill-extrusion-height': [
              'interpolate',
              ['linear'],
              ['zoom'],
              13.2,
              0,
              13.9,
              ['coalesce', ['get', 'render_height'], ['get', 'height'], 10],
            ],
            'fill-extrusion-base': [
              'interpolate',
              ['linear'],
              ['zoom'],
              13.2,
              0,
              13.9,
              ['coalesce', ['get', 'render_min_height'], ['get', 'min_height'], 0],
            ],
            'fill-extrusion-opacity': 0.88,
            'fill-extrusion-vertical-gradient': true,
          },
        },
        firstSymbolId,
      );
    } catch {
      // Ignore
    }
  }
}

export function setBuilding3dVisibilityOnMap(map: maplibregl.Map, visible: boolean): void {
  const vis = visible ? 'visible' : 'none';
  for (const id of [BUILDING_3D_SKYLINE_LAYER_ID, BUILDING_3D_LAYER_ID]) {
    try {
      if (map.getLayer(id)) {
        map.setLayoutProperty(id, 'visibility', vis);
      }
    } catch {
      // Ignore if layer is absent during style swaps
    }
  }
}

export const OVERLAY_ANCHORS = {
  ROUTES: 'overlay-anchor-routes',
  STOPS: 'overlay-anchor-stops',
  AIRPORTS: 'overlay-anchor-airports',
  VEHICLES: 'overlay-anchor-vehicles',
} as const;

const ORDERED_ANCHORS = [
  OVERLAY_ANCHORS.ROUTES,
  OVERLAY_ANCHORS.STOPS,
  OVERLAY_ANCHORS.AIRPORTS,
  OVERLAY_ANCHORS.VEHICLES,
];

export function ensureOverlayAnchors(map: MapLibreMap): boolean {
  // Note: do NOT gate on map.isStyleLoaded() — in MapLibre GL JS, isStyleLoaded() returns false
  // whenever vector tiles or GeoJSON updates are still streaming, even after `style.load` has fired
  // (when style._loaded is already true and addSource/addLayer are valid).
  try {
    if (typeof map.getStyle === 'function' && !map.getStyle()) {
      return false;
    }
    if (!map.getSource('overlay-anchor-src')) {
      map.addSource('overlay-anchor-src', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });
    }
    for (const id of ORDERED_ANCHORS) {
      if (!map.getLayer(id)) {
        map.addLayer({
          id,
          type: 'circle',
          source: 'overlay-anchor-src',
          paint: { 'circle-radius': 0, 'circle-opacity': 0 },
        });
      }
    }
    return true;
  } catch {
    // Style JSON may still be initializing (Style is not done loading); callers retry on style.load/styledata.
    return false;
  }
}

export function safeRemoveLayer(map: MapLibreMap, layerId: string): void {
  try {
    if (map.getLayer(layerId)) map.removeLayer(layerId);
  } catch {
    // Map instance may already be disposed during parent teardown
  }
}

export function safeRemoveSource(map: MapLibreMap, sourceId: string): void {
  try {
    if (map.getSource(sourceId)) map.removeSource(sourceId);
  } catch {
    // Map instance may already be disposed during parent teardown
  }
}

export function applyLightGlobeAtmosphere(map: MapLibreMap): void {
  try {
    syncProjectionForZoom(map);
    map.setSky({
      'sky-color': '#F5F5F4',
      'sky-horizon-blend': 0.55,
      'horizon-color': '#FFFFFF',
      'horizon-fog-blend': 0.65,
      'fog-color': '#F5F5F4',
      'fog-ground-blend': 0.45,
      'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 0.8, 5, 0.3, 7, 0],
    });
  } catch {
    // Graceful no-op on partial/mock Map instances
  }
}

const CUSTOM_OVERLAY_PREFIXES = [
  'overlay-anchor-',
  'vehicles-',
  'stops-',
  'airports-',
  'airport-',
  'fuel-',
  'parking-',
  'micromobility-',
  'webcam-',
  'everyday-',
  'route-',
  'planned-route-',
  'selected-place-',
  'esri-satellite',
];

const projectionModeByMap = new WeakMap<MapLibreMap, 'globe' | 'mercator'>();

/**
 * Switches MapLibre projection between 'globe' (world/continent view) and 'mercator'
 * (regional/street view) with hysteresis to avoid thrashing and improve crispness & FPS.
 */
export function syncProjectionForZoom(map: MapLibreMap): void {
  try {
    const z = map.getZoom();
    const current = projectionModeByMap.get(map);
    if (z >= 6.8 && current !== 'mercator') {
      projectionModeByMap.set(map, 'mercator');
      map.setProjection({ type: 'mercator' });
    } else if (z <= 6.2 && current !== 'globe') {
      projectionModeByMap.set(map, 'globe');
      map.setProjection({ type: 'globe' });
    }
  } catch {
    // Ignore on partial/mock maps
  }
}

interface SatelliteSnapshot {
  hiddenBaseLayerIds: string[];
  originalSymbolPaint: Array<{
    layerId: string;
    haloColor: unknown;
    haloWidth: unknown;
    haloBlur: unknown;
  }>;
  applied: boolean;
}

const satelliteSnapshotByMap = new WeakMap<MapLibreMap, SatelliteSnapshot>();

/**
 * Zero-rebuild instant toggle between base vector map and Esri World Imagery satellite.
 * Avoids destructive `map.setStyle()` so all overlay sources, layers, and sprites stay alive.
 */
export function applySatelliteModeOnMap(map: MapLibreMap, isSatellite: boolean): void {
  try {
    const style = map.getStyle();
    if (!style || !Array.isArray(style.layers)) return;

    let snap = satelliteSnapshotByMap.get(map);
    if (!snap) {
      const hiddenBaseLayerIds: string[] = [];
      const originalSymbolPaint: SatelliteSnapshot['originalSymbolPaint'] = [];
      for (const layer of style.layers) {
        const id = layer.id;
        if (CUSTOM_OVERLAY_PREFIXES.some((p) => id.startsWith(p))) continue;
        if (id === 'building-3d' || layer.type === 'fill-extrusion') continue;
        if (layer.type === 'symbol') {
          const p = (layer.paint ?? {}) as Record<string, unknown>;
          originalSymbolPaint.push({
            layerId: id,
            haloColor: p['text-halo-color'],
            haloWidth: p['text-halo-width'],
            haloBlur: p['text-halo-blur'],
          });
          continue;
        }
        if (id.includes('boundary')) continue;
        hiddenBaseLayerIds.push(id);
      }
      snap = { hiddenBaseLayerIds, originalSymbolPaint, applied: false };
      satelliteSnapshotByMap.set(map, snap);
    }

    if (isSatellite) {
      if (!map.getSource('esri-satellite')) {
        const tileSize =
          typeof window !== 'undefined' && (window.devicePixelRatio || 1) >= 2 ? 128 : 256;
        map.addSource('esri-satellite', {
          type: 'raster',
          tiles: [ESRI_SATELLITE_TILES],
          tileSize,
          maxzoom: 19,
          attribution: 'Tiles © Esri World Imagery • Labels © OpenFreeMap',
        });
      }
      if (!map.getLayer('esri-satellite-base')) {
        const beforeLayer = style.layers.find(
          (l) =>
            !CUSTOM_OVERLAY_PREFIXES.some((p) => l.id.startsWith(p)) &&
            (l.type === 'symbol' || l.id.includes('boundary')),
        );
        const firstAnchor = style.layers.find((l) => l.id.startsWith('overlay-anchor-'));
        const beforeId = beforeLayer?.id ?? firstAnchor?.id;
        map.addLayer(
          {
            id: 'esri-satellite-base',
            type: 'raster',
            source: 'esri-satellite',
            layout: { visibility: 'visible' },
            paint: {
              'raster-saturation': -0.08,
              'raster-contrast': 0.04,
            },
          },
          beforeId,
        );
      } else {
        map.setLayoutProperty('esri-satellite-base', 'visibility', 'visible');
      }

      for (const id of snap.hiddenBaseLayerIds) {
        if (map.getLayer(id)) {
          map.setLayoutProperty(id, 'visibility', 'none');
        }
      }
      for (const item of snap.originalSymbolPaint) {
        if (!map.getLayer(item.layerId)) continue;
        map.setPaintProperty(item.layerId, 'text-halo-color', 'rgba(255,255,255,0.94)');
        map.setPaintProperty(item.layerId, 'text-halo-width', 1.6);
        map.setPaintProperty(item.layerId, 'text-halo-blur', 0.5);
      }
      snap.applied = true;
    } else if (snap.applied) {
      if (map.getLayer('esri-satellite-base')) {
        map.setLayoutProperty('esri-satellite-base', 'visibility', 'none');
      }
      for (const id of snap.hiddenBaseLayerIds) {
        if (map.getLayer(id)) {
          map.setLayoutProperty(id, 'visibility', 'visible');
        }
      }
      for (const item of snap.originalSymbolPaint) {
        if (!map.getLayer(item.layerId)) continue;
        map.setPaintProperty(
          item.layerId,
          'text-halo-color',
          (item.haloColor ?? 'rgba(255,255,255,0.85)') as string,
        );
        map.setPaintProperty(
          item.layerId,
          'text-halo-width',
          (item.haloWidth ?? 1.0) as number,
        );
        map.setPaintProperty(
          item.layerId,
          'text-halo-blur',
          (item.haloBlur ?? 0.5) as number,
        );
      }
      snap.applied = false;
    }
  } catch {
    // Graceful no-op while style transitions
  }
}
