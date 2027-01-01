// The table's query state without a page: what a load keeps, drops and tells.
// Every answer of the dataset query is held until the test releases it.
// Deps: table-query.js (dataset-query.js mocked), state.js.

import { describe, it, expect, vi, beforeEach } from 'vitest';

type Cond = { field: string; op: string; value: unknown[] };
type Opts = { where?: Cond[]; area?: unknown; ids?: number[]; orderBy?: unknown; groupBy?: string; sum?: string[] };
type Held = { name: string; opts: Opts; release: () => void };

const h = vi.hoisted(() => ({
  held: [] as unknown[],
  rows: [] as number[],      // the ids in the layer
  noArea: false,             // a summary with an Area answers area-unreachable
  cap: Infinity,             // the row limit of a query that names no ids
  down: false,               // a query fails
}));

const kind = (id: number) => id < 30 ? 'low' : 'high';
const matching = (o: Opts) => h.rows.filter(id => (!o.ids || o.ids.includes(id))
  && (o.where ?? []).every(c => c.value.includes(kind(id))));

function summary(o: Opts) {
  if (h.noArea && o.area) return { ok: false, code: 'area-unreachable', reason: 'area' };
  const ids = matching(o);
  return { ok: true, result: { complete: true, total: ids.length,
    groups: [...new Set(ids.map(kind))].map(key => ({ key, count: ids.filter(i => kind(i) === key).length, sums: {} })) } };
}
function rowsOf(o: Opts) {
  if (h.down) return { ok: false, code: 'failed', reason: 'offline' };
  const all = matching(o);
  const ids = o.ids ? all : all.slice(0, h.cap);
  return { ok: true, result: { complete: true, total: all.length, truncated: ids.length < all.length,
    rows: ids.map(id => ({ id, props: {} })) } };
}

vi.mock('../query/dataset-query.js', () => {
  const held = (name: string, answer: (o: Opts) => unknown) => (_layer: string, opts: Opts) =>
    new Promise(resolve => {
      // The answer is what the data says when the question is asked.
      const result = answer(opts);
      h.held.push({ name, opts, release: () => resolve(result) });
    });
  return { count: held('count', summary), aggregate: held('aggregate', summary), query: held('query', rowsOf),
    plannedReadBytes: async () => 0, QUERY_MAX_ROWS: 1000 };
});

import { tableQuery, type Notice, type TableSpec, type TableQuery } from './table-query.js';
import { state } from '../state.js';

const LAYER = 'osm-substations-points';
const HIGH: Cond[] = [{ field: 'sub_type', op: 'in', value: ['high'] }];
const LOW: Cond[] = [{ field: 'sub_type', op: 'in', value: ['low'] }];

const held = () => h.held as Held[];
const tick = () => new Promise(r => setTimeout(r, 0));
const release = async (i = 0) => { held().splice(i, 1)[0].release(); await tick(); };
const drain = async () => { await tick(); while (held().length) await release(); };
const asked = () => held().map(c => c.name);

const notices: Notice[] = [];
function table(spec: Partial<TableSpec> = {}, onAnswer?: (q: TableQuery, n: Notice) => void) {
  const q: TableQuery = tableQuery({
    req: { layerId: LAYER }, fields: [], partial: false, groupBy: 'sub_type', sumField: '', barFilter: null, ...spec,
  }, n => { notices.push(n); onAnswer?.(q, n); });
  return q;
}
async function started(spec: Partial<TableSpec> = {}, onAnswer?: (q: TableQuery, n: Notice) => void) {
  const q = table(spec, onAnswer);
  void q.start();
  await drain();
  notices.length = 0;
  return q;
}
const ids = (q: TableQuery) => q.rows.map(r => r.id);
/** The view's conditions change under a table drawn from them, which loads again. */
function viewWhere(q: TableQuery, where: Cond[]) {
  state.where = { [LAYER]: where as never };
  q.refresh();
}

beforeEach(() => {
  Object.assign(state, { where: {}, area: null, sel: null, layerVisibility: {} });
  Object.assign(h, { held: [], rows: [11, 21, 31, 41], noArea: false, cap: Infinity, down: false });
  notices.length = 0;
});

describe('a table\'s query state', () => {
  it('keeps the bars and rows of a layer the Area cannot reach, and says the Area was left out', async () => {
    state.area = { kind: 'state', codes: ['TX'] } as never;
    h.noArea = true;
    const q = await started();
    expect({ rows: ids(q), bars: q.bars.map(b => b.id), dropped: q.seen?.areaDropped, area: q.seen?.opts.area })
      .toEqual({ rows: [11, 21, 31, 41], bars: ['low', 'high'], dropped: true, area: null });
  });

  it('shows every row when the bar it was filtered to is gone', async () => {
    const q = await started({ barFilter: 'gone' });
    expect({ bar: q.barFilter, rows: ids(q) }).toEqual({ bar: null, rows: [11, 21, 31, 41] });
  });

  it('brings in the focus row on a fresh load and not on a sort', async () => {
    h.cap = 2;
    const q = await started({ req: { layerId: LAYER, focusId: 41 } });
    expect({ rows: ids(q), active: q.active }).toEqual({ rows: [41, 11, 21], active: 0 });
    q.sortBy('name');
    await drain();
    expect({ rows: ids(q), active: q.active }).toEqual({ rows: [11, 21], active: -1 });
  });

  it('keeps a check only while its id is still a row', async () => {
    const q = await started();
    q.checked = new Set([11, 41]);
    viewWhere(q, HIGH);
    await drain();
    expect([...q.checked]).toEqual([41]);
  });

  it('gives a sort that overtakes a fresh load the summary and the pruning it was owed', async () => {
    const q = await started();
    q.checked = new Set([11, 41]);
    viewWhere(q, HIGH);
    q.sortBy('name');
    expect(asked()).toEqual(['aggregate', 'aggregate']);
    await drain();
    expect({ bars: q.bars.map(b => b.id), total: q.rowCount, checked: [...q.checked] })
      .toEqual({ bars: ['high'], total: 2, checked: [41] });
  });

  it('keeps the second of two changes when the answers arrive in reverse order', async () => {
    const q = await started();
    viewWhere(q, HIGH);
    viewWhere(q, LOW);
    await release(1);          // the second summary
    await release(1);          // its rows
    await release(0);          // the first summary, late
    expect(held()).toEqual([]);
    expect({ rows: ids(q), bars: q.bars.map(b => b.id), where: q.conditions() })
      .toEqual({ rows: [11, 21], bars: ['low'], where: LOW });
  });

  it('tells nothing and changes no rows once closed', async () => {
    const q = await started();
    viewWhere(q, HIGH);
    await release();           // the summary; the rows stay held
    notices.length = 0;
    q.close();
    await drain();
    q.refresh();
    await q.fileLanded();
    expect({ notices, asked: asked(), rows: ids(q) }).toEqual({ notices: [], asked: [], rows: [11, 21, 31, 41] });
  });

  it('reads a new file with the old rows beside the answer, the active row kept by id and the fields already new', async () => {
    let atNotice: unknown;
    const q = await started({}, (table_, n) => {
      if (n.kind === 'answer') atNotice = { rows: ids(table_), active: table_.active, was: n.was?.map(r => r.id) };
    });
    q.active = 1;              // id 21
    h.rows = [7, 11, 21];
    void q.fileLanded();
    await tick();
    await release();           // the summary
    expect(ids(q)).toEqual([11, 21, 31, 41]);
    await drain();
    expect(atNotice).toEqual({ rows: [7, 11, 21], active: 2, was: [11, 21, 31, 41] });
    expect(notices.map(n => n.kind)).toEqual(['answer']);
  });
});

describe('a gesture: what it resets and what it asks', () => {
  const fields = [{ name: 'name', type: 'string', ops: [] }, { name: 'circuits', type: 'number', ops: [] }] as TableSpec['fields'];
  const orderBy = () => held()[0].opts.orderBy;

  it('sort: the rows only; no active row at once, checks kept; a number starts descending, a text ascending', async () => {
    const q = await started({ fields });
    q.checked = new Set([21]);
    q.active = 1;
    q.sortBy('circuits');
    expect({ active: q.active, checked: [...q.checked], asked: asked(), orderBy: orderBy() })
      .toEqual({ active: -1, checked: [21], asked: ['query'], orderBy: { field: 'circuits', desc: true } });
    await drain();
    q.sortBy('circuits');
    expect(orderBy()).toEqual({ field: 'circuits', desc: false });
    await drain();
    q.sortBy('name');
    expect(orderBy()).toEqual({ field: 'name', desc: false });
    await drain();
    expect([...q.checked]).toEqual([21]);
  });

  it('bar: the rows only, checks cleared at once; the pressed bar again is off', async () => {
    const q = await started();
    const checks = q.checked;
    checks.add(11);
    q.pressBar('high');
    expect({ checked: [...checks], same: q.checked === checks, bar: q.barFilter, asked: asked(), where: held()[0].opts.where })
      .toEqual({ checked: [], same: true, bar: 'high', asked: ['query'], where: HIGH });
    await drain();
    expect(ids(q)).toEqual([31, 41]);
    checks.add(31);
    q.pressBar('high');
    expect({ checked: [...checks], bar: q.barFilter, asked: asked(), where: held()[0].opts.where })
      .toEqual({ checked: [], bar: null, asked: ['query'], where: undefined });
  });

  it('grouping: the bar off, and the summary asked with the new grouping', async () => {
    const q = await started({ barFilter: 'high' });
    q.groupInto('status', 'circuits');
    expect({ bar: q.barFilter, asked: asked(), groupBy: held()[0].opts.groupBy, sum: held()[0].opts.sum })
      .toEqual({ bar: null, asked: ['aggregate'], groupBy: 'status', sum: ['circuits'] });
  });

  it.each([
    ['shown', ['circuits'], { field: 'circuits', desc: true }],
    ['hidden too', ['kind'], null],
  ])('hiding the sorted column, the sum field %s: the rows only, no active row at once', async (_what, shown, sort) => {
    const q = await started({ fields, sumField: 'circuits', sort: { field: 'name', desc: false } });
    q.active = 1;
    const changed = q.columnsShown(new Set(shown));
    expect({ changed, sort: q.sort, active: q.active, asked: asked(), orderBy: orderBy() })
      .toEqual({ changed: true, sort, active: -1, asked: ['query'], orderBy: sort ?? undefined });
  });

  it('hiding another column asks nothing and resets nothing', async () => {
    const q = await started({ fields, sort: { field: 'name', desc: false } });
    q.active = 1;
    expect({ changed: q.columnsShown(new Set(['name'])), sort: q.sort, active: q.active, asked: asked() })
      .toEqual({ changed: false, sort: { field: 'name', desc: false }, active: 1, asked: [] });
  });

  it('asks nothing before start(), and the first load uses it', async () => {
    const q = table({ fields });
    q.sortBy('name');
    expect(asked()).toEqual([]);
    void q.start();
    await tick();
    await release();           // the summary
    expect(orderBy()).toEqual({ field: 'name', desc: false });
  });
});

describe('the conditions a table shows', () => {
  const put = (where: Cond[]) => { state.where = { [LAYER]: where as never }; };
  const write = (where: unknown[]) => { put(where as Cond[]); return null; };
  const filter = (q: TableQuery, conds: Cond[]) => q.filterField('sub_type', conds as never, write);
  beforeEach(() => { h.rows = [10, 11, 40]; });

  it('asks again when the view\'s conditions change under a table that shows them, once per change', async () => {
    for (const req of [{ layerId: LAYER }, { layerId: LAYER, asDrawn: true }]) {
      put([]);
      const q = await started({ req });
      expect(q.viewChanged()).toBe(false);
      put(LOW);
      expect(q.viewChanged()).toBe(true);
      expect(asked()).toEqual(['aggregate']);
      await drain();
      expect(q.viewChanged()).toBe(false);
      expect(asked()).toEqual([]);
    }
  });

  it('leaves a table with conditions, an Area or rows of its own alone when the view changes', async () => {
    for (const own of [{ where: HIGH as never }, { area: null }, { ids: [40] }]) {
      put([]);
      const q = await started({ req: { layerId: LAYER, ...own } });
      put(LOW);
      expect(q.viewChanged()).toBe(false);
      expect(asked()).toEqual([]);
    }
  });

  it('follows the view after a column filter, and asks once for it', async () => {
    const q = await started({ req: { layerId: LAYER, where: HIGH as never } });
    expect(ids(q)).toEqual([40]);
    filter(q, LOW);
    expect(state.where[LAYER]).toEqual(LOW);
    expect(q.viewChanged()).toBe(false);
    expect(asked()).toEqual(['aggregate']);
    await drain();
    expect(q.req).toEqual({ layerId: LAYER });
    expect(ids(q)).toEqual([10, 11]);
  });

  it('keeps chosen rows under a column filter, with the filter beside them', async () => {
    const q = await started({ req: { layerId: LAYER, ids: [11, 40] } });
    filter(q, LOW);
    await drain();
    expect(q.req).toEqual({ layerId: LAYER, ids: [11, 40], where: LOW });
    expect(ids(q)).toEqual([11]);
    const drawn = await started({ req: { layerId: LAYER, ids: [11, 40], asDrawn: true } });
    filter(drawn, LOW);
    await drain();
    expect(drawn.req).toEqual({ layerId: LAYER, ids: [11, 40], asDrawn: true });
  });

  it('changes nothing and asks nothing when the view refuses a filter or a bar', async () => {
    const q = await started({ barsFilter: true });
    q.checked = new Set([11]);
    expect(q.filterField('sub_type', LOW as never, () => 'no')).toBe('no');
    expect(q.pressBar('low', false, () => 'no')).toBe('no');
    expect({ req: q.req, checked: [...q.checked], asked: asked() })
      .toEqual({ req: { layerId: LAYER }, checked: [11], asked: [] });
  });

  it('a bar that filters sets the view\'s condition for a table that follows it, clears the checks and asks once', async () => {
    const q = await started({ barsFilter: true });
    q.checked = new Set([11]);
    q.pressBar('low', false, write);
    expect({ view: state.where[LAYER], checked: [...q.checked], changed: q.viewChanged(), asked: asked() })
      .toEqual({ view: LOW, checked: [], changed: false, asked: ['aggregate'] });
    await drain();
    expect({ rows: ids(q), pressed: q.pressed, bar: q.barFilter }).toEqual({ rows: [10, 11], pressed: ['low'], bar: null });
  });

  it('names both the request\'s and the view\'s conditions for the rows of a drawn table', async () => {
    put(LOW);
    const q = await started({ req: { layerId: LAYER, asDrawn: true, where: HIGH as never } });
    expect(q.seen?.where).toEqual([...HIGH, ...LOW]);
  });

  it('a bar that filters a table of chosen rows changes its own conditions, keeps its rows and leaves the view alone', async () => {
    const q = await started({ req: { layerId: LAYER, ids: [11, 40] }, barsFilter: true });
    q.pressBar('high', false, () => { throw new Error('wrote to the view'); });
    await drain();
    expect(q.req).toEqual({ layerId: LAYER, ids: [11, 40], where: HIGH });
    expect(ids(q)).toEqual([40]);
  });

  it('shows all: the bar is off before the writes, and the request follows the view after them', async () => {
    const q = await started({ req: { layerId: LAYER, ids: [11, 40] }, barFilter: 'high' });
    expect(ids(q)).toEqual([40]);
    let during: unknown;
    q.showAll(() => { during = [q.barFilter, q.req.ids]; put([]); });
    expect(during).toEqual([null, [11, 40]]);
    expect(q.viewChanged()).toBe(false);
    await drain();
    expect(q.req).toEqual({ layerId: LAYER });
    expect(ids(q)).toEqual([10, 11, 40]);
    expect(q.narrowed()).toBe(false);
  });

  it('says what narrows the rows: ids, a bar, conditions, an isolating selection of a drawn table', async () => {
    const says = async (spec: Partial<TableSpec>) => {
      const q = await started(spec);
      return [q.narrowed(), q.isolated(), q.conditions()];
    };
    expect(await says({})).toEqual([false, false, []]);
    expect(await says({ req: { layerId: LAYER, ids: [10] } })).toEqual([true, false, []]);
    expect(await says({ barFilter: 'low' })).toEqual([true, false, []]);
    put(LOW);
    expect(await says({ req: { layerId: LAYER, where: HIGH as never } })).toEqual([true, false, HIGH]);
    expect(await says({ req: { layerId: LAYER, asDrawn: true } })).toEqual([true, false, LOW]);
    put([]);
    state.sel = { mode: 'isolate', ids: { [LAYER]: [10] } } as never;
    expect(await says({})).toEqual([false, false, []]);
    expect(await says({ req: { layerId: LAYER, asDrawn: true } })).toEqual([true, true, []]);
  });
});

describe('back to the sort the table opened with', () => {
  const fields = ['name', 'circuits', 'miles'].map(name => ({ name, type: name === 'name' ? 'string' : 'number', ops: [] })) as unknown as TableSpec['fields'];
  const orderBy = () => held()[0].opts.orderBy;
  const MILES = { field: 'miles', desc: true };
  const click = async (q: TableQuery, field: string) => {
    q.sortBy(field);
    const sort = q.sort;
    await drain();
    return sort;
  };

  it.each([
    ['file order', '', null],
    ['the sum field', 'miles', MILES],
  ])('a table opened in %s asks for that again, with the checks, bar and options kept', async (_what, sumField, sort) => {
    const q = await started({ fields, sumField, req: { layerId: LAYER, where: HIGH as never }, barFilter: 'high' });
    await click(q, 'name');
    q.checked = new Set([31]);
    q.active = 0;
    expect(q.resorted).toBe(true);
    q.originalOrder();
    expect({ sort: q.sort, resorted: q.resorted, active: q.active, checked: [...q.checked], bar: q.barFilter,
      asked: asked(), orderBy: orderBy(), where: held()[0].opts.where })
      .toEqual({ sort, resorted: true, active: -1, checked: [31], bar: 'high', asked: ['query'],
        orderBy: sort ?? undefined, where: [...HIGH, ...HIGH] });
    await drain();
    expect(q.resorted).toBe(false);
  });

  it('can be asked again when the way back failed, since the rows on screen keep the other sort', async () => {
    const q = await started({ fields, sumField: 'miles' });
    await click(q, 'name');
    h.down = true;
    q.originalOrder();
    await drain();
    expect({ failed: notices.at(-1)!.kind, resorted: q.resorted }).toEqual({ failed: 'failed', resorted: true });
    h.down = false;
    q.originalOrder();
    expect(orderBy()).toEqual(MILES);
    await drain();
    expect(q.resorted).toBe(false);
  });

  it('asks nothing when the sort is the opening one', async () => {
    const q = await started({ fields, sumField: 'miles' });
    q.active = 1;
    q.originalOrder();
    expect({ resorted: q.resorted, active: q.active, asked: asked() }).toEqual({ resorted: false, active: 1, asked: [] });
  });

  it.each([
    ['name', '', [{ field: 'name', desc: false }, { field: 'name', desc: true }, null]],
    ['circuits', 'miles', [{ field: 'circuits', desc: true }, { field: 'circuits', desc: false }, MILES]],
    ['miles', 'miles', [{ field: 'miles', desc: false }, MILES, { field: 'miles', desc: false }]],
  ])('a third click on %s (opened by "%s") ends the turns, but on the opening column they go on', async (field, sumField, turns) => {
    const q = await started({ fields, sumField });
    expect([await click(q, field), await click(q, field), await click(q, field)]).toEqual(turns);
  });

  it('a restored sort and sum field are not the opening ones; a header in its second direction goes back at once', async () => {
    const restored = { fields, sumField: 'circuits', opening: MILES, sort: { field: 'name', desc: true } };
    const q = await started(restored);
    expect(q.resorted).toBe(true);
    expect(await click(q, 'name')).toEqual(MILES);
    const again = await started(restored);
    again.originalOrder();
    expect(orderBy()).toEqual(MILES);
  });

  it('hiding the sorted column sorts by the sum field, and the way back is still the opening sort', async () => {
    const q = await started({ fields, sumField: 'circuits', opening: MILES });
    await click(q, 'name');
    q.columnsShown(new Set(['circuits']));
    expect(q.sort).toEqual({ field: 'circuits', desc: true });
    await drain();
    q.originalOrder();
    expect(orderBy()).toEqual(MILES);
  });
});
