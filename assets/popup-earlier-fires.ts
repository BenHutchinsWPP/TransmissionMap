// ─── "Earlier fires here" in a current fire's popup ──────────────────────────
// Role: which recorded past fire perimeters the nearest mapped line's section (the feed's `near_id`, one
//       OpenStreetMap way) has lain in, read from the fire history file (development builds only: it needs the
//       fire-history-lines layer). Nothing is read before the button. What the popup says is about that section,
//       never the whole line. The record and the feed's line date are taken when the popup opens.
//   earlierFires(record, openHistory)   the section, or null (no such layer, a copy in My Data or a board row
//       without its feed record, no line within 6 mi): button, loading, failure + retry, or the answer with the
//       fixed sentences and the link to the Past view. Redrawn in place.
// Deps: utils/utils-dom.ts (hx), state.ts (liveFcMeta, sourcesData, sourcesLoaded, popup),
//       layers/layer-data.ts (loadSource), popup-wildfire.ts (historyLines), src/registry (layerById),
//       src/registry/fire-history-years.ts, src/units.ts (fmtNearDistanceMi), i18n (t). Loaded by: popup.ts.

import { state } from './state.js';
import { loadSource } from './layers/layer-data.js';
import { historyLines } from './popup-wildfire.js';
import { layerById } from '../src/registry/index.js';
import { HISTORY_SPAN } from '../src/registry/fire-history-years.js';
import { fmtNearDistanceMi } from '../src/units.js';
import { t } from '../src/i18n/index.js';
import { hx } from './utils/utils-dom.js';

const HISTORY = 'fire-history-lines';
const NEAR_MI = 6;
const LISTED = 3;

interface Row { line_id: string; fire_id: string; fire: string | null; year: string; miles_inside: number; lines_date?: string | null }

const has = (v: unknown) => v != null && v !== '';

const line = (text: string, cls = 'popup-val') => hx('div', { class: 'popup-row' }, hx('span', { class: cls }, text));
const note = (text: string) => line(text, 'popup-fires-note');

function button(cls: string, label: string, onClick: () => void): HTMLElement {
  const b = hx('button', { type: 'button', class: cls }, label);
  b.addEventListener('click', onClick);
  return b;
}

/** The section of a fire's popup, or null when it has none. `openHistory` opens the Past view. */
export function earlierFires(record: Record<string, unknown>, openHistory: () => void): HTMLElement | null {
  const { near_result, near_id, near_kv, near_mi } = record;
  if (!layerById(HISTORY) || record.__src || near_result !== 'line'
    || !has(near_id) || !has(near_kv) || !has(near_mi) || !(Number(near_mi) <= NEAR_MI)) return null;

  const lineDate = state.liveFcMeta['wildfire-live']?.lines_date;
  const countries = String(record.near_countries ?? '').split('|').filter(c => c && c !== 'none');
  const outside = record.country === 'CA' || String(record.state ?? '').startsWith('CA-') || !countries.includes('USA');
  const border = countries.some(c => c !== 'USA');
  // With lines inside the fire `near_id` is one of them, and the feed does not say how many there are.
  const inside = has(record.near_inside_kv) ? [t('wf.fires.inside')] : [];
  const way = String(near_id);
  const kv = Number(near_kv);

  const sec = hx('section', { class: 'popup-fires', tabindex: '-1', 'aria-label': t('wf.fires.title') });

  function draw(body: HTMLElement[]) {
    const held = sec.contains(document.activeElement);
    sec.replaceChildren(line(t('wf.fires.title'), 'popup-fires-title'), ...body);
    // A pressed button is gone: the focus goes to Try again, or waits on the section.
    if (held) (sec.querySelector<HTMLElement>('.popup-fires-retry') ?? sec).focus({ preventScroll: true });
    // The popup is taller now: let it choose its side again.
    if (sec.isConnected) state.popup?.setLngLat(state.popup.getLngLat());
  }

  /** An answer with what goes under every one of them; `read` adds what belongs to the fires of the section. */
  function answer(texts: string[], read = false) {
    draw([
      ...(state.liveFcMeta[HISTORY]?.sample ? [note(t('wf.strip.sample'))] : []),
      ...texts.map(text => line(text)),
      ...(read ? [note(t('wf.fires.section'))] : []),
      ...['span', 'gain', 'preliminary', 'missing', 'planning'].map(k => note(t(`wf.history.${k}`, HISTORY_SPAN))),
      ...(read ? [note(historyLines(lineDate))] : []),
      button('popup-fires-link', t('wf.fires.open'), openHistory),
    ]);
  }

  function result() {
    const rows = ((state.sourcesData[HISTORY] ?? []) as { properties: Row }[]).map(f => f.properties);
    if (rows[0]?.lines_date !== lineDate) return answer([t('wf.fires.version')]);
    const byFire = new Map<string, Row>();
    for (const r of rows) {
      if (String(r.line_id) !== way) continue;
      const seen = byFire.get(r.fire_id);
      if (seen) seen.miles_inside += r.miles_inside;
      else byFire.set(r.fire_id, { ...r });
    }
    const fires = [...byFire.values()].sort((a, b) =>
      b.year.localeCompare(a.year) || b.miles_inside - a.miles_inside || a.fire_id.localeCompare(b.fire_id));
    if (!fires.length) return answer([t(border ? 'wf.fires.noneBorder' : 'wf.fires.none', { kv, ...HISTORY_SPAN }), ...inside], true);
    const list = fires.slice(0, LISTED)
      .map(f => `${[f.year, f.fire].filter(Boolean).join(' ')}, ${fmtNearDistanceMi(f.miles_inside)}`).join('; ');
    answer([
      t(fires.length > LISTED ? 'wf.fires.newest' : 'wf.fires.list', { kv, n: fires.length, fires: list }),
      ...(border ? [t('wf.fires.border')] : []),
      ...inside,
    ], true);
  }

  async function load() {
    draw([hx('p', { class: 'popup-fires-note', role: 'status' }, t('wf.line.loading'))]);
    try {
      await loadSource(HISTORY);
    } catch { /* sourcesLoaded stays false */ }
    // The popup was closed, or shows another feature.
    if (!sec.isConnected) return;
    if (state.sourcesLoaded[HISTORY]) return result();
    draw([
      hx('p', { class: 'popup-fires-note', role: 'alert' }, t('wf.line.failed')),
      button('popup-table-btn popup-fires-retry', t('line.profileRetry'), () => void load()),
    ]);
  }

  const reads = !outside && !!lineDate && !state.sourcesLoaded[HISTORY];
  sec.append(button('popup-table-btn', t(reads ? 'wf.fires.show' : 'wf.fires.title'), () => {
    if (outside) answer([t('wf.line.scope')]);
    else if (!lineDate) answer([t('wf.fires.version')]);
    else if (state.sourcesLoaded[HISTORY]) result();
    else void load();
  }));
  return sec;
}
