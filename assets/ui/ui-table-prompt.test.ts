// @vitest-environment jsdom
// The size question comes before the first load, whatever else is pressed: a control used while the
// planned size is being worked out, or while the prompt is up, starts no query and leaves the
// showTable() promise open. Load then runs one query with the change in it; Cancel closes the table.
// Deps: ui-table.js (dataset-query.js queries scripted, columns-read.js mocked), drawer.js,
//       test-drawer-env.js, state.js, state-bus.js.

import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';

const LAYER = 'osm-substations-points';
const FIELDS = [
  { name: 'name', type: 'string', ops: [] },
  { name: 'nominal_kv', type: 'number', ops: ['>='] },
  { name: 'sub_type', type: 'string', ops: ['in'], values: ['transmission', 'distribution'] },
  { name: 'status', type: 'string', ops: ['in'], values: ['in service', 'planned'] },
];
type Opts = { where?: unknown[]; groupBy?: string; orderBy?: { field: string; desc: boolean } };
const h = vi.hoisted(() => ({
  queries: [] as unknown[],
  groupBys: [] as (string | undefined)[],
  sized: null as (() => void) | null,      // ends the wait for the planned size
}));

vi.mock('../query/dataset-query.js', async (orig) => ({
  ...(await orig<typeof import('../query/dataset-query.js')>()),
  describe: (layerId: string) => ({ ok: true, result: { layerId, queryable: true, kind: 'pmtiles', complete: true, idField: 'fid', fields: FIELDS, credit: 'OSM' } }),
  aggregate: async (_l: string, o: Opts) => {
    h.groupBys.push(o.groupBy);
    return { ok: true, result: { complete: true, total: 1, groups: [{ key: 'transmission', count: 1, sums: { nominal_kv: 230 } }] } };
  },
  query: async (_l: string, o: Opts) => {
    h.queries.push(o);
    return { ok: true, result: { complete: true, total: 1, truncated: false, fields: [], rows: [{
      id: 77, props: { name: 'Alpha', nominal_kv: 230, sub_type: 'transmission', status: 'planned' },
      feature: { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [-100, 40] } },
    }] } };
  },
}));
vi.mock('../columns/columns-read.js', () => ({
  columnsEntry: async () => ({ ok: true, result: {} }),
  columnsMeta: async () => ({}),
  pruneGroups: () => [0],
  columnsFor: () => ['fid'],
  plannedBytes: () => new Promise<number>(resolve => { h.sized = () => resolve(3 * 1048576); }),
}));

(globalThis as { CSS?: unknown }).CSS ??= { escape: (s: string) => s };

import { showTable, closeTable } from './ui-table.js';
import { paneOpen } from './drawer.js';
import { installDrawerEnv, resetDrawerEnv } from './test-drawer-env.js';
import { state } from '../state.js';
import { emit } from '../state-bus.js';

const q = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const tick = () => new Promise(r => setTimeout(r, 0));
const buttons = () => [...document.querySelectorAll<HTMLButtonElement>('.td-status button')];
const WHERE = [{ field: 'nominal_kv', op: '>=', value: 100 }];

const refresh = () => q('.td-refresh').click();
const regroup = () => {
  q<HTMLSelectElement>('.td-groupby').value = 'status';
  q('.td-groupby').dispatchEvent(new Event('change'));
};
const filterView = () => { state.where = { [LAYER]: WHERE as never }; emit('url:write'); };

/** The table up to the wait for its planned size; `ended` turns true with the promise. */
async function opening() {
  const o = { ended: false, done: Promise.resolve() };
  o.done = showTable({ layerId: LAYER }).then(() => { o.ended = true; });
  await vi.waitFor(() => expect(h.sized).not.toBeNull());
  return o;
}
async function prompted() {
  h.sized!();
  await vi.waitFor(() => expect(buttons()).toHaveLength(2));
}

beforeAll(() => {
  const env = installDrawerEnv();
  Object.defineProperty(env.container, 'clientHeight', { value: 800, configurable: true });
});
afterAll(resetDrawerEnv);
beforeEach(() => {
  Object.assign(state, { where: {}, area: null, sel: null });
  Object.assign(h, { queries: [], groupBys: [], sized: null });
});
afterEach(() => { closeTable(); });

describe.each([
  ['Refresh', refresh, () => {}],
  ['a group-by change', regroup, () => expect(h.groupBys).toEqual(['status'])],
  ['a new view condition', filterView, () => expect((h.queries[0] as Opts).where).toEqual(WHERE)],
])('%s before the size question is answered', (_name, gesture, carried) => {
  it.each(['in the wait before the prompt', 'while the prompt is up'])('%s waits for Load', async (when) => {
    const o = await opening();
    if (when.startsWith('in')) gesture();
    await tick();
    expect(h.queries).toHaveLength(0);
    await prompted();
    if (when.startsWith('while')) gesture();
    await tick();
    expect(h.queries).toHaveLength(0);
    expect(o.ended).toBe(false);
    expect(buttons()).toHaveLength(2);
    buttons()[0].click();
    await o.done;
    expect(h.queries).toHaveLength(1);
    carried();
  });

  it('leaves Cancel closing the table', async () => {
    const o = await opening();
    await prompted();
    gesture();
    buttons()[1].click();
    await o.done;
    expect(h.queries).toHaveLength(0);
    expect(paneOpen('table')).toBe(false);
  });
});

it('a gesture after Load loads again', async () => {
  const o = await opening();
  await prompted();
  buttons()[0].click();
  await o.done;
  refresh();
  await vi.waitFor(() => expect(h.queries).toHaveLength(2));
});
