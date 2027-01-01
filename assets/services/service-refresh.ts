// assets/services/service-refresh.ts — keeps live library services current
// while the map stays open. A library entry with `refreshMinutes` is reloaded
// once that long has passed since its last refresh; an entry without it, a
// pasted URL, a switched-off service and a hidden tab are left alone. Returning
// to the tab reloads whatever came due meanwhile. `refreshMinutes` follows how
// often the publisher updates, and exceeds the source's cache lifetime (a
// sooner request would only get the cached copy).
// Deps: state.ts, service-render.ts (serviceLibraryEntry), service-load.ts
//       (reloadService), service-spec.ts (tileTemplate), live/live-poll.ts.
// Started once from ui/ui.ts.
import type { RasterTileSource } from 'maplibre-gl';
import { state } from '../state.js';
import { pollWhileVisible } from '../live/live-poll.js';
import { reloadService } from './service-load.js';
import { serviceLibraryEntry } from './service-render.js';
import { SERVICE_LAYER_PREFIX, tileTemplate } from './service-spec.js';

const CHECK_MS = 60_000;
const lastRefresh = new Map<string, number>();

function refreshDue(): void {
  const now = Date.now();
  for (const s of state.services) {
    const minutes = serviceLibraryEntry(s)?.refreshMinutes;
    const source = state.map?.getSource(SERVICE_LAYER_PREFIX + s.id);
    if (!minutes || !source) continue;
    const last = lastRefresh.get(s.id);
    if (last === undefined) { lastRefresh.set(s.id, now); continue; }
    if (!s.visible || now - last < minutes * 60_000) continue;
    lastRefresh.set(s.id, now);
    if (source.type === 'raster') (source as RasterTileSource).setTiles([tileTemplate(s)]);
    else void reloadService(s.id);
  }
}

export function initServiceRefresh(): void {
  pollWhileVisible({
    intervalMs: CHECK_MS,
    active: () => state.services.length > 0 && document.visibilityState !== 'hidden',
    run: refreshDue,
    returnGapMs: 0,
  });
}
