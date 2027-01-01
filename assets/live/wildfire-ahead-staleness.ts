// ─── Near-term warnings staleness safety ──────────────────────────────────────
// Role: thin config shell over the shared factory (live-staleness.ts) for the Near-term layer (Red Flag Warnings
//       and Fire Weather Watches): 5 min poll, 3 h max age, its own dialog, #aheadStaleDialog, PLUS expiry pruning:
//       an alert whose `ends_utc` has passed is dropped before every setData and on the 60 s tick. A row with no
//       readable end stays. A prune that removes a row announces 'layer:data' for the source, so an open table
//       follows. The layer's labels (layers/wildfire-ahead-labels.ts) are judged by the same gate and redrawn with
//       the source.
//       Nothing starts when the registry does not hold the layer (production builds).
// Exports AHEAD_LIVE, the config itself: ui/wildfire-legend.ts and ui/wildfire-strip.ts read its maxAgeMs.
// Deps: live-staleness.ts (factory), stale-dialog.ts (the modal's DOM), constants (DATA), state-bus.ts (emit),
//       src/registry (layerById), layers/wildfire-ahead-labels.ts (judgeLabelsBy, redrawAheadLabels).
// Wired from ui/ui.ts init() via initAheadStaleness().

import { DATA } from '../constants.js';
import { emit } from '../state-bus.js';
import { layerById } from '../../src/registry/index.js';
import { initLiveStaleness, type LiveStalenessConfig } from './live-staleness.js';
import { staleDialog } from './stale-dialog.js';
import { judgeLabelsBy, redrawAheadLabels } from '../layers/wildfire-ahead-labels.js';

function pruneEnded(features: GeoJSON.Feature[]): GeoJSON.Feature[] {
  const now = Date.now();
  const kept = features.filter(f => {
    const end = Date.parse(f.properties?.ends_utc as string);
    return Number.isNaN(end) || end > now;
  });
  // Only a removal is announced: the announcement prunes again, and finds nothing to remove.
  if (kept.length !== features.length) queueMicrotask(() => emit('layer:data', { id: AHEAD_LIVE.sourceKey }));
  return kept;
}

export const AHEAD_LIVE: LiveStalenessConfig = {
  sourceKey: "wildfire-ahead",
  layerIds: ["wildfire-ahead"],
  dataUrl: () => DATA.wildfire_ahead,
  refreshMs: 5 * 60_000,
  maxAgeMs: 3 * 60 * 60_000,
  dialogId: "aheadStaleDialog",
  ageElId: "aheadStaleAge",
  reenableId: "aheadStaleReenable",
  dismissId: "aheadStaleDismiss",
  pruneExpired: pruneEnded,
  clear: () => redrawAheadLabels(),
  draw: () => redrawAheadLabels(),
};

export function initAheadStaleness() {
  if (!layerById(AHEAD_LIVE.sourceKey)) return;
  staleDialog({ ...AHEAD_LIVE, feed: "ahead" });
  judgeLabelsBy(initLiveStaleness(AHEAD_LIVE));
}
