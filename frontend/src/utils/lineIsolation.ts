import type { LineMapFocus, TimetableTarget } from '../components/LineTimetablePanel';
import type { VehicleRecord } from '../types';
import { normStopKey } from './timetableStops';

/**
 * Computes the strict set of live vehicle IDs that belong to the focused line
 * so unrelated map traffic can be hidden while isolating either:
 * - Both directions (Verso A & Verso B) when activeDirectionFilter === 'ALL', or
 * - Only the chosen direction when a specific destination chip is selected (Caso A).
 */
export function buildLineWhitelistVehicleIds(
  target: TimetableTarget | null,
  focus: LineMapFocus | null,
  vehicles: VehicleRecord[],
): Set<string> | null {
  if (!target) return null;

  const set = new Set<string>(focus?.vehicleIds ?? []);
  const targetFeed = target.feedId;
  const targetLineUpper = target.line.trim().toUpperCase();
  const destFilter = focus?.activeDirectionFilter ?? 'ALL';
  const destNorm = destFilter !== 'ALL' ? normStopKey(destFilter) : '';
  const hasExplicitDirectionIds = Boolean(destNorm && set.size > 0);

  for (const v of vehicles) {
    const feedMatches =
      !targetFeed ||
      v.meta?.source === targetFeed ||
      v.id.startsWith(`${targetFeed}:`);
    if (!feedMatches) continue;

    const routeUpper = (v.meta?.routeId ?? '').trim().toUpperCase();
    const callUpper = v.callsign.trim().toUpperCase();
    const lineMatches =
      routeUpper === targetLineUpper ||
      callUpper === targetLineUpper ||
      callUpper.startsWith(`${targetLineUpper} `);
    if (!lineMatches) continue;

    if (destNorm) {
      if (hasExplicitDirectionIds && !set.has(v.id)) continue;
      if (!hasExplicitDirectionIds) {
        const vDestNorm = normStopKey(v.meta?.destination);
        if (!vDestNorm || vDestNorm !== destNorm) continue;
      }
    }

    set.add(v.id);
  }

  return set;
}
