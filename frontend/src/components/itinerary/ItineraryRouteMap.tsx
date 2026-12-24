import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import maplibregl, { type GeoJSONSource } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import {
  Bike,
  BusFront,
  Car,
  Clock3,
  DoorOpen,
  Flag,
  Footprints,
  Maximize2,
  Ship,
  TrainFront,
  TrainFrontTunnel,
  TramFront,
} from 'lucide-react';
import {
  formatClockOffset,
  MODE_META,
  type ItineraryVisualMode,
  type NormalizedOption,
} from './itineraryAdapter';
import {
  ensureOperatorSprite,
  ensureStaticMapSprites,
} from '../../utils/vehicleIcons';
import {
  buildVehicle3dFeatures,
  supports3dExtrusionModel,
} from '../../utils/vehicle3dGeometry';
import {
  cleanVehicleBadgeText,
  getContrastTextColor,
  resolveStopMarkerIconId,
  STOP_PIN_STYLE,
  VEHICLE_BADGE_STYLE,
} from '../../utils/mapMarkerTheme';
import { resolveOperatorLogo } from '../../../../shared/utils/operatorLogos';
import type { VehicleType } from '../../types';
import { runWhenMapReady } from '../../utils/mapReady';

function getModeIcon(mode: ItineraryVisualMode) {
  switch (mode) {
    case 'metro':
      return TrainFrontTunnel;
    case 'tram':
      return TramFront;
    case 'bus':
      return BusFront;
    case 'ferry':
      return Ship;
    case 'car':
      return Car;
    case 'bike':
      return Bike;
    case 'walk':
      return Footprints;
    default:
      return TrainFront;
  }
}

/** Interpolates a [lon, lat] position along a polyline for progress in [0, 1]. */
function interpolateLngLat(coords: Array<[number, number]>, progress: number): [number, number] {
  if (coords.length === 0) return [7.6869, 45.0703];
  if (coords.length === 1 || progress <= 0) return coords[0];
  if (progress >= 1) return coords[coords.length - 1];

  const lengths: number[] = [0];
  let total = 0;
  for (let i = 1; i < coords.length; i++) {
    const dx = coords[i][0] - coords[i - 1][0];
    const dy = coords[i][1] - coords[i - 1][1];
    total += Math.hypot(dx, dy);
    lengths.push(total);
  }
  if (total === 0) return coords[0];

  const target = progress * total;
  let segIdx = 0;
  while (segIdx < lengths.length - 2 && lengths[segIdx + 1] < target) {
    segIdx++;
  }
  const segLen = lengths[segIdx + 1] - lengths[segIdx];
  const t = segLen > 0 ? (target - lengths[segIdx]) / segLen : 0;
  const a = coords[segIdx];
  const b = coords[segIdx + 1];
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

export interface LiveLegVehicle {
  id: string;
  lat: number;
  lon: number;
  speedKmh?: number;
  heading?: number;
  label?: string;
  state: 'approaching' | 'active';
  vehicleType?: VehicleType;
  operator?: string;
  source?: string;
}

function visualModeToVehicleType(mode: ItineraryVisualMode): VehicleType {
  switch (mode) {
    case 'metro':
      return 'metro';
    case 'tram':
      return 'tram';
    case 'bus':
      return 'bus';
    case 'ferry':
      return 'ship';
    case 'express':
    case 'intercity':
    case 'regional':
      return 'train';
    default:
      return 'bus';
  }
}

interface ItineraryRouteMapProps {
  option: NormalizedOption;
  minute: number;
  playing: boolean;
  onJump: (min: number) => void;
  focusCoord?: { lat: number; lon: number; zoom?: number; ts: number } | null;
  liveVehicles?: Record<string, LiveLegVehicle>;
}

export default function ItineraryRouteMap({
  option,
  minute,
  playing,
  onJump,
  focusCoord,
  liveVehicles,
}: ItineraryRouteMapProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const markerRef = useRef<maplibregl.Marker | null>(null);
  const onJumpRef = useRef(onJump);
  onJumpRef.current = onJump;
  const [is3d, setIs3d] = useState(false);

  const [pinEl] = useMemo(() => {
    const el = document.createElement('div');
    el.className = 'trip-pin';
    return [el];
  }, []);

  const legLngLats = useMemo(
    () =>
      option.legs.map((leg) =>
        leg.shape
          .filter(([lat, lon]) => Number.isFinite(lat) && Number.isFinite(lon))
          .map(([lat, lon]) => [lon, lat] as [number, number]),
      ),
    [option.legs],
  );

  const allCoords = useMemo(() => legLngLats.flat(), [legLngLats]);

  const done = minute >= option.totalMinutes;
  const activeIdx = done
    ? Math.max(0, option.legs.length - 1)
    : Math.max(
        0,
        option.legs.findIndex((l) => l.end > minute),
      );
  const activeLeg = option.legs[activeIdx];
  const waiting = activeLeg ? minute < activeLeg.start : false;

  const currentPos = useMemo<[number, number]>(() => {
    if (!activeLeg) return allCoords[0] || [7.6869, 45.0703];
    const line = legLngLats[activeIdx] || [];
    if (line.length === 0) return [activeLeg.fromLon, activeLeg.fromLat];
    if (waiting) return line[0];
    if (done) return line[line.length - 1];
    const ratio = (minute - activeLeg.start) / Math.max(1, activeLeg.minutes);
    return interpolateLngLat(line, Math.max(0, Math.min(1, ratio)));
  }, [activeLeg, activeIdx, legLngLats, allCoords, waiting, done, minute]);

  const fitFullRoute = () => {
    const map = mapRef.current;
    if (!map || allCoords.length === 0) return;
    const bounds = new maplibregl.LngLatBounds(allCoords[0], allCoords[0]);
    for (const c of allCoords) bounds.extend(c);
    map.fitBounds(bounds, {
      padding: { top: 76, bottom: 48, left: 44, right: 56 },
      maxZoom: 15,
      duration: 450,
    });
  };

  useEffect(() => {
    const el = containerRef.current;
    if (!el || allCoords.length === 0) return;

    // Keep OpenFreeMap liberty style intact so OSM station entrances / subway_entrance POIs remain visible at street zoom
    const isLongTrip = allCoords.length >= 2 && option.legs.some((l) => l.distanceMeters > 30_000);
    const map = new maplibregl.Map({
      container: el,
      style: 'https://tiles.openfreemap.org/styles/liberty',
      center: allCoords[0],
      zoom: isLongTrip ? 10.5 : 13.5,
      attributionControl: false,
      pitchWithRotate: false,
    });

    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-right');
    mapRef.current = map;

    map.on('load', () => {
      // Register exact full-map stop & vehicle sprites
      ensureStaticMapSprites(map);

      // 1. Multi-color route polylines per leg
      const lineFeatures = option.legs
        .map((leg, i) => ({
          type: 'Feature' as const,
          properties: {
            legIndex: i,
            color: leg.visualMode === 'walk' ? '#64748b' : leg.brandColor || MODE_META[leg.visualMode].color,
            start: leg.start,
            isWalk: leg.visualMode === 'walk',
          },
          geometry: {
            type: 'LineString' as const,
            coordinates:
              legLngLats[i].length >= 2
                ? legLngLats[i]
                : [
                    [leg.fromLon, leg.fromLat],
                    [leg.toLon, leg.toLat],
                  ],
          },
        }))
        .filter((f) => f.geometry.coordinates.length >= 2);

      map.addSource('itin-lines', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: lineFeatures },
      });

      map.addLayer({
        id: 'itin-lines-casing',
        type: 'line',
        source: 'itin-lines',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': '#ffffff',
          'line-width': 9,
          'line-opacity': 0.94,
        },
      });

      map.addLayer({
        id: 'itin-lines-solid',
        type: 'line',
        source: 'itin-lines',
        filter: ['!=', ['get', 'isWalk'], true],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': ['get', 'color'],
          'line-width': 5,
          'line-opacity': 0.94,
        },
      });

      map.addLayer({
        id: 'itin-lines-walk',
        type: 'line',
        source: 'itin-lines',
        filter: ['==', ['get', 'isWalk'], true],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': '#64748b',
          'line-width': 4,
          'line-dasharray': [1.6, 1.8],
        },
      });

      map.on('click', 'itin-lines-solid', (e) => {
        const start = e.features?.[0]?.properties?.start;
        if (typeof start === 'number') onJumpRef.current(start);
      });
      map.on('click', 'itin-lines-walk', (e) => {
        const start = e.features?.[0]?.properties?.start;
        if (typeof start === 'number') onJumpRef.current(start);
      });
      map.on('mouseenter', 'itin-lines-solid', () => {
        map.getCanvas().style.cursor = 'pointer';
      });
      map.on('mouseleave', 'itin-lines-solid', () => {
        map.getCanvas().style.cursor = '';
      });

      // 2. Stop / transfer nodes (using exact full-map StopLayer sprites)
      const stopFeatures = [
        ...option.legs.map((leg) => ({
          type: 'Feature' as const,
          properties: {
            name: leg.fromName,
            jumpMin: leg.start,
            iconId:
              leg.visualMode === 'walk' || leg.visualMode === 'car' || leg.visualMode === 'bike'
                ? 'stop:bus'
                : resolveStopMarkerIconId(
                    map,
                    visualModeToVehicleType(leg.visualMode),
                    undefined,
                    leg.fromLat,
                    leg.fromLon,
                  ),
            isTransit:
              leg.visualMode !== 'walk' && leg.visualMode !== 'car' && leg.visualMode !== 'bike',
          },
          geometry: { type: 'Point' as const, coordinates: [leg.fromLon, leg.fromLat] },
        })),
        ...(option.legs.length > 0
          ? (() => {
              const lastLeg = option.legs[option.legs.length - 1];
              return [
                {
                  type: 'Feature' as const,
                  properties: {
                    name: lastLeg.toName,
                    jumpMin: option.totalMinutes,
                    iconId:
                      lastLeg.visualMode === 'walk' ||
                      lastLeg.visualMode === 'car' ||
                      lastLeg.visualMode === 'bike'
                        ? 'stop:bus'
                        : resolveStopMarkerIconId(
                            map,
                            visualModeToVehicleType(lastLeg.visualMode),
                            undefined,
                            lastLeg.toLat,
                            lastLeg.toLon,
                          ),
                    isTransit:
                      lastLeg.visualMode !== 'walk' &&
                      lastLeg.visualMode !== 'car' &&
                      lastLeg.visualMode !== 'bike',
                  },
                  geometry: {
                    type: 'Point' as const,
                    coordinates: [lastLeg.toLon, lastLeg.toLat],
                  },
                },
              ];
            })()
          : []),
      ];

      map.addSource('itin-stops', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: stopFeatures },
      });

      map.addLayer({
        id: 'itin-stops-icons',
        type: 'symbol',
        source: 'itin-stops',
        filter: ['==', ['get', 'isTransit'], true],
        layout: {
          'icon-image': ['get', 'iconId'],
          'icon-anchor': 'center',
          'icon-size': [
            'interpolate',
            ['linear'],
            ['zoom'],
            10.5,
            STOP_PIN_STYLE.iconSizeStops.z10_5,
            13.5,
            STOP_PIN_STYLE.iconSizeStops.z13_5,
            15.5,
            STOP_PIN_STYLE.iconSizeStops.z15_5,
          ],
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
        },
      });

      map.addLayer({
        id: 'itin-stops-circle',
        type: 'circle',
        source: 'itin-stops',
        filter: ['!=', ['get', 'isTransit'], true],
        paint: {
          'circle-radius': 5,
          'circle-color': '#ffffff',
          'circle-stroke-width': 2.5,
          'circle-stroke-color': '#15203a',
        },
      });

      map.addLayer({
        id: 'itin-stops-labels',
        type: 'symbol',
        source: 'itin-stops',
        layout: {
          'text-field': ['get', 'name'],
          'text-font': STOP_PIN_STYLE.labelFont,
          'text-size': STOP_PIN_STYLE.labelSize,
          'text-offset': STOP_PIN_STYLE.labelOffset,
          'text-anchor': 'top',
          'text-allow-overlap': false,
          'text-optional': true,
        },
        paint: {
          'text-color': STOP_PIN_STYLE.labelColor,
          'text-halo-color': STOP_PIN_STYLE.labelHaloColor,
          'text-halo-width': STOP_PIN_STYLE.labelHaloWidth,
          'text-halo-blur': STOP_PIN_STYLE.labelHaloBlur,
        },
      });

      map.on('click', 'itin-stops-icons', (e) => {
        const jumpMin = e.features?.[0]?.properties?.jumpMin;
        if (typeof jumpMin === 'number') onJumpRef.current(jumpMin);
      });
      map.on('click', 'itin-stops-circle', (e) => {
        const jumpMin = e.features?.[0]?.properties?.jumpMin;
        if (typeof jumpMin === 'number') onJumpRef.current(jumpMin);
      });

      // 2b. Intermediate stops along transit legs
      const intermediateFeatures = option.legs.flatMap((leg) =>
        (leg.via || [])
          .filter(
            (v): v is { name: string; lat: number; lon: number } =>
              typeof v.lat === 'number' &&
              typeof v.lon === 'number' &&
              Number.isFinite(v.lat) &&
              Number.isFinite(v.lon),
          )
          .map((v) => ({
            type: 'Feature' as const,
            properties: {
              name: v.name,
              color: leg.visualMode === 'walk' ? '#64748b' : leg.brandColor || MODE_META[leg.visualMode].color,
            },
            geometry: {
              type: 'Point' as const,
              coordinates: [v.lon, v.lat],
            },
          })),
      );

      if (intermediateFeatures.length > 0) {
        map.addSource('itin-intermediate-stops', {
          type: 'geojson',
          data: { type: 'FeatureCollection', features: intermediateFeatures },
        });

        map.addLayer({
          id: 'itin-intermediate-circle',
          type: 'circle',
          source: 'itin-intermediate-stops',
          paint: {
            'circle-radius': 3.8,
            'circle-color': '#ffffff',
            'circle-stroke-width': 2,
            'circle-stroke-color': ['get', 'color'],
          },
        });

        map.addLayer({
          id: 'itin-intermediate-labels',
          type: 'symbol',
          source: 'itin-intermediate-stops',
          minzoom: 12,
          layout: {
            'text-field': ['get', 'name'],
            'text-size': 10.5,
            'text-offset': [0, 0.9],
            'text-anchor': 'top',
            'text-allow-overlap': false,
            'text-optional': true,
          },
          paint: {
            'text-color': '#334155',
            'text-halo-color': '#ffffff',
            'text-halo-width': 1.8,
          },
        });
      }

      // 3. Entrance / Exit / Stop points now share the exact full-map StopLayer sprites above (no mismatched HTML pins).

      // 4. Moving active pin
      const marker = new maplibregl.Marker({ element: pinEl, anchor: 'center' })
        .setLngLat(currentPos)
        .addTo(map);
      markerRef.current = marker;

      // For long intercity trips, fit gently to show context without abrupt zoom jumps
      if (isLongTrip) {
        const bounds = new maplibregl.LngLatBounds(allCoords[0], allCoords[0]);
        for (const c of allCoords) bounds.extend(c);
        map.fitBounds(bounds, {
          padding: { top: 68, bottom: 44, left: 40, right: 52 },
          maxZoom: 10.5,
          duration: 0,
        });
      }
    });

    const resizeObserver = new ResizeObserver(() => {
      map.resize();
    });
    resizeObserver.observe(el);

    return () => {
      resizeObserver.disconnect();
      markerRef.current?.remove();
      markerRef.current = null;
      map.remove();
      mapRef.current = null;
    };
  }, [option.id, allCoords, legLngLats, option.legs, option.entrancePoints, option.totalMinutes, pinEl]);

  // Toggle 3D pitch cleanly
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    map.easeTo({
      pitch: is3d ? 54 : 0,
      bearing: is3d ? -12 : 0,
      duration: 550,
    });
  }, [is3d]);

  // Render real-time live vehicles using exact full-map numbered/operator sprites + 3D fill-extrusion models
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const apply = () => {
      ensureStaticMapSprites(map);
      const entries = Object.entries(liveVehicles || {}).filter(
        ([, lv]) => Number.isFinite(lv.lat) && Number.isFinite(lv.lon),
      );

      // 3D fill-extrusion models (identical to VehicleLayer.tsx)
      const extrusions: GeoJSON.Feature[] = [];
      if (is3d) {
        for (const [id, lv] of entries) {
          const vt = lv.vehicleType || 'train';
          if (!supports3dExtrusionModel(vt)) continue;
          const op = resolveOperatorLogo({
            vehicleType: vt,
            operator: lv.operator,
            line: lv.label,
            source: lv.source,
          });
          extrusions.push(
            ...buildVehicle3dFeatures({
              id,
              type: vt,
              lat: lv.lat,
              lon: lv.lon,
              heading: lv.heading ?? 0,
              isSelected: true,
              isHovered: false,
              mainColor: op?.mainColor,
              crownColor: op?.crownColor,
            }),
          );
        }
      }

      const extData: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: extrusions };
      const existing3d = map.getSource('itin-live-vehicles-3d') as GeoJSONSource | undefined;
      if (existing3d) {
        existing3d.setData(extData);
      } else {
        map.addSource('itin-live-vehicles-3d', { type: 'geojson', data: extData, maxzoom: 14, buffer: 32 });
        map.addLayer({
          id: 'itin-live-vehicles-3d-layer',
          type: 'fill-extrusion',
          source: 'itin-live-vehicles-3d',
          paint: {
            'fill-extrusion-color': ['get', 'color'],
            'fill-extrusion-height': ['get', 'height'],
            'fill-extrusion-base': ['get', 'baseHeight'],
            'fill-extrusion-opacity': VEHICLE_BADGE_STYLE.extrusionOpacity,
          },
        });
      }

      const coneFeatures: GeoJSON.Feature[] = [];
      const features: GeoJSON.Feature[] = [];

      for (const [id, lv] of entries) {
        const vt: VehicleType = lv.vehicleType || 'train';
        const op = resolveOperatorLogo({
          vehicleType: vt,
          operator: lv.operator,
          line: lv.label,
          source: lv.source,
        });
        const badgeColor =
          vt === 'metro'
            ? VEHICLE_BADGE_STYLE.fallbackColors.metro
            : op?.roadmapColor || VEHICLE_BADGE_STYLE.fallbackColors[vt] || '#2563EB';
        const badgeFgColor =
          vt === 'metro' ? '#FFFFFF' : op?.roadmapTextColor || getContrastTextColor(badgeColor);
        const useOpMedallion = Boolean(op && (op.isRailOrCoach || vt === 'train' || vt === 'ship'));
        const mode = useOpMedallion ? 'circle' : 'badge';
        const spriteId = useOpMedallion && op ? ensureOperatorSprite(map, op.key) : '';
        const badgeText = cleanVehicleBadgeText(lv.label, vt, lv.source);
        const speedStr =
          typeof lv.speedKmh === 'number' && lv.speedKmh > 0 ? ` · ${Math.round(lv.speedKmh)} km/h` : '';
        const label =
          lv.state === 'approaching'
            ? `${lv.label || 'Mezzo'} · in arrivo`
            : `${lv.label || 'Mezzo'}${speedStr}`;

        if (typeof lv.heading === 'number' && Number.isFinite(lv.heading)) {
          const coneType = vt in { train: 1, tram: 1, metro: 1, bus: 1, ship: 1 } ? vt : 'bus';
          coneFeatures.push({
            type: 'Feature',
            properties: { coneId: `cone:${coneType}`, heading: lv.heading },
            geometry: { type: 'Point', coordinates: [lv.lon, lv.lat] },
          });
        }

        features.push({
          type: 'Feature',
          properties: {
            id,
            mode,
            color: badgeColor,
            badgeRadius: VEHICLE_BADGE_STYLE.circleRadiusSelected,
            badgeText,
            badgeTextSize:
              badgeText.length >= 4
                ? VEHICLE_BADGE_STYLE.textSizeSelectedLong
                : VEHICLE_BADGE_STYLE.textSizeSelectedShort,
            badgeFgColor,
            spriteId,
            label,
            opacity: lv.state === 'approaching' ? 0.72 : 1.0,
          },
          geometry: {
            type: 'Point',
            coordinates: [lv.lon, lv.lat],
          },
        });
      }

      const coneData: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: coneFeatures };
      const existingCones = map.getSource('itin-live-cones') as GeoJSONSource | undefined;
      if (existingCones) existingCones.setData(coneData);
      else {
        map.addSource('itin-live-cones', { type: 'geojson', data: coneData });
        map.addLayer({
          id: 'itin-live-cones-layer',
          type: 'symbol',
          source: 'itin-live-cones',
          layout: {
            'icon-image': ['get', 'coneId'],
            'icon-size': 0.8,
            'icon-rotate': ['get', 'heading'],
            'icon-rotation-alignment': 'map',
            'icon-pitch-alignment': 'map',
            'icon-allow-overlap': true,
            'icon-ignore-placement': true,
          },
        });
      }

      const data: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features };
      const existing = map.getSource('itin-live-vehicles') as GeoJSONSource | undefined;
      if (existing) {
        existing.setData(data);
        return;
      }

      map.addSource('itin-live-vehicles', { type: 'geojson', data });
      map.addLayer({
        id: 'itin-live-vehicles-badge-circles',
        type: 'circle',
        source: 'itin-live-vehicles',
        filter: ['==', ['get', 'mode'], 'badge'],
        paint: {
          'circle-radius': ['get', 'badgeRadius'],
          'circle-color': ['get', 'color'],
          'circle-stroke-color': VEHICLE_BADGE_STYLE.circleStrokeColor,
          'circle-stroke-width': VEHICLE_BADGE_STYLE.circleStrokeWidth,
          'circle-opacity': ['get', 'opacity'],
        },
      });
      map.addLayer({
        id: 'itin-live-vehicles-badge-texts',
        type: 'symbol',
        source: 'itin-live-vehicles',
        filter: ['==', ['get', 'mode'], 'badge'],
        layout: {
          'text-field': ['get', 'badgeText'],
          'text-font': VEHICLE_BADGE_STYLE.textFont,
          'text-size': ['get', 'badgeTextSize'],
          'text-allow-overlap': true,
          'text-ignore-placement': true,
        },
        paint: {
          'text-color': ['get', 'badgeFgColor'],
          'text-opacity': ['get', 'opacity'],
        },
      });
      map.addLayer({
        id: 'itin-live-vehicles-icons',
        type: 'symbol',
        source: 'itin-live-vehicles',
        filter: ['==', ['get', 'mode'], 'circle'],
        layout: {
          'icon-image': ['get', 'spriteId'],
          'icon-anchor': 'center',
          'icon-size': 0.8,
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
        },
        paint: {
          'icon-opacity': ['get', 'opacity'],
        },
      });
      map.addLayer({
        id: 'itin-live-vehicles-labels',
        type: 'symbol',
        source: 'itin-live-vehicles',
        layout: {
          'text-field': ['get', 'label'],
          'text-font': VEHICLE_BADGE_STYLE.textFont,
          'text-size': 10,
          'text-offset': [0, 1.85],
          'text-anchor': 'top',
          'text-allow-overlap': true,
          'text-optional': true,
        },
        paint: {
          'text-color': VEHICLE_BADGE_STYLE.labelColor,
          'text-halo-color': VEHICLE_BADGE_STYLE.labelHaloColor,
          'text-halo-width': VEHICLE_BADGE_STYLE.labelHaloWidth,
          'text-opacity': ['get', 'opacity'],
        },
      });

      const onClickVeh = (e: maplibregl.MapLayerMouseEvent) => {
        const coords = (e.features?.[0]?.geometry as { coordinates?: [number, number] } | undefined)
          ?.coordinates;
        if (coords) map.flyTo({ center: coords, zoom: 14.8, duration: 500 });
      };
      map.on('click', 'itin-live-vehicles-icons', onClickVeh);
      map.on('click', 'itin-live-vehicles-badge-circles', onClickVeh);
      map.on('mouseenter', 'itin-live-vehicles-icons', () => {
        map.getCanvas().style.cursor = 'pointer';
      });
      map.on('mouseleave', 'itin-live-vehicles-icons', () => {
        map.getCanvas().style.cursor = '';
      });
      map.on('mouseenter', 'itin-live-vehicles-badge-circles', () => {
        map.getCanvas().style.cursor = 'pointer';
      });
      map.on('mouseleave', 'itin-live-vehicles-badge-circles', () => {
        map.getCanvas().style.cursor = '';
      });
    };

    runWhenMapReady(map, 'itin-live-vehicles', apply);
  }, [liveVehicles, is3d]);

  // Keep moving marker synced to scrub/play minute
  useEffect(() => {
    const marker = markerRef.current;
    if (marker) {
      marker.setLngLat(currentPos);
    }
    const map = mapRef.current;
    if (map && !playing) {
      const src = map.getSource('itin-lines') as GeoJSONSource | undefined;
      if (src) {
        // Keep map responsive without jittering camera
      }
    }
  }, [currentPos, playing]);

  // Focus active leg smoothly during playback (gentle maxZoom for long rail legs)
  useEffect(() => {
    if (!playing) return;
    const map = mapRef.current;
    const coords = legLngLats[activeIdx];
    const leg = option.legs[activeIdx];
    if (!map || !coords || coords.length === 0) return;
    const isLongLeg = Boolean(leg && leg.distanceMeters > 30_000);
    const bounds = new maplibregl.LngLatBounds(coords[0], coords[0]);
    for (const c of coords) bounds.extend(c);
    map.fitBounds(bounds, {
      padding: { top: 76, bottom: 44, left: 44, right: 56 },
      maxZoom: isLongLeg ? 9.8 : 13.8,
      duration: 1100,
      essential: true,
    });
  }, [activeIdx, playing, legLngLats, option.legs]);

  // Allow clicking an entrance / live-track button in the timeline to focus smoothly on the itinerary map
  useEffect(() => {
    if (!focusCoord || !mapRef.current) return;
    mapRef.current.flyTo({
      center: [focusCoord.lon, focusCoord.lat],
      zoom: focusCoord.zoom ?? 16.0,
      duration: 800,
    });
  }, [focusCoord]);

  const PinIcon = done
    ? Flag
    : waiting
      ? Clock3
      : activeLeg
        ? getModeIcon(activeLeg.visualMode)
        : TrainFront;

  const pinBg = done
    ? '#121212'
    : waiting
      ? '#a65a05'
      : activeLeg
        ? activeLeg.visualMode === 'walk'
          ? '#64748b'
          : activeLeg.brandColor || MODE_META[activeLeg.visualMode].color
        : '#1959ee';

  const statusText = done
    ? 'Arrivo'
    : waiting && activeLeg
      ? `Cambio · ${Math.max(0, Math.round(activeLeg.start - minute))} min`
      : activeLeg
        ? activeLeg.code || MODE_META[activeLeg.visualMode].name
        : '';

  const hasStationEntrances = option.entrancePoints.some(
    (ep) => ep.kind === 'entry' || ep.kind === 'exit',
  );

  return (
    <div className="route-map">
      <div
        ref={containerRef}
        className="map-canvas"
        aria-label="Mappa interattiva del percorso con ingressi stazione"
      />
      {createPortal(
        <span
          style={{
            background: pinBg,
            color:
              done || waiting || activeLeg?.visualMode === 'walk'
                ? '#ffffff'
                : activeLeg?.brandTextColor || '#ffffff',
          }}
        >
          <PinIcon size={20} />
        </span>,
        pinEl,
      )}
      <div className="scene-time">
        <b>{formatClockOffset(option.departureMs, Math.floor(minute))}</b>
        {statusText}
      </div>
      {hasStationEntrances && (
        <div className="entrance-legend" aria-hidden="true">
          <DoorOpen size={13} />
          <span>Ingressi stazione</span>
        </div>
      )}
      <button
        type="button"
        onClick={() => setIs3d((v) => !v)}
        aria-pressed={is3d}
        className={`absolute right-12 top-3 z-10 inline-flex h-8 items-center gap-1 rounded-lg border px-2.5 text-[12px] font-bold shadow-sm transition-colors cursor-pointer ${
          is3d
            ? 'border-[#1959ee] bg-[#1959ee] text-white'
            : 'border-[#d6dae2] bg-white/95 text-[#111111] hover:border-[#1959ee] hover:text-[#1959ee]'
        }`}
      >
        {is3d ? '3D attivo' : '3D'}
      </button>
      <button
        type="button"
        className="overview"
        aria-label="Mostra tutto il percorso"
        title="Mostra tutto il percorso"
        onClick={fitFullRoute}
      >
        <Maximize2 size={17} />
      </button>
    </div>
  );
}
