import { useEffect, useMemo, useRef } from 'react';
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
  const liveMarkersRef = useRef<Map<string, maplibregl.Marker>>(new Map());
  const onJumpRef = useRef(onJump);
  onJumpRef.current = onJump;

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

    const entranceMarkers: maplibregl.Marker[] = [];

    map.on('load', () => {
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

      // 2. Stop / transfer nodes
      const stopFeatures = [
        ...option.legs.map((leg) => ({
          type: 'Feature' as const,
          properties: { name: leg.fromName, jumpMin: leg.start },
          geometry: { type: 'Point' as const, coordinates: [leg.fromLon, leg.fromLat] },
        })),
        ...(option.legs.length > 0
          ? [
              {
                type: 'Feature' as const,
                properties: {
                  name: option.legs[option.legs.length - 1].toName,
                  jumpMin: option.totalMinutes,
                },
                geometry: {
                  type: 'Point' as const,
                  coordinates: [
                    option.legs[option.legs.length - 1].toLon,
                    option.legs[option.legs.length - 1].toLat,
                  ],
                },
              },
            ]
          : []),
      ];

      map.addSource('itin-stops', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: stopFeatures },
      });

      map.addLayer({
        id: 'itin-stops-circle',
        type: 'circle',
        source: 'itin-stops',
        paint: {
          'circle-radius': 6,
          'circle-color': '#ffffff',
          'circle-stroke-width': 3,
          'circle-stroke-color': '#15203a',
        },
      });

      map.addLayer({
        id: 'itin-stops-labels',
        type: 'symbol',
        source: 'itin-stops',
        layout: {
          'text-field': ['get', 'name'],
          'text-size': 11.5,
          'text-offset': [0, 1.2],
          'text-anchor': 'top',
          'text-allow-overlap': false,
          'text-optional': true,
        },
        paint: {
          'text-color': '#15203a',
          'text-halo-color': '#ffffff',
          'text-halo-width': 2,
        },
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

      // 3. Explicit Station Entrance / Exit markers (train & metro) vs subtle street stops (tram & bus)
      const seenEntranceKeys = new Set<string>();
      for (const ep of option.entrancePoints) {
        const k = `${ep.lat.toFixed(4)}:${ep.lon.toFixed(4)}:${ep.kind}`;
        if (seenEntranceKeys.has(k)) continue;
        seenEntranceKeys.add(k);

        const btn = document.createElement('button');
        btn.type = 'button';
        if (ep.kind === 'stop') {
          btn.className = 'entrance-pin is-stop';
          btn.title = `Fermata ${ep.name}${ep.terminus ? ` · dir. ${ep.terminus}` : ''}`;
          btn.setAttribute('aria-label', btn.title);
          btn.innerHTML = `<span class="entrance-pin-dot"></span><span class="entrance-pin-label">Fermata</span>`;
        } else {
          const verb = ep.kind === 'entry' ? 'Ingresso' : 'Uscita';
          btn.className = 'entrance-pin';
          btn.title = `${verb} ${ep.mode === 'metro' ? 'metro' : 'stazione'} · ${ep.name}${ep.platform ? ` (${ep.platform})` : ''}`;
          btn.setAttribute('aria-label', btn.title);
          btn.innerHTML = `<span class="entrance-pin-dot"></span><span class="entrance-pin-label">${verb}</span>`;
        }
        btn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          map.flyTo({ center: [ep.lon, ep.lat], zoom: 16.4, duration: 550 });
        });

        const em = new maplibregl.Marker({ element: btn, anchor: 'bottom' })
          .setLngLat([ep.lon, ep.lat])
          .addTo(map);
        entranceMarkers.push(em);
      }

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
      entranceMarkers.forEach((m) => m.remove());
      liveMarkersRef.current.forEach((m) => m.remove());
      liveMarkersRef.current.clear();
      markerRef.current?.remove();
      markerRef.current = null;
      map.remove();
      mapRef.current = null;
    };
  }, [option.id, allCoords, legLngLats, option.legs, option.entrancePoints, option.totalMinutes, pinEl]);

  // Render real-time live vehicles (faded dashed pill when approaching boarding stop)
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const existing = liveMarkersRef.current;
    const seen = new Set<string>();

    if (liveVehicles) {
      for (const [id, lv] of Object.entries(liveVehicles)) {
        if (!Number.isFinite(lv.lat) || !Number.isFinite(lv.lon)) continue;
        seen.add(id);
        const speedStr = typeof lv.speedKmh === 'number' && lv.speedKmh > 0 ? ` · ${Math.round(lv.speedKmh)} km/h` : '';
        const text = lv.state === 'approaching' ? `${lv.label || 'Mezzo'} · in arrivo` : `${lv.label || 'Mezzo'}${speedStr}`;

        const prev = existing.get(id);
        if (prev) {
          prev.setLngLat([lv.lon, lv.lat]);
          const el = prev.getElement();
          el.className = `live-vehicle-pin ${lv.state === 'approaching' ? 'is-approaching' : ''}`;
          el.innerHTML = `<span class="live-dot"></span><span>${text}</span>`;
        } else {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = `live-vehicle-pin ${lv.state === 'approaching' ? 'is-approaching' : ''}`;
          btn.title = text;
          btn.innerHTML = `<span class="live-dot"></span><span>${text}</span>`;
          btn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            map.flyTo({ center: [lv.lon, lv.lat], zoom: 14.5, duration: 500 });
          });
          const m = new maplibregl.Marker({ element: btn, anchor: 'bottom' })
            .setLngLat([lv.lon, lv.lat])
            .addTo(map);
          existing.set(id, m);
        }
      }
    }

    for (const [id, m] of existing.entries()) {
      if (!seen.has(id)) {
        m.remove();
        existing.delete(id);
      }
    }
  }, [liveVehicles]);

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
        <span style={{ background: pinBg, color: activeLeg?.visualMode === 'walk' ? '#ffffff' : activeLeg?.brandTextColor || '#ffffff' }}>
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
