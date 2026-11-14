import { describe, expect, it } from 'vitest';
import { buildPlannedRouteGeoJson } from '../components/PlannedRouteLayer';
import type { TripOption, TripPlannerPoint } from '../types';

describe('buildPlannedRouteGeoJson', () => {
  const from: TripPlannerPoint = { lat: 45.0623, lon: 7.6788, name: 'Porta Nuova' };
  const to: TripPlannerPoint = { lat: 45.0703, lon: 7.6869, name: 'Piazza Castello' };

  it('renders endpoint pins even before a route option is selected', () => {
    const res = buildPlannedRouteGeoJson(from, to, null);
    expect(res.lines.features).toHaveLength(0);
    expect(res.points.features).toHaveLength(2);
    expect(res.points.features[0]?.properties?.label).toBe('A · Porta Nuova');
    expect(res.points.features[1]?.properties?.label).toBe('B · Piazza Castello');
  });

  it('renders walk vs transit legs, intermediate stops and parking pin', () => {
    const option: TripOption = {
      id: 'opt-1',
      modeSummary: 'multimodal',
      title: 'Bus 15',
      subtitle: 'Diretto',
      totalDurationSec: 600,
      totalDistanceMeters: 1800,
      walkingDistanceMeters: 250,
      transfers: 0,
      departureMs: 1700000000000,
      arrivalMs: 1700000600000,
      tags: ['fastest'],
      legs: [
        {
          mode: 'walk',
          fromName: 'Porta Nuova',
          toName: 'Fermata XX Settembre',
          fromLat: 45.0623,
          fromLon: 7.6788,
          toLat: 45.0645,
          toLon: 7.6801,
          distanceMeters: 250,
          durationSec: 180,
          shape: [
            [45.0623, 7.6788],
            [45.0645, 7.6801],
          ],
        },
        {
          mode: 'transit',
          vehicleType: 'tram',
          line: '15',
          fromName: 'Fermata XX Settembre',
          toName: 'Piazza Castello',
          fromLat: 45.0645,
          fromLon: 7.6801,
          toLat: 45.0703,
          toLon: 7.6869,
          distanceMeters: 1550,
          durationSec: 420,
          intermediateStops: [
            { name: 'XX Settembre', lat: 45.0645, lon: 7.6801 },
            { name: 'Roma', lat: 45.0672, lon: 7.6835 },
            { name: 'Castello', lat: 45.0703, lon: 7.6869 },
          ],
          shape: [
            [45.0645, 7.6801],
            [45.0672, 7.6835],
            [45.0703, 7.6869],
          ],
        },
      ],
      parkingSuggestions: [
        {
          id: 'pk-1',
          source: 'torino-5t',
          name: 'Roma San Carlo',
          city: 'Torino',
          lat: 45.0675,
          lon: 7.6825,
          freeSpots: 42,
          occupiedSpots: 100,
          totalSpots: 142,
          occupancyPct: 70,
          availability: 'ok',
        },
      ],
    };

    const res = buildPlannedRouteGeoJson(from, to, option);
    expect(res.lines.features).toHaveLength(2);
    expect(res.lines.features[0]?.properties?.kind).toBe('walk');
    expect(res.lines.features[1]?.properties?.kind).toBe('main');
    // 2 endpoints (A,B) + 2 transit board/alight pins + 1 intermediate dot + 1 parking pin = 6
    expect(res.points.features).toHaveLength(6);
    expect(res.points.features[5]?.properties?.label).toBe('P Roma San Carlo (42)');
  });
});
