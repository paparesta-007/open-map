import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  FuelPriceService,
  normalizeFuelCategory,
  parseMimitPricesCsv,
  parseMimitStationsCsv,
} from '../services/fuelPriceService.js';

describe('MIMIT Open Data fuel CSV parsing and queries', () => {
  it('parses pipe-delimited MIMIT stations and prices skipping row 1 metadata', () => {
    const stationsCsv = [
      'Estrazione del 2026-11-13',
      'idImpianto|Gestore|Bandiera|Tipo Impianto|Nome Impianto|Indirizzo|Comune|Provincia|Latitudine|Longitudine',
      '3464|ROSSI CARBURANTI S.R.L.|Q8|Stradale|Q8 ROMA 12|VIA ROMA 12|TORINO|TO|45.0703|7.6869',
      '3465|BIANCHI SRL|Agip Eni|Stradale|ENI CORSO FRANCIA|CORSO FRANCIA 99|TORINO|TO|NULL|7.6400',
      '9999|FUORI CONFINE|Esso|Stradale|OUT|VIA ESTERA 1|ZURIGO|CH|60.0|20.0',
    ].join('\n');

    const pricesCsv = [
      'Estrazione del 2026-11-13',
      'idImpianto|descCarburante|prezzo|isSelf|dtComu',
      '3464|Gasolio|1.699|0|13/11/2026 07:30:00',
      '3464|Benzina|1.849|0|13/11/2026 07:30:00',
      '3464|Benzina|1.749|1|13/11/2026 07:30:00',
      '3464|Gasolio|1.629|1|13/11/2026 07:30:00',
      '3465|Benzina|1.799|1|13/11/2026 07:30:00',
      '3464|Metano|99.9|1|13/11/2026 07:30:00',
    ].join('\n');

    const parsedStations = parseMimitStationsCsv(stationsCsv);
    expect(parsedStations.extractedAt).toBe('2026-11-13');
    expect(parsedStations.stationsById.size).toBe(1);
    expect(parsedStations.stationsById.has('3464')).toBe(true);

    const priceDate = parseMimitPricesCsv(pricesCsv, parsedStations.stationsById);
    expect(priceDate).toBe('2026-11-13');

    const station = parsedStations.stationsById.get('3464')!;
    expect(station.brand).toBe('Q8');
    expect(station.city).toBe('TORINO');
    // Unreasonable 99.9 price filtered out; Benzina self comes before Benzina servito and Gasolio
    expect(station.prices).toHaveLength(4);
    expect(station.prices[0]).toMatchObject({ fuel: 'Benzina', price: 1.749, isSelf: true });
    expect(station.prices[1]).toMatchObject({ fuel: 'Benzina', price: 1.849, isSelf: false });
    expect(station.prices[2]).toMatchObject({ fuel: 'Gasolio', price: 1.629, isSelf: true });
  });

  it('supports semicolon-delimited historical MIMIT CSV exports', () => {
    const stationsCsv = [
      'Estrazione del 14/11/2026',
      'idImpianto;Gestore;Bandiera;Tipo Impianto;Nome Impianto;Indirizzo;Comune;Provincia;Latitudine;Longitudine',
      '101;VERDI SRL;IP;Autostradale;AREA PO EST;A1 KM 12;MILANO;MI;45.4642;9.1899',
    ].join('\n');

    const pricesCsv = [
      'Estrazione del 14/11/2026',
      'idImpianto;descCarburante;prezzo;isSelf;dtComu',
      '101;GPL;0.719;0;14/11/2026 08:00:00',
    ].join('\n');

    const parsed = parseMimitStationsCsv(stationsCsv);
    expect(parsed.extractedAt).toBe('14/11/2026');
    parseMimitPricesCsv(pricesCsv, parsed.stationsById);

    const s = parsed.stationsById.get('101')!;
    expect(s.stationType).toBe('Autostradale');
    expect(s.prices[0]).toMatchObject({ fuel: 'GPL', price: 0.719, isSelf: false });
  });

  it('filters stations in bbox by fuelType and selfOnly and supports text search', () => {
    const service = new FuelPriceService();
    service.seedStations(
      [
        {
          id: '1',
          operator: 'Op A',
          brand: 'Q8',
          stationType: 'Stradale',
          name: 'Q8 Via Po',
          address: 'Via Po 1',
          city: 'TORINO',
          province: 'TO',
          lat: 45.068,
          lon: 7.69,
          prices: [
            { fuel: 'Benzina', price: 1.739, isSelf: true },
            { fuel: 'Gasolio', price: 1.629, isSelf: true },
          ],
        },
        {
          id: '2',
          operator: 'Op B',
          brand: 'Eni',
          stationType: 'Stradale',
          name: 'Eni Corso Racconigi',
          address: 'Corso Racconigi 40',
          city: 'TORINO',
          province: 'TO',
          lat: 45.069,
          lon: 7.65,
          prices: [{ fuel: 'GPL', price: 0.729, isSelf: false }],
        },
      ],
      '2026-11-13',
    );

    const torinoBbox = { minLat: 45.0, maxLat: 45.15, minLon: 7.55, maxLon: 7.75 };
    const benzinaSelf = service.getStationsInBounds(torinoBbox, {
      fuelType: 'Benzina',
      selfOnly: true,
    });
    expect(benzinaSelf.extractedAt).toBe('2026-11-13');
    expect(benzinaSelf.stations.map((s) => s.id)).toEqual(['1']);

    const gplAll = service.getStationsInBounds(torinoBbox, {
      fuelType: 'GPL',
      selfOnly: false,
    });
    expect(gplAll.stations.map((s) => s.id)).toEqual(['2']);

    const searchHits = service.searchStations('racconigi');
    expect(searchHits.map((s) => s.id)).toEqual(['2']);
    expect(service.getStationById('1')?.brand).toBe('Q8');
    expect(normalizeFuelCategory('Blue Diesel')).toBe('Blue Diesel');
    expect(normalizeFuelCategory('Benzina')).toBe('Benzina');
  });

  it('persists stations into SQLite R-Tree keeping 0 station objects in V8 heap (B3)', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fuel-sqlite-test-'));
    const dbPath = path.join(tmpDir, 'fuel.sqlite');
    let service: FuelPriceService | undefined;
    try {
      service = new FuelPriceService({ dbPath, useSqlite: true });
      service.seedStations(
        [
          {
            id: '10',
            operator: 'Op X',
            brand: 'Eni',
            stationType: 'Stradale',
            name: 'Eni Porta Nuova',
            address: 'Corso Vittorio Emanuele II 10',
            city: 'TORINO',
            province: 'TO',
            lat: 45.062,
            lon: 7.678,
            prices: [{ fuel: 'Benzina', price: 1.719, isSelf: true }],
          },
          {
            id: '11',
            operator: 'Op Y',
            brand: 'Q8',
            stationType: 'Stradale',
            name: 'Q8 Roma Termini',
            address: 'Via Marsala 12',
            city: 'ROMA',
            province: 'RM',
            lat: 41.901,
            lon: 12.502,
            prices: [{ fuel: 'Gasolio', price: 1.659, isSelf: true }],
          },
        ],
        '2026-12-22',
      );

      expect(fs.existsSync(dbPath)).toBe(true);
      expect(service.getInMemoryStationCount()).toBe(0);
      expect(service.getTotalStationsCount()).toBe(2);

      const torino = service.getStationsInBounds(
        { minLat: 45.0, maxLat: 45.1, minLon: 7.6, maxLon: 7.75 },
        { fuelType: 'Benzina', selfOnly: true },
      );
      expect(torino.stations.map((s) => s.id)).toEqual(['10']);
      expect(service.getStationById('11')?.city).toBe('ROMA');
      expect(service.findNearestStation(45.0622, 7.6781, 100)?.id).toBe('10');
      expect(service.searchStations('marsala').map((s) => s.id)).toEqual(['11']);

      // Reopen read-only from disk without re-seeding
      service.stop();
      service = new FuelPriceService({ dbPath, useSqlite: true });
      expect(service.getTotalStationsCount()).toBe(2);
      expect(service.getInMemoryStationCount()).toBe(0);
      expect(service.getStationById('10')?.brand).toBe('Eni');
    } finally {
      service?.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
