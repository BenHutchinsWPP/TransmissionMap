// ─── The cell-weight overlay ─────────────────────────────────────────────────
// Role: what the Route pane's "Show cell weights" shows, and when it asks the worker
//       for it: on/off, the picked mode ('rows' is the Method grid's highlighted rows),
//       the one weight fetch (never beside another solve of ours: it waits for the
//       solver to be idle, and is asked again when a newer solve cancels it), repaints
//       from the worker's held window (debounced after a Method edit, late replies
//       dropped by a counter), one window fetch per route for the rows, and the release
//       of the window on new ends and dispose. `view` is what the pane's menu items and
//       legend are painted from. The worker calls, the request builder, the store of the
//       image and the paints are passed in; of the session it writes only `highlight`.
// Deps: shown-route.ts (lowestScore), route/route.ts (NO_WINDOW_REASONS), route/preset-patch.ts
//       (uploadHashes), i18n (t); solve-slot.ts, route-overlay.ts, ui/route/tabs/types.ts and
//       src/outcome.ts (types only).
// Consumers: ui-route.ts.

import { lowestScore } from './shown-route.js';
import { uploadHashes, type PresetPatch } from '../../route/preset-patch.js';
import {
  NO_WINDOW_REASONS,
  type OverlayMode, type RepaintRequest, type RepaintResult, type RepaintRowsRequest, type RouteRequest, type RouteResult,
  type RowPick, type RowsImage, type WeightImage, type WeightMode,
} from '../../route/route.js';
import { t } from '../../../src/i18n/index.js';
import type { Outcome } from '../../../src/outcome.js';
import type { RouteOverlay } from './route-overlay.js';
import type { SolveSlot } from './solve-slot.js';
import type { RouteInputs, RouteSession } from './tabs/types.js';

/** A Method edit's overlay repaint waits this long after the last edit (before the 600 ms live solve). */
const PREVIEW_DEBOUNCE_MS = 150;

export interface WeightView { on: boolean; mode: OverlayMode; loading: boolean; stale: boolean; error: string | null }

export interface CellWeightDeps {
  session: RouteSession;                                               // read; only `highlight` is written
  slot: Pick<SolveSlot, 'busy' | 'run' | 'onIdle'>;
  ov: Pick<RouteOverlay, 'has' | 'showWeight' | 'hideWeight' | 'weightHeld'>;
  request(inp: RouteInputs, mode: OverlayMode): RouteRequest | string; // a weight-only solve of `inp`, or why not
  method(presetId: string, patch: PresetPatch | null): { preset: string; patch?: PresetPatch } | string;   // methodFor
  repaint(req: RepaintRequest): Promise<Outcome<RepaintResult>>;       // repaintWeight
  repaintRows(req: RepaintRowsRequest): Promise<Outcome<{ image: RowsImage }>>;
  drop(): void;                                                        // dropWindow
  store(img: WeightImage, copyOf?: RouteResult | null): void;          // weightArrived on the session
  switched(on: boolean): void;                                         // a gesture put the overlay on or off: Inspect follows
  paintMenu(): void;                                                   // `view` changed: the menu items and the layer's dimming
  paintLegend(): void;                                                 // the legend must be drawn again
}

export interface CellWeight {
  readonly view: WeightView;
  /** Ms of the last accepted mode or edit repaint. */
  readonly repaintMs: number | null;
  /** The overlay's own fetch runs now: it is loading and not waiting for a solve. */
  readonly fetching: boolean;
  /** The menu switch. */
  show(on: boolean): void;
  pickMode(mode: OverlayMode): void;
  /** A solve passed its checks; `moved`: its ends differ from the shown route's. */
  started(moved: boolean): void;
  /** That solve's result is stored and drawn. */
  landed(): void;
  /** That solve was cancelled and the kept route is drawn again. */
  restored(): void;
  /** Puts on the map what is held and picked, or takes the layer off. */
  draw(): void;
  /** A valid Method edit. */
  edited(patch: PresetPatch | null): void;
  /** The Method grid's picked rows. */
  highlight(picks: RowPick[]): void;
  dispose(): void;
}

const endsKey = (i: RouteInputs) => JSON.stringify([i.a?.lngLat, i.b?.lngLat, i.lineType]);

export function createCellWeight(deps: CellWeightDeps): CellWeight {
  let showWeight = false;
  let weightLoading = false;
  let weightDeferred = false;              // the weight fetch waits for a solve of ours to settle (or was cancelled by one)
  let weightError: string | null = null;
  let weightMode: OverlayMode = 'route';
  let rowsImg: RowsImage | null = null;    // the Method grid's highlight image (never on the result)
  let rowsTried = false;                   // one weight fetch has been spent on a missing window for this highlight
  let rowsKey = '';                        // the route ends + line type rowsTried was last reset for
  let timer: ReturnType<typeof setTimeout> | undefined;   // the queued edit repaint
  let seq = 0;                             // reply counter, also bumped when the ends move, so late replies drop
  let startSeq = 0;                        // the counter when the last solve started
  let ms: number | null = null;
  let closed = false;

  /** A new highlight, mode or route (ends or line type) earns one window fetch; a re-solve of the same route does not. */
  function resetRowsTried(i: RouteInputs): void { rowsTried = false; rowsKey = endsKey(i); }

  /** The patch the overlay previews: the edited one while the shown result's method is being edited, else the result's. */
  const shownPatch = (): PresetPatch | null => {
    const s = deps.session;
    return s.resultInputs && s.inputs.presetId === s.resultInputs.presetId ? s.inputs.patch : s.resultInputs?.patch ?? null;
  };

  /** The overlay on screen was drawn in another mode than the one picked: its image is still on its way. */
  const weightStale = (): boolean => showWeight && !!deps.ov.weightHeld() && deps.ov.weightHeld()!.mode !== weightMode;

  /** The weight image can be drawn: its pixels, or (once drawn and dropped) the canvas holding them. */
  function weightReady(img: RouteResult['weightImage'] | RowsImage): boolean {
    return !!img && 'rgba' in img && (img.rgba.length > 0 || deps.ov.weightHeld()?.src === img);
  }

  /** A result without a drawable weight image (a skipped one is final). */
  function needsWeight(r: RouteResult | null): boolean {
    const img = r?.weightImage;
    return !!r && (!img || ('rgba' in img && !weightReady(img)));
  }

  function setShowWeight(on: boolean): void {
    showWeight = on;
    deps.switched(on);
    weightError = null;
    if (on && weightMode === 'rows') { resetRowsTried(deps.session.inputs); void repaintRowsNow(); }
    else if (on && needsWeight(deps.session.result)) void fetchWeight();
    else drawWeight();
    deps.paintMenu();
  }

  /** A solve of ours settled while the weight fetch waited: fetch it now unless that solve brought the image. */
  function weightSettled(): void {
    if (closed || deps.slot.busy || !weightDeferred) return;
    weightDeferred = false;
    weightLoading = false;
    const r = deps.session.result;
    if (!deps.ov.has('rp-route')) return;   // a refused Find left no route on the map
    if (showWeight && needsWeight(r)) { void fetchWeight(); return; }
    rowsTried = false;
    if (catchUpWeight()) return;
    drawWeight();
    deps.paintMenu();
  }

  /** A cancelled solve redrew the kept route: ask for its overlay, in place of a waiting fetch, when the map no longer holds the
   *  one picked. The cancel released the window, so the row highlight gets its one window fetch back. */
  function restoreWeight(): void {
    const waiting = weightDeferred;
    if (weightLoading && !waiting) return;   // its fetch already runs
    weightDeferred = weightLoading = false;
    if (weightMode === 'rows' && !waiting && (rowsImg || weightError)) return;
    rowsTried = false;
    catchUpWeight();
  }

  /** Asks for the overlay of the picked mode or rows when the held one is missing or was drawn for another. False: nothing to ask. */
  function catchUpWeight(): boolean {
    const s = deps.session, r = s.result, img = r?.weightImage;
    if (!showWeight || !r || !s.resultInputs) return false;
    if (weightMode === 'rows') void repaintRowsNow();
    else if (needsWeight(r)) void fetchWeight();
    else if (img && 'mode' in img && img.mode !== weightMode) void repaintOrFetch();
    else return false;
    return true;
  }

  /** One solve with the routing-weight overlay for the shown result's inputs; only the image is kept.
   *  Never alongside another solve of ours: while one is pending it waits for it to settle. */
  async function fetchWeight(): Promise<void> {
    const s = deps.session, shown = s.result, base = lowestScore(s), inp = s.resultInputs;
    if (!base || !inp || weightLoading) return;
    const req = deps.request(inp, weightMode);
    if (typeof req === 'string') { weightError = req; showWeight = false; deps.paintMenu(); return; }
    weightLoading = true;
    deps.paintMenu();
    if (deps.slot.busy) { weightDeferred = true; return; }
    const rseq = seq;
    const out = await deps.slot.run(req);
    if (closed) return;
    weightLoading = false;
    if (!out.ok && out.reason === 'cancelled') {
      // A newer solve of ours cancelled it: not an error; ask again once that one settles.
      weightLoading = weightDeferred = showWeight;
      if (!deps.slot.busy) weightSettled();
      deps.paintMenu();
      return;
    }
    const img = out.ok ? out.result.weightImage : undefined;
    const same = lowestScore(s) === base;   // the same solve, whichever of its routes is shown
    if (same && img && 'rgba' in img) {
      deps.store(img, shown);
      if (weightMode === 'rows') void repaintRowsNow();
      else {
        drawWeight();
        // A mode or an edit chosen since the fetch started: bring the overlay to it, as a landed solve does.
        if (showWeight && (seq !== rseq || ('mode' in img && img.mode !== weightMode))) void repaintNow(shownPatch());
      }
    } else if (same) {
      weightError = !out.ok ? out.reason : img && 'skipped' in img ? img.skipped : null;
      if (weightMode === 'rows') { weightError ??= t('route.insp.nodata'); drawWeight(); }
      else showWeight = false;
    }
    deps.paintMenu();
  }

  /** Switched off, only the layer goes: the canvas stays for switching on again (the RGBA is dropped once drawn). */
  function drawWeight(): void {
    const rows = weightMode === 'rows';
    const img = rows ? rowsImg : deps.session.result?.weightImage;
    if (rows && showWeight && !img && !weightError) { deps.paintLegend(); return; }   // its image is on the way: the picture stays, dimmed
    if (!showWeight || !img || !weightReady(img) || !('rgba' in img)) {
      deps.ov.hideWeight(img);
      deps.paintLegend();
      return;
    }
    if (deps.ov.showWeight(img) === 'drawn') deps.paintLegend();
  }

  /** The overlay for `patch` (on the shown result's method, line type and the shown mode), repainted by the
   *  worker from its held window. False when it was refused (no window, a bad patch); a stale reply is dropped. */
  async function repaintNow(patch: PresetPatch | null): Promise<boolean> {
    if (weightMode === 'rows') return false;
    const inp = deps.session.resultInputs;
    if (!inp?.a || !inp.b) return false;
    const m = deps.method(inp.presetId, patch);
    if (typeof m === 'string') return false;
    const my = ++seq, t0 = performance.now();
    const out = await deps.repaint({
      from: inp.a.lngLat, to: inp.b.lngLat, preset: m.preset, lineType: inp.lineType, mode: weightMode as WeightMode, ...(m.patch ? { presetPatch: m.patch } : {}),
      ...(uploadHashes(m.patch).length ? { uploads: uploadHashes(m.patch) } : {}),
    });
    if (closed || my !== seq) return true;
    if (!out.ok) return false;
    ms = performance.now() - t0;
    if (!deps.session.result || !showWeight) return true;
    deps.store(out.result.image);   // in place: the result object (and what compares it) stays
    drawWeight();
    deps.paintMenu();
    return true;
  }

  /** Each valid Method edit: repaint the shown overlay PREVIEW_DEBOUNCE_MS after the last one. */
  function previewPatch(patch: PresetPatch | null): void {
    clearTimeout(timer);
    timer = undefined;
    const s = deps.session;
    if (weightMode === 'rows' || !showWeight || !s.result || !s.resultInputs || s.inputs.presetId !== s.resultInputs.presetId) return;
    timer = setTimeout(() => { timer = undefined; void repaintNow(patch); }, PREVIEW_DEBOUNCE_MS);
  }

  /** The overlay in the picked mode: repainted from the worker's window, or one solve when it holds none. */
  async function repaintOrFetch(): Promise<void> {
    const mode = weightMode;
    if (!(await repaintNow(shownPatch())) && !closed && weightMode === mode) void fetchWeight();
  }

  /** Routing weight | Cost × | rows, from the Map menu. */
  function setWeightMode(mode: OverlayMode): void {
    if (weightMode === mode || (mode === 'rows' && !deps.session.highlight.length)) return;
    weightMode = mode;
    weightError = null;
    resetRowsTried(deps.session.inputs);
    deps.paintMenu();
    deps.paintLegend();
    const s = deps.session, inp = s.resultInputs;
    if (!showWeight || !s.result || !inp) return;
    if (mode === 'rows') { void repaintRowsNow(); return; }
    void repaintOrFetch();
  }

  /** The Method grid's highlighted rows over the worker's held window; no window → one weight fetch, then once more. */
  async function repaintRowsNow(): Promise<void> {
    const s = deps.session, inp = s.resultInputs;
    if (!inp?.a || !inp.b || !s.result || !showWeight || weightMode !== 'rows' || !s.highlight.length) return;
    const m = deps.method(inp.presetId, inp.patch);
    if (typeof m === 'string') { weightError = m; rowsImg = null; drawWeight(); deps.paintMenu(); return; }
    const my = ++seq;
    // Uploaded-layer rows: their hashes name the window, and add_rows picks them after the preset's rows.
    const uploads = uploadHashes(m.patch);
    const out = await deps.repaintRows({
      from: inp.a.lngLat, to: inp.b.lngLat, lineType: inp.lineType, preset: m.preset, rows: s.highlight,
      ...(uploads.length ? { presetPatch: { add_rows: m.patch!.add_rows }, uploads } : {}),
    });
    if (closed || my !== seq || weightMode !== 'rows') return;
    if (out.ok) {
      weightError = null;
      rowsImg = out.result.image;
      drawWeight();
    } else if (!rowsTried && NO_WINDOW_REASONS.some((r) => out.reason.startsWith(r))) {
      rowsTried = true;
      void fetchWeight();
    } else if (out.reason === 'cancelled') {
      // A solve of ours took the worker: ask again once that one settles.
      weightLoading = weightDeferred = showWeight;
      weightSettled();
    } else {
      weightError = out.reason;
      rowsImg = null;
      drawWeight();
    }
    deps.paintMenu();
  }

  function highlightRows(picks: RowPick[]): void {
    deps.session.highlight = picks;
    if (!picks.length) {
      rowsImg = null;
      if (weightMode === 'rows') { weightMode = 'route'; setShowWeight(false); }
      else deps.paintMenu();
      return;
    }
    weightMode = 'rows';
    showWeight = true;
    deps.switched(true);
    resetRowsTried(deps.session.inputs);
    weightError = null;
    deps.paintMenu();
    void repaintRowsNow();
  }

  function started(moved: boolean): void {
    if (moved) { seq++; rowsImg = null; deps.drop(); }
    startSeq = seq;
  }

  function landed(): void {
    // A repaint asked for after this solve started shows newer edits (or the other mode): bring the overlay back to them.
    const img = deps.session.result?.weightImage;
    const inputs = deps.session.resultInputs!;
    if (img) weightDeferred = weightLoading = false;   // it brought what a waiting fetch would
    if (showWeight && weightMode === 'rows') {
      // One window fetch per route: a new solve of the same ends and line type does not buy another.
      if (endsKey(inputs) !== rowsKey) resetRowsTried(inputs);
      if (img) rowsTried = true;   // this solve was the window fetch
      void repaintRowsNow();
    } else if (showWeight && (seq !== startSeq || (img && 'mode' in img && img.mode !== weightMode)))
      void repaintNow(shownPatch());
  }

  function dispose(): void {
    closed = true;
    clearTimeout(timer);
    seq++;
    deps.drop();
  }

  deps.slot.onIdle(weightSettled);
  return {
    get view() { return { on: showWeight, mode: weightMode, loading: weightLoading, stale: weightStale(), error: weightError }; },
    get repaintMs() { return ms; },
    get fetching() { return weightLoading && !weightDeferred; },
    show: setShowWeight,
    pickMode: setWeightMode,
    started,
    landed,
    restored: restoreWeight,
    draw: drawWeight,
    edited: previewPatch,
    highlight: highlightRows,
    dispose,
  };
}
