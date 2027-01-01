// @vitest-environment jsdom
// The Past table's bars: every year of the file newest first, an empty year as 0 and disabled, none filled in
// under a condition on the year or with no groups, ten bars by size for any other grouping, and the button that
// unfolds the list in a compact layout (which bars it shows is style.css's).
// Deps: ui-table.js over the real dataset-query.js and state.sourcesData,
//       scripts/fixtures/fire_history_sample.geojson, test-drawer-env.js, layers/layer-source.js.
import { describe, it, expect, vi, beforeAll, afterAll, afterEach, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';

vi.mock('../map-api.js', async () => {
  const { state } = await import('../state.js');
  return { setWhere: (id: string, conds: []) => {
    state.where = conds.length ? { [id]: conds } : {};
    return { ok: true, result: {} };
  } };
});

// jsdom has no CSS.escape.
(globalThis as { CSS?: unknown }).CSS ??= { escape: (s: string) => s.replace(/["\\]/g, '\\$&') };

import { showTable, closeTable } from './ui-table.js';
import { TABLE_LOOKS } from './wildfire-cells.js';
import { installDrawerEnv, resetDrawerEnv } from './test-drawer-env.js';
import { layerSourceId } from '../layers/layer-source.js';
import { seedView } from '../view-state.js';
import { state } from '../state.js';

const HISTORY = 'fire-history-lines';
const FIXTURE: GeoJSON.Feature[] = JSON.parse(readFileSync('scripts/fixtures/fire_history_sample.geojson', 'utf8')).features;
const OLD: GeoJSON.Feature = { ...FIXTURE[0], properties: { ...FIXTURE[0].properties, id: 'old', year: '1984', miles: 1 } };
const ROWS = [...FIXTURE, OLD];
const NEWEST = Math.max(...ROWS.map(f => Number(f.properties!.year)));
const YEARS = Array.from({ length: NEWEST - 1984 + 1 }, (_, i) => String(NEWEST - i));
const AFTER = String(NEWEST + 1);
// Commodity n of 12 holds n mines, so size order is the reverse of the number.
const MINES: GeoJSON.Feature[] = Array.from({ length: 12 }, (_, n) => Array.from({ length: n + 1 }, (_, i) => n * 100 + i)
  .map(id => ({ type: 'Feature' as const, id, geometry: { type: 'Point' as const, coordinates: [-100, 40] },
    properties: { id, fid: id, name: `Mine ${id}`, cat: `S${n}`, employees: 1 } }))).flat();

const q = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const all = <T extends HTMLElement = HTMLElement>(sel: string) => [...document.querySelectorAll<T>(sel)];
const bars = () => all<HTMLButtonElement>('.td-bar');
const names = () => all('.td-bar-name').map(e => e.textContent);
const bar = (year: string) => q<HTMLButtonElement>(`.td-bar[data-bar="${year}"]`);
const value = (year: string) => bar(year).querySelector('.td-bar-val')!.textContent;
const more = () => document.querySelector<HTMLButtonElement>('.td-bars-more');
const rows = () => all('.td-row');

function load(layerId: string, features: GeoJSON.Feature[]) {
  const src = layerSourceId(layerId);
  state.sourcesData[src] = features;
  state.sourcesLoaded[src] = true;
}
async function open(layerId: string, n: number) {
  await showTable({ layerId });
  await vi.waitFor(() => expect(bars()).toHaveLength(n));
}
async function press(year: string, n: number) {
  bar(year).click();
  await vi.waitFor(() => expect(rows()).toHaveLength(n));
}

describe('the bars of the Past table', () => {
  beforeAll(() => {
    seedView({});
    const env = installDrawerEnv();
    Object.defineProperty(env.container, 'clientHeight', { value: 800, configurable: true });
  });
  afterAll(resetDrawerEnv);
  beforeEach(() => { state.where = {}; load(HISTORY, ROWS); });
  afterEach(() => { closeTable(); });

  it('lists every year of the file, newest first', async () => {
    await open(HISTORY, YEARS.length);
    expect(names()).toEqual(YEARS);
    expect(q('.td-more').textContent).toBe('');
    expect(q('.td-fold-bar').children).toHaveLength(YEARS.length);
  });

  it('shows an empty year as 0, disabled, and counts nothing for it', async () => {
    load(HISTORY, ROWS.filter(f => f.properties!.year !== '2024').concat({ ...OLD, properties: { ...OLD.properties, id: 'last', year: '2024', miles: 0 } },
      { ...OLD, properties: { ...OLD.properties, id: 'later', year: AFTER, miles: 0 } }));
    await open(HISTORY, YEARS.length + 1);
    expect(value('2023')).toBe('0');
    expect(bar('2023').disabled).toBe(true);
    const stops = bars().filter(b => b.tabIndex === 0);
    expect(stops).toHaveLength(1);
    expect(stops[0].disabled).toBe(false);
    const miles = state.sourcesData[layerSourceId(HISTORY)]!
      .reduce<number>((n, f) => n + Number((f as GeoJSON.Feature).properties!.miles), 0);
    expect(q('.td-total').textContent).toBe(miles.toLocaleString('en', { maximumFractionDigits: 1 }));
  });

  it('gives the tab stop to the first year that can be pressed', async () => {
    load(HISTORY, ROWS.map(f => f.properties!.year === '2024' ? { ...f, properties: { ...f.properties, year: '2023' } } : f)
      .concat({ ...OLD, properties: { ...OLD.properties, id: 'none', year: AFTER } }));
    state.where = { [HISTORY]: [{ field: 'miles', op: '>=', value: 0 }] };
    await open(HISTORY, YEARS.length + 1);
    expect(bar('2024').disabled).toBe(true);
    expect(bar(AFTER).tabIndex).toBe(0);
    closeTable();
    load(HISTORY, state.sourcesData[layerSourceId(HISTORY)] as GeoJSON.Feature[]);
    state.where = { [HISTORY]: [{ field: 'fire', op: '!=', value: String(OLD.properties!.fire) }] };
    await showTable({ layerId: HISTORY });
    await vi.waitFor(() => expect(bar(AFTER)?.disabled).toBe(true));
    expect(bars()[0].tabIndex).toBe(-1);
    expect(bars().find(b => b.tabIndex === 0)).toBe(bars().find(b => !b.disabled));
  });

  it('fills no year under a condition on the year that the bars do not write', async () => {
    const where = [{ field: 'year', op: 'not_in' as const, value: ['2024'] }];
    const left = [...new Set(ROWS.map(f => String(f.properties!.year)))].filter(y => y !== '2024').sort().reverse();
    state.where = { [HISTORY]: where };
    await open(HISTORY, left.length);
    expect(names()).toEqual(left);
    closeTable();
    state.where = {};
    await showTable({ layerId: HISTORY, where });
    await vi.waitFor(() => expect(names()).toEqual(left));
    closeTable();
    state.where = { [HISTORY]: where };
    state.layerVisibility[HISTORY] = true;
    const getLayer = state.map!.getLayer;
    state.map!.getLayer = (() => ({ type: 'line' })) as unknown as typeof getLayer;   // the layer is drawn
    try {
      await showTable({ layerId: HISTORY, asDrawn: true });
      await vi.waitFor(() => expect(names()).toEqual(left));
    } finally {
      delete state.layerVisibility[HISTORY];
      state.map!.getLayer = getLayer;
    }
  });

  it('shows no bars when there are no groups', async () => {
    state.where = { [HISTORY]: [{ field: 'fire', op: 'in', value: ['no such fire'] }] };
    await showTable({ layerId: HISTORY });
    await vi.waitFor(() => expect(q('.td-total-sub').textContent).toBe('0 rows'));
    expect(bars()).toHaveLength(0);
    expect(more()).toBeNull();
  });

  it('keeps ten bars by size for another layer, and for a field the look does not name', async () => {
    const tenBySize = Array.from({ length: 10 }, (_, i) => `S${11 - i}`);
    load('mines', MINES);
    await open('mines', 10);
    expect(names()).toEqual(tenBySize);
    expect(q('.td-more').textContent).toBe('+2 more');
    expect(q('.td-fold-bar').children).toHaveLength(10);
    closeTable();
    TABLE_LOOKS.mines = { bars: { field: 'year', order: 'down', all: true } };
    try {
      await open('mines', 10);
      expect(names()).toEqual(tenBySize);
      expect(more()).toBeNull();
    } finally {
      delete TABLE_LOOKS.mines;
    }
  });

  it('unfolds the list with a button that counts the bars below six', async () => {
    await open(HISTORY, YEARS.length);
    expect(more()!.textContent).toBe(`+${YEARS.length - 6} more`);
    expect(more()!.type).toBe('button');
    expect(q('.td-bars').classList.contains('td-bars--open')).toBe(false);
    more()!.click();
    expect(more()).toBeNull();
    expect(q('.td-bars').classList.contains('td-bars--open')).toBe(true);
    expect(document.activeElement).toBe(bars().slice(6).find(b => !b.disabled));
    await press('2020', 5);
    expect(q('.td-bars').classList.contains('td-bars--open')).toBe(true);
    closeTable();
    state.where = {};
    await open(HISTORY, YEARS.length);
    expect(more()).not.toBeNull();
  });

  it('keeps the arrow keys on the bars a folded list shows', async () => {
    await open(HISTORY, YEARS.length);
    for (const b of bars().slice(6)) b.style.display = 'none';   // style.css does this in a compact layout
    const shown = bars().slice(0, 6).filter(b => !b.disabled);
    shown[0].focus();
    shown[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    expect(document.activeElement).toBe(shown.at(-1));
    expect(bars().filter(b => b.tabIndex === 0)).toEqual([shown.at(-1)]);
  });

  it('is open by itself when the pressed bar is below six', async () => {
    await showTable({ layerId: HISTORY, where: [] });
    await vi.waitFor(() => expect(bars()).toHaveLength(YEARS.length));
    await press('2002', 3);
    expect(more()).toBeNull();
    expect(q('.td-bars').classList.contains('td-bars--open')).toBe(true);
    closeTable();
    state.where = {};
    await open(HISTORY, YEARS.length);
    await press('2024', 3);
    expect(more()).not.toBeNull();
  });
});
