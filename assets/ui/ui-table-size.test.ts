// @vitest-environment jsdom
// The table's size estimate names the row groups its read opens: a table over a columns file (real reader and
// query, fixture bytes) records the `groups` of every plannedBytes call. The first is the estimate, the later
// ones are the read's own budget checks: of its first phase, and of the displayed columns (`shown`, the calls
// that hold the point), which are read only from the groups holding the kept rows.
// Deps: ui-table.js, dataset-query.js, columns-read.js (real; plannedBytes wrapped), columns/fixtures (served by a
//       fetch stub), test-drawer-env.js, state.js.

import { readFileSync } from 'node:fs';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { state as State } from '../state.js';

const FIX = `${process.cwd()}/assets/columns/fixtures/analysis/`;
const LAYER = 'osm-transmission-lines';
const TEXAS_LINE = 10000000012;
const ALL_GROUPS = [0, 1, 2];

const planned = vi.hoisted(() => [] as number[][]);
const shown = vi.hoisted(() => [] as number[][]);
vi.mock('../columns/columns-read.js', async importOriginal => {
  const m = await importOriginal<typeof import('../columns/columns-read.js')>();
  return { ...m, plannedBytes: (...a: Parameters<typeof m.plannedBytes>) => { (a[2].includes('px') ? shown : planned).push([...a[1]]); return m.plannedBytes(...a); } };
});

function serve(url: string, init?: RequestInit): Response {
  if (!url.startsWith('data/analysis/')) return new Response('', { status: 404 });
  let bytes: Buffer;
  try { bytes = readFileSync(FIX + url.slice('data/analysis/'.length)); } catch { return new Response('', { status: 404 }); }
  const m = new Headers(init?.headers).get('range')?.match(/^bytes=(\d+)-(\d+)$/);
  if (!m) return new Response(new Uint8Array(bytes), { status: 200 });
  return new Response(new Uint8Array(bytes.subarray(Number(m[1]), Number(m[2]) + 1)), { status: 206 });
}

(globalThis as { CSS?: unknown }).CSS ??= { escape: (s: string) => s };

type View = Partial<Pick<typeof State, 'area' | 'sel'>>;

/** The open in progress. A test that runs out of time leaves its open running, so afterEach waits for it. */
let opening: Promise<unknown> = Promise.resolve();

/** Opens the table over the layer, switched on, with `view` set; the row groups of each plannedBytes call but `shown`'s. */
function groupsOfOpen(view: View, drawn = true): Promise<number[][]> {
  const run = openTable(view, drawn);
  opening = run.catch(() => {});
  return run;
}

async function openTable(view: View, drawn: boolean): Promise<number[][]> {
  vi.resetModules();
  document.body.replaceChildren();
  const env = await import('./test-drawer-env.js');
  const { state } = await import('../state.js');
  const { layerById } = await import('../../src/registry/index.js');
  const e = env.installDrawerEnv();
  Object.defineProperty(e.container, 'clientHeight', { value: 800, configurable: true });
  const ids = layerById(LAYER)!.mapLayerIds;
  Object.assign(state.map!, {
    loaded: () => true, once: () => {}, querySourceFeatures: () => [],
    getLayer: (id: string) => drawn && ids.includes(id) ? { source: LAYER } : undefined,
  });
  state.layerVisibility[LAYER] = true;
  Object.assign(state, view);
  (await import('../parquet/range-io.js')).resetRangeIo();
  (await import('../columns/columns-read.js')).resetDecoded();
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => serve(url, init)));
  const t = await import('./ui-table.js');
  await t.showTable({ layerId: LAYER });
  return planned;
}

const FRANCE = { kind: 'countries' as const, codes: ['FRA'] };
const selected = (mode: 'keep' | 'isolate') => ({ mode, ids: { [LAYER]: [TEXAS_LINE] } });

/** The displayed columns were planned, and from groups of the estimate only. */
function expectShownWithin(estimate: number[]) {
  expect(shown.length).toBeGreaterThan(0);
  for (const g of shown.flat()) expect(estimate).toContain(g);
}

beforeEach(() => { planned.length = shown.length = 0; sessionStorage.clear(); });
afterEach(async () => { await opening; (await import('./test-drawer-env.js')).resetDrawerEnv(); });

// Each test here loads the table afresh and reads a columns file: seconds of work on a busy machine.
vi.setConfig({ testTimeout: 20_000 });

describe('row groups of the size estimate and of the read', () => {
  it('are the same under an Area, and fewer than the file has', async () => {
    const [estimate, ...read] = await groupsOfOpen({ area: FRANCE });
    expect(read.length).toBeGreaterThan(0);
    for (const g of read) expect(g).toEqual(estimate);
    expectShownWithin(estimate);
    expect(estimate.length).toBeGreaterThan(0);
    expect(estimate.length).toBeLessThan(ALL_GROUPS.length);
  });

  it('are the whole file when a kept selection adds rows outside the Area', async () => {
    const [estimate, ...read] = await groupsOfOpen({ area: FRANCE, sel: selected('keep') });
    expect(read.length).toBeGreaterThan(0);
    for (const g of read) expect(g).toEqual(ALL_GROUPS);
    expect(estimate).toEqual(ALL_GROUPS);
    expectShownWithin(estimate);
  });

  it('are the same under an isolated selection', async () => {
    const [estimate, ...read] = await groupsOfOpen({ area: FRANCE, sel: selected('isolate') });
    expect(read.length).toBeGreaterThan(0);
    for (const g of read) expect(g).toEqual(estimate);
    expectShownWithin(estimate);
  });

  it('are none when the map draws nothing of the layer', async () => {
    const all = await groupsOfOpen({}, false);
    expect([...all, ...shown].filter(g => g.length)).toEqual([]);
  });
});
