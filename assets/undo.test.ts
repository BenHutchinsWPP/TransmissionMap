// @vitest-environment jsdom
// Undo/redo of the view on a recording fake map built by the real layer
// builders: undo walks back to the baseline and redo forward, a slider drag is
// one entry — burst writes, and a real MW / year / smoke slider dragged slower
// than the replace window, which commits once on 'change', and a year drag that
// switched the filter on, which also commits on pointer release even when it
// ends at its start value — a change undone within the replace window leaves no step,
// resetHistory re-baselines, a commit after an undo clears redo, an undone `where` change
// fetches nothing, opens no dialog and writes the URL once, the stack caps at
// 50, a write that changes no view param (a language change) is no entry, and
// commits made through asOwnStep stay apart however quickly they come;
// a return by the freshness gate of a live feed is a step too, its switch-off is none.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { LayerSpecification } from 'maplibre-gl';

vi.mock('./basemap.js', async () => {
  const { state } = await import('./state.js');
  return {
    switchBasemap: vi.fn((b: string) => { state.basemap = b; }),
    switchProjection: vi.fn((p: string) => { state.projection = p; }),
    setBasemapLabels: vi.fn(),
  };
});
vi.mock('./terrain.js', async () => {
  const { state } = await import('./state.js');
  return {
    setTerrain3d: vi.fn((on: boolean) => { state.terrain3d = on; }),
    setBuildings3d: vi.fn((on: boolean) => { state.buildings3d = on; }),
    setHillshade: vi.fn((on: boolean) => { state.hillshade = on; }),
  };
});

import { state } from './state.js';
import { addAllLayers } from './layers/add-all-layers.js';
import { setWhere, setArea, setSelection, effectiveFilter } from './filters.js';
import { setLayerVisibility } from './visibility.js';
import { seedView, currentView, applyView } from './view-state.js';
import { emit, on } from './state-bus.js';
import { formatUrlState } from './url-state-codec.js';
import './url-state.js';
import { undo, redo, canUndo, canRedo, resetHistory, asOwnStep } from './undo.js';
import { freshnessGate, type GateConfig, type HeldPull } from './live/freshness-gate.js';
import { wireMwFilter, wireSmokeOpacity, wireYearFilter } from './ui/ui-filters.js';
import { wireLayerControls } from './ui/layer-controls.js';

type Spec = LayerSpecification & { paint?: Record<string, unknown>; layout?: Record<string, unknown>; filter?: unknown };

// As in view-state-paint.test.ts.
function recordingMap() {
  const layers = new Map<string, Spec>();
  const sources = new Set<string>();
  // A held source's setUrl lands its metadata at once.
  const handlers: Record<string, ((e: object) => void)[]> = {};
  const known: Record<string, unknown> = {
    on: (t: string, h: (e: object) => void) => { (handlers[t] ??= []).push(h); },
    off: (t: string, h: (e: object) => void) => { handlers[t] = (handlers[t] ?? []).filter(f => f !== h); },
    addLayer: (spec: Spec) => { layers.set(spec.id, structuredClone(spec)); },
    addSource: (id: string) => { sources.add(id); },
    getLayer: (id: string) => layers.get(id),
    getSource: (id: string) => (sources.has(id) ? {
      setUrl: () => [...(handlers.sourcedata ?? [])].forEach(h => h({ type: 'sourcedata', sourceId: id, sourceDataType: 'metadata' })),
    } : undefined),
    getZoom: () => 5,
    getCenter: () => ({ lat: 39.5, lng: -98.35 }),
    getBearing: () => 0,
    getPitch: () => 0,
    getContainer: () => document.createElement('div'),
    getPaintProperty: (id: string, p: string) => layers.get(id)?.paint?.[p],
    getLayoutProperty: (id: string, p: string) => layers.get(id)?.layout?.[p],
    setPaintProperty: (id: string, p: string, v: unknown) => {
      const l = layers.get(id)!;
      l.paint = { ...l.paint, [p]: v };
      if (v === undefined) delete l.paint[p];
    },
    setLayoutProperty: (id: string, p: string, v: unknown) => {
      const l = layers.get(id)!;
      l.layout = { ...l.layout, [p]: v };
      if (v === undefined) delete l.layout[p];
    },
    setFilter: (id: string, f: unknown) => {
      const l = layers.get(id)!;
      l.filter = f ?? undefined;
      if (f == null) delete l.filter;
    },
  };
  const map = new Proxy(known, { get: (t, k: string) => t[k] ?? vi.fn() });
  state.map = map as unknown as typeof state.map;
  state.mapReady = true;
  addAllLayers();
  return layers;
}

const snap = () => formatUrlState(currentView()).join('&');
// A finished control: state written, then its own url:write.
function commit(opacity: number) {
  state.smokeOpacity = opacity;
  emit('url:write');
  vi.advanceTimersByTime(500);
}

beforeEach(() => {
  vi.useFakeTimers();
  state.map = null;
  state.mapReady = false;
  state.layerVisibility = {};
  state.legendFilters = {};
  state.layerFilters = {};
  state.genMode = {};
  seedView({});
  recordingMap();
  emit('map:ready');
  vi.advanceTimersByTime(500);
});
afterEach(() => { vi.useRealTimers(); });

wireYearFilter();   // delegated on document: wire once
wireLayerControls();

// A real drag: `input` events slower than REPLACE_MS apart, then one `change`.
function drag(el: HTMLInputElement, values: number[]) {
  for (const v of values) {
    el.value = String(v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    vi.advanceTimersByTime(500);
  }
  el.dispatchEvent(new Event('change', { bubbles: true }));
}
function undoSteps() { let n = 0; while (undo()) n++; return n; }

describe('a slow slider drag is one undo step', () => {
  beforeEach(() => {
    document.body.innerHTML = `
      <input type="range" id="mwSliderMin" min="0" max="4000" value="0">
      <input type="range" id="mwSliderMax" min="0" max="4000" value="4000">
      <input id="mwMinInput"><input id="mwMaxInput">
      <input type="range" id="smokeOpacitySlider" min="0" max="100" value="70">
      <input type="range" id="yearSlider" min="1900" max="2100" value="2000">`;
    wireMwFilter();
    wireSmokeOpacity();
  });

  it.each([
    ['MW max', 'mwSliderMax', [3800, 3500, 3200, 3000]],
    ['MW min', 'mwSliderMin', [200, 500, 800, 1000]],
    ['year', 'yearSlider', [1960, 1970, 1980, 1990]],
    ['smoke opacity', 'smokeOpacitySlider', [60, 50, 40, 30]],
  ] as const)('%s', (_name, id, values) => {
    const baseline = snap();
    const el = document.getElementById(id) as HTMLInputElement;
    drag(el, [...values]);
    expect(snap()).not.toBe(baseline);
    expect(undoSteps()).toBe(1);
    expect(snap()).toBe(baseline);
  });
});

describe('a year drag that switches the filter on commits on release', () => {
  beforeEach(() => {
    document.body.innerHTML = `
      <button id="yearPlayBtn"></button>
      <input type="range" id="yearSlider" min="1900" max="2100" value="2000">`;
  });
  const slider = () => document.getElementById('yearSlider') as HTMLInputElement;
  const release = () => document.dispatchEvent(new Event('pointerup', { bubbles: true }));

  it('released at its start value (no change event): one step, the filter on', () => {
    state.yearFilter.year = 2000;
    const baseline = snap();
    for (const v of [2015, 2000]) {
      slider().value = String(v);
      slider().dispatchEvent(new Event('input', { bubbles: true }));
      vi.advanceTimersByTime(500);
    }
    release();
    expect(state.yearFilter.enabled).toBe(true);
    expect(snap()).not.toBe(baseline);
    expect(undoSteps()).toBe(1);
    expect(snap()).toBe(baseline);
  });

  it('released elsewhere (release, then change): still one step', () => {
    const baseline = snap();
    drag(slider(), [1960, 1990]);   // ends with change
    release();
    expect(undoSteps()).toBe(1);
    expect(snap()).toBe(baseline);
  });

  it('grabbing the thumb during playback and releasing in place commits the year shown', () => {
    document.getElementById('yearPlayBtn')!.click();
    vi.advanceTimersByTime(state.yearPlayback.speedMs * 3 + 1);
    const shown = state.yearFilter.year;
    slider().value = String(shown);
    slider().dispatchEvent(new Event('input', { bubbles: true }));
    release();
    expect(state.yearPlayback.active).toBe(false);
    const committed = snap();
    undo();
    expect(snap()).not.toBe(committed);   // the release was a step of its own
    redo();
    expect(snap()).toBe(committed);
  });

  it('a pointer release with no year drag commits nothing', () => {
    release();
    expect(canUndo()).toBe(false);
  });
});

describe('undo / redo', () => {
  it('N commits then N undos is the baseline; redo restores the last', () => {
    const baseline = snap();
    expect(canUndo()).toBe(false);
    for (const o of [0.2, 0.4, 0.6]) commit(o);
    const last = snap();
    expect(last).not.toBe(baseline);
    for (let i = 0; i < 3; i++) expect(undo()).toBe(true);
    expect(snap()).toBe(baseline);
    expect(undo()).toBe(false);
    for (let i = 0; i < 3; i++) expect(redo()).toBe(true);
    expect(snap()).toBe(last);
    expect(canRedo()).toBe(false);
  });

  it('20 writes within 100 ms are one entry', () => {
    const baseline = snap();
    for (let i = 1; i <= 20; i++) {
      state.smokeOpacity = i / 40;
      emit('url:write');
      vi.advanceTimersByTime(5);
    }
    expect(undo()).toBe(true);
    expect(snap()).toBe(baseline);
    expect(canUndo()).toBe(false);
  });

  it('a commit after an undo clears redo', () => {
    commit(0.2);
    commit(0.4);
    undo();
    expect(canRedo()).toBe(true);
    commit(0.8);
    expect(canRedo()).toBe(false);
  });

  it('a committed area pick is one step, and undo puts the previous area back', () => {
    expect(setArea({ kind: 'states', codes: ['TX'] })).toBeNull();
    emit('url:write');
    vi.advanceTimersByTime(500);
    expect(setArea({ kind: 'states', codes: ['NM', 'TX'] })).toBeNull();
    emit('url:write');
    vi.advanceTimersByTime(500);
    expect(snap()).toContain('af=s.NM.TX');

    expect(undo()).toBe(true);
    expect(state.area).toEqual({ kind: 'states', codes: ['TX'] });
    expect(snap()).toContain('af=s.TX');
    expect(undo()).toBe(true);
    expect(state.area).toBeNull();
    expect(snap()).not.toContain('af=');
    expect(redo()).toBe(true);
    expect(state.area).toEqual({ kind: 'states', codes: ['TX'] });
  });

  it('a committed selection is one step: undo restores the previous one and the map filter, Reset clears it', () => {
    const one = { mode: 'isolate' as const, ids: { 'eia-generators': ['1:1'] } };
    expect(setSelection(one)).toBeNull();
    emit('url:write');
    vi.advanceTimersByTime(500);
    expect(setSelection({ mode: 'keep', ids: { 'eia-generators': ['1:1', '27:3'] } })).toBeNull();
    emit('url:write');
    vi.advanceTimersByTime(500);

    expect(undo()).toBe(true);
    expect(state.sel).toEqual(one);
    expect(JSON.stringify(effectiveFilter('eia-gen-circles'))).toContain('["literal",["1:1"]]');
    expect(undo()).toBe(true);
    expect(state.sel).toBeNull();
    expect(snap()).not.toContain('vx=');
    expect(JSON.stringify(effectiveFilter('eia-gen-circles') ?? null)).not.toContain('1:1');
    expect(redo()).toBe(true);
    expect(state.sel).toEqual(one);

    applyView({});
    expect(state.sel).toBeNull();
    expect(undo()).toBe(true);
    expect(state.sel).toEqual(one);
  });

  it('undoing a where change fetches nothing, opens no dialog and writes the URL once', () => {
    expect(setWhere('osm-substations-points', [{ field: 'nominal_kv', op: '>=', value: 345 }])).toBeNull();
    emit('url:write');
    vi.advanceTimersByTime(500);
    expect(state.where).not.toEqual({});

    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const showModal = vi.fn();
    const realShowModal = HTMLDialogElement.prototype.showModal;
    HTMLDialogElement.prototype.showModal = showModal;
    const replaceState = vi.spyOn(history, 'replaceState');
    try {
      expect(undo()).toBe(true);
      expect(state.where).toEqual({});
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(showModal).not.toHaveBeenCalled();
      expect(replaceState).toHaveBeenCalledTimes(1);
    } finally {
      replaceState.mockRestore();
      vi.unstubAllGlobals();
      HTMLDialogElement.prototype.showModal = realShowModal;
    }
  });

  it('holds 50 entries', () => {
    for (let i = 1; i <= 60; i++) commit(i / 100);
    let n = 0;
    while (undo()) n++;
    expect(n).toBe(49);
    expect(state.smokeOpacity).toBe(0.11);
  });

  it('a route concern picked from its select is one step, and undo puts the previous one back', () => {
    document.body.innerHTML = `<select data-route-concern-select>
      <option value="what-constrains"></option><option value="floodplain"></option></select>`;
    const sel = document.querySelector<HTMLSelectElement>('select')!;
    sel.value = 'floodplain';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    vi.advanceTimersByTime(500);
    expect(snap()).toContain('rc=floodplain');
    expect(undo()).toBe(true);
    expect(state.routeConcern).toBe('what-constrains');
    expect(snap()).not.toContain('rc=');
    expect(redo()).toBe(true);
    expect(state.routeConcern).toBe('floodplain');
  });

  it('a layer switched from its checkbox is one undoable entry', () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
    const on = !state.layerVisibility['osm-substations-points'];
    setLayerVisibility('osm-substations-points', on);
    expect(canUndo()).toBe(true);
    undo();
    expect(!!state.layerVisibility['osm-substations-points']).toBe(!on);
    vi.unstubAllGlobals();
  });

  it('a change undone by hand within the replace window leaves no step', () => {
    commit(0.2);
    state.smokeOpacity = 0.5;
    emit('url:write');
    vi.advanceTimersByTime(100);
    state.smokeOpacity = 0.2;
    emit('url:write');
    expect(undo()).toBe(true);
    expect(canUndo()).toBe(false);
  });

  it('resetHistory makes the view on the map the baseline', () => {
    commit(0.2);
    commit(0.4);
    undo();
    expect(canUndo()).toBe(true);
    expect(canRedo()).toBe(true);
    resetHistory();
    expect(canUndo()).toBe(false);
    expect(canRedo()).toBe(false);
    commit(0.8);
    undo();
    expect(state.smokeOpacity).toBe(0.2);
  });

  it('a write that changes no view param is no entry', () => {
    emit('lang:changed', { locale: 'fr' });
    expect(canUndo()).toBe(false);
  });
});

describe('asOwnStep', () => {
  // A burst within REPLACE_MS is one entry; the map API's calls are not merged.
  const quick = (opacity: number) => { state.smokeOpacity = opacity; emit('url:write'); };

  it('a burst of plain commits is one step', () => {
    const baseline = snap();
    quick(0.3); quick(0.4); quick(0.5);
    expect(undoSteps()).toBe(1);
    expect(snap()).toBe(baseline);
  });

  it('three quick commits through it are three steps', () => {
    const baseline = snap();
    for (const o of [0.3, 0.4, 0.5]) asOwnStep(() => quick(o));
    expect(undoSteps()).toBe(3);
    expect(snap()).toBe(baseline);
  });
});

describe('switches the freshness gate makes', () => {
  const HOUR = 60 * 60_000;
  const FIRES = 'wildfire-live', SMOKE = 'wildfire-smoke', INCIDENTS = 'wildfire-incidents';
  const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
  const shown = () => [FIRES, SMOKE, INCIDENTS].filter(id => state.layerVisibility[id]);
  let pull: HeldPull | undefined;
  let made = 0;   // gates of earlier tests go on listening: only the latest holds a pull

  function feed(extra: Partial<GateConfig>, ...on: string[]) {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
    for (const id of on) setLayerVisibility(id, true);
    vi.advanceTimersByTime(500);
    const mine = ++made;
    return freshnessGate({
      layerIds: [FIRES, SMOKE, INCIDENTS], maxAgeMs: HOUR,
      dialogId: 'no-dlg', ageElId: 'no-age', reenableId: 'no-yes', dismissId: 'no-no',
      held: () => (mine === made ? pull : undefined), ...extra,
    });
  }
  afterEach(() => { pull = undefined; vi.unstubAllGlobals(); });

  // Catches one Undo taking back the reader's own switch together with the layers that returned.
  it('a return right after the reader switched a layer is a step of its own', () => {
    const gate = feed({}, FIRES, INCIDENTS);
    pull = { utc: ago(2 * HOUR) };
    gate.landed();
    expect(shown()).toEqual([]);
    vi.advanceTimersByTime(500);
    setLayerVisibility(SMOKE, true);
    vi.advanceTimersByTime(200);
    pull = { utc: ago(0) };
    gate.landed();
    expect(shown()).toEqual([FIRES, SMOKE, INCIDENTS]);
    undo();
    expect(shown()).toEqual([SMOKE]);
  });

  // The held pull stays old: the feed answers each question after `ms` with the same file.
  function oldFeed(ms: number) {
    const gate = feed({ ask: () => { setTimeout(() => gate.settled(), ms); } });
    pull = { utc: ago(2 * HOUR) };
  }

  // Catches Undo switching the layer on, the gate adding its switch-off as a new step, and so on without end.
  it.each([100, 3000])('Undo gets past a switch-on over old data, answered after %i ms', async (ms) => {
    oldFeed(ms);
    commit(0.3);
    setLayerVisibility(FIRES, true);
    await vi.advanceTimersByTimeAsync(5000);
    expect(shown()).toEqual([]);
    undo();
    await vi.advanceTimersByTimeAsync(5000);
    expect(state.smokeOpacity).toBe(1);
    expect(canUndo()).toBe(false);
  });

  // Catches a switch-off that adds a step, or that drops the steps the reader can redo.
  it('a switch-off is no step: Undo and Redo walk the changes the reader made', async () => {
    oldFeed(3000);
    setLayerVisibility(FIRES, true);
    setLayerVisibility(INCIDENTS, true);
    vi.advanceTimersByTime(500);
    commit(0.3);
    commit(0.4);
    await vi.advanceTimersByTimeAsync(5000);
    expect(shown()).toEqual([]);
    undo();
    await vi.advanceTimersByTimeAsync(5000);
    expect([state.smokeOpacity, shown()]).toEqual([0.3, []]);
    redo();
    await vi.advanceTimersByTimeAsync(5000);
    expect([state.smokeOpacity, shown()]).toEqual([0.4, []]);
    expect(canRedo()).toBe(false);
  });

  // Catches a value the reader has not let go of entering the history, and the one before it leaving.
  it('a switch-off during a slider drag keeps the value before the drag', () => {
    const gate = feed({}, FIRES);
    state.smokeOpacity = 0.6;   // dragged, not committed
    pull = { utc: ago(2 * HOUR) };
    gate.landed();
    vi.advanceTimersByTime(500);
    commit(0.3);
    undo();
    expect([state.smokeOpacity, shown()]).toEqual([1, []]);
  });

  // Catches the value under the reader's thumb entering the history with the layers that return.
  it('a return during a slider drag leaves the drag a step of its own', () => {
    const gate = feed({}, FIRES);
    pull = { utc: ago(2 * HOUR) };
    gate.landed();
    state.smokeOpacity = 0.6;   // dragged, not committed
    pull = { utc: ago(0) };
    gate.landed();
    vi.advanceTimersByTime(500);
    commit(0.6);
    undo();
    expect([state.smokeOpacity, shown()]).toEqual([1, [FIRES]]);
  });

  // Catches the menu going on offering an Undo that the switch-off took away.
  it('a switch-off that drops the only step announces it', () => {
    const gate = feed({}, FIRES);
    let offered = canUndo();
    expect(offered).toBe(true);
    on('undo:changed', () => { offered = canUndo(); });
    pull = { utc: ago(2 * HOUR) };
    gate.landed();
    expect(offered).toBe(false);
  });

  // Catches a Redo that is offered and changes nothing.
  it('a switch-off that leaves the view of the next Redo takes that Redo away', async () => {
    oldFeed(3000);
    setLayerVisibility(FIRES, true);
    vi.advanceTimersByTime(500);
    setLayerVisibility(FIRES, false);
    vi.advanceTimersByTime(500);
    undo();
    await vi.advanceTimersByTimeAsync(5000);
    expect(shown()).toEqual([]);
    expect(canRedo()).toBe(false);
  });

  // Catches later changes of the reader going unrecorded after a switch that failed.
  it('a switch that throws leaves the history recording', () => {
    const gate = feed({}, FIRES);
    const map = state.map!;
    state.map = new Proxy(map, { get: (m, k) => (k === 'setLayoutProperty' ? () => { throw new Error('gone'); } : m[k as keyof typeof m]) });
    pull = { utc: ago(2 * HOUR) };
    expect(() => gate.landed()).toThrow('gone');
    state.map = map;
    commit(0.3);
    commit(0.4);
    undo();
    expect(state.smokeOpacity).toBe(0.3);
  });

  // Catches a URL write per layer, each a view the reader never saw.
  it('two layers switch with one URL write', () => {
    const gate = feed({}, FIRES, INCIDENTS);
    let writes = 0;
    on('url:write', () => { writes++; });
    pull = { utc: ago(2 * HOUR) };
    gate.landed();
    expect([shown(), writes]).toEqual([[], 1]);
    pull = { utc: ago(0) };
    gate.landed();
    expect([shown(), writes]).toEqual([[FIRES, INCIDENTS], 2]);
  });

  // Catches the switch-off of several layers eating a step that differs by one of them.
  it('a switch-off of two layers keeps the step before', () => {
    const gate = feed({}, FIRES);
    setLayerVisibility(INCIDENTS, true);
    pull = { utc: ago(2 * HOUR) };
    gate.landed();
    expect(shown()).toEqual([]);
    undo();
    expect(shown()).toEqual([FIRES]);
  });

  // Catches the reader's next change joining the return, so one Undo takes back both.
  it('a change right after a return is a step of its own', () => {
    const gate = feed({}, FIRES);
    pull = { utc: ago(2 * HOUR) };
    gate.landed();
    pull = { utc: ago(0) };
    gate.landed();
    vi.advanceTimersByTime(200);
    state.smokeOpacity = 0.3;
    emit('url:write');
    undo();
    expect([state.smokeOpacity, shown()]).toEqual([1, [FIRES]]);
  });

  // Catches the gate's look at a fresh feed cutting the reader's burst of changes in two.
  it('a fresh pull with nothing to return leaves a burst one step', () => {
    const gate = feed({}, FIRES);
    const before = snap();
    pull = { utc: ago(0) };
    state.smokeOpacity = 0.3;
    emit('url:write');
    gate.landed();
    state.smokeOpacity = 0.4;
    emit('url:write');
    undo();
    expect(snap()).toBe(before);
  });
});
