import { describe, expect, it } from 'vitest';
import {
  ShipEnrichmentService,
  classifyAisShipType,
} from '../services/shipEnrichmentService.js';

describe('ShipEnrichmentService', () => {
  it('classifies AIS vessel type codes into readable Italian labels', () => {
    expect(classifyAisShipType(60)).toBe('Nave Passeggeri / Traghetto');
    expect(classifyAisShipType(71)).toBe('Nave Cargo / Portacontainer');
    expect(classifyAisShipType(80)).toBe('Petroliera / Chimichiera');
    expect(classifyAisShipType(31)).toBe('Rimorchiatore');
    expect(classifyAisShipType(37)).toBe('Yacht / Diporto');
    expect(classifyAisShipType(undefined)).toBeUndefined();
  });

  it('builds projected route and preserves metadata when enrichment is disabled', async () => {
    const svc = new ShipEnrichmentService({ enabled: false });
    const details = await svc.buildEnrichedShipRoute(
      {
        id: 'ship:247123456',
        type: 'ship',
        callsign: 'GNV LA SUPERBA',
        lat: 44.4,
        lon: 8.9,
        altitude: 0,
        heading: 180,
        speed: 9.5,
        timestamp: 1_700_000_000_000,
        meta: {
          mmsi: '247123456',
          destination: 'PALERMO',
        },
      },
      [
        [44.42, 8.91],
        [44.4, 8.9],
      ],
    );

    expect(details.vehicleId).toBe('ship:247123456');
    expect(details.destination).toBe('PALERMO');
    expect(details.shipInfo?.mmsi).toBe('247123456');
    expect(details.trail).toHaveLength(2);
    expect(details.projectedPath).toHaveLength(3);
  });
});
