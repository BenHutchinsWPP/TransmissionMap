// @vitest-environment jsdom
// A bar of the Past table filters the map: the rows, the view's `where`, the burned stretches, the fire outlines
// and the pressed bars agree after every click, key, Area, selection, link, Undo and "Show all rows". What the
// layers draw is judged by running their filters over the features, and what should be left is worked out here
// from the sample files.
// Deps: ui-table.js, map-api.js, undo.js, fire-history-outlines.js over the real
// dataset-query.js, scripts/fixtures/fire_history_sample.geojson and fire_history_fires.geojson, test-drawer-env.js.
import { describe, it, expect, vi, beforeAll, afterAll, afterEach, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { featureFilter } from '@maplibre/maplibre-gl-style-spec';
import type { FilterSpecification } from 'maplibre-gl';

// jsdom has no CSS.escape.
(globalThis as { CSS?: unknown }).CSS ??= { escape: (s: string) => s.replace(/["\\]/g, '\\$&') };

import { showTable, closeTable } from './ui-table.js';
import { installDrawerEnv, resetDrawerEnv } from './test-drawer-env.js';
import { planFireHistoryFires, planFireHistoryLines } from '../layers/map-layers-conditions.js';
import { startFireHistoryOutlines } from '../layers/fire-history-outlines.js';
import { registerBaseFilter } from '../layers/base-filters.js';
import { layerSourceId } from '../layers/layer-source.js';
import { setSelection } from '../filters.js';
import * as api from '../map-api.js';
import '../url-state.js';
import { resetHistory } from '../undo.js';
import { emit } from '../state-bus.js';
import { seedView } from '../view-state.js';
import { state } from '../state.js';
import { describe as describeLayer } from '../query/dataset-query.js';

const LINES = 'fire-history-lines';
const FIRES = 'fire-history-fires';
const STRETCH = 'fire-history-lines-stretch';
const OUTLINES = ['fire-history-fires-fill', 'fire-history-fires-preliminary'];
const read = (name: string): GeoJSON.Feature[] => JSON.parse(readFileSync(`scripts/fixtures/${name}`, 'utf8')).features;
const sample = read('fire_history_sample.geojson');
// The sample has no 2023 fire, and no row in two states.
const extra = (id: string, year: string, states: string, miles: number): GeoJSON.Feature =>
  ({ ...sample[0], properties: { ...sample[0].properties, id, year, states, miles, fire_id: `MADE-${id}` } });
const ROWS = [...sample, extra('late', '2023', '|OR|', 0.5), extra('both', '2023', '|CA|OR|', 0.25)];
const OUTLINE_FILE = [...read('fire_history_fires.geojson'), ...['late', 'both'].map(id => ({
  ...read('fire_history_fires.geojson')[0], properties: { fire_id: `MADE-${id}`, year: '2023', source: 'MTBS' } }))];

const fieldsOf = (layerId: string) => {
  const d = describeLayer(layerId);
  return d.ok && d.result.queryable ? d.result.fields : [];
};
const prop = (f: GeoJSON.Feature, k: string) => String(f.properties![k]);
const rowsWhere = (test: (f: GeoJSON.Feature) => boolean) => ROWS.filter(test);
const ofYears = (...years: string[]) => rowsWhere(f => years.includes(prop(f, 'year')));
const inState = (code: string) => (f: GeoJSON.Feature) => prop(f, 'states').split('|').includes(code);
const idsOf = (rows: GeoJSON.Feature[], k: string) => [...new Set(rows.map(f => prop(f, k)))].sort();
const miles = (rows: GeoJSON.Feature[]) => rows.reduce((n, f) => n + Number(f.properties!.miles), 0);
const num = (n: number) => n.toLocaleString('en', { maximumFractionDigits: 1 });

const filters = new Map<string, unknown>();
/** The values of `k` among the features map layer `id` draws now. */
function drawn(id: string, features: GeoJSON.Feature[], k: string): string[] {
  const f = filters.get(id);
  const test = f ? featureFilter(f as FilterSpecification, 'filter' as never).filter : null;
  return idsOf(features.filter(x => !test || test({ zoom: 6 }, {
    type: x.geometry.type === 'LineString' ? 2 : 3, properties: x.properties!,
  } as never)), k);
}

const q = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const all = <T extends HTMLElement = HTMLElement>(sel: string) => [...document.querySelectorAll<T>(sel)];
const bar = (id: string) => q<HTMLButtonElement>(`.td-bar[data-bar="${id}"]`);
const pressed = () => all('.td-bar[aria-pressed="true"]').map(b => b.dataset.bar);
const barText = () => all('.td-bar').map(b => `${b.dataset.bar} ${b.querySelector('.td-bar-val')!.textContent}`);
const rowCount = () => all('.td-row').length;
const click = (id: string, ctrl = false) => bar(id).dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: ctrl }));
const yearIn = (...value: string[]) => [{ field: 'year', op: 'in', value }];

/** The table and both map layers show `rows`, with `years` pressed. */
async function shows(rows: GeoJSON.Feature[], years: string[]) {
  await vi.waitFor(() => {
    expect(q('.td-total-sub').textContent).toBe(`${rows.length} rows`);
    expect(rowCount()).toBe(rows.length);
    expect(pressed()).toEqual(expect.arrayContaining(years));
    expect(pressed()).toHaveLength(years.length);
    expect(q('.td-total').textContent).toBe(num(miles(rows)));
    for (const id of OUTLINES) expect(filters.get(id)).toBeDefined();
    const fires = idsOf(rows, 'fire_id');
    const dashed = OUTLINE_FILE.filter(f => f.properties!.source === 'NIFC');
    expect(drawn(OUTLINES[0], OUTLINE_FILE, 'fire_id')).toEqual(fires);
    expect(drawn(OUTLINES[1], OUTLINE_FILE, 'fire_id')).toEqual(idsOf(dashed, 'fire_id').filter(id => fires.includes(id)));
  });
}
async function open() {
  await showTable({ layerId: LINES });
  await vi.waitFor(() => expect(bar('2024')).not.toBeNull());
}

describe('the bars of the Past table filter the map', () => {
  beforeAll(() => {
    seedView({});
    const env = installDrawerEnv();
    Object.defineProperty(env.container, 'clientHeight', { value: 800, configurable: true });
    const known = [STRETCH, ...OUTLINES];
    Object.assign(state.map!, {
      getLayer: (id: string) => (known.includes(id) ? { id, type: 'line', minzoom: 0 } : undefined),
      setFilter: (id: string, f: unknown) => { filters.set(id, f); },
      getFilter: (id: string) => filters.get(id) ?? undefined,
    });
    // The link write and Undo repaint the whole view: every other map call does nothing.
    const own = state.map as unknown as Record<string | symbol, unknown>;
    Object.assign(own, { getCenter: () => ({ lng: -110, lat: 42 }), getBearing: () => 0, getPitch: () => 0 });
    state.map = new Proxy(own, { get: (m, k) => m[k] ?? (() => undefined) }) as unknown as typeof state.map;
    startFireHistoryOutlines();
  });
  afterAll(resetDrawerEnv);
  beforeEach(() => {
    filters.clear();
    for (const step of [...planFireHistoryLines(), ...planFireHistoryFires()]) {
      if (!('layer' in step)) continue;
      const own = (step.layer as { filter?: FilterSpecification }).filter ?? null;
      registerBaseFilter(step.layer.id, own);
      filters.set(step.layer.id, own);
    }
    Object.assign(state, { where: {}, area: null, sel: null, mapReady: true });
    state.layerVisibility = { [LINES]: true, [FIRES]: true };
    for (const [id, features] of [[LINES, ROWS], [FIRES, OUTLINE_FILE]] as const) {
      state.sourcesData[layerSourceId(id)] = features;
      state.sourcesLoaded[layerSourceId(id)] = true;
    }
    resetHistory();
  });
  afterEach(() => { closeTable(); });

  it('picks a year, adds one with Ctrl and takes one off, the other bars staying as they were', async () => {
    await open();
    const whole = barText();
    click('2024');
    await shows(ofYears('2024'), ['2024']);
    expect(state.where[LINES]).toEqual(yearIn('2024'));
    expect(drawn(STRETCH, ROWS, 'id')).toEqual(idsOf(ofYears('2024'), 'id'));
    expect(barText()).toEqual(whole);
    expect(bar('2023').disabled).toBe(false);
    expect(q('.td-unfilter').hidden).toBe(false);

    click('2023', true);
    await shows(ofYears('2023', '2024'), ['2023', '2024']);
    expect(state.where[LINES]).toEqual(yearIn('2023', '2024'));
    expect(drawn(STRETCH, ROWS, 'id')).toEqual(idsOf(ofYears('2023', '2024'), 'id'));

    click('2024', true);
    await shows(ofYears('2023'), ['2023']);
    expect(barText()).toEqual(whole);
  });

  it('leaves a clicked bar alone pressed, and takes the only pressed one off', async () => {
    await open();
    click('2021');
    await shows(ofYears('2021'), ['2021']);
    click('2024', true);
    await shows(ofYears('2021', '2024'), ['2021', '2024']);
    click('2021');
    await shows(ofYears('2021'), ['2021']);
    click('2021');
    await vi.waitFor(() => expect(q('.td-total-sub').textContent).toBe(`${ROWS.length} rows`));
    expect(state.where[LINES]).toBeUndefined();
    expect(pressed()).toEqual([]);
    expect(drawn(OUTLINES[0], OUTLINE_FILE, 'fire_id')).toEqual(idsOf(OUTLINE_FILE, 'fire_id'));
  });

  it('keeps the other conditions, and names two pressed bars and the number of the rest on the folded line', async () => {
    state.where = { [LINES]: [{ field: 'miles', op: '>', value: 0.6 }] };
    await open();
    click('2024');
    await vi.waitFor(() => expect(pressed()).toEqual(['2024']));
    click('2021', true);
    await vi.waitFor(() => expect(pressed()).toHaveLength(2));
    click('2020', true);
    await shows(ofYears('2020', '2021', '2024').filter(f => Number(f.properties!.miles) > 0.6), ['2020', '2021', '2024']);
    expect(state.where[LINES]).toEqual([{ field: 'miles', op: '>', value: 0.6 }, ...yearIn('2020', '2021', '2024')]);
    expect(q('.td-fold-filter').textContent).toMatch(/: 2024, 2021 \+1 more$/);
  });

  it('goes back to its miles by the button, keeping the picked year, the filter and the checks', async () => {
    state.where = { [LINES]: [{ field: 'miles', op: '>', value: 0.3 }] };
    await open();
    const rows = ofYears('2024').filter(f => Number(f.properties!.miles) > 0.3);
    click('2024');
    await shows(rows, ['2024']);
    const column = (field: string) => all('.tabulator-col').findIndex(c => c.querySelector(`.td-sort[data-sort="${field}"]`));
    const cells = () => all('.td-row').sort((a, b) => Number(a.dataset.i) - Number(b.dataset.i))
      .map(r => `${r.querySelectorAll('.tabulator-cell')[column('fire')].textContent} ${r.querySelectorAll('.tabulator-cell')[column('miles')].textContent}`);
    const sortOf = (field: string) => all('.tabulator-col')[column(field)].getAttribute('aria-sort');
    const back = () => all<HTMLButtonElement>('.td-unsort');
    const opened = cells();
    expect(sortOf('miles')).toBe('descending');
    expect(back().map(b => b.hidden)).toEqual([true, true]);
    q('.td-row[data-i="0"] .td-check input').click();
    const select = q('.td-select').getAttribute('aria-label');

    q(`.td-sort[data-sort="miles"]`).click();
    await vi.waitFor(() => expect(sortOf('miles')).toBe('ascending'));
    expect(cells()).not.toEqual(opened);
    expect(back().map(b => b.hidden)).toEqual([false, false]);

    back()[0].focus();
    back()[0].click();
    await vi.waitFor(() => expect(sortOf('miles')).toBe('descending'));
    expect(cells()).toEqual(opened);
    expect(back().map(b => b.hidden)).toEqual([true, true]);
    expect(document.activeElement).toBe(q('.td-grid .tabulator-tableholder'));
    expect(pressed()).toEqual(['2024']);
    expect(state.where[LINES]).toEqual([{ field: 'miles', op: '>', value: 0.3 }, ...yearIn('2024')]);
    expect(all('.td-row[aria-selected="true"]')).toHaveLength(1);
    expect(q('.td-select').getAttribute('aria-label')).toBe(select);
  });

  it('keeps the order put back while its column is hidden and another column goes', async () => {
    await open();
    const fires = () => {
      const at = all('.tabulator-col').findIndex(c => c.querySelector('.td-sort[data-sort="fire"]'));
      return all('.td-row').sort((a, b) => Number(a.dataset.i) - Number(b.dataset.i)).map(r => r.querySelectorAll('.tabulator-cell')[at].textContent);
    };
    const opened = fires();
    const toggle = (field: string) => q(`.td-colpanel [data-col="${field}"]`).click();
    q('.td-cols').click();
    toggle('miles');
    await vi.waitFor(() => expect(fires()).not.toEqual(opened));
    all('.td-unsort')[0].click();
    await vi.waitFor(() => expect(fires()).toEqual(opened));
    toggle('operator');
    await vi.waitFor(() => expect(all('.td-sort[data-sort="operator"]')).toHaveLength(0));
    await new Promise(r => setTimeout(r, 20));
    expect(fires()).toEqual(opened);
    expect(all('.td-unsort')[0].hidden).toBe(true);
    toggle('miles');
    toggle('operator');
  });

  it('takes Ctrl+Enter and Cmd+Space once each, and stops their own click', async () => {
    await open();
    const press = (id: string, init: KeyboardEventInit, type = 'keydown') => {
      const ev = new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init });
      bar(id).dispatchEvent(ev);
      return ev.defaultPrevented;
    };
    expect(press('2024', { key: 'Enter', ctrlKey: true })).toBe(true);
    expect(press('2024', { key: 'Enter', ctrlKey: true, repeat: true })).toBe(true);
    await shows(ofYears('2024'), ['2024']);
    bar('2023').focus();
    expect(press('2023', { key: ' ', metaKey: true })).toBe(true);
    expect(press('2023', { key: ' ' }, 'keyup')).toBe(true);
    await shows(ofYears('2023', '2024'), ['2023', '2024']);
    expect(document.activeElement).toBe(bar('2023'));
    expect(press('2023', { key: 'Enter' })).toBe(false);   // the browser's click does the plain one
  });

  it('follows an Area alone and with a year', async () => {
    await open();
    api.setArea({ kind: 'states', codes: ['CA'] });
    closeTable();
    await open();
    await shows(rowsWhere(inState('CA')), []);
    click('2020');
    await shows(ofYears('2020').filter(inState('CA')), ['2020']);
    api.setArea(null);
    await vi.waitFor(() => expect(drawn(OUTLINES[0], OUTLINE_FILE, 'fire_id')).toEqual(idsOf(ofYears('2020'), 'fire_id')));
  });

  it('follows an isolating selection, with and without a year', async () => {
    const chosen = [...ofYears('2020').slice(0, 1), ...ofYears('2021').slice(0, 1)];
    setSelection({ mode: 'isolate', ids: { [LINES]: chosen.map(f => prop(f, 'id')) } });
    emit('url:write');
    await open();
    await shows(chosen, []);
    click('2021');
    await shows(chosen.slice(1), ['2021']);
    expect(bar('2020').disabled).toBe(false);
  });

  it('draws a kept selection\'s fires beside the pressed year\'s', async () => {
    const kept = ofYears('2002')[0];
    setSelection({ mode: 'keep', ids: { [LINES]: [prop(kept, 'id')] } });
    await open();
    click('2024');
    await shows([...ofYears('2024'), kept], ['2024']);
  });

  it('opens a link with a year with its bar pressed and the outlines filtered', async () => {
    state.where = { [LINES]: [{ field: 'year', op: 'in', value: ['2020'] }] };
    emit('view:applied');
    await open();
    await shows(ofYears('2020'), ['2020']);
    expect(bar('2024').disabled).toBe(false);
  });

  it('keeps the year when the view is left and opened again', async () => {
    await open();
    click('2024');
    await shows(ofYears('2024'), ['2024']);
    closeTable();
    state.layerVisibility = {};
    emit('url:write');
    state.layerVisibility = { [LINES]: true, [FIRES]: true };
    emit('url:write');
    await open();
    await shows(ofYears('2024'), ['2024']);
  });

  it('goes back with Undo, and "Show all rows" clears the year', async () => {
    await open();
    click('2024');
    await shows(ofYears('2024'), ['2024']);
    click('2021');
    await shows(ofYears('2021'), ['2021']);
    api.undo();
    await shows(ofYears('2024'), ['2024']);
    expect(state.where[LINES]).toEqual(yearIn('2024'));
    q('.td-unfilter').click();
    await vi.waitFor(() => expect(q('.td-total-sub').textContent).toBe(`${ROWS.length} rows`));
    expect(state.where[LINES]).toBeUndefined();
    expect(pressed()).toEqual([]);
    expect(drawn(OUTLINES[0], OUTLINE_FILE, 'fire_id')).toEqual(idsOf(OUTLINE_FILE, 'fire_id'));
  });

  it('keeps the map\'s conditions, and its own rows, when it was opened for chosen rows', async () => {
    const miles = [{ field: 'miles', op: '>' as const, value: 0.6 }];
    state.where = { [LINES]: miles };
    const chosen = [ofYears('2024')[0], ofYears('2021')[0]];
    await showTable({ layerId: LINES, ids: chosen.map(f => prop(f, 'id')) });
    await vi.waitFor(() => expect(bar('2024')).not.toBeNull());
    click('2024');
    await vi.waitFor(() => expect(pressed()).toEqual(['2024']));
    expect(rowCount()).toBe(1);
    expect(state.where[LINES]).toEqual(miles);
    click('2021', true);
    await vi.waitFor(() => expect(pressed()).toHaveLength(2));
    expect(rowCount()).toBe(2);
    click('2021');
    await vi.waitFor(() => expect(pressed()).toEqual(['2021']));
    click('2021');
    await vi.waitFor(() => expect(pressed()).toEqual([]));
    expect(rowCount()).toBe(2);
    expect(state.where[LINES]).toEqual(miles);
  });

  const CA = { kind: 'states' as const, codes: ['CA'] };
  /** The table alone: `rows` listed, `years` pressed. */
  const lists = (rows: GeoJSON.Feature[], years: string[]) => vi.waitFor(() => {
    expect(pressed()).toEqual(expect.arrayContaining(years));
    expect(pressed()).toHaveLength(years.length);
    expect(rowCount()).toBe(rows.length);
    expect(q('.td-total').textContent).toBe(num(miles(rows)));
  });

  it('stays in the Area it was opened for', async () => {
    await showTable({ layerId: LINES, area: CA });
    await vi.waitFor(() => expect(bar('2023')).not.toBeNull());
    click('2023');
    await lists(ofYears('2023').filter(inState('CA')), ['2023']);
    expect(state.where[LINES]).toBeUndefined();
  });

  it.each([
    ['the map', { where: yearIn('2024') }, {}],
    ['the request', {}, { where: yearIn('2024') as never }],
  ])('as drawn, in its own Area, takes over a year of %s, and follows Undo', async (_, view, request) => {
    state.where = 'where' in view ? { [LINES]: view.where as never } : {};
    resetHistory();
    await showTable({ layerId: LINES, area: CA, asDrawn: true, ...request });
    await lists(ofYears('2024').filter(inState('CA')), ['2024']);
    click('2020');
    await lists(ofYears('2020').filter(inState('CA')), ['2020']);
    expect(state.where[LINES]).toEqual(yearIn('2020'));
    click('2020');
    await lists(rowsWhere(inState('CA')), []);
    expect(state.where[LINES]).toBeUndefined();
    api.undo();
    await lists(ofYears('2020').filter(inState('CA')), ['2020']);
  });

  it('as drawn, in its own Area, counts only the rows in the map\'s Area too', async () => {
    state.area = { kind: 'states', codes: ['OR'] };
    await showTable({ layerId: LINES, area: CA, asDrawn: true });
    await vi.waitFor(() => expect(bar('2023')).not.toBeNull());
    click('2023');
    await lists(ofYears('2023').filter(f => inState('CA')(f) && inState('OR')(f)), ['2023']);
  });

  it('as drawn, with chosen rows, goes on filtering the map after a column filter', async () => {
    const chosen = [...ofYears('2024'), ...ofYears('2021')];
    await showTable({ layerId: LINES, ids: chosen.map(f => prop(f, 'id')), asDrawn: true });
    await vi.waitFor(() => expect(bar('2024')).not.toBeNull());
    click('2024');
    await lists(ofYears('2024'), ['2024']);
    q('.td-filter-btn[data-filter="miles"]').click();
    q<HTMLInputElement>('.td-filterpop input[type=number]').value = '0.9';
    q('.td-fp-apply').click();
    const long = (f: GeoJSON.Feature) => Number(f.properties!.miles) >= 0.9;
    await lists(ofYears('2024').filter(long), ['2024']);
    click('2021');
    await lists(ofYears('2021').filter(long), ['2021']);
    expect(state.where[LINES]).toEqual([{ field: 'miles', op: '>=', value: 0.9 }, ...yearIn('2021')]);
  });

  it('as drawn, counts nothing while the layer is off', async () => {
    await showTable({ layerId: LINES, area: CA, asDrawn: true });
    await vi.waitFor(() => expect(bar('2024')).not.toBeNull());
    click('2024');
    await lists(ofYears('2024').filter(inState('CA')), ['2024']);
    state.layerVisibility = { [FIRES]: true };
    q('.td-refresh').click();
    await vi.waitFor(() => expect(rowCount()).toBe(0));
    expect(q('.td-total').textContent).toBe('0');
    expect(all('.td-bar')).toHaveLength(0);
  });

  it('keeps the years of chosen rows off the map when a column filter goes there, and the map\'s own year on it', async () => {
    const chosen = [...ofYears('2024'), ...ofYears('2021')];
    state.where = { [LINES]: yearIn('2024') as never };
    await showTable({ layerId: LINES, ids: chosen.map(f => prop(f, 'id')) });
    await vi.waitFor(() => expect(bar('2021')).not.toBeNull());
    click('2024');
    await lists(ofYears('2024'), ['2024']);
    click('2021');   // equal conditions on the map and in the table are still two things
    await lists(ofYears('2021'), ['2021']);
    expect(state.where[LINES]).toEqual(yearIn('2024'));
    q('.td-filter-btn[data-filter="miles"]').click();
    q<HTMLInputElement>('.td-filterpop input[type=number]').value = '1.1';
    q('.td-fp-apply').click();
    const long = (f: GeoJSON.Feature) => Number(f.properties!.miles) >= 1.1;
    await lists(ofYears('2021').filter(long), ['2021']);
    expect(state.where[LINES]).toEqual([...yearIn('2024'), { field: 'miles', op: '>=', value: 1.1 }]);
    click('2021');
    await lists(chosen.filter(long), []);
    expect(state.where[LINES]).toEqual([...yearIn('2024'), { field: 'miles', op: '>=', value: 1.1 }]);
  });

  it('presses nothing for a condition the bars do not write', async () => {
    state.where = { [LINES]: [{ field: 'year', op: 'not_in', value: ['2024'] }] };
    await open().catch(() => {});
    await vi.waitFor(() => expect(rowCount()).toBe(rowsWhere(f => prop(f, 'year') !== '2024').length));
    expect(pressed()).toEqual([]);
    expect(bar('2024')).toBeNull();
  });

  it('keeps a pressed year with no row in the Area listed, so it can be taken off', async () => {
    state.area = { kind: 'states', codes: ['CA'] };
    state.where = { [LINES]: [{ field: 'year', op: 'in', value: ['2025'] }] };
    await open();
    await vi.waitFor(() => expect(pressed()).toEqual(['2025']));
    expect(bar('2025').disabled).toBe(false);
    click('2025');
    await vi.waitFor(() => expect(state.where[LINES]).toBeUndefined());
  });

  it('sets no condition for another table\'s bar', async () => {
    const values = fieldsOf('mines').find(f => f.name === 'cat')!.values!;
    const mines: GeoJSON.Feature[] = [1, 2].map(id => ({ type: 'Feature', id, geometry: { type: 'Point', coordinates: [-100, 40] },
      properties: { id, fid: id, name: `Mine ${id}`, cat: values[id - 1], employees: 1 } }));
    state.sourcesData[layerSourceId('mines')] = mines;
    state.sourcesLoaded[layerSourceId('mines')] = true;
    await showTable({ layerId: 'mines' });
    await vi.waitFor(() => expect(all('.td-bar')).toHaveLength(2));
    all('.td-bar')[0].click();
    await vi.waitFor(() => expect(q('.td-count').textContent).toBe('1 rows'));
    expect(state.where).toEqual({});
  });
});
