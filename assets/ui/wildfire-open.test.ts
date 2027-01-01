// @vitest-environment jsdom
// The wildfire views: each button's layers on and the others of the list off, one Undo and one link write a switch,
// layers outside the list as they were, the pressed button following the open and a restored table, focus and the
// buttons' own elements, no button for a view or layer the registry lacks, and nothing in a production build. For
// a view: the fit to its table's rows, from the menu and from a button.
// Deps: ./wildfire-open.js, ./ui-table.js, ./wildfire-strip.js, ./drawer.js (through ui-table), ../undo.js and
//       ../url-state-codec.js, all real; basemap.js and terrain.js mocked; test-drawer-env.js; scripts/fixtures (board).
import { readFileSync } from 'node:fs';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

vi.mock('../basemap.js', () => ({ switchBasemap: vi.fn(), switchProjection: vi.fn(), setBasemapLabels: vi.fn() }));
vi.mock('../terrain.js', () => ({ setTerrain3d: vi.fn(), setBuildings3d: vi.fn(), setHillshade: vi.fn() }));

// jsdom has no CSS.escape.
(globalThis as { CSS?: unknown }).CSS ??= { escape: (s: string) => s.replace(/["\\]/g, '\\$&') };

import { openWildfireView, wildfireViews } from './wildfire-open.js';
import { paintStrip, STRIP_FAILED } from './wildfire-strip.js';
import { showTable, closeTable, prepareRestore, startRestore } from './ui-table.js';
import { installDrawerEnv, resetDrawerEnv } from './test-drawer-env.js';
import { layerSourceId } from '../layers/layer-source.js';
import { formatUrlState, parseUrlState } from '../url-state-codec.js';
import { applyView, currentView } from '../view-state.js';
import { undo, redo, canUndo, resetHistory } from '../undo.js';
import { state } from '../state.js';
import { on } from '../state-bus.js';

const LISTED = ['wildfire-board', 'wildfire-live', 'wildfire-ahead', 'fire-history-lines', 'fire-history-fires'];
const VIEWS: [string, string, string[]][] = [
  ['past', 'Past', ['fire-history-lines', 'fire-history-fires']],
  ['present', 'Present', ['wildfire-board', 'wildfire-live']],
  ['ahead', 'Near-term', ['wildfire-board', 'wildfire-ahead']],
];
const OTHERS = ['wildfire-incidents', 'mines'];

const buttons = () => [...document.querySelectorAll<HTMLButtonElement>('.td-views button')];
const button = (name: string) => buttons().find(b => b.textContent === name)!;
const pressed = () => buttons().filter(b => b.getAttribute('aria-pressed') === 'true').map(b => b.textContent);
const table = () => document.querySelector<HTMLElement>('.table-drawer')!.dataset.layer;
const rows = () => document.querySelectorAll('.td-row').length;
const isOn = (ids: string[]) => ids.filter(id => state.layerVisibility[id]).sort();
const link = () => formatUrlState(currentView()).join('&');
let writes = 0;
on('url:write', () => { writes++; });

beforeAll(() => {
  const env = installDrawerEnv();
  Object.defineProperty(env.container, 'clientHeight', { value: 2000, configurable: true });
  Object.defineProperty(env.container, 'clientWidth', { value: 1000, configurable: true });   // a view's free part has a size
  // Every map call a view makes that the test has no use for does nothing.
  const map: Record<string | symbol, unknown> = { ...env.map, getCenter: () => ({ lng: -98, lat: 39 }), getBearing: () => 0, getPitch: () => 0,
    unproject: ([x, y]: [number, number]) => ({ lng: -125 + x / 100, lat: 50 - y / 100 }) };
  state.map = new Proxy(map, { get: (m, k) => m[k] ?? (() => undefined) }) as unknown as typeof state.map;
  state.mapReady = true;
});
afterAll(() => { state.mapReady = false; resetDrawerEnv(); });
beforeEach(() => {
  for (const id of [...LISTED, ...OTHERS]) {
    const src = layerSourceId(id);
    state.sourcesData[src] = [{ type: 'Feature', geometry: { type: 'Point', coordinates: [-120, 45] }, properties: { fire_id: id, fire: `${id} Fire` } }];
    state.sourcesLoaded[src] = true;
    state.layerVisibility[id] = OTHERS.includes(id);
  }
  state.where = {};
  state.sel = null;
  resetHistory();
  writes = 0;
});
afterEach(closeTable);

describe('the wildfire views', () => {
  it.each(VIEWS)('%s: its layers on, the others of the list off, its table open and its button pressed', async (id, name, layers) => {
    for (const l of LISTED) state.layerVisibility[l] = !layers.includes(l);
    await openWildfireView(id);
    expect(isOn(LISTED)).toEqual([...layers].sort());
    expect(isOn(OTHERS)).toEqual([...OTHERS].sort());
    expect(table()).toBe(wildfireViews().find(v => v.id === id)!.layers[0]);
    expect(buttons().map(b => b.textContent)).toEqual(['Past', 'Present', 'Near-term']);
    expect(pressed()).toEqual([name]);
  });

  it('switches in one link write, and one Undo takes each switch back, however fast they come', async () => {
    const before = link();
    await openWildfireView('present');
    expect(writes).toBe(1);
    const present = link();
    button('Near-term').click();
    await vi.waitFor(() => expect(pressed()).toEqual(['Near-term']));
    expect(writes).toBe(2);
    const ahead = link();
    expect(new Set([before, present, ahead]).size).toBe(3);

    expect(undo()).toBe(true);
    expect(link()).toBe(present);
    expect(isOn(LISTED)).toEqual(['wildfire-board', 'wildfire-live']);
    expect(undo()).toBe(true);
    expect(link()).toBe(before);
    expect(isOn(LISTED)).toEqual([]);
    expect(isOn(OTHERS)).toEqual([...OTHERS].sort());
    expect(canUndo()).toBe(false);
    redo();
    expect(link()).toBe(present);
  });

  it('only opens the table when the layers are already as the view has them', async () => {
    await openWildfireView('present');
    closeTable();
    resetHistory();
    writes = 0;
    await openWildfireView('present');
    expect(writes).toBe(0);
    expect(canUndo()).toBe(false);
    expect(table()).toBe('wildfire-board');
  });

  // Catches a layer switched off for old data returning into a view that leaves it out.
  it('says off for an excluded layer that is off already, with no link write or Undo step of its own', async () => {
    await openWildfireView('present');
    resetHistory();
    writes = 0;
    const off: string[] = [];
    let listening = true;
    onTestFinished(() => { listening = false; });
    on('layer:visibility', ({ id, visible }) => { if (listening && !visible) off.push(id); });
    await openWildfireView('present');
    expect(off).toContain('fire-history-lines');
    expect(off).not.toContain('wildfire-board');
    expect(writes).toBe(0);
    expect(canUndo()).toBe(false);
  });

  it('presses the button of a restored table', async () => {
    const snapshot = { req: { layerId: 'wildfire-ahead' }, sort: null, groupBy: '', sumField: '', barFilter: null,
      shown: ['fire'], checked: [], active: null, scrollTop: 0 };
    expect(await prepareRestore(snapshot)).toBe(true);
    await startRestore(snapshot);
    expect(pressed()).toEqual(['Near-term']);
  });

  it('keeps its buttons, and the focus on one, while the words change, load or fail', async () => {
    await openWildfireView('present');
    const strip = document.querySelector<HTMLElement>('.td-strip')!;
    const past = button('Past');
    expect([past.type, past.tabIndex, past.disabled]).toEqual(['button', 0, false]);
    expect(past.parentElement!.getAttribute('role')).toBe('group');
    expect(past.parentElement!.getAttribute('aria-label')).toBe('Wildfire views');
    past.focus();
    for (const input of [null, STRIP_FAILED, null, { shown: 1, inArea: 1, inFile: 1, area: null }] as const) {
      paintStrip(strip, 'wildfire-board', input);
      expect(strip.querySelector('.td-strip-line')!.firstElementChild).toBe(past.parentElement);
      expect(strip.querySelector<HTMLElement>('.td-strip-line')!.hidden).toBe(false);
      expect(document.activeElement).toBe(past);
    }
    expect(strip.querySelector('.td-strip-said')!.textContent).not.toContain('Past');
  });

  it('has no buttons on another layer\'s table', async () => {
    await openWildfireView('present');
    expect(buttons()).toHaveLength(3);
    await showTable({ layerId: 'mines' });
    expect(buttons()).toEqual([]);
    expect(document.querySelector<HTMLElement>('.td-strip-line')!.hidden).toBe(true);
  });

  it('does nothing for a view it does not know', async () => {
    await openWildfireView('someday');
    expect(writes).toBe(0);
  });
});

describe('the small fires a view hides', () => {
  const BOARD = 'wildfire-board';
  const SMALL = { field: 'small', op: '!=', value: true };
  const NEAR = { field: 'nearest_mi', op: '>=', value: 1 };
  const where = () => state.where[BOARD];
  const set = (...conds: object[]) => { state.where = conds.length ? { [BOARD]: conds } as typeof state.where : {}; };

  // Catches fires hidden with no way back in one step, and a second link write.
  it.each(['the menu', 'a button'] as const)('from %s: one condition, in the switch\'s one Undo step and link write', async from => {
    if (from === 'a button') { await openWildfireView('past'); resetHistory(); writes = 0; }
    const before = link();
    if (from === 'a button') {
      button('Present').click();
      await vi.waitFor(() => expect(pressed()).toEqual(['Present']));
    } else await openWildfireView('present', true);
    expect(where()).toEqual([SMALL]);
    expect(writes).toBe(1);
    const after = link();
    expect(undo()).toBe(true);
    expect(where()).toBeUndefined();
    expect(link()).toBe(before);
    expect(canUndo()).toBe(false);
    expect(redo()).toBe(true);
    expect(where()).toEqual([SMALL]);
    expect(link()).toBe(after);
  });

  // Catches the reader's own condition overwritten.
  it('leaves a condition the board has already', async () => {
    set(NEAR);
    await openWildfireView('present');
    expect(where()).toEqual([NEAR]);
    await openWildfireView('past');
    expect(where()).toEqual([NEAR]);
  });

  // Catches fires hidden on a map that already showed them.
  it('adds none when the board is on already', async () => {
    state.layerVisibility[BOARD] = true;
    await openWildfireView('present');
    expect(where()).toBeUndefined();
  });

  it('is set by Near-term from Past too, and stays as it is between Present and Near-term', async () => {
    await openWildfireView('past');
    await openWildfireView('ahead');
    expect(where()).toEqual([SMALL]);
    await openWildfireView('present');
    expect(where()).toEqual([SMALL]);
    set();   // taken off by the reader
    await openWildfireView('ahead');
    expect(where()).toBeUndefined();
  });

  // Catches the filter left behind on a layer that is off, or the reader's own change thrown away.
  it.each<[string, object[], object[] | undefined]>([
    ['unchanged', [SMALL], undefined],
    ['changed', [{ field: 'small', op: '=', value: false }], [{ field: 'small', op: '=', value: false }]],
    ['added to', [SMALL, NEAR], [SMALL, NEAR]],
    ['removed by the reader', [], undefined],
  ])('leaving for Past with it %s', async (_what, then, left) => {
    await openWildfireView('present');
    set(...then);
    await openWildfireView('past');
    expect(where()).toEqual(left);
  });

  // Catches the condition left in the link when the row's box or old data had switched the board off before.
  it('leaving for Past takes it off a board that is off already, in one step', async () => {
    await openWildfireView('past');
    set(SMALL);
    resetHistory();
    writes = 0;
    await openWildfireView('past');
    expect(where()).toBeUndefined();
    expect(writes).toBe(1);
    expect(undo()).toBe(true);
    expect(where()).toEqual([SMALL]);
  });

  // Catches a shared link showing fewer fires than it was made from.
  it('is not added to a link that has the board on and no condition', async () => {
    state.layerVisibility[BOARD] = true;
    const shared = link();
    state.layerVisibility[BOARD] = false;
    applyView(parseUrlState(new URLSearchParams(shared)));
    expect(state.layerVisibility[BOARD]).toBe(true);
    expect(where()).toBeUndefined();
    await openWildfireView('present');
    expect(where()).toBeUndefined();
  });
});

// The stub map draws 100 px a degree with its top left corner at 125° W 50° N. The container is 1000 × 2000 px and the
// drawer 600 px high, so the padding is 60, 40, 40 and 640 px: free from 124.6° W to 115.4° W and 36.4° N to 49.4° N,
// with the drawer over 30° N to 36.4° N.
describe('a view\'s rows brought into view', () => {
  const BOARD = 'wildfire-board';
  const fit = vi.fn();
  const sample = (JSON.parse(readFileSync('scripts/fixtures/wildfire_board.geojson', 'utf8')) as GeoJSON.FeatureCollection).features;
  const drawerEl = () => document.querySelector<HTMLElement>('.table-drawer')!;
  const row = (i: number, at: [number, number] | null, more: object = {}) => ({
    ...sample[i], geometry: at && { type: 'Point', coordinates: at }, properties: { ...sample[i].properties, ...more },
  }) as GeoJSON.Feature;
  const load = (...features: GeoJSON.Feature[]) => { state.sourcesData[layerSourceId(BOARD)] = features; };
  const fitted = (bounds: number[][]) =>
    [bounds, { padding: { top: 60, left: 40, right: 40, bottom: 640 }, maxZoom: 9, duration: 600 }];
  const IN: [number, number] = [-120, 45];
  const EAST: [number, number] = [-100, 40];
  const FAR: [number, number] = [-90, 30];

  beforeEach(async () => {
    Object.assign(state.map as object, { fitBounds: fit, getLayer: (id: string) => id.endsWith('-symbols') ? { type: 'symbol' } : undefined });
    await openWildfireView('present');
    Object.defineProperty(drawerEl(), 'offsetHeight', { value: 600, configurable: true });
    closeTable();
    resetHistory();
    state.area = null;
    fit.mockClear();
  });
  afterEach(() => {
    state.area = null;
    delete (drawerEl() as unknown as { offsetHeight?: number }).offsetHeight;
  });

  // Catches the menu leaving the first row off the map.
  it.each([['none', EAST], ['one', IN]] as const)('menu, %s in view: fits all the rows', async (_what, first) => {
    load(row(0, [...first]), row(1, FAR));
    await openWildfireView('present', true);
    expect(fit.mock.calls).toEqual([fitted([[first[0], 30], [-90, first[1]]])]);
  });

  // Catches small fires hidden as the view opens, with nothing said.
  it('small fires hidden: counted above the table', async () => {
    load(row(0, IN, { small: false }), row(1, EAST, { small: true }));
    await openWildfireView('present');
    await vi.waitFor(() => expect(rows()).toBe(1));
    expect(document.querySelector('.td-strip-line')!.textContent).toContain('1 fire under 10 acres not shown.');
  });

  // Catches a button throwing away the reader's place.
  it('button, row in view: no fit', async () => {
    load(row(0, IN), row(1, FAR));
    await openWildfireView('present');
    await vi.waitFor(() => expect(rows()).toBe(2));
    expect(fit).not.toHaveBeenCalled();
  });

  it('button, none in view: fits', async () => {
    load(row(0, EAST), row(1, FAR));
    await openWildfireView('present');
    expect(fit.mock.calls).toEqual([fitted([[-100, 30], [-90, 40]])]);
  });

  // Catches the part under the drawer counted as seen.
  it('row behind the drawer: fits', async () => {
    load(row(0, [-120, 33]));
    await openWildfireView('present');
    expect(fit.mock.calls).toEqual([fitted([[-120, 33], [-120, 33]])]);
  });

  // Catches rows the table leaves out moving the camera, or holding it.
  it.each([false, true])('outside the Area: not counted (menu %s)', async menu => {
    state.area = { kind: 'nerc', codes: ['WECC'] } as NonNullable<typeof state.area>;
    load(row(0, IN, { nerc: '|SERC|' }), row(1, EAST, { nerc: '|WECC|' }));
    await openWildfireView('present', menu);
    expect(fit.mock.calls).toEqual([fitted([[-100, 40], [-100, 40]])]);
  });

  it('no row left by a condition: no fit', async () => {
    load(row(0, EAST));
    state.where = { [BOARD]: [{ field: 'nearest_mi', op: '>=', value: 999 }] } as typeof state.where;
    await openWildfireView('present', true);
    expect(table()).toBe(BOARD);
    expect(rows()).toBe(0);
    expect(fit).not.toHaveBeenCalled();
  });

  it('shapeless rows: skipped', async () => {
    load(row(0, null), row(1, null));
    await openWildfireView('present', true);
    expect(fit).not.toHaveBeenCalled();
    load(row(0, null), row(1, EAST));
    await openWildfireView('present', true);
    expect(fit.mock.calls).toEqual([fitted([[-100, 40], [-100, 40]])]);
  });

  // Catches an earlier open moving the camera after a later one.
  it('second call: overtakes', async () => {
    load(row(0, EAST));
    await Promise.all([openWildfireView('present', true), openWildfireView('present', true)]);
    expect(fit).toHaveBeenCalledTimes(1);
  });

  it.each([['closed', () => closeTable()], ['showing another layer', () => showTable({ layerId: 'mines' })]] as const)(
    'table %s before the data: no fit', async (_what, leave) => {
      load(row(0, EAST));
      delete drawerEl().dataset.layer;
      let left: unknown;
      const seen = new MutationObserver(() => {
        if (left === undefined && table() === BOARD) left = leave() ?? null;
      });
      seen.observe(drawerEl(), { attributes: true, attributeFilter: ['data-layer'] });
      await openWildfireView('present', true);
      await left;
      seen.disconnect();
      expect(left).not.toBeUndefined();
      expect(fit).not.toHaveBeenCalled();
    });

  // Catches an Undo moving the camera.
  it('Undo of a switch: no fit', async () => {
    load(row(0, EAST));
    await openWildfireView('past');
    resetHistory();
    await openWildfireView('present');
    fit.mockClear();
    expect(undo()).toBe(true);
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(fit).not.toHaveBeenCalled();
  });
});

describe('the wildfire views of other builds', () => {
  /** The modules anew; with `ids`, over a registry that holds only those of the draft layers. */
  const fresh = async (ids?: string[]) => {
    vi.resetModules();
    if (ids) {
      const { draftConditionLayers: drafts } = await import('../../src/registry/conditions.js');
      drafts.splice(0, drafts.length, ...drafts.filter(l => ids.includes(l.id)));
    }
    return { open: await import('./wildfire-open.js'), strip: await import('./wildfire-strip.js') };
  };
  afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });

  it('gives a missing layer no button, and a single view none at all', async () => {
    const two = await fresh(['wildfire-board', 'fire-history-lines']);
    const el = document.createElement('div');
    two.strip.paintStrip(el, 'wildfire-board', null);
    expect([...el.querySelectorAll('.td-views button')].map(b => b.textContent)).toEqual(['Past', 'Present']);

    const one = await fresh(['wildfire-board']);
    expect(one.open.wildfireViews().map(v => v.id)).toEqual(['present']);
    const alone = document.createElement('div');
    one.strip.paintStrip(alone, 'wildfire-board', null);
    expect(alone.querySelector('.td-views')).toBeNull();
    expect(alone.querySelector<HTMLElement>('.td-strip-line')!.hidden).toBe(true);
  });

  it('has no view in production, and opening one switches nothing', async () => {
    vi.stubEnv('DEV', false);
    const { open } = await fresh();
    const { state: own } = await import('../state.js');
    own.mapReady = true;
    own.map = state.map;
    own.layerVisibility = { 'wildfire-live': false, 'wildfire-incidents': true };
    expect(open.wildfireViews()).toEqual([]);
    await open.openWildfireView('present');
    expect(own.layerVisibility).toEqual({ 'wildfire-live': false, 'wildfire-incidents': true });
  });
});
