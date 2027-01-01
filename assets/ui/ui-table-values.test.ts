// @vitest-environment jsdom
// The rows behind the table's "Other" fuel bar, and how a cell shows a small
// number and an unknown voltage. The generators go through the real dataset
// query, which refuses a condition outside a field's declared values.
// Deps: ui-table.js (dataset-query.js mocked for the substations layer only),
//       test-drawer-env.js, view-state.js, state.js, layer-source.js.

import { describe, it, expect, vi, beforeAll, afterAll, afterEach, beforeEach } from 'vitest';

const EIA = 'eia-generators';
const SUBSTATIONS = 'osm-substations-points';
const KV_ROWS = [230, -1, 0].map((nominal_kv, i) => ({ id: i + 1, props: { name: `S${i}`, nominal_kv } }));

vi.mock('../query/dataset-query.js', async (orig) => {
  const real = await orig<typeof import('../query/dataset-query.js')>();
  return {
    ...real,
    hasColumns: () => false,
    describe: (id: string) => id !== SUBSTATIONS ? real.describe(id) : { ok: true, result: {
      layerId: id, queryable: true, kind: 'geojson', complete: true, idField: 'fid',
      fields: [{ name: 'name', type: 'string', ops: [] }, { name: 'nominal_kv', type: 'number', ops: ['>='], unit: 'kV' }],
    } },
    count: async (id: string, o: never) => id !== SUBSTATIONS ? real.count(id, o) : { ok: true, result: { complete: true, total: KV_ROWS.length } },
    query: async (id: string, o: never) => id !== SUBSTATIONS ? real.query(id, o) : { ok: true, result: {
      complete: true, total: KV_ROWS.length, truncated: false, fields: [],
      rows: KV_ROWS.map(r => ({ ...r, feature: { type: 'Feature', properties: r.props, geometry: null } })),
    } },
  };
});

// jsdom has no CSS.escape.
(globalThis as { CSS?: unknown }).CSS ??= { escape: (s: string) => s.replace(/["\\]/g, '\\$&') };

import { showTable, closeTable } from './ui-table.js';
import { installDrawerEnv, resetDrawerEnv } from './test-drawer-env.js';
import { layerSourceId } from '../layers/layer-source.js';
import { seedView } from '../view-state.js';
import { state } from '../state.js';

const unit = (n: number, energy_source: string | null, nameplate_mw: number) => ({
  type: 'Feature', geometry: { type: 'Point', coordinates: [-97, 31] },
  properties: { fid: `${n}:1`, plant_name: `P${n}`, energy_source, nameplate_mw, gen_status: 'existing', states: '|TX|' },
}) as GeoJSON.Feature;
const UNITS = [unit(1, 'NG', 500.123), unit(2, 'WH', 40), unit(3, 'OTH', 30), unit(4, 'LFG', 20), unit(5, null, 0.04)];

const q = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
/** What the rows show in one column, after the check and zoom columns. */
const column = (field: string) => {
  const at = [...document.querySelectorAll<HTMLElement>('.td-sort')].findIndex(b => b.dataset.sort === field) + 2;
  return [...document.querySelectorAll('.td-row')].map(r => r.children[at].textContent);
};
async function open(layerId: string, rows: number) {
  await showTable({ layerId });
  await vi.waitFor(() => expect(document.querySelectorAll('.td-row')).toHaveLength(rows));
}

describe('table values', () => {
  beforeAll(() => {
    seedView({});                       // before the stub map, which has no projection
    const env = installDrawerEnv();
    Object.defineProperty(env.container, 'clientHeight', { value: 800, configurable: true });
  });
  afterAll(resetDrawerEnv);
  beforeEach(() => {
    const src = layerSourceId(EIA);
    state.sourcesData[src] = UNITS;
    state.sourcesLoaded[src] = true;
  });
  afterEach(() => closeTable());

  it('the Other fuel bar lists every unit it counts: codes no fuel claims, and no code', async () => {
    await open(EIA, UNITS.length);
    expect(q<HTMLSelectElement>('.td-groupby').value).toBe('energy_source');
    expect(q('[data-bar="other"]').title).toContain('3 rows');
    q('[data-bar="other"]').click();
    await vi.waitFor(() => {
      expect(q('.td-status').textContent).toBe('');
      expect(column('plant_name')).toEqual(['P2', 'P3', 'P5']);
    });
    expect(q('.td-status').hidden).toBe(true);
  });

  it('another fuel bar lists its own codes', async () => {
    await open(EIA, UNITS.length);
    q('[data-bar="biomass"]').click();
    await vi.waitFor(() => expect(column('plant_name')).toEqual(['P4']));
  });

  it('a number below 1 keeps two significant digits; a larger one shows one decimal', async () => {
    await open(EIA, UNITS.length);
    expect(column('nameplate_mw')).toEqual(['500.1', '40', '30', '20', '0.04']);
  });

  it('a voltage of 0 or less is unknown: an empty cell', async () => {
    await open(SUBSTATIONS, KV_ROWS.length);
    expect(column('nominal_kv')).toEqual(['230', '', '']);
  });
});
