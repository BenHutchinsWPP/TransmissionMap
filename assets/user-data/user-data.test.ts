// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { MapGeoJSONFeature } from 'maplibre-gl';
import { state } from '../state.js';
import { buildPopupHtml } from '../popup-format.js';
import {
  saveUserData, loadUserData, restoreDrawnFeatures, addImportedLayer, renderMyDataTab, startInlineEdit,
  copyFeatureToMyData, addCopiedFeatures, toggleUserLayerVisibility, selectUserFeature,
  removeUserFeature, rowHighlightKey,
} from './user-data.js';
import { initDraw, applyColorPick } from './user-data-draw.js';
import { handleFileOpen } from './user-data-import.js';
import { wireMyData } from '../ui/ui-mydata.js';

const initDrawMock = vi.fn();
vi.mock('./draw-chunk.js', () => ({
  initDraw: () => initDrawMock(),
}));

// In-memory stand-in for MapboxDraw: API calls mutate the store and fire no events.
const { FakeDraw } = vi.hoisted(() => {
  class FakeDraw {
    static instances = 0;
    static modes = {};
    store = new Map<string, GeoJSON.Feature>();
    constructor(public options?: { defaultMode?: string }) { FakeDraw.instances++; }
    add(g: GeoJSON.Feature | GeoJSON.FeatureCollection) {
      const feats = g.type === 'FeatureCollection' ? g.features : [g];
      // Like MapboxDraw, adds features in order and throws on a feature without geometry or with a mixed one.
      return feats.map(f => {
        if (!f.geometry || f.geometry.type === 'GeometryCollection') throw new Error('Invalid GeoJSON');
        const id = String(f.id ?? `auto${this.store.size}`);
        this.store.set(id, structuredClone({ ...f, id }));
        return id;
      });
    }
    get(id: string) { return this.store.get(id); }
    getAll(): GeoJSON.FeatureCollection {
      return { type: 'FeatureCollection', features: [...this.store.values()].map(f => structuredClone(f)) };
    }
    set(fc: GeoJSON.FeatureCollection) { this.store.clear(); this.add(fc); }
    delete(id: string) { this.store.delete(id); return this; }
    setFeatureProperty(id: string, k: string, v: unknown) {
      const f = this.store.get(id)!;   // an unknown id throws, as in MapboxDraw
      f.properties = { ...f.properties, [k]: v };
      return this;
    }
    changeMode() { return this; }
    mode = 'simple_select';
    selected: (string | number)[] = [];
    getMode() { return this.mode; }
    getSelectedIds() { return this.selected; }
    trash() { return this; }
  }
  return { FakeDraw };
});
vi.mock('@mapbox/mapbox-gl-draw', () => ({ default: FakeDraw }));

const STORAGE_KEY = 'tm-user-data';

// jsdom (as configured here, without a real http origin) doesn't provide a
// working localStorage — stub a minimal in-memory version for these tests.
function makeLocalStorageStub() {
  const store = new Map<string, string>();
  return {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => { store.set(k, v); },
    removeItem: (k: string) => { store.delete(k); },
    clear: () => { store.clear(); },
  };
}
Object.defineProperty(globalThis, 'localStorage', { value: makeLocalStorageStub(), configurable: true });

function makeFeature(id: string, props: Record<string, unknown> = {}): GeoJSON.Feature {
  return { type: 'Feature', id, geometry: { type: 'Point', coordinates: [-100, 40] }, properties: props };
}
const fcOf = (...ids: string[]): GeoJSON.FeatureCollection =>
  ({ type: 'FeatureCollection', features: ids.map(id => makeFeature(id)) });

function makeStubMap() {
  return {
    addControl: vi.fn(), on: vi.fn(), once: vi.fn(), loaded: () => true,
    addSource: vi.fn(), addLayer: vi.fn(), getSource: () => undefined, getLayer: () => undefined,
    setLayoutProperty: vi.fn(), fitBounds: vi.fn(),
    queryRenderedFeatures: vi.fn((): unknown[] => [{ id: 'hit' }]),
  };
}

const stored = () => JSON.parse(localStorage.getItem(STORAGE_KEY)!);
const flush = () => new Promise(resolve => setTimeout(resolve, 20));

wireMyData();

beforeEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  initDrawMock.mockClear();
  document.body.innerHTML = '<div id="myDataBody"></div>';
  state.userLayers = [];
  state.userLayerCounter = 0;
  state.draw = null;
  state.map = null;
  state.editMode = 'edit';
  state.userHighlightKey = null;
  FakeDraw.instances = 0;
  loadUserData(); // empty storage: resets the module's drawn-feature cache
});

describe('drawn-feature persistence', () => {
  it('saveUserData with state.draw present serializes drawn features', () => {
    const fc: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [makeFeature('a')] };
    state.draw = { getAll: () => fc } as unknown as typeof state.draw;
    saveUserData();
    const payload = stored();
    expect(payload.drawnFeatures.features).toHaveLength(1);
    expect(payload.drawnFeatures.features[0].id).toBe('a');
  });

  it('saveUserData with state.draw null preserves previously loaded drawn features instead of wiping them', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ userLayers: [], drawnFeatures: fcOf('a', 'b') }));

    loadUserData(); // state.draw is null here — must cache, not restore-to-map
    expect(state.draw).toBeNull();

    saveUserData();

    const payload = stored();
    expect(payload.drawnFeatures.features.map((f: GeoJSON.Feature) => f.id)).toEqual(['a', 'b']);
  });

  it('restoreDrawnFeatures replays cached features into state.draw once it becomes available', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ userLayers: [], drawnFeatures: fcOf('a') }));
    loadUserData();

    const added: unknown[] = [];
    state.draw = {
      add: (data: unknown) => added.push(data),
      getAll: () => ({ type: 'FeatureCollection', features: [] }),
    } as unknown as typeof state.draw;

    restoreDrawnFeatures();
    expect(added).toHaveLength(1);
    expect((added[0] as GeoJSON.Feature).id).toBe('a');
  });

  it('loadUserData triggers draw-chunk loading if drawn features exist and map is present', async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ userLayers: [], drawnFeatures: fcOf('a') }));
    state.map = {} as unknown as typeof state.map;

    loadUserData();
    await flush();
    expect(initDrawMock).toHaveBeenCalledTimes(1);
  });
});

describe('restore path', () => {
  const payload = () => JSON.stringify({
    userLayers: [
      { filename: 'one.geojson', geojson: fcOf('l1'), color: '#ff0000', visible: true },
      { filename: 'two.geojson', geojson: fcOf('l2'), color: '#00ff00', visible: false },
    ],
    drawnFeatures: fcOf('a', 'b'),
  });

  it('loadUserData with stored layers and drawn features makes no localStorage writes', () => {
    localStorage.setItem(STORAGE_KEY, payload());
    state.map = makeStubMap() as unknown as typeof state.map;
    const setItem = vi.spyOn(localStorage, 'setItem');

    loadUserData();

    expect(setItem).not.toHaveBeenCalled();
    expect(state.userLayers.map(l => [l.filename, l.visible])).toEqual([['one.geojson', true], ['two.geojson', false]]);
  });

  it('drawn features survive load, then initDraw, then a save', async () => {
    localStorage.setItem(STORAGE_KEY, payload());
    state.map = makeStubMap() as unknown as typeof state.map;

    loadUserData();
    initDraw();
    addImportedLayer('three.geojson', fcOf('l3'));

    const saved = stored();
    expect(saved.drawnFeatures.features.map((f: GeoJSON.Feature) => f.id)).toEqual(['a', 'b']);
    expect(saved.userLayers.map((l: { filename: string }) => l.filename))
      .toEqual(['one.geojson', 'two.geojson', 'three.geojson']);
  });

  it('a malformed stored layer is skipped and the rest load', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      userLayers: [{ filename: 'bad' }, { filename: 'good.geojson', geojson: fcOf('g') }],
      drawnFeatures: fcOf(),
    }));
    loadUserData();
    expect(state.userLayers.map(l => l.filename)).toEqual(['good.geojson']);
  });
});

// Hold-back and flush before the first load are covered by user-data-store.test.ts.
describe('loading when draw is already up', () => {
  it('joins the stored drawings to the ones on the map and skips a malformed one', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    state.map = makeStubMap() as unknown as typeof state.map;
    initDraw();
    state.draw!.add(makeFeature('pin'));
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      userLayers: [],
      drawnFeatures: { type: 'FeatureCollection', features: [
        { type: 'Feature', geometry: null, properties: {} }, makeFeature('a'),
      ] },
    }));

    expect(() => loadUserData()).not.toThrow();
    expect(state.draw!.getAll().features.map(f => f.id).sort()).toEqual(['a', 'pin']);
  });
});

describe('initDraw', () => {
  it('called twice creates one draw control', () => {
    const map = makeStubMap();
    state.map = map as unknown as typeof state.map;
    initDraw();
    initDraw();
    expect(FakeDraw.instances).toBe(1);
    expect(map.addControl).toHaveBeenCalledTimes(1);
  });

  it('answers Draw-only hit-tests empty in view mode, and passes every other query through', () => {
    const map = makeStubMap();
    const query = map.queryRenderedFeatures;
    state.map = map as unknown as typeof state.map;
    initDraw();
    const qrf = (layers: string[]) => state.map!.queryRenderedFeatures([0, 0], { layers });
    const drawOnly = ['gl-draw-point-static.cold', 'gl-draw-point-static.hot'];
    state.editMode = 'view';
    expect(qrf(drawOnly)).toEqual([]);
    expect(query).not.toHaveBeenCalled();
    expect(qrf(['osm-substations', ...drawOnly])).toHaveLength(1);
    expect(qrf([])).toHaveLength(1);
    expect(state.map!.queryRenderedFeatures({ layers: drawOnly })).toHaveLength(1);
    state.editMode = 'edit';
    expect(qrf(drawOnly)).toHaveLength(1);
  });
});

describe('a malformed stored drawing', () => {
  it('is skipped on restore, and drawing still saves', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      userLayers: [],
      drawnFeatures: { type: 'FeatureCollection', features: [
        makeFeature('a'), { type: 'Feature', geometry: null, properties: {} },
      ] },
    }));
    loadUserData();
    const map = makeStubMap();
    state.map = map as unknown as typeof state.map;

    initDraw();

    const handler = (type: string) => map.on.mock.calls.find(c => c[0] === type)?.[1];
    expect(handler('draw.create')).toBeTypeOf('function');
    expect(handler('draw.update')).toBeTypeOf('function');
    expect(handler('draw.delete')).toBeTypeOf('function');
    expect(state.draw!.getAll().features.map(f => f.id)).toEqual(['a']);

    state.draw!.add(makeFeature('new'));
    handler('draw.create')({ features: [{ id: 'new' }] });
    expect(stored().drawnFeatures.features.map((f: GeoJSON.Feature) => f.id)).toEqual(['a', 'new']);
  });
});

describe('edits made through the draw API persist', () => {
  function withDrawn(...feats: GeoJSON.Feature[]) {
    const draw = new FakeDraw();
    draw.add({ type: 'FeatureCollection', features: feats });
    state.draw = draw as unknown as typeof state.draw;
    renderMyDataTab();
    return draw;
  }
  const storedDrawn = () => stored().drawnFeatures.features as GeoJSON.Feature[];

  it('renaming a drawn feature', () => {
    withDrawn(makeFeature('a', { name: 'old' }));
    const span = document.querySelector<HTMLElement>('.my-feature-name[data-edit="drawn"]')!;
    startInlineEdit(span);
    const input = span.querySelector('input')!;
    input.value = 'new name';
    input.dispatchEvent(new Event('blur'));
    expect(storedDrawn()[0].properties?.name).toBe('new name');
  });

  it('renaming a file feature', () => {
    addImportedLayer('f.geojson', fcOf('x'));
    state.userLayers[0].expanded = true;
    renderMyDataTab();
    const span = document.querySelector<HTMLElement>('.my-feature-name[data-edit="file-feature"]')!;
    startInlineEdit(span);
    const input = span.querySelector('input')!;
    input.value = 'renamed';
    input.dispatchEvent(new Event('blur'));
    expect(stored().userLayers[0].geojson.features[0].properties.name).toBe('renamed');
  });

  it('× on a drawn row', () => {
    withDrawn(makeFeature('a'), makeFeature('b'));
    saveUserData();
    document.querySelector<HTMLElement>('[data-action="delete-drawn"][data-feature-id="a"]')!.click();
    expect(storedDrawn().map(f => f.id)).toEqual(['b']);
  });

  it('a colour change', () => {
    withDrawn(makeFeature('a'));
    const picker = document.querySelector<HTMLElement>('.color-picker[data-feature-id="a"]')!;
    applyColorPick(picker, '#123456');
    expect(storedDrawn()[0].properties?.color).toBe('#123456');
  });

  it('a colour change leaves the open picker in place (no re-render)', () => {
    withDrawn(makeFeature('a'));
    const picker = document.querySelector<HTMLElement>('.color-picker[data-feature-id="a"]')!;
    applyColorPick(picker, '#123456');
    applyColorPick(picker, '#654321');
    expect(document.querySelector('.color-picker[data-feature-id="a"]')).toBe(picker);
    expect(document.getElementById('myDataBody')!.contains(picker)).toBe(true);
    expect(storedDrawn()[0].properties?.color).toBe('#654321');
  });

  it('importing a TransmissionMap drawings file', async () => {
    withDrawn();
    const body = JSON.stringify({ ...fcOf('d1', 'd2'), _tmSource: 'TransmissionMap' });
    handleFileOpen(new File([body], 'drawings.geojson'));
    await flush();
    expect(storedDrawn().map(f => f.id)).toEqual(['d1', 'd2']);
  });
});

describe('opening a saved My Data file', () => {
  const point = (props: Record<string, unknown>, id?: string | number): GeoJSON.Feature =>
    ({ type: 'Feature', ...(id != null && { id }), geometry: { type: 'Point', coordinates: [-100, 40] }, properties: props });
  const mixed = (props: Record<string, unknown>, id?: string): GeoJSON.Feature =>
    ({ ...point(props, id), geometry: { type: 'GeometryCollection', geometries: [{ type: 'Point', coordinates: [-90, 30] }] } });
  async function open(...features: GeoJSON.Feature[]) {
    const body = JSON.stringify({ type: 'FeatureCollection', _tmSource: 'TransmissionMap', features });
    handleFileOpen({ name: 'my-data.geojson', text: () => Promise.resolve(body) } as unknown as File);
    await flush();
  }

  beforeEach(() => { state.draw = new FakeDraw() as unknown as typeof state.draw; });

  it('keeps every feature: repeated ids become drawings of their own, mixed geometry a loaded file', async () => {
    await open(point({ name: 'A' }, 1), mixed({ name: 'M' }), point({ name: 'B', __uid: '1' }, '1'), point({ name: 'Z' }, 'z'));
    const { drawnFeatures, userLayers } = stored();
    expect(drawnFeatures.features.map((f: GeoJSON.Feature) => f.properties!.name)).toEqual(['A', 'B', 'Z']);
    expect(userLayers).toHaveLength(1);
    expect(userLayers[0].filename).toBe('my-data.geojson');
    expect(userLayers[0].geojson.features.map((f: GeoJSON.Feature) => f.properties!.name)).toEqual(['M']);
  });

  it('opened twice, leaves each drawing once', async () => {
    const file = [point({}, 'd1'), point({ __uid: 'd2' })];
    await open(...file);
    await open(...file);
    expect(stored().drawnFeatures.features.map((f: GeoJSON.Feature) => f.id)).toEqual(['d1', 'd2']);
  });

  it('highlights only the row picked when files and a drawing share an id', async () => {
    for (const name of ['a.geojson', 'b.geojson']) {
      addImportedLayer(name, { type: 'FeatureCollection', features: [point({ __uid: 'u1' })] });
    }
    for (const l of state.userLayers) l.expanded = true;
    await open(point({ __uid: 'u1' }));
    const rows = () => [...document.querySelectorAll<HTMLElement>('.my-feature-name[data-edit]')];
    const active = () => rows().map(r => !!r.closest('.my-feature-row--active'));
    expect(rows()).toHaveLength(3);
    for (const i of [0, 1, 2]) {
      selectUserFeature(rows()[i]);
      renderMyDataTab();
      expect(active()).toEqual([0, 1, 2].map(n => n === i));
    }
    expect(new Set(rows().map(rowHighlightKey)).size).toBe(3);
  });

  it('gives two mixed-geometry features with one id different uids', async () => {
    await open(mixed({ __uid: 'm' }, 'm'), mixed({ __uid: 'm' }, 'm'));
    const uids = stored().userLayers[0].geojson.features.map((f: GeoJSON.Feature) => f.properties!.__uid);
    expect(uids).toHaveLength(2);
    expect(new Set(uids).size).toBe(2);
  });
});

describe('another tab saves', () => {
  type Stored = { userLayers: { filename: string; visible: boolean; color?: string; geojson: GeoJSON.FeatureCollection }[]; drawnFeatures: GeoJSON.FeatureCollection };
  const event = () => window.dispatchEvent(new StorageEvent('storage', { key: STORAGE_KEY }));
  const write = (edit: (p: Stored) => void) => {
    const p = stored() as Stored;
    edit(p);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(p));
  };
  const otherTab = (edit: (p: Stored) => void) => { write(edit); event(); };
  const theirs = (filename: string, ...ids: string[]) => ({ filename, geojson: fcOf(...ids), color: '#112233', visible: true });
  const shown = () => state.userLayers.map(l => l.filename);
  const listed = () => [...document.querySelectorAll('.my-file-name')].map(e => e.textContent);
  const drawnNames = () => Object.fromEntries(state.draw!.getAll().features.map(f => [f.id, f.properties?.name]));
  const names = () => (stored() as Stored).userLayers.map(l => [l.filename, l.visible]);
  function withDraw(...feats: GeoJSON.Feature[]) {
    const draw = new FakeDraw();
    draw.add({ type: 'FeatureCollection', features: feats });
    state.draw = draw as unknown as typeof state.draw;
    saveUserData();
    renderMyDataTab();
    return draw;
  }
  function rename(selector: string, value: string) {
    const span = document.querySelector<HTMLElement>(selector)!;
    startInlineEdit(span);
    const input = span.querySelector('input')!;
    input.value = value;
    return input;
  }

  it('2: its new layer is kept by an edit made here', () => {
    addImportedLayer('b.geojson', fcOf('b'));
    otherTab(p => p.userLayers.push(theirs('a.kml', 'a')));
    toggleUserLayerVisibility(state.userLayers[0].id, false);
    expect(names()).toEqual([['b.geojson', false], ['a.kml', true]]);
    expect(state.userLayers[1].color).toBe('#112233');
  });

  it('3: a layer it deleted leaves the map here, with no save and no zoom', () => {
    const map = makeStubMap();
    const on = new Set<string>();
    Object.assign(map, {
      addSource: (id: string) => on.add(id), addLayer: (l: { id: string }) => on.add(l.id),
      getSource: (id: string) => on.has(id) || undefined, getLayer: (id: string) => on.has(id) || undefined,
      removeSource: (id: string) => on.delete(id), removeLayer: (id: string) => on.delete(id),
    });
    addImportedLayer('b.geojson', fcOf('b'));
    addImportedLayer('c.geojson', fcOf('c'));
    state.map = map as unknown as typeof state.map;
    write(p => { p.userLayers = [theirs('a.kml', 'a')]; });
    const setItem = vi.spyOn(localStorage, 'setItem');
    event();
    expect(setItem).not.toHaveBeenCalled();
    expect(shown()).toEqual(['a.kml']);
    expect([...on]).toHaveLength(6);
    write(p => { p.userLayers = []; });
    setItem.mockClear();
    event();
    expect(shown()).toEqual([]);
    expect([...on]).toEqual([]);
    expect(setItem).not.toHaveBeenCalled();
    expect(map.fitBounds).not.toHaveBeenCalled();
  });

  it('4: drawings are taken over one by one, and unsaved ones here stay', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const draw = withDraw(makeFeature('a'), makeFeature('b'), makeFeature('c'));
    draw.add({ ...makeFeature('c'), geometry: { type: 'Point', coordinates: [1, 2] } });
    draw.add(makeFeature('mine', { name: 'mine' }));
    const refused = { ...makeFeature('bad'), geometry: null as unknown as GeoJSON.Point };   // Draw throws on it
    otherTab(p => { p.drawnFeatures = { type: 'FeatureCollection', features: [makeFeature('b', { name: 'B2' }), refused, makeFeature('d', { name: 'D' })] }; });
    expect(drawnNames()).toEqual({ b: 'B2', c: undefined, mine: 'mine', d: 'D' });
    expect((draw.get('c')!.geometry as GeoJSON.Point).coordinates).toEqual([1, 2]);
  });

  it('5: a payload it cannot read leaves the layer and the drawing', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    withDraw(makeFeature('d1'));
    addImportedLayer('b.geojson', fcOf('b'));
    const good = localStorage.getItem(STORAGE_KEY)!;
    for (const bad of ['{bad', null, '{}', JSON.stringify({ userLayers: [{ filename: 'x' }], drawnFeatures: 7 })]) {
      if (bad === null) localStorage.removeItem(STORAGE_KEY); else localStorage.setItem(STORAGE_KEY, bad);
      event();
      expect(shown()).toEqual(['b.geojson']);
      expect(Object.keys(drawnNames())).toEqual(['d1']);
    }
    saveUserData();
    expect(localStorage.getItem(STORAGE_KEY)).toBe(good);
  });

  it('6: a layer that could not be saved stays, after the stored ones', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(window, 'alert').mockImplementation(() => {});
    saveUserData();
    vi.spyOn(localStorage, 'setItem').mockImplementationOnce(() => { throw new Error('QuotaExceededError'); });
    addImportedLayer('mine.geojson', fcOf('m'));
    otherTab(p => p.userLayers.push(theirs('a.kml', 'a')));
    expect(shown()).toEqual(['a.kml', 'mine.geojson']);
    saveUserData();
    otherTab(p => p.userLayers.pop());   // now it has been stored, a deletion counts
    expect(shown()).toEqual(['a.kml']);

    // Not saved here, but stored by the other tab too: its deletion counts as well.
    vi.spyOn(localStorage, 'setItem').mockImplementationOnce(() => { throw new Error('QuotaExceededError'); });
    addImportedLayer('two.geojson', fcOf('t'));
    const { color } = state.userLayers[1];
    otherTab(p => p.userLayers.push({ ...theirs('two.geojson', 't'), color }));
    expect(shown()).toEqual(['a.kml', 'two.geojson']);
    otherTab(p => p.userLayers.pop());
    expect(shown()).toEqual(['a.kml']);
  });

  it('6b: an edit refused by full storage stays beside the stored file', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(window, 'alert').mockImplementation(() => {});
    const NAME = '.my-feature-row .my-feature-name';
    const shownNames = () => state.userLayers.map(l => [l.filename, l.geojson.features[0].properties!.name]);
    addImportedLayer('a.geojson', { type: 'FeatureCollection', features: [makeFeature('a', { name: 'old' })] });
    addImportedLayer('b.geojson', fcOf('b'));
    state.userLayers[0].expanded = true;
    renderMyDataTab();
    vi.spyOn(localStorage, 'setItem').mockImplementationOnce(() => { throw new Error('QuotaExceededError'); });
    rename(NAME, 'new').dispatchEvent(new FocusEvent('blur'));
    expect(shownNames()[0]).toEqual(['a.geojson', 'new']);

    // The stored a.geojson, the added layer, then this tab's edit. b.geojson, unedited, goes when the other tab deletes it.
    otherTab(p => { p.userLayers[1] = theirs('c.kml', 'c'); });
    expect(shownNames()).toEqual([['a.geojson', 'old'], ['c.kml', undefined], ['a.geojson', 'new']]);
    // The edit is still not stored: it stays through the next change too, and a deletion of the stored one counts.
    otherTab(p => { p.userLayers.shift(); });
    expect(shownNames()).toEqual([['c.kml', undefined], ['a.geojson', 'new']]);
    // Once saved, it is a stored layer like the others.
    saveUserData();
    otherTab(p => { p.userLayers.pop(); });
    expect(shownNames()).toEqual([['c.kml', undefined]]);
  });

  it('6c: a save that fails after an unsaved edit was kept says so again', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const alerted = vi.spyOn(window, 'alert').mockImplementation(() => {});
    addImportedLayer('a.geojson', fcOf('a'));
    vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('QuotaExceededError'); });
    state.userLayers[0].geojson.features[0].properties!.name = 'mine';
    saveUserData();
    alerted.mockClear();
    saveUserData();
    expect(alerted).not.toHaveBeenCalled();

    vi.mocked(localStorage.setItem).mockRestore();
    otherTab(p => { p.userLayers.push(theirs('c.kml', 'c')); });
    expect(shown()).toHaveLength(3);
    vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('QuotaExceededError'); });
    saveUserData();
    saveUserData();
    expect(alerted).toHaveBeenCalledTimes(1);
  });

  it('6d: a file changed in the other tab is listed once when no save failed', () => {
    addImportedLayer('a.geojson', fcOf('a'));
    otherTab(p => { p.userLayers[0].geojson.features[0].properties!.name = 'theirs'; });
    expect(state.userLayers.map(l => l.geojson.features[0].properties!.name)).toEqual(['theirs']);
  });

  describe('7: while a field is open in the list', () => {
    beforeEach(() => {
      withDraw(makeFeature('d1'));
      addImportedLayer('b.geojson', fcOf('b'));
      state.userLayers[0].expanded = true;
      renderMyDataTab();
    });
    const add = () => otherTab(p => p.userLayers.push(theirs('a.kml', 'a')));

    it('a rename keeps its field, and ends in a save of both', () => {
      const input = rename('[data-edit="file-feature"]', 'new name');
      add();
      expect(document.querySelector('.my-feature-name-edit')).toBe(input);
      expect(shown()).toEqual(['b.geojson', 'a.kml']);
      input.dispatchEvent(new Event('blur'));
      expect((stored() as Stored).userLayers[0].geojson.features[0].properties?.name).toBe('new name');
      expect(names()).toEqual([['b.geojson', true], ['a.kml', true]]);
      expect(listed()).toEqual(['b.geojson', 'a.kml']);
    });

    it('a rename ended with Escape renders the list', async () => {
      const input = rename('[data-edit="file-feature"]', 'x');
      add();
      await flush();
      expect(document.querySelector('.my-feature-name-edit')).toBe(input);
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      await flush();
      expect(listed()).toEqual(['b.geojson', 'a.kml']);
    });

    it('a colour menu that closes renders the list', async () => {
      const menu = document.querySelector<HTMLElement>('#myDataBody .color-menu')!;
      menu.hidden = false;
      add();
      await flush();
      expect(document.contains(menu)).toBe(true);
      expect(listed()).toEqual(['b.geojson']);
      menu.hidden = true;
      await flush();
      expect(listed()).toEqual(['b.geojson', 'a.kml']);
    });
  });

  it('8: an untouched layer keeps its object, id and expanded state', () => {
    addImportedLayer('b.geojson', fcOf('b'));
    const layer = state.userLayers[0];
    layer.expanded = true;
    otherTab(p => { p.userLayers.push(theirs('a.kml', 'a')); p.userLayers[0].visible = false; });
    expect(state.userLayers[0]).toBe(layer);
    expect(layer).toMatchObject({ id: 'user-0', expanded: true, visible: false });
  });

  it('8b: a stored layer without colour and __uid is the same layer, listed once', () => {
    const bare = { filename: 'old.geojson', geojson: { type: 'FeatureCollection', features: [{ ...makeFeature('x'), id: undefined }] } };
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ userLayers: [bare], drawnFeatures: fcOf() }));
    loadUserData();
    const layer = state.userLayers[0];
    otherTab(p => p.userLayers.push(theirs('a.kml', 'a')));
    expect(shown()).toEqual(['old.geojson', 'a.kml']);
    expect(state.userLayers[0]).toBe(layer);
  });

  it('9: a name or colour for a drawing it deleted is dropped', () => {
    const draw = withDraw(makeFeature('a'), makeFeature('b'));
    const input = rename('[data-edit="drawn"][data-feature-id="a"]', 'late');
    otherTab(p => { p.drawnFeatures = fcOf('b'); });
    expect(document.querySelector('.my-feature-name-edit')).toBe(input);
    input.dispatchEvent(new Event('blur'));
    expect(document.querySelector('.my-feature-name-edit')).toBeNull();
    expect(document.querySelector('[data-feature-id="a"]')).toBeNull();

    const picker = document.querySelector<HTMLElement>('.color-picker[data-feature-id="b"]')!;
    otherTab(p => { p.drawnFeatures = fcOf(); });
    expect(() => applyColorPick(picker, '#123456')).not.toThrow();
    expect(draw.getAll().features).toEqual([]);
  });

  it('10: a missed event is made up for on return to the page', () => {
    addImportedLayer('b.geojson', fcOf('b'));
    write(p => p.userLayers.push(theirs('a.kml', 'a')));
    const visibility = (v: string) => Object.defineProperty(document, 'visibilityState', { value: v, configurable: true });
    try {
      visibility('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
      expect(listed()).toEqual(['b.geojson']);
      visibility('visible');
      document.dispatchEvent(new Event('visibilitychange'));
      expect(listed()).toEqual(['b.geojson', 'a.kml']);
      write(p => p.userLayers.push(theirs('c.kml', 'c')));
      window.dispatchEvent(new Event('pageshow'));   // restored from the back/forward cache
      expect(listed()).toEqual(['b.geojson', 'a.kml', 'c.kml']);
    } finally {
      delete (document as { visibilityState?: string }).visibilityState;
    }
    toggleUserLayerVisibility(state.userLayers[0].id, false);
    expect(names()).toEqual([['b.geojson', false], ['a.kml', true], ['c.kml', true]]);
  });

  it('11: a drawing whose corners are being edited is not replaced', () => {
    const one = (props = {}) => ({ ...makeFeature('1', props), id: 1 });   // a number id
    const draw = withDraw(one(), makeFeature('b'));
    draw.mode = 'direct_select';
    draw.selected = [1];
    const both = (name: string) => otherTab(p => { p.drawnFeatures.features = [one({ name }), makeFeature('b', { name })]; });
    both('one');
    expect(drawnNames()).toEqual({ 1: undefined, b: 'one' });

    draw.add(one({ name: 'one' }));
    draw.mode = 'simple_select';
    both('two');
    expect(drawnNames()).toEqual({ 1: 'two', b: 'two' });
  });

  it('12: a highlight follows its feature, and goes only with it', () => {
    const setData = vi.fn();
    state.map = { ...makeStubMap(), easeTo: vi.fn(), getSource: (id: string) => (id === 'user-highlight' ? { setData } : undefined) } as unknown as typeof state.map;
    document.body.insertAdjacentHTML('beforeend', '<div id="featureInfo"></div>');
    addImportedLayer('b.geojson', fcOf('f'));
    state.userLayers[0].expanded = true;
    withDraw(makeFeature('a'), makeFeature('b'));
    const select = (selector: string) => selectUserFeature(document.querySelector<HTMLElement>(selector)!);

    select('[data-edit="file-feature"]');
    const key = state.userHighlightKey;
    expect(key).not.toBeNull();
    otherTab(p => { p.drawnFeatures = fcOf('a'); });
    expect(state.userHighlightKey).toBe(key);
    otherTab(p => { p.userLayers[0].geojson.features.push(makeFeature('g')); });
    expect(state.userLayers[0].geojson.features).toHaveLength(2);
    expect(state.userHighlightKey).toBe(key);

    select('[data-edit="drawn"][data-feature-id="a"]');
    vi.mocked(state.map!.easeTo).mockClear();
    document.getElementById('featureInfo')!.textContent = 'as it was';
    const there = { ...makeFeature('a'), geometry: { type: 'Point' as const, coordinates: [50, 0] } };
    otherTab(p => { p.drawnFeatures.features = [there]; });
    expect(setData.mock.lastCall![0].features).toEqual([there]);
    expect(state.userHighlightKey).toBe('a');
    expect(state.map!.easeTo).not.toHaveBeenCalled();
    expect(document.getElementById('featureInfo')!.textContent).toBe('as it was');

    otherTab(p => { p.drawnFeatures = fcOf(); });
    expect(state.userHighlightKey).toBeNull();
  });

  it('13: with the drawing tool not loaded, its drawings start it and survive a save here', async () => {
    addImportedLayer('b.geojson', fcOf('b'));
    state.userLayers[0].expanded = true;
    state.map = makeStubMap() as unknown as typeof state.map;
    otherTab(p => { p.drawnFeatures = fcOf('a'); });
    await flush();   // two import()s of the mocked chunk in one tick: the second gets the real module
    otherTab(p => { p.drawnFeatures = fcOf('a', 'b'); });
    await flush();
    expect(initDrawMock).toHaveBeenCalledTimes(2);
    expect(state.draw).toBeNull();
    saveUserData();
    expect((stored() as Stored).drawnFeatures.features.map(f => f.id)).toEqual(['a', 'b']);
    const input = rename('[data-edit="file-feature"]', 'x');
    initDraw();   // the chunk is ready: the newest drawings, not those of the first event
    expect(Object.keys(drawnNames())).toEqual(['a', 'b']);
    expect(document.querySelector('.my-feature-name-edit')).toBe(input);
  });

  it('16: a shape with no position yet is not stored, and stays in this tab', () => {
    const shape = (id: string, type: string, coordinates: unknown) =>
      ({ type: 'Feature', id, properties: {}, geometry: { type, coordinates } }) as GeoJSON.Feature;
    withDraw(
      makeFeature('point'), shape('line', 'LineString', [[0, 0], [1, 1]]), shape('area', 'Polygon', [[[0, 0], [1, 0], [1, 1], [0, 0]]]),
      shape('noArea', 'Polygon', [[null]]), shape('noPoint', 'Point', []), shape('noLine', 'LineString', []),
    );
    const ids = () => (stored() as Stored).drawnFeatures.features.map(f => f.id);
    expect(ids()).toEqual(['point', 'line', 'area']);
    otherTab(p => { p.drawnFeatures.features.push(makeFeature('theirs')); });
    expect(Object.keys(drawnNames())).toEqual(['point', 'line', 'area', 'noArea', 'noPoint', 'noLine', 'theirs']);
  });

  it.each([
    ['without the marker (an older page) removes nothing, and the next save keeps all', false, ['a.geojson', 'c.kml', 'b.geojson'], ['d']],
    ['with the marker removes what it lacks', true, ['a.geojson', 'c.kml'], []],
  ])('18: a save %s', (_, marked, layers, drawings) => {
    withDraw(makeFeature('d'));
    addImportedLayer('a.geojson', fcOf('a'));
    addImportedLayer('b.geojson', fcOf('b'));
    otherTab(p => {
      if (!marked) delete (p as { v?: number }).v;
      p.userLayers[1] = theirs('c.kml', 'c');
      p.drawnFeatures = fcOf();
    });
    expect(shown()).toEqual(layers);
    expect(Object.keys(drawnNames())).toEqual(drawings);
    saveUserData();
    expect(names()).toEqual(layers.map(l => [l, true]));
    expect((stored() as Stored).drawnFeatures.features.map(f => f.id)).toEqual(drawings);
  });

  it.each([['view', 'static'], ['edit', 'simple_select']])('17: in %s mode Draw starts in %s while the map is busy', (editMode, mode) => {
    state.editMode = editMode;
    state.map = { ...makeStubMap(), loaded: () => false } as unknown as typeof state.map;
    initDraw();
    expect((state.draw as unknown as InstanceType<typeof FakeDraw>).options?.defaultMode).toBe(mode);
  });
});

describe('addImportedLayer', () => {
  it('drops a file-supplied __src so the file cannot pick a main-layer popup', () => {
    const f = { ...makeFeature('a'), properties: { __src: 'osm-dc-circles', name: 'x' } };
    addImportedLayer('evil.geojson', { type: 'FeatureCollection', features: [f] });
    const props = state.userLayers[0].geojson.features[0].properties!;
    expect(props).not.toHaveProperty('__src');
    expect(props.name).toBe('x');
  });
});

describe('copyFeatureToMyData', () => {
  const copy = (layerId: string, id: number | undefined, props: Record<string, unknown>) => {
    state.map = makeStubMap() as unknown as typeof state.map;
    copyFeatureToMyData({
      type: 'Feature', id, geometry: { type: 'Point', coordinates: [-100, 40] },
      properties: props, layer: { id: layerId },
    } as unknown as MapGeoJSONFeature);
    return state.userLayers[0].geojson.features[0].properties!;
  };

  it('keeps a native-id layer\'s tile feature id as fid, so the popup links to OSM', () => {
    const props = copy('osm-substations-points-hv', 1234562, { name: 'Sub' });
    expect(props.fid).toBe(1234562);
    expect(props.__src).toBe('osm-substations-points-hv');
    expect(buildPopupHtml('user-1', props)).toContain('openstreetmap.org/way/123456');
  });

  it('reports a failed save with the feature, so the popup can offer the file', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(window, 'alert').mockImplementation(() => {});
    vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('QuotaExceededError'); });
    state.map = makeStubMap() as unknown as typeof state.map;
    const r = copyFeatureToMyData({
      type: 'Feature', id: 1, geometry: { type: 'Point', coordinates: [-100, 40] },
      properties: { name: 'Sub' }, layer: { id: 'hifld-substations-hv' },
    } as unknown as MapGeoJSONFeature);
    expect(r.saved).toBe(false);
    expect(r.feature.properties).toMatchObject({ name: 'Sub', __src: 'hifld-substations-hv' });
    expect(state.userLayers).toHaveLength(0);
  });

  it('adds no fid for a layer without a native id', () => {
    const props = copy('hifld-substations-hv', 1234562, { name: 'Sub' });
    expect(props).not.toHaveProperty('fid');
  });

  it('gives a copy of a My Data feature its own id and keeps the map layer it first came from', () => {
    const first = copy('hifld-substations-hv', undefined, { name: 'Sub' });
    copy('user-0-circle', undefined, { ...first });
    const copies = state.userLayers[0].geojson.features.map(f => f.properties!);
    expect(copies.map(p => p.__src)).toEqual(['hifld-substations-hv', 'hifld-substations-hv']);
    expect(copies[0].__uid).toBeTruthy();
    expect(copies[1].__uid).toBeTruthy();
    expect(copies[1].__uid).not.toBe(copies[0].__uid);

    removeUserFeature('user-0', copies[1].__uid);
    expect(state.userLayers[0].geojson.features.map(f => f.properties!.__uid)).toEqual([copies[0].__uid]);
  });

  it('gives a copy from an imported file no __src', () => {
    expect(copy('user-0-circle', undefined, { name: 'Mine', __uid: 'a' })).not.toHaveProperty('__src');
  });
});

describe('the name a feature has in the list', () => {
  const POINT: GeoJSON.Geometry = { type: 'Point', coordinates: [-100, 40] };
  const LINE: GeoJSON.Geometry = { type: 'LineString', coordinates: [[-100, 40], [-101, 41]] };
  const listed = () => {
    state.userLayers[0].expanded = true;
    renderMyDataTab();
    return document.querySelector<HTMLElement>('.my-feature-name[data-edit="file-feature"]')!;
  };
  const copied = (layerId: string, geometry: GeoJSON.Geometry, properties: Record<string, unknown>) => {
    state.map = makeStubMap() as unknown as typeof state.map;
    copyFeatureToMyData({ type: 'Feature', geometry, properties, layer: { id: layerId } } as unknown as MapGeoJSONFeature);
    return listed();
  };

  it.each<[string, string, GeoJSON.Geometry, Record<string, unknown>, string]>([
    ['a railroad by its owner', 'railroads', LINE, { RROWNER1: 'BNSF', SUBDIV: 'Hereford' }, 'BNSF'],
    ['a county with its state', 'us-counties-fill', POINT, { STATE_NAME: 'Texas', NAME: 'Travis' }, 'Travis, Texas'],
    ['a Grid Operations arrow by its two ends', 'bai-arrows', POINT, { from: 'ERCO', to: 'SWPP', label: '1,234' }, 'ERCO → SWPP'],
    ['a HIFLD line by its two ends', 'hifld-transmission-lines-hv', LINE, { OWNER: 'Oncor', SUB_1: 'A', SUB_2: 'B' }, 'A → B'],
    ['a HIFLD line without a name by its geometry', 'hifld-transmission-lines-hv', LINE, { SUB_1: 'A', SUB_2: 'TAP140567' }, 'LineString 1'],
    ['a name holding markup as text', 'railroads', LINE, { RROWNER1: 'A <b>B</b>' }, 'A <b>B</b>'],
  ])('is, for a copy of %s', (_, layerId, geometry, props, name) => {
    expect(copied(layerId, geometry, props).textContent).toBe(name);
  });

  it('is the one typed, on a renamed copy', () => {
    const span = copied('railroads', LINE, { RROWNER1: 'BNSF' });
    startInlineEdit(span);
    const input = span.querySelector('input')!;
    input.value = 'My siding';
    input.dispatchEvent(new Event('blur'));
    expect(listed().textContent).toBe('My siding');
  });

  it('is its Name before its label, in an imported file', () => {
    addImportedLayer('f.geojson', { type: 'FeatureCollection', features: [makeFeature('a', { Name: 'North Yard', label: 'Site 7' })] });
    expect(listed().textContent).toBe('North Yard');
  });

  it('is its label, in an imported file without names', () => {
    addImportedLayer('f.geojson', { type: 'FeatureCollection', features: [makeFeature('a', { label: 'Site 7' })] });
    expect(listed().textContent).toBe('Site 7');
  });
});

describe('addCopiedFeatures save result', () => {
  const failSave = () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(window, 'alert').mockImplementation(() => {});
    vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('QuotaExceededError'); });
  };

  it('reports saved and keeps a new layer when the write succeeds', () => {
    expect(addCopiedFeatures([makeFeature('a')], 'Table copy')).toEqual({ saved: true });
    expect(state.userLayers.map(l => l.filename)).toEqual(['Table copy']);
  });

  it('removes a new layer whose save failed', () => {
    failSave();
    expect(addCopiedFeatures([makeFeature('a')], 'Table copy')).toEqual({ saved: false });
    expect(state.userLayers).toHaveLength(0);
  });

  it('takes appended features back out when their save failed, keeping the earlier ones', () => {
    expect(addCopiedFeatures([makeFeature('a')])).toEqual({ saved: true });
    failSave();
    expect(addCopiedFeatures([makeFeature('b'), makeFeature('c')])).toEqual({ saved: false });
    expect(state.userLayers).toHaveLength(1);
    expect(state.userLayers[0].geojson.features.map(f => f.id)).toEqual(['a']);
  });
});
