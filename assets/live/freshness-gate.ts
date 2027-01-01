// ─── Live-pull freshness gate ─────────────────────────────────────────────────
// Role: the safety rule of one live feed. A pull past its cutoff, or whose time
//       cannot be read, is drawn only if the reader accepted it in the feed's
//       stale-data dialog. freshnessGate() makes one gate per feed: it refuses
//       drawing, switches the covered layers off, opens the dialog, records the
//       acceptance and re-arms on fresh data. A layer it switched off returns
//       with fresh data, and the dialog closes, unless the reader has switched
//       that layer since, a view has been applied, or another layer of its
//       exclusive group is on. A return is one undo step, all its layers
//       together. A switch-off is none: it amends the entry on the map, so Undo
//       goes on to the reader's own changes. The feed fetches, holds and paints:
//       it asks mayDraw() before a paint, calls landed() when the held pull may
//       have changed, settled() when a request ends and check() to look at the
//       age now (also how a feed reports that the page woke). The gate also
//       checks every 60 s and after a covered layer is switched on, and wires the dialog's two buttons. A feed with an `ask`
//       hook is given 10 s to answer before the layers go off.
// Exports: freshnessGate, HeldPull, GateConfig, FreshnessGate.
// Deps: state (layerVisibility), visibility.ts (setLayerVisibility), state-bus.ts
//       (on 'layer:visibility', 'view:applied'; emit 'undo:as', 'url:write'),
//       experience-link.ts (rebaselineExperience before each write), src/registry (LAYERS,
//       layerById: exclusive groups), feed-age.ts (pullAgeMs, fmtAge). The dialog
//       DOM comes from cfg's ids; stale-dialog.ts builds it before the gate is made.
// Used by: live-staleness.ts, odin-outages.ts, nws-zone-join.ts and
//       layers/wildfire-ahead-labels.ts (type only).

import { state } from '../state.js';
import { setLayerVisibility } from '../visibility.js';
import { emit, on } from '../state-bus.js';
import { rebaselineExperience } from '../experience-link.js';
import { fmtAge, pullAgeMs } from './feed-age.js';
import { LAYERS, layerById } from '../../src/registry/index.js';

// How long a feed with an `ask` hook has to answer before the held pull is judged.
const ASK_MS = 10_000;
const CHECK_MS = 60_000;

/** What the feed holds. `utc` is the pull's own time, passed on as it came, also when missing or unreadable. */
export interface HeldPull { utc: string | undefined }

export interface GateConfig {
  layerIds: readonly string[];          // every registry layer the pull draws
  maxAgeMs: number;
  dialogId: string;
  ageElId: string;
  reenableId: string;
  dismissId: string;
  held: () => HeldPull | undefined;     // undefined: nothing pulled yet
  clear?: () => void;                   // take the held pull off the map and keep it; safe to repeat
  draw?: () => void;                    // draw the held pull; safe to repeat
  ask?: () => void;                     // send a request, or join the one in flight. Absent: warn without asking
}

export interface FreshnessGate {
  mayDraw(): boolean;                   // asked before every paint. Read from the clock at each call
  accepted(): HeldPull | null;          // the held pull, if it is drawn only because the reader accepted it
  landed(): void;                       // the held pull may have changed
  settled(): void;                      // a request ended: new pull, same pull, error or abort
  check(): void;                        // look at the age now
  pollActive(): boolean;                // a covered layer is on, or waits to return
}

export function freshnessGate(cfg: GateConfig): FreshnessGate {
  let accepted = false;          // the reader accepted old data
  let refused = false;           // clear() was called and drawing is not yet allowed again
  let deadline: ReturnType<typeof setTimeout> | undefined;   // running while the feed is being asked
  let offered: string[] = [];    // the layers the open dialog gives back on accept
  const waiting = new Set<string>();   // switched off by the gate, to return with fresh data

  const dialog = () => document.getElementById(cfg.dialogId) as HTMLDialogElement | null;
  const visible = () => cfg.layerIds.filter(id => state.layerVisibility[id]);

  function isFresh(): boolean {
    const age = pullAgeMs(cfg.held()?.utc);
    return age !== null && age <= cfg.maxAgeMs;
  }

  function mayDraw(): boolean {
    return !!cfg.held() && (isFresh() || accepted);
  }

  function stopDeadline() {
    clearTimeout(deadline);
    deadline = undefined;
  }

  function refuse() {
    refused = true;
    cfg.clear?.();
  }

  function rivalOn(id: string): boolean {
    const group = layerById(id)?.exclusiveGroup;
    return !!group && LAYERS.some(l => l.exclusiveGroup === group && l.id !== id && state.layerVisibility[l.id]);
  }

  // The layers together, with one URL write. The reader did not ask for this, so
  // it must not count as editing their way out of an active Map Experience.
  function switchAll(ids: string[], shown: boolean) {
    if (ids.length === 0) return;
    emit('undo:as', shown ? 'step' : 'amend');
    try {
      for (const id of ids) setLayerVisibility(id, shown, false);
      rebaselineExperience();
      emit('url:write');
    } finally {
      emit('undo:as', null);
    }
  }

  function freshen() {
    stopDeadline();
    accepted = false;
    if (refused) {
      refused = false;
      cfg.draw?.();
    }
    const back = [...waiting].filter(id => !rivalOn(id));
    waiting.clear();
    switchAll(back, true);
    const dlg = dialog();
    if (dlg?.open) dlg.close();
  }

  // Switch the covered layers off and say why. With none on, an open dialog
  // keeps what it offers.
  function warn() {
    const shown = visible();
    if (shown.length === 0) return;
    offered = shown;
    switchAll(shown, false);
    for (const id of shown) waiting.add(id);
    const age = pullAgeMs(cfg.held()?.utc);
    const ageEl = document.getElementById(cfg.ageElId);
    if (ageEl) ageEl.textContent = age === null ? '—' : fmtAge(age);
    const dlg = dialog();
    if (dlg && !dlg.open) dlg.showModal();
  }

  function verdict() {
    if (!cfg.held()) return;
    if (isFresh()) { freshen(); return; }
    if (accepted) return;
    refuse();
    warn();
  }

  function settled() {
    stopDeadline();
    verdict();
  }

  function landed() {
    // While the feed is being asked, the end of its request or the deadline judges.
    if (deadline !== undefined && cfg.held() && !isFresh() && !accepted) { refuse(); return; }
    verdict();
  }

  function check() {
    if (!cfg.held()) return;
    if (isFresh()) { freshen(); return; }
    if (accepted) return;
    if (!refused) refuse();
    if (visible().length === 0 || deadline !== undefined) return;
    if (!cfg.ask) { warn(); return; }
    deadline = setTimeout(() => {
      deadline = undefined;
      if (!isFresh() && !accepted) warn();
    }, ASK_MS);
    cfg.ask();
  }

  document.getElementById(cfg.reenableId)?.addEventListener('click', () => {
    stopDeadline();
    // Set before the switch-on, whose check would warn again. Accepting a fresh pull records nothing.
    accepted = !!cfg.held() && !isFresh();
    refused = false;
    const back = offered;
    offered = [];
    for (const id of back) setLayerVisibility(id, true);
    if (mayDraw()) cfg.draw?.();
    dialog()?.close();
  });
  document.getElementById(cfg.dismissId)?.addEventListener('click', () => dialog()?.close());

  // A microtask, so a switch-off is its own URL write after the one that
  // switched the layer on.
  on('layer:visibility', ({ id, visible: shown }) => {
    waiting.delete(id);
    if (shown && cfg.layerIds.includes(id)) queueMicrotask(check);
  });
  on('view:applied', () => waiting.clear());
  setInterval(check, CHECK_MS);

  return {
    mayDraw,
    accepted: () => (accepted && !isFresh() ? cfg.held() ?? null : null),
    landed,
    settled,
    check,
    pollActive: () => visible().length > 0 || waiting.size > 0,
  };
}
