// ─── Line tools: the Recorded fires section of the Line tab (lazy) ───────────
// Role: which past fire perimeters an OSM transmission line has lain in, as bars
//       along the line from end A to end B (development builds only: it needs the
//       fire-history-lines layer; docs/line-tools.md). Nothing is read before the
//       button, unless the section starts pressed (host.start: opened from the Past
//       view) or the fire history file is already in memory; then the file and the
//       ways' records (lines/way-records.ts), both of which must have the date of
//       the lines drawn, and lines/line-fires.ts places the fires. The button stays
//       pressed and the records are kept while the line is shown; a refusal counts
//       only for the scope it was found for.
//   firesSection(host)   the section, or null (no such layer, or not OSM transmission):
//       button, loading, failure + retry, or the sentences and the strip ("All years",
//       then a row per fire) with a crosshair by pointer or ←/→/Home/End/Esc, a
//       readout naming the fires at that place with their acres, and a marker on the
//       map (host.onHover)
//       The host hears what is shown (host.onFires, once per fill: LineMarks, or null without an answer) and
//       which fires are pointed at (host.onPoint)
//   pointFires(ids)      marks those fires' rows and scrolls the first into view
//   cancelFires()        forget the button, a running load and the crosshair
// Deps: utils/utils-dom.ts (hx), state.ts, lines/line-fires.ts, lines/way-records.ts,
//       lines/line-read.ts (ChainWay), lines/along.ts (pointAt, Pos),
//       layers/layer-data.ts (loadSource), popup-wildfire.ts (historyLines),
//       src/registry (layerById, fire-history-years.ts), src/units.ts (getUnits, fmtAreaAcres),
//       i18n (t, getLocale). Loaded by: ui-line.ts.

import { state } from '../state.js';
import { loadSource } from '../layers/layer-data.js';
import type { ChainWay } from '../lines/line-read.js';
import { lineFires, type FireBar, type FireRow, type LineFires } from '../lines/line-fires.js';
import { wayRecords, type WayRecord } from '../lines/way-records.js';
import { pointAt, type Pos } from '../lines/along.js';
import { historyLines } from '../popup-wildfire.js';
import { layerById } from '../../src/registry/index.js';
import { HISTORY_SPAN } from '../../src/registry/fire-history-years.js';
import { getUnits, fmtAreaAcres } from '../../src/units.js';
import { t, getLocale } from '../../src/i18n/index.js';
import { hx } from '../utils/utils-dom.js';

export interface FiresHost {
  key: string;                       // layer | fid | scope
  layerId: string;
  ways: ChainWay[];                  // the scope's ways in order
  snapshot: string | null;           // the date of the lines the ways were read from
  line: Pos[] | null;                // A to B; null when the line is in pieces
  flip: boolean;
  start?: boolean;                   // the section starts pressed
  onHover(pos: Pos | null): void;
  onFires(found: LineMarks | null): void;
  onPoint(fireIds: string[]): void;
}

export interface LineMarks {
  line: Pos[];               // A to B
  parts: FireBar[];          // the bars of "All years"
  fires: Found['fires'];
  fireIds: string[];         // those of `fires` and of the history rows of unplaced ways; unique, sorted
}

type Found = Extract<LineFires, { ok: true }>;

const HISTORY = 'fire-history-lines';
const CREDIT = 'MTBS, USGS and USDA Forest Service; NIFC WFIGS';

let lineId = '';                                  // layer | fid
let host: FiresHost | null = null;
let section: HTMLElement | null = null;
let seq = 0;
let pressed = false;
let loading = false;
let problem: 'failed' | 'version' | null = null;
const records = new Map<string, WayRecord>();
let history: (FireRow & { lines_date?: string })[] | null = null;
let hoverD: number | null = null;
let marks: LineMarks | null = null;               // what the last fill() showed

export function cancelFires(): void {
  if (hoverD !== null) host?.onHover(null);
  seq++;
  lineId = '';
  host = section = history = problem = null;
  pressed = loading = false;
  hoverD = null;
  records.clear();
}

export function firesSection(h: FiresHost): HTMLElement | null {
  if (!layerById(HISTORY) || h.layerId !== 'osm-transmission-lines') return null;
  const id = h.key.slice(0, h.key.lastIndexOf('|'));
  if (id !== lineId) { cancelFires(); lineId = id; }
  if (hoverD !== null && host?.key !== h.key) { h.onHover(null); h.onPoint([]); hoverD = null; }
  if (host?.key !== h.key) problem = null;
  host = h;
  if (h.start || state.sourcesLoaded[HISTORY]) pressed = true;
  section = hx('section', { class: 'lt-fires', tabindex: '-1', 'aria-label': t('wf.line.title') });
  fill();
  return section;
}

export function pointFires(ids: string[]): void {
  let first: HTMLElement | null = null;
  for (const row of section?.querySelectorAll<HTMLElement>('.lt-fires-row[data-fire]') ?? []) {
    const on = ids.includes(row.dataset.fire!);
    row.classList.toggle('lt-fires-row--on', on);
    if (on) first ??= row;
  }
  first?.scrollIntoView?.({ block: 'nearest' });
}

function refresh() {
  if (!section?.isConnected) return;
  const held = section.contains(document.activeElement);
  fill();
  // A pressed button is gone: the focus goes to the strip or to Try again, or waits on the section.
  if (held) (section.querySelector<HTMLElement>('.lt-fires-strip, button') ?? section).focus({ preventScroll: true });
}

async function load() {
  const h = host!, my = seq;
  loading = true;
  let next: typeof problem = 'failed';
  try {
    const [, rec] = await Promise.all([loadSource(HISTORY), wayRecords(h.ways)]);
    if (my !== seq) return;
    if (state.sourcesLoaded[HISTORY]) {
      if (rec.ok && rec.snapshot === h.snapshot) {
        history = ((state.sourcesData[HISTORY] ?? []) as GeoJSON.Feature[]).map(f => f.properties as unknown as FireRow & { lines_date?: string });
        rec.records.forEach((v, k) => records.set(k, v));
        next = null;
      } else if (rec.ok || rec.reason === 'missing') next = 'version';
    }
  } catch {
    if (my !== seq) return;
  }
  loading = false;
  problem = host!.key === h.key ? next : null;   // the scope changed meanwhile: body() loads for it
  refresh();
}

function fill() {
  const sec = section!;
  marks = null;
  sec.replaceChildren(
    hx('h4', { class: 'lt-sub' }, t('wf.line.title')),
    ...(state.liveFcMeta[HISTORY]?.sample ? [hx('p', { class: 'lt-hint' }, t('wf.strip.sample'))] : []),
    ...body(),
    hx('p', { class: 'lt-fires-planning' }, t('wf.history.planning')),
    ...['span', 'gain', 'preliminary', 'missing', 'scope'].map(k => hx('p', { class: 'lt-fires-note' }, t(`wf.history.${k}`, HISTORY_SPAN))),
    ...(pressed ? [hx('p', { class: 'lt-fires-note' }, historyLines(host!.snapshot))] : []),
    hx('p', { class: 'lt-fires-credit' }, CREDIT),
  );
  host!.onFires(marks);
}

const hint = (text: string) => hx('p', { class: 'lt-fires-state' }, text);

function button(cls: string, label: string, onClick: () => void): HTMLElement {
  const b = hx('button', { type: 'button', class: `td-btn ${cls}` }, label);
  b.addEventListener('click', onClick);
  return hx('div', { class: 'lt-actions' }, b);
}

/** What stands between the heading and the fixed sentences. */
function body(): HTMLElement[] {
  const h = host!;
  if (!h.line) return [hint(t('wf.line.pieces'))];
  if (!pressed) return [button('lt-fires-show', t('wf.line.show'), () => { pressed = true; refresh(); })];
  if (history && h.ways.every(w => records.has(String(w.fid)))) return result(h);
  if (problem === 'version') return [hint(t('wf.line.version'))];
  if (problem) return [
    hx('p', { class: 'lt-refuse', role: 'alert' }, t('wf.line.failed')),
    button('lt-fires-retry', t('line.profileRetry'), () => { problem = null; refresh(); }),
  ];
  if (!loading) void load();
  return [hx('p', { class: 'lt-status', role: 'status' }, t('wf.line.loading'))];
}

const unitM = () => getUnits().distance === 'mi' ? 1609.344 : 1000;
const num = (m: number) => new Intl.NumberFormat(getLocale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(m / unitM());
const dist = (m: number) => `${num(m)} ${getUnits().distance}`;
/** A length as `num` and `dist` write it, never 0 for a stretch that is there. */
const atLeast = (m: number) => m > 0 ? Math.max(m, unitM() / 10) : m;
const length = (parts: FireBar[]) => parts.reduce((m, p) => m + p.to - p.from, 0);

function result(h: FiresHost): HTMLElement[] {
  const r = lineFires(h.ways.map(w => ({ ...w, ...records.get(String(w.fid)) })), history!,
    { flip: h.flip, lineDate: h.snapshot, historyDate: history![0]?.lines_date ?? null });
  if (!r.ok) return [hint(t(r.reason === 'line-date' ? 'wf.line.version' : 'wf.line.pieces'))];
  if (r.outside.length === h.ways.length) return [hint(t('wf.line.scope'))];
  const unplaced = new Set(r.unplaced.map(p => String(p.fid)));
  marks = { line: h.line!, parts: r.all.bars, fires: r.fires,
    fireIds: [...new Set([...r.fires.map(f => f.fire_id), ...history!.filter(x => unplaced.has(x.line_id)).map(x => x.fire_id)])].sort() };
  const out: HTMLElement[] = [];
  if (r.fires.length) {
    out.push(hint(t(r.all.years === 1 ? 'wf.line.total.one' : 'wf.line.total',
      { n: num(atLeast(r.all.metres)), total: num(atLeast(r.lengthM)), unit: getUnits().distance, years: r.all.years })), strip(h, r));
  } else if (!r.unplaced.length) {
    out.push(hint(t(r.outside.length || r.border.length ? 'wf.line.noneParts' : 'wf.line.none', HISTORY_SPAN)));
  }
  if (r.outside.length) out.push(hint(t('wf.line.scopePart', { d: dist(atLeast(length(r.outside))) })));
  if (r.border.length) out.push(hint(t('wf.line.border')));
  if (r.unplaced.length) out.push(hint(t('wf.line.unplaced', { d: dist(atLeast(length(r.unplaced))) })));
  return out;
}

// ─── The strip ───────────────────────────────────────────────────────────────
function strip(h: FiresHost, r: Found): HTMLElement {
  const L = r.lengthM;
  const pct = (m: number) => `${(m / L) * 100}%`;
  const rows = hx('div', { class: 'lt-fires-rows' });
  // `full` is the label with the fire's acres, for the title and the track's name.
  const row = (label: string, bars: FireBar[], metres: number, cls: string, full = label, fireId?: string) => {
    const track = hx('div', { class: 'lt-fires-track', dir: 'ltr', role: 'img',
      'aria-label': `${full}: ${bars.map(b => t('wf.line.stretch', { from: dist(b.from), to: dist(b.to) })).join(', ')}` });
    for (const b of bars) {
      const bar = hx('span', { class: 'lt-fires-bar' });
      bar.style.left = pct(b.from);
      bar.style.width = pct(b.to - b.from);
      track.append(bar);
    }
    rows.append(hx('div', { class: `lt-fires-row ${cls}`, ...(fireId !== undefined && { 'data-fire': fireId }) },
      hx('span', { class: 'lt-fires-label', title: full }, label), track, hx('span', { class: 'lt-fires-miles' }, dist(atLeast(metres)))));
  };
  row(t('wf.line.all'), r.all.bars, r.all.metres, 'lt-fires-all');
  const name = (f: Found['fires'][number]) => f.fire ? `${f.year} ${f.fire}` : f.year;
  const named = (f: Found['fires'][number]) => f.acres == null ? name(f) : `${name(f)}, ${fmtAreaAcres(f.acres)}`;
  for (const f of r.fires) row(name(f), f.bars, f.metres, '', named(f), f.fire_id);

  const cursor = hx('span', { class: 'lt-fires-cursor-line' });
  cursor.hidden = true;
  rows.append(hx('div', { class: 'lt-fires-cursor', 'aria-hidden': 'true' }, cursor));
  const readout = hx('p', { class: 'lt-fires-readout', 'aria-live': 'polite' });
  const holding = (d: number) => (parts: FireBar[]) => parts.some(b => b.from <= d && d <= b.to);
  const show = () => {
    cursor.hidden = hoverD === null;
    if (hoverD === null) { readout.textContent = ''; return; }
    const d = hoverD;
    cursor.style.left = pct(d);
    const holds = holding(d);
    const there = r.fires.filter(f => holds(f.bars));
    const years = [...new Set(there.map(f => f.year))].sort();
    readout.replaceChildren(years.length ? t('wf.line.at', { d: dist(d), years: years.join(', ') })
      : t(holds(r.outside) ? 'wf.line.atOutside' : holds(r.unplaced) ? 'wf.line.atUnplaced'
        : holds(r.border) ? 'wf.line.atBorder' : 'wf.line.atNone', { d: dist(d) }),
      ...there.map(f => hx('span', { class: 'lt-fires-there' }, named(f))));
  };
  // `own`: the fire whose row the pointer is over; else the fires at the place.
  const hover = (d: number | null, own?: string) => {
    hoverD = d === null ? null : Math.min(L, Math.max(0, d));
    show();
    h.onHover(hoverD === null ? null : pointAt(h.line!, hoverD));
    const at = hoverD;
    h.onPoint(at === null ? [] : own !== undefined ? [own] : r.fires.filter(f => holding(at)(f.bars)).map(f => f.fire_id));
  };

  const ends = hx('div', { class: 'lt-fires-ends', dir: 'ltr' }, hx('span', {}, 'A'), hx('span', {}, `B · ${dist(atLeast(L))}`));
  const el = hx('div', { class: 'lt-fires-strip', tabindex: '0', role: 'group', 'aria-label': t('wf.line.title') },
    rows, hx('div', { class: 'lt-fires-row' }, hx('span'), ends, hx('span')), readout);
  const atPointer = (ev: PointerEvent) => {
    const track = (ev.target as Element).closest('.lt-fires-track');
    if (!track) return;
    const box = track.getBoundingClientRect();
    if (box.width) hover(((ev.clientX - box.left) / box.width) * L, track.closest<HTMLElement>('.lt-fires-row')!.dataset.fire);
  };
  rows.addEventListener('pointerdown', atPointer);
  rows.addEventListener('pointermove', atPointer);
  rows.addEventListener('pointerleave', ev => { if (ev.pointerType !== 'touch') hover(null); });
  el.addEventListener('keydown', ev => {
    const stepM = L * (ev.shiftKey ? 0.1 : 0.01);
    const cur = hoverD ?? 0;
    const next = ev.key === 'ArrowRight' ? cur + stepM : ev.key === 'ArrowLeft' ? cur - stepM
      : ev.key === 'Home' ? 0 : ev.key === 'End' ? L : ev.key === 'Escape' ? null : undefined;
    if (next === undefined) return;
    ev.preventDefault();
    hover(next);
  });
  if (hoverD !== null) hover(hoverD);
  return el;
}
