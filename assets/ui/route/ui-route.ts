// ─── Route planner pane ──────────────────────────────────────────────────────
// Role: the Route tab of the bottom drawer (lazy chunk opened by
//       route-panel-open.ts through openRoutePanel, which first shows the usage
//       notice on every open — notice-gate.ts; the chat's routeForChat shows it
//       too when the pane is not open, and refuses on Cancel). Owns the one RouteSession of an open pane:
//       - layout: the input column (route-inputs.ts) left, `.rp-main` right: an idle
//         hint, the 5-step solve progress (aria-live, elapsed seconds, Cancel), the
//         engine's refusal, or the result (sub-tab tablist + optimality badge + Map ▾
//         menu, then the active tab from ui/route/tabs/*.ts);
//       - solving: RouteRequest from the inputs (a `custom:<id>` method is its base
//         preset + its patch, with the session patch on top), cancel-before-solve only
//         while a call of ours runs (solve-slot.ts), a call counter that drops stale outcomes; Find
//         route asks for the profile only. A re-solve of the shown route (same ends)
//         keeps the result view mounted with a "Re-solving… step · Cancel" chip and
//         refreshes the header and the active tab in place (RouteTab.update, else
//         dispose + render); a refusal then shows in that chip over the kept route. New
//         ends get the full progress view, a camera fit to A–B, and clear the map, ghost
//         and `previous`. solve() is true only when a new result landed;
//       - the drawer header actions (Export ▾ GeoJSON — each end's `substation_source_a`/`_b`, and a
//         `credit` when one is OpenStreetMap — / CSV, Report, ＋ My Data, Batch…;
//         on a phone one ⋯ menu). Batch… opens route-batch.ts (dynamic import only) in
//         `.rp-main`; `p.batch` holds its disposer and closing the pane or the view
//         cancels a running batch;
//       - the map (drawn by route-overlay.ts): every source and layer id starts `rp-` and is added or removed, never
//         visibility-toggled: search-area outline + A–B chord while solving, the route cut
//         into its profile runs and coloured by cost ×, driver or plain, a hover readout,
//         alternatives, the similar-cost areas through one canvas source whose alpha is
//         rewritten from the worker's untouched RGBA on a threshold change, crossing
//         markers, the profile marker and the ghost line; a legend card in the app's
//         #legendContainer;
//       - "Make Alt n the result": the alternative is shown (session.fromAlt) and the
//         result with the lowest routing score kept (session.optimal) as "Lowest routing score"
//         (shown-route.ts writes both);
//       - the last method, line type, colour mode and surface choice are saved
//         (route-prefs.ts) and start the next route;
//       - the cell inspector (cell-inspector.ts): an Inspect toggle in the Map ▾ menu (key "i").
//         The pane forwards hover points, taps and pointer leave, says which point is a hole
//         in the similar-cost areas and claims a hole tap (no feature popup), builds the
//         request from the shown result's inputs, and resets the inspector on a new solve
//         and when the map is cleared;
//       - "Show cell weights" and the highlighted Method rows (cell-weight.ts): the Map ▾ items
//         and ctx.previewPatch / ctx.highlightRows go to it, and solve() tells it when a solve
//         starts, lands or is cancelled. The pane passes in the worker calls and draws the
//         legend block of each mode from its view. Find asks for `weightImage` (in the shown
//         mode) while it is on. Picks clear when the base preset changes;
//       - "List crossings by name" (ctx.listExactCrossings): the shown result's path goes to
//         route-open.ts exactCrossings; the reply is kept as session.exact only while its
//         request token is current; a refusal is session.exactError. Every new shown
//         result clears both (shown-route.ts holds the token and writes these);
//       - RouteTabContext, the only way the tabs reach any of this;
//       - routeForChat, the map chat's planRoute (through route-panel-open.ts): opens the
//         pane in the background, refuses while a solve of ours runs (the overlay's own fetch gives way), checks the line type
//         and the ends ([lng, lat] in the contiguous US, snapped to HIFLD only, each end's terminal
//         choice reset to Auto; a name only by exact
//         case-insensitive match, else ≤ 5 candidates), solves on the visitor's path,
//         never saves prefs (chatDriving), and returns chat-summary.ts's summary.
//       The input column's terminal pickers read their reasons through `explainEnds` (termExplain: methodFor + route-request.ts's
//       explainEnds for the session's inputs); a Method tab patch change calls `inputs.renderTerms()`.
//       Closing the pane (× / Esc in the drawer) disposes all of it. Session only:
//       nothing goes in the link or on the undo stack.
// Deps: drawer.ts (openPane, panel, headerSlot, setPaneFloor, drawerPadding),
//       shown-route.ts (the writes of the shown route and its exact crossings),
//       route-inputs.ts, ui/route/tabs/method.ts (dropUploads), route-methods.ts (methodOf), route/route-open.ts (routeLine, cancelRoute, inspectCell, repaintWeight, repaintRows, dropWindow, exactCrossings),
//       route/route.ts (searchBufferM, SURFACE_PALETTE, WEIGHT_PALETTE, COST_PALETTE, types), cell-inspector.ts (createCellInspector),
//       solve-slot.ts (createSolveSlot), cell-weight.ts (createCellWeight),
//       utils/utils-dom.ts (h, ht), route/grid.ts (albersForward), route/cost.ts (greatCircleM), route/cause-colours.ts (hexRgb),
//       route/preset-patch.ts (validatePresetPatch, limits), route-request.ts (the request builder), src/outcome.ts (Outcome, type only),
//       notice-gate.ts (noticeAccepted, forgetNotice on close) + notice-dialog.ts (showNotice): the usage notice, asked on every open (the chat's planRoute shows it too),
//       route/custom-presets.ts, route/route-prefs.ts, route/categories.ts, registry/route-presets.ts,
//       popup.ts (setRouteTapClaims: a hole tap opens no feature popup),
//       map-input.ts (onMapPoint, onMapTap, onMapPointLeave), state-bus.ts (lang:changed), state.ts, ui-legends.ts (updateLegends),
//       ui-menubar.ts (positionColorMenu: the Map ▾ menu flips above its button near the screen's foot),
//       route-overlay.ts (createRouteOverlay: every rp- source and layer, the map as a parameter), user-data/user-data-export.ts
//       (downloadFile), route-report-model.ts (costCsv, fmtMoney), user-data/user-data.ts (dynamic: addImportedLayer),
//       route-report.ts (dynamic), ui/route/tabs/*.ts (incl. colours.ts, chat-summary.ts), route/snap.ts (kvFloor,
//       searchSubstations), route-panel-open.ts (ChatRouteRequest, type only), i18n (t), route-panel.css.

import './route-panel.css';
import { openPane, panel, headerSlot, setPaneFloor, drawerPadding } from '../drawer.js';
import { mountInputs, type End, type InputsHandle, type TermExplain } from './route-inputs.js';
import type { ChatRouteRequest } from '../route-panel-open.js';
import { chatSummary, cleanName, type ChatRouteEnd, type RouteSummary } from './tabs/chat-summary.js';
import { kvFloor, searchSubstations, type SnapHit, type SubstationIndex } from '../../route/snap.js';
import { routeLine, cancelRoute, inspectCell, repaintWeight, repaintRows, dropWindow, exactCrossings } from '../../route/route-open.js';
import {
  searchBufferM, COST_BARRIER, COST_PALETTE, SURFACE_PALETTE, WEIGHT_BARRIER, WEIGHT_PALETTE, HIGHLIGHT_PALETTE,
  type InspectRequest, type RouteResult, type RouteStep, type WeightImage,
} from '../../route/route.js';
import { albersForward } from '../../route/grid.js';
import type { Outcome } from '../../../src/outcome.js';
import { greatCircleM } from '../../route/cost.js';
import { hexRgb } from '../../route/cause-colours.js';
import { createCustomPresetStore, presetLabel } from '../../route/custom-presets.js';
import { categoryLabelKey } from '../../route/categories.js';
import { localBudget, parseUploadBudget } from '../../route/preset-patch.js';
import { makeRequestBuilder, explainEnds } from './route-request.js';
import { loadRoutePrefs, localStorageAdapter, saveRoutePrefs, type RoutePrefs } from '../../route/route-prefs.js';
import { ROUTE_PRESETS, routePreset } from '../../../src/registry/route-presets.js';
import { setRouteTapClaims } from '../../popup.js';
import { onMapPoint, onMapTap, onMapPointLeave, type MapPointerEvent, type Unsubscribe } from '../../map-input.js';
import { on } from '../../state-bus.js';
import { state } from '../../state.js';
import { getLocale, t } from '../../../src/i18n/index.js';
import { forgetNotice, noticeAccepted, ROUTE_NOTICE_VERSION } from '../notice-gate.js';
import { showNotice } from '../notice-dialog.js';
import { positionColorMenu } from '../ui-menubar.js';
import { downloadFile } from '../../user-data/user-data-export.js';
import { badge } from './tabs/widgets.js';
import { costCsv, fmtMoney } from './route-report-model.js';
import { createRouteOverlay, type RouteOverlay } from './route-overlay.js';
import { createCellInspector, type CellInspector } from './cell-inspector.js';
import { createSolveSlot, type SolveSlot } from './solve-slot.js';
import { createCellWeight, type CellWeight } from './cell-weight.js';
import { PLAIN } from './tabs/colours.js';
import type { ColourMode, RouteInputs, RouteSession, RouteSubTab, RouteTab, RouteTabContext, SolveSpec, SurfaceThreshold } from './tabs/types.js';
import { updateLegends } from '../ui-legends.js';
import summaryTab from './tabs/summary.js';
import costTab from './tabs/cost.js';
import profileTab from './tabs/profile.js';
import crossingsTab from './tabs/crossings.js';
import { shownExact } from './route-format.js';
import { alternativesFound, lowestScore, showAlternative, solveLanded, startExact, weightArrived } from './shown-route.js';
import alternativesTab, { otherRoutes } from './tabs/alternatives.js';
import methodTab, { dropUploads } from './tabs/method.js';
import { methodOf } from './route-methods.js';
import { h, ht } from '../../utils/utils-dom.js';

type LngLat = [number, number];
type FC = GeoJSON.FeatureCollection;

const TABS: RouteTab[] = [summaryTab, costTab, profileTab, crossingsTab, alternativesTab, methodTab];
/** The input column's fold rule (route-inputs.ts): a phone or short screen, or a drawer < 900 px. */
const COMPACT = '(max-width: 640px), (max-height: 500px)';
const FOLD_W = 900;
const STEPS: RouteStep[] = ['read', 'surfaces', 'solve', 'prove', 'reduce'];
/** The drawer's floor while the Method tab is open (setTall): it wins over a grip drag. */
const ROUTE_TALL_PX = 540;

/** Cost × ramp ×1.0 → ×2.5: amber → fuchsia → deep purple, clear of the voltage reds, blues and greens. */
const COST_RAMP: [number, string][] = [[1.0, '#eab308'], [1.375, '#f59e0b'], [1.75, '#c026d3'], [2.125, '#7e22ce'], [2.5, '#3b0764']];
const NO_DRIVER = '#a8a29e';
const DRIVER_FIXED: Record<string, string> = {
  'terrain:slope': '#92400e', slope: '#92400e', 'terrain:landcover': '#4d7c0f', landcover: '#4d7c0f',
  protection: '#0e7490', protect: '#0e7490', parallel: '#4338ca', adj: '#4338ca', wildfire: '#db2777', whpclass: '#db2777',
};
const DRIVER_EXTRA = ['#c026d3', '#0f172a', '#eab308', '#06b6d4', '#64748b', '#9a3412'];
const presetStore = createCustomPresetStore({
  getItem: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  setItem: (k, v) => { try { localStorage.setItem(k, v); } catch { /* storage unavailable */ } },
});

// ─── pure helpers (exported for tests) ───────────────────────────────────────

export function costColour(x: number): string {
  const v = Math.min(COST_RAMP[COST_RAMP.length - 1][0], Math.max(COST_RAMP[0][0], x));
  let i = 0;
  while (i < COST_RAMP.length - 2 && v > COST_RAMP[i + 1][0]) i++;
  const [x0, c0] = COST_RAMP[i], [x1, c1] = COST_RAMP[i + 1];
  const u = (v - x0) / (x1 - x0);
  const a = hexRgb(c0), b = hexRgb(c1);
  return '#' + a.map((c, k) => Math.round(c + (b[k] - c) * u).toString(16).padStart(2, '0')).join('');
}

/** Cumulative great-circle metres along `coords`. */
function cumulative(coords: LngLat[]): number[] {
  const cum = [0];
  for (let i = 1; i < coords.length; i++) cum.push(cum[i - 1] + greatCircleM(coords[i - 1], coords[i]));
  return cum;
}
function pointAt(coords: LngLat[], cum: number[], d: number): LngLat {
  if (d <= 0) return coords[0];
  const n = coords.length - 1;
  if (d >= cum[n]) return coords[n];
  let i = 1;
  while (cum[i] < d) i++;
  const u = (d - cum[i - 1]) / (cum[i] - cum[i - 1] || 1);
  return [coords[i - 1][0] + (coords[i][0] - coords[i - 1][0]) * u, coords[i - 1][1] + (coords[i][1] - coords[i - 1][1]) * u];
}
/** The part of `path` between mile fractions f0 and f1 of its length. */
export function slicePath(path: GeoJSON.LineString, f0: number, f1: number): LngLat[] {
  const coords = path.coordinates as LngLat[];
  const cum = cumulative(coords);
  const total = cum[cum.length - 1], d0 = f0 * total, d1 = f1 * total;
  const out: LngLat[] = [pointAt(coords, cum, d0)];
  for (let i = 0; i < coords.length; i++) if (cum[i] > d0 && cum[i] < d1) out.push(coords[i]);
  out.push(pointAt(coords, cum, d1));
  return out;
}
function pointAtMile(r: RouteResult, mi: number): LngLat {
  const coords = r.path.coordinates as LngLat[];
  const cum = cumulative(coords);
  return pointAt(coords, cum, (r.lengthMi ? mi / r.lengthMi : 0) * cum[cum.length - 1]);
}

/** Driver key → colour: fixed hues for the common categories, the rest in order of appearance. */
function driverColours(r: RouteResult): Map<string | null, string> {
  const out = new Map<string | null, string>();
  let extra = 0;
  for (const run of r.profile?.runs ?? []) {
    if (out.has(run.driver)) continue;
    out.set(run.driver, run.driver === null ? NO_DRIVER : DRIVER_FIXED[run.driver] ?? DRIVER_EXTRA[extra++ % DRIVER_EXTRA.length]);
  }
  return out;
}

/** The route as one feature per profile run (or one plain feature without a profile). */
export function routeFeatures(r: RouteResult, mode: ColourMode): FC {
  const runs = r.profile?.runs ?? [];
  if (!runs.length) return { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: r.path, properties: { color: PLAIN } }] };
  const drivers = driverColours(r);
  const weight = runs.reduce((s, x) => s + (x.mi1 - x.mi0) * x.costX, 0) || 1;
  const L = r.lengthMi || runs[runs.length - 1].mi1 || 1;
  return {
    type: 'FeatureCollection',
    features: runs.map((run, i) => ({
      type: 'Feature',
      geometry: { type: 'LineString', coordinates: slicePath(r.path, run.mi0 / L, run.mi1 / L) },
      properties: {
        i, mi0: run.mi0, mi1: run.mi1, costX: run.costX, driver: run.driver ?? '',
        usdNom: (r.cost.lineUsdNominal * (run.mi1 - run.mi0) * run.costX) / weight,
        color: mode === 'plain' ? PLAIN : mode === 'driver' ? drivers.get(run.driver) ?? NO_DRIVER : costColour(run.costX),
      },
    })),
  };
}

function bounds(points: LngLat[]): [[number, number], [number, number]] | null {
  if (!points.length) return null;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of points) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  return [[x0, y0], [x1, y1]];
}

const slug = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'point';
const endName = (inp: RouteInputs | null, end: 'a' | 'b') => inp?.[end]?.hit?.name ?? t('route.in.rawPoint');

// ─── the pane ────────────────────────────────────────────────────────────────

interface Pane {
  session: RouteSession;
  prefs: RoutePrefs;
  ctx: RouteTabContext;
  inputs: InputsHandle;
  main: HTMLElement;
  view: string;
  call: number;
  slot: SolveSlot;              // our solver calls: run, cancel, busy (solve-slot.ts)
  timer?: ReturnType<typeof setInterval>;
  hoverOff: Unsubscribe;
  legend: HTMLElement;          // a card in the app's #legendContainer (stacks with the other legends)
  lgLabel: HTMLElement;         // its title row (the part a phone shows collapsed)
  lgBody: HTMLElement;
  tip: HTMLElement;
  activeTab: RouteTab | null;
  refine: boolean;              // the solve running re-solves the shown route: result view stays, header chip
  refineError: string | null;   // a refine solve's refusal, shown in the header chip
  ov: RouteOverlay;             // the map's rp- sources and layers (route-overlay.ts)
  markerAt: { mi: number; label?: string } | null;
  menu: HTMLElement | null;
  menuOff?: () => void;         // removes the export menu's outside-press listener
  /** The header's Map ▾ menu: the focused item's index while open (kept across a header rebuild), its
   *  document listeners' remover, and the current menu's opener. */
  mapMenu: { at: number | null; off?: () => void; open?: (at: number) => void };
  leaveOff: Unsubscribe;
  tapOff: Unsubscribe;
  inspector: CellInspector;     // Inspect: hover preview, pinned card, Esc (cell-inspector.ts)
  weight: CellWeight;           // "Show cell weights" and the row highlight (cell-weight.ts)
  hlBase: string | null;        // the base preset id the picks belong to
  chatDriving: boolean;         // the chat is setting the inputs: rememberPrefs saves nothing
  chatLineType?: string;        // the line type the chat set; not saved as a pref until the visitor picks one
  batch: { dispose(): void } | null;   // the open Batch view (route-batch.ts), which owns `.rp-main` meanwhile
}
let pane: Pane | null = null;

const baseOf = (id: string): string | null => methodOf(id)?.base ?? null;

function newSession(prefs: RoutePrefs): RouteSession {
  return {
    inputs: { a: null, b: null, lineType: prefs.lineType, presetId: prefs.presetId, patch: null },
    status: { kind: 'idle' }, result: null, resultInputs: null, previous: null,
    altsSolving: false, altsError: null, tab: 'summary', colour: prefs.colour, threshold: 0.10,
    showSurface: prefs.showSurface, dollars: 'y2025', liveTuning: true,
    crossingKinds: ['river', 'road', 'rail'], altStretch: prefs.altStretch, snapKm: prefs.snapKm, highlight: [],
  };
}

/** The visitor's last method, line type, colour mode and surface choice become the defaults for the next route. */
function rememberPrefs(p: Pane): void {
  if (p.chatDriving) return;
  const s = p.session, was = p.prefs;
  if (p.chatLineType !== undefined && s.inputs.lineType !== p.chatLineType) p.chatLineType = undefined;
  const lineType = s.inputs.lineType === p.chatLineType ? was.lineType : s.inputs.lineType;
  const next: RoutePrefs = { ...was, presetId: s.inputs.presetId, lineType, colour: s.colour, showSurface: s.showSurface };
  if (next.presetId === was.presetId && next.lineType === was.lineType && next.colour === was.colour && next.showSurface === was.showSurface) return;
  saveRoutePrefs(localStorageAdapter(), next);
  p.prefs = loadRoutePrefs(localStorageAdapter());
}

/** Open the Route pane (creating its session on first open). `at` fills one end and
 *  starts picking the other when that one is empty. */
export function openRoutePanel(at?: { lngLat: LngLat; end: 'A' | 'B' }): void {
  if (!noticeAccepted('route', ROUTE_NOTICE_VERSION)) {
    void showNotice('route').then((ok) => { if (ok) openRoutePanel(at); });
    return;
  }
  if (!pane) pane = createPane();
  else openPane('route', dispose);
  const p = pane;
  if (!at) return;
  void p.inputs.setEnd(at.end, at.lngLat).then(() => {
    if (pane !== p) return;
    const other = at.end === 'A' ? 'B' : 'A';
    if (!(other === 'A' ? p.session.inputs.a : p.session.inputs.b)) p.inputs.startPick(other);
  });
}

function createPane(background = false): Pane {
  openPane('route', dispose, undefined, { background });
  const host = panel('route');
  const root = h('div', 'rp');
  const left = h('div', 'rp-inputs');
  const main = h('div', 'rp-main');
  root.append(left, main);
  host.replaceChildren(root);
  const prefs = loadRoutePrefs(localStorageAdapter());
  const session = newSession(prefs);
  const { legend, label: lgLabel, body: lgBody } = legendCard();
  const tip = h('div', 'rp-tip');
  tip.hidden = true;
  tip.setAttribute('aria-hidden', 'true');
  const lc = document.getElementById('legendContainer');
  if (lc) lc.prepend(legend); else state.map?.getContainer().append(legend);
  state.map?.getContainer().append(tip);
  const slot = createSolveSlot({ route: routeLine, cancel: cancelRoute });
  const ov = createRouteOverlay(() => state.map);
  const p: Pane = {
    session, prefs, ctx: null as unknown as RouteTabContext, inputs: null as unknown as InputsHandle, main, view: '', call: 0, slot,
    hoverOff: onMapPoint(onHover), legend, lgLabel, lgBody, tip, activeTab: null, refine: false, refineError: null,
    ov, markerAt: null, menu: null, mapMenu: { at: null },
    leaveOff: onMapPointLeave(() => { if (pane) pane.inspector.hide(); tip.hidden = true; }),
    tapOff: onMapTap(onTap),
    inspector: createCellInspector({
      panel: host, request: (at) => inspectRequest(p, at), inspectCell, busy: () => slot.busy || session.status.kind === 'solving',
      threshold: () => session.threshold, changed: () => syncInspectControls(p),
    }),
    weight: createCellWeight({
      session, slot, ov, method: methodFor,
      request: (inp, mode) => requestFor(inp, { patch: inp.patch, profile: false, alternatives: 0, surface: false }, mode),
      repaint: (req) => repaintWeight(req), repaintRows: (req) => repaintRows(req), drop: () => dropWindow(),
      store: (img, copyOf) => weightArrived(session, img, copyOf),
      switched: (on) => p.inspector.set(on), paintMenu: () => syncInspectControls(p), paintLegend: () => renderLegend(p),
    }),
    hlBase: baseOf(session.inputs.presetId), chatDriving: false, batch: null,
  };
  setRouteTapClaims((e) => holeTap(p, e));
  root.addEventListener('keydown', (e) => {
    const el = e.target as HTMLElement;
    if (e.key !== 'i' || e.ctrlKey || e.metaKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable) return;
    if (!p.session.result) return;
    e.preventDefault();
    p.inspector.toggle();
  });
  pane = p;
  p.ctx = makeContext(p);
  p.inputs = mountInputs(left, session, {
    onFind: () => {
      void solve(p, { patch: session.inputs.patch, profile: true, alternatives: 0, surface: false }).then((landed) => {
        if (landed && pane === p && p.prefs.autoAlternatives && !session.fromAlt) void findAlternatives(p);
      });
    },
    onChange: () => { rememberPrefs(p); syncHighlightBase(p); renderMain(p); renderStrip(p); },
    onEditMethod: () => { session.tab = 'method'; if (session.result) renderMain(p, true); },
    explainEnds: () => termExplain(session),
  });
  renderMain(p, true);
  renderActions(p);
  syncFold(p);
  return p;
}

/** Before a result the inputs stay open (Find must be reachable, also on a phone); with a
 *  result a phone or a narrow drawer folds them to the one-line strip, Edit unfolds. */
function syncFold(p: Pane): void {
  const w = p.main.parentElement?.clientWidth ?? 0;
  const narrow = (typeof matchMedia === 'function' && matchMedia(COMPACT).matches) || (w > 0 && w < FOLD_W);
  p.inputs.setFolded(!!p.session.result && narrow);
}

function dispose(): void {
  const p = pane;
  if (!p) return;
  pane = null;
  forgetNotice('route');   // the notice is asked again on the next open
  p.batch?.dispose();
  p.batch = null;
  p.call++;
  p.slot.dispose();
  p.weight.dispose();
  dropUploads();
  clearInterval(p.timer);
  p.hoverOff();
  p.leaveOff();
  p.tapOff();
  setRouteTapClaims(null);
  p.inspector.dispose();
  p.inputs.destroy();
  p.activeTab?.dispose?.();
  clearMap(p, true);
  p.legend.remove();
  updateLegends();
  p.tip.remove();
  p.menuOff?.();
  p.menu?.remove();
  p.mapMenu.off?.();
  headerSlot('route').replaceChildren();
  panel('route').replaceChildren();
}

// ─── solving ─────────────────────────────────────────────────────────────────

const { methodFor, requestFor } = makeRequestBuilder(() => presetStore.list());

/** What the input column's terminal pickers say for the session's current method, patch, line type and ends;
 *  `position`: whether that line type prices a line position (probed with an explicit Existing station). */
function termExplain(s: RouteSession): TermExplain | null {
  const inp = s.inputs;
  const m = methodFor(inp.presetId, inp.patch);
  if (typeof m === 'string') return null;
  const probe = { lngLat: [0, 0] as [number, number], hit: null, term: 'position' as const };
  return {
    ends: explainEnds(m.preset, m.patch, inp.lineType, inp.a, inp.b),
    position: explainEnds(m.preset, m.patch, inp.lineType, probe, probe)[0].why !== 'positionUnavailable',
  };
}

/** An engine refusal as the visitor reads it: the upload-budget one in the locale, other text as it is. */
function shownReason(reason: string): string {
  const b = parseUploadBudget(reason);
  return b ? t('route.err.uploadBudget', localBudget(b, getLocale())) : reason;
}

/** True only when a new result landed (not on a cancel, a refusal or a superseded solve). */
async function solve(p: Pane, spec: SolveSpec): Promise<boolean> {
  const s = p.session;
  const v = p.weight.view;
  const req = requestFor(s.inputs, spec, v.on ? v.mode : null);
  if (typeof req === 'string') { s.status = { kind: 'error', reason: req }; renderMain(p, true); return false; }
  const my = ++p.call;
  p.inspector.reset();
  p.slot.cancel();
  const inputs: RouteInputs = { ...s.inputs };
  const moved = !s.resultInputs || !s.result || !sameEnds(s.resultInputs, inputs);
  // Re-solving the shown route (live tuning, Re-solve) keeps the result view mounted with a
  // header chip; the full progress view is for a route that has no result yet (or new ends).
  p.refine = !moved;
  p.refineError = null;
  s.status = { kind: 'solving', step: null, started: Date.now() };
  p.inputs.setBusy(true);
  p.weight.started(moved);
  if (moved) { clearMap(p, true); drawSearchArea(p, req.from, req.to); fitLine([req.from, req.to]); }
  if (p.refine && p.view === 'result') renderRefineChip(p);
  else renderMain(p, true);
  const out = await p.slot.run(req, (step) => { if (my === p.call) onStep(p, step); });
  if (my !== p.call || pane !== p) return false;
  clearInterval(p.timer);
  p.ov.clearSearchArea();
  const refine = p.refine && p.view === 'result';
  p.refine = false;
  if (out.ok) {
    solveLanded(s, out.result, inputs, moved);
    s.status = { kind: 'result' };
    s.altsError = null;
    drawResult(p);
    syncFold(p);
    if (!refine) fitLine(out.result.path.coordinates as LngLat[]);   // live tuning keeps the camera
    p.weight.landed();
  } else if (out.reason === 'cancelled') {
    s.status = s.result ? { kind: 'result' } : { kind: 'idle' };
    if (s.result) { drawResult(p); p.weight.restored(); }
  } else if (refine) {
    s.status = { kind: 'result' };   // the shown route stays; the refusal goes in the header chip
    p.refineError = out.reason;
  } else {
    s.status = { kind: 'error', reason: out.reason };
  }
  p.inputs.setBusy(false);   // after the result is stored, so the button reads Re-solve
  if (refine && s.status.kind === 'result') refreshResult(p);
  else renderMain(p, true);
  renderActions(p);
  renderStrip(p);
  return out.ok;
}

const sameEnds = (a: RouteInputs, b: RouteInputs) =>
  !!(a.a && b.a && a.b && b.b && a.a.lngLat.join() === b.a.lngLat.join() && a.b.lngLat.join() === b.b.lngLat.join());

function onStep(p: Pane, step: RouteStep): void {
  const st = p.session.status;
  if (st.kind !== 'solving') return;
  st.step = step;   // 'read' again (the 2× buffer retry) restarts the list
  if (p.refine && p.view === 'result') renderRefineChip(p);
  else renderSteps(p);
}

// ─── .rp-main ────────────────────────────────────────────────────────────────

function viewOf(p: Pane): string {
  const s = p.session;
  if (s.status.kind === 'solving' && p.refine && s.result) return 'result';
  if (s.status.kind === 'solving' || s.status.kind === 'error') return s.status.kind;
  return s.result ? 'result' : 'idle';
}

/** Re-render the right side when its view changed (or `force`). */
function renderMain(p: Pane, force = false): void {
  if (p.batch) return;
  const s = p.session, view = viewOf(p);
  if (!force && view === p.view) return;
  p.view = view;
  p.activeTab?.dispose?.();
  p.activeTab = null;
  clearInterval(p.timer);
  p.main.replaceChildren();
  p.main.classList.toggle('rp-main--result', view === 'result');
  if (view === 'idle') {
    p.main.append(ht('p', 'rp-hint', 'route.idle'));
  } else if (view === 'error') {
    const box = h('div', 'rp-error');
    box.setAttribute('role', 'alert');
    box.append(ht('b', '', 'route.error.title'), h('span', '', s.status.kind === 'error' ? shownReason(s.status.reason) : ''));
    p.main.append(box);
  } else if (view === 'solving') {
    renderSolving(p);
  } else {
    renderResult(p);
  }
}

function renderSolving(p: Pane): void {
  const s = p.session;
  const wrap = h('div', 'rp-solve');
  const head = ht('h3', 'rp-solve-h', 'route.solve.title');
  const list = h('ol', 'rp-steps');
  list.setAttribute('aria-live', 'polite');
  const elapsed = h('p', 'rp-elapsed');
  const cancel = ht('button', 'rp-btn rp-cancel', 'route.solve.cancel');
  cancel.type = 'button';
  cancel.addEventListener('click', () => p.slot.cancel());
  const inp = s.inputs;
  const note = h('p', 'rp-solve-note');
  if (inp.a && inp.b) note.textContent = t('route.solve.note', { km: Math.round(searchBufferM(greatCircleM(inp.a.lngLat, inp.b.lngLat)) / 1000) });
  const row = h('div', 'rp-solve-row');
  row.append(elapsed, cancel);
  wrap.append(head, list, row, note);
  p.main.append(wrap);
  renderSteps(p);
  const tick = () => {
    const st = p.session.status;
    if (st.kind === 'solving') elapsed.textContent = t('route.solve.elapsed', { s: Math.round((Date.now() - st.started) / 1000) });
  };
  tick();
  p.timer = setInterval(tick, 1000);
  if (!panel('route').hidden) cancel.focus();   // a chat solve runs with Ask in view: focus stays there
}

function renderSteps(p: Pane): void {
  const list = p.main.querySelector('.rp-steps');
  const st = p.session.status;
  if (!list || st.kind !== 'solving') return;
  const at = st.step === null ? -1 : STEPS.indexOf(st.step as RouteStep);
  const cur = st.step !== null && at < 0 ? STEPS.length : at;   // similar/alternatives: all five done
  list.replaceChildren(...STEPS.map((step, i) => {
    const state = i < cur ? 'done' : i === cur ? 'active' : 'pending';
    const li = h('li', `rp-step rp-step--${state}`);
    const mark = h('span', 'rp-step-mark', state === 'done' ? '✓' : String(i + 1));
    mark.setAttribute('aria-hidden', 'true');
    const label = h('span', 'rp-step-label', t(`route.solve.${step}`));
    const sr = h('span', 'rp-sr', ` (${t(`route.solve.state.${state}`)})`);
    if (state === 'active') li.setAttribute('aria-current', 'step');
    li.append(mark, label, sr);
    return li;
  }));
}

function tabDisabled(tab: RouteTab, s: RouteSession): string | null { return s.result ? tab.disabled(s) : t('route.idle'); }

function renderResult(p: Pane): void {
  const s = p.session;
  if (tabDisabled(TABS.find((x) => x.id === s.tab)!, s)) s.tab = 'summary';
  const panel = h('div', 'rp-panel');
  panel.id = 'rp-panel';
  panel.setAttribute('role', 'tabpanel');
  panel.setAttribute('aria-labelledby', `rp-tab-${s.tab}`);
  p.main.append(resultHead(p), panel);
  syncHeadHeight(p);
  const tab = TABS.find((x) => x.id === s.tab)!;
  p.activeTab = tab;
  tab.render(panel, p.ctx);
  renderRefineChip(p);
}

/** A refine solve landed (or was refused): new header, the active tab updated in place —
 *  `update` when it has one (keeps focus), else disposed and rendered again. */
function refreshResult(p: Pane): void {
  const s = p.session, panel = p.main.querySelector<HTMLElement>('#rp-panel'), tab = p.activeTab;
  if (p.view !== 'result' || !panel || !tab || tab.id !== s.tab || tabDisabled(tab, s)) { renderMain(p, true); return; }
  const at = p.mapMenu.at;
  const head = resultHead(p);
  p.main.querySelector('.rp-head')?.replaceWith(head);
  if (at !== null && head.isConnected) p.mapMenu.open?.(at);   // the menu stays open, on the same item
  syncHeadHeight(p);
  renderRefineChip(p);
  if (tab.update) tab.update(panel, p.ctx);
  else { tab.dispose?.(); tab.render(panel, p.ctx); }
}

/** The sticky result header's height, for a tab's own sticky header under it (--rp-head-h). */
function syncHeadHeight(p: Pane): void {
  const head = p.main.querySelector<HTMLElement>('.rp-head');
  if (head) p.main.style.setProperty('--rp-head-h', `${head.offsetHeight}px`);
}

/** "Re-solving… step · Cancel" (or the refusal) in the result header while a refine solve runs. */
function renderRefineChip(p: Pane): void {
  const head = p.main.querySelector('.rp-head');
  if (!head) return;
  let chip = head.querySelector<HTMLElement>('.rp-resolving');
  const st = p.session.status;
  if (!(st.kind === 'solving' && p.refine) && !p.refineError) { chip?.remove(); syncHeadHeight(p); return; }
  if (!chip) {
    chip = h('span', 'rp-resolving');
    const at = head.querySelector('.rp-badge');
    if (at) at.after(chip); else head.append(chip);
  }
  chip.replaceChildren();
  chip.classList.toggle('rp-resolving--err', !!p.refineError && st.kind !== 'solving');
  if (st.kind === 'solving') {
    chip.setAttribute('role', 'status');
    chip.append(h('span', 'rp-resolving-spin'), h('span', '', st.step
      ? t('route.solve.chipStep', { step: t(`route.solve.${st.step}`) }) : t('route.solve.chip')));
    const cancel = ht('button', 'rp-link rp-resolving-cancel', 'route.solve.cancel');
    cancel.type = 'button';
    cancel.addEventListener('click', () => p.slot.cancel());
    chip.append(h('span', '', ' · '), cancel);
  } else {
    chip.setAttribute('role', 'alert');
    chip.textContent = t('route.solve.chipErr', { reason: shownReason(p.refineError ?? '') });
  }
  syncHeadHeight(p);
}

function resultHead(p: Pane): HTMLElement {
  const s = p.session, r = s.result!;
  const head = h('div', 'rp-head');
  const list = h('div', 'rp-tabs');
  list.setAttribute('role', 'tablist');
  list.setAttribute('aria-label', t('route.sub.tablist'));
  for (const tab of TABS) {
    const b = h('button', 'rp-tab', t(tab.labelKey));
    b.type = 'button';
    b.id = `rp-tab-${tab.id}`;
    b.dataset.tab = tab.id;
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-controls', 'rp-panel');
    const why = tabDisabled(tab, s);
    const on = tab.id === s.tab;
    b.setAttribute('aria-selected', String(on));
    b.tabIndex = on ? 0 : -1;
    if (why) { b.setAttribute('aria-disabled', 'true'); b.title = why; }
    b.addEventListener('click', () => selectTab(p, tab.id));
    list.append(b);
  }
  list.addEventListener('keydown', (e) => {
    const ids = TABS.filter((x) => !tabDisabled(x, s)).map((x) => x.id);
    const i = ids.indexOf(s.tab);
    const next = e.key === 'ArrowRight' ? ids[(i + 1) % ids.length] : e.key === 'ArrowLeft' ? ids[(i - 1 + ids.length) % ids.length]
      : e.key === 'Home' ? ids[0] : e.key === 'End' ? ids[ids.length - 1] : null;
    if (!next) return;
    e.preventDefault();
    selectTab(p, next);
    p.main.querySelector<HTMLElement>(`#rp-tab-${next}`)?.focus();
  });
  const item = (cls: string, role: string, text = '') => {
    const b = h('button', `rp-mi ${cls}`, text);
    b.type = 'button';
    b.setAttribute('role', role);
    b.tabIndex = -1;
    return b;
  };
  const wt = item('rp-wt', 'menuitemcheckbox');
  wt.addEventListener('click', () => { if (!wt.disabled) p.weight.show(!p.weight.view.on); });
  const modes = h('div', 'rp-wtmode');
  modes.setAttribute('role', 'group');
  modes.setAttribute('aria-label', t('route.insp.mode'));
  for (const m of ['route', 'cost', 'cause', 'rows'] as const) {
    const r = item('rp-wtmode-opt', 'menuitemradio', t(`route.insp.mode.${m}`));
    r.dataset.mode = m;
    r.addEventListener('click', () => { p.weight.pickMode(m); });
    modes.append(r);
  }
  const insp = item('rp-insp', 'menuitemcheckbox', t('route.insp.toggle'));
  insp.title = t('route.insp.toggleTitle');
  insp.addEventListener('click', () => p.inspector.toggle());
  head.append(list, s.fromAlt ? altBadge(s, s.fromAlt) : badge(r.optimality), mapMenu(p, wt, modes, insp));
  syncInspectControls(p, head);
  return head;
}

/** "Map ▾": the map-overlay controls (cell weights, their mode, Inspect) in a menu, so the sub-tabs keep the header row. */
function mapMenu(p: Pane, ...items: HTMLElement[]): HTMLElement {
  p.mapMenu.off?.();   // a rebuilt header: the old menu's document listeners go with it
  p.mapMenu.at = null;
  const wrap = h('div', 'rp-map');
  const btn = h('button', 'rp-chip rp-mapbtn', t('route.map.btn'));
  btn.type = 'button';
  btn.id = 'rp-mapbtn';
  btn.setAttribute('aria-haspopup', 'menu');
  btn.setAttribute('aria-expanded', 'false');
  const menu = h('div', 'rp-mapmenu');
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-labelledby', btn.id);
  menu.hidden = true;
  menu.append(...items);
  // Fixed to the viewport, below the button or flipped above it, so a short drawer neither clips nor pushes it off screen;
  // placed again when its height changes (the weight modes show).
  new ResizeObserver(() => { if (!menu.hidden) positionColorMenu(menu, btn); }).observe(menu);
  const live = () => [...menu.querySelectorAll<HTMLButtonElement>('.rp-mi')].filter((b) => !b.disabled && !b.closest('[hidden]'));
  const detach = () => {
    document.removeEventListener('pointerdown', away, true);
    document.removeEventListener('keydown', esc, true);
    if (p.mapMenu.off === detach) p.mapMenu.off = undefined;
  };
  const close = (focus: boolean) => {
    if (menu.hidden) return;
    menu.hidden = true;
    btn.setAttribute('aria-expanded', 'false');
    detach();
    p.mapMenu.at = null;
    if (focus) btn.focus();
  };
  // On the document: the focused item can be disabled (weights loading) and drop focus to the page.
  // A menu whose header was replaced only lets go of the document.
  const esc = (e: KeyboardEvent) => {
    if (!wrap.isConnected) { detach(); return; }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true); }
  };
  const away = (e: Event) => {
    if (!wrap.isConnected) { detach(); return; }
    if (!wrap.contains(e.target as Node)) close(false);
  };
  const open = (at = 0) => {
    menu.hidden = false;
    positionColorMenu(menu, btn);
    btn.setAttribute('aria-expanded', 'true');
    document.addEventListener('pointerdown', away, true);
    document.addEventListener('keydown', esc, true);
    p.mapMenu.off = detach;
    p.mapMenu.at = at;
    const els = live();
    (els[at] ?? els[0])?.focus();
  };
  p.mapMenu.open = open;
  menu.addEventListener('focusin', (e) => {
    const i = live().indexOf(e.target as HTMLButtonElement);
    if (i >= 0) p.mapMenu.at = i;
  });
  btn.addEventListener('click', () => (menu.hidden ? open() : close(true)));
  btn.addEventListener('keydown', (e) => { if (e.key === 'ArrowDown' && menu.hidden) { e.preventDefault(); open(); } });
  wrap.addEventListener('keydown', (e) => {
    if (menu.hidden) return;
    if (e.key === 'Tab') { close(false); return; }
    const els = live(), i = els.indexOf(document.activeElement as HTMLButtonElement);
    const to = e.key === 'ArrowDown' ? els[(i + 1) % els.length] : e.key === 'ArrowUp' ? els[(i - 1 + els.length) % els.length]
      : e.key === 'Home' ? els[0] : e.key === 'End' ? els[els.length - 1] : null;
    if (to) { e.preventDefault(); to.focus(); }
  });
  wrap.append(btn, menu);
  return wrap;
}

/** "Alt n · +x % routing score": the shown result is an alternative the user picked. */
function altBadge(s: RouteSession, n: number): HTMLElement {
  const pct = (s.optimal?.alternatives?.[n - 1]?.pctRoute ?? 0).toFixed(1);
  const b = h('span', 'rp-badge rp-badge--alt', t('route.badge.alt', { n, pct }));
  b.title = t('route.badge.alt.tip');
  return b;
}

function selectTab(p: Pane, id: RouteSubTab): void {
  const tab = TABS.find((x) => x.id === id);
  if (!tab || tabDisabled(tab, p.session) || p.session.tab === id) return;
  p.session.tab = id;
  renderMain(p, true);
}

function renderStrip(p: Pane): void {
  const extra = p.main.parentElement?.querySelector('.ri-strip-extra');
  if (!extra) return;
  const { result: r, resultInputs, inputs } = p.session;
  if (!r || !resultInputs || !sameEnds(resultInputs, inputs)) { extra.textContent = ''; return; }
  const c = r.cost, m = (v2025: number) => p.ctx.money(v2025, (v2025 * c.totalNominal) / (c.total2025 || 1));
  extra.textContent = t('route.strip', { mi: r.lengthMi.toFixed(1), total: m(c.total2025), low: m(c.band.low), high: m(c.band.high) });
}

// ─── drawer header actions ──────────────────────────────────────────────────

function renderActions(p: Pane): void {
  const slot = headerSlot('route');
  p.menuOff?.();
  p.menu?.remove();
  p.menu = null;
  slot.replaceChildren();
  const batch = h('button', 'td-btn rp-batch', t('route.act.batch'));
  batch.type = 'button';
  batch.addEventListener('click', () => openBatch(p));
  slot.append(batch);
  const r = p.session.result;
  if (!r) return;
  const report = () => { void import('./route-report.js').then((m) => m.openRouteReport(p.ctx)); };
  const exports: [string, () => void][] = [['route.act.geojson', () => exportGeojson(p)], ['route.act.csv', () => exportCsv(p)]];
  const menuBtn = (cls: string, text: string, items: [string, () => void][]) => {
    const b = h('button', `td-btn ${cls}`, text);
    b.type = 'button';
    b.setAttribute('aria-haspopup', 'menu');
    b.setAttribute('aria-expanded', 'false');
    b.addEventListener('click', () => toggleMenu(p, b, items));
    return b;
  };
  // A phone's drawer header holds one ⋯ menu, so the tabs and the summary keep the room.
  if (typeof matchMedia === 'function' && matchMedia(COMPACT).matches) {
    const more = menuBtn('rp-more', '⋯', [...exports, ['route.act.report', report], ['route.act.myData', () => { void addToMyData(p); }]]);
    more.setAttribute('aria-label', t('route.act.more'));
    more.title = t('route.act.more');
    slot.append(more);
    return;
  }
  const exp = menuBtn('rp-export', `↓ ${t('route.act.export')} ▾`, exports);
  const rep = h('button', 'td-btn rp-report', t('route.act.report'));
  rep.type = 'button';
  rep.addEventListener('click', report);
  const my = h('button', 'td-btn rp-mydata', t('route.act.myData'));
  my.type = 'button';
  my.addEventListener('click', () => { void addToMyData(p, my); });
  slot.append(exp, rep, my);
}

/** Batch…: the batch view in `.rp-main` (lazy chunk; the production bundle never reaches this file). */
function openBatch(p: Pane): void {
  if (p.batch) return;
  const s = p.session;
  p.batch = { dispose() { /* replaced when the chunk lands */ } };
  const mine = p.batch;
  void import('./route-batch.js').then((m) => {
    if (pane !== p || p.batch !== mine) return;
    p.activeTab?.dispose?.();
    p.activeTab = null;
    clearInterval(p.timer);
    p.view = 'batch';
    p.main.classList.remove('rp-main--result');
    const view = m.mountBatch(p.main, {
      presetId: s.inputs.presetId, patch: s.inputs.patch, lineType: s.inputs.lineType, snapKm: p.prefs.snapKm,
      methodLabel: methodLabelOf(s.inputs.presetId), saved: () => presetStore.list(),
      close() { p.batch = null; renderMain(p, true); renderActions(p); },
    });
    p.batch = view;
  }, () => { if (p.batch === mine) p.batch = null; });
}

function toggleMenu(p: Pane, btn: HTMLButtonElement, items: [string, () => void][]): void {
  if (p.menu) { closeMenu(p, btn); return; }
  const menu = h('div', 'rp-menu');
  menu.setAttribute('role', 'menu');
  for (const [key, fn] of items) {
    const b = h('button', 'rp-menu-item', t(key));
    b.type = 'button';
    b.setAttribute('role', 'menuitem');
    b.addEventListener('click', () => { closeMenu(p, btn); btn.focus(); fn(); });
    menu.append(b);
  }
  menu.addEventListener('keydown', (e) => {
    const els = [...menu.querySelectorAll<HTMLElement>('[role=menuitem]')];
    const i = els.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeMenu(p, btn); btn.focus(); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      els[(i + (e.key === 'ArrowDown' ? 1 : els.length - 1)) % els.length]?.focus();
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      els[e.key === 'Home' ? 0 : els.length - 1]?.focus();
    } else if (e.key === 'Tab') closeMenu(p, btn);
  });
  const r = btn.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - 228))}px`;
  menu.style.bottom = `${Math.max(8, window.innerHeight - r.top + 4)}px`;
  document.body.append(menu);
  p.menu = menu;
  btn.setAttribute('aria-expanded', 'true');
  menu.querySelector<HTMLElement>('[role=menuitem]')?.focus();
  const away = (e: PointerEvent) => {
    if (!menu.contains(e.target as Node) && e.target !== btn) closeMenu(p, btn);
  };
  const arm = setTimeout(() => document.addEventListener('pointerdown', away), 0);
  p.menuOff = () => { clearTimeout(arm); document.removeEventListener('pointerdown', away); };
}
function closeMenu(p: Pane, btn: HTMLElement): void {
  p.menuOff?.();
  p.menuOff = undefined;
  p.menu?.remove();
  p.menu = null;
  btn.setAttribute('aria-expanded', 'false');
}

function fileBase(p: Pane): string {
  const inp = p.session.resultInputs;
  return `route-${slug(endName(inp, 'a'))}-${slug(endName(inp, 'b'))}`;
}

const OSM_TEXT_CREDIT = '© OpenStreetMap contributors, ODbL';
/** Where each end's substation came from (`substation_source_a`/`_b`: hifld | osm), with the OSM credit when one is OSM. */
function endSources(inp: RouteInputs | null): Record<string, string> {
  const out: Record<string, string> = {};
  for (const e of ['a', 'b'] as const) { const src = inp?.[e]?.hit?.source; if (src) out[`substation_source_${e}`] = src; }
  if (Object.values(out).includes('osm')) out.credit = OSM_TEXT_CREDIT;
  return out;
}

/** The route and its alternatives as GeoJSON, with summary properties; `style` adds stroke colours. */
function resultGeojson(s: RouteSession, style = false): FC {
  const r = s.result!, c = r.cost, inp = s.resultInputs;
  const features: GeoJSON.Feature[] = [{
    type: 'Feature', geometry: r.path, properties: {
      name: `${endName(inp, 'a')} → ${endName(inp, 'b')}`, kind: 'route', preset: r.preset.id, lineType: c.lineType,
      lengthMi: +r.lengthMi.toFixed(2), dollarYear: c.dollarYear, totalNominalUsd: Math.round(c.totalNominal),
      total2025Usd: Math.round(c.total2025), low2025Usd: Math.round(c.band.low), high2025Usd: Math.round(c.band.high),
      tribalMiles: +r.tribalMiles.toFixed(2), lowestScoreProof: r.optimality,
      ...endSources(inp),
      ...(style ? { stroke: PLAIN, 'stroke-width': 4 } : {}),
    },
  }];
  for (const a of otherRoutes(s)) features.push({
    type: 'Feature', geometry: a.path, properties: {
      name: a.name, kind: a.alt < 0 ? 'lowest-score' : 'alternative', lengthMi: +a.lengthMi.toFixed(2),
      total2025Usd: Math.round(a.cost.total2025), routingScoreAboveLowestPct: +a.pctRoute.toFixed(2),
      usdVsRoutePct: +((a.cost.total2025 / (c.total2025 || 1) - 1) * 100).toFixed(2),
      sharedWithLowest: a.sharedWithRoute === null ? null : +a.sharedWithRoute.toFixed(3),
      ...(style ? { stroke: a.colour, 'stroke-width': 3 } : {}),
    },
  });
  return { type: 'FeatureCollection', features };
}

function exportGeojson(p: Pane): void {
  downloadFile(JSON.stringify(resultGeojson(p.session)), `${fileBase(p)}.geojson`, 'application/geo+json');
}

function exportCsv(p: Pane): void {
  downloadFile(costCsv(p.session.result!, p.session.dollars, p.session.resultInputs), `${fileBase(p)}-cost.csv`, 'text/csv;charset=utf-8');
}

async function addToMyData(p: Pane, btn?: HTMLButtonElement): Promise<void> {
  if (!p.session.result) return;
  const { addImportedLayer } = await import('../../user-data/user-data.js');
  addImportedLayer(`${fileBase(p)}.geojson`, resultGeojson(p.session, true));
  if (!btn) return;
  btn.textContent = t('route.act.myDataDone');
  btn.disabled = true;
}

// ─── map ─────────────────────────────────────────────────────────────────────

/** Remove every rp- layer and source (`all`), or only the result's (route, alts, surface, crossings, marker). */
function clearMap(p: Pane, all: boolean): void {
  p.ov.clear(all);
  p.markerAt = null;
  p.tip.hidden = true;
  p.inspector.reset();
  renderLegend(p);
}

function drawSearchArea(p: Pane, a: LngLat, b: LngLat): void {
  renderLegend(p, p.ov.searchArea(a, b));
}

/** (Re)draw the result's layers from the session. */
function drawResult(p: Pane): void {
  const s = p.session, r = s.result;
  if (!r || !state.map) return;
  drawRoute(p);
  drawAlternatives(p);
  p.weight.draw();
  drawSurface(p);
  drawCrossings(p);
  drawMarker(p);
  renderLegend(p);
}

function drawRoute(p: Pane): void {
  p.ov.route(routeFeatures(p.session.result!, p.session.colour));
}

function drawAlternatives(p: Pane): void {
  p.ov.alternatives(otherRoutes(p.session));
}

function drawCrossings(p: Pane): void {
  const grid = p.session.result?.profile?.crossings.points ?? [];
  const ex = shownExact(p.session);
  const pts = ex ? [...grid.filter((c) => !ex.exact.includes(c.kind)), ...ex.result.points.filter((c) => ex.exact.includes(c.kind))] : grid;
  p.ov.crossings(pts, p.session.crossingKinds);
}

function drawMarker(p: Pane): void {
  const r = p.session.result;
  if (!r || !p.markerAt) { p.ov.marker(null); return; }
  const { mi, label } = p.markerAt;
  p.ov.marker({ lngLat: pointAtMile(r, mi), label: label ?? t('route.marker', { mi: Math.round(mi) }) });
}

function drawSurface(p: Pane): void {
  const s = p.session;
  const surface = s.result?.surface && 'image' in s.result.surface ? s.result.surface : null;
  if (!surface || !s.showSurface) { p.ov.surface(null, s.threshold); renderLegend(p); return; }
  if (p.ov.surface(surface, s.threshold) !== 'failed') renderLegend(p);
}

function fitLine(points: LngLat[]): void {
  const map = state.map, b = bounds(points);
  if (!map || !b) return;
  // On a phone the layer panel covers the map: collapse it (its own close button) before the fit.
  const lp = document.getElementById('layersPanel');
  if (lp && !lp.hidden && map.getContainer().clientWidth <= 640) document.getElementById('closeLayers')?.click();
  const point = b[0][0] === b[1][0] && b[0][1] === b[1][1];
  map.fitBounds(b, { padding: fitPadding(), maxZoom: point ? Math.max(map.getZoom(), 10) : 12, duration: 600 });
}

/** drawerPadding, and on a phone also clear of the legend cards stacked above the drawer (most of the map's width there). */
export function fitPadding(): { top: number; left: number; right: number; bottom: number } {
  const pad = drawerPadding(), box = state.map?.getContainer(), lc = document.getElementById('legendContainer');
  if (!box || !lc || lc.hidden || lc.classList.contains('legends-off') || box.clientWidth > 640) return pad;
  const above = box.getBoundingClientRect().bottom - lc.getBoundingClientRect().top + 8;
  return { ...pad, bottom: Math.min(Math.max(pad.bottom, above), Math.max(40, box.clientHeight - pad.top - 140)) };
}

// ─── legend + hover ──────────────────────────────────────────────────────────

/** The legend card: the app's collapsible `.legend` markup (ui.ts toggles `.collapse-btn`),
 *  collapsed to its title row on a phone or short screen; a tap on the title toggles it. */
function legendCard(): { legend: HTMLElement; label: HTMLElement; body: HTMLElement } {
  const legend = h('div', 'legend rp-legend');
  legend.dataset.collapsible = '';
  legend.hidden = true;
  const title = h('div', 'legend-title rp-lg-title');
  const btn = h('button', 'collapse-btn');
  btn.type = 'button';
  btn.setAttribute('aria-label', t('legend.toggle'));
  const label = h('span', 'legend-title-label');
  const body = h('div', 'collapsible-content rp-lg-body');
  const compact = typeof matchMedia === 'function' && matchMedia(COMPACT).matches;
  legend.classList.toggle('collapsed', compact);
  btn.setAttribute('aria-expanded', String(!compact));
  title.addEventListener('click', (e) => { if (e.target !== btn) btn.click(); });
  title.append(btn, label);
  legend.append(title, body);
  return { legend, label, body };
}

/** Show or hide the card; the legend container shows while any card does (updateLegends). */
function showLegend(p: Pane, on: boolean): void {
  if (p.legend.hidden === !on) return;
  p.legend.hidden = !on;
  const lc = p.legend.parentElement;
  if (on && lc?.id === 'legendContainer') lc.hidden = false;
  else if (!on) updateLegends();
}

function renderLegend(p: Pane, searchKm?: number): void {
  const s = p.session, lg = p.lgBody, r = s.result;
  lg.replaceChildren();
  if (searchKm !== undefined) {
    p.lgLabel.textContent = t('route.legend.plain');
    const row = h('div', 'rp-lg-row');
    row.append(h('i', 'rp-lg-area'), h('span', '', t('route.legend.area', { km: searchKm })));
    lg.append(row);
    showLegend(p, true);
    return;
  }
  if (!r || !p.ov.has('rp-route')) { showLegend(p, false); return; }
  const runs = r.profile?.runs ?? [];
  const mode: ColourMode = runs.length ? s.colour : 'plain';
  p.lgLabel.textContent = t(`route.legend.${mode}`);
  if (mode === 'cost') {
    const bar = h('div', 'rp-lg-ramp');
    bar.style.background = `linear-gradient(to right, ${COST_RAMP.map(([, c]) => c).join(', ')})`;
    const ticks = h('div', 'rp-lg-ticks');
    for (const x of ['×1.0', '×1.5', '×2.0', '×2.5']) ticks.append(h('span', '', x));
    const mean = r.cost.meanCostX;
    lg.append(bar, ticks, h('p', 'rp-lg-note', t('route.legend.costNote', { x: mean.toFixed(2) })));
  } else if (mode === 'driver') {
    for (const [key, colour] of driverColours(r)) {
      const row = h('div', 'rp-lg-row');
      const sw = h('i', 'rp-lg-sw');
      sw.style.background = colour;
      row.append(sw, h('span', '', key === null ? t('route.legend.noDriver') : t(categoryLabelKey(key))));
      lg.append(row);
    }
    lg.append(h('p', 'rp-lg-note', t('route.legend.driverNote')));
  } else {
    const row = h('div', 'rp-lg-row');
    const sw = h('i', 'rp-lg-sw');
    sw.style.background = PLAIN;
    row.append(sw, h('span', '', s.fromAlt ? t('route.alt.name', { n: s.fromAlt }) : t('route.legend.route')));
    lg.append(row);
  }
  for (const a of otherRoutes(s)) {
    const row = h('div', 'rp-lg-row');
    const sw = h('i', 'rp-lg-sw rp-lg-sw--thin');
    sw.style.background = a.colour;
    row.append(sw, h('span', '', a.name));
    lg.append(row);
  }
  const bands = p.ov.surfaceBands();
  if (bands) {
    lg.append(h('div', 'rp-lg-h rp-lg-h--sub', t('route.legend.surface')));
    const row = h('div', 'rp-lg-swatches');
    bands.forEach((b, k) => {
      if (b > s.threshold + 1e-9) return;
      const c = SURFACE_PALETTE[k + 1];
      const item = h('span', 'rp-lg-row');
      const sw = h('i', 'rp-lg-sw');
      sw.style.background = `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${(c[3] / 255).toFixed(2)})`;
      item.append(sw, h('span', '', `≤ ${Math.round(b * 100)} %`));
      row.append(item);
    });
    lg.append(row);
  }
  const v = p.weight.view;
  if (v.on && v.mode === 'rows' && s.highlight.length) {
    lg.append(h('div', 'rp-lg-h rp-lg-h--sub', t('route.legend.rows')));
    for (const k of s.highlight) {
      const c = HIGHLIGHT_PALETTE[k.slot + 1] ?? HIGHLIGHT_PALETTE[1];
      const row = h('div', 'rp-lg-row');
      const sw = h('i', 'rp-lg-sw');
      sw.style.background = `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${(c[3] / 255).toFixed(2)})`;
      const parent = k.note ?? k.band;
      const mm = methodFor(s.inputs.presetId, null);
      const ex = k.except !== undefined && typeof mm !== 'string' ? routePreset(mm.preset)?.rows[k.row]?.except?.[k.except]?.label : undefined;
      row.append(sw, h('span', '', ex ? t('route.mg.aria.except', { label: ex, row: parent }) : parent));
      lg.append(row);
    }
    lg.append(h('p', 'rp-lg-note', t('route.legend.rowsThin')));
    if (v.error) lg.append(h('p', 'rp-lg-note', t('route.mg.hlRefused', { reason: v.error })));
  } else if (p.ov.weightHeld() && p.ov.has('rp-weight')) {
    const held = p.ov.weightHeld()!;
    const cost = held.mode === 'cost', cause = held.mode === 'cause';
    if (v.stale) { lg.append(h('div', 'rp-lg-h rp-lg-h--sub', t('route.insp.weightLoading'))); showLegend(p, true); return; }
    lg.append(h('div', 'rp-lg-h rp-lg-h--sub', t(cause ? 'route.insp.legendCause' : cost ? 'route.insp.legendCost' : 'route.insp.legend')));
    if (cause) {
      for (const x of (held.src as WeightImage).cause?.present ?? []) {
        const row = h('div', 'rp-lg-row');
        const sw = h('i', 'rp-lg-sw');
        sw.style.background = x.colour;
        row.append(sw, h('span', '', t(x.labelKey)), h('span', 'rp-lg-pct', x.share < 0.01 ? '< 1 %' : `${Math.round(x.share * 100)} %`));
        lg.append(row);
      }
      if ((held.src as WeightImage).cause?.barrier) {
        const row = h('div', 'rp-lg-row');
        row.append(h('i', 'rp-lg-sw rp-lg-sw--hatch'), h('span', '', t('route.insp.legend.blocked')));
        lg.append(row);
      }
      lg.append(h('p', 'rp-lg-note', t('route.insp.legendCauseNote')));
      showLegend(p, true);
      return;
    }
    const bar = h('div', 'rp-lg-ramp');
    const rgba = (c: readonly number[]) => `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${Math.max(0.35, c[3] / 255).toFixed(2)})`;
    const ramp = cost ? COST_PALETTE.slice(1, COST_BARRIER) : WEIGHT_PALETTE.slice(1, WEIGHT_BARRIER);
    bar.style.background = `linear-gradient(to right, ${ramp.map(rgba).join(', ')})`;
    const ticks = h('div', 'rp-lg-ticks');
    for (const x of cost ? ['×1', '×1.5', '×2', '×3+'] : ['×1', '×10', '×100', '×1000+']) ticks.append(h('span', '', x));
    const row = h('div', 'rp-lg-row');
    row.append(h('i', 'rp-lg-sw rp-lg-sw--hatch'), h('span', '', t('route.insp.legend.blocked')));
    lg.append(bar, ticks, row);
  }
  showLegend(p, true);
}

function onHover(e: MapPointerEvent): void {
  const p = pane;
  if (!p || !state.map) return;
  const tip = p.tip;
  if (state.routePick || !p.session.result) { tip.hidden = true; p.inspector.hide(); return; }
  const hole = p.ov.surfaceHole([e.lngLat.lng, e.lngLat.lat]);
  if (p.inspector.on || hole) { tip.hidden = true; p.inspector.hover(e, hole); return; }
  p.inspector.hide();
  if (!p.ov.has('rp-route')) { tip.hidden = true; return; }
  const f = p.ov.routeFeatureAt(e.point);
  const pr = f?.properties as { mi0?: number; mi1?: number; costX?: number; driver?: string; usdNom?: number } | undefined;
  if (!pr || pr.mi0 === undefined || pr.mi1 === undefined) { tip.hidden = true; return; }
  const c = p.session.result.cost, nom = pr.usdNom ?? 0;
  const short = pr.mi1 - pr.mi0 < 5;
  const mi = (v: number) => (short ? v.toFixed(1) : String(Math.round(v)));
  tip.textContent = t('route.hover', {
    mi0: mi(pr.mi0), mi1: mi(pr.mi1), x: (pr.costX ?? 1).toFixed(2),
    driver: pr.driver ? t(categoryLabelKey(pr.driver)) : t('route.hover.noDriver'),
    usd: p.ctx.money(nom * (c.totalNominal ? c.total2025 / c.totalNominal : 1), nom),
  });
  tip.style.left = `${e.point.x + 14}px`;
  tip.style.top = `${e.point.y + 14}px`;
  tip.hidden = false;
}

// ─── cell inspector calls ────────────────────────────────────────────────────

function syncInspectControls(p: Pane, root: ParentNode = p.main): void {
  const btn = root.querySelector<HTMLButtonElement>('.rp-insp');
  if (btn) { btn.setAttribute('aria-checked', String(p.inspector.on)); btn.classList.toggle('rp-chip--on', p.inspector.on); }
  const box = root.querySelector<HTMLButtonElement>('.rp-wt');
  const v = p.weight.view;
  if (box) {
    box.setAttribute('aria-checked', String(v.on));
    box.disabled = v.loading;
    box.textContent = t(v.loading || v.stale ? 'route.insp.weightLoading' : 'route.insp.weight');
    box.title = v.error ?? '';
  }
  const modes = root.querySelector<HTMLElement>('.rp-wtmode');
  if (modes) {
    modes.hidden = !v.on;
    for (const r of modes.querySelectorAll<HTMLButtonElement>('button')) {
      r.setAttribute('aria-checked', String(r.dataset.mode === v.mode));
      if (r.dataset.mode === 'rows') r.disabled = p.session.highlight.length === 0;
    }
  }
  p.ov.dimWeight(v.stale);   // dimmed while stale, so the previous mode's colours are not read as the new one's
}

/** The inspect request for the shown result's inputs, or null. */
function inspectRequest(p: Pane, lngLat: [number, number]): InspectRequest | null {
  const s = p.session, inp = s.resultInputs ?? s.inputs;
  const req = requestFor(inp, { patch: inp.patch, profile: false, alternatives: 0, surface: false });
  if (typeof req === 'string') return null;
  return {
    lngLat, preset: req.preset, lineType: req.lineType, ...(req.presetPatch ? { presetPatch: req.presetPatch } : {}),
    from: req.from, to: req.to, ...(s.result?.bufferM ? { bufferM: s.result.bufferM } : {}),
    ...(req.uploads ? { uploads: req.uploads } : {}),
  };
}

/** The tap is on a hole in the drawn similar-cost areas (the route pane reads that cell). */
function holeTap(p: Pane, e: MapPointerEvent): boolean {
  return !!state.map && !state.routePick && !!p.session.result && p.ov.surfaceHole([e.lngLat.lng, e.lngLat.lat]);
}

/** A click or tap with Inspect on (or on a hole in the similar-cost areas): pin the cell's card. */
function onTap(e: MapPointerEvent): void {
  const p = pane, map = state.map;
  if (!p || !map || state.routePick || !p.session.result) return;
  p.inspector.tap(e, holeTap(p, e));
}

/** Highlighted rows belong to a base preset: another base clears them (Save as custom keeps the base). */
function syncHighlightBase(p: Pane): void {
  const base = baseOf(p.session.inputs.presetId);
  if (base === p.hlBase) return;
  p.hlBase = base;
  if (p.session.highlight.length) p.weight.highlight([]);
}

// ─── RouteTabContext ─────────────────────────────────────────────────────────

function makeContext(p: Pane): RouteTabContext {
  const s = p.session;
  const live = () => pane === p;
  return {
    session: s,
    money: (usd2025, usdPreset) => fmtMoney(s.dollars === 'y2025' ? usd2025 : usdPreset),
    setColourMode(m) {
      s.colour = m;
      rememberPrefs(p);
      if (live() && s.result) p.ov.recolour(routeFeatures(s.result, m));
      renderLegend(p);
    },
    setProfileMarker(mi, label) {
      p.markerAt = mi === null ? null : { mi, label };
      if (live()) drawMarker(p);
    },
    showCrossings(kinds, onOff) {
      const set = new Set(s.crossingKinds);
      for (const k of kinds) if (onOff) set.add(k); else set.delete(k);
      s.crossingKinds = [...set];
      if (live() && p.ov.has('rp-cross')) drawCrossings(p);   // re-added with the new filter
    },
    fitMiles(mi0, mi1) {
      const r = s.result;
      if (r) fitLine(slicePath(r.path, Math.max(0, mi0 / r.lengthMi), Math.min(1, mi1 / r.lengthMi)));
    },
    fitPoints(lngLats) { fitLine(lngLats); },
    listExactCrossings() { void listExact(p); },
    setThreshold(th: SurfaceThreshold) {
      s.threshold = th;
      if (live()) drawSurface(p);
    },
    showSurface(onOff) {
      s.showSurface = onOff;
      rememberPrefs(p);
      if (live()) drawSurface(p);
    },
    findAlternatives() { void findAlternatives(p); },
    makeAltResult(i) {
      if (!showAlternative(s, i)) return;
      p.markerAt = null;
      drawResult(p);
      renderMain(p, true);
      renderStrip(p);
    },
    async resolve(patch) {
      s.inputs.patch = patch;
      if (live()) p.inputs.renderTerms();
      await solve(p, { patch, profile: true, alternatives: 0, surface: false });
    },
    runSolves(specs, onEach) {
      let stopped = false;
      const inp = s.resultInputs ?? s.inputs;
      if (p.weight.fetching) p.slot.cancel();   // the overlay's fetch gives way and is asked again after the run
      const done = (async () => {
        for (let i = 0; i < specs.length && !stopped && live(); i++) {
          const req = requestFor(inp, specs[i]);
          if (typeof req === 'string') { onEach(i, null, req); continue; }
          const out = await p.slot.run(req);
          if (stopped || !live()) return;
          if (out.ok) onEach(i, out.result);
          else { onEach(i, null, out.reason); if (out.reason === 'cancelled') return; }
        }
      })();
      return { cancel() { stopped = true; p.slot.cancel(); }, done };
    },
    setGhost(path) {
      if (!live()) return;
      p.ov.ghost(path);
    },
    setTall(onOff) { setPaneFloor('route', onOff ? ROUTE_TALL_PX : 0); },
    setMethodErrors(n) { if (live()) p.inputs.setErrors(n); },
    rerender() { if (live()) { syncHighlightBase(p); renderMain(p, true); renderActions(p); renderStrip(p); } },
    previewPatch(patch) { if (live()) { p.inputs.renderTerms(); p.weight.edited(patch); } },
    highlightRows(picks) { if (live()) p.weight.highlight(picks); },
  };
}

/** "List crossings by name": exact crossings of the shown result, kept while it is shown. */
async function listExact(p: Pane): Promise<void> {
  const s = p.session, r = s.result, settle = startExact(s);
  if (!r || !settle) return;
  p.ctx.rerender();
  const out = await exactCrossings({
    polylines: [(r.path.coordinates as LngLat[]).map(([lng, lat]) => albersForward(lng, lat))],
    lengthsMi: [r.lengthMi],
  });
  if (pane !== p) return;
  if (!settle(out)) return;
  drawCrossings(p);
  p.ctx.rerender();
}

/** One solve with similar-cost areas + 3 alternatives for the shown result's inputs;
 *  only alternatives, surface, altFound and altSkipped are merged into the result. */
async function findAlternatives(p: Pane, count = p.prefs.altCount): Promise<void> {
  const s = p.session, shown = s.result, base = lowestScore(s), inp = s.resultInputs;
  if (!base || !inp || s.altsSolving) return;
  const req = requestFor(inp, { patch: inp.patch, profile: false, alternatives: count, surface: true });
  if (typeof req === 'string') { s.altsError = req; p.ctx.rerender(); return; }
  req.altStretch = s.altStretch;
  p.slot.cancel();
  s.altsSolving = true;
  s.altsError = null;
  renderMain(p, true);
  const out = await p.slot.run(req);
  if (pane !== p) return;
  s.altsSolving = false;
  if (s.result !== shown) return;   // a newer result replaced the one these belong to
  if (out.ok) {
    alternativesFound(s, out.result);   // new alternatives: back to the lowest-score route
    drawResult(p);
  } else if (out.reason !== 'cancelled') {
    s.altsError = out.reason;
  }
  renderMain(p, true);
}

// ─── the map chat (planRoute) ────────────────────────────────────────────────

type ChatOutcome = Outcome<RouteSummary>;
const refuse = (reason: string): ChatOutcome => ({ ok: false, reason });
const BUSY = 'a route is being solved; try again when it finishes';
const REPLACED = 'the visitor started another route';
const CLOSED = 'the route panel was closed';

/** The method's preset (a saved method's own), for its line types; undefined when it is not usable. */
function sessionPreset(presetId: string) {
  if (!presetId.startsWith('custom:')) return routePreset(presetId);
  const c = presetStore.list().find((x) => `custom:${x.id}` === presetId);
  return c?.status === 'ok' ? c.preset : undefined;
}
/** The method's label as the panel lists it: a saved method by its own name. */
function methodLabelOf(presetId: string): string {
  if (presetId.startsWith('custom:')) return presetStore.list().find((x) => `custom:${x.id}` === presetId)?.name ?? presetId;
  const b = routePreset(presetId);
  return b ? presetLabel(b) : presetId;
}
/** An end for the chat's summary: an OpenStreetMap name never reaches the model (a visitor's route recalled). */
const chatEnd = (re: RouteInputs['a']): ChatRouteEnd =>
  ({ name: re?.hit?.source === 'osm' ? null : re?.hit?.name ?? null, kv: re?.hit?.maxKv ?? null, lngLat: re?.lngLat ?? [0, 0] });

/** The shown route as the chat's summary; `extra` notes go first (≤ 3 notes, the estimate-range one kept last). */
function summaryOf(p: Pane, extra: string[] = []): ChatOutcome {
  const s = p.session, r = s.result, inp = s.resultInputs;
  if (!r || !inp) return refuse('no route yet');
  // The Cost tab's preset, so the drivers are the Cost tab's lines.
  const preset = routePreset(r.preset.id) ?? routePreset(r.cost.preset) ?? ROUTE_PRESETS[0];
  const out = chatSummary(r, preset, methodLabelOf(inp.presetId), chatEnd(inp.a), chatEnd(inp.b));
  if (extra.length) {
    const last = out.notes[out.notes.length - 1];
    out.notes = [...[...extra, ...out.notes.slice(0, -1)].slice(0, 2), last];
  }
  return { ok: true, result: out };
}

const isBusy = (p: Pane) => p.session.status.kind === 'solving' || p.session.altsSolving || p.slot.busy;

const inBox = (lng: number, lat: number) => lng >= -125 && lng <= -66 && lat >= 24 && lat <= 50;

/** Busy for the chat: the overlay's own fetch does not count, a solve replaces it and it is asked again afterwards. */
const chatBusy = (p: Pane) => isBusy(p) && (p.session.status.kind === 'solving' || !!p.session.altsSolving || !p.weight.fetching);

type EndPlan = { at: [number, number] } | { hit: SnapHit; note?: string };

/** One end of the request → where it goes, or a refusal (end resolution rule). */
function planEnd(end: End, v: string | [number, number], idx: SubstationIndex | null, kv: number): EndPlan | string {
  if (Array.isArray(v)) {
    const [x, y] = v;
    if (v.length !== 2 || !Number.isFinite(x) || !Number.isFinite(y)) return `end ${end}: give [lng, lat]`;
    if (y >= -125 && y <= -66 && x >= 24 && x <= 50) return `end ${end} looks like [lat, lng]; give [lng, lat]`;
    if (!inBox(x, y)) return `end ${end} is outside the contiguous US (routing covers lng -125…-66, lat 24…50)`;
    return { at: [x, y] };
  }
  const q = v.trim().toLowerCase();
  const asked = cleanName(v.trim()) ?? '';
  if (!idx || q.length < 2) return `end ${end}: give a substation name or [lng, lat]`;
  const floor = kvFloor(kv);
  const exact = idx.subs.filter((x) => !x.isPlaceholder && x.lname === q);
  const toHit = (x: (typeof exact)[number]): SnapHit =>
    ({ id: x.id, name: x.name, lngLat: [x.lng, x.lat], maxKv: x.maxKv, kvUnknown: x.maxKv === null, distanceKm: NaN, states: x.states, ba: x.ba, source: 'hifld' });
  if (exact.length === 1) {
    const x = exact[0];
    if (x.maxKv !== null && x.maxKv >= floor) return { hit: toHit(x) };
    return { hit: toHit(x), note: x.maxKv === null ? `end ${end}: the substation's kV is unknown` : `end ${end}: the substation is below the line type's kV` };
  }
  const cands = (exact.length > 1 ? exact.slice(0, 5).map(toHit) : searchSubstations(idx, q, kv, 5)).map((c) =>
    `${cleanName(c.name) ?? '?'} (${c.maxKv === null ? 'kV unknown' : `${Math.round(c.maxKv)} kV`}${c.states.length ? `, ${c.states.join('/')}` : ''})`);
  if (!cands.length) return `no substation is named "${asked}" (end ${end}); ask the visitor for another name or a point`;
  return `ambiguous end ${end} "${asked}": ${exact.length > 1 ? `${exact.length} substations have this name` : 'no exact name match'}; ask the visitor which: ${cands.join('; ')}`;
}

const DECLINED = 'the visitor declined the route usage notice; no route was planned';

/** The map chat's planRoute. Shows the route usage notice first when the pane is not open (Cancel refuses).
 *  Opens the pane in the background (Ask stays in view, no focus move), refuses while a
 *  solve of ours runs (the cell-weight fetch gives way), solves on the visitor's path (then findAlternatives with the chat's count, ≤ 2), refuses
 *  when a visitor solve replaced its call, cancels on Stop only while its own call is in flight, and with no
 *  ends summarises the shown route. Routing refusals from the engine pass through. */
export async function routeForChat(req: ChatRouteRequest, signal?: AbortSignal): Promise<ChatOutcome> {
  const hasFrom = req.from !== undefined, hasTo = req.to !== undefined;
  if (hasFrom !== hasTo) return refuse('give both from and to, or neither to recall the shown route');
  if (!hasFrom) {
    if (!pane) return refuse('no route yet');
    return chatBusy(pane) ? refuse(BUSY) : summaryOf(pane);
  }
  if (signal?.aborted) return refuse('cancelled');
  if (!noticeAccepted('route', ROUTE_NOTICE_VERSION)) {
    if (!(await showNotice('route'))) return refuse(DECLINED);
    if (signal?.aborted) { forgetNotice('route'); return refuse('cancelled'); }
  }
  if (!pane) pane = createPane(true);
  else openPane('route', dispose, undefined, { background: true });
  const p = pane, s = p.session;
  const busy = () => chatBusy(p);
  if (busy()) return refuse(BUSY);

  // Line type first: the kV floor of a named end follows it.
  const preset = sessionPreset(s.inputs.presetId) ?? ROUTE_PRESETS[0];
  const lineType = req.lineType ?? s.inputs.lineType;
  if (!(lineType in preset.line_types)) return refuse(`unknown line type "${cleanName(lineType)}"; use one of: ${Object.keys(preset.line_types).join(', ')}`);
  const kv = preset.line_types[lineType].kv.value;

  let idx: SubstationIndex | null = null;
  if (typeof req.from === 'string' || typeof req.to === 'string') {
    const o = await p.inputs.substationIndex();
    if (!o.ok) return o;
    if (pane !== p) return refuse(CLOSED);
    idx = o.result;
  }
  const a = planEnd('A', req.from!, idx, kv), b = planEnd('B', req.to!, idx, kv);
  if (typeof a === 'string') return refuse(a);
  if (typeof b === 'string') return refuse(b);
  if (busy()) return refuse(BUSY);

  // Place the ends without making the chat's choices the visitor's defaults.
  p.chatDriving = true;
  try {
    if (lineType !== s.inputs.lineType) p.chatLineType = lineType;
    s.inputs.lineType = lineType;
    p.inputs.refresh();
    for (const [end, plan] of [['A', a], ['B', b]] as const) {
      // The chat snaps to HIFLD only (its summary may carry HIFLD names alone) and starts each end on Auto.
      if ('at' in plan) await p.inputs.setEnd(end, plan.at, { resetTerm: true, osm: false });
      else await p.inputs.setEndHit(end, plan.hit, { resetTerm: true });
      if (pane !== p) return refuse(CLOSED);
    }
  } finally { p.chatDriving = false; }
  if (busy()) return refuse(BUSY);
  if (signal?.aborted) return refuse('cancelled');

  const before = p.call;
  const solving = solve(p, { patch: s.inputs.patch, profile: true, alternatives: 0, surface: false });
  if (p.call === before) { await solving; return refuse(s.status.kind === 'error' ? s.status.reason : t('route.err.ends')); }
  const my = p.call;
  const onAbort = () => { if (pane === p && p.call === my) p.slot.cancel(); };
  signal?.addEventListener('abort', onAbort);
  try {
    const landed = await solving;
    if (pane !== p) return refuse(CLOSED);
    if (p.call !== my) return refuse(REPLACED);
    if (!landed) {
      if (signal?.aborted) return refuse('cancelled');
      return refuse(p.refineError ?? (s.status.kind === 'error' ? s.status.reason : 'cancelled'));
    }
    const notes = [a, b].flatMap((x) => ('note' in x && x.note ? [x.note] : []));
    const n = Math.min(Math.max(0, Math.floor(req.alternatives ?? 0)), 2);
    if (n > 0 && s.result?.routeCost !== null) {
      await findAlternatives(p, n);
      if (pane !== p) return refuse(CLOSED);
      if (p.call !== my) return refuse(REPLACED);
      if (signal?.aborted) return refuse('cancelled');
      if (s.altsError) notes.push(`alternatives: ${s.altsError}`);
    }
    return summaryOf(p, notes);
  } finally { signal?.removeEventListener('abort', onAbort); }
}

on('lang:changed', () => {
  const p = pane;
  if (!p) return;
  renderMain(p, true);
  renderActions(p);
  renderStrip(p);
  renderLegend(p);
  if (p.session.result) drawAlternatives(p);
  p.inspector.relabel();
});

/** Test hook: the open pane's session and context (undefined when closed). */
export function _pane(): { session: RouteSession; ctx: RouteTabContext; repaintMs: number | null } | undefined {
  return pane ? { session: pane.session, ctx: pane.ctx, repaintMs: pane.weight.repaintMs } : undefined;
}
