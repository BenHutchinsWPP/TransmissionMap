// @vitest-environment jsdom
// What each table gesture asks of the dataset query (count / aggregate / query,
// with their options) and what it leaves checked and active; a restore putting
// the pane and its snapshot in place before its first wait; answers arriving
// after a newer request. Every answer is held until the test releases it.
// Deps: ui-table.js (dataset-query.js and map-api.js mocked), drawer.js
//       (paneOpen), test-drawer-env.js, state.js, state-bus.js.

import { describe, it, expect, vi, beforeAll, afterAll, afterEach, beforeEach } from 'vitest';

const LAYER = 'osm-substations-points';
const row = (id: number, name: string, nominal_kv: number, sub_type: string, status: string) =>
  ({ id, props: { name, operator: name, nominal_kv, sub_type, status, circuits: 1 } as Record<string, unknown> });
const ROWS = [
  row(11, 'Alpha', 500, 'transmission', 'on'),
  row(21, 'Bravo', 230, 'transmission', 'on'),
  row(31, 'Charlie', 115, 'distribution', 'on'),
  row(41, 'Delta', 69, 'distribution', 'off'),
];
const FIELDS = [
  { name: 'name', type: 'string', ops: [] },
  { name: 'operator', type: 'string', ops: [] },
  { name: 'nominal_kv', type: 'number', ops: ['>=', '<='] },
  { name: 'sub_type', type: 'string', ops: ['in'], values: ['transmission', 'distribution'] },
  { name: 'status', type: 'string', ops: ['in'], values: ['on', 'off'] },
  { name: 'circuits', type: 'number', ops: ['>=', '<='] },
];
type Cond = { field: string; op: string; value: unknown[] };
type Opts = { where?: Cond[]; area?: unknown; ids?: number[]; limit?: number; groupBy?: string; sum?: string[];
  orderBy?: { field: string; desc: boolean } };
type Call = [name: string, layer: string, opts: Opts];

const h = vi.hoisted(() => ({
  calls: [] as unknown[],
  held: [] as (() => void)[],
  cap: Infinity,           // the row limit of a query that names no ids
  noArea: false,           // a summary with an Area answers area-unreachable
  noRows: false,           // a rows query fails
}));

const matching = (o: Opts) => ROWS.filter(r => (!o.ids || o.ids.includes(r.id))
  && (o.where ?? []).every(c => c.value.includes(r.props[c.field])));

function summary(o: Opts) {
  if (h.noArea && o.area) return { ok: false, code: 'area-unreachable', reason: 'area' };
  const rows = matching(o);
  const keys = o.groupBy ? [...new Set(rows.map(r => r.props[o.groupBy!]))] : [];
  return { ok: true, result: { complete: true, total: rows.length, ...(o.groupBy && { groups: keys.map(key => {
    const g = rows.filter(r => r.props[o.groupBy!] === key);
    return { key, count: g.length, sums: Object.fromEntries((o.sum ?? []).map(f => [f, g.reduce((a, r) => a + Number(r.props[f]), 0)])) };
  }) }) } };
}

function rowsOf(o: Opts) {
  if (h.noRows) return { ok: false, code: 'failed', reason: 'down' };
  const all = matching(o);
  if (o.orderBy) {
    const { field, desc } = o.orderBy;
    all.sort((a, b) => String(a.props[field]).localeCompare(String(b.props[field]), 'en', { numeric: true }) * (desc ? -1 : 1));
  }
  const rows = o.ids ? all : all.slice(0, h.cap);
  return { ok: true, result: { complete: true, total: all.length, truncated: rows.length < all.length, fields: [],
    rows: rows.map(r => ({ ...r, feature: { type: 'Feature', properties: r.props, geometry: null } })) } };
}

vi.mock('../query/dataset-query.js', async (orig) => {
  const held = (name: string, answer: (o: Opts) => unknown) => (layer: string, o: Opts) => {
    h.calls.push([name, layer, o]);
    return new Promise(resolve => { h.held.push(() => resolve(answer(o))); });
  };
  return {
    ...(await orig<typeof import('../query/dataset-query.js')>()),
    describe: (layerId: string) => ({ ok: true, result: { layerId, queryable: true, kind: 'pmtiles', complete: true, idField: 'fid', fields: FIELDS } }),
    hasColumns: () => false,
    count: held('count', summary),
    aggregate: held('aggregate', summary),
    query: held('query', rowsOf),
  };
});

vi.mock('../map-api.js', async () => {
  const { state } = await import('../state.js');
  const { emit } = await import('../state-bus.js');
  return {
    setWhere: (id: string, conds: Cond[]) => {
      const where = { ...state.where };
      if (conds.length) where[id] = conds as never; else delete where[id];
      state.where = where;
      emit('url:write');
      return { ok: true, result: { id, conditions: conds.length } };
    },
  };
});

// jsdom has no CSS.escape.
(globalThis as { CSS?: unknown }).CSS ??= { escape: (s: string) => s.replace(/["\\]/g, '\\$&') };

import { showTable, closeTable, startRestore } from './ui-table.js';
import { paneOpen } from './drawer.js';
import { installDrawerEnv, resetDrawerEnv } from './test-drawer-env.js';
import { QUERY_MAX_ROWS } from '../query/dataset-query.js';
import { state } from '../state.js';
import { emit } from '../state-bus.js';
import { t } from '../../src/i18n/index.js';

const DISTRIBUTION: Cond[] = [{ field: 'sub_type', op: 'in', value: ['distribution'] }];
const BY_KV = { field: 'nominal_kv', desc: true };
/** The expected summary and rows calls of a table with no own options. */
const SUMMARY = (o: Opts = {}): Call => ['aggregate', LAYER, { area: null, groupBy: 'sub_type', sum: ['nominal_kv'], ...o }];
const QUERY = (o: Opts = {}): Call => ['query', LAYER,
  { area: null, fields: FIELDS.map(f => f.name), limit: QUERY_MAX_ROWS, orderBy: BY_KV, ...o } as Opts];

const q = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const all = (sel: string) => [...document.querySelectorAll<HTMLElement>(sel)];
const tick = () => new Promise(r => setTimeout(r, 0));
/** Release the oldest held answer and let what follows it run. */
const answer = async () => { h.held.shift()!(); await tick(); };
const drain = async () => { await tick(); while (h.held.length) await answer(); };

const nameOf = (r: Element) => r.children[2].textContent;
const names = () => all('.td-row').map(nameOf);
/** The checked rows and the active row, by name. */
const marks = () => ({
  checked: all('.td-row[aria-selected="true"]').map(nameOf),
  active: all('.td-row--active').map(nameOf)[0] ?? null,
});
const bars = () => all('.td-bar').map(b => b.dataset.bar);
const check = (...rows: number[]) => rows.forEach(i => q(`.td-row[data-i="${i}"] .td-check input`).click());
const activate = (i: number) => q(`.td-row[data-i="${i}"] .tabulator-cell:nth-child(3)`).click();

/** Run one gesture, answer all it asks, and return what it asked. */
async function asked(gesture: () => void) {
  h.calls.length = 0;
  gesture();
  await drain();
  return h.calls;
}
async function open(req: Parameters<typeof showTable>[0] = { layerId: LAYER }) {
  const done = showTable(req);
  await drain();
  await done;
}
const sort = (field: string) => q(`.td-sort[data-sort="${field}"]`).click();
const bar = (id: string) => q(`[data-bar="${id}"]`).click();
const choose = (sel: string, value: string) => {
  q<HTMLSelectElement>(sel).value = value;
  q(sel).dispatchEvent(new Event('change'));
};
const refresh = () => q('.td-refresh').click();
const hide = (col: string) => { q('.td-cols').click(); q(`[data-col="${col}"]`).click(); };
const showAll = () => { expect(q('.td-unfilter').hidden).toBe(false); q('.td-unfilter').click(); };
const elsewhere = (where: Cond[]) => { state.where = { [LAYER]: where as never }; emit('url:write'); };

beforeAll(() => {
  const env = installDrawerEnv();
  Object.defineProperty(env.container, 'clientHeight', { value: 800, configurable: true });
});
afterAll(resetDrawerEnv);
beforeEach(() => {
  Object.assign(state, { where: {}, area: null, sel: null });
  Object.assign(h, { calls: [], held: [], cap: Infinity, noArea: false, noRows: false });
});
afterEach(async () => {
  await drain();
  q('.td-cols-default').click();      // the shown columns last the session
  closeTable();
});

describe('what each table gesture asks', () => {
  it('open: the summary, then the rows; nothing checked or active', async () => {
    expect(await asked(() => { void showTable({ layerId: LAYER }); })).toEqual([SUMMARY(), QUERY()]);
    expect(marks()).toEqual({ checked: [], active: null });
  });

  it('restore: the snapshot\'s grouping, bar and sort; its checks that are rows and its active row', async () => {
    const calls = await asked(() => void startRestore({
      req: { layerId: LAYER }, sort: { field: 'name', desc: false }, groupBy: 'status', sumField: 'circuits',
      barFilter: 'on', shown: ['name', 'nominal_kv'], checked: [21, 999], active: 31, scrollTop: 0,
    }));
    expect(calls).toEqual([
      SUMMARY({ groupBy: 'status', sum: ['circuits'] }),
      QUERY({ where: [{ field: 'status', op: 'in', value: ['on'] }], orderBy: { field: 'name', desc: false } }),
    ]);
    expect(marks()).toEqual({ checked: ['Bravo'], active: 'Charlie' });
  });

  it.each([
    ['the sorted field', 'nominal_kv', false],
    ['another field', 'name', false],
  ])('sort by %s: the rows only; checks stay, no active row', async (_what, field, desc) => {
    await open();
    check(1);
    activate(0);
    expect(await asked(() => sort(field))).toEqual([QUERY({ orderBy: { field, desc } })]);
    expect(marks()).toEqual({ checked: ['Bravo'], active: null });
  });

  it('a bar pressed, then pressed again: the rows only; checks and active row cleared', async () => {
    await open();
    check(1);
    activate(0);
    expect(await asked(() => bar('distribution'))).toEqual([QUERY({ where: DISTRIBUTION })]);
    expect(marks()).toEqual({ checked: [], active: null });
    check(0);
    activate(1);
    expect(await asked(() => bar('distribution'))).toEqual([QUERY()]);
    expect(marks()).toEqual({ checked: [], active: null });
  });

  it('a bar pressed: the boxes and the Select label drop the checks before the rows land', async () => {
    await open();
    const none = q('.td-select').getAttribute('aria-label');
    check(1);
    expect(q('.td-select').getAttribute('aria-label')).toBe(t('table.select', { n: '1' }));
    bar('distribution');
    expect({ checked: marks().checked, select: q('.td-select').getAttribute('aria-label') }).toEqual({ checked: [], select: none });
    expect(h.held).toHaveLength(1);
  });

  it.each([
    ['group by', '.td-groupby', 'status', SUMMARY({ groupBy: 'status' })],
    ['sum', '.td-sum', 'circuits', SUMMARY({ sum: ['circuits'] })],
  ])('%s: the summary and the rows without the bar; checks stay, no active row', async (_what, sel, value, expected) => {
    await open();
    bar('distribution');
    await drain();
    check(0);
    activate(1);
    expect(await asked(() => choose(sel, value))).toEqual([expected, QUERY()]);
    expect(marks()).toEqual({ checked: ['Charlie'], active: null });
  });

  it('refresh: the summary and the rows; checks stay, no active row', async () => {
    await open();
    check(1);
    activate(0);
    expect(await asked(refresh)).toEqual([SUMMARY(), QUERY()]);
    expect(marks()).toEqual({ checked: ['Bravo'], active: null });
  });

  it('hiding the sorted sum column: the rows, unsorted; checks stay, no active row', async () => {
    await open();
    check(1);
    activate(0);
    expect(await asked(() => hide('nominal_kv'))).toEqual([QUERY({ orderBy: undefined })]);
    expect(marks()).toEqual({ checked: ['Bravo'], active: null });
  });

  it('hiding another sorted column: the rows by the sum field; checks stay, no active row', async () => {
    await open();
    sort('name');
    await drain();
    check(1);
    activate(0);
    expect(await asked(() => hide('name'))).toEqual([QUERY()]);
    expect(marks()).toEqual({ checked: ['Bravo'], active: null });
  });

  it('a filter applied: the summary and the rows; checks that are still rows stay, no active row', async () => {
    await open();
    check(0, 2);
    activate(0);
    q('[data-filter="sub_type"]').click();
    q('.td-filterpop input[value="distribution"]').click();
    expect(await asked(() => q('.td-fp-apply').click())).toEqual([SUMMARY({ where: DISTRIBUTION }), QUERY({ where: DISTRIBUTION })]);
    expect(marks()).toEqual({ checked: ['Charlie'], active: null });
  });

  it('a filter cleared: the summary and the rows; checks stay, no active row', async () => {
    state.where = { [LAYER]: DISTRIBUTION as never };
    await open();
    check(0);
    activate(1);
    q('[data-filter="sub_type"]').click();
    expect(await asked(() => q('.td-fp-clear').click())).toEqual([SUMMARY(), QUERY()]);
    expect(marks()).toEqual({ checked: ['Charlie'], active: null });
  });

  it.each([
    ['its own conditions', { where: DISTRIBUTION as never }, { where: DISTRIBUTION }],
    ['selected ids', { ids: [21, 31] }, { ids: [21, 31] }],
  ])('show all rows on a table with %s: asks without them; checks stay, no active row', async (_what, own, opts) => {
    expect(await asked(() => { void showTable({ layerId: LAYER, ...own }); })).toEqual([SUMMARY(opts), QUERY(opts)]);
    check(0);
    activate(1);
    const checked = marks().checked;
    expect(await asked(showAll)).toEqual([SUMMARY(), QUERY()]);
    expect(marks()).toEqual({ checked, active: null });
  });

  it('a `where` set elsewhere reloads a table that follows the view', async () => {
    await open();
    check(0, 2);
    activate(0);
    expect(await asked(() => elsewhere(DISTRIBUTION))).toEqual([SUMMARY({ where: DISTRIBUTION }), QUERY({ where: DISTRIBUTION })]);
    expect(marks()).toEqual({ checked: ['Charlie'], active: null });
  });

  it('a `where` set elsewhere asks nothing for a table with its own conditions', async () => {
    await open({ layerId: LAYER, where: DISTRIBUTION as never });
    check(0);
    activate(1);
    expect(await asked(() => elsewhere([{ field: 'sub_type', op: 'in', value: ['transmission'] }]))).toEqual([]);
    expect(marks()).toEqual({ checked: ['Charlie'], active: 'Delta' });
  });

  it('a focusId beyond the row limit: open and refresh fetch its row and make it active; a sort does not', async () => {
    h.cap = 3;
    const focus: Call = ['query', LAYER, { area: null, ids: [41], fields: FIELDS.map(f => f.name), limit: 1 } as Opts];
    expect(await asked(() => { void showTable({ layerId: LAYER, focusId: 41 }); })).toEqual([SUMMARY(), QUERY(), focus]);
    expect(names()).toEqual(['Delta', 'Alpha', 'Bravo', 'Charlie']);
    expect(marks()).toEqual({ checked: [], active: 'Delta' });
    check(2);
    activate(1);
    expect(await asked(refresh)).toEqual([SUMMARY(), QUERY(), focus]);
    expect(marks()).toEqual({ checked: ['Bravo'], active: 'Delta' });
    expect(await asked(() => sort('name'))).toEqual([QUERY({ orderBy: { field: 'name', desc: false } })]);
    expect(names()).toEqual(['Alpha', 'Bravo', 'Charlie']);
    expect(marks()).toEqual({ checked: ['Bravo'], active: null });
  });

  it('startRestore has the pane in view and the snapshot saveable before its first wait', async () => {
    const snap = {
      req: { layerId: LAYER }, sort: { field: 'name', desc: true }, groupBy: 'status', sumField: 'circuits',
      barFilter: 'on', shown: ['name', 'nominal_kv'], checked: [21], active: 31, scrollTop: 40,
    };
    sessionStorage.clear();
    const done = startRestore(snap);
    expect(paneOpen('table')).toBe(true);
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    visibility.mockRestore();
    expect(JSON.parse(sessionStorage.getItem('tm-drawer')!).data.table).toEqual(snap);
    await drain();
    await done;
  });
});

describe('answers that arrive after a newer request', () => {
  it('a sort overtaking a reload\'s summary still shows the new summary', async () => {
    await open();
    elsewhere(DISTRIBUTION);
    sort('name');
    await drain();
    expect(names()).toEqual(['Charlie', 'Delta']);
    expect({ bars: bars(), total: q('.td-total').textContent }).toEqual({ bars: ['distribution'], total: '184' });
  });

  it('a sort overtaking a reload\'s rows still drops the checks that are no longer rows', async () => {
    await open();
    check(0, 2);
    elsewhere(DISTRIBUTION);
    await answer();                       // the summary; the rows stay held
    sort('name');
    await drain();
    expect(names()).toEqual(['Charlie', 'Delta']);
    expect(q('.td-select').getAttribute('aria-label')).toBe(t('table.select', { n: '1' }));
  });

  it('a sort after a reload whose rows failed asks the rows only', async () => {
    await open();
    h.noRows = true;
    expect(await asked(refresh)).toEqual([SUMMARY(), QUERY()]);
    h.noRows = false;
    expect(await asked(() => sort('name'))).toEqual([QUERY({ orderBy: { field: 'name', desc: false } })]);
  });

  it('two refreshes in a row under an unreachable Area keep the bars and the pill', async () => {
    state.area = { kind: 'state', codes: ['TX'] } as never;
    h.noArea = true;
    await open();
    refresh();
    refresh();
    await drain();
    expect({ bars: bars(), pill: all('.td-pill').map(p => p.textContent).includes(t('table.areaNotApplied')) })
      .toEqual({ bars: ['transmission', 'distribution'], pill: true });
  });
});
