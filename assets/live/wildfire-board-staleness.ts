// ─── Wildfire table staleness safety ──────────────────────────────────────────
// Role: thin config shell over the shared factory (live-staleness.ts) for the Wildfire table's layer:
//       15 min poll, 6 h max age, as the fire feed the file is built from. Its dialog, #boardStaleDialog, is its
//       own, so accepting old data here never accepts it for the fire layers, nor the other way round.
//       From 3 h the strip above the table (ui/wildfire-strip.ts) says the rows are out of date.
//       Nothing starts when the registry does not hold the layer (production builds).
// Exports BOARD_LIVE, the config itself: ui/wildfire-legend.ts reads its maxAgeMs for the age chip's stale edge;
//       and AHEAD_MS, how far ahead of the reader's clock a file's time may be and still count as its age.
// Deps: live-staleness.ts (factory), stale-dialog.ts (the modal's DOM), constants (DATA), src/registry (layerById).
// Wired from ui/ui.ts init() via initBoardStaleness().

import { DATA } from '../constants.js';
import { layerById } from '../../src/registry/index.js';
import { initLiveStaleness, type LiveStalenessConfig } from './live-staleness.js';
import { staleDialog } from './stale-dialog.js';

export const AHEAD_MS = 5 * 60_000;

export const BOARD_LIVE: LiveStalenessConfig = {
  sourceKey: "wildfire-board",
  layerIds: ["wildfire-board"],
  dataUrl: () => DATA.wildfire_board,
  refreshMs: 15 * 60_000,
  maxAgeMs: 6 * 60 * 60_000,
  dialogId: "boardStaleDialog",
  ageElId: "boardStaleAge",
  reenableId: "boardStaleReenable",
  dismissId: "boardStaleDismiss",
};

export function initBoardStaleness() {
  if (!layerById(BOARD_LIVE.sourceKey)) return;
  staleDialog({ ...BOARD_LIVE, feed: "board" });
  initLiveStaleness(BOARD_LIVE);
}
