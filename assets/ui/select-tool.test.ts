// @vitest-environment jsdom
// The map selection tool's card: what a dragged shape commits and when it commits nothing, the cap, reads that a newer
// shape, a map move, an applied view, Undo or closing overtakes, the wait for tiles, the Esc order, the layer list,
// leaving the other tools on open, and the highlight of the selected features.
// Deps: ./select-tool.js, ./panel-mirror.js, ./drawer.js, ../highlights.js, ../undo.js, ../query/shape-pick.js, all
//       real; area-pick.js, captureMapDrag, pickableLayers, drawnPieces, basemap.js and terrain.js mocked;
//       test-drawer-env.js.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../basemap.js', () => ({ switchBasemap: vi.fn(), switchProjection: vi.fn(), setBasemapLabels: vi.fn() }));
vi.mock('../terrain.js', () => ({ setTerrain3d: vi.fn(), setBuildings3d: vi.fn(), setHillshade: vi.fn() }));
vi.mock('../query/area-pick.js', () => ({ pickInRings: vi.fn() }));
vi.mock('../map-input.js', async (original) => ({ ...await original<typeof import('../map-input.js')>(), captureMapDrag: vi.fn() }));
vi.mock('../query/dataset-query.js', async (original) => ({ ...await original<typeof import('../query/dataset-query.js')>(), pickableLayers: vi.fn(), drawnPieces: vi.fn() }));

import { toggleSelectTool } from './select-tool.js';
import { commitSelection } from './panel-mirror.js';
import { installDrawerEnv, resetDrawerEnv } from './test-drawer-env.js';
import { captureMapDrag, type MapDragHandlers } from '../map-input.js';
import { pickInRings, type PickResult } from '../query/area-pick.js';
import { drawnPieces, pickableLayers } from '../query/dataset-query.js';
import { setHighlightFeatures, clearHighlights } from '../highlights.js';
import type { FeatureId } from '../feature-id.js';
import { worldRings, type XY } from '../query/shape-pick.js';
import { toolHooks } from '../tool-mode.js';
import { undo, resetHistory } from '../undo.js';
import { state } from '../state.js';
import { emit, on } from '../state-bus.js';
import { layerById } from '../../src/registry/index.js';
import { MAX_SELECTION_IDS } from '../../src/registry/view-validate.js';
import { t } from '../../src/i18n/index.js';

const EIA = 'eia-generators', NERC = 'nerc-regions';
const ids = (n: number, prefix = '') => Array.from({ length: n }, (_, i) => `${prefix}${i}:1`);
const found = (list: string[], failed: string[] = []): PickResult =>
  ({ ids: list.length ? { [EIA]: list } : {}, total: list.length, failed });
const name = (id: string) => t(layerById(id)!.titleKey);

const pick = vi.mocked(pickInRings);
let held: { h: MapDragHandlers; overlay: HTMLElement } | null = null;   // the armed capture
let tilesIn = true;
let writes = 0;
on('url:write', () => { writes++; });

// What the highlight sources hold, cloned as the map's worker takes it.
const sources = Object.fromEntries(['highlight-pts', 'highlight-lines'].map(id => {
  const source = {
    features: [] as GeoJSON.Feature[],
    setData(fc: GeoJSON.FeatureCollection) { source.features = structuredClone(fc).features; },
  };
  return [id, source];
}));
/** The highlighted pieces, each as "type layer feature". */
const lit = () => Object.values(sources).flatMap(s => s.features).map(({ geometry }) => {
  const g = geometry as GeoJSON.Point | GeoJSON.LineString;
  const [layer, n] = (g.type === 'Point' ? g.coordinates : g.coordinates[0]) as number[];
  return `${g.type} ${[EIA, NERC][layer]} ${n}`;
}).sort();
/** Like a tile feature: the geometry is a getter, which a clone drops. */
class TilePiece {
  readonly type = 'Feature';
  readonly properties = {};
  readonly #g: GeoJSON.Geometry;
  constructor(g: GeoJSON.Geometry) { this.#g = g; }
  get geometry() { return this.#g; }
}
/** Each feature drawn as a point and a line. */
const piecesOf = (layerId: string, list: readonly FeatureId[] = []) => ({
  ok: true as const,
  result: list.flatMap(id => {
    const at = [[EIA, NERC].indexOf(layerId), parseInt(String(id), 10)];
    return [
      new TilePiece({ type: 'Point', coordinates: at }),
      new TilePiece({ type: 'LineString', coordinates: [at, [9, 9]] }),
    ] as GeoJSON.Feature[];
  }),
});
const both = (layer: string, n: number) => [`LineString ${layer} ${n}`, `Point ${layer} ${n}`];
const TABLE_ROW: GeoJSON.Feature = { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [0, 77] } };
const TABLE = [`Point ${EIA} 77`];
const select = (list: Record<string, string[]>, mode: 'keep' | 'isolate' = 'keep') => commitSelection({ mode, ids: list });

const listeners = new Map<string, Set<() => void>>();
const fire = (event: string) => [...listeners.get(event) ?? []].forEach(fn => fn());

const card = () => document.querySelector<HTMLElement>('.select-tool');
const status = () => card()!.querySelector('[role=status]')!.textContent!;
const button = (text: string) => [...card()!.querySelectorAll('button')].find(b => b.textContent === text)!;
const pressed = () => [...card()!.querySelectorAll('[aria-pressed=true]')].map(b => b.textContent);
const layers = () => card()!.querySelector('select')!;
const settle = () => new Promise(resolve => setTimeout(resolve));

function drag(from: XY = [100, 100], to: XY = [200, 200]) {
  const { h } = held!;
  h.start(from);
  h.move(to);
  h.end(to);
}
function esc(target: Element = document.body) {
  const e = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  target.dispatchEvent(e);
  return e;
}
/** Makes the next read wait for the returned function. */
function slowPick() {
  let answer!: (r: PickResult) => void;
  pick.mockReturnValueOnce(new Promise(resolve => { answer = resolve; }));
  return answer;
}

beforeAll(() => {
  const env = installDrawerEnv();
  const map: Record<string | symbol, unknown> = {
    ...env.map,
    getCenter: () => ({ lng: -98, lat: 39 }), getBearing: () => 0, getPitch: () => 0,
    unproject: ([x, y]: XY) => ({ lng: x / 10, lat: y / 10 }),
    areTilesLoaded: () => tilesIn,
    getSource: (id: string) => sources[id],
    loaded: () => tilesIn,
    on: (event: string, fn: () => void) => { listeners.set(event, (listeners.get(event) ?? new Set()).add(fn)); },
    off: (event: string, fn: () => void) => { listeners.get(event)?.delete(fn); },
  };
  // Every map call an applied view makes that the test has no use for does nothing.
  state.map = new Proxy(map, { get: (m, k) => m[k] ?? (() => undefined) }) as unknown as typeof state.map;
  state.mapReady = true;
});
afterAll(() => { state.mapReady = false; resetDrawerEnv(); });

beforeEach(() => {
  vi.mocked(captureMapDrag).mockImplementation((h) => {
    const me = { h, overlay: document.createElement('div') };
    document.querySelector('.map-container')!.append(me.overlay);
    held = me;
    return { overlay: me.overlay, release() { me.overlay.remove(); if (held === me) held = null; } };
  });
  vi.mocked(pickableLayers).mockReturnValue([EIA, NERC]);
  pick.mockReset().mockResolvedValue(found(ids(2)));
  vi.mocked(drawnPieces).mockReset().mockImplementation(async (layerId, list) => piecesOf(layerId, list));
  clearHighlights('table');
  tilesIn = true;
  state.sel = null;
  resetHistory();
  writes = 0;
  toggleSelectTool();
});
afterEach(() => {
  if (card()) toggleSelectTool();
  vi.useRealTimers();
});

describe('a shape', () => {
  it('commits what it holds once, hiding nothing', async () => {
    drag();
    await settle();
    expect(state.sel).toEqual({ mode: 'keep', ids: { [EIA]: ids(2) } });
    expect(writes).toBe(1);
    expect(status()).toBe('');
  });

  it('leaves an isolating selection isolating', async () => {
    commitSelection({ mode: 'isolate', ids: { [EIA]: ['9:9'] } });
    drag();
    await settle();
    expect(state.sel).toEqual({ mode: 'isolate', ids: { [EIA]: ids(2) } });
  });

  it('is read where it was drawn, by the chosen rule and layer', async () => {
    card()!.querySelector<HTMLInputElement>('input[value=inside]')!.click();
    layers().value = NERC;
    layers().dispatchEvent(new Event('change'));
    drag([100, 100], [200, 300]);
    await settle();
    const [rings, rule, layerIds] = pick.mock.calls[0];
    const xs = rings[0].map(p => p[0]), ys = rings[0].map(p => p[1]);
    expect([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]).toEqual([10, 10, 20, 30]);
    expect(rule).toBe('inside');
    expect(layerIds).toEqual([NERC]);

    // The choices last for the page visit; the next tests start from the first ones.
    toggleSelectTool();
    toggleSelectTool();
    expect(layers().value).toBe(NERC);
    expect(card()!.querySelector<HTMLInputElement>('input:checked')!.value).toBe('inside');
    card()!.querySelector<HTMLInputElement>('input[value=touching]')!.click();
    layers().value = '';
    layers().dispatchEvent(new Event('change'));
  });

  it('is by default a touching rectangle over all shown layers', async () => {
    expect(pressed()).toEqual(['Rectangle']);
    drag();
    await settle();
    expect(pick.mock.calls[0].slice(1)).toEqual(['touching', [EIA, NERC]]);
  });

  it('follows the finger as a lasso', async () => {
    button('Lasso').click();
    expect(pressed()).toEqual(['Lasso']);
    held!.h.start([0, 0]);
    held!.h.move([100, 0]);
    held!.h.move([100, 100]);
    held!.h.end([0, 50]);
    await settle();
    expect(pick.mock.calls[0][0]).toEqual(worldRings([[0, 0], [10, 0], [10, 10], [0, 5]]));
    button('Rectangle').click();
  });

  it('is outlined while it is drawn, and the outline element outlives a cancelled drag', () => {
    const path = held!.overlay.querySelector('path')!;
    held!.h.start([100, 100]);
    held!.h.move([200, 200]);
    expect(path.getAttribute('d')).toContain('200 200');
    held!.h.cancel();
    expect(path.getAttribute('d')).toBe('');
    expect(held!.overlay.contains(path)).toBe(true);
  });

  it('of 2 px reads nothing', async () => {
    drag([100, 100], [102, 102]);
    await settle();
    expect(pick).not.toHaveBeenCalled();
    expect(held).not.toBeNull();
    expect(status()).toBe('Drag on the map to draw a shape');
  });
});

describe('after a selection', () => {
  it('the next drag is the map\'s, until a shape button is pressed', async () => {
    drag();
    await settle();
    expect(held).toBeNull();
    expect(pressed()).toEqual([]);
    button('Rectangle').click();
    pick.mockResolvedValue(found(['7:7']));
    drag();
    await settle();
    expect(state.sel!.ids).toEqual({ [EIA]: ['7:7'] });
  });
});

describe('no commit', () => {
  const OLD = { mode: 'keep' as const, ids: { [EIA]: ['9:9'] } };
  beforeEach(() => { commitSelection(OLD); writes = 0; });
  const unchanged = () => { expect(state.sel).toEqual(OLD); expect(writes).toBe(0); };

  it('takes a selection at the cap', async () => {
    pick.mockResolvedValue(found(ids(MAX_SELECTION_IDS)));
    drag();
    await settle();
    expect(state.sel!.ids[EIA]).toHaveLength(MAX_SELECTION_IDS);
  });

  it('one feature past the cap: the old selection stays whole, and the shape stays armed', async () => {
    pick.mockResolvedValue(found(ids(MAX_SELECTION_IDS + 1)));
    drag();
    await settle();
    unchanged();
    expect(held).not.toBeNull();
    expect(status()).toContain(`${MAX_SELECTION_IDS + 1} features found`);
    expect(status()).toContain(`up to ${MAX_SELECTION_IDS}`);
  });

  it('nothing found: says so and stays armed', async () => {
    pick.mockResolvedValue(found([]));
    drag();
    await settle();
    unchanged();
    expect(held).not.toBeNull();
    expect(status()).toBe('Nothing found in the shape');
  });

  it('no layer to select from: says what to turn on', async () => {
    vi.mocked(pickableLayers).mockReturnValue([]);
    fire('moveend');
    expect(status()).toBe('Turn on a layer with features to select');
    drag();
    await settle();
    expect(pick).not.toHaveBeenCalled();
    unchanged();
  });
});

it('names a layer that could not be read beside the result', async () => {
  pick.mockResolvedValue(found(ids(2), [NERC]));
  drag();
  await settle();
  expect(state.sel!.ids).toEqual({ [EIA]: ids(2) });
  expect(status()).toContain(`Not read: ${name(NERC)}`);
});

describe('a read overtaken', () => {
  it('by a second shape: only the second commits', async () => {
    const first = slowPick();
    drag();
    await settle();
    const second = slowPick();
    drag([300, 300], [400, 400]);
    first(found(['1:1']));
    await settle();
    expect(state.sel).toBeNull();
    second(found(['2:2']));
    await settle();
    expect(state.sel!.ids).toEqual({ [EIA]: ['2:2'] });
    expect(writes).toBe(1);
  });

  it('by a shape still being drawn: that drag goes on', async () => {
    const first = slowPick();
    drag();
    await settle();
    held!.h.start([300, 300]);
    held!.h.move([400, 400]);
    first(found(['1:1']));
    await settle();
    expect(state.sel).toBeNull();
    held!.h.end([400, 400]);
    await settle();
    expect(state.sel!.ids).toEqual({ [EIA]: ids(2) });
  });

  it.each<[string, () => void]>([
    ['a map move', () => fire('movestart')],
    ['an applied view', () => emit('view:applied')],
    ['a layer switched off', () => emit('layer:visibility', { id: EIA, visible: false })],
    ['Esc', () => { esc(); }],
    ['closing the card', () => toggleSelectTool()],
  ])('by %s commits nothing', async (_, act) => {
    const answer = slowPick();
    drag();
    await settle();
    expect(status()).toBe('Selecting…');
    act();
    if (card()) expect(status()).not.toBe('Selecting…');
    answer(found(ids(2)));
    await settle();
    expect(state.sel).toBeNull();
    expect(writes).toBe(0);
  });

  it('by Undo: the undone selection stays undone', async () => {
    commitSelection({ mode: 'keep', ids: { [EIA]: ['9:9'] } });
    const answer = slowPick();
    drag();
    await settle();
    undo();
    answer(found(ids(2)));
    await settle();
    expect(state.sel).toBeNull();
  });

  it('by the chip\'s clear: the selection stays cleared and the card takes a new shape', async () => {
    commitSelection({ mode: 'keep', ids: { [EIA]: ['9:9'] } });
    const answer = slowPick();
    drag();
    await settle();
    commitSelection(null);
    answer(found(ids(2)));
    await settle();
    expect(state.sel).toBeNull();
    expect(status()).toBe('Drag on the map to draw a shape');
  });
});

describe('tiles still on their way', () => {
  beforeEach(() => { vi.useFakeTimers(); tilesIn = false; });

  it('are waited for before the read', async () => {
    const map = state.map as unknown as Record<string, unknown>;
    let idle!: () => void;
    map.once = (_: string, fn: () => void) => { idle = fn; };
    drag();
    await vi.advanceTimersByTimeAsync(1000);
    expect(pick).not.toHaveBeenCalled();
    tilesIn = true;
    idle();
    await vi.advanceTimersByTimeAsync(0);
    delete map.once;
    expect(state.sel!.ids).toEqual({ [EIA]: ids(2) });
  });

  it('after the wait: reads nothing and asks for the shape again', async () => {
    drag();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(pick).not.toHaveBeenCalled();
    expect(state.sel).toBeNull();
    expect(held).not.toBeNull();
    expect(status()).toBe('The map is still loading. Draw the shape again.');
  });
});

describe('Esc', () => {
  it('cancels the drag, then disarms, then closes the card', async () => {
    const { h } = held!;
    h.start([100, 100]);
    h.move([200, 200]);
    esc();
    h.move([300, 300]);
    h.end([300, 300]);
    await settle();
    expect(pick).not.toHaveBeenCalled();
    expect(held).not.toBeNull();
    esc();
    expect(held).toBeNull();
    expect(card()).not.toBeNull();
    esc();
    expect(card()).toBeNull();
  });

  it.each([
    ['an open menu', '<div role="menu"></div>'],
    ['the selection chip\'s menu', '<div class="sel-menu"></div>'],
    ['an open colour menu', '<div class="color-menu"></div>'],
    ['an open dialog', '<dialog open></dialog>'],
    ['the drawer', '<div class="table-drawer"><button class="from"></button></div>'],
    ['a text field', '<input type="search" class="from">'],
  ])('belongs to %s first', (_, html) => {
    const other = document.createElement('div');
    other.innerHTML = html;
    document.body.append(other);
    const e = esc(other.querySelector('.from') ?? document.body);
    other.remove();
    expect(e.defaultPrevented).toBe(false);
    expect(held).not.toBeNull();
  });

  it.each(['role="menu"', 'class="color-menu"'])('works past a closed menu (%s)', (attribute) => {
    const other = document.createElement('div');
    other.innerHTML = `<div ${attribute}></div>`;
    const menu = other.firstElementChild as HTMLElement;
    menu.hidden = true;
    document.body.append(menu);
    esc();
    menu.remove();
    expect(held).toBeNull();
  });
});

describe('opening and closing', () => {
  // Catches a top-bar button that stays pressed after the card is gone, or unpressed while it is open.
  it.each<[string, () => void]>([
    ['×', () => card()!.querySelector<HTMLElement>('[aria-label="Close"]')!.click()],
    ['Esc', () => { esc(); esc(); }],
    ['another tool', () => toolHooks.deactivateSelect()],
    ['the button again', () => toggleSelectTool()],
  ])('keeps the Select button pressed until %s closes the card', (_, act) => {
    toggleSelectTool();
    const btn = document.body.appendChild(document.createElement('button'));
    btn.id = 'selectBtn';
    toggleSelectTool();
    expect(btn.getAttribute('aria-pressed')).toBe('true');
    act();
    expect(card()).toBeNull();
    expect(btn.getAttribute('aria-pressed')).toBe('false');
    btn.remove();
  });

  it('returns focus to the opener and keeps the selection', async () => {
    toggleSelectTool();
    const from = document.createElement('button');
    document.body.append(from);
    toggleSelectTool(from);
    drag();
    await settle();
    card()!.querySelector<HTMLElement>('[aria-label="Close"]')!.click();
    expect(card()).toBeNull();
    expect(document.activeElement).toBe(from);
    expect(state.sel!.ids).toEqual({ [EIA]: ids(2) });
    from.remove();
  });

  it('three times over leaves one tool: one drag, one commit', async () => {
    const attached = () => [...listeners.values()].reduce((n, set) => n + set.size, 0);
    const once = attached();
    for (let i = 0; i < 3; i++) { toggleSelectTool(); toggleSelectTool(); }
    expect(attached()).toBe(once);
    expect(document.querySelectorAll('.select-tool')).toHaveLength(1);
    drag();
    await settle();
    expect(pick).toHaveBeenCalledTimes(1);
    expect(writes).toBe(1);
  });

  it('another tool closes it through its hook, and the map gets its drags back', () => {
    toolHooks.deactivateSelect();
    expect(card()).toBeNull();
    expect(held).toBeNull();
  });

  it('leaves Measure, edit mode and a route pick', () => {
    toggleSelectTool();
    const before = { ...toolHooks };
    const left: string[] = [];
    Object.assign(toolHooks, {
      deactivateMeasure: () => { left.push('measure'); },
      exitEdit: () => { left.push('edit'); },
      deactivateRoutePick: () => { left.push('route'); },
    });
    state.measure.active = true;
    state.editMode = 'edit';
    state.routePick = true;
    toggleSelectTool();
    Object.assign(toolHooks, before);
    state.measure.active = false;
    state.editMode = 'view';
    state.routePick = false;
    expect(left.sort()).toEqual(['edit', 'measure', 'route']);
  });
});

describe('the layer list', () => {
  const names = () => [...layers().options].map(o => o.text);

  it.each<[string, () => void]>([
    ['a layer switch', () => emit('layer:visibility', { id: NERC, visible: false })],
    ['a map move', () => fire('moveend')],
    ['an applied view', () => emit('view:applied')],
  ])('follows %s', (_, act) => {
    expect(names()).toEqual(['All shown layers', name(EIA), name(NERC)]);
    vi.mocked(pickableLayers).mockReturnValue([EIA]);
    act();
    expect(names()).toEqual(['All shown layers', name(EIA)]);
  });

  it('shows all layers while the chosen one is not drawn, and the choice when it is back', () => {
    layers().value = NERC;
    layers().dispatchEvent(new Event('change'));
    vi.mocked(pickableLayers).mockReturnValue([EIA]);
    fire('moveend');
    expect(layers().value).toBe('');
    vi.mocked(pickableLayers).mockReturnValue([EIA, NERC]);
    fire('moveend');
    expect(layers().value).toBe(NERC);
    layers().value = '';
    layers().dispatchEvent(new Event('change'));
  });
});

describe('the highlight', () => {
  const map = () => state.map as unknown as Record<string, unknown>;
  /** The map is loading until the returned function runs. */
  function busy() {
    const idles: (() => void)[] = [];
    tilesIn = false;
    map().once = (_: string, fn: () => void) => { idles.push(fn); };
    return async () => { tilesIn = true; idles.forEach(fn => fn()); await settle(); };
  }
  /** Makes the next read of a layer's pieces wait for the returned function. */
  function slowPieces() {
    let answer!: () => void;
    vi.mocked(drawnPieces).mockImplementationOnce((layerId, list) =>
      new Promise(resolve => { answer = () => resolve(piecesOf(layerId, list)); }));
    return async () => { answer(); await settle(); };
  }
  const tablePicks = () => setHighlightFeatures([TABLE_ROW], 'table');
  afterEach(() => { delete map().once; });

  // Catches a selection lit in part (one layer, one piece) and tile features handed to the map as they are.
  it('lights all pieces of all selected layers', async () => {
    select({ [EIA]: ['1:1', '2:1'], [NERC]: ['3:1'] });
    await settle();
    expect(lit()).toEqual([...both(EIA, 1), ...both(EIA, 2), ...both(NERC, 3)].sort());
  });

  // Catches a card that opens dark over a selection, or leaves the table's row lit instead.
  it('is taken on opening', async () => {
    toggleSelectTool();
    select({ [EIA]: ['1:1'] });
    tablePicks();
    toggleSelectTool();
    await settle();
    expect(lit()).toEqual(both(EIA, 1));
  });

  // Catches lines left at the old zoom's precision, and a read taken before the tiles are in.
  it('is drawn anew after a map move, once the map is idle', async () => {
    select({ [EIA]: ['1:1'] });
    await settle();
    vi.mocked(drawnPieces).mockImplementation(async (layerId) => piecesOf(layerId, ['5:1']));
    const idle = busy();
    fire('moveend');
    await settle();
    expect(lit()).toEqual(both(EIA, 1));
    await idle();
    expect(lit()).toEqual(both(EIA, 5));
  });

  // Catches a highlight that outlives the card or the selection.
  it.each<[string, () => void]>([
    ['closing the card', () => toggleSelectTool()],
    ['clearing the selection', () => { commitSelection(null); }],
  ])('goes with %s, also with a read under way', async (_, act) => {
    select({ [EIA]: ['1:1'] });
    await settle();
    expect(lit()).toEqual(both(EIA, 1));
    const answer = slowPieces();
    select({ [EIA]: ['2:1'] });
    act();
    await settle();
    expect(lit()).toEqual([]);
    await answer();
    expect(lit()).toEqual([]);
  });

  // Catches an older read that paints over the newer selection.
  it('drops a read that a newer selection overtook', async () => {
    const first = slowPieces();
    select({ [EIA]: ['1:1'] });
    select({ [EIA]: ['2:1'] });
    await settle();
    await first();
    expect(lit()).toEqual(both(EIA, 2));
  });

  // Catches a move or a closing card that removes or replaces the table row's highlight.
  it('leaves the table\'s highlight through a map move and the card\'s closing', async () => {
    select({ [EIA]: ['1:1'] });
    await settle();
    tablePicks();
    fire('moveend');
    await settle();
    expect(lit()).toEqual(TABLE);
    toggleSelectTool();
    expect(lit()).toEqual(TABLE);
  });

  // Catches an owner check made before the wait, which a row picked meanwhile passes.
  it('leaves a row picked while the map loads', async () => {
    select({ [EIA]: ['1:1'] });
    await settle();
    const idle = busy();
    fire('moveend');
    tablePicks();
    await idle();
    expect(lit()).toEqual(TABLE);
  });

  it('leaves a row picked while the pieces are read after a move', async () => {
    select({ [EIA]: ['1:1'] });
    await settle();
    const answer = slowPieces();
    fire('moveend');
    await settle();
    tablePicks();
    await answer();
    expect(lit()).toEqual(TABLE);
  });

  it('leaves a row picked while the pieces of new ids are read', async () => {
    const answer = slowPieces();
    select({ [EIA]: ['1:1'] });
    tablePicks();
    await answer();
    expect(lit()).toEqual(TABLE);
  });

  // Catches a full read of every selected layer for each of the changes made while tiles load.
  it('is read once for several changes of the view', async () => {
    select({ [EIA]: ['1:1'] });
    await settle();
    vi.mocked(drawnPieces).mockClear();
    const idle = busy();
    for (let i = 0; i < 3; i++) emit('url:write');
    fire('moveend');
    await idle();
    expect(drawnPieces).toHaveBeenCalledTimes(1);
  });

  // Catches a move that cancels the first painting of new ids while the table holds the highlight.
  it('takes over for new ids also when the map moves during the read', async () => {
    tablePicks();
    const answer = slowPieces();
    select({ [EIA]: ['1:1'] });
    fire('moveend');
    await settle();
    await answer();
    expect(lit()).toEqual(both(EIA, 1));
  });

  // Catches rings left on features that a legend chip has just hidden.
  it('follows a filter that leaves the selection as it was', async () => {
    select({ [EIA]: ['1:1', '2:1'] });
    await settle();
    vi.mocked(drawnPieces).mockImplementation(async (layerId) => piecesOf(layerId, ['2:1']));
    const idle = busy();
    emit('url:write');
    await idle();
    expect(lit()).toEqual(both(EIA, 2));
  });

  // Catches a card opened on a shared link whose selection stays dark once the tiles are in.
  it.each<[string, () => void]>([
    ['', () => {}],
    [', over a lit table row', tablePicks],
  ])('is completed once the map has loaded, when the card opened before%s', async (_, before) => {
    toggleSelectTool();
    select({ [EIA]: ['1:1'] });
    before();
    const idle = busy();
    vi.mocked(drawnPieces).mockResolvedValueOnce({ ok: false, reason: 'the layer has not loaded' });
    toggleSelectTool();
    await settle();
    expect(lit()).toEqual([]);
    await idle();
    expect(lit()).toEqual(both(EIA, 1));
  });

  // Catches "Show only these" or a filter taking the highlight back from the table.
  it('is not drawn anew by a change of mode', async () => {
    select({ [EIA]: ['1:1'] });
    await settle();
    tablePicks();
    select({ [EIA]: ['1:1'] }, 'isolate');
    await settle();
    expect(lit()).toEqual(TABLE);
  });

  // Catches one unreadable layer leaving the whole selection dark.
  it.each<[string, () => ReturnType<typeof drawnPieces>]>([
    ['refuses', async () => ({ ok: false, reason: 'not read' })],
    ['fails', () => Promise.reject(new Error('no chunk'))],
  ])('lights the other layers when one %s', async (_, unread) => {
    vi.mocked(drawnPieces).mockImplementation(async (layerId, list) =>
      layerId === NERC ? unread() : piecesOf(layerId, list));
    select({ [NERC]: ['3:1'], [EIA]: ['1:1'] });
    await settle();
    expect(lit()).toEqual(both(EIA, 1));
  });

  // Catches yellow shapes left over a layer that is switched off.
  it('goes from a layer that is switched off', async () => {
    select({ [EIA]: ['1:1'] });
    await settle();
    vi.mocked(drawnPieces).mockResolvedValue({ ok: true, result: [] });
    emit('layer:visibility', { id: EIA, visible: false });
    await settle();
    expect(lit()).toEqual([]);
  });
});
