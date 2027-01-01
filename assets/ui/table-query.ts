// ─── The table's query state ─────────────────────────────────────────────────
// What the drawer's table asks and what it was answered, without a grid: the
// request and its options, the sort, grouping, sum field and summary bar, the
// rows, bars and totals, the checked ids and the active row, and which answer
// is too late to count. One instance per opened table: start() makes the first
// load, fileLanded() reads a new file, close() drops every answer still out.
// The gestures (refresh, sortBy, originalOrder, pressBar, groupInto,
// columnsShown) each change the question, reset what no longer holds and say
// what is asked again: fresh (the options resolved and the summary run) or the
// rows alone. The opening sort is fixed for the life of the table. A load that
// overtakes an unfinished fresh one runs the summary and prunes the checks for
// it; the focus row follows a fresh load only. `tell` hears that a
// load began, that it failed, or that the fields changed, and draws; the fields
// change in the turn that sends the `answer` notice. With `barsFilter` the bars
// are the table's conditions (pressedBy reads them, barClick makes the next),
// and the summary is asked without the pressed one so that every bar stays.
// Conditions: a bare request follows the view, one with a `where`, Area or ids
// of its own does not, one drawn as the map draws does both. A gesture that
// changes conditions (filterField, pressBar with `barsFilter`, showAll) is given
// the pane's write to the view and decides what goes through it;
// viewChanged() is for writes made elsewhere.
// Deps: state.ts, query/dataset-query.ts, filters.ts (drawnFilterLabels),
//       layers/layer-source.ts (layerSourceId), registry fuel.ts (fuelFold, the
//       fuel value maps), index.ts (layerById), area-filter.ts (areaCondition);
//       types: outcome.ts, condition-compile.ts, feature-id.ts, wildfire-strip.ts.
// Loaded by: ui-table.ts; table-query.test.ts.

import { state } from '../state.js';
import { fuelFold, EIA_FUEL_MAP, OSM_FUEL_MAP } from '../../src/colors/fuel.js';
import type { Condition } from '../../src/registry/condition-compile.js';
import { areaCondition, type AreaFilter } from '../../src/registry/area-filter.js';
import { layerById } from '../../src/registry/index.js';
import type { FeatureId } from '../feature-id.js';
import {
  query, aggregate, count, plannedReadBytes, QUERY_MAX_ROWS,
  type QueryOpts, type QueryRow, type FieldInfo, type Group,
  type AggregateResult, type CountResult,
} from '../query/dataset-query.js';
import type { Outcome } from '../../src/outcome.js';
import { drawnFilterLabels, type LegendView } from '../filters.js';
import { layerSourceId } from '../layers/layer-source.js';
import type { StripInput } from './wildfire-strip.js';

export interface TableRequest {
  layerId: string;
  where?: Condition[];
  area?: AreaFilter | null;
  asDrawn?: boolean;
  ids?: FeatureId[];
  focusId?: FeatureId;
}

/** One summary bar. `uncounted`: rows the summed field has no value for, so `sum` leaves them out. */
export interface Bar { id: string; label: string; color?: string; keys: (string | number)[]; count: number; sum: number; uncounted: number }

/** What the rows on screen passed; the pane puts it in words. `bar`: the bar's note or ''. */
export interface Seen extends Applied { view: DrawnView; opts: QueryOpts; areaDropped: boolean; bar: string }

/** What narrows the rows, from the request and, for a table drawn as the map draws, the view. */
interface Applied { where: Condition[]; area?: AreaFilter | null; ids?: readonly FeatureId[] }

/** Makes conditions the view's; or why they were refused, with nothing changed. */
type WriteView = (where: Condition[]) => string | null;

/** The starting question. A restore's fields are already checked against describe(). */
export interface TableSpec {
  req: TableRequest;
  fields: readonly FieldInfo[];   // every allowed field, in the pane's order
  partial: boolean;               // until the first answer says
  groupBy: string;                // '' = no grouping
  sumField: string;               // '' = count
  barFilter: string | null;       // Bar.id
  barsFilter?: boolean;           // the bars write and read the table's conditions, the layer's or its own; `barFilter` stays null
  sort?: { field: string; desc: boolean } | null;   // undefined: the opening sort
  opening?: { field: string; desc: boolean } | null;   // what the table opens with; undefined: by the sum field, descending
  marks?: { checked: readonly FeatureId[]; active: FeatureId | null };   // a restore's, applied by the first answer
  bars?: { field: string; order?: 'values' | 'down' };   // the layer's own look of its bars
  strip?: (seen: Seen, shown: number, rows: readonly QueryRow[]) => Promise<StripInput>;
}

export type Notice =
  | { kind: 'asking' }                    // a load began; not sent for a new file
  | { kind: 'failed'; reason: string }    // the rows on screen stay
  | { kind: 'answer';                     // the fields changed in this turn; nothing is drawn yet
      was?: readonly QueryRow[];          // a new file only: the rows still on screen
      strip?: StripInput;
      current(): boolean };               // false once a newer load, or close(), came

export interface TableQuery {
  checked: Set<FeatureId>;
  active: number;                         // index in rows, -1 = none
  readonly req: TableRequest;
  readonly sort: { field: string; desc: boolean } | null;
  readonly resorted: boolean;             // the sort, or that of the rows on screen, is not the opening one
  readonly groupBy: string;
  readonly sumField: string;
  readonly barFilter: string | null;
  readonly rows: readonly QueryRow[];     // the same array until the next answer
  readonly total: number;
  readonly truncated: boolean;
  readonly partial: boolean;
  readonly seen?: Seen;
  readonly bars: readonly Bar[];          // bars, groupTotal and rowCount change when the summary lands
  readonly groupTotal: number;            // of the pressed bars, else of all
  readonly groupUncounted: number;        // the rows groupTotal leaves out
  readonly rowCount: number;              // features matching, before a bar narrows them
  readonly pressed: readonly string[];    // barsFilter: the ids of the pressed bars

  plannedBytes(): Promise<number>;        // plannedReadBytes over the request as it resolves now
  start(): Promise<void>;                 // the first load; ends when `tell`'s draw has
  close(): void;
  // Before start() and after close() a gesture changes the question and asks nothing.
  refresh(): void;                        // the summary and the rows again
  // Another field: numbers descending, the rest ascending. The same field: the other direction, then the opening
  // sort; on the opening sort's own field, the two directions in turn.
  sortBy(field: string): void;
  originalOrder(): void;                  // the opening sort again; nothing when it is the sort
  // The pressed bar again: off. With `barsFilter` it sets the condition on the grouped field, the view's or, in a
  // table with conditions, an Area or rows of its own, that table's alone; `multi` adds or removes the bar.
  pressBar(id: string, multi?: boolean, write?: WriteView): string | null;   // why `write` refused, or null
  groupInto(groupBy: string, sumField: string): void;
  columnsShown(shown: ReadonlySet<string>): boolean;   // true: the sort column was hidden, so the sort changed
  viewChanged(): boolean;                 // true: the view's `where` is new to a table that shows it, so it is asked again
  // `conds` in place of the conditions on `field`: ids stay, with the conditions; else the table follows the view.
  filterField(field: string, conds: Condition[], write: WriteView): string | null;   // why `write` refused, or null
  showAll(write: () => void): void;       // the bar off, then the caller's writes, then the table follows the view
  conditions(): readonly Condition[];     // the view's for a table drawn as the map draws, else its own
  isolated(): boolean;                    // drawn as the map draws, under an isolating selection
  narrowed(): boolean;                    // by ids, a bar, conditions or an isolating selection
  fileLanded(): Promise<void>;            // waits for the draw in progress, then asks
}

/** The view settings a table drawn as the map draws is narrowed by. */
type DrawnView = LegendView & Pick<typeof state, 'area' | 'where' | 'sel' | 'layerVisibility'>;
const viewNow = (): DrawnView => {
  const { area, where, sel, layerVisibility, layerFilters, legendFilters, mwFilter, yearFilter } = state;
  return structuredClone({ area, where, sel, layerVisibility, layerFilters, legendFilters, mwFilter, yearFilter });
};
/** The part of a view that reaches the layer, to compare two views by. */
const reachOf = (layerId: string, v: DrawnView) => JSON.stringify(
  [v.layerVisibility[layerId], v.area, v.where[layerId], v.sel?.ids[layerId]?.length && [v.sel.mode, v.sel.ids[layerId]], drawnFilterLabels(layerId, v)]);

/** The ids an isolating selection leaves of a table drawn as the map draws. */
const isolatedBy = (layerId: string, opts: QueryOpts, sel: typeof state.sel): FeatureId[] | undefined =>
  opts.asDrawn && sel?.mode === 'isolate' && sel.ids[layerId]?.length ? sel.ids[layerId] : undefined;

const appliedTo = (layerId: string, opts: QueryOpts, view: DrawnView): Applied => ({
  where: [...(opts.where ?? []), ...(opts.asDrawn ? view.where[layerId] ?? [] : [])],
  area: opts.asDrawn ? view.area : opts.area,
  ids: isolatedBy(layerId, opts, view.sel) ?? opts.ids,
});

/** A bare request: the table shows what the view does. */
const follows = (req: TableRequest) => !(req.where || req.area !== undefined || req.asDrawn !== undefined || req.ids);

// What a bare request means: what the map draws when the layer is on, else the
// view's own `where` and Area for the layer.
function resolveOpts(req: TableRequest): QueryOpts {
  if (!follows(req)) {
    return { where: req.where, area: req.area ?? null, asDrawn: req.asDrawn, ids: req.ids };
  }
  if (state.layerVisibility[req.layerId]) return { asDrawn: true };
  return { where: state.where[req.layerId], area: state.area };
}

/** Every year from the last to the first in the layer's file, newest first. */
function yearsDown(layerId: string, field: string): string[] {
  let first = Infinity, last = -Infinity;
  for (const f of (state.sourcesData[layerSourceId(layerId)] ?? []) as GeoJSON.Feature[]) {
    const year = String(f.properties?.[field] ?? '');
    if (!/^\d{4}$/.test(year)) continue;
    first = Math.min(first, Number(year));
    last = Math.max(last, Number(year));
  }
  return last < first ? [] : Array.from({ length: last - first + 1 }, (_, i) => String(last - i));
}

/** `order`: the bars stand in this order, groups it does not list last, by count. `fill`: while there are groups,
 *  each id of `order` without one gets an empty bar. */
function barsOf(groups: Group[], groupBy: string, sumField: string, order?: readonly string[], fill = false): Bar[] {
  const fold = fuelFold(groupBy);
  const bars = new Map<string, Bar>();
  for (const g of groups) {
    const k = fold ? fold(g.key) : { id: String(g.key ?? ''), label: g.key === null ? '—' : String(g.key) };
    let b = bars.get(k.id);
    if (!b) bars.set(k.id, b = { ...k, keys: [], count: 0, sum: 0, uncounted: 0 });
    if (g.key !== null) b.keys.push(g.key);
    b.count += g.count;
    b.uncounted += g.uncounted?.[sumField] ?? 0;
    b.sum += sumField ? g.sums[sumField] ?? 0 : g.count;
  }
  if (fill && bars.size) for (const id of order ?? []) {
    if (!bars.has(id)) bars.set(id, { id, label: id, keys: [], count: 0, sum: 0, uncounted: 0 });
  }
  if (!order) return [...bars.values()].sort((a, b) => b.sum - a.sum);
  const rank = (b: Bar) => order.includes(b.id) ? order.indexOf(b.id) : order.length;
  return [...bars.values()].sort((a, b) => rank(a) - rank(b) || b.count - a.count);
}

/** The condition a request's own Area is on the layer, to stand beside the view's Area; none when it does not reach it. */
function areaOf(layerId: string, area: AreaFilter | null | undefined): Condition[] {
  const c = area && areaCondition(layerById(layerId)?.dataset, area);
  return c && typeof c === 'object' && 'field' in c ? [c] : [];
}

/** The condition a bar narrows the rows by. The fuel fold's Other holds the
 *  codes no fuel claims, which the schema's closed domain refuses, so it is
 *  every code but the claimed ones (a feature without a code included, as the
 *  bar counts it). */
const barCondition = (field: string, bar: Bar): Condition => bar.id === 'other' && fuelFold(field)
  ? { field, op: 'not_in', value: Object.values(field === 'energy_source' ? EIA_FUEL_MAP : OSM_FUEL_MAP).flat() }
  : { field, op: 'in', value: bar.keys };

/** The bar ids pressed by `conds`: the values of the one condition on `field`, when it has the form the bars
 *  write (`in`); else null. No table groups by a list field. */
export function pressedBy(conds: readonly Condition[], field: string): string[] | null {
  const on = conds.filter(c => c.field === field);
  return on.length === 1 && on[0].op === 'in' && Array.isArray(on[0].value)
    ? on[0].value.map(String) : null;
}

/** `conds` after a click on the bar `id`: that bar alone is pressed, or none when it was the only one; `multi`
 *  adds or removes it. Values stand in `order`, so the order of clicks does not change the condition. */
export function barClick(
  conds: readonly Condition[], field: string, id: string, multi: boolean, order: readonly string[] = [],
): Condition[] {
  const now = pressedBy(conds, field) ?? [];
  const rest = now.filter(v => v !== id);
  const next = multi ? (rest.length < now.length ? rest : [...now, id]) : now.length === 1 && !rest.length ? [] : [id];
  next.sort((a, b) => order.indexOf(a) - order.indexOf(b) || a.localeCompare(b));
  return [...conds.filter(c => c.field !== field),
    ...(next.length ? [{ field, op: 'in' as const, value: next }] : [])];
}

export function tableQuery(spec: TableSpec, tell: (n: Notice) => void | Promise<void>): TableQuery {
  let latest = 0;            // the latest load; an older one that lands later is dropped
  let ready = false;         // between start() and close()
  let closed = false;
  let owed = false;          // a fresh load has started and none has finished since
  let opened = false;        // the first load has its answer, rows or an error
  let areaDropped = false;   // the Area could not reach this layer, so the rows ignore it
  let asked: DrawnView | undefined;          // the view the summary was asked under; none after a failed one
  let drawing: Promise<void> | undefined;    // the last draw `tell` returned
  let marks = spec.marks;
  const viewWhere = () => JSON.stringify(state.where[spec.req.layerId] ?? []);
  let known = viewWhere();                   // the view's `where` this table last answered to
  const ask = (fresh: boolean) => { if (ready) void load(++latest, fresh); };
  let answered: TableSpec['sort'];           // the sort of the rows on screen; undefined before the first
  const opening = spec.opening !== undefined ? spec.opening : spec.sumField ? { field: spec.sumField, desc: true } : null;

  const q = {
    checked: new Set<FeatureId>(),
    active: -1,
    req: spec.req,
    opts: {} as QueryOpts,
    sort: spec.sort !== undefined ? spec.sort : opening,
    get resorted() {
      const other = (s: TableQuery['sort']) => s?.field !== opening?.field || s?.desc !== opening?.desc;
      return other(q.sort) || (answered !== undefined && other(answered));
    },
    groupBy: spec.groupBy,
    sumField: spec.sumField,
    barFilter: spec.barFilter,
    rows: [] as QueryRow[],
    total: 0,
    truncated: false,
    partial: spec.partial,
    seen: undefined as Seen | undefined,
    bars: [] as Bar[],
    groupTotal: 0,
    groupUncounted: 0,
    rowCount: 0,
    pressed: [] as string[],

    plannedBytes: () => plannedReadBytes(q.req.layerId, resolveOpts(q.req)),
    start() {
      if (closed) return Promise.resolve();
      ready = true;
      return load(++latest, true);
    },
    close() {
      latest++;
      ready = false;
      closed = true;
    },
    refresh: () => ask(true),
    sortBy(field: string) {
      const first = spec.fields.find(f => f.name === field)?.type === 'number';
      q.sort = q.sort?.field !== field ? { field, desc: first }
        : q.sort.desc === first || opening?.field === field ? { field, desc: !q.sort.desc }
        : opening;
      q.active = -1;
      ask(false);
    },
    originalOrder() {
      if (!q.resorted) return;
      q.sort = opening;
      q.active = -1;
      ask(false);
    },
    pressBar(id: string, multi = false, write?: WriteView) {
      if (!spec.barsFilter) {
        q.barFilter = q.barFilter === id ? null : id;
        q.checked.clear();
        ask(false);
        return null;
      }
      const { req, groupBy: field } = q;
      const own = req.where ?? [];
      const bare = follows(req);
      // The rows of a table drawn as the map draws pass its own conditions and the view's: the bars' field moves to the view's.
      const now = req.asDrawn ? [...q.conditions(), ...own.filter(c => c.field === field)] : bare ? q.conditions() : own;
      const next = barClick(now, field, id, multi, spec.fields.find(f => f.name === field)?.values);
      const reason = req.asDrawn || bare ? write?.(next) ?? null : null;
      if (reason !== null) return reason;
      q.checked.clear();
      if (!bare) q.req = { ...req, where: req.asDrawn ? own.filter(c => c.field !== field) : next };
      known = viewWhere();
      ask(true);
      return null;
    },
    groupInto(groupBy: string, sumField: string) {
      q.groupBy = groupBy;
      q.sumField = sumField;
      q.barFilter = null;
      ask(true);
    },
    columnsShown(shown: ReadonlySet<string>) {
      if (!q.sort || shown.has(q.sort.field)) return false;
      q.sort = q.sumField && shown.has(q.sumField) ? { field: q.sumField, desc: true } : null;
      q.active = -1;
      ask(false);
      return true;
    },
    viewChanged() {
      if (!(follows(q.req) || q.req.asDrawn) || viewWhere() === known) return false;
      known = viewWhere();
      ask(true);
      return true;
    },
    filterField(field: string, conds: Condition[], write: WriteView) {
      const { layerId, ids, asDrawn } = q.req;
      const next = [...q.conditions().filter(c => c.field !== field), ...conds];
      // The bars of a table of chosen rows are its own: the view keeps the condition it has on their field.
      const bars = ids && spec.barsFilter && q.groupBy !== field ? q.groupBy : null;
      const reason = write(bars === null ? next : [
        ...(state.where[layerId] ?? []).filter(c => c.field === bars), ...next.filter(c => c.field !== bars)]);
      if (reason !== null) return reason;
      if (ids) q.req = { layerId, ids, ...(asDrawn ? { asDrawn } : { where: next }) };
      else if (!follows(q.req)) q.req = { layerId };
      known = viewWhere();
      ask(true);
      return null;
    },
    showAll(write: () => void) {
      q.barFilter = null;
      write();
      if (!follows(q.req)) q.req = { layerId: q.req.layerId };
      known = viewWhere();
      ask(true);
    },
    conditions: (): readonly Condition[] => (q.opts.asDrawn ? state.where[q.req.layerId] : q.opts.where) ?? [],
    isolated: () => !!isolatedBy(q.req.layerId, q.opts, state.sel),
    narrowed: (): boolean => !!(q.req.ids || q.barFilter || q.conditions().length || q.isolated()),
    // The first load reads whatever file is there when it lands; rows being
    // drawn are drawn, scrolled to and highlighted before the file is read.
    async fileLanded() {
      if (!opened) return;
      for (let waited: Promise<void> | undefined; waited !== drawing;) {
        waited = drawing;
        await waited?.catch(() => {});   // a draw that failed does not keep the next file out
      }
      if (ready) void load(++latest, true, true);
    },
  };

  /** Run the query and the summary. `fresh`: a new request (resolve the
   *  options, run the summary, keep the checks that are still rows, bring in
   *  the focus row); else a sort or bar change, which does all but the focus
   *  row when it overtakes a fresh load or finds a drawn table's view changed.
   *  `follow`: a fresh load nobody asked for (the file changed), which keeps the
   *  active row and says nothing while it runs. */
  async function load(mine: number, fresh: boolean, follow = false): Promise<void> {
    if (!follow) void tell({ kind: 'asking' });
    const { layerId } = q.req;
    if (fresh || (q.opts.asDrawn && (!asked || reachOf(layerId, asked) !== reachOf(layerId, state)))) owed = true;
    const summed = owed;
    if (summed) {
      let opts = q.opts = resolveOpts(q.req);
      const view = viewNow();
      // barsFilter: the summary is asked without the pressed bars' own condition, so every bar stays.
      const conds = appliedTo(layerId, opts, view).where;
      const hidden = opts.asDrawn && !view.layerVisibility[layerId];   // a drawn table then has no rows, so no bars
      const pressed = spec.barsFilter && q.groupBy && !hidden ? pressedBy(conds, q.groupBy) : null;
      const isolated = isolatedBy(layerId, opts, view.sel);
      let asks = opts;
      if (pressed) {
        const where = conds.filter(c => c.field !== q.groupBy);
        asks = !opts.asDrawn ? { ...opts, where }
          : { where: [...where, ...areaOf(layerId, opts.area)], area: view.area, ids: isolated ? opts.ids?.filter(id => isolated.includes(id)) ?? isolated : opts.ids };
      }
      // The summary doubles as the check of the options: an Area that cannot
      // reach this layer is dropped (and says so) rather than failing the table.
      const summary = (o: QueryOpts): Promise<Outcome<AggregateResult | CountResult>> => q.groupBy
        ? aggregate(layerId, { ...o, groupBy: q.groupBy, sum: q.sumField ? [q.sumField] : [] })
        : count(layerId, o);
      let dropped = false;
      let s = await summary(asks);
      if (!s.ok && asks.area && !asks.asDrawn && s.code === 'area-unreachable') {
        asks = { ...asks, area: null };
        if (!opts.asDrawn) opts = { ...opts, area: null };
        dropped = true;
        s = await summary(asks);
      }
      // A kept selection's rows pass no condition, so the pressed total is then read from the rows themselves.
      const kept = opts.asDrawn && !isolated && !!view.sel?.ids[layerId]?.length;
      const once = pressed && kept ? await aggregate(layerId, {
        ...opts, groupBy: q.groupBy, sum: q.sumField ? [q.sumField] : [],
      }) : undefined;
      if (mine !== latest) return;
      q.opts = opts;
      asked = s.ok ? view : undefined;
      areaDropped = dropped;
      const look = spec.bars?.field === q.groupBy ? spec.bars : undefined;
      const order = look?.order === 'down' ? yearsDown(layerId, q.groupBy)
        : look?.order === 'values' ? spec.fields.find(f => f.name === q.groupBy)?.values : undefined;
      // A year a condition leaves out must not read as 0.
      const narrowed = [...(asks.where ?? []), ...(asks.asDrawn ? view.where[layerId] ?? [] : [])]
        .some(c => c.field === q.groupBy);
      q.bars = s.ok && 'groups' in s.result
        ? barsOf(s.result.groups, q.groupBy, q.sumField, order, look?.order === 'down' && !narrowed) : [];
      q.pressed = pressed ?? [];
      const counted = pressed ? q.bars.filter(b => pressed.includes(b.id)) : q.bars;
      q.groupTotal = once?.ok
        ? q.sumField ? once.result.groups.reduce((a, g) => a + (g.sums[q.sumField] ?? 0), 0) : once.result.total
        : q.groupBy ? counted.reduce((a, b) => a + b.sum, 0) : s.ok ? s.result.total : 0;
      q.groupUncounted = once?.ok ? once.result.groups.reduce((a, g) => a + (g.uncounted?.[q.sumField] ?? 0), 0)
        : counted.reduce((a, b) => a + b.uncounted, 0);
      q.rowCount = s.ok ? s.result.total : 0;
      // A bar filter (restored, or kept across a new `where`) holds only while its bar is still there.
      if (!q.bars.some(b => b.id === q.barFilter && b.keys.length)) q.barFilter = null;
    }
    const bar = q.bars.find(b => b.id === q.barFilter);
    const where = bar ? [...(q.opts.where ?? []), barCondition(q.groupBy, bar)] : q.opts.where;
    const fields = spec.fields.map(f => f.name);
    const view = viewNow();
    const seen: Seen = { view, opts: q.opts, areaDropped, bar: bar ? `${q.groupBy}: ${bar.label}` : '',
      ...appliedTo(layerId, q.opts, view) };
    const r = await query(layerId, { ...q.opts, where, fields, limit: QUERY_MAX_ROWS,
      ...(q.sort && { orderBy: q.sort }) });
    if (mine !== latest) return;
    if (!r.ok) {
      marks = undefined;
      opened = true;
      owed = false;
      void tell({ kind: 'failed', reason: r.reason });
      return;
    }
    let rows = r.result.rows;
    // A popup's feature beyond the row limit still gets its row, first.
    const focus = fresh && !follow ? q.req.focusId : undefined;
    if (focus !== undefined && !rows.some(x => x.id === focus)) {
      const one = await query(layerId, { ...q.opts, ids: [focus], fields, limit: 1 });
      if (mine !== latest) return;
      if (one.ok && one.result.rows.length) rows = [...one.result.rows, ...rows];
    }
    let strip: StripInput | undefined;
    if (spec.strip) {
      strip = await spec.strip(seen, Math.max(r.result.total, rows.length), rows);
      if (mine !== latest) return;
    }
    // The rows change hands here, after the last wait before they are drawn: until then a click on a row on screen
    // means the row it shows.
    const was = follow ? q.rows : undefined;
    const active = was ? was[q.active]?.id ?? undefined : focus;
    const restored = marks;
    marks = undefined;
    opened = true;
    owed = false;
    q.rows = rows;
    answered = q.sort;
    q.seen = seen;
    q.total = r.result.total;
    q.truncated = r.result.truncated;
    q.partial = !r.result.complete;
    if (!bar) q.rowCount = r.result.total;
    q.active = active === undefined ? -1 : rows.findIndex(x => x.id === active);
    const ids = new Set(rows.map(x => x.id));
    // Checked rows and the active row come back only while they are still rows;
    // a new `where` keeps the checks still in the table.
    if (restored) q.checked = new Set(restored.checked.filter(id => ids.has(id)));
    else if (summed) q.checked = new Set([...q.checked].filter(id => ids.has(id)));
    if (restored?.active != null) q.active = rows.findIndex(x => x.id === restored.active);
    const drawn = tell({ kind: 'answer', was, strip, current: () => mine === latest });
    if (drawn) await (drawing = drawn);
  }

  return q;
}
