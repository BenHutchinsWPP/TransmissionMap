// ─── Map selection tool: what was selected (lazy, with select-tool.ts) ────────
// Role: the result part of the Select card, drawn from state.sel.
//   selectionResults(home) → { el, paint(rebuild?) }
//   el: the count (role=status, empty without a selection) and, while state.sel
//     holds ids, a row per layer (title, count, Copy IDs, Show in table, Copy
//     to My Data) then Show only these, Zoom to selection, Clear selection.
//   paint(): rebuilds when the selected ids differ from those painted, or when
//     `rebuild` is set; a change of mode alone only moves aria-pressed. A
//     focused control that goes away hands focus to home(). Without a rebuild it
//     asks again whether a layer has a copy, where the last answer did not come.
// Copy IDs: one id a line, `type/id` for an OSM layer. Copy to My Data: the
// rows query() finds in the view go to copy-rows.ts; a tiled layer's note says
// how many of its ids were found when it is not all of them. No button while
// the layer has no copy. The part holds no list of ids of its own.
// Deps: state.ts, query/dataset-query.ts (query), user-data/copy-rows.ts
//       (dynamic import), user-data/copy-fit.ts, table-open.ts, panel-mirror.ts
//       (commitSelection), utils/utils-dom.ts, src/registry (layerById, osmRef),
//       i18n (t).
// Loaded by: select-tool.ts.

import { state } from '../state.js';
import { query } from '../query/dataset-query.js';
import type { FeatureId } from '../feature-id.js';
import { MAX_COPY_ITEMS, showCopyResult, downloadCopy, type CopyDownload } from '../user-data/copy-fit.js';
import { openTable, zoomToSelection } from './table-open.js';
import { commitSelection } from './panel-mirror.js';
import { h, hx } from '../utils/utils-dom.js';
import { layerById } from '../../src/registry/index.js';
import { osmRef, OSM_FID, OSM_NATIVE_FID } from '../../src/registry/osm-fid.js';
import { t } from '../../src/i18n/index.js';

function button(key: string, click: (b: HTMLButtonElement) => void) {
  const b = hx('button', { type: 'button', class: 'stl-btn' }, t(key));
  b.addEventListener('click', () => click(b));
  return b;
}

// One import for all the rows; a chunk that does not load is asked for again at the next paint.
let chunk: Promise<typeof import('../user-data/copy-rows.js')> | null = null;
const copyRowsChunk = () => chunk ??= import('../user-data/copy-rows.js').catch(e => { chunk = null; throw e; });

async function copyIds(btn: HTMLButtonElement, layerId: string, ids: readonly FeatureId[]) {
  const decl = layerById(layerId)?.data?.id;
  const osm = decl === OSM_FID || decl === OSM_NATIVE_FID;
  const lines = ids.map(id => {
    const ref = osm ? osmRef(id) : null;
    return ref ? `${ref.type}/${ref.id}` : String(id);
  });
  try {
    await navigator.clipboard.writeText(lines.join('\n'));
    btn.textContent = t('line.copiedCoords');
  } catch {
    btn.textContent = t('sel.copyIdsFailed');
  }
}

/** "Copy to My Data" for one row; `note` takes the line about ids outside the view. */
function copyButton(m: typeof import('../user-data/copy-rows.js'), layerId: string, ids: readonly FeatureId[], note: HTMLElement) {
  let download: CopyDownload | null = null;
  const reset = (btn: HTMLButtonElement) => {
    btn.textContent = t('popup.copyToMyData');
    btn.title = '';
    btn.disabled = false;
  };
  const copy = async (btn: HTMLButtonElement) => {
    const layer = layerById(layerId)!;
    const noun = m.copyNoun(layerId);
    const failed = (reason: string) => {
      btn.textContent = t('line.copyFailed', { reason: t(reason) });
      btn.disabled = false;
    };
    note.textContent = '';
    btn.disabled = true;
    btn.textContent = t('line.copying');
    try {
      const q = await query(layerId, { ids: [...ids], scope: 'view', limit: MAX_COPY_ITEMS });
      const inMemory = layer.data?.kind === 'geojson';
      if (!q.ok && inMemory) { failed('copy.reason.failed'); return; }
      const rows = q.ok ? q.result.rows : [];
      const partial = !inMemory && rows.length < ids.length;
      if (partial) note.textContent = t('sel.partInView', { n: rows.length, total: ids.length });
      if (!rows.length) { reset(btn); return; }
      const r = await m.copyRows(layerId, rows,
        t(noun === 'line' ? 'line.copyLayer' : 'table.copyLayer', { layer: t(layer.titleKey), n: rows.length.toLocaleString() }),
        state.map?.getZoom());
      showCopyResult(btn, r, false, noun, layerId);
      if (r.kind === 'download') download = r;
      else btn.disabled = r.kind === 'copied' && rows.length >= ids.length;
    } catch {
      failed(noun === 'line' ? 'line.reason.offline' : 'copy.reason.failed');
    }
  };
  return button('popup.copyToMyData', btn => {
    if (!download) { void copy(btn); return; }
    downloadCopy(download);
    download = null;
    reset(btn);
  });
}

/** `unanswered` takes the row's question "is there a copy?" when no answer came. */
function layerRow(layerId: string, ids: readonly FeatureId[], unanswered: (() => void)[]) {
  const note = h('div', 'stl-note');
  const actions = h('div', 'stl-actions');
  actions.append(
    button('sel.copyIds', b => void copyIds(b, layerId, ids)),
    button('sel.showInTable', () => void openTable({ layerId, ids: [...ids] })));
  const row = hx('div', { class: 'stl-row' },
    hx('div', { class: 'stl-row-head' },
      h('span', 'stl-row-title', t(layerById(layerId)!.titleKey)), h('span', 'stl-row-count', String(ids.length))),
    actions, note);
  const offerCopy = () => void copyRowsChunk().then(async m => {
    const available = await m.copyAvailable(layerId);
    if (!row.isConnected) return;
    if (available) actions.append(copyButton(m, layerId, ids, note));
    else if (available === null) unanswered.push(offerCopy);
  }).catch(() => { unanswered.push(offerCopy); });
  offerCopy();
  return row;
}

export function selectionResults(home: () => void) {
  const count = hx('div', { class: 'stl-count', role: 'status' });
  const el = hx('div', { class: 'stl-results' }, count);
  let painted = '';
  let showOnly: HTMLButtonElement | null = null;
  const unanswered: (() => void)[] = [];

  function paint(rebuild = false) {
    const sel = state.sel;
    const layers = Object.entries(sel?.ids ?? {}).filter(([, ids]) => ids.length);
    const now = layers.length ? JSON.stringify(layers) : '';
    const asks = unanswered.splice(0);
    if (!rebuild && now === painted) asks.forEach(ask => ask());
    else {
      painted = now;
      const focused = el.contains(document.activeElement);
      while (count.nextSibling) count.nextSibling.remove();
      const n = layers.reduce((sum, [, ids]) => sum + ids.length, 0);
      const text = n ? t('sel.count', { n }) : '';
      if (count.textContent !== text) count.textContent = text;
      showOnly = null;
      if (n) {
        showOnly = button('sel.showOnly', () => {
          commitSelection({ ...state.sel!, mode: state.sel!.mode === 'isolate' ? 'keep' : 'isolate' });
        });
        el.append(
          ...layers.map(([layerId, ids]) => layerRow(layerId, ids, unanswered)),
          hx('div', { class: 'stl-actions' }, showOnly,
            button('sel.zoom', () => void zoomToSelection()),
            button('sel.clearSelection', () => { commitSelection(null); })));
      }
      if (focused) home();
    }
    showOnly?.setAttribute('aria-pressed', String(sel?.mode === 'isolate'));
  }

  return { el, paint };
}
