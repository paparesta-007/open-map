import type { VehicleType } from '../types.js';

export interface TransitFeedConfig {
  id: string;
  operator: string;
  city: string;
  url: string;
  fallbackUrl?: string;
  staticGtfsUrl?: string;
  tripUpdatesUrl?: string;
  headers?: Record<string, string>;
  defaultType: VehicleType;
  classify?: (rawRouteId: string, rawLabel: string) => {
    type: VehicleType;
    cleanRoute?: string;
    callsign: string;
  };
}

const BUSONE_HEADERS: Record<string, string> = {
  'X-BusOne-Client': 'GlobalTransit3D/1.0',
  'X-BusOne-Use': 'non-commercial',
};

const GTT_TRAM_ROUTES = new Set([
  '3',
  '4',
  '7',
  '9',
  '10',
  '13',
  '15',
  '16CD',
  '16CS',
]);

const ROMA_TRAM_ROUTES = new Set(['2', '3', '3L', '5', '8', '14', '19']);
const ROMA_METRO_ROUTES = new Set(['MEA', 'MEB', 'MEB1', 'MEC', 'A', 'B', 'B1', 'C']);

export const DEFAULT_TRANSIT_FEEDS: TransitFeedConfig[] = [
  {
    id: 'torino-gtt',
    operator: 'GTT Torino',
    city: 'Torino',
    url: 'https://percorsieorari.gtt.to.it/das_gtfsrt/vehicle_position.aspx',
    fallbackUrl: 'https://proxy.busone.app/gtt/gtfs-rt/vehicle-positions.pb',
    staticGtfsUrl: 'https://proxy.busone.app/gtt/gtfs.zip',
    tripUpdatesUrl: 'https://proxy.busone.app/gtt/gtfs-rt/trip-updates.pb',
    headers: BUSONE_HEADERS,
    defaultType: 'bus',
    classify: (rawRoute, rawLabel) => {
      const cleanRoute = rawRoute.replace(/U$/i, '').trim();
      const upper = cleanRoute.toUpperCase();
      if (upper === 'METRO' || upper === 'M1') {
        return {
          type: 'metro',
          cleanRoute: 'M1',
          callsign: `Metro M1${rawLabel ? ` · ${rawLabel}` : ''}`,
        };
      }
      if (GTT_TRAM_ROUTES.has(upper)) {
        return {
          type: 'tram',
          cleanRoute,
          callsign: `Tram ${cleanRoute}${rawLabel ? ` · ${rawLabel}` : ''}`,
        };
      }
      return {
        type: 'bus',
        cleanRoute: cleanRoute || undefined,
        callsign: cleanRoute ? `Linea ${cleanRoute}` : rawLabel || 'Bus GTT',
      };
    },
  },
  {
    id: 'roma-atac',
    operator: 'ATAC / Roma Mobilita',
    city: 'Roma',
    url: 'https://romamobilita.it/sites/default/files/rome_rtgtfs_vehicle_positions_feed.pb',
    staticGtfsUrl: 'https://romamobilita.it/sites/default/files/rome_static_gtfs.zip',
    tripUpdatesUrl: 'https://romamobilita.it/sites/default/files/rome_rtgtfs_trip_updates_feed.pb',
    defaultType: 'bus',
    classify: (rawRoute, rawLabel) => {
      const upper = rawRoute.trim().toUpperCase();
      if (ROMA_METRO_ROUTES.has(upper)) {
        const line = upper.replace(/^ME/, '');
        return {
          type: 'metro',
          cleanRoute: line,
          callsign: `Metro ${line}${rawLabel ? ` · ${rawLabel}` : ''}`,
        };
      }
      if (ROMA_TRAM_ROUTES.has(upper)) {
        return {
          type: 'tram',
          cleanRoute: upper,
          callsign: `Tram ${upper}${rawLabel ? ` · ${rawLabel}` : ''}`,
        };
      }
      return {
        type: 'bus',
        cleanRoute: upper || undefined,
        callsign: upper ? `Linea ${upper}` : rawLabel || 'Bus Roma',
      };
    },
  },
  {
    id: 'milano-autoguidovie',
    operator: 'Autoguidovie (Area Milano)',
    city: 'Milano / Lombardia',
    url: 'https://proxy.busone.app/autoguidovie/gtfs-rt/vehicle-positions.pb',
    staticGtfsUrl: 'https://proxy.busone.app/autoguidovie/gtfs.zip',
    tripUpdatesUrl: 'https://proxy.busone.app/autoguidovie/gtfs-rt/trip-updates.pb',
    headers: BUSONE_HEADERS,
    defaultType: 'bus',
    classify: (rawRoute, rawLabel) => {
      const clean = rawRoute.trim().toUpperCase();
      return {
        type: 'bus',
        cleanRoute: clean || undefined,
        callsign: clean ? `Bus ${clean}` : rawLabel || 'Autoguidovie',
      };
    },
  },
  {
    id: 'italia-trenitalia',
    operator: 'Trenitalia',
    city: 'Rete Nazionale',
    url: 'https://proxy.busone.app/trenitalia/gtfs-rt/vehicle-positions.pb',
    staticGtfsUrl: 'https://proxy.busone.app/trenitalia/gtfs.zip',
    tripUpdatesUrl: 'https://proxy.busone.app/trenitalia/gtfs-rt/trip-updates.pb',
    headers: BUSONE_HEADERS,
    defaultType: 'train',
    classify: (_rawRoute, rawLabel) => {
      const cleanLabel = rawLabel.trim() || 'Treno';
      return {
        type: 'train',
        cleanRoute: cleanLabel.split(' ')[0],
        callsign: cleanLabel,
      };
    },
  },
  {
    id: 'italia-italo',
    operator: 'Italo AV',
    city: 'Alta Velocita',
    url: 'https://proxy.busone.app/italo/gtfs-rt/vehicle-positions.pb',
    staticGtfsUrl: 'https://proxy.busone.app/italo/gtfs.zip',
    tripUpdatesUrl: 'https://proxy.busone.app/italo/gtfs-rt/trip-updates.pb',
    headers: BUSONE_HEADERS,
    defaultType: 'train',
    classify: (_rawRoute, rawLabel) => ({
      type: 'train',
      cleanRoute: 'AV',
      callsign: rawLabel.trim() || 'Italo AV',
    }),
  },
  {
    id: 'napoli-anm',
    operator: 'ANM Napoli',
    city: 'Napoli',
    url: 'https://proxy.busone.app/anm/gtfs-rt/vehicle-positions.pb',
    staticGtfsUrl: 'https://proxy.busone.app/anm/gtfs.zip',
    tripUpdatesUrl: 'https://proxy.busone.app/anm/gtfs-rt/trip-updates.pb',
    headers: BUSONE_HEADERS,
    defaultType: 'bus',
    classify: (rawRoute, rawLabel) => {
      const upper = rawRoute.trim().toUpperCase();
      const isTram =
        upper === '1' ||
        upper === '2' ||
        upper === '4' ||
        upper === '412' ||
        upper === '421' ||
        upper === '422';
      return {
        type: isTram ? 'tram' : 'bus',
        cleanRoute: upper || undefined,
        callsign: upper ? `${isTram ? 'Tram' : 'Linea'} ${upper}` : rawLabel || 'ANM Napoli',
      };
    },
  },
  {
    id: 'bologna-tper',
    operator: 'TPER Bologna',
    city: 'Bologna',
    url: 'https://proxy.busone.app/tper/gtfs-rt/vehicle-positions.pb',
    staticGtfsUrl: 'https://proxy.busone.app/tper/gtfs.zip',
    tripUpdatesUrl: 'https://proxy.busone.app/tper/gtfs-rt/trip-updates.pb',
    headers: BUSONE_HEADERS,
    defaultType: 'bus',
    classify: (rawRoute, rawLabel) => {
      const clean = rawRoute.replace(/^r/i, '').trim().toUpperCase();
      return {
        type: 'bus',
        cleanRoute: clean || undefined,
        callsign: clean ? `Linea ${clean}` : rawLabel || 'TPER Bologna',
      };
    },
  },
  {
    id: 'firenze-toscana',
    operator: 'Autolinee Toscane',
    city: 'Firenze / Toscana',
    url: 'https://proxy.busone.app/toscana/gtfs-rt/vehicle-positions.pb',
    staticGtfsUrl: 'https://proxy.busone.app/toscana/gtfs.zip',
    tripUpdatesUrl: 'https://proxy.busone.app/toscana/gtfs-rt/trip-updates.pb',
    headers: BUSONE_HEADERS,
    defaultType: 'bus',
    classify: (rawRoute, rawLabel) => {
      const upper = rawRoute.trim().toUpperCase();
      if (upper === 'T1' || upper === 'T2') {
        return {
          type: 'tram',
          cleanRoute: upper,
          callsign: `Tramvia ${upper}`,
        };
      }
      return {
        type: 'bus',
        cleanRoute: upper || undefined,
        callsign: upper ? `Linea ${upper}` : rawLabel || 'Bus Toscana',
      };
    },
  },
  {
    id: 'venezia-actv-terra',
    operator: 'ACTV Venezia',
    city: 'Venezia / Mestre',
    url: 'https://proxy.busone.app/actv-aut/gtfs-rt/vehicle-positions.pb',
    staticGtfsUrl: 'https://proxy.busone.app/actv-aut/gtfs.zip',
    tripUpdatesUrl: 'https://proxy.busone.app/actv-aut/gtfs-rt/trip-updates.pb',
    headers: BUSONE_HEADERS,
    defaultType: 'bus',
    classify: (rawRoute, rawLabel) => {
      const upper = rawRoute.trim().toUpperCase();
      if (upper === 'T1' || upper === 'T2') {
        return { type: 'tram', cleanRoute: upper, callsign: `Tram ${upper}` };
      }
      return {
        type: 'bus',
        cleanRoute: upper || undefined,
        callsign: upper ? `ACTV ${upper}` : `ACTV ${rawLabel || 'Bus'}`,
      };
    },
  },
  {
    id: 'venezia-vaporetti',
    operator: 'ACTV Navigazione',
    city: 'Venezia Laguna',
    url: 'https://proxy.busone.app/actv-nav/gtfs-rt/vehicle-positions.pb',
    staticGtfsUrl: 'https://proxy.busone.app/actv-nav/gtfs.zip',
    tripUpdatesUrl: 'https://proxy.busone.app/actv-nav/gtfs-rt/trip-updates.pb',
    headers: BUSONE_HEADERS,
    defaultType: 'ship',
    classify: (rawRoute, rawLabel) => ({
      type: 'ship',
      cleanRoute: rawRoute || undefined,
      callsign: rawRoute ? `Vaporetto ${rawRoute}` : `Vaporetto ${rawLabel || ''}`.trim(),
    }),
  },
  {
    id: 'bari-amtab',
    operator: 'AMTAB Bari',
    city: 'Bari',
    url: 'https://proxy.busone.app/amtab/gtfs-rt/vehicle-positions.pb',
    staticGtfsUrl: 'https://proxy.busone.app/amtab/gtfs.zip',
    tripUpdatesUrl: 'https://proxy.busone.app/amtab/gtfs-rt/trip-updates.pb',
    headers: BUSONE_HEADERS,
    defaultType: 'bus',
  },
  {
    id: 'europa-flixbus',
    operator: 'FlixBus',
    city: 'Europa Intercity',
    url: 'https://proxy.busone.app/flixbus/gtfs-rt/vehicle-positions.pb',
    staticGtfsUrl: 'https://proxy.busone.app/flixbus/gtfs.zip',
    tripUpdatesUrl: 'https://proxy.busone.app/flixbus/gtfs-rt/trip-updates.pb',
    headers: BUSONE_HEADERS,
    defaultType: 'bus',
    classify: (rawRoute) => ({
      type: 'bus',
      cleanRoute: rawRoute || undefined,
      callsign: rawRoute ? `FlixBus ${rawRoute}` : 'FlixBus',
    }),
  },
  {
    id: 'helsinki-hsl',
    operator: 'HSL Helsinki',
    city: 'Helsinki',
    url: 'https://realtime.hsl.fi/realtime/vehicle-positions/v2/hsl',
    staticGtfsUrl: 'https://infopalvelut.storage.hsldev.com/gtfs/hsl.zip',
    defaultType: 'bus',
    classify: (rawRoute, rawLabel) => {
      const r = rawRoute.trim();
      if (r.startsWith('31M')) {
        return {
          type: 'metro',
          cleanRoute: r.replace('31', ''),
          callsign: `Metro ${r.replace('31', '')}`,
        };
      }
      if (r.startsWith('300')) {
        return { type: 'train', cleanRoute: r, callsign: `Train ${rawLabel || r}` };
      }
      if (/^10(0[1-9]|10)$/.test(r)) {
        const line = String(Number(r.slice(2)));
        return { type: 'tram', cleanRoute: line, callsign: `Tram ${line}` };
      }
      return {
        type: 'bus',
        cleanRoute: r || undefined,
        callsign: rawLabel ? `HSL ${rawLabel}` : `HSL ${r}`,
      };
    },
  },
  {
    id: 'boston-mbta',
    operator: 'MBTA Boston',
    city: 'Boston',
    url: 'https://cdn.mbta.com/realtime/VehiclePositions.pb',
    staticGtfsUrl: 'https://cdn.mbta.com/MBTA_GTFS.zip',
    tripUpdatesUrl: 'https://cdn.mbta.com/realtime/TripUpdates.pb',
    defaultType: 'bus',
    classify: (rawRoute, rawLabel) => {
      const r = rawRoute.trim();
      if (r === 'Red' || r === 'Orange' || r === 'Blue') {
        return { type: 'metro', cleanRoute: r, callsign: `${r} Line` };
      }
      if (r.startsWith('Green') || r === 'Mattapan') {
        return { type: 'tram', cleanRoute: r, callsign: r };
      }
      if (r.startsWith('CR-')) {
        return { type: 'train', cleanRoute: r, callsign: r };
      }
      return {
        type: 'bus',
        cleanRoute: r || undefined,
        callsign: r ? `MBTA ${r}` : `MBTA ${rawLabel}`,
      };
    },
  },
  {
    id: 'nyc-mta-123456',
    operator: 'MTA New York Subway',
    city: 'New York',
    url: 'https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/nyct%2Fgtfs',
    staticGtfsUrl: 'https://rrgtfsfeeds.s3.amazonaws.com/gtfs_subway.zip',
    tripUpdatesUrl: 'https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/nyct%2Fgtfs',
    defaultType: 'metro',
    classify: (rawRoute, rawLabel) => ({
      type: 'metro',
      cleanRoute: rawRoute || 'NYC',
      callsign: rawRoute ? `Subway ${rawRoute}` : rawLabel || 'NYC Subway',
    }),
  },
  {
    id: 'nyc-mta-ace',
    operator: 'MTA New York Subway',
    city: 'New York',
    url: 'https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/nyct%2Fgtfs-ace',
    staticGtfsUrl: 'https://rrgtfsfeeds.s3.amazonaws.com/gtfs_subway.zip',
    tripUpdatesUrl: 'https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/nyct%2Fgtfs-ace',
    defaultType: 'metro',
    classify: (rawRoute, rawLabel) => ({
      type: 'metro',
      cleanRoute: rawRoute || 'ACE',
      callsign: rawRoute ? `Subway ${rawRoute}` : rawLabel || 'NYC Subway',
    }),
  },
  {
    id: 'nyc-mta-bdfm',
    operator: 'MTA New York Subway',
    city: 'New York',
    url: 'https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/nyct%2Fgtfs-bdfm',
    staticGtfsUrl: 'https://rrgtfsfeeds.s3.amazonaws.com/gtfs_subway.zip',
    tripUpdatesUrl: 'https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/nyct%2Fgtfs-bdfm',
    defaultType: 'metro',
    classify: (rawRoute, rawLabel) => ({
      type: 'metro',
      cleanRoute: rawRoute || 'BDFM',
      callsign: rawRoute ? `Subway ${rawRoute}` : rawLabel || 'NYC Subway',
    }),
  },
  {
    id: 'nyc-mta-nqrw',
    operator: 'MTA New York Subway',
    city: 'New York',
    url: 'https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/nyct%2Fgtfs-nqrw',
    staticGtfsUrl: 'https://rrgtfsfeeds.s3.amazonaws.com/gtfs_subway.zip',
    tripUpdatesUrl: 'https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/nyct%2Fgtfs-nqrw',
    defaultType: 'metro',
    classify: (rawRoute, rawLabel) => ({
      type: 'metro',
      cleanRoute: rawRoute || 'NQRW',
      callsign: rawRoute ? `Subway ${rawRoute}` : rawLabel || 'NYC Subway',
    }),
  },
  {
    id: 'nyc-mta-lgjz',
    operator: 'MTA New York Subway',
    city: 'New York',
    url: 'https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/nyct%2Fgtfs-l',
    fallbackUrl: 'https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/nyct%2Fgtfs-g',
    staticGtfsUrl: 'https://rrgtfsfeeds.s3.amazonaws.com/gtfs_subway.zip',
    tripUpdatesUrl: 'https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/nyct%2Fgtfs-l',
    defaultType: 'metro',
    classify: (rawRoute, rawLabel) => ({
      type: 'metro',
      cleanRoute: rawRoute || 'L',
      callsign: rawRoute ? `Subway ${rawRoute}` : rawLabel || 'NYC Subway',
    }),
  },
];
