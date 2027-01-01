// @vitest-environment jsdom
// A column's ▾ filter keeps the conditions its control cannot show: Apply sends not_in, != and `has`
// as they are, and a strict limit stays strict until its box is changed.
// Deps: ui-table.js (dataset-query.js and map-api.js mocked), test-drawer-env.js, state.js.

import { describe, it, expect, vi, beforeAll, afterAll, afterEach, beforeEach } from 'vitest';

const ROWS = [
  { id: 11, props: { name: 'Alpha', nominal_kv: 500, sub_type: 'transmission' } },
  { id: 21, props: { name: 'Bravo', nominal_kv: 115, sub_type: 'distribution' } },
];
const RANGE = ['=', '!=', '<', '<=', '>', '>='];
const FIELDS = [
  { name: 'name', type: 'string', ops: [] },
  { name: 'nominal_kv', type: 'number', ops: RANGE },
  { name: 'sub_type', type: 'string', ops: ['=', '!=', 'in', 'not_in', 'has'], values: ['transmission', 'distribution'] },
  { name: 'small', type: 'boolean', ops: ['=', '!='] },
];
type Cond = { field: string; op: string; value?: unknown };

vi.mock('../query/dataset-query.js', async (orig) => ({
  ...(await orig<typeof import('../query/dataset-query.js')>()),
  describe: (layerId: string) => ({ ok: true, result: { layerId, queryable: true, kind: 'geojson', complete: true, idField: 'fid', fields: FIELDS } }),
  count: async () => ({ ok: true, result: { complete: true, total: ROWS.length } }),
  aggregate: async () => ({ ok: true, result: { complete: true, total: ROWS.length, groups: [] } }),
  query: async () => ({ ok: true, result: { complete: true, total: ROWS.length, truncated: false, fields: [], rows: ROWS.map((r, i) => ({
    ...r, feature: { type: 'Feature', properties: r.props, geometry: { type: 'Point', coordinates: [-100 + i, 40] } },
  })) } }),
}));
vi.mock('../map-api.js', () => ({
  setWhere: vi.fn((id: string, conds: Cond[]) => ({ ok: true, result: { id, conditions: conds.length } })),
}));

// jsdom has no CSS.escape.
(globalThis as { CSS?: unknown }).CSS ??= { escape: (s: string) => s.replace(/["\\]/g, '\\$&') };

import { showTable, closeTable } from './ui-table.js';
import { installDrawerEnv, resetDrawerEnv, type DrawerEnv } from './test-drawer-env.js';
import { setWhere } from '../map-api.js';
import { state } from '../state.js';

const LAYER = 'osm-substations-points';
const q = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const kv = (op: string, value: number): Cond => ({ field: 'nominal_kv', op, value });
const type = (op: string, value?: unknown): Cond => ({ field: 'sub_type', op, ...(value !== undefined && { value }) });
const ticked = () => [...document.querySelectorAll<HTMLInputElement>('.td-fp-opt input')].filter(b => b.checked).map(b => b.value);
const bounds = () => [...document.querySelectorAll<HTMLInputElement>('.td-filterpop .td-fp-num')];
const sent = () => vi.mocked(setWhere).mock.lastCall![1] as Cond[];

async function filterOf(field: string, where: Cond[]) {
  state.where = { [LAYER]: where as never };
  await showTable({ layerId: LAYER });
  await vi.waitFor(() => expect(document.querySelectorAll('.td-row')).toHaveLength(2));
  q(`[data-filter="${field}"]`).click();
}
function apply(): Cond[] {
  q('.td-fp-apply').click();
  return sent();
}

describe('a column filter keeps what its control cannot show', () => {
  let env: DrawerEnv;
  beforeAll(() => { env = installDrawerEnv(); Object.defineProperty(env.container, 'clientHeight', { value: 800, configurable: true }); });
  afterAll(resetDrawerEnv);
  beforeEach(() => { vi.mocked(setWhere).mockClear(); });
  afterEach(() => { closeTable(); state.where = {}; });

  it('not_in with has (a chart\'s Other): no box is ticked, Apply sends the same conditions', async () => {
    const other = [type('not_in', ['distribution']), type('has')];
    await filterOf('sub_type', other);
    expect(ticked()).toEqual([]);
    expect(apply()).toEqual(other);
  });

  it('a value ticked beside a not_in sends both', async () => {
    await filterOf('sub_type', [type('not_in', ['distribution'])]);
    q('.td-fp-opt input[value="transmission"]').click();
    expect(apply()).toEqual([type('not_in', ['distribution']), type('in', ['transmission'])]);
  });

  it('= on a category is a ticked box, sent as in', async () => {
    await filterOf('sub_type', [type('=', 'transmission')]);
    expect(ticked()).toEqual(['transmission']);
    expect(apply()).toEqual([type('in', ['transmission'])]);
  });

  it('Clear removes every condition on the field', async () => {
    await filterOf('sub_type', [type('not_in', ['distribution']), type('has'), kv('>', 115)]);
    q('.td-fp-clear').click();
    expect(sent()).toEqual([kv('>', 115)]);
  });

  it('a strict limit stays strict until its box is changed', async () => {
    await filterOf('nominal_kv', [kv('>', 115), kv('<', 345)]);
    expect(bounds().map(b => b.value)).toEqual(['115', '345']);
    bounds()[1].value = '500';
    expect(apply()).toEqual([kv('>', 115), kv('<=', 500)]);
  });

  it('!= is sent as it was', async () => {
    await filterOf('nominal_kv', [kv('!=', 115)]);
    expect(bounds().map(b => b.value)).toEqual(['', '']);
    expect(apply()).toEqual([kv('!=', 115)]);
  });

  it('a lone = fills both boxes', async () => {
    await filterOf('nominal_kv', [kv('=', 115)]);
    expect(apply()).toEqual([kv('>=', 115), kv('<=', 115)]);
  });

  it('= beside a limit is kept', async () => {
    await filterOf('nominal_kv', [kv('>=', 1), kv('=', 5)]);
    expect(apply()).toEqual([kv('=', 5), kv('>=', 1)]);
  });

  // Catches != read as no filter, rewritten by an Apply that changed nothing, or kept beside its opposite.
  it('a boolean != shows as the other value, stays on Apply, and is replaced by another choice', async () => {
    const not: Cond = { field: 'small', op: '!=', value: true };
    const choose = async (value: string | null) => {
      closeTable();
      state.where = { [LAYER]: [not as never] };
      await showTable({ layerId: LAYER });
      await vi.waitFor(() => expect(document.querySelectorAll('.td-row')).toHaveLength(2));
      if (!document.querySelector('[data-filter="small"]')) {
        q('.td-cols').click();
        q('.td-colpanel input[data-col="small"]').click();
        await vi.waitFor(() => expect(document.querySelector('[data-filter="small"]')).not.toBeNull());
      }
      q('[data-filter="small"]').click();
      const sel = q<HTMLSelectElement>('.td-fp-bool');
      expect(sel.value).toBe('false');
      if (value !== null) sel.value = value;
      return apply();
    };
    expect(await choose(null)).toEqual([not]);
    expect(await choose('true')).toEqual([{ field: 'small', op: '=', value: true }]);
    expect(await choose('')).toEqual([]);
  });
});
