import React, { forwardRef, useEffect, useImperativeHandle, useMemo, useRef } from 'react';
import { StyleSheet, View } from 'react-native';
import {
  WebView,
  type WebViewMessageEvent,
  type WebViewProps,
} from 'react-native-webview';

const MapWebView = WebView as unknown as React.ComponentType<
  WebViewProps & { ref?: React.Ref<WebView> }
>;
import type {
  AirportPin,
  BoundingBox,
  EverydayOverlayResponse,
  FuelStationRecord,
  MapStopPin,
  MicromobilityRecord,
  ParkingRecord,
  StopSelection,
  WebcamRecord,
} from '@livetracking/shared';

export interface MapVehiclePinData {
  id: string;
  lat: number;
  lon: number;
  heading?: number;
  speed?: number;
  label: string;
  bg: string;
  fg: string;
  isSelected: boolean;
  isPriority: boolean;
}

export interface MapPolylineData {
  coordinates: Array<[number, number]>;
  color: string;
  width: number;
  dashed?: boolean;
}

export interface MapLibreHandle {
  flyTo: (lat: number, lon: number, zoom?: number) => void;
  setUserLocation: (lat: number, lon: number) => void;
}

export interface MapLibreRegionEvent {
  center: { lat: number; lon: number };
  bounds: BoundingBox;
  zoom: number;
}

interface MapLibreWebViewProps {
  initialCenter: { lat: number; lon: number };
  initialZoom: number;
  mapType: 'standard' | 'hybrid';
  vehicles: MapVehiclePinData[];
  stops: MapStopPin[];
  airports: AirportPin[];
  parkings: ParkingRecord[];
  fuelStations: FuelStationRecord[];
  micromobility: MicromobilityRecord[];
  webcams: WebcamRecord[];
  everyday: EverydayOverlayResponse | null;
  polylines: MapPolylineData[];
  onRegionChange: (ev: MapLibreRegionEvent) => void;
  onSelectVehicle: (id: string) => void;
  onSelectStop: (stop: StopSelection) => void;
  onSelectPoi: (kind: string, id: string) => void;
  onTapEmpty: () => void;
}

function buildMapLibreHtml(
  initLat: number,
  initLon: number,
  initZoom: number,
): string {
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no" />
<link rel="stylesheet" href="https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.css" />
<style>
  html, body, #map { margin: 0; padding: 0; width: 100%; height: 100%; background: #f8fafc; overflow: hidden; }
  .maplibregl-ctrl-attrib { display: none !important; }
</style>
</head>
<body>
<div id="map"></div>
<script src="https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.js"></script>
<script>
(function() {
  var post = function(obj) {
    if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
      window.ReactNativeWebView.postMessage(JSON.stringify(obj));
    }
  };

  var map = new maplibregl.Map({
    container: 'map',
    style: 'https://tiles.openfreemap.org/styles/positron',
    center: [${initLon}, ${initLat}],
    zoom: ${initZoom},
    attributionControl: false,
    pitchWithRotate: false,
    dragRotate: false
  });

  var mapReady = false;
  var layersReady = false;
  var pendingQueue = { mapType: null, vehicles: null, stops: null, pois: null, polylines: null };
  var badgeCache = {};
  var coneCache = {};
  var stopIconCache = {};

  function ensureStopIcon(vType) {
    var t = (vType === 'metro' || vType === 'train' || vType === 'tram') ? vType : 'bus';
    var key = 'stop_icon_' + t;
    if (stopIconCache[key]) return key;
    if (map.hasImage(key)) { stopIconCache[key] = true; return key; }

    var dpr = Math.min(2, window.devicePixelRatio || 2);
    var size = 24 * dpr;
    var c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    var ctx = c.getContext('2d');
    var pad = 2 * dpr;
    var w = size - pad * 2;
    var r = 6 * dpr;

    var bg = t === 'metro' ? '#E11D48' : t === 'train' ? '#B91C1C' : t === 'tram' ? '#16A34A' : '#2563EB';

    // Rounded square badge with white ring
    ctx.beginPath();
    ctx.moveTo(pad + r, pad);
    ctx.lineTo(pad + w - r, pad);
    ctx.quadraticCurveTo(pad + w, pad, pad + w, pad + r);
    ctx.lineTo(pad + w, pad + w - r);
    ctx.quadraticCurveTo(pad + w, pad + w, pad + w - r, pad + w);
    ctx.lineTo(pad + r, pad + w);
    ctx.quadraticCurveTo(pad, pad + w, pad, pad + w - r);
    ctx.lineTo(pad, pad + r);
    ctx.quadraticCurveTo(pad, pad, pad + r, pad);
    ctx.closePath();
    ctx.fillStyle = bg;
    ctx.fill();
    ctx.lineWidth = 2 * dpr;
    ctx.strokeStyle = '#FFFFFF';
    ctx.stroke();

    ctx.fillStyle = '#FFFFFF';
    if (t === 'metro') {
      ctx.font = '900 ' + (12.5 * dpr) + 'px -apple-system, Roboto, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('M', size / 2, size / 2 + 0.6 * dpr);
    } else if (t === 'train') {
      // Crisp train front glyph
      var tx = 7 * dpr, ty = 6 * dpr, tw = 10 * dpr, th = 10 * dpr;
      ctx.fillRect(tx, ty, tw, th);
      ctx.fillStyle = bg;
      ctx.fillRect(tx + 1.5 * dpr, ty + 1.5 * dpr, tw - 3 * dpr, 4 * dpr);
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(tx + 1.5 * dpr, ty + th + 1 * dpr, 2 * dpr, 1.5 * dpr);
      ctx.fillRect(tx + tw - 3.5 * dpr, ty + th + 1 * dpr, 2 * dpr, 1.5 * dpr);
    } else if (t === 'tram') {
      // Crisp tram glyph with pantograph bar on top
      var mx = 7.5 * dpr, my = 7.5 * dpr, mw = 9 * dpr, mh = 9 * dpr;
      ctx.fillRect(9.5 * dpr, 5 * dpr, 5 * dpr, 1.3 * dpr);
      ctx.fillRect(11.4 * dpr, 6 * dpr, 1.2 * dpr, 1.8 * dpr);
      ctx.fillRect(mx, my, mw, mh);
      ctx.fillStyle = bg;
      ctx.fillRect(mx + 1.4 * dpr, my + 1.4 * dpr, mw - 2.8 * dpr, 3.6 * dpr);
    } else {
      // Crisp bus glyph
      var bx = 6.5 * dpr, by = 6.5 * dpr, bw = 11 * dpr, bh = 9.5 * dpr;
      ctx.fillRect(bx, by, bw, bh);
      ctx.fillStyle = bg;
      ctx.fillRect(bx + 1.5 * dpr, by + 1.5 * dpr, bw - 3 * dpr, 4 * dpr);
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(bx + 1.5 * dpr, by + bh + 0.8 * dpr, 2.2 * dpr, 1.6 * dpr);
      ctx.fillRect(bx + bw - 3.7 * dpr, by + bh + 0.8 * dpr, 2.2 * dpr, 1.6 * dpr);
    }

    var imgData = ctx.getImageData(0, 0, size, size);
    map.addImage(key, { width: size, height: size, data: imgData.data }, { pixelRatio: dpr });
    stopIconCache[key] = true;
    return key;
  }

  function hexToRgb(hex) {
    var clean = String(hex || '#007AFF').replace('#', '').trim();
    if (clean.length === 3) {
      clean = clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2];
    }
    var num = parseInt(clean, 16);
    if (isNaN(num)) return [0, 122, 255];
    return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
  }

  function ensureHeadingCone(bg) {
    var color = bg || '#007AFF';
    var key = 'cone_' + color;
    if (coneCache[key]) return key;
    if (map.hasImage(key)) { coneCache[key] = true; return key; }

    var dpr = Math.min(2, window.devicePixelRatio || 2);
    var size = 56 * dpr;
    var c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    var ctx = c.getContext('2d');
    var cx = size / 2;
    var cy = size / 2;
    var outerR = size * 0.48;
    var rgb = hexToRgb(color);
    var grad = ctx.createRadialGradient(cx, cy, 4 * dpr, cx, cy, outerR);
    grad.addColorStop(0, 'rgba(' + rgb[0] + ',' + rgb[1] + ',' + rgb[2] + ',0.46)');
    grad.addColorStop(0.55, 'rgba(' + rgb[0] + ',' + rgb[1] + ',' + rgb[2] + ',0.20)');
    grad.addColorStop(1, 'rgba(' + rgb[0] + ',' + rgb[1] + ',' + rgb[2] + ',0.0)');

    // 74-degree cone pointing North (-90 deg) so MapLibre icon-rotate = headingDeg aligns accurately
    var halfAngle = (37 * Math.PI) / 180;
    var north = -Math.PI / 2;
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, outerR, north - halfAngle, north + halfAngle, false);
    ctx.closePath();
    ctx.fill();

    var imgData = ctx.getImageData(0, 0, size, size);
    map.addImage(key, { width: size, height: size, data: imgData.data }, { pixelRatio: dpr });
    coneCache[key] = true;
    return key;
  }

  function ensureBadge(bg, fg, label, selected) {
    var key = 'b_' + bg + '_' + fg + '_' + label + '_' + (selected ? '1' : '0');
    if (badgeCache[key]) return key;
    if (map.hasImage(key)) { badgeCache[key] = true; return key; }

    var dpr = Math.min(2, window.devicePixelRatio || 2);
    var text = String(label || '•').slice(0, 6);
    var c = document.createElement('canvas');
    var ctx = c.getContext('2d');
    ctx.font = '800 ' + (10 * dpr) + 'px -apple-system, Roboto, sans-serif';
    var tw = Math.ceil(ctx.measureText(text).width);
    var w = Math.max(22 * dpr, tw + 11 * dpr);
    var h = 17 * dpr;
    var pad = selected ? 3 * dpr : 1.5 * dpr;
    c.width = w + pad * 2;
    c.height = h + pad * 2;

    ctx = c.getContext('2d');
    var r = 6 * dpr;
    var x = pad, y = pad;

    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();

    ctx.fillStyle = bg || '#007AFF';
    ctx.fill();
    ctx.lineWidth = selected ? 2 * dpr : 1.25 * dpr;
    ctx.strokeStyle = selected ? '#0F172A' : '#FFFFFF';
    ctx.stroke();

    ctx.font = '800 ' + (10 * dpr) + 'px -apple-system, Roboto, sans-serif';
    ctx.fillStyle = fg || '#FFFFFF';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x + w / 2, y + h / 2 + 0.5 * dpr);

    var imgData = ctx.getImageData(0, 0, c.width, c.height);
    map.addImage(key, { width: c.width, height: c.height, data: imgData.data }, { pixelRatio: dpr });
    badgeCache[key] = true;
    return key;
  }

  function ensureSourcesAndLayers() {
    if (layersReady) return;
    layersReady = true;
    if (!map.getSource('satellite-src')) {
      map.addSource('satellite-src', {
        type: 'raster',
        tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'],
        tileSize: 256
      });
      map.addLayer({
        id: 'satellite-layer',
        type: 'raster',
        source: 'satellite-src',
        layout: { visibility: 'none' }
      });
    }

    if (!map.getSource('routes-src')) {
      map.addSource('routes-src', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      map.addLayer({
        id: 'routes-solid',
        type: 'line',
        source: 'routes-src',
        filter: ['!=', ['get', 'dashed'], true],
        paint: { 'line-color': ['get', 'color'], 'line-width': ['get', 'width'], 'line-opacity': 0.9 }
      });
      map.addLayer({
        id: 'routes-dashed',
        type: 'line',
        source: 'routes-src',
        filter: ['==', ['get', 'dashed'], true],
        paint: { 'line-color': ['get', 'color'], 'line-width': ['get', 'width'], 'line-dasharray': [2, 1.5], 'line-opacity': 0.7 }
      });
    }

    if (!map.getSource('stops-src')) {
      map.addSource('stops-src', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      map.addLayer({
        id: 'stops-layer',
        type: 'symbol',
        source: 'stops-src',
        minzoom: 12.2,
        layout: {
          'icon-image': ['get', 'stopIcon'],
          'icon-size': ['interpolate', ['linear'], ['zoom'], 12.2, 0.72, 15.5, 0.96],
          'icon-allow-overlap': false,
          'icon-ignore-placement': false,
          'icon-padding': 2,
          'symbol-sort-key': ['get', 'sortKey']
        }
      });
      map.addLayer({
        id: 'stops-labels-layer',
        type: 'symbol',
        source: 'stops-src',
        minzoom: 13.8,
        layout: {
          'text-field': ['get', 'stopName'],
          'text-font': ['Noto Sans Bold'],
          'text-size': ['interpolate', ['linear'], ['zoom'], 13.8, 9.8, 16.5, 11.5],
          'text-offset': [0, 1.35],
          'text-anchor': 'top',
          'text-max-width': 7.5,
          'text-padding': 16,
          'text-optional': true,
          'text-allow-overlap': false,
          'symbol-sort-key': ['get', 'sortKey']
        },
        paint: {
          'text-color': '#171717',
          'text-halo-color': 'rgba(255,255,255,0.95)',
          'text-halo-width': 2.0
        }
      });
    }

    if (!map.getSource('pois-src')) {
      map.addSource('pois-src', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      map.addLayer({
        id: 'pois-circle',
        type: 'circle',
        source: 'pois-src',
        paint: {
          'circle-radius': 8,
          'circle-color': ['get', 'color'],
          'circle-stroke-width': 1.5,
          'circle-stroke-color': '#FFFFFF'
        }
      });
      map.addLayer({
        id: 'pois-label',
        type: 'symbol',
        source: 'pois-src',
        layout: {
          'text-field': ['get', 'label'],
          'text-font': ['Noto Sans Bold'],
          'text-size': 10,
          'text-offset': [0, 1.3],
          'text-anchor': 'top',
          'text-allow-overlap': false
        },
        paint: { 'text-color': '#0F172A', 'text-halo-color': '#FFFFFF', 'text-halo-width': 1.5 }
      });
    }

    if (!map.getSource('vehicles-cones-src')) {
      map.addSource('vehicles-cones-src', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      map.addLayer({
        id: 'vehicles-cones-layer',
        type: 'symbol',
        source: 'vehicles-cones-src',
        layout: {
          'icon-image': ['get', 'cone'],
          'icon-rotate': ['get', 'heading'],
          'icon-rotation-alignment': 'map',
          'icon-pitch-alignment': 'map',
          'icon-allow-overlap': true,
          'icon-ignore-placement': true
        }
      });
    }

    if (!map.getSource('vehicles-src')) {
      map.addSource('vehicles-src', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      map.addLayer({
        id: 'vehicles-layer',
        type: 'symbol',
        source: 'vehicles-src',
        layout: {
          'icon-image': ['get', 'icon'],
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
          'symbol-sort-key': ['get', 'sortKey']
        }
      });
    }

    if (!map.getSource('user-loc-src')) {
      map.addSource('user-loc-src', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      map.addLayer({
        id: 'user-loc-halo',
        type: 'circle',
        source: 'user-loc-src',
        paint: { 'circle-radius': 14, 'circle-color': '#007AFF', 'circle-opacity': 0.18 }
      });
      map.addLayer({
        id: 'user-loc-dot',
        type: 'circle',
        source: 'user-loc-src',
        paint: { 'circle-radius': 6.5, 'circle-color': '#007AFF', 'circle-stroke-width': 2.5, 'circle-stroke-color': '#FFFFFF' }
      });
    }
  }

  function setMapType(mapType) {
    if (!mapReady) { pendingQueue.mapType = mapType; return; }
    ensureSourcesAndLayers();
    if (map.getLayer('satellite-layer')) {
      map.setLayoutProperty('satellite-layer', 'visibility', mapType === 'hybrid' ? 'visible' : 'none');
    }
  }

  function setPolylines(polylines) {
    if (!mapReady) { pendingQueue.polylines = polylines; return; }
    ensureSourcesAndLayers();
    var rFeatures = (polylines || []).map(function(p) {
      return {
        type: 'Feature',
        properties: { color: p.color, width: p.width, dashed: Boolean(p.dashed) },
        geometry: { type: 'LineString', coordinates: p.coordinates.map(function(c) { return [c[1], c[0]]; }) }
      };
    });
    map.getSource('routes-src').setData({ type: 'FeatureCollection', features: rFeatures });
  }

  function setStops(stops) {
    if (!mapReady) { pendingQueue.stops = stops; return; }
    ensureSourcesAndLayers();
    var sFeatures = (stops || []).map(function(s) {
      var vt = s.vehicleType || 'bus';
      var sortKey = vt === 'metro' ? 0 : vt === 'train' ? 5 : vt === 'tram' ? 15 : 25;
      return {
        type: 'Feature',
        properties: {
          stopId: s.stopId,
          stopName: s.stopName,
          stopCode: s.stopCode || '',
          feedId: s.feedId || '',
          vehicleType: vt,
          stopIcon: ensureStopIcon(vt),
          sortKey: sortKey,
          lat: s.lat,
          lon: s.lon
        },
        geometry: { type: 'Point', coordinates: [s.lon, s.lat] }
      };
    });
    map.getSource('stops-src').setData({ type: 'FeatureCollection', features: sFeatures });
  }

  function setPois(st) {
    if (!mapReady) { pendingQueue.pois = st; return; }
    ensureSourcesAndLayers();
    var pFeatures = [];
    (st.airports || []).forEach(function(a) {
      pFeatures.push({ type: 'Feature', properties: { kind: 'airport', id: a.icao || a.iata, color: '#E11D48', label: a.iata || a.icao }, geometry: { type: 'Point', coordinates: [a.lon, a.lat] } });
    });
    (st.parkings || []).forEach(function(p) {
      pFeatures.push({ type: 'Feature', properties: { kind: 'parking', id: p.id, color: '#0284C7', label: p.freeSpots != null ? 'P ' + p.freeSpots : 'P' }, geometry: { type: 'Point', coordinates: [p.lon, p.lat] } });
    });
    (st.fuelStations || []).forEach(function(f) {
      var lbl = (f.prices && f.prices[0]) ? f.prices[0].price.toFixed(2) : (f.brand || 'Fuel').slice(0, 8);
      pFeatures.push({ type: 'Feature', properties: { kind: 'fuel', id: f.id, color: '#EA580C', label: lbl }, geometry: { type: 'Point', coordinates: [f.lon, f.lat] } });
    });
    (st.micromobility || []).forEach(function(m) {
      pFeatures.push({ type: 'Feature', properties: { kind: 'micromobility', id: m.id, color: '#16A34A', label: (m.operator || 'Scooter').slice(0, 5) }, geometry: { type: 'Point', coordinates: [m.lon, m.lat] } });
    });
    (st.webcams || []).forEach(function(w) {
      pFeatures.push({ type: 'Feature', properties: { kind: 'webcam', id: w.id, color: '#0369A1', label: 'CAM' }, geometry: { type: 'Point', coordinates: [w.lon, w.lat] } });
    });
    ((st.everyday && st.everyday.items) || []).forEach(function(ev) {
      pFeatures.push({ type: 'Feature', properties: { kind: 'everyday', id: ev.id, color: '#7C3AED', label: (ev.category || 'POI').slice(0, 4).toUpperCase() }, geometry: { type: 'Point', coordinates: [ev.lon, ev.lat] } });
    });
    map.getSource('pois-src').setData({ type: 'FeatureCollection', features: pFeatures });
  }

  function setVehicles(vehicles) {
    if (!mapReady) { pendingQueue.vehicles = vehicles; return; }
    ensureSourcesAndLayers();
    var vFeatures = [];
    var coneFeatures = [];
    var list = vehicles || [];
    for (var i = 0; i < list.length; i++) {
      var v = list[i];
      var icon = ensureBadge(v.bg, v.fg, v.label, v.isSelected);
      vFeatures.push({
        type: 'Feature',
        properties: {
          id: v.id,
          icon: icon,
          sortKey: v.isSelected ? 0 : v.isPriority ? 10 : 30
        },
        geometry: { type: 'Point', coordinates: [v.lon, v.lat] }
      });
      if (typeof v.heading === 'number' && isFinite(v.heading) && (v.speed == null || v.speed > 0.25)) {
        coneFeatures.push({
          type: 'Feature',
          properties: {
            cone: ensureHeadingCone(v.bg),
            heading: Math.round(v.heading)
          },
          geometry: { type: 'Point', coordinates: [v.lon, v.lat] }
        });
      }
    }
    map.getSource('vehicles-cones-src').setData({ type: 'FeatureCollection', features: coneFeatures });
    map.getSource('vehicles-src').setData({ type: 'FeatureCollection', features: vFeatures });
  }

  function emitRegion() {
    var b = map.getBounds();
    var c = map.getCenter();
    post({
      type: 'regionChange',
      center: { lat: c.lat, lon: c.lng },
      bounds: { minLat: b.getSouth(), maxLat: b.getNorth(), minLon: b.getWest(), maxLon: b.getEast() },
      zoom: map.getZoom()
    });
  }

  function suppressBaseTransitPois() {
    try {
      var style = map.getStyle();
      if (!style || !style.layers) return;
      var transitClasses = ['railway', 'transit', 'subway', 'bus', 'station', 'tram_stop', 'bus_stop', 'ferry_terminal', 'aerodrome'];
      for (var i = 0; i < style.layers.length; i++) {
        var layer = style.layers[i];
        if (layer.id === 'poi_transit' || /^poi[_-]transit/i.test(layer.id)) {
          if (map.getLayer(layer.id)) map.removeLayer(layer.id);
          continue;
        }
        if (layer.type === 'symbol' && layer['source-layer'] === 'poi' && map.getLayer(layer.id)) {
          var existing = map.getFilter(layer.id);
          var hideTransit = [
            'all',
            ['!', ['in', ['get', 'class'], ['literal', transitClasses]]],
            ['!', ['in', ['get', 'subclass'], ['literal', transitClasses]]]
          ];
          map.setFilter(layer.id, existing ? ['all', existing, hideTransit] : hideTransit);
        }
      }
    } catch (e) {}
  }

  map.on('load', function() {
    mapReady = true;
    suppressBaseTransitPois();
    ensureSourcesAndLayers();
    if (pendingQueue.mapType !== null) { setMapType(pendingQueue.mapType); pendingQueue.mapType = null; }
    if (pendingQueue.polylines !== null) { setPolylines(pendingQueue.polylines); pendingQueue.polylines = null; }
    if (pendingQueue.stops !== null) { setStops(pendingQueue.stops); pendingQueue.stops = null; }
    if (pendingQueue.pois !== null) { setPois(pendingQueue.pois); pendingQueue.pois = null; }
    if (pendingQueue.vehicles !== null) { setVehicles(pendingQueue.vehicles); pendingQueue.vehicles = null; }
    emitRegion();
    post({ type: 'ready' });
  });

  map.on('moveend', emitRegion);

  map.on('click', function(e) {
    var pt = e.point;
    var box = [[pt.x - 14, pt.y - 14], [pt.x + 14, pt.y + 14]];

    var vHits = map.getLayer('vehicles-layer') ? map.queryRenderedFeatures(box, { layers: ['vehicles-layer'] }) : [];
    if (vHits.length > 0) {
      post({ type: 'tapVehicle', id: vHits[0].properties.id });
      return;
    }

    var stopLayers = [];
    if (map.getLayer('stops-layer')) stopLayers.push('stops-layer');
    if (map.getLayer('stops-labels-layer')) stopLayers.push('stops-labels-layer');
    var sHits = stopLayers.length > 0 ? map.queryRenderedFeatures(box, { layers: stopLayers }) : [];
    if (sHits.length > 0) {
      var sp = sHits[0].properties;
      post({
        type: 'tapStop',
        stop: {
          stopId: sp.stopId,
          stopName: sp.stopName,
          stopCode: sp.stopCode || undefined,
          feedId: sp.feedId || undefined,
          lat: Number(sp.lat),
          lon: Number(sp.lon)
        }
      });
      return;
    }

    var pHits = map.getLayer('pois-circle') ? map.queryRenderedFeatures(box, { layers: ['pois-circle'] }) : [];
    if (pHits.length > 0) {
      post({ type: 'tapPoi', kind: pHits[0].properties.kind, id: pHits[0].properties.id });
      return;
    }

    post({ type: 'tapEmpty' });
  });

  window.__ltSetMapType = setMapType;
  window.__ltSetPolylines = setPolylines;
  window.__ltSetStops = setStops;
  window.__ltSetPois = setPois;
  window.__ltSetVehicles = setVehicles;
  window.__ltFlyTo = function(lat, lon, zoom) {
    map.flyTo({ center: [lon, lat], zoom: zoom || map.getZoom(), duration: 420 });
  };
  window.__ltUserLoc = function(lat, lon) {
    if (!mapReady || !map.getSource('user-loc-src')) return;
    map.getSource('user-loc-src').setData({
      type: 'FeatureCollection',
      features: [{ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [lon, lat] } }]
    });
  };
})();
</script>
</body>
</html>`;
}

export const MapLibreWebView = React.memo(
  forwardRef<MapLibreHandle, MapLibreWebViewProps>(function MapLibreWebView(
    {
      initialCenter,
      initialZoom,
      mapType,
      vehicles,
      stops,
      airports,
      parkings,
      fuelStations,
      micromobility,
      webcams,
      everyday,
      polylines,
      onRegionChange,
      onSelectVehicle,
      onSelectStop,
      onSelectPoi,
      onTapEmpty,
    },
    ref,
  ) {
    const webViewRef = useRef<WebView | null>(null);
    const readyRef = useRef(false);

    const html = useMemo(
      () => buildMapLibreHtml(initialCenter.lat, initialCenter.lon, initialZoom),
      // eslint-disable-next-line react-hooks/exhaustive-deps
      [],
    );

    const poisPayload = useMemo(
      () => ({
        airports,
        parkings,
        fuelStations,
        micromobility,
        webcams,
        everyday,
      }),
      [airports, everyday, fuelStations, micromobility, parkings, webcams],
    );

    const pushAll = () => {
      if (!webViewRef.current) return;
      webViewRef.current.injectJavaScript(
        `window.__ltSetMapType && window.__ltSetMapType(${JSON.stringify(mapType)});` +
          `window.__ltSetPolylines && window.__ltSetPolylines(${JSON.stringify(polylines)});` +
          `window.__ltSetStops && window.__ltSetStops(${JSON.stringify(stops)});` +
          `window.__ltSetPois && window.__ltSetPois(${JSON.stringify(poisPayload)});` +
          `window.__ltSetVehicles && window.__ltSetVehicles(${JSON.stringify(vehicles)});true;`,
      );
    };

    // Independent granular effects: changing vehicles never re-serializes stops/POIs/polylines!
    useEffect(() => {
      if (!readyRef.current || !webViewRef.current) return;
      webViewRef.current.injectJavaScript(
        `window.__ltSetMapType && window.__ltSetMapType(${JSON.stringify(mapType)});true;`,
      );
    }, [mapType]);

    useEffect(() => {
      if (!readyRef.current || !webViewRef.current) return;
      webViewRef.current.injectJavaScript(
        `window.__ltSetPolylines && window.__ltSetPolylines(${JSON.stringify(polylines)});true;`,
      );
    }, [polylines]);

    useEffect(() => {
      if (!readyRef.current || !webViewRef.current) return;
      webViewRef.current.injectJavaScript(
        `window.__ltSetStops && window.__ltSetStops(${JSON.stringify(stops)});true;`,
      );
    }, [stops]);

    useEffect(() => {
      if (!readyRef.current || !webViewRef.current) return;
      webViewRef.current.injectJavaScript(
        `window.__ltSetPois && window.__ltSetPois(${JSON.stringify(poisPayload)});true;`,
      );
    }, [poisPayload]);

    useEffect(() => {
      if (!readyRef.current || !webViewRef.current) return;
      webViewRef.current.injectJavaScript(
        `window.__ltSetVehicles && window.__ltSetVehicles(${JSON.stringify(vehicles)});true;`,
      );
    }, [vehicles]);

    useImperativeHandle(
      ref,
      () => ({
        flyTo: (lat: number, lon: number, zoom?: number) => {
          webViewRef.current?.injectJavaScript(
            `window.__ltFlyTo && window.__ltFlyTo(${lat},${lon},${zoom ?? 'undefined'});true;`,
          );
        },
        setUserLocation: (lat: number, lon: number) => {
          webViewRef.current?.injectJavaScript(
            `window.__ltUserLoc && window.__ltUserLoc(${lat},${lon});true;`,
          );
        },
      }),
      [],
    );

    const handleMessage = (event: WebViewMessageEvent) => {
      try {
        const msg = JSON.parse(event.nativeEvent.data) as
          | { type: 'ready' }
          | ({ type: 'regionChange' } & MapLibreRegionEvent)
          | { type: 'tapVehicle'; id: string }
          | { type: 'tapStop'; stop: StopSelection }
          | { type: 'tapPoi'; kind: string; id: string }
          | { type: 'tapEmpty' };

        if (msg.type === 'ready') {
          readyRef.current = true;
          pushAll();
        } else if (msg.type === 'regionChange') {
          onRegionChange({
            center: msg.center,
            bounds: msg.bounds,
            zoom: msg.zoom,
          });
        } else if (msg.type === 'tapVehicle') {
          onSelectVehicle(msg.id);
        } else if (msg.type === 'tapStop') {
          onSelectStop(msg.stop);
        } else if (msg.type === 'tapPoi') {
          onSelectPoi(msg.kind, msg.id);
        } else if (msg.type === 'tapEmpty') {
          onTapEmpty();
        }
      } catch {
        // Ignore malformed bridge messages
      }
    };

    return (
      <View style={StyleSheet.absoluteFill}>
        <MapWebView
          ref={webViewRef}
          source={{ html }}
          style={StyleSheet.absoluteFill}
          originWhitelist={['*']}
          javaScriptEnabled
          domStorageEnabled
          androidLayerType="hardware"
          overScrollMode="never"
          bounces={false}
          scrollEnabled={false}
          showsHorizontalScrollIndicator={false}
          showsVerticalScrollIndicator={false}
          onMessage={handleMessage}
        />
      </View>
    );
  }),
);
