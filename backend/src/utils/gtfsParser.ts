export interface GtfsRouteMeta {
  shortName: string;
  longName: string;
}

export interface GtfsStopMeta {
  name: string;
  code?: string;
  desc?: string;
  lat: number;
  lon: number;
}

export interface GtfsTripMeta {
  routeId: string;
  headsign: string;
  shapeId: string;
  directionId: number;
}

export interface CompactGtfsIndex {
  routes: Map<string, GtfsRouteMeta>;
  stops: Map<string, GtfsStopMeta>;
  trips: Map<string, GtfsTripMeta>;
  /** Fallback lookup by `${routeId}:${directionId}` or `${routeId}` when live tripId is unscheduled */
  routeFallbackTrips: Map<string, GtfsTripMeta>;
  /** Compact interleaved [lat0, lon0, lat1, lon1, ...] polyline coordinates */
  shapes: Map<string, Float32Array>;
  createdAt: number;
}

export function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < line.length && line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      fields.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  fields.push(current);
  return fields;
}

export function forEachCsvRow(
  csvText: string | undefined,
  onRow: (headers: Map<string, number>, row: string[]) => void,
): void {
  if (!csvText) return;
  const cleaned = csvText.charCodeAt(0) === 0xfeff ? csvText.slice(1) : csvText;

  let lineStart = 0;
  let headerMap: Map<string, number> | null = null;

  for (let i = 0; i <= cleaned.length; i++) {
    if (i === cleaned.length || cleaned[i] === '\n') {
      let lineEnd = i;
      if (lineEnd > lineStart && cleaned[lineEnd - 1] === '\r') {
        lineEnd--;
      }
      if (lineEnd > lineStart) {
        const line = cleaned.slice(lineStart, lineEnd);
        const cols = parseCsvLine(line);
        if (!headerMap) {
          headerMap = new Map<string, number>();
          cols.forEach((h, idx) => headerMap!.set(h.trim(), idx));
        } else {
          onRow(headerMap, cols);
        }
      }
      lineStart = i + 1;
    }
  }
}

function getCol(headers: Map<string, number>, row: string[], name: string): string {
  const idx = headers.get(name);
  return idx !== undefined && idx < row.length ? row[idx].trim() : '';
}

export function buildCompactGtfsIndex(files: Map<string, string>): CompactGtfsIndex {
  const routes = new Map<string, GtfsRouteMeta>();
  const stops = new Map<string, GtfsStopMeta>();
  const trips = new Map<string, GtfsTripMeta>();
  const routeFallbackTrips = new Map<string, GtfsTripMeta>();

  forEachCsvRow(files.get('routes.txt'), (h, row) => {
    const id = getCol(h, row, 'route_id');
    if (!id) return;
    routes.set(id, {
      shortName: getCol(h, row, 'route_short_name'),
      longName: getCol(h, row, 'route_long_name'),
    });
  });

  forEachCsvRow(files.get('stops.txt'), (h, row) => {
    const id = getCol(h, row, 'stop_id');
    const lat = Number(getCol(h, row, 'stop_lat'));
    const lon = Number(getCol(h, row, 'stop_lon'));
    if (!id || !Number.isFinite(lat) || !Number.isFinite(lon)) return;
    const code = getCol(h, row, 'stop_code') || undefined;
    const desc = getCol(h, row, 'stop_desc') || undefined;
    stops.set(id, {
      name: getCol(h, row, 'stop_name') || id,
      code,
      desc,
      lat,
      lon,
    });
  });

  forEachCsvRow(files.get('trips.txt'), (h, row) => {
    const tripId = getCol(h, row, 'trip_id');
    const routeId = getCol(h, row, 'route_id');
    if (!tripId || !routeId) return;

    const meta: GtfsTripMeta = {
      routeId,
      headsign: getCol(h, row, 'trip_headsign'),
      shapeId: getCol(h, row, 'shape_id'),
      directionId: Number(getCol(h, row, 'direction_id') || 0),
    };
    trips.set(tripId, meta);

    const dirKey = `${routeId}:${meta.directionId}`;
    if (!routeFallbackTrips.has(dirKey) || (!routeFallbackTrips.get(dirKey)!.shapeId && meta.shapeId)) {
      routeFallbackTrips.set(dirKey, meta);
    }
    if (!routeFallbackTrips.has(routeId) || (!routeFallbackTrips.get(routeId)!.shapeId && meta.shapeId)) {
      routeFallbackTrips.set(routeId, meta);
    }

    const rMeta = routes.get(routeId);
    const shortUpper = rMeta?.shortName?.trim().toUpperCase();
    if (shortUpper) {
      const sDirKey = `sn:${shortUpper}:${meta.directionId}`;
      if (!routeFallbackTrips.has(sDirKey) || (!routeFallbackTrips.get(sDirKey)!.shapeId && meta.shapeId)) {
        routeFallbackTrips.set(sDirKey, meta);
      }
      const sKey = `sn:${shortUpper}`;
      if (!routeFallbackTrips.has(sKey) || (!routeFallbackTrips.get(sKey)!.shapeId && meta.shapeId)) {
        routeFallbackTrips.set(sKey, meta);
      }
    }
  });

  // Parse shapes.txt into sorted, gently simplified Float32Array polylines
  const rawShapes = new Map<string, Array<{ seq: number; lat: number; lon: number }>>();
  forEachCsvRow(files.get('shapes.txt'), (h, row) => {
    const shapeId = getCol(h, row, 'shape_id');
    if (!shapeId) return;
    const lat = Number(getCol(h, row, 'shape_pt_lat'));
    const lon = Number(getCol(h, row, 'shape_pt_lon'));
    const seq = Number(getCol(h, row, 'shape_pt_sequence') || 0);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;

    let arr = rawShapes.get(shapeId);
    if (!arr) {
      arr = [];
      rawShapes.set(shapeId, arr);
    }
    arr.push({ seq, lat, lon });
  });

  const shapes = new Map<string, Float32Array>();
  for (const [shapeId, pts] of rawShapes) {
    pts.sort((a, b) => a.seq - b.seq);
    // Cap at max 450 vertices per shape to keep RAM and network payloads feather-light
    const maxPts = 450;
    const sampled =
      pts.length <= maxPts
        ? pts
        : Array.from({ length: maxPts }, (_, i) =>
            i === maxPts - 1 ? pts[pts.length - 1] : pts[Math.floor((i * pts.length) / maxPts)],
          );

    const flat = new Float32Array(sampled.length * 2);
    for (let i = 0; i < sampled.length; i++) {
      flat[i * 2] = sampled[i].lat;
      flat[i * 2 + 1] = sampled[i].lon;
    }
    shapes.set(shapeId, flat);
  }
  rawShapes.clear();

  return {
    routes,
    stops,
    trips,
    routeFallbackTrips,
    shapes,
    createdAt: Date.now(),
  };
}
