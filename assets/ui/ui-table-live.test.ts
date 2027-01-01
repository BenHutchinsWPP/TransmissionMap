// @vitest-environment jsdom
// An open Wildfire table and a new file for its layer: the rows, bars and strip are read again while the sort, the
// filters, the checks, the active row, the cell range, the scroll offset and the focus stay with the same fires;
// the first load runs once; the camera and another owner's highlight are left alone; other tables do not follow.
// Deps: ui-table.js over the real dataset-query.js (its calls counted), highlights.js on a stub map,
//       scripts/fixtures/wildfire_board.geojson, test-drawer-env.js, layers/layer-source.js.
import { gzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Tabulator } from 'tabulator-tables';

const seen = vi.hoisted(() => ({ queries: 0, summaries: 0, hold: null as Promise<void> | null }));
vi.mock('../query/dataset-query.js', async (orig) => {
  const real = await orig<typeof import('../query/dataset-query.js')>();
  const aggregate: typeof real.aggregate = (...args) => { seen.summaries++; return real.aggregate(...args); };
  return { ...real, aggregate, query: async (...args: Parameters<typeof real.query>) => {
    seen.queries++;
    const { hold } = seen;
    const r = await real.query(...args);
    await hold;
    return r;
  } };
});

// jsdom has no CSS.escape.
(globalThis as { CSS?: unknown }).CSS ??= { escape: (s: string) => s.replace(/["\\]/g, '\\$&') };

import { showTable, closeTable } from './ui-table.js';
import { installDrawerEnv, resetDrawerEnv } from './test-drawer-env.js';
import { layerSourceId } from '../layers/layer-source.js';
import { setHighlightFeatures } from '../highlights.js';
import { emit } from '../state-bus.js';
import { state } from '../state.js';

const WILDFIRE = 'wildfire-board';
const TEXT = readFileSync('scripts/fixtures/wildfire_board.geojson', 'utf8');
type File = { features: GeoJSON.Feature[]; generated_utc: string };
const file = () => JSON.parse(TEXT) as File;
/** A new fire, first in the file. */
const NEW: GeoJSON.Feature = { type: 'Feature', geometry: { type: 'Point', coordinates: [-110, 40] },
  properties: { fire_id: 'new-1', fire: 'Newest Fire, UT', status: 'Line now inside', nearest_mi: 0, nearest_kv: 345, order: 0 } };

const q = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const all = <T extends HTMLElement = HTMLElement>(sel: string) => [...document.querySelectorAll<T>(sel)];
const column = (field: string) => all('.tabulator-col').findIndex(c => c.querySelector(`.td-sort[data-sort="${field}"]`));
const rows = () => all('.td-row').sort((a, b) => Number(a.dataset.i) - Number(b.dataset.i));
const nameIn = (row: Element) => row.querySelectorAll('.tabulator-cell')[column('fire')].textContent!;
const names = () => rows().map(nameIn);
const rowOf = (name: string) => rows().find(r => nameIn(r) === name)!;
const box = (name: string) => rowOf(name).querySelector<HTMLInputElement>('input[data-i]')!;
const checked = () => rows().filter(r => r.querySelector<HTMLInputElement>('input[data-i]')!.checked).map(nameIn).sort();
const active = () => rows().filter(r => r.classList.contains('td-row--active')).map(nameIn);
const holder = () => q('.td-grid .tabulator-tableholder');
const table = () => Tabulator.findTable('.td-grid')[0];
const tick = () => new Promise(resolve => setTimeout(resolve, 30));

let points: GeoJSON.Feature[] = [];
let fitBounds: ReturnType<typeof vi.fn>;

function put(layerId: string, features: GeoJSON.Feature[]) {
  const src = layerSourceId(layerId);
  state.sourcesData[src] = features;
  state.sourcesLoaded[src] = true;
}
/** A new file lands, as the poll puts it there. */
function land(features: GeoJSON.Feature[]) {
  put(WILDFIRE, features);
  emit('layer:data', { id: layerSourceId(WILDFIRE) });
}
async function open(n = 17) {
  await showTable({ layerId: WILDFIRE });
  await vi.waitFor(() => expect(rows()).toHaveLength(n));
}
const [SMITH, MESA, PINE] = [1, 13, 3].map(i => String(file().features[i].properties!.fire));
const without = (name: string) => file().features.filter(f => f.properties!.fire !== name);

beforeAll(() => {
  const env = installDrawerEnv();
  Object.defineProperty(env.container, 'clientHeight', { value: 800, configurable: true });
  fitBounds = env.map.fitBounds;
  Object.assign(state.map!, {
    getSource: (id: string) => ({ setData: (fc: GeoJSON.FeatureCollection) => { if (id === 'highlight-pts') points = fc.features; } }),
    setLayoutProperty: () => {},
    getCenter: () => ({ lng: -98, lat: 39 }), getBearing: () => 0, getPitch: () => 0,
  });
  state.mapReady = true;
});
afterAll(() => { state.mapReady = false; resetDrawerEnv(); });
beforeEach(() => { state.where = {}; put(WILDFIRE, file().features); seen.queries = seen.summaries = 0; seen.hold = null; });
afterEach(() => { closeTable(); vi.unstubAllGlobals(); });

describe('an open Wildfire table when a new file lands', () => {
  it('shows the new rows, bars and strip', async () => {
    await open();
    land([NEW, ...file().features]);
    await vi.waitFor(() => expect(names()).toHaveLength(18));
    expect(names()).toContain('Newest Fire, UT');
    expect(q('[data-bar="Line now inside"] .td-bar-val').textContent).toBe('2');
    expect(q('.td-total-sub').textContent).toContain('18');
  });

  it('keeps three checks, the active row and the scroll offset with their fires, and the camera still', async () => {
    await open();
    for (const name of [SMITH, MESA, PINE]) box(name).click();
    rowOf(MESA).querySelectorAll<HTMLElement>('.tabulator-cell')[column('fire')].click();
    expect(active()).toEqual([MESA]);
    holder().scrollTop = 52;
    holder().dispatchEvent(new Event('scroll'));
    const before = names().indexOf(MESA);
    fitBounds.mockClear();

    const moved = file().features.map(f => f.properties!.fire === MESA ? { ...f, geometry: { type: 'Point' as const, coordinates: [-111, 33] } } : f);
    land([NEW, ...moved]);
    await vi.waitFor(() => expect(names()).toHaveLength(18));
    expect(names().indexOf(MESA)).toBe(before + 1);
    expect(checked()).toEqual([MESA, PINE, SMITH].sort());
    expect(active()).toEqual([MESA]);
    expect(holder().scrollTop).toBe(52);
    expect(points.map(f => (f.geometry as GeoJSON.Point).coordinates)).toEqual([[-111, 33]]);
    expect(fitBounds).not.toHaveBeenCalled();
  });

  it('keeps a scroll the grid has not reported yet', async () => {
    await open();
    Object.defineProperty(holder(), 'clientHeight', { value: 300, configurable: true });
    holder().scrollTop = 52;   // no scroll event yet
    land([NEW, ...file().features]);
    await vi.waitFor(() => expect(names()).toHaveLength(18));
    await tick();
    expect(holder().scrollTop).toBe(52);
  });

  it('drops the check, the mark and the highlight of a fire that is gone', async () => {
    await open();
    for (const name of [SMITH, MESA]) box(name).click();
    rowOf(MESA).querySelectorAll<HTMLElement>('.tabulator-cell')[column('fire')].click();
    expect(points).toHaveLength(1);
    land(without(MESA));
    await vi.waitFor(() => expect(names()).toHaveLength(16));
    expect(checked()).toEqual([SMITH]);
    expect(active()).toEqual([]);
    expect(points).toEqual([]);
  });

  it('keeps the sort, the bar filter and a column filter', async () => {
    await open();
    q(`[data-sort="nearest_mi"]`).click();
    await tick();
    q(`[data-sort="nearest_mi"]`).click();   // ascending
    await tick();
    state.where = { [WILDFIRE]: [{ field: 'nearest_mi', op: '<=', value: 20 }] };
    emit('url:write');
    await tick();
    q('[data-bar="Line now inside"]').click();
    await vi.waitFor(() => expect(names()).toHaveLength(1));

    const far = { ...NEW, properties: { ...NEW.properties, fire_id: 'new-2', fire: 'Far Fire, UT', nearest_mi: 25 } };
    const near = { ...NEW, properties: { ...NEW.properties, fire_id: 'new-3', fire: 'Near Fire, UT', nearest_mi: 5 } };
    land([far, near, ...file().features]);
    await vi.waitFor(() => expect(names()).toHaveLength(2));
    expect(names()[1]).toBe('Near Fire, UT');
    expect(q('[data-bar="Line now inside"]').getAttribute('aria-pressed')).toBe('true');
    expect(all('.tabulator-col')[column('nearest_mi')].getAttribute('aria-sort')).toBe('ascending');
  });

  it('keeps the focus on a row\'s own control and on a bar, and never takes it', async () => {
    await open();
    box(MESA).focus();
    land([NEW, ...file().features]);
    await vi.waitFor(() => expect(names()).toHaveLength(18));
    await tick();
    expect(document.activeElement).toBe(box(MESA));

    land(without(MESA));
    await vi.waitFor(() => expect(names()).toHaveLength(16));
    await tick();
    expect(document.activeElement).toBe(holder());

    const third = all('.td-bar')[2].dataset.bar;
    all('.td-bar')[2].focus();
    land([NEW, ...file().features]);
    await vi.waitFor(() => expect(names()).toHaveLength(18));
    await tick();
    expect((document.activeElement as HTMLElement).dataset.bar).toBe(third);

    const outside = document.createElement('input');
    document.body.append(outside);
    outside.focus();
    land(file().features);
    await vi.waitFor(() => expect(names()).toHaveLength(17));
    await tick();
    expect(document.activeElement).toBe(outside);
    outside.remove();
  });

  it('keeps the cell range on its fires', async () => {
    await open();
    const cell = (name: string, field: string) => rowOf(name).querySelectorAll('.tabulator-cell')[column(field)];
    const mouse = (el: Element, type: string) => el.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0 }));
    mouse(cell(MESA, 'fire'), 'mousedown');
    mouse(cell(MESA, 'nearest_mi'), 'mousemove');
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    const range = () => {
      const r = table().getRanges()[0];
      return [r.getRows().map(row => nameIn(row.getElement())), r.getColumns().length];
    };
    expect(range()).toEqual([[MESA], 2]);
    land([NEW, ...file().features]);
    await vi.waitFor(() => expect(names()).toHaveLength(18));
    await tick();
    expect(range()).toEqual([[MESA], 2]);
  });

  it('leaves the highlight of a search alone', async () => {
    await open();
    rowOf(MESA).querySelectorAll<HTMLElement>('.tabulator-cell')[column('fire')].click();
    const found: GeoJSON.Feature = { type: 'Feature', geometry: { type: 'Point', coordinates: [1, 2] }, properties: {} };
    setHighlightFeatures([found], 'search');
    land([NEW, ...file().features]);
    await vi.waitFor(() => expect(names()).toHaveLength(18));
    await tick();
    expect(points).toEqual([found]);
    expect(active()).toEqual([MESA]);
  });

  it('ends on the newer rows when two files land quickly', async () => {
    await open();
    let release = () => {};
    seen.hold = new Promise(resolve => { release = resolve; });
    land(without(MESA));
    seen.hold = null;
    land([NEW, ...file().features]);
    await vi.waitFor(() => expect(names()).toHaveLength(18));
    release();
    await tick();
    expect(names()).toHaveLength(18);
  });

  it('checks the fire on screen when the click comes while the new file is read', async () => {
    await open();
    let release = () => {};
    seen.hold = new Promise(resolve => { release = resolve; });
    land([NEW, ...file().features]);
    await tick();
    box(MESA).click();
    release();
    await vi.waitFor(() => expect(names()).toHaveLength(18));
    expect(checked()).toEqual([MESA]);
  });
});

describe('a new file that lands while the first rows are drawn', () => {
  it('is read once the fire asked for is highlighted, and keeps it', async () => {
    const mesa = file().features.find(f => f.properties!.fire === MESA)!.properties!.fire_id as string;
    points = [];
    const real = Tabulator.prototype.replaceData;
    const draw = vi.spyOn(Tabulator.prototype, 'replaceData').mockImplementationOnce(function (this: Tabulator, ...args) {
      land([NEW, ...file().features]);
      return real.apply(this, args).then(tick) as Promise<void>;
    });
    await showTable({ layerId: WILDFIRE, focusId: mesa });
    await vi.waitFor(() => expect(names()).toHaveLength(18));
    await tick();
    draw.mockRestore();
    expect(active()).toEqual([MESA]);
    expect(points).toHaveLength(1);
  });

  it('waits for a draw that starts meanwhile', async () => {
    await open();
    rowOf(MESA).querySelectorAll<HTMLElement>('.tabulator-cell')[column('fire')].click();
    const real = Tabulator.prototype.replaceData;
    const order: string[] = [];
    let n = 0;
    const draw = vi.spyOn(Tabulator.prototype, 'replaceData').mockImplementation(function (this: Tabulator, ...args) {
      const id = ++n;
      order.push(`start ${id}`);
      if (id === 1) { land([NEW, ...file().features]); setTimeout(() => q('[data-sort="nearest_mi"]').click(), 5); }
      return real.apply(this, args).then(tick).then(() => { order.push(`end ${id}`); }) as Promise<void>;
    });
    q('[data-sort="nearest_mi"]').click();
    await vi.waitFor(() => expect(order).toContain('end 3'), { timeout: 10_000 });
    await tick();
    draw.mockRestore();
    expect(order.indexOf('start 3')).toBeGreaterThan(order.indexOf('end 2'));
    expect(names()).toHaveLength(18);
  }, 20_000);

  it('is read after a draw that failed', async () => {
    await open();
    const draw = vi.spyOn(Tabulator.prototype, 'replaceData').mockImplementationOnce(() => Promise.reject(new Error('draw')));
    const failed = new Promise(resolve => process.once('unhandledRejection', resolve));
    q('[data-sort="nearest_mi"]').click();
    await vi.waitFor(() => expect(draw).toHaveBeenCalled());
    await failed;
    draw.mockRestore();
    land([NEW, ...file().features]);
    await vi.waitFor(() => expect(names()).toHaveLength(18));
  });
});

describe('back to the order the table opened in', () => {
  it('returns the Present table to the file\'s order, with "listed last", the filter and the checks', async () => {
    state.where = { [WILDFIRE]: [{ field: 'nearest_mi', op: '>=', value: 0 }] };
    await showTable({ layerId: WILDFIRE });
    await vi.waitFor(() => expect(rows().length).toBeGreaterThan(1));
    const opened = names();
    const back = () => all<HTMLButtonElement>('.td-unsort');
    const strip = () => q('.td-strip-line').textContent;
    expect(back().map(b => b.hidden)).toEqual([true, true]);
    expect(strip()).toContain('listed last');
    box(opened[0]).click();

    q('[data-sort="fire"]').click();
    await vi.waitFor(() => expect(names()).not.toEqual(opened));
    expect(back().map(b => b.hidden)).toEqual([false, false]);
    expect(strip()).not.toContain('listed last');

    back()[1].click();   // the footer's; the Past table's test presses the phone's
    await vi.waitFor(() => expect(names()).toEqual(opened));
    expect(back().map(b => b.hidden)).toEqual([true, true]);
    expect(strip()).toContain('listed last');
    expect(all('.tabulator-col').map(c => c.getAttribute('aria-sort')).filter(s => s && s !== 'none')).toEqual([]);
    expect(checked()).toEqual([opened[0]]);
    expect(state.where[WILDFIRE]).toHaveLength(1);
  });
});

describe('what does not reload a table', () => {
  it('opening: the event of its own first file adds no second load, and the fire asked for is the active row', async () => {
    delete state.sourcesData[WILDFIRE];
    state.sourcesLoaded[WILDFIRE] = false;
    vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) =>
      new Response(init?.method === 'HEAD' ? null : gzipSync(TEXT)));
    const landed = vi.fn();
    const { on } = await import('../state-bus.js');
    on('layer:data', landed);
    const mesa = file().features.find(f => f.properties!.fire === MESA)!.properties!.fire_id as string;
    await showTable({ layerId: WILDFIRE, focusId: mesa });
    await vi.waitFor(() => expect(rows()).toHaveLength(17));
    await tick();
    expect(landed).toHaveBeenCalledTimes(1);
    expect([seen.summaries, seen.queries]).toEqual([1, 1]);
    expect(active()).toEqual([MESA]);
  });

  it('an event for another source', async () => {
    await open();
    const { queries } = seen;
    put(WILDFIRE, [NEW, ...file().features]);
    emit('layer:data', { id: 'wildfire-live' });
    await tick();
    expect(seen.queries).toBe(queries);
    expect(names()).toHaveLength(17);
  });

  it('a new file for a table without a look of its own', async () => {
    const mine = (i: number): GeoJSON.Feature => ({ type: 'Feature', id: i, geometry: { type: 'Point', coordinates: [-100, 40] },
      properties: { id: i, fid: i, name: `Mine ${i}` } });
    put('mines', [mine(1), mine(2)]);
    await showTable({ layerId: 'mines' });
    await vi.waitFor(() => expect(rows()).toHaveLength(2));
    const { queries } = seen;
    put('mines', [mine(1), mine(2), mine(3)]);
    emit('layer:data', { id: layerSourceId('mines') });
    await tick();
    expect(seen.queries).toBe(queries);
    expect(rows()).toHaveLength(2);
  });
});
