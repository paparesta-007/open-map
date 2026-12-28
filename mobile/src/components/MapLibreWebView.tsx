import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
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
import { OPERATOR_MAP_DATA_URIS } from '../assets/operatorDataUris';
import { FUEL_BRAND_MAP_DATA_URIS } from '../assets/fuelBrandDataUris';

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
  fitBounds: (
    minLat: number,
    minLon: number,
    maxLat: number,
    maxLon: number,
    padding?: number,
  ) => void;
  setUserLocation: (lat: number, lon: number) => void;
}

export interface MapLibreRegionEvent {
  center: { lat: number; lon: number };
  bounds: BoundingBox;
  zoom: number;
}

export type MobileMapStyle = 'normal' | 'satellite' | '3d';

export interface MapSelectedPlaceData {
  lat: number;
  lon: number;
  name: string;
}

export interface MapThemeColors {
  bg: string;
  surface: string;
  accent: string;
  accentSoft: string;
  well: string;
  water?: string;
  park?: string;
  building?: string;
  building3d?: string;
  buildingOutline?: string;
}

interface MapLibreWebViewProps {
  initialCenter: { lat: number; lon: number };
  initialZoom: number;
  mapStyle: MobileMapStyle;
  darkMode?: boolean;
  mapTheme?: MapThemeColors | null;
  vehicles: MapVehiclePinData[];
  stops: MapStopPin[];
  airports: AirportPin[];
  parkings: ParkingRecord[];
  fuelStations: FuelStationRecord[];
  micromobility: MicromobilityRecord[];
  webcams: WebcamRecord[];
  everyday: EverydayOverlayResponse | null;
  polylines: MapPolylineData[];
  selectedPlace?: MapSelectedPlaceData | null;
  onRegionChange: (ev: MapLibreRegionEvent) => void;
  onSelectVehicle: (id: string) => void;
  onSelectStop: (stop: StopSelection) => void;
  onSelectPoi: (kind: string, id: string) => void;
  onTapEmpty: (coords?: { lat: number; lon: number }) => void;
  onMapReady?: () => void;
}

function buildMapLibreHtml(
  initLat: number,
  initLon: number,
  initZoom: number,
  initDark: boolean,
): string {
  const opLogosJson = JSON.stringify(OPERATOR_MAP_DATA_URIS);
  const fuelLogosJson = JSON.stringify(FUEL_BRAND_MAP_DATA_URIS);
  const initStyleUrl = initDark
    ? 'https://tiles.openfreemap.org/styles/dark'
    : 'https://tiles.openfreemap.org/styles/liberty';
  const initBg = initDark ? '#0B0B0D' : '#f8fafc';
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no" />
<link rel="stylesheet" href="https://unpkg.com/maplibre-gl@5.24.1/dist/maplibre-gl.css" />
<style>
  html, body, #map { margin: 0; padding: 0; width: 100%; height: 100%; background: ${initBg}; overflow: hidden; transform: translateZ(0); backface-visibility: hidden; }
  .maplibregl-ctrl-attrib { display: none !important; }
</style>
</head>
<body>
<div id="map"></div>
<script src="https://unpkg.com/maplibre-gl@5.24.1/dist/maplibre-gl.js"></script>
<script>
(function() {
  var OP_LOGOS = ${opLogosJson};
  var FUEL_LOGOS = ${fuelLogosJson};
  function resolveFuelLogoKey(brand) {
    var s = String(brand || '').toLowerCase();
    if (!s) return null;
    if (s.indexOf('q8') >= 0 || s.indexOf('kuwait') >= 0) return 'q8';
    if (s.indexOf('agip') >= 0) return 'agip';
    if (s.indexOf('eni') >= 0) return 'eni';
    if (s.indexOf('esso') >= 0) return 'esso';
    if (s.indexOf('tamoil') >= 0) return 'tamoil';
    if (/(?:^|\b)ip(?:\b|$)/.test(s) || s.indexOf('gruppo api') >= 0) return 'ip';
    return null;
  }
  function extractFuelPrices(prices) {
    var gasolio = '';
    var benzina = '';
    (prices || []).forEach(function(pr) {
      var k = String(pr.fuelType || pr.name || pr.type || pr.fuel || '').toLowerCase();
      var val = typeof pr.price === 'number' && isFinite(pr.price) ? pr.price.toFixed(3) : '';
      if (!val) return;
      if (!gasolio && (k.indexOf('gasolio') >= 0 || k.indexOf('diesel') >= 0 || k.indexOf('hvo') >= 0)) gasolio = val;
      if (!benzina && (k.indexOf('benzina') >= 0 || k.indexOf('unleaded') >= 0 || k.indexOf('e5') >= 0 || k.indexOf('e10') >= 0 || k.indexOf('super') >= 0)) benzina = val;
    });
    if (!gasolio && !benzina && prices && prices[0] && typeof prices[0].price === 'number') {
      benzina = prices[0].price.toFixed(3);
    }
    return { gasolio: gasolio, benzina: benzina };
  }

  var decodedBrandImages = {};
  var fuelCompositeOrder = [];
  var MAX_FUEL_COMPOSITE_ICONS = 200;

  function loadDecodedBrandImage(logoKey, uri, cb) {
    if (!logoKey || !uri) return;
    var entry = decodedBrandImages[logoKey];
    if (entry) {
      if (entry.loaded && entry.img) { cb(entry.img); }
      else if (entry.callbacks) { entry.callbacks.push(cb); }
      return;
    }
    var img = new Image();
    decodedBrandImages[logoKey] = { loaded: false, img: img, callbacks: [cb] };
    img.onload = function() {
      var e = decodedBrandImages[logoKey];
      if (!e) return;
      e.loaded = true;
      var cbs = e.callbacks || [];
      e.callbacks = null;
      for (var i = 0; i < cbs.length; i++) {
        try { cbs[i](img); } catch (err) {}
      }
    };
    img.onerror = function() {
      decodedBrandImages[logoKey] = { loaded: false, img: null, callbacks: null };
    };
    img.src = uri;
  }

  function ensureFuelCompositeIcon(logoKey, fallbackColor, gasolio, benzina) {
    var hasPrices = Boolean(gasolio || benzina);
    var key = 'fuel_cmp2_' + (logoKey || ('pump_' + fallbackColor)) + '_' + (gasolio || 'x') + '_' + (benzina || 'x');
    if (poiIconCache[key]) return key;
    if (map.hasImage(key)) { poiIconCache[key] = true; return key; }

    if (fuelCompositeOrder.length >= MAX_FUEL_COMPOSITE_ICONS) {
      var evictKey = fuelCompositeOrder.shift();
      if (evictKey) {
        delete poiIconCache[evictKey];
        try { if (map.hasImage(evictKey)) map.removeImage(evictKey); } catch (e) {}
      }
    }

    var dpr = getSpriteDpr();
    var box = 26;
    var rowH = 10.5;
    var rows = (gasolio ? 1 : 0) + (benzina ? 1 : 0);
    var w = Math.max(box, hasPrices ? 46 : box);
    var h = box + (rows > 0 ? 2 + rows * rowH : 0);

    function drawIcon(img) {
      var c = document.createElement('canvas');
      c.width = w * dpr;
      c.height = h * dpr;
      var ctx = c.getContext('2d');
      ctx.scale(dpr, dpr);

      var ix = (w - box) / 2;
      if (img && img.naturalWidth > 0 && img.naturalHeight > 0) {
        ctx.save();
        rRect(ctx, ix + 1, 1, box - 2, box - 2, 7);
        ctx.clip();
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(ix, 0, box, box);
        var maxDim = box - 4;
        var aspect = img.naturalWidth / img.naturalHeight;
        var dw = aspect >= 1 ? maxDim : maxDim * aspect;
        var dh = aspect >= 1 ? maxDim / aspect : maxDim;
        ctx.drawImage(img, ix + (box - dw) / 2, (box - dh) / 2, dw, dh);
        ctx.restore();
        ctx.strokeStyle = 'rgba(0,0,0,0.14)';
        ctx.lineWidth = 1;
        rRect(ctx, ix + 1, 1, box - 2, box - 2, 7);
        ctx.stroke();
      } else {
        ctx.fillStyle = fallbackColor || '#EA580C';
        rRect(ctx, ix + 1, 1, box - 2, box - 2, 7);
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,0.92)';
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.fillStyle = '#FFFFFF';
        rRect(ctx, ix + 6.8, 6.8, 9.2, 12.6, 2);
        ctx.fill();
        ctx.fillStyle = fallbackColor || '#EA580C';
        ctx.fillRect(ix + 8.3, 8.6, 6.2, 3.8);
        ctx.strokeStyle = '#FFFFFF';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(ix + 16.0, 10.2);
        ctx.lineTo(ix + 18.8, 12.6);
        ctx.lineTo(ix + 18.8, 17.6);
        ctx.stroke();
      }

      // Clean colored text ONLY (no B/G label prefix, no box) with crisp white halo
      var py = box + 7;
      ctx.font = '800 9.2px system-ui, -apple-system, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineJoin = 'round';
      ctx.lineWidth = 3.2;
      ctx.strokeStyle = currentDark ? 'rgba(15,23,42,0.92)' : 'rgba(255,255,255,0.96)';

      if (benzina) {
        ctx.strokeText(benzina, w / 2, py);
        ctx.fillStyle = currentDark ? '#4ADE80' : '#15803D';
        ctx.fillText(benzina, w / 2, py);
        py += rowH;
      }
      if (gasolio) {
        ctx.strokeText(gasolio, w / 2, py);
        ctx.fillStyle = currentDark ? '#FBBF24' : '#B45309';
        ctx.fillText(gasolio, w / 2, py);
      }

      if (map.hasImage(key)) map.removeImage(key);
      map.addImage(key, ctx.getImageData(0, 0, c.width, c.height), { pixelRatio: dpr });
    }

    drawIcon(null);
    poiIconCache[key] = true;
    fuelCompositeOrder.push(key);
    var uri = logoKey ? FUEL_LOGOS[logoKey] : null;
    if (uri) {
      loadDecodedBrandImage(logoKey, uri, function(img) {
        try {
          if (!poiIconCache[key]) return;
          drawIcon(img);
          map.triggerRepaint && map.triggerRepaint();
        } catch (e) {}
      });
    }
    return key;
  }
  var STYLE_LIGHT = 'https://tiles.openfreemap.org/styles/liberty';
  var STYLE_DARK = 'https://tiles.openfreemap.org/styles/dark';
  var currentDark = ${initDark ? 'true' : 'false'};
  var post = function(obj) {
    if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
      window.ReactNativeWebView.postMessage(JSON.stringify(obj));
    }
  };

  var map = new maplibregl.Map({
    container: 'map',
    style: '${initStyleUrl}',
    center: [${initLon}, ${initLat}],
    zoom: ${initZoom},
    maxPitch: 62,
    attributionControl: false,
    pitchWithRotate: true,
    dragRotate: false,
    fadeDuration: 0,
    maxTileCacheSize: 40,
    maxTileCacheZoomLevels: 3,
    cancelPendingTileRequestsWhileZooming: true,
    refreshExpiredTiles: false,
    canvasContextAttributes: {
      antialias: false,
      powerPreference: 'high-performance'
    },
    pixelRatio: Math.min(window.devicePixelRatio || 1.5, 2)
  });

  var mapReady = false;
  var layersReady = false;
  var isMoving = false;
  var isSwitchingStyle = false;
  var styleLoadGen = 0;
  var deferredOps = null;
  var tapEmptyTimer = null;
  var pendingQueue = { darkMode: null, mapStyle: null, vehicles: null, stops: null, pois: null, polylines: null, selectedPlace: null };
  var badgeCache = {};
  var badgeImgLoading = {};
  var coneCache = {};
  var stopIconCache = {};
  var poiIconCache = {};
  var rawVehiclesById = {};
  var vehicleFeaturesById = {};
  var coneFeaturesById = {};
  var renderedVehicleSigs = {};
  var renderedConeSigs = {};
  var lastDeclutterZoom = -1;

  function hashId(str) {
    var h = 2166136261;
    var s = String(str || '');
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function getSpriteDpr() {
    return Math.max(2, Math.min(3, Math.ceil(window.devicePixelRatio || 2)));
  }

  function ensurePoiIcon(kind, color, text, subKind) {
    var safeText = String(text || '').slice(0, 6);
    var key = 'poi_' + kind + '_' + (subKind || '') + '_' + color + '_' + safeText;
    if (poiIconCache[key]) return key;
    if (map.hasImage(key)) { poiIconCache[key] = true; return key; }

    var dpr = getSpriteDpr();
    var w = 28;
    var h = 28;
    if (kind === 'fuel') {
      w = Math.max(38, Math.min(54, 18 + safeText.length * 6.5));
      h = 22;
    } else if (kind === 'parking') {
      w = safeText.length > 1 ? 34 : 26;
      h = 26;
    }
    var cw = w * dpr;
    var ch = h * dpr;
    var c = document.createElement('canvas');
    c.width = cw;
    c.height = ch;
    var ctx = c.getContext('2d');
    ctx.scale(dpr, dpr);

    // Subtle shadow
    ctx.fillStyle = 'rgba(15,23,42,0.18)';
    if (kind === 'parking' || kind === 'webcam' || kind === 'fuel') {
      rRect(ctx, 2, 2.5, w - 4, h - 4, kind === 'fuel' ? 10 : 7);
      ctx.fill();
    } else {
      ctx.beginPath();
      ctx.arc(w / 2, h / 2 + 1, 11.5, 0, Math.PI * 2);
      ctx.fill();
    }

    if (kind === 'parking') {
      ctx.fillStyle = color;
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 1.8;
      rRect(ctx, 2, 1.5, w - 4, h - 4, 7);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#FFFFFF';
      ctx.font = '800 ' + (safeText.length > 3 ? '9' : '11') + 'px -apple-system, Roboto, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(safeText || 'P', w / 2, h / 2);
    } else if (kind === 'fuel') {
      ctx.fillStyle = '#FFFFFF';
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      rRect(ctx, 1.5, 1.5, w - 3, h - 4, 9);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = color;
      ctx.font = '800 9.5px -apple-system, Roboto, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(safeText || 'FUEL', w / 2, h / 2 - 0.3);
    } else if (kind === 'webcam') {
      ctx.fillStyle = color;
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 1.8;
      rRect(ctx, 2, 2, w - 4, h - 5, 7);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#FFFFFF';
      rRect(ctx, 7, 9, 10, 8, 2);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(17, 11.5);
      ctx.lineTo(21.5, 9.5);
      ctx.lineTo(21.5, 16.5);
      ctx.lineTo(17, 14.5);
      ctx.closePath();
      ctx.fill();
    } else if (kind === 'airport') {
      ctx.fillStyle = '#E11D48';
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(w / 2, h / 2 - 0.5, 11, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.save();
      ctx.translate(w / 2, h / 2 - 0.5);
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.moveTo(0, -6.5);
      ctx.lineTo(1.6, -1.6);
      ctx.lineTo(6.2, 1.4);
      ctx.lineTo(6.2, 2.8);
      ctx.lineTo(1.6, 1.4);
      ctx.lineTo(1.2, 4.6);
      ctx.lineTo(3, 5.8);
      ctx.lineTo(3, 6.8);
      ctx.lineTo(0, 5.8);
      ctx.lineTo(-3, 6.8);
      ctx.lineTo(-3, 5.8);
      ctx.lineTo(-1.2, 4.6);
      ctx.lineTo(-1.6, 1.4);
      ctx.lineTo(-6.2, 2.8);
      ctx.lineTo(-6.2, 1.4);
      ctx.lineTo(-1.6, -1.6);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    } else if (kind === 'micromobility') {
      ctx.fillStyle = '#16A34A';
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(w / 2, h / 2 - 0.5, 10.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.moveTo(15.2, 7.2);
      ctx.lineTo(10.2, 14);
      ctx.lineTo(13.6, 14);
      ctx.lineTo(12.2, 19.6);
      ctx.lineTo(17.8, 12.6);
      ctx.lineTo(14.3, 12.6);
      ctx.closePath();
      ctx.fill();
    } else {
      ctx.fillStyle = color;
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(w / 2, h / 2 - 0.5, 10.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#FFFFFF';
      ctx.font = '800 8.5px -apple-system, Roboto, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText((safeText || '•').slice(0, 3), w / 2, h / 2);
    }

    var imgData = ctx.getImageData(0, 0, cw, ch);
    map.addImage(key, { width: cw, height: ch, data: imgData.data }, { pixelRatio: dpr });
    poiIconCache[key] = true;
    return key;
  }

  function ensureSelectedPlacePin() {
    var key = 'selected_place_pin';
    if (map.hasImage(key)) return key;
    var dpr = getSpriteDpr();
    var w = 36;
    var h = 44;
    var cw = w * dpr;
    var ch = h * dpr;
    var c = document.createElement('canvas');
    c.width = cw;
    c.height = ch;
    var ctx = c.getContext('2d');
    ctx.scale(dpr, dpr);

    // Ground shadow
    ctx.fillStyle = 'rgba(15,23,42,0.22)';
    ctx.beginPath();
    ctx.ellipse(w / 2, h - 4, 7, 3, 0, 0, Math.PI * 2);
    ctx.fill();

    // Teardrop pin
    ctx.fillStyle = '#007AFF';
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(w / 2, h - 4);
    ctx.bezierCurveTo(w / 2 - 14, h - 18, w / 2 - 13, 6, w / 2, 6);
    ctx.bezierCurveTo(w / 2 + 13, 6, w / 2 + 14, h - 18, w / 2, h - 4);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Inner dot
    ctx.fillStyle = '#FFFFFF';
    ctx.beginPath();
    ctx.arc(w / 2, 18, 5, 0, Math.PI * 2);
    ctx.fill();

    var imgData = ctx.getImageData(0, 0, cw, ch);
    map.addImage(key, { width: cw, height: ch, data: imgData.data }, { pixelRatio: dpr });
    return key;
  }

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
        if (OP_LOGOS['metro_it'] && !stopIconCache['metro_logo_loading_' + key]) {
          stopIconCache['metro_logo_loading_' + key] = true;
          var mLogoImg = new Image();
          mLogoImg.onload = function() {
            try {
              var lc = document.createElement('canvas');
              lc.width = 64;
              lc.height = 64;
              var lctx = lc.getContext('2d');
              lctx.drawImage(mLogoImg, 4, 4, 56, 56);
              if (map.hasImage(key)) map.removeImage(key);
              map.addImage(key, lctx.getImageData(0, 0, 64, 64), { pixelRatio: 2 });
              stopIconCache[key] = true;
              map.triggerRepaint && map.triggerRepaint();
            } catch (e) {}
          };
          mLogoImg.src = OP_LOGOS['metro_it'];
        }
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

  function ensureDirectionalSprite(vType, bg, isSelected) {
    var dpr = getSpriteDpr();
    var dKey = 'dir_' + vType + '_' + bg + '_' + (isSelected ? '1' : '0');
    if (badgeCache[dKey]) return dKey;
    if (map.hasImage(dKey)) { badgeCache[dKey] = true; return dKey; }
    var sz = 28 * dpr;
    var c0 = document.createElement('canvas');
    c0.width = sz; c0.height = sz;
    var ctx0 = c0.getContext('2d');
    ctx0.scale(dpr, dpr);
    ctx0.translate(14, 14);
    ctx0.fillStyle = bg || (vType === 'aircraft' ? '#0284C7' : '#0F766E');
    ctx0.strokeStyle = isSelected ? '#1D1D1F' : '#FFFFFF';
    ctx0.lineWidth = isSelected ? 2 : 1.4;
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

  function paintMedallionCanvas(ctx, boxCss, outerRadius, ringCol, isSelected, logoImg, fallbackText, fallbackBg) {
    var cx = boxCss / 2;
    var cy = boxCss / 2;

    // Soft drop shadow
    ctx.fillStyle = 'rgba(15, 23, 42, 0.20)';
    ctx.beginPath();
    ctx.arc(cx, cy + 1, outerRadius + 1.5, 0, Math.PI * 2);
    ctx.fill();

    if (isSelected) {
      ctx.fillStyle = '#1D1D1F';
      ctx.beginPath();
      ctx.arc(cx, cy, outerRadius + 2.3, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.arc(cx, cy, outerRadius + 1.2, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.arc(cx, cy, outerRadius + 1.5, 0, Math.PI * 2);
      ctx.fill();
    }

    if (logoImg) {
      var w = logoImg.naturalWidth || logoImg.width || 112;
      var h = logoImg.naturalHeight || logoImg.height || 112;
      var targetDia = outerRadius * 2;
      var aspect = w / h;
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, outerRadius, 0, Math.PI * 2);
      ctx.clip();
      if (aspect >= 0.85 && aspect <= 1.18) {
        var coverRatio = Math.max(targetDia / w, targetDia / h);
        var dw = w * coverRatio;
        var dh = h * coverRatio;
        ctx.drawImage(logoImg, cx - dw / 2, cy - dh / 2, dw, dh);
      } else {
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(cx - outerRadius, cy - outerRadius, targetDia, targetDia);
        var containRatio = Math.min((targetDia * 0.86) / w, (targetDia * 0.86) / h);
        var dw2 = w * containRatio;
        var dh2 = h * containRatio;
        ctx.drawImage(logoImg, cx - dw2 / 2, cy - dh2 / 2, dw2, dh2);
      }
      ctx.restore();
    } else {
      ctx.fillStyle = fallbackBg || ringCol || '#1D1D1F';
      ctx.beginPath();
      ctx.arc(cx, cy, outerRadius, 0, Math.PI * 2);
      ctx.fill();
      var txt = String(fallbackText || '•').slice(0, 4);
      ctx.font = '800 ' + (txt.length >= 3 ? '7.5' : '9') + 'px -apple-system, Roboto, sans-serif';
      ctx.fillStyle = '#FFFFFF';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(txt, cx, cy + 0.4);
    }
  }

  function ensureOperatorMedallion(opKey, ringColor, bg, shortText, isSelected) {
    var ring = ringColor || bg || '#1D1D1F';
    var key = 'op_' + opKey + '_' + (isSelected ? '1' : '0');
    if (badgeCache[key] && !badgeImgLoading[key]) return key;

    var dpr = getSpriteDpr();
    var outerRadius = isSelected ? 13.5 : 11.2;
    var boxCss = (outerRadius + 4) * 2;
    var sizePx = Math.round(boxCss * dpr);

    if (!map.hasImage(key)) {
      var c = document.createElement('canvas');
      c.width = sizePx;
      c.height = sizePx;
      var ctx = c.getContext('2d');
      ctx.scale(sizePx / boxCss, sizePx / boxCss);
      paintMedallionCanvas(ctx, boxCss, outerRadius, ring, isSelected, null, shortText, ring);
      var imgData = ctx.getImageData(0, 0, sizePx, sizePx);
      map.addImage(key, { width: sizePx, height: sizePx, data: imgData.data }, { pixelRatio: dpr });
      badgeCache[key] = true;
    }

    var uri = OP_LOGOS && OP_LOGOS[opKey];
    if (uri && !badgeImgLoading[key]) {
      badgeImgLoading[key] = 'loading';
      var img = new Image();
      img.onload = function() {
        try {
          var c2 = document.createElement('canvas');
          c2.width = sizePx;
          c2.height = sizePx;
          var ctx2 = c2.getContext('2d');
          ctx2.scale(sizePx / boxCss, sizePx / boxCss);
          paintMedallionCanvas(ctx2, boxCss, outerRadius, ring, isSelected, img, shortText, ring);
          var id2 = ctx2.getImageData(0, 0, sizePx, sizePx);
          var payload = { width: sizePx, height: sizePx, data: id2.data };
          if (map.hasImage(key)) {
            try {
              map.updateImage(key, payload);
            } catch (err) {
              map.removeImage(key);
              map.addImage(key, payload, { pixelRatio: dpr });
            }
          } else {
            map.addImage(key, payload, { pixelRatio: dpr });
          }
          badgeImgLoading[key] = 'done';
          map.triggerRepaint();
        } catch (e) {}
      };
      img.onerror = function() {
        badgeImgLoading[key] = 'err';
      };
      img.src = uri;
    }

    return key;
  }

  function ensureSourcesAndLayers() {
    if (layersReady) return;
    layersReady = true;
    if (!map.getSource('satellite-src')) {
      map.addSource('satellite-src', {
        type: 'raster',
        tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'],
        tileSize: 256,
        maxzoom: 19
      });
      map.addLayer({
        id: 'satellite-layer',
        type: 'raster',
        source: 'satellite-src',
        layout: { visibility: 'none' }
      });
    }

    var b3dColor = currentDark ? '#2E3440' : '#D5DAE3';
    var b3dVis = lastState.mapStyle === '3d' ? 'visible' : 'none';
    try {
      var styleObj = map.getStyle();
      var sources = (styleObj && styleObj.sources) || {};
      var bLayers = (styleObj && styleObj.layers) || [];
      var firstSymId = null;
      for (var bi = 0; bi < bLayers.length; bi++) {
        if (bLayers[bi].type === 'symbol') { firstSymId = bLayers[bi].id; break; }
      }
      var bSource = sources.openmaptiles ? 'openmaptiles' : null;
      if (!bSource) {
        for (var sName in sources) {
          if (Object.prototype.hasOwnProperty.call(sources, sName) && sources[sName].type === 'vector') {
            bSource = sName;
            break;
          }
        }
      }
      if (bSource) {
        if (!map.getLayer('building-3d-skyline')) {
          map.addLayer({
            id: 'building-3d-skyline',
            source: bSource,
            'source-layer': 'building',
            type: 'fill-extrusion',
            minzoom: 11.5,
            maxzoom: 13.4,
            filter: ['all', ['!=', ['get', 'hide_3d'], true], ['>=', ['coalesce', ['get', 'render_height'], ['get', 'height'], 0], 18]],
            layout: { visibility: b3dVis },
            paint: {
              'fill-extrusion-color': b3dColor,
              'fill-extrusion-height': ['interpolate', ['linear'], ['zoom'], 11.5, 0, 12.3, ['coalesce', ['get', 'render_height'], ['get', 'height'], 18]],
              'fill-extrusion-base': ['interpolate', ['linear'], ['zoom'], 11.5, 0, 12.3, ['coalesce', ['get', 'render_min_height'], ['get', 'min_height'], 0]],
              'fill-extrusion-opacity': currentDark ? 0.82 : 0.78,
              'fill-extrusion-vertical-gradient': true
            }
          }, firstSymId || undefined);
        } else {
          map.setPaintProperty('building-3d-skyline', 'fill-extrusion-color', b3dColor);
        }
        if (!map.getLayer('building-3d')) {
          map.addLayer({
            id: 'building-3d',
            source: bSource,
            'source-layer': 'building',
            type: 'fill-extrusion',
            minzoom: 13.2,
            filter: ['!=', ['get', 'hide_3d'], true],
            layout: { visibility: b3dVis },
            paint: {
              'fill-extrusion-color': b3dColor,
              'fill-extrusion-height': ['interpolate', ['linear'], ['zoom'], 13.2, 0, 13.9, ['coalesce', ['get', 'render_height'], ['get', 'height'], 12]],
              'fill-extrusion-base': ['interpolate', ['linear'], ['zoom'], 13.2, 0, 13.9, ['coalesce', ['get', 'render_min_height'], ['get', 'min_height'], 0]],
              'fill-extrusion-opacity': currentDark ? 0.86 : 0.82,
              'fill-extrusion-vertical-gradient': true
            }
          }, firstSymId || undefined);
        } else {
          map.setLayerZoomRange('building-3d', 13.2, 24);
          map.setFilter('building-3d', ['!=', ['get', 'hide_3d'], true]);
          map.setPaintProperty('building-3d', 'fill-extrusion-color', b3dColor);
          map.setPaintProperty('building-3d', 'fill-extrusion-height', ['interpolate', ['linear'], ['zoom'], 13.2, 0, 13.9, ['coalesce', ['get', 'render_height'], ['get', 'height'], 12]]);
          map.setPaintProperty('building-3d', 'fill-extrusion-base', ['interpolate', ['linear'], ['zoom'], 13.2, 0, 13.9, ['coalesce', ['get', 'render_min_height'], ['get', 'min_height'], 0]]);
        }
      }
    } catch (e) {}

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
      map.addSource('stops-src', { type: 'geojson', data: { type: 'FeatureCollection', features: [] }, maxzoom: 16, buffer: 32 });
      // Add labels BEFORE icons so stop icons always sit above labels and are never hidden by text collision.
      map.addLayer({
        id: 'stops-rail-labels-layer',
        type: 'symbol',
        source: 'stops-src',
        minzoom: 12.8,
        filter: ['==', ['get', 'vehicleType'], 'train'],
        layout: {
          'text-field': ['get', 'stopLabel'],
          'text-font': ['Noto Sans Bold'],
          'text-size': ['interpolate', ['linear'], ['zoom'], 12.8, 10.2, 16.0, 11.8],
          'text-offset': [0, 1.45],
          'text-anchor': 'top',
          'text-max-width': 9.5,
          'text-padding': 4,
          'text-optional': true,
          'text-allow-overlap': false,
          'symbol-sort-key': ['get', 'sortKey']
        },
        paint: {
          'text-color': currentDark ? '#E5E7EB' : '#1D1D1F',
          'text-halo-color': currentDark ? 'rgba(11,11,13,0.88)' : 'rgba(255,255,255,0.92)',
          'text-halo-width': currentDark ? 1.4 : 2.0
        }
      });
      map.addLayer({
        id: 'stops-labels-layer',
        type: 'symbol',
        source: 'stops-src',
        minzoom: 15.2,
        filter: ['!=', ['get', 'vehicleType'], 'train'],
        layout: {
          'text-field': ['get', 'stopLabel'],
          'text-font': ['Noto Sans Bold'],
          'text-size': ['interpolate', ['linear'], ['zoom'], 15.2, 10.0, 17.0, 11.4],
          'text-offset': [0, 1.45],
          'text-anchor': 'top',
          'text-max-width': 9.5,
          'text-padding': 4,
          'text-optional': true,
          'text-allow-overlap': false,
          'symbol-sort-key': ['get', 'sortKey']
        },
        paint: {
          'text-color': currentDark ? '#E5E7EB' : '#1D1D1F',
          'text-halo-color': currentDark ? 'rgba(11,11,13,0.88)' : 'rgba(255,255,255,0.92)',
          'text-halo-width': currentDark ? 1.4 : 2.0
        }
      });
      map.addLayer({
        id: 'stops-layer',
        type: 'symbol',
        source: 'stops-src',
        minzoom: 11.2,
        layout: {
          'icon-image': ['get', 'stopIcon'],
          'icon-anchor': 'center',
          'icon-size': ['interpolate', ['linear'], ['zoom'], 11.2, 0.56, 14.2, 0.64, 16.0, 0.72],
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
          'icon-padding': 2,
          'symbol-sort-key': ['get', 'sortKey']
        }
      });
    }

    if (!map.getSource('pois-src')) {
      map.addSource('pois-src', { type: 'geojson', data: { type: 'FeatureCollection', features: [] }, maxzoom: 16, buffer: 32 });
      map.addLayer({
        id: 'pois-label',
        type: 'symbol',
        source: 'pois-src',
        layout: {
          'text-field': ['get', 'label'],
          'text-font': ['Noto Sans Bold'],
          'text-size': 10,
          'text-offset': [0, 1.35],
          'text-anchor': 'top',
          'text-optional': true,
          'text-allow-overlap': false
        },
        paint: {
          'text-color': currentDark ? '#E5E7EB' : '#0F172A',
          'text-halo-color': currentDark ? 'rgba(11,11,13,0.88)' : '#FFFFFF',
          'text-halo-width': currentDark ? 1.4 : 1.8
        }
      });
      map.addLayer({
        id: 'pois-layer',
        type: 'symbol',
        source: 'pois-src',
        layout: {
          'icon-image': ['get', 'poiIcon'],
          'icon-anchor': 'center',
          'icon-allow-overlap': true,
          'icon-ignore-placement': false,
          'icon-padding': 1
        }
      });
    }

    if (!map.getSource('selected-place-src')) {
      map.addSource('selected-place-src', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      map.addLayer({
        id: 'selected-place-label',
        type: 'symbol',
        source: 'selected-place-src',
        layout: {
          'text-field': ['get', 'name'],
          'text-font': ['Noto Sans Bold'],
          'text-size': 11.5,
          'text-offset': [0, 0.45],
          'text-anchor': 'top',
          'text-max-width': 12
        },
        paint: {
          'text-color': currentDark ? '#E5E7EB' : '#0F172A',
          'text-halo-color': currentDark ? 'rgba(11,11,13,0.88)' : 'rgba(255,255,255,0.92)',
          'text-halo-width': currentDark ? 1.4 : 2.2
        }
      });
      map.addLayer({
        id: 'selected-place-layer',
        type: 'symbol',
        source: 'selected-place-src',
        layout: {
          'icon-image': ensureSelectedPlacePin(),
          'icon-anchor': 'bottom',
          'icon-allow-overlap': true,
          'icon-ignore-placement': true
        }
      });
    }

    if (!map.getSource('vehicles-cones-src')) {
      map.addSource('vehicles-cones-src', { type: 'geojson', data: { type: 'FeatureCollection', features: [] }, promoteId: 'id', maxzoom: 16, buffer: 32 });
      map.addLayer({
        id: 'vehicles-cones-layer',
        type: 'symbol',
        source: 'vehicles-cones-src',
        layout: {
          'icon-image': ['get', 'cone'],
          'icon-size': ['interpolate', ['linear'], ['zoom'], 8, 0.62, 11, 0.80, 13.5, 1.0],
          'icon-rotate': ['get', 'heading'],
          'icon-rotation-alignment': 'map',
          'icon-pitch-alignment': 'map',
          'icon-allow-overlap': true,
          'icon-ignore-placement': true
        }
      });
    }

    if (!map.getSource('vehicles-src')) {
      map.addSource('vehicles-src', { type: 'geojson', data: { type: 'FeatureCollection', features: [] }, promoteId: 'id', maxzoom: 16, buffer: 32 });
      // 0. Compact dots for densely clustered secondary vehicles at street zoom
      map.addLayer({
        id: 'vehicles-dot-layer',
        type: 'circle',
        source: 'vehicles-src',
        filter: ['==', ['get', 'kind'], 'dot'],
        paint: {
          'circle-color': ['get', 'bg'],
          'circle-radius': 4.0,
          'circle-stroke-width': 1.3,
          'circle-stroke-color': '#FFFFFF'
        }
      });
      // 1. GPU-native circles + SDF labels for urban vehicles (equal visual size to trains & zoom-adaptive)
      map.addLayer({
        id: 'vehicles-urban-circle',
        type: 'circle',
        source: 'vehicles-src',
        filter: ['==', ['get', 'kind'], 'urban'],
        paint: {
          'circle-color': ['get', 'bg'],
          'circle-radius': ['get', 'radius'],
          'circle-stroke-width': ['case', ['==', ['get', 'sel'], 1], 2.4, 1.8],
          'circle-stroke-color': ['case', ['==', ['get', 'sel'], 1], '#1D1D1F', '#FFFFFF']
        }
      });
      map.addLayer({
        id: 'vehicles-urban-label',
        type: 'symbol',
        source: 'vehicles-src',
        filter: ['==', ['get', 'kind'], 'urban'],
        layout: {
          'text-field': ['get', 'label'],
          'text-font': ['Noto Sans Bold'],
          'text-size': ['get', 'textSize'],
          'text-allow-overlap': true,
          'text-ignore-placement': true,
          'symbol-sort-key': ['get', 'sortKey']
        },
        paint: {
          'text-color': ['get', 'fg']
        }
      });
      // 2. Crisp operator logo medallions for trains/FlixBus/etc. (zoom-scaled identically to urban badges)
      map.addLayer({
        id: 'vehicles-op-layer',
        type: 'symbol',
        source: 'vehicles-src',
        filter: ['==', ['get', 'kind'], 'op'],
        layout: {
          'icon-image': ['get', 'icon'],
          'icon-size': ['interpolate', ['linear'], ['zoom'], 8, 0.68, 11, 0.84, 13.5, 1.0],
          'icon-rotation-alignment': 'viewport',
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
          'symbol-sort-key': ['get', 'sortKey']
        }
      });
      // 3. Directional chevrons for aircraft & ships
      map.addLayer({
        id: 'vehicles-dir-layer',
        type: 'symbol',
        source: 'vehicles-src',
        filter: ['==', ['get', 'kind'], 'dir'],
        layout: {
          'icon-image': ['get', 'icon'],
          'icon-size': ['interpolate', ['linear'], ['zoom'], 8, 0.72, 11, 0.86, 13.5, 1.0],
          'icon-rotate': ['get', 'rotate'],
          'icon-rotation-alignment': 'map',
          'icon-pitch-alignment': 'map',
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

  function setBuildings3dVisibility(visible) {
    var vis = visible ? 'visible' : 'none';
    try { if (map.getLayer('building-3d-skyline')) map.setLayoutProperty('building-3d-skyline', 'visibility', vis); } catch (e) {}
    try { if (map.getLayer('building-3d')) map.setLayoutProperty('building-3d', 'visibility', vis); } catch (e) {}
  }

  function setMapStyle(mapStyle) {
    if (!mapReady) { pendingQueue.mapStyle = mapStyle; return; }
    ensureSourcesAndLayers();
    if (map.getLayer('satellite-layer')) {
      map.setLayoutProperty('satellite-layer', 'visibility', mapStyle === 'satellite' ? 'visible' : 'none');
    }
    setBuildings3dVisibility(mapStyle === '3d');
    if (mapStyle === '3d') {
      try { if (map.getLayer('building-3d')) map.setLayerZoomRange('building-3d', 13.2, 24); } catch (e) {}
    }
    if (mapStyle === '3d') {
      map.dragRotate.enable();
      if (Math.abs((map.getPitch() || 0) - 50) > 1) {
        map.easeTo({ pitch: 50, duration: 380 });
      }
    } else {
      map.dragRotate.disable();
      if (Math.abs(map.getPitch() || 0) > 1 || Math.abs(map.getBearing() || 0) > 1) {
        map.easeTo({ pitch: 0, bearing: 0, duration: 340 });
      }
    }
  }

  function setSelectedPlace(place) {
    if (!mapReady) { pendingQueue.selectedPlace = place; return; }
    ensureSourcesAndLayers();
    var src = map.getSource('selected-place-src');
    if (!src) return;
    if (!place || !isFinite(place.lat) || !isFinite(place.lon)) {
      src.setData({ type: 'FeatureCollection', features: [] });
      return;
    }
    src.setData({
      type: 'FeatureCollection',
      features: [{
        type: 'Feature',
        properties: { name: String(place.name || '').slice(0, 42) },
        geometry: { type: 'Point', coordinates: [place.lon, place.lat] }
      }]
    });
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

  var lastPoiDeclutterZoom = -1;
  function declutterPoiList(items, zoom, scoreFn) {
    if (!items || items.length === 0) return [];
    if (zoom >= 15.8) return items;
    // Zoom-adaptive degree cell size (~48-70px spacing at current zoom)
    var cellDeg = zoom >= 14.8 ? 0.0022 : zoom >= 13.8 ? 0.004 : zoom >= 12.6 ? 0.007 : 0.014;
    var maxItems = zoom >= 14.8 ? 70 : zoom >= 13.8 ? 42 : zoom >= 12.6 ? 24 : 14;
    var sorted = items.slice().sort(function(a, b) {
      return scoreFn(b) - scoreFn(a);
    });
    var occupied = {};
    var kept = [];
    for (var i = 0; i < sorted.length && kept.length < maxItems; i++) {
      var it = sorted[i];
      if (typeof it.lat !== 'number' || typeof it.lon !== 'number') continue;
      var gx = Math.floor(it.lon / cellDeg);
      var gy = Math.floor(it.lat / cellDeg);
      var k = gx + ':' + gy;
      if (occupied[k]) continue;
      occupied[k] = 1;
      kept.push(it);
    }
    return kept;
  }

  function setPois(st) {
    if (!mapReady) { pendingQueue.pois = st; return; }
    ensureSourcesAndLayers();
    var zoom = map.getZoom ? (map.getZoom() || 13) : 13;
    lastPoiDeclutterZoom = zoom;
    var pFeatures = [];
    (st.airports || []).forEach(function(a) {
      var code = a.iata || a.icao || 'AIR';
      pFeatures.push({
        type: 'Feature',
        properties: {
          kind: 'airport',
          id: a.icao || a.iata,
          label: code,
          poiIcon: ensurePoiIcon('airport', '#E11D48', code, 'air')
        },
        geometry: { type: 'Point', coordinates: [a.lon, a.lat] }
      });
    });
    var visParkings = declutterPoiList(st.parkings || [], zoom, function(p) {
      return (p.freeSpots != null ? 1000 + Math.min(999, p.freeSpots) : 0) + (p.capacity ? Math.min(500, p.capacity) : 0);
    });
    visParkings.forEach(function(p) {
      var pColor = p.availability === 'full' ? '#DC2626' : p.availability === 'low' ? '#D97706' : '#0284C7';
      var pText = p.freeSpots != null ? 'P ' + Math.max(0, Math.round(p.freeSpots)) : 'P';
      pFeatures.push({
        type: 'Feature',
        properties: {
          kind: 'parking',
          id: p.id,
          label: '',
          poiIcon: ensurePoiIcon('parking', pColor, pText, p.availability || 'ok')
        },
        geometry: { type: 'Point', coordinates: [p.lon, p.lat] }
      });
    });
    var visFuels = declutterPoiList(st.fuelStations || [], zoom, function(f) {
      var hasLogo = resolveFuelLogoKey(String(f.brand || f.operator || '').toLowerCase()) ? 100 : 0;
      var hasPrice = (f.prices && f.prices.length > 0) ? 50 : 0;
      var minP = (f.prices && f.prices[0] && typeof f.prices[0].price === 'number') ? (10 - f.prices[0].price) : 0;
      return hasLogo + hasPrice + minP;
    });
    visFuels.forEach(function(f) {
      var fp = extractFuelPrices(f.prices);
      var bLow = String(f.brand || f.operator || '').toLowerCase();
      var logoKey = resolveFuelLogoKey(bLow);
      var fColor = bLow.indexOf('eni') >= 0 ? '#D97706' : bLow.indexOf('q8') >= 0 ? '#0284C7' : bLow.indexOf('ip') >= 0 ? '#E11D48' : '#EA580C';
      pFeatures.push({
        type: 'Feature',
        properties: {
          kind: 'fuel',
          id: f.id,
          label: '',
          poiIcon: ensureFuelCompositeIcon(logoKey, fColor, fp.gasolio, fp.benzina)
        },
        geometry: { type: 'Point', coordinates: [f.lon, f.lat] }
      });
    });
    (st.micromobility || []).forEach(function(m) {
      pFeatures.push({
        type: 'Feature',
        properties: {
          kind: 'micromobility',
          id: m.id,
          label: (m.operator || '').slice(0, 8),
          poiIcon: ensurePoiIcon('micromobility', '#16A34A', '', m.category || 'sc')
        },
        geometry: { type: 'Point', coordinates: [m.lon, m.lat] }
      });
    });
    (st.webcams || []).forEach(function(w) {
      pFeatures.push({
        type: 'Feature',
        properties: {
          kind: 'webcam',
          id: w.id,
          label: '',
          poiIcon: ensurePoiIcon('webcam', '#0284C7', 'CAM', 'cam')
        },
        geometry: { type: 'Point', coordinates: [w.lon, w.lat] }
      });
    });
    ((st.everyday && st.everyday.items) || []).forEach(function(ev) {
      var cat = ev.category || ev.layer || 'poi';
      var evColor = cat === 'ev' ? '#16A34A' : cat === 'air' ? '#0EA5E9' : cat === 'traffic' ? '#F59E0B' : cat === 'alert' ? '#DC2626' : cat === 'pharmacy' || cat === 'aed' ? '#E11D48' : '#7C3AED';
      var evTxt = cat === 'ev' ? 'EV' : cat === 'air' ? 'AQ' : cat === 'traffic' ? 'TR' : cat === 'alert' ? '!' : cat === 'pharmacy' ? '+' : cat === 'aed' ? 'DAE' : cat === 'locker' ? 'L' : '•';
      pFeatures.push({
        type: 'Feature',
        properties: {
          kind: 'everyday',
          id: ev.id,
          label: '',
          poiIcon: ensurePoiIcon('everyday', evColor, evTxt, cat)
        },
        geometry: { type: 'Point', coordinates: [ev.lon, ev.lat] }
      });
    });
    map.getSource('pois-src').setData({ type: 'FeatureCollection', features: pFeatures });
  }

  function buildVehicleFeature(v, zScale, forceDot) {
    var vType = v.vehicleType || 'bus';
    var isDir = vType === 'aircraft' || vType === 'ship';
    var isOp = !isDir && Boolean(v.operatorKey);
    var kind = forceDot ? 'dot' : (isDir ? 'dir' : isOp ? 'op' : 'urban');
    var labelStr = forceDot ? '' : String(v.label || '•').slice(0, 5);
    var icon = '';
    if (kind === 'dir') {
      icon = ensureDirectionalSprite(vType, v.bg, v.isSelected);
    } else if (kind === 'op') {
      icon = ensureOperatorMedallion(v.operatorKey, v.ringColor, v.bg, v.operatorShort || v.label, v.isSelected);
    }
    var radius = v.isSelected ? 13.5 : Number((11.2 * zScale).toFixed(2));
    var baseTxt = labelStr.length >= 4 ? 7.8 : labelStr.length === 3 ? 8.8 : 10.0;
    var textSize = Number((baseTxt * (v.isSelected ? 1.12 : zScale)).toFixed(2));
    return {
      type: 'Feature',
      id: v.id,
      properties: {
        id: v.id,
        kind: kind,
        bg: v.bg || '#1959EE',
        fg: v.fg || '#FFFFFF',
        label: labelStr,
        sel: v.isSelected ? 1 : 0,
        icon: icon,
        radius: radius,
        textSize: textSize,
        rotate: kind === 'dir' ? Math.round(v.heading || 0) : 0,
        sortKey: v.isSelected ? 0 : v.isPriority ? 10 : forceDot ? 40 : 30
      },
      geometry: { type: 'Point', coordinates: [v.lon, v.lat] }
    };
  }

  function buildConeFeature(v) {
    var vType = v.vehicleType || 'bus';
    var isDir = vType === 'aircraft' || vType === 'ship';
    if (isDir || typeof v.heading !== 'number' || !isFinite(v.heading) || (v.speed != null && v.speed <= 0.25)) {
      return null;
    }
    return {
      type: 'Feature',
      id: v.id,
      properties: {
        id: v.id,
        cone: ensureHeadingCone(v.ringColor || v.bg),
        heading: Math.round(v.heading)
      },
      geometry: { type: 'Point', coordinates: [v.lon, v.lat] }
    };
  }

  function featureSig(f) {
    var p = f.properties;
    var c = f.geometry.coordinates;
    return c[0].toFixed(5) + '|' + c[1].toFixed(5) + '|' + p.kind + '|' + p.bg + '|' + p.label + '|' + p.sel + '|' + p.icon + '|' + (p.radius || 0) + '|' + (p.textSize || 0) + '|' + (p.rotate || 0);
  }

  function coneSig(f) {
    var p = f.properties;
    var c = f.geometry.coordinates;
    return c[0].toFixed(5) + '|' + c[1].toFixed(5) + '|' + p.cone + '|' + p.heading;
  }

  function diffAndPushSource(src, nextById, prevSigs, prevFeaturesById, sigFn, forceReset) {
    if (!src) return {};
    var nextSigs = {};
    var nextIds = Object.keys(nextById);
    if (forceReset || typeof src.updateData !== 'function' || Object.keys(prevSigs).length === 0) {
      var allFeatures = [];
      for (var i = 0; i < nextIds.length; i++) {
        var fAll = nextById[nextIds[i]];
        nextSigs[nextIds[i]] = sigFn(fAll);
        allFeatures.push(fAll);
      }
      src.setData({ type: 'FeatureCollection', features: allFeatures });
      return nextSigs;
    }

    var toRemove = [];
    var toAdd = [];
    var toUpd = [];
    var prevKeys = Object.keys(prevSigs);
    for (var r = 0; r < prevKeys.length; r++) {
      var oldId = prevKeys[r];
      if (!nextById[oldId]) toRemove.push(oldId);
    }
    for (var a = 0; a < nextIds.length; a++) {
      var id = nextIds[a];
      var feat = nextById[id];
      var s = sigFn(feat);
      nextSigs[id] = s;
      if (!prevSigs[id]) {
        toAdd.push(feat);
      } else if (prevSigs[id] !== s) {
        toUpd.push(feat);
      }
    }
    if (toRemove.length === 0 && toAdd.length === 0 && toUpd.length === 0) {
      return nextSigs;
    }
    if (toAdd.length + toRemove.length > Math.max(90, nextIds.length * 0.72)) {
      src.setData({ type: 'FeatureCollection', features: Object.values(nextById) });
      return nextSigs;
    }
    try {
      src.updateData({
        remove: toRemove,
        add: toAdd,
        update: toUpd.map(function(f) {
          return {
            id: f.id,
            newGeometry: f.geometry,
            addOrUpdateProperties: Object.keys(f.properties).map(function(pk) {
              return { key: pk, value: f.properties[pk] };
            })
          };
        })
      });
    } catch (err) {
      src.setData({ type: 'FeatureCollection', features: Object.values(nextById) });
    }
    return nextSigs;
  }

  function applyDeclutteredVehicles(forceFull) {
    if (!mapReady) return;
    ensureSourcesAndLayers();
    var z = map.getZoom();
    if (!isFinite(z)) z = 12.6;
    lastDeclutterZoom = z;
    var zScale = z >= 13.5 ? 1.0 : z <= 8 ? 0.68 : 0.68 + ((z - 8) / 5.5) * 0.32;
    var worldPx = 512 * Math.pow(2, z);
    var minDistPx = z >= 15.2 ? 20 : z >= 13.2 ? 23 : z >= 11.0 ? 25 : 27;
    var minDistSq = minDistPx * minDistPx;
    var dotClearFullSq = 289; // >= 17px away from any full badge center
    var dotMinDistSq = 100;   // >= 10px away from another dot
    var allowDots = z >= 13.2;

    var allList = Object.values(rawVehiclesById);
    allList.sort(function(a, b) {
      var aSel = a.isSelected ? 1 : 0;
      var bSel = b.isSelected ? 1 : 0;
      if (aSel !== bSel) return bSel - aSel;
      var aPri = (a.isPriority || a.operatorKey) ? 1 : 0;
      var bPri = (b.isPriority || b.operatorKey) ? 1 : 0;
      if (aPri !== bPri) return bPri - aPri;
      var aMov = (a.speed || 0) > 0.5 ? 1 : 0;
      var bMov = (b.speed || 0) > 0.5 ? 1 : 0;
      if (aMov !== bMov) return bMov - aMov;
      return hashId(a.id) - hashId(b.id);
    });

    var fullBuckets = {};
    var dotBuckets = {};
    var nextVehiclesById = {};
    var nextConesById = {};

    for (var i = 0; i < allList.length; i++) {
      var v = allList[i];
      if (!isFinite(v.lat) || !isFinite(v.lon)) continue;
      var clampedLat = Math.max(-85, Math.min(85, v.lat));
      var sinLat = Math.sin((clampedLat * Math.PI) / 180);
      var px = ((v.lon + 180) / 360) * worldPx;
      var py = (0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI)) * worldPx;

      var gx = Math.floor(px / minDistPx);
      var gy = Math.floor(py / minDistPx);
      var hitsFull = false;
      var hitsFullClose = false;

      if (!v.isSelected) {
        for (var dx = -1; dx <= 1 && !hitsFull; dx++) {
          for (var dy = -1; dy <= 1 && !hitsFull; dy++) {
            var arr = fullBuckets[(gx + dx) + ':' + (gy + dy)];
            if (!arr) continue;
            for (var n = 0; n < arr.length; n++) {
              var pt = arr[n];
              var ddx = pt.x - px;
              var ddy = pt.y - py;
              var dSq = ddx * ddx + ddy * ddy;
              if (dSq < minDistSq) {
                hitsFull = true;
                if (dSq < dotClearFullSq) hitsFullClose = true;
                break;
              }
            }
          }
        }
      }

      if (!hitsFull || v.isSelected) {
        var bk = gx + ':' + gy;
        if (!fullBuckets[bk]) fullBuckets[bk] = [];
        fullBuckets[bk].push({ x: px, y: py });
        nextVehiclesById[v.id] = buildVehicleFeature(v, zScale, false);
        var cf = buildConeFeature(v);
        if (cf) nextConesById[v.id] = cf;
      } else if (allowDots && !hitsFullClose) {
        var dgx = Math.floor(px / 10);
        var dgy = Math.floor(py / 10);
        var hitsDot = false;
        for (var dx2 = -1; dx2 <= 1 && !hitsDot; dx2++) {
          for (var dy2 = -1; dy2 <= 1 && !hitsDot; dy2++) {
            var dArr = dotBuckets[(dgx + dx2) + ':' + (dgy + dy2)];
            if (!dArr) continue;
            for (var dn = 0; dn < dArr.length; dn++) {
              var dpt = dArr[dn];
              var ddx2 = dpt.x - px;
              var ddy2 = dpt.y - py;
              if (ddx2 * ddx2 + ddy2 * ddy2 < dotMinDistSq) {
                hitsDot = true;
                break;
              }
            }
          }
        }
        if (!hitsDot) {
          var dbk = dgx + ':' + dgy;
          if (!dotBuckets[dbk]) dotBuckets[dbk] = [];
          dotBuckets[dbk].push({ x: px, y: py });
          nextVehiclesById[v.id] = buildVehicleFeature(v, zScale, true);
        }
      }
    }

    var vSrc = map.getSource('vehicles-src');
    var cSrc = map.getSource('vehicles-cones-src');
    renderedVehicleSigs = diffAndPushSource(vSrc, nextVehiclesById, renderedVehicleSigs, vehicleFeaturesById, featureSig, forceFull);
    renderedConeSigs = diffAndPushSource(cSrc, nextConesById, renderedConeSigs, coneFeaturesById, coneSig, forceFull);
    vehicleFeaturesById = nextVehiclesById;
    coneFeaturesById = nextConesById;
  }

  function setVehicles(vehicles) {
    if (!mapReady) { pendingQueue.vehicles = vehicles; return; }
    rawVehiclesById = {};
    var list = vehicles || [];
    for (var i = 0; i < list.length; i++) {
      var v = list[i];
      if (v && v.id) rawVehiclesById[v.id] = v;
    }
    applyDeclutteredVehicles(true);
  }

  function patchVehicles(diff) {
    if (!diff) return;
    if (!mapReady) return;
    if (isMoving) {
      if (!deferredOps) deferredOps = {};
      var dRemove = diff.remove || [];
      for (var ri = 0; ri < dRemove.length; ri++) {
        deferredOps[dRemove[ri]] = { op: 'remove' };
      }
      var dAdds = diff.add || [];
      for (var ai = 0; ai < dAdds.length; ai++) {
        if (dAdds[ai] && dAdds[ai].id) deferredOps[dAdds[ai].id] = { op: 'upsert', data: dAdds[ai] };
      }
      var dUpdates = diff.update || [];
      for (var ui = 0; ui < dUpdates.length; ui++) {
        if (dUpdates[ui] && dUpdates[ui].id) deferredOps[dUpdates[ui].id] = { op: 'upsert', data: dUpdates[ui] };
      }
      return;
    }
    var vRemove = diff.remove || [];
    for (var i = 0; i < vRemove.length; i++) {
      delete rawVehiclesById[vRemove[i]];
    }
    var adds = diff.add || [];
    for (var j = 0; j < adds.length; j++) {
      if (adds[j] && adds[j].id) rawVehiclesById[adds[j].id] = adds[j];
    }
    var updates = diff.update || [];
    for (var k = 0; k < updates.length; k++) {
      if (updates[k] && updates[k].id) rawVehiclesById[updates[k].id] = updates[k];
    }
    applyDeclutteredVehicles(false);
  }

  function flushDeferredOps() {
    if (!deferredOps) return;
    var ops = deferredOps;
    deferredOps = null;
    for (var id in ops) {
      if (!Object.prototype.hasOwnProperty.call(ops, id)) continue;
      var entry = ops[id];
      if (entry.op === 'remove') delete rawVehiclesById[id];
      else if (entry.op === 'upsert' && entry.data) rawVehiclesById[id] = entry.data;
    }
    applyDeclutteredVehicles(false);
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
    try { suppressBaseTransitPois(); } catch (e) {}
    try { ensureSourcesAndLayers(); } catch (e) {}
    try { tuneDarkBaseLayers(); } catch (e) {}
    try { setBuildings3dVisibility(false); } catch (e) {}
    try { if (pendingQueue.darkMode !== null) { var dm = pendingQueue.darkMode; pendingQueue.darkMode = null; setDarkMode(dm); } } catch (e) {}
    try { if (pendingQueue.mapStyle !== null) { setMapStyle(pendingQueue.mapStyle); pendingQueue.mapStyle = null; } } catch (e) {}
    try { if (pendingQueue.polylines !== null) { setPolylines(pendingQueue.polylines); pendingQueue.polylines = null; } } catch (e) {}
    try { if (pendingQueue.stops !== null) { setStops(pendingQueue.stops); pendingQueue.stops = null; } } catch (e) {}
    try { if (pendingQueue.pois !== null) { setPois(pendingQueue.pois); pendingQueue.pois = null; } } catch (e) {}
    try { if (pendingQueue.vehicles !== null) { setVehicles(pendingQueue.vehicles); pendingQueue.vehicles = null; } } catch (e) {}
    try { if (pendingQueue.selectedPlace !== null) { setSelectedPlace(pendingQueue.selectedPlace); pendingQueue.selectedPlace = null; } } catch (e) {}
    try { if (lastState.userLoc) window.__ltUserLoc(lastState.userLoc[0], lastState.userLoc[1]); } catch (e) {}
    try { if (!isSwitchingStyle && lastState.mapTheme) applyMapTheme(lastState.mapTheme); } catch (e) {}
    emitRegion();
    post({ type: 'ready' });
  });

  map.on('movestart', function() {
    isMoving = true;
    if (tapEmptyTimer) { clearTimeout(tapEmptyTimer); tapEmptyTimer = null; }
  });

  map.on('dblclick', function() {
    if (tapEmptyTimer) { clearTimeout(tapEmptyTimer); tapEmptyTimer = null; }
  });

  var auto3dActive = false;
  function syncAuto3dBuildings() {
    if (!map.getLayer('building-3d') && !map.getLayer('building-3d-skyline')) return;
    var pitch = map.getPitch ? map.getPitch() : 0;
    var wants3d = lastState.mapStyle === '3d' || pitch > 15;
    if (wants3d && !auto3dActive) {
      auto3dActive = true;
      setBuildings3dVisibility(true);
    } else if (!wants3d && auto3dActive && pitch <= 10) {
      auto3dActive = false;
      setBuildings3dVisibility(false);
    }
  }
  map.on('pitch', syncAuto3dBuildings);
  map.on('pitchend', syncAuto3dBuildings);

  map.on('moveend', function() {
    isMoving = false;
    emitRegion();
    syncAuto3dBuildings();
    var zNow = map.getZoom() || 0;
    if (deferredOps) {
      flushDeferredOps();
    } else if (Math.abs(zNow - lastDeclutterZoom) >= 0.18) {
      applyDeclutteredVehicles(false);
    }
    if (Math.abs(zNow - lastPoiDeclutterZoom) >= 0.25 && lastState.pois) {
      setPois(lastState.pois);
    }
  });

  map.on('zoomend', function() {
    if (!isMoving) {
      var zNow = map.getZoom() || 0;
      if (Math.abs(zNow - lastDeclutterZoom) >= 0.18) {
        applyDeclutteredVehicles(false);
      }
      if (Math.abs(zNow - lastPoiDeclutterZoom) >= 0.25 && lastState.pois) {
        setPois(lastState.pois);
      }
    }
  });

  map.on('click', function(e) {
    if (tapEmptyTimer) { clearTimeout(tapEmptyTimer); tapEmptyTimer = null; }
    var pt = e.point;
    var box = [[pt.x - 22, pt.y - 22], [pt.x + 22, pt.y + 22]];

    var vehicleLayers = [];
    if (map.getLayer('vehicles-op-layer')) vehicleLayers.push('vehicles-op-layer');
    if (map.getLayer('vehicles-dir-layer')) vehicleLayers.push('vehicles-dir-layer');
    if (map.getLayer('vehicles-urban-circle')) vehicleLayers.push('vehicles-urban-circle');
    if (map.getLayer('vehicles-urban-label')) vehicleLayers.push('vehicles-urban-label');
    if (map.getLayer('vehicles-dot-layer')) vehicleLayers.push('vehicles-dot-layer');
    var vHits = vehicleLayers.length > 0 ? map.queryRenderedFeatures(box, { layers: vehicleLayers }) : [];
    if (vHits.length > 0) {
      post({ type: 'tapVehicle', id: vHits[0].properties.id });
      return;
    }

    var stopLayers = [];
    if (map.getLayer('stops-layer')) stopLayers.push('stops-layer');
    if (map.getLayer('stops-rail-labels-layer')) stopLayers.push('stops-rail-labels-layer');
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

    var poiLayers = [];
    if (map.getLayer('pois-layer')) poiLayers.push('pois-layer');
    if (map.getLayer('pois-label')) poiLayers.push('pois-label');
    var pHits = poiLayers.length > 0 ? map.queryRenderedFeatures(box, { layers: poiLayers }) : [];
    if (pHits.length > 0) {
      post({ type: 'tapPoi', kind: pHits[0].properties.kind, id: pHits[0].properties.id });
      return;
    }

    var lat = e.lngLat.lat;
    var lon = e.lngLat.lng;
    tapEmptyTimer = setTimeout(function() {
      tapEmptyTimer = null;
      post({ type: 'tapEmpty', lat: lat, lon: lon });
    }, 240);
  });

  var lastState = { mapStyle: 'normal', polylines: null, stops: null, pois: null, vehicles: null, selectedPlace: null, userLoc: null, mapTheme: null };

  function parseRgb(str) {
    if (!str || typeof str !== 'string') return null;
    var s = str.trim();
    if (s.charAt(0) === '#') {
      var h = s.slice(1);
      if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
      if (h.length === 6) {
        var n = parseInt(h, 16);
        if (!isNaN(n)) return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 1];
      }
      return null;
    }
    var m = s.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i);
    if (!m) return null;
    return [
      Math.max(0, Math.min(255, Number(m[1]))),
      Math.max(0, Math.min(255, Number(m[2]))),
      Math.max(0, Math.min(255, Number(m[3]))),
      m[4] !== undefined ? Math.max(0, Math.min(1, Number(m[4]))) : 1
    ];
  }

  function toOpaqueRgb(color, bgHex) {
    var fg = parseRgb(color);
    var bg = parseRgb(bgHex) || (currentDark ? [11, 11, 13, 1] : [242, 242, 247, 1]);
    if (!fg) return 'rgb(' + Math.round(bg[0]) + ', ' + Math.round(bg[1]) + ', ' + Math.round(bg[2]) + ')';
    var a = fg[3];
    if (a >= 0.99) {
      return 'rgb(' + Math.round(fg[0]) + ', ' + Math.round(fg[1]) + ', ' + Math.round(fg[2]) + ')';
    }
    var r = Math.round(fg[0] * a + bg[0] * (1 - a));
    var g = Math.round(fg[1] * a + bg[1] * (1 - a));
    var b = Math.round(fg[2] * a + bg[2] * (1 - a));
    return 'rgb(' + r + ', ' + g + ', ' + b + ')';
  }

  function tuneDarkBaseLayers() {
    if (!mapReady || !currentDark || !map.getStyle()) return;
    try {
      var layers = map.getStyle().layers || [];
      for (var i = 0; i < layers.length; i++) {
        var l = layers[i];
        var id = (l.id || '').toLowerCase();
        var sl = (l['source-layer'] || '').toLowerCase();
        if (l.type === 'fill' && (sl === 'building' || id.indexOf('building') >= 0)) {
          map.setPaintProperty(l.id, 'fill-color', '#1D2028');
          map.setPaintProperty(l.id, 'fill-outline-color', '#2B303C');
        } else if (l.type === 'fill-extrusion' && (sl === 'building' || id.indexOf('building') >= 0)) {
          map.setPaintProperty(l.id, 'fill-extrusion-color', '#2E3440');
        }
      }
    } catch (e) {}
  }

  function setDarkMode(isDark) {
    var next = Boolean(isDark);
    if (!mapReady) {
      pendingQueue.darkMode = next;
      return;
    }
    if (next === currentDark) return;
    currentDark = next;
    styleLoadGen += 1;
    var gen = styleLoadGen;
    isSwitchingStyle = true;
    layersReady = false;
    origPaintCache = {};
    var bg = next ? '#0B0B0D' : '#f8fafc';
    try {
      document.documentElement.style.background = bg;
      document.body.style.background = bg;
      var el = document.getElementById('map');
      if (el) el.style.background = bg;
    } catch (e) {}
    badgeCache = {};
    badgeImgLoading = {};
    coneCache = {};
    stopIconCache = {};
    poiIconCache = {};
    fuelCompositeOrder = [];
    renderedVehicleSigs = {};
    renderedConeSigs = {};
    map.once('style.load', function() {
      if (gen !== styleLoadGen) return;
      isSwitchingStyle = false;
      try { suppressBaseTransitPois(); } catch (e) {}
      try { ensureSourcesAndLayers(); } catch (e) {}
      try { tuneDarkBaseLayers(); } catch (e) {}
      try { setBuildings3dVisibility(lastState.mapStyle === '3d'); } catch (e) {}
      try { setMapStyle(lastState.mapStyle); } catch (e) {}
      try { if (lastState.polylines !== null) setPolylines(lastState.polylines); } catch (e) {}
      try { if (lastState.stops !== null) setStops(lastState.stops); } catch (e) {}
      try { if (lastState.pois !== null) setPois(lastState.pois); } catch (e) {}
      try { if (lastState.vehicles !== null) setVehicles(lastState.vehicles); } catch (e) {}
      try { if (lastState.selectedPlace !== null) setSelectedPlace(lastState.selectedPlace); } catch (e) {}
      try { if (lastState.userLoc) window.__ltUserLoc(lastState.userLoc[0], lastState.userLoc[1]); } catch (e) {}
      origPaintCache = {};
      try { if (lastState.mapTheme) applyMapTheme(lastState.mapTheme); } catch (e) {}
    });
    map.setStyle(next ? STYLE_DARK : STYLE_LIGHT);
  }

  var origPaintCache = {};
  function saveAndSetPaint(layerId, prop, value) {
    try {
      if (!map.getLayer(layerId)) return;
      var k = layerId + '|' + prop;
      if (!(k in origPaintCache)) {
        origPaintCache[k] = map.getPaintProperty(layerId, prop);
      }
      map.setPaintProperty(layerId, prop, value);
    } catch (e) {}
  }
  function restoreAllPaint() {
    Object.keys(origPaintCache).forEach(function(k) {
      var parts = k.split('|');
      try {
        if (map.getLayer(parts[0])) {
          var prev = origPaintCache[k];
          map.setPaintProperty(parts[0], parts[1], prev === undefined ? null : prev);
        }
      } catch (e) {}
    });
    origPaintCache = {};
    try { tuneDarkBaseLayers(); } catch (e) {}
  }
  function applyMapTheme(theme) {
    if (!mapReady || isSwitchingStyle || !layersReady || !map.getStyle()) return;
    if (!theme) {
      restoreAllPaint();
      return;
    }
    var bgOpaque = toOpaqueRgb(theme.bg, currentDark ? '#0B0B0D' : '#F2F2F7');
    var waterColor = toOpaqueRgb(theme.water || theme.accentSoft, bgOpaque);
    var parkColor = toOpaqueRgb(theme.park || theme.well, bgOpaque);
    var buildingColor = toOpaqueRgb(theme.building || (currentDark ? '#20242C' : '#E3E6EC'), bgOpaque);
    var building3dColor = toOpaqueRgb(theme.building3d || (currentDark ? '#2E3440' : '#D5DAE3'), bgOpaque);
    var buildingOutlineColor = toOpaqueRgb(theme.buildingOutline || (currentDark ? '#2E3440' : '#C9CFD9'), bgOpaque);
    var layers = map.getStyle().layers || [];
    for (var i = 0; i < layers.length; i++) {
      var l = layers[i];
      var id = (l.id || '').toLowerCase();
      var sl = (l['source-layer'] || '').toLowerCase();
      if (l.type === 'background') {
        saveAndSetPaint(l.id, 'background-color', bgOpaque);
      } else if (l.type === 'fill' && (sl === 'water' || id.indexOf('water') >= 0)) {
        saveAndSetPaint(l.id, 'fill-color', waterColor);
      } else if (l.type === 'fill' && (sl === 'park' || sl === 'landcover' || id.indexOf('park') >= 0 || id.indexOf('grass') >= 0 || id.indexOf('wood') >= 0 || id.indexOf('green') >= 0)) {
        saveAndSetPaint(l.id, 'fill-color', parkColor);
      } else if (l.type === 'fill' && (sl === 'building' || id.indexOf('building') >= 0)) {
        saveAndSetPaint(l.id, 'fill-color', buildingColor);
        saveAndSetPaint(l.id, 'fill-outline-color', buildingOutlineColor);
      } else if (l.type === 'fill-extrusion' && (sl === 'building' || id.indexOf('building') >= 0)) {
        saveAndSetPaint(l.id, 'fill-extrusion-color', building3dColor);
      }
    }
  }

  window.__ltSetDarkMode = setDarkMode;
  window.__ltSetMapTheme = function(t) { lastState.mapTheme = t; applyMapTheme(t); };
  window.__ltSetMapStyle = function(s) { lastState.mapStyle = s; setMapStyle(s); };
  window.__ltSetPolylines = function(p) { lastState.polylines = p; setPolylines(p); };
  window.__ltSetStops = function(s) { lastState.stops = s; setStops(s); };
  window.__ltSetPois = function(p) { lastState.pois = p; setPois(p); };
  window.__ltSetVehicles = function(v) { lastState.vehicles = v; setVehicles(v); };
  window.__ltPatchVehicles = function(delta) {
    patchVehicles(delta);
    try {
      var list = [];
      for (var k in rawVehiclesById) {
        if (Object.prototype.hasOwnProperty.call(rawVehiclesById, k)) list.push(rawVehiclesById[k]);
      }
      lastState.vehicles = list;
    } catch (e) {}
  };
  window.__ltSetSelectedPlace = function(p) { lastState.selectedPlace = p; setSelectedPlace(p); };
  window.__ltFlyTo = function(lat, lon, zoom) {
    map.flyTo({ center: [lon, lat], zoom: zoom || map.getZoom(), duration: 420 });
  };
  window.__ltFitBounds = function(minLat, minLon, maxLat, maxLon, pad) {
    var hasPad = typeof pad === 'number' && isFinite(pad);
    map.fitBounds([[minLon, minLat], [maxLon, maxLat]], {
      padding: hasPad ? pad : { top: 100, right: 36, bottom: 290, left: 36 },
      maxZoom: 15.5,
      duration: 450
    });
  };
  window.__ltUserLoc = function(lat, lon) {
    lastState.userLoc = [lat, lon];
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
      darkMode = false,
      mapTheme = null,
      vehicles,
      stops,
      airports,
      parkings,
      fuelStations,
      micromobility,
      webcams,
      everyday,
      polylines,
      selectedPlace,
      onRegionChange,
      onSelectVehicle,
      onSelectStop,
      onSelectPoi,
      onTapEmpty,
      onMapReady,
    },
    ref,
  ) {
    const webViewRef = useRef<WebView | null>(null);
    const readyRef = useRef(false);
    const [webViewKey, setWebViewKey] = useState(0);
    const prevVehiclesRef = useRef<Map<string, { sig: string; pin: MapVehiclePinData }>>(new Map());
    const vehicleSig = (v: MapVehiclePinData) => {
      const lat = Number.isFinite(v.lat) ? v.lat.toFixed(5) : '0';
      const lon = Number.isFinite(v.lon) ? v.lon.toFixed(5) : '0';
      const spd = Number.isFinite(v.speed) ? Math.round((v.speed ?? 0) * 10) : 0;
      return `${lat}|${lon}|${Math.round(v.heading ?? 0)}|${spd}|${v.bg}|${v.fg}|${v.label}|${v.isSelected ? 1 : 0}|${v.isPriority ? 1 : 0}|${v.vehicleType || ''}|${v.operatorKey || ''}|${v.operatorShort || ''}|${v.ringColor || ''}`;
    };

    const html = useMemo(
      () => buildMapLibreHtml(initialCenter.lat, initialCenter.lon, initialZoom, darkMode),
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

    const pushAll = useCallback(() => {
      if (!webViewRef.current) return;
      const validVehicles = vehicles.filter((v) => Number.isFinite(v.lat) && Number.isFinite(v.lon));
      const nextMap = new Map<string, { sig: string; pin: MapVehiclePinData }>();
      for (const v of validVehicles) {
        nextMap.set(v.id, { sig: vehicleSig(v), pin: v });
      }
      prevVehiclesRef.current = nextMap;
      webViewRef.current.injectJavaScript(
        `window.__ltSetDarkMode && window.__ltSetDarkMode(${JSON.stringify(Boolean(darkMode))});` +
          `window.__ltSetMapStyle && window.__ltSetMapStyle(${JSON.stringify(mapStyle)});` +
          `window.__ltSetMapTheme && window.__ltSetMapTheme(${JSON.stringify(mapTheme ?? null)});` +
          `window.__ltSetPolylines && window.__ltSetPolylines(${JSON.stringify(polylines)});` +
          `window.__ltSetStops && window.__ltSetStops(${JSON.stringify(stops)});` +
          `window.__ltSetPois && window.__ltSetPois(${JSON.stringify(poisPayload)});` +
          `window.__ltSetVehicles && window.__ltSetVehicles(${JSON.stringify(validVehicles)});` +
          `window.__ltSetSelectedPlace && window.__ltSetSelectedPlace(${JSON.stringify(selectedPlace ?? null)});true;`,
      );
    }, [darkMode, mapStyle, mapTheme, poisPayload, polylines, selectedPlace, stops, vehicles]);

    // Independent granular effects: changing vehicles never re-serializes stops/POIs/polylines!
    useEffect(() => {
      if (!readyRef.current || !webViewRef.current) return;
      webViewRef.current.injectJavaScript(
        `window.__ltSetDarkMode && window.__ltSetDarkMode(${JSON.stringify(Boolean(darkMode))});true;`,
      );
    }, [darkMode]);

    useEffect(() => {
      if (!readyRef.current || !webViewRef.current) return;
      webViewRef.current.injectJavaScript(
        `window.__ltSetMapTheme && window.__ltSetMapTheme(${JSON.stringify(mapTheme ?? null)});true;`,
      );
    }, [mapTheme]);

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
      const prevMap = prevVehiclesRef.current;
      const nextMap = new Map<string, { sig: string; pin: MapVehiclePinData }>();
      const add: MapVehiclePinData[] = [];
      const update: MapVehiclePinData[] = [];
      const remove: string[] = [];

      const validVehicles = vehicles.filter((v) => Number.isFinite(v.lat) && Number.isFinite(v.lon));
      for (const v of validVehicles) {
        const sig = vehicleSig(v);
        nextMap.set(v.id, { sig, pin: v });
        const prev = prevMap.get(v.id);
        if (!prev) add.push(v);
        else if (prev.sig !== sig) update.push(v);
      }
      for (const oldId of prevMap.keys()) {
        if (!nextMap.has(oldId)) remove.push(oldId);
      }
      prevVehiclesRef.current = nextMap;

      if (add.length === 0 && update.length === 0 && remove.length === 0) return;

      // Full reset only when initial populate or massive turnover
      if (prevMap.size === 0 || add.length + remove.length > Math.max(80, validVehicles.length * 0.7)) {
        webViewRef.current.injectJavaScript(
          `window.__ltSetVehicles && window.__ltSetVehicles(${JSON.stringify(validVehicles)});true;`,
        );
      } else {
        webViewRef.current.injectJavaScript(
          `window.__ltPatchVehicles && window.__ltPatchVehicles(${JSON.stringify({ add, update, remove })});true;`,
        );
      }
    }, [vehicles]);

    useEffect(() => {
      if (!readyRef.current || !webViewRef.current) return;
      webViewRef.current.injectJavaScript(
        `window.__ltSetSelectedPlace && window.__ltSetSelectedPlace(${JSON.stringify(selectedPlace ?? null)});true;`,
      );
    }, [selectedPlace]);

    useImperativeHandle(
      ref,
      () => ({
        flyTo: (lat: number, lon: number, zoom?: number) => {
          if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
          const safeZoom = typeof zoom === 'number' && Number.isFinite(zoom) ? zoom : 'undefined';
          webViewRef.current?.injectJavaScript(
            `window.__ltFlyTo && window.__ltFlyTo(${lat},${lon},${safeZoom});true;`,
          );
        },
        fitBounds: (
          minLat: number,
          minLon: number,
          maxLat: number,
          maxLon: number,
          padding?: number,
        ) => {
          if (
            !Number.isFinite(minLat) ||
            !Number.isFinite(minLon) ||
            !Number.isFinite(maxLat) ||
            !Number.isFinite(maxLon)
          ) {
            return;
          }
          const safePad = typeof padding === 'number' && Number.isFinite(padding) ? padding : 'undefined';
          webViewRef.current?.injectJavaScript(
            `window.__ltFitBounds && window.__ltFitBounds(${minLat},${minLon},${maxLat},${maxLon},${safePad});true;`,
          );
        },
        setUserLocation: (lat: number, lon: number) => {
          if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
          webViewRef.current?.injectJavaScript(
            `window.__ltUserLoc && window.__ltUserLoc(${lat},${lon});true;`,
          );
        },
      }),
      [],
    );

    const pushAllRef = useRef(pushAll);
    pushAllRef.current = pushAll;
    const onMapReadyRef = useRef(onMapReady);
    onMapReadyRef.current = onMapReady;

    const handleMessage = useCallback((event: WebViewMessageEvent) => {
      try {
        const msg = JSON.parse(event.nativeEvent.data) as
          | { type: 'ready' }
          | ({ type: 'regionChange' } & MapLibreRegionEvent)
          | { type: 'tapVehicle'; id: string }
          | { type: 'tapStop'; stop: StopSelection }
          | { type: 'tapPoi'; kind: string; id: string }
          | { type: 'tapEmpty'; lat?: number; lon?: number };

        if (msg.type === 'ready') {
          readyRef.current = true;
          pushAllRef.current();
          onMapReadyRef.current?.();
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
          onTapEmpty(
            typeof msg.lat === 'number' && typeof msg.lon === 'number'
              ? { lat: msg.lat, lon: msg.lon }
              : undefined,
          );
        }
      } catch {
        // Ignore malformed bridge messages
      }
    }, [onRegionChange, onSelectPoi, onSelectStop, onSelectVehicle, onTapEmpty]);

    const handleWebViewCrash = useCallback(() => {
      readyRef.current = false;
      setWebViewKey((k) => k + 1);
    }, []);

    return (
      <View style={StyleSheet.absoluteFill}>
        <MapWebView
          key={webViewKey}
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
          onContentProcessDidTerminate={handleWebViewCrash}
          onRenderProcessGone={handleWebViewCrash}
        />
      </View>
    );
  }),
);
