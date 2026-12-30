import type maplibregl from 'maplibre-gl';

const pendingByMap = new WeakMap<maplibregl.Map, Map<string, () => void>>();

/**
 * Runs `fn` as soon as the map style is usable. If the style is busy (tiles loading,
 * camera animation, style swap) the LATEST `fn` for `key` is deferred to the next `idle`
 * event. Unlike `map.once('load', ...)` (fires only once in the map lifetime and silently
 * drops every later update) this never loses an update.
 */
export function runWhenMapReady(map: maplibregl.Map, key: string, fn: () => void): void {
  let pending = pendingByMap.get(map);
  if (!pending) {
    pending = new Map();
    pendingByMap.set(map, pending);
  }

  if (map.isStyleLoaded()) {
    pending.delete(key);
    fn();
    return;
  }

  const hadPending = pending.size > 0;
  pending.set(key, fn);
  if (hadPending) return;

  const flush = () => {
    const queue = pendingByMap.get(map);
    if (!queue || queue.size === 0) return;
    if (!map.isStyleLoaded()) {
      return;
    }
    map.off('styledata', flush);
    map.off('idle', flush);
    const jobs = Array.from(queue.values());
    queue.clear();
    for (const job of jobs) {
      try {
        job();
      } catch {
        // ignore transient style swap errors
      }
    }
  };
  map.on('styledata', flush);
  map.on('idle', flush);
}
