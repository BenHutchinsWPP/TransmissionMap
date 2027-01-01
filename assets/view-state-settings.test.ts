// @vitest-environment jsdom
// Round trip of each plain view setting: link text → parse → applyView() →
// currentView(), then back to the default via applyView({}). Also: setWeatherVar()
// finds the old variable in state, since it does nothing when the value is unchanged.
// Deps: view-state.js (the module under test), url-state-codec.js,
//       registry/view-settings.js, state.js.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Map as MaplibreMap } from 'maplibre-gl';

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

vi.mock('./live/weather-live.js', async () => {
  const { state } = await import('./state.js');
  return {
    setWeatherVar: vi.fn((v: string) => { state.weatherVar = v; }),
    syncWeatherLiveVisibility: vi.fn(),
    initWeatherLive: vi.fn(),
    weatherFreshness: vi.fn(() => null),
  };
});

vi.mock('./live/nws-zone-join.js', () => ({
  syncZoneVisibility: vi.fn(),
  initNwsZoneJoin: vi.fn(),
  setZoneGroupFilter: vi.fn(),
  pruneExpiredZoneAlerts: vi.fn(),
  clearZoneAlerts: vi.fn(),
  refetchZoneAlerts: vi.fn(),
  zoneFeatureLit: vi.fn(() => false),
  lookupByZone: vi.fn(() => undefined),
  lookupByFips: vi.fn(() => undefined),
}));

vi.mock('./layers/map-layers-conditions.js', () => ({ applySmokeOpacity: vi.fn() }));
vi.mock('./layers/layer-data.js', () => ({ ensureLayerData: vi.fn() }));
vi.mock('./raster-probes.js', () => ({
  RASTER_PROBES: {} as Record<string, unknown>,
  ensureRasterLut: vi.fn(),
  setWeatherLutStep: vi.fn(),
  updateRasterArrow: vi.fn(),
}));

vi.mock('./url-state.js', () => ({ readUrlState: vi.fn(), writeUrlState: vi.fn() }));

import { state } from './state.js';
import { formatUrlState, parseUrlState, defaultView, type UrlStateData } from './url-state-codec.js';
import {
  VIEW_SETTING_KEYS, viewSettingValues, type ViewSettings, type SettingKey,
} from '../src/registry/view-settings.js';
import { applyView, seedView, currentView } from './view-state.js';
import { setWeatherVar } from './live/weather-live.js';

function mockMap(): MaplibreMap {
  return {
    getLayer: vi.fn(() => ({ type: 'line' })),
    getSource: vi.fn(() => undefined),
    getPaintProperty: vi.fn(() => undefined),
    getLayoutProperty: vi.fn(() => undefined),
    setLayoutProperty: vi.fn(),
    setPaintProperty: vi.fn(),
    setFilter: vi.fn(),
    getZoom: vi.fn(() => 5),
    getCenter: vi.fn(() => ({ lat: 39.5, lng: -98.35 })),
    getBearing: vi.fn(() => 0),
    getPitch: vi.fn(() => 0),
    stop: vi.fn(),
    flyTo: vi.fn(),
    jumpTo: vi.fn(),
    on: vi.fn(),
    off: vi.fn(),
    once: vi.fn(),
  } as unknown as MaplibreMap;
}

// Non-default samples for the settings whose value set is open.
const OPEN: Partial<ViewSettings> = {
  mwFilter: { min: 2, max: 3000 },
  yearFilter: { enabled: true, year: 1999 },
  gridHour: Date.UTC(2024, 2, 1, 12),
  smokeOpacity: 0.4,
};

function samples(key: SettingKey): unknown[] {
  const values: readonly unknown[] | undefined = viewSettingValues(key);
  return values ? values.filter(v => v !== defaultView()[key]) : [OPEN[key]];
}

// yearFilter in the live view also holds the slider's min and max.
function read(key: SettingKey): unknown {
  const view = currentView();
  if (key !== 'yearFilter') return view[key];
  return { enabled: view.yearFilter.enabled, year: view.yearFilter.year };
}

beforeEach(() => {
  state.mapReady = false;
  state.map = null;
  state.layerVisibility = {};
  seedView({});
  state.map = mockMap();
  state.mapReady = true;
});

it('leaves the weather variable for setWeatherVar() to write', () => {
  const next = samples('weatherVar')[0] as string;
  let found: string | undefined;
  vi.mocked(setWeatherVar).mockImplementationOnce(v => { found = state.weatherVar; state.weatherVar = v; });
  applyView({ weatherVar: next });
  expect(found).toBe(defaultView().weatherVar);
  expect(state.weatherVar).toBe(next);
});

describe.each(VIEW_SETTING_KEYS)('%s', key => {
  it.each(samples(key))('%j survives the link and applyView(), and resets', value => {
    const link = formatUrlState({ ...defaultView(), [key]: value } as UrlStateData).join('&');
    const parsed = parseUrlState(new URLSearchParams(link));

    expect(state.mapReady).toBe(true);
    expect(state.map).toBeTruthy();
    applyView(parsed);
    expect(read(key)).toEqual(value);

    applyView({});
    expect(read(key)).toEqual(defaultView()[key]);
  });
});
