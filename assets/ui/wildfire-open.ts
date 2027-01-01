// ─── The wildfire views and the switch between them ─────────────────────────
// Past, Present and Near-term are sets of layers, each with one table. openWildfireView(id) switches this file's
// layers to the view's set in one undo step and one link write, then opens the view's table and fits the map, above
// the drawer, to the rows that table shows: always with `alwaysFit` (the Tools menu), else only when none of them lies
// in the part of the map the drawer leaves free. Layers outside the list, Fire: Incidents among them, stay as they
// are. A view exists once the registry holds its table's layer, so a production build has none, and a layer the
// registry does not hold yet is passed over. The link carries the layers, not the open table.
// A view that turns the board on also hides its small fires (`small != true`), when the board has no condition; one
// without the board removes that condition, when it is the board's only one. Both are part of the switch's one step.
// hidesSmall(conds) says whether a `where` hides them.
// Deps: ../state.js, ../state-bus.js (emit 'url:write'), ../undo.js (asOwnStep), ../visibility.js (setLayerVisibility),
//       ../filters.js (setWhere), src/registry/condition-compile.js (type),
//       ./table-open.js (openTable), ./drawer.js (drawerPadding, paneOpen; dynamic: the drawer's chunk),
//       ../query/dataset-query.js (query; dynamic: out of the boot bundle), ../sandbox/geo-kit.js (bbox),
//       src/registry (layerById).
// Loaded by: ui-menubar.ts (Tools ▸ Wildfire), wildfire-strip.ts (the view buttons), popup.ts (dynamic).

import { state } from '../state.js';
import { emit } from '../state-bus.js';
import { asOwnStep } from '../undo.js';
import { setLayerVisibility } from '../visibility.js';
import { setWhere } from '../filters.js';
import type { Condition } from '../../src/registry/condition-compile.js';
import { openTable } from './table-open.js';
import { bbox } from '../sandbox/geo-kit.js';
import { layerById } from '../../src/registry/index.js';

export interface WildfireView { id: string; labelKey: string; layers: string[] }   // layers[0] has the view's table

const VIEWS: WildfireView[] = [
  { id: 'past', labelKey: 'wf.view.past', layers: ['fire-history-lines', 'fire-history-fires'] },
  { id: 'present', labelKey: 'wf.view.present', layers: ['wildfire-board', 'wildfire-live'] },
  { id: 'ahead', labelKey: 'wf.view.ahead', layers: ['wildfire-ahead', 'wildfire-board'] },
];
const SWITCHED = [...new Set(VIEWS.flatMap(v => v.layers))];

/** The views this build has, in time order. */
export const wildfireViews = (): WildfireView[] => VIEWS.filter(v => layerById(v.layers[0]));

/** The view a layer's table belongs to. */
export const viewOfTable = (layerId: string): WildfireView | undefined =>
  wildfireViews().find(v => v.layers[0] === layerId);

const BOARD = 'wildfire-board';
const SMALL: Condition = { field: 'small', op: '!=', value: true };

/** Whether a `where` of the board hides its small fires. */
export const hidesSmall = (conds: readonly Condition[]): boolean => conds.some(c => c.field === 'small'
  && (c.op === '!=' && c.value === true || c.op === '=' && c.value === false));

/** Whether the board's only condition is the opening filter. */
const opensOnly = ([c, ...rest]: readonly Condition[] = []): boolean =>
  !!c && !rest.length && c.field === SMALL.field && c.op === SMALL.op && c.value === SMALL.value;

let calls = 0;   // a later call overtakes a fit still to come

type Box = number[];   // [west, south, east, north]

export async function openWildfireView(id: string, alwaysFit = false): Promise<void> {
  const view = wildfireViews().find(v => v.id === id);
  if (!view) return;
  const call = ++calls;
  const turned = SWITCHED.filter(l => layerById(l) && !!state.layerVisibility[l] !== view.layers.includes(l));
  const board = view.layers.includes(BOARD);
  const lifts = !board && state.mapReady && opensOnly(state.where[BOARD]);
  if (lifts) setWhere(BOARD, []);   // before the board's off call, which repaints its row
  // An off call for a layer already off cancels its return after old data (../live/freshness-gate.ts).
  for (const l of SWITCHED) if (layerById(l) && !view.layers.includes(l) && !state.layerVisibility[l]) setLayerVisibility(l, false, false);
  if ((turned.length || lifts) && state.mapReady) asOwnStep(() => {
    if (board && turned.includes(BOARD) && !state.where[BOARD]?.length) setWhere(BOARD, [SMALL]);
    for (const l of turned) setLayerVisibility(l, view.layers.includes(l), false);
    emit('url:write');
  });
  await openTable({ layerId: view.layers[0] });
  await fitRows(view.layers[0], call, alwaysFit);
}

/** Fit the map to the rows the view's table shows. */
async function fitRows(layerId: string, call: number, alwaysFit: boolean): Promise<void> {
  if (call !== calls) return;
  const q = await import('../query/dataset-query.js').catch(() => null);
  const answer = await q?.query(layerId, { asDrawn: true });
  if (!answer?.ok) return;
  const boxes = answer.result.rows
    .map(r => bbox((r.feature as GeoJSON.Feature<GeoJSON.Polygon>).geometry)).filter(b => b !== null);
  await fit(layerId, call, boxes, 9, !alwaysFit);
}

/** Fit the map to `boxes` above the drawer, while `layerId`'s table is open and no later call has come.
 *  `unlessInView`: leave the camera when one of the boxes meets the part of the map that is free. */
async function fit(layerId: string, call: number, boxes: Box[], maxZoom: number, unlessInView = false): Promise<void> {
  if (call !== calls || !boxes.length) return;
  const drawer = await import('./drawer.js').catch(() => null);
  if (!drawer || call !== calls || !drawer.paneOpen('table')
    || document.querySelector<HTMLElement>('.table-drawer')?.dataset.layer !== layerId) return;
  const padding = drawer.drawerPadding();
  if (unlessInView && anyInView(boxes, padding)) return;
  const [w, s, e, n] = around(boxes);
  state.map?.fitBounds([[w, s], [e, n]], { padding, maxZoom, duration: 600 });
}

type Padding = { top: number; left: number; right: number; bottom: number };

const around = (boxes: Box[]): Box =>
  boxes.reduce((a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])]);

/** Whether a box meets the map container inset by `padding`, its four corners turned to lng/lat. */
function anyInView(boxes: Box[], padding: Padding): boolean {
  const map = state.map;
  if (!map) return false;
  const { clientWidth: width, clientHeight: height } = map.getContainer();
  const xs = [padding.left, width - padding.right], ys = [padding.top, height - padding.bottom];
  const [w, s, e, n] = around(xs.flatMap(x => ys.map(y => {
    const { lng, lat } = map.unproject([x, y]);
    return [lng, lat, lng, lat];
  })));
  return boxes.some(b => b[0] <= e && b[2] >= w && b[1] <= n && b[3] >= s);
}
