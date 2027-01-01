// ─── Live NWS weather-alert staleness safety ──────────────────────────────────
// Role: thin config shell over the shared factory (live-staleness.ts) for the
//       `nws-alerts` live layer: 5 min poll, 3 h max age, #nwsStaleDialog
//       modal (built by stale-dialog.ts when initNwsStaleness runs, before the
//       gate is made), PLUS expiry pruning — alerts past their `ends`/`expires` time
//       are dropped client-side before every setData and on the 60 s tick, so
//       a stale feed self-prunes instead of showing dead warnings. Features
//       with no parseable end time are KEPT (fail open — the feed-level
//       staleness gate covers them).
//       Also drives nws-zone-join.ts's joined zone/county feature-state: the
//       config's clear hook unpaints it, its draw hook prunes and refetches it,
//       judgeZonesBy() hands the join the gate and cutoff, and every polygon
//       prune also calls pruneExpiredZoneAlerts() so joined zones/counties
//       expire in step.
// Exports: NWS_LIVE, the config itself (ui/ui-legends.ts reads its maxAgeMs for
//       the age chip's stale edge and diagnostics.ts for the feed check), and
//       initNwsStaleness.
// Deps: live-staleness.ts (factory), stale-dialog.ts (the modal's DOM), constants (DATA),
//       nws-zone-join.ts (pruneExpiredZoneAlerts, clearZoneAlerts,
//       refetchZoneAlerts, judgeZonesBy).
// Wired from ui/ui.ts init() via initNwsStaleness().

import { DATA } from '../constants.js';
import { initLiveStaleness, type LiveStalenessConfig } from './live-staleness.js';
import { staleDialog } from './stale-dialog.js';
import { pruneExpiredZoneAlerts, clearZoneAlerts, refetchZoneAlerts, judgeZonesBy } from './nws-zone-join.js';

function pruneExpiredAlerts(features: GeoJSON.Feature[]): GeoJSON.Feature[] {
  const now = Date.now();
  // Same tick prunes the joined zone/county feature-state nws-zone-join.ts
  // holds, so a zone never lags the polygon layer by up to a full poll cycle.
  pruneExpiredZoneAlerts(now);
  return features.filter(f => {
    const end = f.properties?.ends ?? f.properties?.expires;
    if (!end) return true;
    const t = Date.parse(end as string);
    if (Number.isNaN(t)) return true;
    return t >= now;
  });
}

export const NWS_LIVE: LiveStalenessConfig = {
  sourceKey: "nws-alerts",
  layerIds: ["nws-alerts"],
  dataUrl: () => DATA.nws_alerts,
  refreshMs: 5 * 60_000,          // 5 minutes (feed cadence ~10 min)
  maxAgeMs: 3 * 60 * 60_000,      // 3 hours = many missed cycles
  dialogId: "nwsStaleDialog",
  ageElId: "nwsStaleAge",
  reenableId: "nwsStaleReenable",
  dismissId: "nwsStaleDismiss",
  pruneExpired: pruneExpiredAlerts,
  clear: () => clearZoneAlerts(),
  draw: () => { pruneExpiredZoneAlerts(); void refetchZoneAlerts(); },
};

export function initNwsStaleness() {
  staleDialog({ ...NWS_LIVE, feed: "nws" });
  judgeZonesBy(initLiveStaleness(NWS_LIVE), NWS_LIVE.maxAgeMs);
}
