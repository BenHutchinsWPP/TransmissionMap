// ─── The nearest power line in a fire's popup ────────────────────────────────
// What the live wildfire feed worked out about mapped lines near one fire (`near_result` and the near_* fields),
// as the rows popup-format.ts puts between a fire's size and its other facts, and as the plain text popup.ts copies.
// Both are rendered from the same texts. Also a fire's name and type words.
// A record without the fields, which is every record of a feed that carries no distances, gets null and keeps its
// plain popup; so does a copy in My Data, unless the copy carries the fields itself.
// Also boardFire(): a Wildfire board row's name, status and record (the live feed's record with the row's near_key,
// else, or when the loaded feed is not the pull the board was made from, one made from the row's own fields),
// with the rows that go under its name: the status, and the earlier distance with the date of the data behind it, never
// the time of the list it was compared with.
// Also historyLines(): the sentence on the date of the lines behind the Past view and
// the Line tab's recorded fires.
//
// A fire of a sample file is said to be invented, in the rows and in the plain text.
//
// Wording rules: "none found", "could not be worked out" and "not worked out here" never share a text, and a
// result this file does not know reads as "could not be worked out". A perimeter over 24 h old, and newer heat
// outside it, are said directly under the distance. Times are Pacific, with weekday (unless today) and zone.
// Every value from the feed is escaped in the rows; in the plain text each line has its control characters and
// line breaks flattened and a leading formula sign guarded.
//
// Deps: utils/utils.js (escapeHtml), utils/pacific-time.js (fmtPacific), ui/grid-copy.js (clipValue), src/units.js (fmtNearDistanceMi), src/i18n/index.js (t, getLocale),
// state.js (liveFcMeta: the feed's own status, pull time, last good pulls, line date and sample mark; sourcesData: its records).

import { escapeHtml } from './utils/utils.js';
import { clipValue } from './ui/grid-copy.js';
import { fmtPacific } from './utils/pacific-time.js';
import { fmtNearDistanceMi } from '../src/units.js';
import { t, getLocale } from '../src/i18n/index.js';
import { state } from './state.js';

type Props = Record<string, unknown>;

/** The Past view's sentence on the date of its line data ("2026-11-30"), for the popup and the table's strip. */
export function historyLines(date: unknown): string {
  const at = new Date(typeof date === 'string' ? date : NaN);
  return Number.isNaN(at.getTime()) ? t('wf.history.linesUndated') : t('wf.history.lines',
    { month: new Intl.DateTimeFormat(getLocale(), { month: 'short', year: 'numeric', timeZone: 'UTC' }).format(at) });
}

/** What the distance was measured from: a perimeter of its own, the perimeter an incident shares, a point, an outline. */
type Origin = 'perimeter' | 'own' | 'point' | 'outline';

const FEED = 'wildfire-live';
const BOARD = 'wildfire-board';
const LIMIT_MI = 30;
const DAY_MS = 24 * 3_600_000;
/** Voltage classes of the near_<from> fields; `to` is the highest kV a class holds. */
const CLASSES = [{ from: 500, to: Infinity }, { from: 345, to: 499 }, { from: 200, to: 344 }, { from: 100, to: 199 }];

const has = (v: unknown) => v != null && v !== '';
const num = (v: unknown) => has(v) && Number.isFinite(Number(v)) ? Number(v) : null;
const codes = (v: unknown) => String(v ?? '').split('|').filter(c => c && c !== 'none').join(', ');

export const BOARD_LAYER = 'wildfire-board-symbols';
const GONE = 'No longer listed';

/** One fire of the board: the row's name, status and earlier distance, and the record its other texts come from. */
export interface BoardFire { fire: string; status: string; earlier: string; record: Props }

/** The loaded feed's perimeter with this key, else its incident. */
function feedRecord(key: string): Props | undefined {
  const records = ((state.sourcesData[FEED] ?? []) as { properties: Props }[])
    .map(f => f.properties).filter(p => p.near_key === key);
  return records.find(p => p._type === 'perimeter') ?? records.find(p => p._type === 'incident');
}

/** A record in the feed's own field names, made from a board row. */
function rowRecord(row: Props): Props {
  const val = (v: unknown) => has(v) ? v : null;
  const mi = num(row.nearest_mi);
  const kv = num(row.nearest_kv);
  const cls = kv == null ? undefined : CLASSES.find(c => kv >= c.from && kv <= c.to);
  return {
    __src: BOARD_LAYER,
    ...(row.measured_from === 'Reported point'
      ? { _type: 'incident', near_from: 'point', modified_dt: val(row.data_utc), acres: val(row.acres) }
      : { _type: 'perimeter', updated_dt: val(row.data_utc), gis_acres: val(row.acres),
          country: row.measured_from === 'Estimated outline' ? 'CA' : 'US' }),
    pct_contained: val(row.contained_pct), state: val(row.state),
    near_result: 'line', near_mi: mi, near_kv: kv, near_owner: val(row.owner),
    ...(cls && { [`near_${cls.from}`]: mi }),
    ...(mi === 0 && { near_inside_kv: String(kv) }),
  };
}

/** Both files load on their own, so the feed in memory can be older or newer than the one the board was made from. A
 *  row's status holds for its own data only. */
function feedIsAnother(): boolean {
  const [feed, board] = [FEED, BOARD].map(id => parseTime(state.liveFcMeta[id]?.generated_utc));
  return !!feed && !!board && feed.getTime() !== board.getTime();
}

const EARLIER: Record<string, string> = { 'Perimeter': 'perimeter', 'Reported point': 'point', 'Estimated outline': 'outline' };

/** The row's distance at the mark with the date of its own data; empty unless the row has both. Only
 *  records of the same source are compared, so `measured_from` holds for the earlier distance too. */
function earlierText(row: Props): string {
  const mi = num(row.earlier_mi);
  const at = parseTime(row.earlier_utc);
  const kind = EARLIER[String(row.measured_from)];
  if (mi == null || !at || !kind) return '';
  const when = pacific(at);
  if (mi === 0 && kind !== 'point') return t(`wf.earlier.${kind}Inside`, { when });
  const distance = fmtNearDistanceMi(mi);
  return t(`wf.earlier.${kind}`, { when, distance: kind === 'perimeter' ? distance : t('wf.about', { distance }) });
}

export function boardFire(row: Props): BoardFire {
  const key = !has(row.__src) && row.status !== GONE && typeof row.near_key === 'string' ? row.near_key : '';
  return {
    fire: String(row.fire ?? ''),
    status: String(row.status ?? ''),
    earlier: earlierText(row),
    record: (key && !feedIsAnother() && feedRecord(key)) || rowRecord(row),
  };
}

/** What a board fire says under its name. */
const statusTexts = (b: BoardFire) => [b.status, b.status === GONE ? t('wf.gone') : '', b.earlier].filter(Boolean);
export const boardRows = (b: BoardFire) => statusTexts(b).map(textLine).join('');

function parseTime(v: unknown): Date | null {
  const d = has(v) ? new Date(v as string) : null;
  return d && !Number.isNaN(d.getTime()) ? d : null;
}

/** A moment as the popup says it: Pacific, with its zone. */
const pacific = (at: Date) => fmtPacific(at, new Date(), { zone: true });

export const fireName = (p: Props, incident: boolean): string => incident
  ? `${(p.name as string) || t('popup.unnamedIncident')} ${t('popup.incidentSuffix')}`
  : (p.name as string) || t(p.country === 'CA' ? 'popup.firePerimeterEstimateCwfis' : 'popup.firePerimeter');

export const fireType = (code: unknown) => code === 'WF' ? t('popup.wildfireWF')
  : code === 'RX' ? t('popup.prescribedFireRX')
  : code === 'WFU' ? t('popup.wildlandFireUseWFU')
  : code || null;

/** A sentence; `strong` stands out, in place of its {figures}. */
interface Said { text: string; strong?: string }
const fill = (text: string, figures: string) => text.replace('{figures}', () => figures);

const line = (html: string) => `<div class="popup-row"><span class="popup-val">${html}</span></div>`;
const saidLine = (s: Said) => line(fill(escapeHtml(s.text), `<strong>${escapeHtml(s.strong)}</strong>`));
const textLine = (text: string) => line(escapeHtml(text));
const pair = (label: string, value: string) =>
  `<div class="popup-row"><span class="popup-key">${escapeHtml(label)}</span> <span class="popup-val">${escapeHtml(value)}</span></div>`;

const kvList = (v: unknown) => {
  const kvs = String(v).split(',').map(s => s.trim()).filter(Boolean);
  return `${new Intl.ListFormat(getLocale(), { type: 'conjunction' }).format(kvs)} kV`;
};

function originOf(p: Props): Origin {
  if (p._type === 'incident') return p.near_from === 'perimeter' ? 'own' : 'point';
  return p.country === 'CA' ? 'outline' : 'perimeter';
}

/** A distance as the popup words it: "about" from a reported point or an estimated outline. */
export function fmtNearAbout(p: Props, mi: number): string {
  const origin = originOf(p);
  const distance = fmtNearDistanceMi(mi);
  return origin === 'point' || origin === 'outline' ? t('wf.about', { distance }) : distance;
}

function nearestText(p: Props, origin: Origin, mapped: Date | null, about: (mi: number) => string): Said {
  const dated = origin === 'perimeter' || origin === 'own';
  const key = dated && !mapped ? `${origin}Undated` : origin;
  const params: Record<string, string> = mapped ? { when: pacific(mapped) } : {};
  if (has(p.near_inside_kv)) {
    const text = has(p.near_inside_mi)
      ? t(`wf.inside.${key}`, { ...params, length: fmtNearDistanceMi(num(p.near_inside_mi) ?? 0) })
      : t('wf.insideShort');
    return { text, strong: kvList(p.near_inside_kv) };
  }
  return { text: t(`wf.near.${key}`, params), strong: `${num(p.near_kv)} kV, ${about(num(p.near_mi)!)}` };
}

/** One row per voltage class within 30 mi, nearest first; owner and balancing area for the nearest line only.
 *  "Inside" is for the classes named in near_inside_kv: a distance of 0 alone can be a mere touch. */
function classTable(p: Props): string {
  const kv = num(p.near_kv)!;
  const isNearest = (c: typeof CLASSES[number]) => kv >= c.from && kv <= c.to;
  const insideKvs = String(p.near_inside_kv ?? '').split(',').map(Number);
  const isInside = (c: typeof CLASSES[number]) => insideKvs.some(v => v >= c.from && v <= c.to);
  const rows = CLASSES
    .map(c => ({ c, mi: num(p[`near_${c.from}`]) }))
    .filter((r): r is { c: typeof CLASSES[number]; mi: number } => r.mi != null && r.mi <= LIMIT_MI)
    .sort((a, b) => a.mi - b.mi || Number(isNearest(b.c)) - Number(isNearest(a.c)));
  if (!rows.length) return '';
  const owner = has(p.near_owner) ? String(p.near_owner) : p.country === 'CA' ? '–' : t('wf.ownerUnknown');
  const who = [owner, codes(p.near_ba)].filter(Boolean).join(' / ');
  const label = (c: typeof CLASSES[number]) => isNearest(c) ? `${kv} kV, ${who}`
    : c.to === Infinity ? t('wf.class.top', { from: c.from }) : t('wf.class.range', { from: c.from, to: c.to });
  const tr = (tag: string, a: string, b: string) =>
    `<tr><${tag} style="text-align:start">${escapeHtml(a)}</${tag}><${tag} style="text-align:end;white-space:nowrap">${escapeHtml(b)}</${tag}></tr>`;
  return `<table class="popup-table">${tr('th', t('wf.lines'), t('wf.distance'))}${
    rows.map(r => tr('td', label(r.c), r.mi === 0 && isInside(r.c) ? t('wf.inside') : fmtNearDistanceMi(r.mi))).join('')}</table>`;
}

/** The voltage-less line: beside a named line only when it is nearer or alone inside, beside "none" whenever there is one.
 *  A reported point has no inside. */
function unknownLine(p: Props, nearestMi: number, about: (mi: number) => string): string | null {
  const mi = num(p.near_unk_mi);
  const inside = mi === 0 && originOf(p) !== 'point';
  if (mi == null || mi > LIMIT_MI || (mi >= nearestMi && !(inside && !has(p.near_inside_kv)))) return null;
  return inside ? t('wf.unknownInside') : t('wf.unknownNear', { distance: about(mi) });
}

function monthOf(v: unknown): string {
  const d = parseTime(v);
  return d ? `, ${d.toLocaleDateString(getLocale(), { timeZone: 'UTC', month: 'short', year: 'numeric' })}` : '';
}

/** What the popup and the copied summary both say about one fire; null when the feed says nothing about lines. */
function nearTexts(p: Props) {
  const meta = p.__src ? undefined : state.liveFcMeta[FEED];
  const result = has(p.near_result) ? p.near_result : meta?.feed_status?.lines === 'failed' ? 'failed' : null;
  if (!result) return null;

  const origin = originOf(p);
  const mapped = parseTime(origin === 'own' ? p.near_map_dt : origin === 'point' ? null : p.updated_dt);
  const about = (mi: number) => fmtNearAbout(p, mi);
  const found = result === 'line' && num(p.near_mi) != null && num(p.near_kv) != null;
  const searched = found || result === 'none';
  const allStrong = (strong: string): Said => ({ text: '{figures}', strong });

  const head: Said = found ? nearestText(p, origin, mapped, about)
    : result === 'none' ? allStrong(t('wf.none', { limit: fmtNearDistanceMi(LIMIT_MI) }))
    : result === 'outside' ? { text: t('wf.outside') }
    : allStrong(t('wf.failed'));

  const notes: string[] = [];
  const heat = parseTime(p.heat_outside_utc);
  if (searched) {
    if (origin !== 'point' && (!mapped || Date.now() - mapped.getTime() > DAY_MS))
      notes.push(t(origin === 'outline' ? 'wf.old.outline' : 'wf.old.perimeter'));
    if (heat) notes.push(t('wf.heatOutside', { when: pacific(heat) }));
    const unknown = unknownLine(p, found ? num(p.near_mi)! : Infinity, about);
    if (unknown) notes.push(unknown);
  }

  const dates: [label: string, value: string][] = [];
  const date = (at: Date | null) => at ? pacific(at) : t('wf.date.none');
  if (origin !== 'point') dates.push([t(origin === 'outline' ? 'wf.date.outline' : 'wf.date.perimeter'), date(mapped)]);
  if (p._type === 'incident') dates.push([t('wf.date.report'), date(parseTime(p.modified_dt))]);
  const lastOk = parseTime(meta?.feed_last_ok?.[p._type === 'incident' ? 'incidents' : p.country === 'CA' ? 'perimeters_ca' : 'perimeters_us']);
  const generated = parseTime(meta?.generated_utc);
  if (lastOk && generated && lastOk < generated) dates.push([t('wf.date.source'), pacific(lastOk)]);

  const sample = (p.__src === BOARD_LAYER ? state.liveFcMeta[BOARD] : meta)?.sample ? t('wf.strip.sample') : '';
  const fire = (p.country === 'CA' ? 'CWFIS' : 'NIFC WFIGS') + (searched && heat ? ', NASA FIRMS' : '');
  const lines = searched ? `. ${t('wf.sources.lines', { source: 'OpenStreetMap' + monthOf(meta?.lines_date) })}` : '';
  return { sample, found, head, notes, dates, sources: fire + lines };
}

/** The near rows of a perimeter or incident record, in the two places they go; null when the feed says nothing about lines. */
export function wildfireNear(p: Props): { top: string; end: string } | null {
  const near = nearTexts(p);
  if (!near) return null;
  const top = (near.sample ? textLine(near.sample) : '') + saidLine(near.head) + near.notes.map(textLine).join('') + (near.found ? classTable(p) : '') +
    near.dates.map(([label, value]) => pair(label, value)).join('');
  return { top, end: pair(t('wf.sources'), near.sources) + line(`<strong>${escapeHtml(t('wf.notAlarm'))}</strong>`) };
}

/** The popup's near texts and the fire's name, type and state as plain text, without the line table; null as wildfireNear.
 *  A board fire goes by its own name, with its status and earlier distance under it. */
export function wildfireSummary(p: Props, board?: BoardFire): string | null {
  const near = nearTexts(p);
  if (!near) return null;
  const type = fireType(p.type_cat);
  return [
    near.sample,
    ...(board ? [board.fire, ...statusTexts(board)] : [fireName(p, p._type === 'incident')]),
    type && `${t('popup.type')}: ${type}`,
    fill(near.head.text, near.head.strong ?? ''),
    ...near.notes,
    ...near.dates.map(d => d.join(': ')),
    p.state && `${t('popup.state')}: ${p.state}`,
    `${t('wf.sources')}: ${near.sources}`,
    t('wf.notAlarm'),
  ].filter(Boolean).map(l => clipValue(String(l).replace(/[\p{Cc}\u2028\u2029]+/gu, ' ').trim())).join('\n');
}
