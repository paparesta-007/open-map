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
          tileSize: 256,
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
    if (layer.id === 'building-3d' || layer.type === 'fill-extrusion') {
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
      minzoom: 13.5,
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
          13.5,
          0,
          14.2,
          ['coalesce', ['get', 'render_height'], 10],
        ],
        'fill-extrusion-base': [
          'interpolate',
          ['linear'],
          ['zoom'],
          13.5,
          0,
          14.2,
          ['coalesce', ['get', 'render_min_height'], 0],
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
    map.setProjection({ type: 'globe' });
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
