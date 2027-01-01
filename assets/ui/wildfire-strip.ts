// ─── The strip above a wildfire table ───────────────────────────────────────
// How current and how complete the rows are, in words, above the table's grid (.td-strip in drawer.ts).
//   stripFor(layerId, input, now)   the sentences for one table, pure; null for a layer without a strip. One entry
//                                   per view in VIEWS, by layer id; `ids` names each sentence, in step with `parts`.
//   paintStrip(el, layerId, input)  writes them as text nodes and looks again each minute, since the rows can go out
//                                   of date while the table is open. STRIP_FAILED says the list did not load, with a
//                                   Retry button; null leaves the words out. The view buttons (wildfire-open.ts)
//                                   stand first whenever the layer is a view's table and there is a second view.
// On a narrow screen (style.css) the sentences that are not bold, the sample note or the update time are notes,
// folded behind a "Notes (n)" button that stands last.
// "No listed fire" is said only when every fire source and the line distances are known to be good; otherwise the
// strip says there is nothing to show from the data at hand. In the same way "No Red Flag Warning or Fire Weather
// Watch" is said only of data read within the hour, with the line miles of every alert counted. `input` holds what
// the rows on screen were read with, so a newer file never dates older rows. A screen reader hears the strip when its
// set of sentences changes, not when a time or a count in it does.
// Where the board's condition hides small fires, the Present strip counts them and the Near-term strip, whose map
// draws the board, says they are not on it; the latter only on screen.
// The Past view is a record, not a feed: its strip has no age and says what the record holds. On screen, not in
// stripFor (which the CSV takes), its advice starts with "Click a line for its fire history.", which never folds.
// Styles: style.css (.td-strip, .td-strip-note, .td-strip-more, .td--rows-old).
// Deps: ../state.js (type), ../utils/pacific-time.js (fmtPacific),
//       ../live/wildfire-board-staleness.js (AHEAD_MS), ../live/wildfire-ahead-staleness.js (AHEAD_LIVE),
//       ./wildfire-open.js (wildfireViews, viewOfTable, openWildfireView), ../popup-wildfire.js (historyLines),
//       src/registry/fire-history-years.js (HISTORY_SPAN), src/i18n (t).
// Loaded by: ui-table.ts.

import type { AppState } from '../state.js';
import { fmtPacific } from '../utils/pacific-time.js';
import { AHEAD_MS } from '../live/wildfire-board-staleness.js';
import { AHEAD_LIVE } from '../live/wildfire-ahead-staleness.js';
import { wildfireViews, viewOfTable, openWildfireView } from './wildfire-open.js';
import { historyLines } from '../popup-wildfire.js';
import { HISTORY_SPAN } from '../../src/registry/fire-history-years.js';
import { t } from '../../src/i18n/index.js';

export interface StripInput {
  shown: number;        // rows on screen
  inArea: number;       // rows of the file in the Area; the whole file without one
  inFile: number;
  area: string | null;  // the Area's name, when it narrows the rows
  meta?: AppState['liveFcMeta'][string];
  uncounted?: number;   // rows of the file whose line miles are null
  quiet?: number;       // rows on screen listed as quiet (`quiet`)
  small?: number;       // board rows in the Area that the condition on `small` hides
  aheadSmall?: boolean; // Near-term, on screen: the board's condition hides small fires from the map
  sorted?: boolean;     // the reader's sort is on, so the rows are not in the file's order
  linesDate?: unknown;  // the date of the line data the Past rows were cut from
}
export interface Strip { level: 'plain' | 'warn' | 'old'; parts: string[]; ids: string[] }
export const STRIP_FAILED = 'failed';

const OLD_MS = 3 * 3_600_000;
/** Past this age the list of warnings and watches is late. */
const AHEAD_LATE_MS = 3_600_000;
const FIRE_SOURCES = ['perimeters_us', 'incidents', 'perimeters_ca'];
/** The sentences drawn bold, which never fold; every one that makes a level `warn` or `old` is here. */
const STRONG = new Set(['old', 'undated', ...FIRE_SOURCES, 'lines', 'uncounted', 'none', 'atHand', 'planning', 'failed']);
/** Whether a sentence shows on a narrow screen while the strip is closed. */
const staysOut = (id: string) => ['sample', 'updated', 'click', 'small'].includes(id) || STRONG.has(id);

const ms = (iso: unknown) => typeof iso === 'string' ? Date.parse(iso) : NaN;
const counted = (key: string, n: number, more: Record<string, string> = {}) => t(n === 1 ? `${key}.one` : key, { n, ...more });

/** "13 min", "3 h 13 min", from a day on "27 h". */
function ageText(age: number): string {
  const min = Math.max(0, Math.floor(age / 60_000));
  const h = Math.floor(min / 60);
  return h >= 24 ? `${h} h` : h ? `${h} h ${min % 60} min` : `${min} min`;
}

/** The sentences of one strip, and what both views write them with. */
function sentences(generated: unknown, now: Date) {
  const parts: string[] = [], ids: string[] = [];
  const say = (id: string, text: string) => { ids.push(id); parts.push(text); };
  const when = (at: number) => fmtPacific(new Date(at), now, { zone: true });
  const ago = (at: number) => ageText(now.getTime() - at);
  const made = ms(generated);
  const dated = now.getTime() - made >= -AHEAD_MS;   // false too for no readable time
  return { parts, ids, say, when, ago, made, dated };
}

function present({ shown, inArea, inFile, area, meta, quiet = 0, small = 0, sorted }: StripInput, now: Date): Strip {
  const { parts, ids, say, when, ago, made, dated } = sentences(meta?.generated_utc, now);
  const old = !dated || now.getTime() - made > OLD_MS;
  const down = FIRE_SOURCES.filter(s => meta?.feed_status?.[s] !== 'ok');
  if (old) {
    if (!dated) say('undated', t('wf.strip.undated'));
    else say('old', t('wf.strip.old', { when: when(made), age: ago(made) }));
  } else {
    for (const s of down) {
      const last = ms(meta?.feed_last_ok?.[s]), source = t(`wf.strip.${s}`);
      say(s, Number.isNaN(last) ? t('wf.strip.sourceUndated', { source }) : t('wf.strip.source', { source, when: when(last), age: ago(last) }));
    }
  }

  const missed = meta?.board?.not_worked_out;
  const linesDown = meta?.feed_status?.lines !== 'ok' || missed !== 0;
  if (linesDown) say('lines', typeof missed === 'number' && missed > 0 ? counted('wf.strip.notWorked', missed) : t('wf.failed'));

  if (!shown) {
    if (old || down.length || linesDown) say('atHand', t(inArea ? 'wf.strip.atHandFilter' : 'wf.strip.atHand'));
    else {
      const key = `wf.strip.none${area ? 'Area' : ''}${inArea ? 'Filter' : ''}`;
      say('none', t(key, { area: area ?? '' }));
    }
  }
  if (!old && !down.includes('perimeters_us') && !down.includes('incidents'))
    say('updated', t(down.length ? 'wf.strip.updatedUs' : 'wf.strip.updated', { when: when(made) }));

  const mark = ms(meta?.board?.mark_utc);
  if (Number.isNaN(mark)) say('notCompared', t('wf.strip.notCompared'));
  else say('compared', t('wf.strip.compared', { when: when(mark) }));
  if (small > 0) say('small', counted('wf.strip.small', small));
  if (quiet > 0) say('quiet', t(sorted ? 'wf.strip.quietSorted' : 'wf.strip.quiet', { n: quiet }));

  const heat = meta?.board?.heat_places;
  if (typeof heat === 'number' && heat > 0) say('heat', counted('wf.strip.heat', heat));
  if (area && inFile > inArea) say('outside', counted('wf.strip.outside', inFile - inArea, { area }));
  say('notEvery', t('wf.strip.notEvery'));
  return { level: old ? 'old' : down.length || linesDown ? 'warn' : 'plain', parts, ids };
}

function ahead({ shown, inArea, inFile, area, meta, uncounted = 0, aheadSmall }: StripInput, now: Date): Strip {
  const { parts, ids, say, when, ago, made, dated } = sentences(meta?.generated_utc, now);
  const late = !dated || now.getTime() - made > AHEAD_LATE_MS;
  const old = !dated || now.getTime() - made > AHEAD_LIVE.maxAgeMs;
  if (!dated) say('undated', t('wf.strip.aheadUndated'));
  else if (late) say('old', t('wf.strip.aheadOld', { when: when(made), age: ago(made) }));

  if (uncounted > 0) say('uncounted', counted(`wf.strip.aheadUncounted${area ? 'Area' : ''}`, uncounted));

  if (!shown) {
    if (late || uncounted > 0) say('atHand', t(inArea ? 'wf.strip.aheadAtHandFilter' : 'wf.strip.aheadAtHand'));
    else {
      const key = `wf.strip.aheadNone${area ? 'Area' : ''}${inArea ? 'Filter' : ''}`;
      say('none', t(key, { area: area ?? '', when: when(made) }));
    }
  }
  if (!late) say('updated', t('wf.strip.aheadUpdated', { when: when(made) }));
  if (area && inFile > inArea) say('outside', t('wf.strip.aheadOutside', { n: inFile - inArea, area }));
  if (aheadSmall) say('small', t('wf.strip.aheadSmall'));
  say('usOnly', t('wf.ahead.usOnly'));
  return { level: old ? 'old' : late || uncounted > 0 ? 'warn' : 'plain', parts, ids };
}

function history({ shown, inArea, linesDate }: StripInput, now: Date): Strip {
  const { parts, ids, say } = sentences(undefined, now);
  if (!shown) say('atHand', t(inArea ? 'wf.strip.aheadAtHandFilter' : 'wf.strip.aheadAtHand'));
  for (const id of ['planning', 'span', 'gain', 'preliminary', 'missing', 'scope']) say(id, t(`wf.history.${id}`, HISTORY_SPAN));
  say('linesDate', historyLines(linesDate));
  say('once', t('wf.history.once'));
  return { level: 'plain', parts, ids };
}

const VIEWS: Record<string, (input: StripInput, now: Date) => Strip> = {
  'wildfire-board': present,
  'wildfire-ahead': ahead,
  'fire-history-lines': history,
};
export const hasStrip = (layerId: string) => Object.hasOwn(VIEWS, layerId);

export function stripFor(layerId: string, input: StripInput, now: Date): Strip | null {
  if (!hasStrip(layerId)) return null;
  const strip = VIEWS[layerId](input, now);
  if (!input.meta?.sample) return strip;
  return { ...strip, parts: [t('wf.strip.sample'), ...strip.parts], ids: ['sample', ...strip.ids] };
}

/** The sentences as the screen has them: the Past view's say what a click on the map does, before its advice. */
function onScreen(strip: Strip | null): Strip | null {
  const at = strip?.ids.indexOf('planning') ?? -1;
  if (at < 0) return strip;
  const put = (list: string[], v: string) => [...list.slice(0, at), v, ...list.slice(at)];
  return { ...strip!, parts: put(strip!.parts, t('wf.strip.click')), ids: put(strip!.ids, 'click') };
}

/** The view buttons, the one whose table is open pressed; the same elements at every call, so focus stays. */
function paintViews(line: HTMLElement, layerId: string): boolean {
  const views = wildfireViews();
  const current = viewOfTable(layerId);
  const shown = views.length > 1 && !!current;
  let box = line.querySelector<HTMLElement>('.td-views');
  if (!shown) { box?.remove(); return false; }
  if (!box) {
    box = Object.assign(document.createElement('div'), { className: 'td-views' });
    box.setAttribute('role', 'group');
    box.append(...views.map(v => {
      const btn = Object.assign(document.createElement('button'), { type: 'button' });
      btn.dataset.view = v.id;
      btn.addEventListener('click', () => { void openWildfireView(v.id); });
      return btn;
    }));
    line.prepend(box);
  }
  box.setAttribute('aria-label', t('wf.views'));
  for (const v of views) {
    const btn = box.querySelector<HTMLElement>(`[data-view="${v.id}"]`)!;
    btn.textContent = t(v.labelKey);
    btn.setAttribute('aria-pressed', String(v.id === current!.id));
  }
  return true;
}

/** The button that opens and closes the folded sentences; the same element while the layer stays, so focus and
 *  the open state do too. Without one the strip is closed. */
function paintMore(line: HTMLElement, layerId: string, n: number) {
  let btn = line.querySelector<HTMLButtonElement>('.td-strip-more');
  if (btn && (!n || btn.dataset.layer !== layerId)) { btn.remove(); btn = null; }
  if (!btn) line.classList.remove('td-strip--open');
  if (!n) return;
  if (!btn) {
    const made = Object.assign(document.createElement('button'), { type: 'button', className: 'td-strip-more' });
    made.dataset.layer = layerId;
    made.setAttribute('aria-expanded', 'false');
    made.addEventListener('click', () => {
      made.setAttribute('aria-expanded', String(line.classList.toggle('td-strip--open')));
    });
    line.append(made);
    btn = made;
  }
  btn.textContent = t('wf.strip.notes', { n });
}

let timer: ReturnType<typeof setInterval> | undefined;

export function paintStrip(el: HTMLElement, layerId: string, input: StripInput | typeof STRIP_FAILED | null, retry?: () => void): void {
  clearInterval(timer);
  // Both stay in the page, so the status role is there before its text changes.
  let line = el.querySelector<HTMLElement>('.td-strip-line');
  let said = el.querySelector<HTMLElement>('.td-strip-said');
  if (!line || !said) {
    line = Object.assign(document.createElement('div'), { className: 'td-strip-line', hidden: true });
    said = Object.assign(document.createElement('span'), { className: 'td-strip-said' });
    said.setAttribute('role', 'status');
    el.replaceChildren(line, said);
  }
  const strip: Strip | null = !hasStrip(layerId) ? null
    : input === STRIP_FAILED ? { level: 'warn', ids: ['failed'],
      parts: [t(layerId === 'wildfire-ahead' ? 'wf.strip.aheadFailed' : 'wf.strip.failed')] }
    : input && onScreen(stripFor(layerId, input, new Date()));
  el.closest('.table-drawer')?.classList.toggle('td--rows-old', strip?.level === 'old');
  const kept = line.querySelector<HTMLButtonElement>('.td-strip-retry');   // the same button, so a second failure leaves focus on it
  const views = paintViews(line, layerId);
  for (const old of [...line.children])
    if (old !== kept && !old.matches('.td-views, .td-strip-more')) old.remove();
  line.hidden = !strip && !views;
  line.dataset.level = strip?.level ?? 'plain';
  if (!strip) {
    paintMore(line, layerId, 0);
    kept?.remove();
    said.textContent = '';
    delete said.dataset.ids;
    return;
  }

  const texts = strip.parts.map((text, i) => {
    const part = document.createElement(STRONG.has(strip.ids[i]) ? 'strong' : 'span');
    part.textContent = text;
    return part;
  });
  const notes = strip.ids.filter(id => !staysOut(id)).length;
  if (notes) {
    texts.forEach((part, i) => { if (!staysOut(strip.ids[i])) part.classList.add('td-strip-note'); });
    texts.filter((_, i) => staysOut(strip.ids[i])).at(-1)?.classList.add('td-strip-last');
  }
  if (strip.level !== 'plain') {
    const mark = Object.assign(document.createElement('span'), { textContent: '⚠' });
    mark.setAttribute('aria-hidden', 'true');
    texts.unshift(mark);
  }
  const head = line.querySelector('.td-views');
  if (head) head.after(...texts); else line.prepend(...texts);
  paintMore(line, layerId, notes);   // after the sentences: it stands last
  if (input === STRIP_FAILED) {
    const btn = kept ?? Object.assign(document.createElement('button'), { type: 'button', className: 'td-btn td-strip-retry' });
    btn.textContent = t('wf.strip.retry');
    const region = said;
    btn.onclick = () => { region.textContent = ''; delete region.dataset.ids; retry?.(); };   // a second failure is heard too
    if (!kept) line.append(btn);
  } else kept?.remove();

  const ids = strip.ids.join();
  if (said.dataset.ids !== ids) {
    said.dataset.ids = ids;
    said.textContent = strip.parts.join(' ');
  }
  if (input !== STRIP_FAILED) timer = setInterval(() => paintStrip(el, layerId, input), 60_000);
}
