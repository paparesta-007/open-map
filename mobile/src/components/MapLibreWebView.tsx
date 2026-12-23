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
  vehicleType?: string;
  operatorKey?: string;
  operatorShort?: string;
  ringColor?: string;
}

export interface MapPolylineData {
  coordinates: Array<[number, number]>;
  color: string;
  width: number;
  dashed?: boolean;
}

export interface MapLibreHandle {
  flyTo: (lat: number, lon: number, zoom?: number) => void;
  fitBounds: (minLat: number, minLon: number, maxLat: number, maxLon: number) => void;
  setUserLocation: (lat: number, lon: number) => void;
}

export interface MapLibreRegionEvent {
  center: { lat: number; lon: number };
  bounds: BoundingBox;
  zoom: number;
}

export type MobileMapStyle = 'normal' | 'satellite' | '3d';

interface MapLibreWebViewProps {
  initialCenter: { lat: number; lon: number };
  initialZoom: number;
  mapStyle: MobileMapStyle;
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
<link rel="stylesheet" href="https://unpkg.com/maplibre-gl@5.24.1/dist/maplibre-gl.css" />
<style>
  html, body, #map { margin: 0; padding: 0; width: 100%; height: 100%; background: #f8fafc; overflow: hidden; }
  .maplibregl-ctrl-attrib { display: none !important; }
</style>
</head>
<body>
<div id="map"></div>
<script src="https://unpkg.com/maplibre-gl@5.24.1/dist/maplibre-gl.js"></script>
<script>
(function() {
  var post = function(obj) {
    if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
      window.ReactNativeWebView.postMessage(JSON.stringify(obj));
    }
  };

  var map = new maplibregl.Map({
    container: 'map',
    style: 'https://tiles.openfreemap.org/styles/liberty',
    center: [${initLon}, ${initLat}],
    zoom: ${initZoom},
    attributionControl: false,
    pitchWithRotate: true,
    dragRotate: false,
    fadeDuration: 0,
    cancelPendingTileRequestsWhileZooming: true,
    refreshExpiredTiles: false,
    pixelRatio: Math.min(window.devicePixelRatio || 2, 2.25)
  });

  var mapReady = false;
  var layersReady = false;
  var pendingQueue = { mapStyle: null, vehicles: null, stops: null, pois: null, polylines: null };
  var badgeCache = {};
  var coneCache = {};
  var stopIconCache = {};

  function stopBgForType(t) {
    return t === 'metro' ? '#E11D48' : t === 'train' ? '#B91C1C' : t === 'tram' ? '#B85D43' : '#4A6FA5';
  }

  function rRect(ctx, x, y, w, h, r) {
    var rr = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.lineTo(x + w - rr, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
    ctx.lineTo(x + w, y + h - rr);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
    ctx.lineTo(x + rr, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
    ctx.lineTo(x, y + rr);
    ctx.quadraticCurveTo(x, y, x + rr, y);
    ctx.closePath();
  }

  function drawMiniModeGlyph64(ctx, t, bg, cx, cy) {
    ctx.fillStyle = '#FFFFFF';
    if (t === 'metro') {
      ctx.font = '900 18px -apple-system, Roboto, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('M', cx, cy + 1);
      return;
    }
    if (t === 'tram') {
      ctx.fillRect(cx - 4.5, cy - 11, 9, 2);
      ctx.fillRect(cx - 1, cy - 9, 2, 2.5);
    }
    rRect(ctx, cx - 7.5, cy - 6.5, 15, 16, 3);
    ctx.fill();
    ctx.fillStyle = bg;
    rRect(ctx, cx - 5.2, cy - 4.2, 10.4, 6, 1.4);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(cx - 3.4, cy + 5.2, 1.5, 0, Math.PI * 2);
    ctx.arc(cx + 3.4, cy + 5.2, 1.5, 0, Math.PI * 2);
    ctx.fill();
  }

  function makeStopCanvas64(draw64) {
    var dpr = Math.max(2, Math.min(3, window.devicePixelRatio || 3));
    var size = 32 * dpr;
    var c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    var ctx = c.getContext('2d');
    ctx.scale(dpr / 2, dpr / 2); // 64x64 SVG viewBox -> 32x32 CSS px at pixelRatio dpr
    draw64(ctx);
    return { dpr: dpr, size: size, data: ctx.getImageData(0, 0, size, size).data };
  }

  function ensureStopIcon(vType, vTypes) {
    var multi = [];
    if (Array.isArray(vTypes)) {
      for (var i = 0; i < vTypes.length; i++) {
        var mt = (vTypes[i] === 'metro' || vTypes[i] === 'train' || vTypes[i] === 'tram') ? vTypes[i] : 'bus';
        if (multi.indexOf(mt) === -1) multi.push(mt);
      }
    }
    if (multi.length >= 2) {
      var t1 = multi[0], t2 = multi[1];
      var mKey = 'stop_icon_multi_' + t1 + '_' + t2;
      if (stopIconCache[mKey]) return mKey;
      if (map.hasImage(mKey)) { stopIconCache[mKey] = true; return mKey; }

      var isTramBus = (t1 === 'tram' && t2 === 'bus') || (t1 === 'bus' && t2 === 'tram');
      var mImg = makeStopCanvas64(function(ctx) {
        if (isTramBus) {
          ctx.save();
          ctx.beginPath();
          ctx.arc(32, 32, 29, 0, Math.PI * 2);
          ctx.clip();
          ctx.fillStyle = '#4A6FA5';
          ctx.fillRect(0, 0, 32, 64);
          ctx.fillStyle = '#B85D43';
          ctx.fillRect(32, 0, 32, 64);
          ctx.restore();

          ctx.strokeStyle = '#FFFFFF';
          ctx.lineWidth = 3;
          ctx.beginPath();
          ctx.arc(32, 32, 29, 0, Math.PI * 2);
          ctx.stroke();

          ctx.strokeStyle = '#FFFFFF';
          ctx.lineWidth = 2.4;
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          ctx.beginPath();
          ctx.moveTo(25, 11);
          ctx.lineTo(39, 11);
          ctx.moveTo(28, 11);
          ctx.lineTo(32, 17.5);
          ctx.lineTo(36, 11);
          ctx.stroke();

          ctx.fillStyle = '#FFFFFF';
          rRect(ctx, 15.5, 24.5, 2.5, 6, 1.25);
          ctx.fill();
          rRect(ctx, 19, 18, 26, 25, 5);
          ctx.fill();

          ctx.save();
          rRect(ctx, 22, 22.5, 20, 11, 2);
          ctx.clip();
          ctx.fillStyle = '#4A6FA5';
          ctx.fillRect(22, 22.5, 10, 11);
          ctx.fillStyle = '#B85D43';
          ctx.fillRect(32, 22.5, 10, 11);
          ctx.restore();

          ctx.fillStyle = '#4A6FA5';
          ctx.beginPath();
          ctx.arc(25, 38, 2.1, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = '#B85D43';
          ctx.beginPath();
          ctx.arc(39, 38, 2.1, 0, Math.PI * 2);
          ctx.fill();

          ctx.fillStyle = '#FFFFFF';
          rRect(ctx, 21, 42.5, 5, 5, 1.5);
          ctx.fill();

          ctx.strokeStyle = '#FFFFFF';
          ctx.lineWidth = 2.2;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(36, 44.5);
          ctx.lineTo(38, 49.5);
          ctx.moveTo(41, 44.5);
          ctx.lineTo(44.5, 49.5);
          ctx.moveTo(35.5, 47.5);
          ctx.lineTo(43.5, 47.5);
          ctx.stroke();
        } else {
          var bg1 = stopBgForType(t1), bg2 = stopBgForType(t2);
          ctx.save();
          ctx.beginPath();
          ctx.arc(32, 32, 29, 0, Math.PI * 2);
          ctx.clip();
          ctx.fillStyle = bg1;
          ctx.fillRect(0, 0, 32, 64);
          ctx.fillStyle = bg2;
          ctx.fillRect(32, 0, 32, 64);
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(31.2, 3, 1.6, 58);
          ctx.restore();

          ctx.strokeStyle = '#FFFFFF';
          ctx.lineWidth = 3;
          ctx.beginPath();
          ctx.arc(32, 32, 29, 0, Math.PI * 2);
          ctx.stroke();

          drawMiniModeGlyph64(ctx, t1, bg1, 21, 32);
          drawMiniModeGlyph64(ctx, t2, bg2, 43, 32);
        }
      });

      map.addImage(mKey, { width: mImg.size, height: mImg.size, data: mImg.data }, { pixelRatio: mImg.dpr });
      stopIconCache[mKey] = true;
      return mKey;
    }

    var t = (vType === 'metro' || vType === 'train' || vType === 'tram') ? vType : 'bus';
    var key = 'stop_icon_' + t;
    if (stopIconCache[key]) return key;
    if (map.hasImage(key)) { stopIconCache[key] = true; return key; }

    var img = makeStopCanvas64(function(ctx) {
      var bg = stopBgForType(t);
      ctx.fillStyle = bg;
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(32, 32, 29, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      if (t === 'bus') {
        ctx.fillStyle = '#FFFFFF';
        rRect(ctx, 14.5, 24, 2.5, 6.5, 1.25);
        ctx.fill();
        rRect(ctx, 47, 24, 2.5, 6.5, 1.25);
        ctx.fill();
        rRect(ctx, 18, 16, 28, 28, 5);
        ctx.fill();

        ctx.fillStyle = '#4A6FA5';
        rRect(ctx, 25, 19, 14, 2.4, 1.2);
        ctx.fill();
        rRect(ctx, 21, 23.5, 22, 11, 2);
        ctx.fill();
        ctx.beginPath();
        ctx.arc(23.5, 39, 2.2, 0, Math.PI * 2);
        ctx.arc(40.5, 39, 2.2, 0, Math.PI * 2);
        ctx.fill();
        rRect(ctx, 28, 38.2, 8, 1.6, 0.8);
        ctx.fill();

        ctx.fillStyle = '#FFFFFF';
        rRect(ctx, 20, 43.5, 5, 5, 1.5);
        ctx.fill();
        rRect(ctx, 39, 43.5, 5, 5, 1.5);
        ctx.fill();
      } else if (t === 'tram') {
        ctx.strokeStyle = '#FFFFFF';
        ctx.lineWidth = 2.4;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(24, 11);
        ctx.lineTo(40, 11);
        ctx.moveTo(27, 11);
        ctx.lineTo(32, 17.5);
        ctx.lineTo(37, 11);
        ctx.stroke();

        ctx.fillStyle = '#FFFFFF';
        rRect(ctx, 20, 18, 24, 25, 5);
        ctx.fill();

        ctx.fillStyle = '#B85D43';
        rRect(ctx, 23, 22, 18, 11.5, 2);
        ctx.fill();
        ctx.beginPath();
        ctx.arc(32, 38, 2.5, 0, Math.PI * 2);
        ctx.fill();

        ctx.strokeStyle = '#FFFFFF';
        ctx.lineWidth = 2.4;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(24.5, 44.5);
        ctx.lineTo(20, 50.5);
        ctx.moveTo(39.5, 44.5);
        ctx.lineTo(44, 50.5);
        ctx.moveTo(22.5, 48);
        ctx.lineTo(41.5, 48);
        ctx.stroke();
      } else if (t === 'metro') {
        ctx.strokeStyle = '#FFFFFF';
        ctx.lineWidth = 3.2;
        ctx.beginPath();
        ctx.moveTo(23.5, 42);
        ctx.lineTo(23.5, 22);
        ctx.lineTo(32, 32.5);
        ctx.lineTo(40.5, 22);
        ctx.lineTo(40.5, 42);
        ctx.stroke();
      } else {
        ctx.fillStyle = '#FFFFFF';
        rRect(ctx, 22, 19, 20, 23, 4);
        ctx.fill();
        ctx.fillStyle = bg;
        rRect(ctx, 24.5, 22, 15, 7.5, 1.5);
        ctx.fill();
        ctx.beginPath();
        ctx.arc(27, 36, 1.8, 0, Math.PI * 2);
        ctx.arc(37, 36, 1.8, 0, Math.PI * 2);
        ctx.fill();
      }
    });

    map.addImage(key, { width: img.size, height: img.size, data: img.data }, { pixelRatio: img.dpr });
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

    var dpr = Math.min(3, Math.ceil(window.devicePixelRatio || 2));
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

  function ensureVehicleBadge(v) {
    var dpr = Math.max(2, Math.min(3, Math.ceil(window.devicePixelRatio || 2)));
    var vType = v.vehicleType || 'bus';
    var isDir = vType === 'aircraft' || vType === 'ship';
    if (isDir) {
      var dKey = 'dir_' + vType + '_' + v.bg + '_' + (v.isSelected ? '1' : '0');
      if (badgeCache[dKey]) return dKey;
      if (map.hasImage(dKey)) { badgeCache[dKey] = true; return dKey; }
      var sz = 28 * dpr;
      var c0 = document.createElement('canvas');
      c0.width = sz; c0.height = sz;
      var ctx0 = c0.getContext('2d');
      ctx0.scale(dpr, dpr);
      ctx0.translate(14, 14);
      ctx0.fillStyle = v.bg || (vType === 'aircraft' ? '#0284C7' : '#0F766E');
      ctx0.strokeStyle = v.isSelected ? '#0F172A' : '#FFFFFF';
      ctx0.lineWidth = v.isSelected ? 2 : 1.4;
      ctx0.beginPath();
      if (vType === 'aircraft') {
        ctx0.moveTo(0, -10);
        ctx0.lineTo(2.4, -2.5);
        ctx0.lineTo(10, 2);
        ctx0.lineTo(10, 4.2);
        ctx0.lineTo(2.4, 2.2);
        ctx0.lineTo(1.8, 7);
        ctx0.lineTo(4.6, 9);
        ctx0.lineTo(4.6, 10.6);
        ctx0.lineTo(0, 9.2);
        ctx0.lineTo(-4.6, 10.6);
        ctx0.lineTo(-4.6, 9);
        ctx0.lineTo(-1.8, 7);
        ctx0.lineTo(-2.4, 2.2);
        ctx0.lineTo(-10, 4.2);
        ctx0.lineTo(-10, 2);
        ctx0.lineTo(-2.4, -2.5);
        ctx0.closePath();
      } else {
        ctx0.moveTo(0, -10);
        ctx0.lineTo(6.5, 8);
        ctx0.lineTo(0, 4.5);
        ctx0.lineTo(-6.5, 8);
        ctx0.closePath();
      }
      ctx0.fill();
      ctx0.stroke();
      var dImg = ctx0.getImageData(0, 0, sz, sz);
      map.addImage(dKey, { width: sz, height: sz, data: dImg.data }, { pixelRatio: dpr });
      badgeCache[dKey] = true;
      return dKey;
    }

    var isOp = Boolean(v.operatorKey);
    var text = String((isOp ? (v.operatorShort || v.label) : v.label) || '•').slice(0, 5);
    var key = 'circ_' + (isOp ? 'op_' : '') + v.bg + '_' + v.fg + '_' + (v.ringColor || '') + '_' + text + '_' + (v.isSelected ? '1' : '0');
    if (badgeCache[key]) return key;
    if (map.hasImage(key)) { badgeCache[key] = true; return key; }

    var outerDia = (isOp ? 28 : 24) + (v.isSelected ? 4 : 0);
    var boxCss = outerDia + 6;
    var sizePx = boxCss * dpr;
    var c = document.createElement('canvas');
    c.width = sizePx;
    c.height = sizePx;
    var ctx = c.getContext('2d');
    ctx.scale(dpr, dpr);
    var cx = boxCss / 2;
    var cy = boxCss / 2;
    var r = outerDia / 2;

    // Soft outer halo for crisp legibility over roads & buildings
    ctx.fillStyle = 'rgba(15, 23, 42, 0.16)';
    ctx.beginPath();
    ctx.arc(cx, cy + 1, r + 1.4, 0, Math.PI * 2);
    ctx.fill();

    // Outer ring (dark when selected, crisp white otherwise)
    ctx.fillStyle = v.isSelected ? '#0F172A' : '#FFFFFF';
    ctx.beginPath();
    ctx.arc(cx, cy, r + (isOp ? 1.8 : 1.5), 0, Math.PI * 2);
    ctx.fill();

    // Inner circle disc
    ctx.fillStyle = isOp ? (v.ringColor || v.bg || '#1D1D1F') : (v.bg || '#1959EE');
    ctx.beginPath();
    ctx.arc(cx, cy, r - (v.isSelected ? 0.6 : 0.4), 0, Math.PI * 2);
    ctx.fill();

    // Centered bold label fitted cleanly inside circle
    var fSize = text.length >= 4 ? 7.4 : text.length === 3 ? 8.6 : 10;
    ctx.font = '800 ' + fSize + 'px -apple-system, Roboto, "Segoe UI", sans-serif';
    ctx.fillStyle = isOp ? '#FFFFFF' : (v.fg || '#FFFFFF');
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, cx, cy + 0.4);

    var imgData = ctx.getImageData(0, 0, sizePx, sizePx);
    map.addImage(key, { width: sizePx, height: sizePx, data: imgData.data }, { pixelRatio: dpr });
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
        tileSize: (window.devicePixelRatio || 1) >= 2 ? 128 : 256,
        maxzoom: 19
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
      map.addSource('stops-src', { type: 'geojson', data: { type: 'FeatureCollection', features: [] }, maxzoom: 14, buffer: 32 });
      // Add labels BEFORE icons so stop icons always sit above labels and are never hidden by text collision.
      map.addLayer({
        id: 'stops-labels-layer',
        type: 'symbol',
        source: 'stops-src',
        minzoom: 13.2,
        layout: {
          'text-field': ['get', 'stopLabel'],
          'text-font': ['Noto Sans Bold'],
          'text-size': ['interpolate', ['linear'], ['zoom'], 13.2, 10.0, 16.5, 11.6],
          'text-offset': [0, 1.45],
          'text-anchor': 'top',
          'text-max-width': 9.5,
          'text-padding': 4,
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
      map.addLayer({
        id: 'stops-layer',
        type: 'symbol',
        source: 'stops-src',
        minzoom: 12.2,
        layout: {
          'icon-image': ['get', 'stopIcon'],
          'icon-anchor': 'center',
          'icon-size': ['interpolate', ['linear'], ['zoom'], 12.2, 0.625, 14.0, 0.6875, 15.5, 0.75],
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
          'icon-padding': 2,
          'symbol-sort-key': ['get', 'sortKey']
        }
      });
    }

    if (!map.getSource('pois-src')) {
      map.addSource('pois-src', { type: 'geojson', data: { type: 'FeatureCollection', features: [] }, maxzoom: 14, buffer: 32 });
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
      map.addSource('vehicles-cones-src', { type: 'geojson', data: { type: 'FeatureCollection', features: [] }, maxzoom: 14, buffer: 32 });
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
      map.addSource('vehicles-src', { type: 'geojson', data: { type: 'FeatureCollection', features: [] }, maxzoom: 14, buffer: 32 });
      map.addLayer({
        id: 'vehicles-layer',
        type: 'symbol',
        source: 'vehicles-src',
        layout: {
          'icon-image': ['get', 'icon'],
          'icon-rotate': ['get', 'rotate'],
          'icon-rotation-alignment': ['case', ['==', ['get', 'isDir'], true], 'map', 'viewport'],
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

  function setMapStyle(mapStyle) {
    if (!mapReady) { pendingQueue.mapStyle = mapStyle; return; }
    ensureSourcesAndLayers();
    if (map.getLayer('satellite-layer')) {
      map.setLayoutProperty('satellite-layer', 'visibility', mapStyle === 'satellite' ? 'visible' : 'none');
    }
    var targetPitch = mapStyle === '3d' ? 50 : 0;
    if (Math.abs((map.getPitch() || 0) - targetPitch) > 1) {
      map.easeTo({ pitch: targetPitch, duration: 380 });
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

  function formatStopLabel(rawName) {
    var s = String(rawName || '').trim();
    s = s.replace(/^fermata\s+(?:\\d+\\s*[-–:]\\s*)?/i, '').replace(/^\\d{2,6}\\s*[-–:]\\s*/, '').trim();
    return s;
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
          stopLabel: formatStopLabel(s.stopName),
          stopCode: s.stopCode || '',
          feedId: s.feedId || '',
          vehicleType: vt,
          stopIcon: ensureStopIcon(vt, s.vehicleTypes),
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
      var isDir = v.vehicleType === 'aircraft' || v.vehicleType === 'ship';
      var icon = ensureVehicleBadge(v);
      vFeatures.push({
        type: 'Feature',
        properties: {
          id: v.id,
          icon: icon,
          isDir: isDir,
          rotate: isDir ? Math.round(v.heading || 0) : 0,
          sortKey: v.isSelected ? 0 : v.isPriority ? 10 : 30
        },
        geometry: { type: 'Point', coordinates: [v.lon, v.lat] }
      });
      if (!isDir && typeof v.heading === 'number' && isFinite(v.heading) && (v.speed == null || v.speed > 0.25)) {
        coneFeatures.push({
          type: 'Feature',
          properties: {
            cone: ensureHeadingCone(v.ringColor || v.bg),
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
    if (pendingQueue.mapStyle !== null) { setMapStyle(pendingQueue.mapStyle); pendingQueue.mapStyle = null; }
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

  window.__ltSetMapStyle = setMapStyle;
  window.__ltSetPolylines = setPolylines;
  window.__ltSetStops = setStops;
  window.__ltSetPois = setPois;
  window.__ltSetVehicles = setVehicles;
  window.__ltFlyTo = function(lat, lon, zoom) {
    map.flyTo({ center: [lon, lat], zoom: zoom || map.getZoom(), duration: 420 });
  };
  window.__ltFitBounds = function(minLat, minLon, maxLat, maxLon) {
    map.fitBounds([[minLon, minLat], [maxLon, maxLat]], {
      padding: { top: 100, right: 36, bottom: 290, left: 36 },
      maxZoom: 15.5,
      duration: 550
    });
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
      mapStyle,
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
        `window.__ltSetMapStyle && window.__ltSetMapStyle(${JSON.stringify(mapStyle)});` +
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
        `window.__ltSetMapStyle && window.__ltSetMapStyle(${JSON.stringify(mapStyle)});true;`,
      );
    }, [mapStyle]);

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
        fitBounds: (minLat: number, minLon: number, maxLat: number, maxLon: number) => {
          webViewRef.current?.injectJavaScript(
            `window.__ltFitBounds && window.__ltFitBounds(${minLat},${minLon},${maxLat},${maxLon});true;`,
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
