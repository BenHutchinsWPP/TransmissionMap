// The OpenFreeMap styles behind Light, Dark, Hydro and the Aerial overlay: when
// their first load fails, choosing one of those basemaps loads them again, one
// load at a time, until one succeeds.
//
// Deps: basemap.js and state.js, imported fresh per test; a stand-in map and fetch.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { Map as MaplibreMap } from 'maplibre-gl';

const STYLE = {
  sources: { openmaptiles: { type: 'vector', url: 'https://example.test/tiles' } },
  layers: [{ id: 'water', type: 'fill', source: 'openmaptiles', 'source-layer': 'water' }],
};
const fail = () => Promise.reject(new Error('offline'));
const succeed = () => Promise.resolve({ ok: true, json: async () => structuredClone(STYLE) });
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

const fetchMock = vi.fn<() => Promise<unknown>>();
const visibility = new Map<string, string>();
let switchBasemap: (type: string) => void;

/** Boot the basemaps as map.ts's load handler does, on a fresh module. */
async function boot() {
  const { state } = await import('./state.js');
  const basemap = await import('./basemap.js');
  const sources = new Set<string>();
  state.map = {
    on: () => {},
    addSource: (id: string) => { sources.add(id); },
    getSource: (id: string) => (sources.has(id) ? {} : undefined),
    addLayer: ({ id }: { id: string }) => {
      if (visibility.has(id)) throw new Error(`layer ${id} added twice`);
      visibility.set(id, 'none');
    },
    getLayer: () => undefined,
    setLayoutProperty: (id: string, _prop: string, v: string) => { visibility.set(id, v); },
  } as unknown as MaplibreMap;
  state.mapReady = true;
  basemap.initBasemaps();
  switchBasemap = basemap.switchBasemap;
  switchBasemap('light');
  await settle();
}

describe('OpenFreeMap styles after a failed load', () => {
  beforeEach(() => {
    vi.resetModules();
    visibility.clear();
    fetchMock.mockReset().mockImplementation(fail);
    vi.stubGlobal('fetch', fetchMock);
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('loads them again for a basemap that draws them, not for one that does not', async () => {
    await boot();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    switchBasemap('street');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    switchBasemap('dark');
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('starts no second load while one runs', async () => {
    await boot();
    fetchMock.mockImplementation(() => new Promise(() => {}));
    switchBasemap('dark');
    switchBasemap('light');
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('shows the chosen basemap when the new load succeeds, and loads no more', async () => {
    await boot();
    fetchMock.mockImplementation(succeed);
    switchBasemap('dark');
    await settle();
    expect(visibility.get('ofm-dark-water')).toBe('visible');
    expect(visibility.get('ofm-light-water')).toBe('none');
    switchBasemap('light');
    await settle();
    expect(visibility.get('ofm-light-water')).toBe('visible');
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('tries again after a second failure', async () => {
    await boot();
    switchBasemap('dark');
    await settle();
    switchBasemap('light');
    expect(fetchMock).toHaveBeenCalledTimes(6);
  });
});
