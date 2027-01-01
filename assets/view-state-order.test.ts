// Setter order and state writes of view-state.ts for the 19 plain view settings:
// which setters seedView() and applyView() call, in what order, what state
// already holds when they run, and what a seeded default view reads back as.
// The setters are recorders that write state the way the real ones do.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const rec = vi.hoisted(() => {
  const calls: unknown[][] = [];
  const seen: Record<string, Record<string, unknown>> = {};
  // `state` is set by load(): mock factories run once, modules reload per test.
  return { calls, seen, state: undefined as unknown as import('./state.js').AppState };
});

// Logs the call, notes what state holds at that moment, then runs the write.
function recorder<A extends unknown[]>(name: string, write: (s: import('./state.js').AppState, ...args: A) => void) {
  return (...args: A) => {
    const { state } = rec;
    rec.calls.push([name, ...args]);
    rec.seen[name] = {
      basemapLabels: state.basemapLabels, smokeOpacity: state.smokeOpacity, region: state.regionScope,
      year: state.yearFilter.year, railroads: !!state.layerVisibility.railroads,
    };
    write(state, ...args);
  };
}

vi.mock('./basemap.js', () => ({
  switchBasemap: recorder('switchBasemap', (s, b: string) => { s.basemap = b; }),
  switchProjection: recorder('switchProjection', (s, p: string) => { s.projection = p; }),
}));
vi.mock('./terrain.js', () => ({
  setTerrain3d: recorder('setTerrain3d', (s, on: boolean) => { s.terrain3d = on; }),
  setBuildings3d: recorder('setBuildings3d', (s, on: boolean) => { s.buildings3d = on; }),
  setHillshade: recorder('setHillshade', (s, on: boolean) => { s.hillshade = on; }),
}));
vi.mock('./live/weather-live.js', () => ({
  setWeatherVar: recorder('setWeatherVar', (s, v: string) => { s.weatherVar = v; }),
}));
vi.mock('./fema-nri.js', () => ({
  setNriHazard: recorder('setNriHazard', (s, id: string) => { s.nriHazard = id; }),
}));
vi.mock('./route-constraints.js', async importOriginal => ({
  ...await importOriginal<typeof import('./route-constraints.js')>(),
  setRouteConcern: recorder('setRouteConcern', (s, id: string) => { s.routeConcern = id; }),
}));
vi.mock('./grid-ops/grid-ops.js', () => ({
  setGridView: recorder('setGridView', (s, hour: number | null, group: string, glyph: string, numbers: boolean | null) => {
    s.gridHour = hour;
    s.gridGroup = group as typeof s.gridGroup;
    s.gridGlyph = glyph as typeof s.gridGlyph;
    s.gridNumbers = numbers;
  }),
}));
vi.mock('./visibility.js', async importOriginal => ({
  ...await importOriginal<typeof import('./visibility.js')>(),
  setLayerVisibility: recorder('setLayerVisibility', (s, id: string, on: boolean, _writeUrl: boolean) => {
    if (s.mapReady) s.layerVisibility[id] = on;
  }),
  applyAllGenModes: vi.fn(),
}));

const HOUR = Date.UTC(2024, 2, 1, 12);
const DATA = {
  layerVisibility: { railroads: true, 'osm-transmission-lines': false },
  mwFilter: { min: 2, max: 3000 }, yearFilter: { enabled: true, year: 1999 },
  ogfColorBy: 'status', westtecColorBy: 'dataset', weatherVar: 'gust', nriHazard: 'HAIL', routeConcern: 'tribal',
  gridHour: HOUR, gridGroup: 'wecc', gridGlyph: 'disc', gridNumbers: false,
  smokeOpacity: 0.4, basemap: 'dark', projection: 'globe', terrain3d: true, buildings3d: true, hillshade: true,
  basemapLabels: false, region: 'global' as const,
};

const BEFORE_LAYERS = [
  ['setWeatherVar', 'gust'],
  ['setNriHazard', 'HAIL'],
  ['setRouteConcern', 'tribal'],
  ['setGridView', HOUR, 'wecc', 'disc', false],
];
const SWITCH_LAYERS = [
  ['setLayerVisibility', 'osm-transmission-lines', false, false],
  ['setLayerVisibility', 'railroads', true, false],
];
const AFTER_LAYERS = [['setTerrain3d', true], ['setBuildings3d', true], ['setHillshade', true]];

async function load() {
  const { state } = await import('./state.js');
  const viewState = await import('./view-state.js');
  const { defaultView } = await import('./url-state-codec.js');
  rec.state = state;
  return { state, defaultView, ...viewState };
}

// A map that takes every call and holds no layers.
function readyMap(state: import('./state.js').AppState, visibility: Record<string, boolean>) {
  const spies: Record<string, unknown> = {};
  state.map = new Proxy(spies, { get: (t, k: string) => t[k] ??= vi.fn() }) as unknown as typeof state.map;
  state.mapReady = true;
  state.layerVisibility = visibility;
}

beforeEach(() => {
  vi.resetModules();
  rec.calls.length = 0;
  for (const k of Object.keys(rec.seen)) delete rec.seen[k];
});

describe('setter order', () => {
  it('seedView calls every setter, state-only fields written first', async () => {
    const { state, seedView } = await load();
    state.yearFilter.min = 1950;
    state.yearFilter.max = 2028;
    const { yearFilter } = state;
    seedView(DATA);
    expect(rec.calls).toEqual([['switchBasemap', 'dark'], ['switchProjection', 'globe'], ...BEFORE_LAYERS, ...AFTER_LAYERS]);
    expect(rec.seen.switchBasemap).toMatchObject({ basemapLabels: false, smokeOpacity: 0.4, region: 'global', year: 1999 });
    expect(rec.seen.setGridView.railroads).toBe(false);
    expect(rec.seen.setTerrain3d.railroads).toBe(true);
    expect(state.regionScope).toBe('global');
    expect(state.yearFilter).toBe(yearFilter);
    expect(state.yearFilter).toEqual({ enabled: true, year: 1999, min: 1950, max: 2028 });
    expect(state.mwFilter).toEqual(DATA.mwFilter);
    expect(state.mwFilter).not.toBe(DATA.mwFilter);
  });

  it('applyView switches layers between the two setter groups, and skips unchanged ones', async () => {
    const { state, defaultView, applyView } = await load();
    readyMap(state, defaultView().layerVisibility);
    state.yearFilter.min = 1950;
    state.yearFilter.max = 2028;
    const { yearFilter } = state;

    applyView(DATA);
    expect(rec.calls).toEqual([
      ['switchBasemap', 'dark'], ['switchProjection', 'globe'], ...BEFORE_LAYERS, ...SWITCH_LAYERS, ...AFTER_LAYERS,
    ]);
    expect(rec.seen.switchBasemap).toMatchObject({ basemapLabels: false, smokeOpacity: 0.4, region: 'global', year: 1999 });
    expect(rec.seen.setGridView.railroads).toBe(false);
    expect(rec.seen.setTerrain3d.railroads).toBe(true);
    expect(state.regionScope).toBe('global');
    expect(state.yearFilter).toBe(yearFilter);
    expect(state.yearFilter).toEqual({ enabled: true, year: 1999, min: 1950, max: 2028 });
    expect(state.mwFilter).toEqual(DATA.mwFilter);
    expect(state.mwFilter).not.toBe(DATA.mwFilter);

    rec.calls.length = 0;
    applyView(DATA);
    expect(rec.calls).toEqual([['switchBasemap', 'dark'], ...BEFORE_LAYERS]);
  });
});

describe('a seeded default view', () => {
  const SETTINGS = [
    'mwFilter', 'ogfColorBy', 'westtecColorBy', 'weatherVar', 'nriHazard', 'routeConcern', 'gridHour', 'gridGroup',
    'gridGlyph', 'gridNumbers', 'smokeOpacity', 'basemap', 'projection', 'terrain3d', 'buildings3d', 'hillshade',
    'basemapLabels', 'region',
  ] as const;

  it('matches the literals in the untouched state', async () => {
    const { state, defaultView } = await load();
    const def = defaultView();
    for (const k of SETTINGS) expect(state[k === 'region' ? 'regionScope' : k], k).toEqual(def[k]);
    expect(state.yearFilter).toMatchObject(def.yearFilter);
  });

  it('reads back as defaultView() on the 19 settings', async () => {
    const { defaultView, seedView, currentView } = await load();
    seedView({});
    const def = defaultView();
    const now = currentView();
    for (const k of SETTINGS) expect(now[k], k).toEqual(def[k]);
    expect({ enabled: now.yearFilter.enabled, year: now.yearFilter.year }).toEqual(def.yearFilter);
  });
});
