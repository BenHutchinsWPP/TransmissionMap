// ─── Map selection tool: the Select card (lazy chunk) ────────────────────────
// Role: a card on the map with Rectangle / Lasso, Touching / Inside and a layer
//       list. A shape dragged on the map fills the app's one selection
//       (state.sel) with the drawn features in it.
//   toggleSelectTool(opener?)  open the card with the shape armed, or close it;
//       closing returns focus to `opener` and keeps the selection.
// Flow: armed (captureMapDrag holds the map's drags) → a drag's outline, turned
//   to lng/lat at once → the view's tiles → pickInRings → one commitSelection()
//   → disarmed, so the next drag pans the map. None found, or more than
//   MAX_SELECTION_IDS: the card says so, the selection stays, the shape stays
//   armed. One read counts at a time: a newer shape, a map move, a layer switch,
//   an applied view, disarming, closing or another change of state.sel drops the one under way.
// Result: after the status line, select-results.ts draws state.sel (repainted on
//   url:write, view:applied and lang:changed); a commit scrolls the card to it.
// Highlight: while the card is open, the drawn pieces of the selected features
//   are lit (owner 'select'), taking the highlight on opening and when the
//   selected ids change. After a map move, a layer switch or another change of
//   the view, and when the map was still loading, they are lit anew once the
//   map is idle, unless another owner holds the highlight by then.
//   Closing the card or clearing the selection removes it.
// Esc: cancels a drag, else disarms, else closes the card; an open menu or
//   dialog, the drawer and text fields keep their own Esc.
// The shape, rule and layer choice last for the page visit: not in the link,
// not in Undo. Fixed strings carry data-i18n* keys (ui.ts's lang:changed
// handler re-translates them); the layer list, the status line and the result
// part are redrawn here.
// Deps: state.ts, state-bus.ts (on), map-input.ts (captureMapDrag), tool-mode.ts
//       (toolHooks), query/shape-pick.ts, query/area-pick.ts, query/dataset-query.ts
//       (pickableLayers, drawnPieces), highlights.ts, panel-mirror.ts (commitSelection),
//       drawer.ts (mapIdle), select-results.ts (selectionResults), utils/utils-dom.ts, src/registry (layerById, MAX_SELECTION_IDS), i18n (t).
// The top bar's #selectBtn, where the page has it, is aria-pressed while the
// card is open.
// Loaded by: ui-menubar.ts (import() on the Select button and Tools ▸ Select).

import { state } from '../state.js';
import { on } from '../state-bus.js';
import { captureMapDrag } from '../map-input.js';
import { toolHooks } from '../tool-mode.js';
import { outline, worldRings, type PickRule, type ShapeKind, type XY } from '../query/shape-pick.js';
import { pickInRings } from '../query/area-pick.js';
import { drawnPieces, pickableLayers } from '../query/dataset-query.js';
import { setHighlightFeatures, clearHighlights, highlightOwner } from '../highlights.js';
import { commitSelection } from './panel-mirror.js';
import { mapIdle } from './drawer.js';
import { selectionResults } from './select-results.js';
import { ht, hx } from '../utils/utils-dom.js';
import { layerById } from '../../src/registry/index.js';
import { MAX_SELECTION_IDS } from '../../src/registry/view-validate.js';
import { t } from '../../src/i18n/index.js';
import './select-tool.css';

type Message = () => string[];   // the status line's sentences, in the current language

const SVG = 'http://www.w3.org/2000/svg';
const KEEPS_ESC = '.table-drawer, textarea, [contenteditable], input:not([type=radio]):not([type=checkbox]):not([type=range])';

let kind: ShapeKind = 'rect';
let rule: PickRule = 'touching';
let layer = '';                  // '' = all shown layers

let card: HTMLElement | null = null;
let opener: HTMLElement | null = null;
let layerSelect: HTMLSelectElement;
let listed = '';                 // the options in layerSelect, as text
let statusLine: HTMLElement;
let message: Message = () => [];
let results: ReturnType<typeof selectionResults>;

let capture: ReturnType<typeof captureMapDrag> | null = null;   // set while a shape is armed
let path: SVGPathElement;
let points: XY[] | null = null;  // the drag under way
let reading = 0;                 // the read that may still commit
let marking = 0;                 // the highlight run that may still draw
let marked = '';                 // the selected ids last lit for a change, as text
let waiting = false;             // a redraw waits for the map to be idle

const title = (id: string) => t(layerById(id)!.titleKey);
const prompt: Message = () => [t(pickableLayers().length ? 'sel.drag' : 'sel.noLayers')];
const selecting: Message = () => [t('sel.selecting')];

function say(m: Message) {
  message = m;
  const text = m().join('\n');
  if (statusLine.textContent !== text) statusLine.textContent = text;
}

function refreshLayers() {
  const options = [['', t('sel.allLayers')], ...pickableLayers().map(id => [id, title(id)])];
  if (String(options) !== listed) {
    listed = String(options);
    layerSelect.replaceChildren(...options.map(([value, text]) => hx('option', { value }, text)));
  }
  layerSelect.value = options.some(([id]) => id === layer) ? layer : '';
  say(message);
}

// ── arming and drawing ───────────────────────────────────────────────────────
function paintShapes() {
  for (const b of card!.querySelectorAll<HTMLElement>('.stl-shape')) {
    b.setAttribute('aria-pressed', String(!!capture && b.dataset.kind === kind));
  }
}

function arm(k: ShapeKind) {
  kind = k;
  dropRead();
  if (!capture) {
    capture = captureMapDrag({ start: p => { points = [p]; }, move, end, cancel: cancelDrag });
    const svg = document.createElementNS(SVG, 'svg');
    svg.setAttribute('class', 'stl-outline');
    path = document.createElementNS(SVG, 'path');
    svg.append(path);
    capture.overlay.append(svg);
  }
  paintShapes();
  say(prompt);
}

function disarm() {
  dropRead();
  cancelDrag();
  capture?.release();
  capture = null;
  paintShapes();
  say(() => []);
}

/** The outline stays in the overlay, emptied: a touch's events go to the elements it began on. */
function cancelDrag() {
  points = null;
  path?.setAttribute('d', '');
}

function move(p: XY) {
  if (!points) return;
  points.push(p);
  const shape = outline(kind, points);
  if (shape) dropRead();
  path.setAttribute('d', shape ? `M${shape.map(q => q.join(' ')).join('L')}Z` : '');
}

function end(p: XY) {
  if (!points) return;
  const shape = outline(kind, [...points, p]);
  cancelDrag();
  const rings = shape && worldRings(shape.map((q): XY => {
    const { lng, lat } = state.map!.unproject(q);
    return [lng, lat];
  }));
  if (rings) void select(rings);
}

// ── reading and committing ───────────────────────────────────────────────────
function dropRead() {
  reading++;
  if (message === selecting) say(prompt);
}

async function select(rings: XY[][]) {
  dropRead();
  const layers = layerSelect.value ? [layerSelect.value] : pickableLayers();
  if (!layers.length) { say(prompt); return; }
  const run = reading, pickRule = rule, before = state.sel, map = state.map!;
  const dropped = () => {
    if (run === reading && state.sel !== before) dropRead();
    return run !== reading;
  };
  say(selecting);
  if (!map.areTilesLoaded()) {
    await mapIdle();
    if (dropped()) return;
    if (!map.areTilesLoaded()) { say(() => [t('sel.tilesLoading')]); return; }
  }
  const { ids, total, failed } = await pickInRings(rings, pickRule, layers);
  if (dropped()) return;
  const notRead = () => failed.length ? [t('sel.notRead', { layers: failed.map(title).join(', ') })] : [];
  const report = (first: () => string) => say(() => [first(), ...notRead()]);
  if (!total) { report(() => t('sel.none')); return; }
  if (total > MAX_SELECTION_IDS) { report(() => t('sel.overCap', { n: total, max: MAX_SELECTION_IDS })); return; }
  const refused = commitSelection({ mode: before?.mode ?? 'keep', ids });
  if (refused) { report(() => refused); return; }
  disarm();
  say(notRead);
  card!.scrollTop = results.el.offsetTop;
}

// ── highlighting the selection ───────────────────────────────────────────────
const selected = () => Object.entries(state.sel?.ids ?? {}).filter(([, ids]) => ids.length);
const highlightFree = () => (highlightOwner() ?? 'select') === 'select';

/** Lights the selected features' drawn pieces, unless another owner has taken the highlight by then. */
async function mark() {
  const run = ++marking;
  const found = await Promise.allSettled(selected().map(([id, ids]) => drawnPieces(id, ids)));
  if (run !== marking || !highlightFree()) return;
  // Plain copies: a tile feature cannot be cloned to the map's worker.
  const pieces = found.flatMap(r => r.status === 'fulfilled' && r.value.ok
    ? r.value.result.map(({ geometry }): GeoJSON.Feature => ({ type: 'Feature', geometry, properties: {} }))
    : []);
  if (pieces.length) setHighlightFeatures(pieces, 'select'); else clearHighlights('select');
}

function markChanged() {
  const now = JSON.stringify(selected());
  if (now !== marked) {
    marked = now;
    // Changed ids take the highlight before the read, so an owner who takes it later keeps it.
    if (selected().length && highlightOwner() !== 'select') setHighlightFeatures([], 'select');
    void mark();
    if (state.map!.loaded()) return;
  }
  void markWhenIdle();
}

async function markWhenIdle() {
  if (waiting) return;
  waiting = true;
  await mapIdle();
  waiting = false;
  if (card && highlightFree()) void mark();
}

// ── the card ─────────────────────────────────────────────────────────────────
const pressButton = (pressed: boolean) =>
  document.getElementById('selectBtn')?.setAttribute('aria-pressed', String(pressed));

function shapeButton(k: ShapeKind) {
  const b = ht('button', 'stl-shape', `sel.${k}`);
  b.type = 'button';
  b.dataset.kind = k;
  b.addEventListener('click', () => arm(k));
  return b;
}

function ruleRadio(r: PickRule) {
  const input = hx('input', { type: 'radio', name: 'stl-rule', value: r });
  input.checked = r === rule;
  input.addEventListener('change', () => { rule = r; });
  return hx('label', { class: 'stl-rule' }, input,
    hx('span', {}, ht('span', 'stl-rule-name', `sel.${r}`), ht('span', 'stl-hint', `sel.${r}Hint`)));
}

const labelled = (key: string) => ({ 'aria-label': t(key), 'data-i18n-aria-label': key });

function onKey(e: KeyboardEvent) {
  if (e.key !== 'Escape' || e.defaultPrevented) return;
  if (document.querySelector('[role=menu]:not([hidden]), .color-menu:not([hidden]), .sel-menu, dialog[open]')) return;
  if (e.target instanceof Element && e.target.closest(KEEPS_ESC)) return;
  e.preventDefault();
  e.stopPropagation();
  if (points) cancelDrag();
  else if (capture) disarm();
  else close(true);
}

function open(from: HTMLElement | null) {
  const map = state.map;
  const host = document.querySelector('.map-container');
  if (!map || !host) return;
  if (state.measure.active) toolHooks.deactivateMeasure();
  if (state.editMode === 'edit') toolHooks.exitEdit();
  if (state.routePick) toolHooks.deactivateRoutePick();
  opener = from;

  const x = hx('button', { type: 'button', class: 'close-btn stl-close', ...labelled('common.close') }, '×');
  x.addEventListener('click', () => close(true));
  layerSelect = hx('select', { class: 'stl-layer', ...labelled('panel.layersButton') });
  layerSelect.addEventListener('change', () => { layer = layerSelect.value; });
  listed = '';
  statusLine = hx('div', { class: 'stl-status', role: 'status' });
  results = selectionResults(() => card!.querySelector<HTMLElement>('.stl-shape')!.focus({ preventScroll: true }));
  results.paint();
  card = hx('div', { class: 'select-tool', role: 'region', ...labelled('sel.tool') },
    hx('div', { class: 'stl-head' }, ht('span', 'stl-title', 'sel.tool'), x),
    hx('div', { class: 'stl-shapes' }, shapeButton('rect'), shapeButton('lasso')),
    hx('div', { class: 'stl-rules' }, ruleRadio('touching'), ruleRadio('inside')),
    layerSelect,
    statusLine,
    results.el,
    ht('div', 'stl-hint', 'sel.asDrawn'));
  host.append(card);
  pressButton(true);

  arm(kind);
  refreshLayers();
  marked = '';
  markChanged();
  map.on('movestart', dropRead);
  map.on('moveend', refreshLayers);
  map.on('moveend', markWhenIdle);
  document.addEventListener('keydown', onKey, { capture: true });
  card.querySelector<HTMLElement>('[aria-pressed=true]')!.focus({ preventScroll: true });
}

function close(refocus: boolean) {
  if (!card) return;
  disarm();
  state.map?.off('movestart', dropRead);
  state.map?.off('moveend', refreshLayers);
  state.map?.off('moveend', markWhenIdle);
  marking++;
  clearHighlights('select');
  document.removeEventListener('keydown', onKey, { capture: true });
  card.remove();
  card = null;
  pressButton(false);
  if (refocus) opener?.focus();
  opener = null;
}

export function toggleSelectTool(from: HTMLElement | null = null): void {
  if (card) close(true); else open(from);
}

toolHooks.deactivateSelect = () => close(false);
on('layer:visibility', () => { if (card) { dropRead(); refreshLayers(); void markWhenIdle(); } });
on('url:write', () => { if (card) { results.paint(); markChanged(); } });
on('lang:changed', () => { if (card) { refreshLayers(); results.paint(true); } });
on('view:applied', () => { if (card) { dropRead(); refreshLayers(); results.paint(); markChanged(); } });
