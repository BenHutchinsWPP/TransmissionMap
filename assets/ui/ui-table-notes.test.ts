// @vitest-environment jsdom
// The table's pills and the CSV's note row name the filters the rows on screen
// passed: after the view moves on, while a load is in flight, and across a
// language change. Every answer is held until the test releases it.
// Deps: ui-table.js (dataset-query.js mocked), test-drawer-env.js, state.js,
//       state-bus.js, i18n.

import { describe, it, expect, vi, beforeAll, afterAll, afterEach, beforeEach } from 'vitest';

const LAYER = 'osm-substations-points';
const row = (id: number, name: string, nominal_kv: number, sub_type: string) =>
  ({ id, props: { name, nominal_kv, sub_type } as Record<string, unknown> });
const ROWS = [
  row(11, 'Alpha', 500, 'transmission'),
  row(21, 'Bravo', 230, 'transmission'),
  row(31, 'Charlie', 115, 'distribution'),
  row(41, 'Delta', 69, 'distribution'),
];
const FIELDS = [
  { name: 'name', type: 'string', ops: [] },
  { name: 'nominal_kv', type: 'number', ops: ['>=', '<='] },
  { name: 'sub_type', type: 'string', ops: ['in'], values: ['transmission', 'distribution'] },
];
type Cond = { field: string; op: string; value: unknown[] };
type Opts = { where?: Cond[]; groupBy?: string; orderBy?: { field: string; desc: boolean } };

const h = vi.hoisted(() => ({
  calls: [] as string[],
  held: [] as (() => void)[],
  cap: Infinity,           // the row limit of a rows query
  fail: false,             // every answer is a refusal
}));

const matching = (o: Opts) => ROWS.filter(r => (o.where ?? []).every(c => c.value.includes(r.props[c.field])));

function summary(o: Opts) {
  const rows = matching(o);
  const keys = [...new Set(rows.map(r => r.props[o.groupBy!]))];
  return { ok: true, result: { complete: true, total: rows.length, groups: keys.map(key => {
    const count = rows.filter(r => r.props[o.groupBy!] === key).length;
    return { key, count, sums: { nominal_kv: count } };
  }) } };
}

function rowsOf(o: Opts) {
  const all = matching(o);
  if (o.orderBy) {
    const { field, desc } = o.orderBy;
    all.sort((a, b) => String(a.props[field]).localeCompare(String(b.props[field]), 'en', { numeric: true }) * (desc ? -1 : 1));
  }
  const rows = all.slice(0, h.cap);
  return { ok: true, result: { complete: true, total: all.length, truncated: rows.length < all.length, fields: [],
    rows: rows.map(r => ({ ...r, feature: { type: 'Feature', properties: r.props, geometry: null } })) } };
}

vi.mock('../query/dataset-query.js', async (orig) => {
  const held = (name: string, answer: (o: Opts) => unknown) => (_layer: string, o: Opts) => {
    h.calls.push(name);
    return new Promise(resolve => { h.held.push(() => resolve(h.fail ? { ok: false, reason: 'offline' } : answer(o))); });
  };
  return {
    ...(await orig<typeof import('../query/dataset-query.js')>()),
    describe: (layerId: string) => ({ ok: true, result: { layerId, queryable: true, kind: 'pmtiles', complete: true, idField: 'fid', fields: FIELDS } }),
    hasColumns: () => false,
    aggregate: held('aggregate', summary),
    query: held('query', rowsOf),
  };
});

// jsdom has no CSS.escape.
(globalThis as { CSS?: unknown }).CSS ??= { escape: (s: string) => s.replace(/["\\]/g, '\\$&') };

import { showTable, closeTable } from './ui-table.js';
import { installDrawerEnv, resetDrawerEnv } from './test-drawer-env.js';
import { state } from '../state.js';
import { emit } from '../state-bus.js';
import { t, loadDictionary, setLocale } from '../../src/i18n/index.js';

const TEXAS = { kind: 'states', codes: ['TX'] };
const BAR = 'sub_type: distribution';

const q = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const tick = () => new Promise(r => setTimeout(r, 0));
const drain = async () => { await tick(); while (h.held.length) { h.held.shift()!(); await tick(); } };
async function open(req: Parameters<typeof showTable>[0] = { layerId: LAYER }) {
  const done = showTable(req);
  await drain();
  await done;
}

const pills = () => [...document.querySelectorAll('.td-pill')].map(p => p.textContent);
const texas = () => `${t('area.title')}: TX`;

/** The note row of the CSV the button downloads now; '' when it has none. */
function note(): string {
  let csv = '';
  const { Blob } = globalThis, { createObjectURL, revokeObjectURL } = URL;
  Object.assign(globalThis, { Blob: class { constructor(parts: string[]) { csv = parts.join(''); } } });
  URL.createObjectURL = () => 'blob:csv';
  URL.revokeObjectURL = () => {};
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  q('.td-csv').click();
  click.mockRestore();
  Object.assign(URL, { createObjectURL, revokeObjectURL });
  Object.assign(globalThis, { Blob });
  expect(csv).toContain('nominal_kv');
  return csv.split('\r\n').find(l => l.includes(t('table.csvFilters', { list: '' }).trim())) ?? '';
}

const setArea = (area: unknown) => { state.area = area as never; emit('url:write'); };
const relabel = () => emit('lang:changed', { locale: 'en' });

/** A table drawn as the map draws, opened under Texas, the Area then cleared. */
async function openDrawnThenClearArea() {
  state.layerVisibility[LAYER] = true;
  state.area = TEXAS as never;
  await open();
  expect(pills()).toContain(texas());
  setArea(null);
}

beforeAll(async () => {
  const env = installDrawerEnv();
  Object.defineProperty(env.container, 'clientHeight', { value: 800, configurable: true });
  await loadDictionary('fr');
});
afterAll(resetDrawerEnv);
beforeEach(() => {
  Object.assign(state, { where: {}, area: null, sel: null, legendFilters: {} });
  delete state.layerVisibility[LAYER];
  Object.assign(h, { calls: [], held: [], cap: Infinity, fail: false });
});
afterEach(async () => {
  await drain();
  closeTable();
  setLocale('en');
});

describe('the pills and the CSV note name what the rows passed', () => {
  it('keep a cleared Area until the rows are loaded again', async () => {
    await openDrawnThenClearArea();
    expect(note()).toContain(texas());
    expect(pills()).toContain(texas());
    relabel();
    expect(note()).toContain(texas());
    expect(pills()).toContain(texas());
    q('.td-refresh').click();
    await drain();
    expect(note()).not.toContain('TX');
    expect(pills()).not.toContain(texas());
  });

  it('name a pressed bar once its rows are in', async () => {
    await open();
    q('[data-bar="distribution"]').click();
    expect(note()).not.toContain(BAR);
    await drain();
    expect(note()).toContain(BAR);
  });

  it('ask the summary again when a sort finds the view changed under a drawn table', async () => {
    await openDrawnThenClearArea();
    h.calls.length = 0;
    q('.td-sort[data-sort="name"]').click();
    await drain();
    expect(h.calls).toEqual(['aggregate', 'query']);
    expect(pills()).not.toContain(texas());
  });

  it('leave a table with its own conditions alone when the view changes, and translate its pills', async () => {
    h.cap = 2;
    await open({ layerId: LAYER, area: TEXAS as never,
      where: [{ field: 'sub_type', op: 'in', value: ['transmission', 'distribution'] }] });
    q('.td-row[data-i="0"] .td-check input').click();
    q('.td-row[data-i="1"] .td-check input').click();
    setArea({ kind: 'states', codes: ['OH'] });
    h.calls.length = 0;
    q('.td-sort[data-sort="nominal_kv"]').click();
    await drain();
    expect(h.calls).toEqual(['query']);
    expect(q('.td-select').getAttribute('aria-label')).toBe(t('table.select', { n: '2' }));
    const english = texas();
    expect(pills()).toContain(english);
    setLocale('fr');
    relabel();
    expect(texas()).not.toBe(english);
    expect(pills()).toContain(texas());
  });

  it('are in the language of the page when it changed while the rows were on the way', async () => {
    state.layerVisibility[LAYER] = true;
    state.area = TEXAS as never;
    const done = showTable({ layerId: LAYER });
    await tick();
    h.held.shift()!();
    await tick();
    expect(h.calls).toEqual(['aggregate', 'query']);
    const english = texas();
    setLocale('fr');
    relabel();
    await drain();
    await done;
    expect(texas()).not.toBe(english);
    expect(pills()).toContain(texas());
    expect(note()).toContain(texas());
  });

  it('are translated after the view has moved on, and still name what the rows passed', async () => {
    await openDrawnThenClearArea();
    const english = texas();
    setLocale('fr');
    relabel();
    expect(texas()).not.toBe(english);
    expect(pills()).toContain(texas());
    expect(note()).toContain(texas());
  });

  it('take no notice of a legend filter that does not reach the layer', async () => {
    state.layerVisibility[LAYER] = true;
    await open();
    h.calls.length = 0;
    state.legendFilters = { ...state.legendFilters, fuel: new Set(['gas']) };
    q('.td-sort[data-sort="name"]').click();
    await drain();
    expect(h.calls).toEqual(['query']);
    state.legendFilters = { ...state.legendFilters, kv: new Set(['200-299']) };
    q('.td-sort[data-sort="name"]').click();
    await drain();
    expect(h.calls).toEqual(['query', 'aggregate', 'query']);
  });

  it('keep a legend filter the page has since changed in place, until a sort', async () => {
    state.layerVisibility[LAYER] = true;
    const kv = new Set(['300-499', '200-299']);
    state.legendFilters = { kv };
    await open();
    const before = pills();
    kv.delete('300-499');
    relabel();
    expect(pills()).toEqual(before);
    h.calls.length = 0;
    q('.td-sort[data-sort="name"]').click();
    await drain();
    expect(h.calls).toEqual(['aggregate', 'query']);
    expect(pills()).not.toEqual(before);
  });

  it('name an isolating selection, and a sort after it asks the summary again', async () => {
    state.layerVisibility[LAYER] = true;
    await open();
    state.sel = { mode: 'isolate', ids: { [LAYER]: [11, 21] } };
    h.calls.length = 0;
    q('.td-sort[data-sort="name"]').click();
    await drain();
    expect(h.calls).toEqual(['aggregate', 'query']);
    expect(pills()).toContain(t('table.onlySelected', { n: 2 }));
  });

  it('say that an Area does not reach the layer of a drawn table', async () => {
    const layerId = 'osm-transmission-lines';   // has no retail territory field
    state.layerVisibility[layerId] = true;
    state.area = { kind: 'retail', codes: ['1'] } as never;
    await open({ layerId });
    delete state.layerVisibility[layerId];
    expect(pills()).toContain(t('table.areaNotApplied'));
    expect(pills().join()).not.toContain(`${t('area.title')}:`);
  });

  it('ask the summary again at a sort when the view changed while the last one ran', async () => {
    state.layerVisibility[LAYER] = true;
    const done = showTable({ layerId: LAYER });
    await tick();
    setArea(TEXAS);
    await drain();
    await done;
    h.calls.length = 0;
    q('.td-sort[data-sort="name"]').click();
    await drain();
    expect(h.calls).toEqual(['aggregate', 'query']);
  });

  it('ask the summary again at the sort after one that failed', async () => {
    await openDrawnThenClearArea();
    h.fail = true;
    q('.td-sort[data-sort="name"]').click();
    await drain();
    Object.assign(h, { fail: false, calls: [] });
    q('.td-sort[data-sort="name"]').click();
    await drain();
    expect(h.calls).toEqual(['aggregate', 'query']);
    expect(document.querySelectorAll('.td-bar')).toHaveLength(2);
  });

  it('count the rows a drawn table was asked for while another layer is isolated', async () => {
    state.layerVisibility[LAYER] = true;
    state.sel = { mode: 'isolate', ids: { 'eia-generators': [1] } };
    await open({ layerId: LAYER, asDrawn: true, ids: [11, 21, 31] });
    expect(pills()).toContain(t('table.onlySelected', { n: 3 }));
  });

  it('leave "As on the map" at the sort after the layer went off', async () => {
    state.layerVisibility[LAYER] = true;
    await open();
    expect(pills()).toContain(t('table.asDrawn'));
    state.layerVisibility[LAYER] = false;
    h.calls.length = 0;
    q('.td-sort[data-sort="name"]').click();
    await drain();
    expect(h.calls).toEqual(['aggregate', 'query']);
    expect(pills()).not.toContain(t('table.asDrawn'));
  });

  it('do not name a bar whose rows are still on the way after a language change', async () => {
    await open();
    q('[data-bar="distribution"]').click();
    relabel();
    expect(note()).not.toContain(BAR);
  });
});
