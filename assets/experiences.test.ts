// @vitest-environment jsdom
// Pins how a curated preset reaches the map: rendered as UrlStateData by
// experienceUrlState(), applied by view-state.ts's applyView(). Two properties are checked
// here. That the preset is expressible as a link — every story survives
// formatUrlState/parseUrlState intact, which is what keeps a story and a shared
// link showing the same map (section 1). And that applying one is complete — a
// story never inherits a value from the one before it, the property an isolated
// round-trip can't see, because leakage lives in the transition (section 2).
//
// Deps: experiences.js (the module under test), view-state.js, url-state-codec.js,
//       registry/experiences.js, state.js, services/service-hosts.js (isVetted).

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Map as MaplibreMap } from 'maplibre-gl';
import { isVetted } from './services/service-hosts.js';
import type { LinkedService } from './services/service-spec.js';

// ─── Mocks (must come before importing the module under test) ─────────────────
// view-state.js stays real: resolving each view over the defaults is what makes
// the applier complete, so a double for it would test the double instead.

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

const visibilityCalls: [string, boolean][] = [];
vi.mock('./visibility.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./visibility.js')>();
  return {
    ...actual,
    setLayerVisibility: vi.fn((id: string, on: boolean, writeUrl?: boolean) => {
      visibilityCalls.push([id, on]);
      actual.setLayerVisibility(id, on, writeUrl);
    }),
  };
});

const writeUrlStateCalls: (string | null)[] = [];
vi.mock('./url-state.js', async () => {
  const { activeExperienceId } = await import('./experience-link.js');
  return {
    readUrlState: vi.fn(),
    // Records who the session thought the active story was at write time, which
    // is what the dirty-flag ordering turns on.
    writeUrlState: vi.fn(() => { writeUrlStateCalls.push(activeExperienceId()); }),
  };
});

// ─── Imports ──────────────────────────────────────────────────────────────────

import { state } from './state.js';
import { beginExperience, endExperienceLink, activeExperienceId, experienceIsDirty, noteUrlWrite } from './experience-link.js';
import { YEAR_FILTER_DEFAULT, YEAR_FILTER_MIN, YEAR_FILTER_MAX } from '../src/colors/ramps.js';
import { formatUrlState, parseUrlState, defaultView, type UrlStateData } from './url-state-codec.js';
import { EXPERIENCES, type MapExperience } from '../src/registry/experiences.js';
import { experienceUrlState, applyExperience } from './experiences.js';
import { applyView, seedView, currentView } from './view-state.js';
import { on } from './state-bus.js';

// ─── Helpers ─────────────────────────────────────────────────────────────────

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

// What a shared link carries, back through the codec — the trip a preset has to
// survive for its story to be shareable.
function roundTrip(data: UrlStateData): Partial<UrlStateData> {
  return parseUrlState(new URLSearchParams(formatUrlState(data).join('&')));
}

const sets = (r: Record<string, Set<string>>) =>
  Object.fromEntries(Object.entries(r).map(([k, v]) => [k, [...v].sort()]));

// Every field the codec can carry, in a comparable shape.
function snapshot() {
  return {
    layerVisibility: { ...state.layerVisibility },
    legendFilters: sets(state.legendFilters),
    layerFilters: sets(state.layerFilters),
    genMode: { ...state.genMode },
    mwFilter: { ...state.mwFilter },
    yearFilter: { enabled: state.yearFilter.enabled, year: state.yearFilter.year },
    ogfColorBy: state.ogfColorBy,
    westtecColorBy: state.westtecColorBy,
    weatherVar: state.weatherVar,
    nriHazard: state.nriHazard,
    routeConcern: state.routeConcern,
    gridHour: state.gridHour,
    gridGroup: state.gridGroup,
    gridGlyph: state.gridGlyph,
    gridNumbers: state.gridNumbers,
    smokeOpacity: state.smokeOpacity,
    basemap: state.basemap,
    projection: state.projection,
    terrain3d: state.terrain3d,
    buildings3d: state.buildings3d,
    hillshade: state.hillshade,
    basemapLabels: state.basemapLabels,
    regionScope: state.regionScope,
    where: structuredClone(state.where),
    style: structuredClone(state.styleOverrides),
    area: structuredClone(state.area),
    sel: structuredClone(state.sel),
  };
}

const applyPreset = (preset: MapExperience['state']) =>
  applyView(roundTrip(experienceUrlState(preset)));

const presetOf = (id: string) => {
  const exp = EXPERIENCES.find(e => e.id === id);
  if (!exp) throw new Error(`no experience "${id}"`);
  return exp.state;
};

beforeEach(() => {
  writeUrlStateCalls.length = 0;
  visibilityCalls.length = 0;
  state.layerVisibility = {};
  state.legendFilters = {};
  state.layerFilters = {};
  state.genMode = {};
  state.yearFilter = {
    enabled: false, year: YEAR_FILTER_DEFAULT,
    min: YEAR_FILTER_MIN, max: YEAR_FILTER_MAX,
  };
  seedView({});
  endExperienceLink();
  state.map = mockMap();
  state.mapReady = true;
  document.body.innerHTML = '';
});

// ─── 1. Every story is expressible as a link ──────────────────────────────────

// This is the guarantee that keeps a story and a shared link showing the same
// map: everything a preset says has to fit in the URL codec. applyExperience()
// hands its UrlStateData to applyView() directly, so the codec is not in
// the runtime path and cannot report a field it doesn't know — this loop is
// where that is checked. A field added to MapExperience.state without a
// matching format/parse pair in url-state-codec.ts lands on the map from the
// catalogue and goes missing from the link; these tests fail when it does.
// Keep them.
describe('every preset survives formatUrlState → parseUrlState', () => {
  for (const exp of EXPERIENCES) {
    it(`"${exp.id}" is carried whole by the link format`, () => {
      const data = experienceUrlState(exp.state);
      applyView(data);
      const direct = snapshot();
      // Compared after applying rather than field by field on the parsed
      // object: the codec omits every value that equals its default, and
      // applyView() is what fills those back in. A field the codec cannot
      // carry comes back at its default here and the two views differ.
      applyView(roundTrip(data));
      expect(snapshot()).toEqual(direct);
    });
  }

  // ercot-island-grid carries where, area and style from the catalogue; this one
  // adds a colour override and a `where` on a second dataset.
  it('a preset carrying where and style is carried whole by the link format', () => {
    const data = experienceUrlState({
      where: { 'osm-substations-points': [{ field: 'nominal_kv', op: '>=', value: 345 }] },
      style: { railroads: { opacity: 0.5, size: 2, color: '#ff0000' } },
    });
    applyView(data);
    const direct = snapshot();
    expect(Object.keys(direct.where)).toHaveLength(1);
    expect(Object.keys(direct.style)).toHaveLength(1);
    applyView(roundTrip(data));
    expect(snapshot()).toEqual(direct);
  });

  it('a preset carrying a selection is carried whole by the link format, and Reset clears it', () => {
    const data = experienceUrlState({
      layersOn: ['eia-generators'],
      sel: { mode: 'isolate', ids: { 'eia-generators': ['1:1', '27:3'], 'nerc-regions': ['CA-MX US'] } },
    });
    applyView(data);
    const direct = snapshot();
    expect(direct.sel?.mode).toBe('isolate');
    applyView(roundTrip(data));
    expect(snapshot()).toEqual(direct);
    applyView({});
    expect(state.sel).toBeNull();
    expect(currentView().sel).toBeNull();
  });

  // A story's linked services (`sv`) name library entries only, on vetted URLs,
  // so a curated view never asks a visitor to approve an unvetted host (a
  // libraryId alone grants nothing: trust is by URL). MapExperience.state has
  // no services field yet; this holds the rule for the day one is added.
  it('a story links vetted library services only', () => {
    for (const e of EXPERIENCES) {
      const services = (e.state as { services?: Pick<LinkedService, 'libraryId' | 'url' | 'kind'>[] }).services ?? [];
      expect(services.filter(s => !s.libraryId), e.id).toEqual([]);
      expect(services.filter(s => !isVetted(s.url, s.kind)), e.id).toEqual([]);
    }
  });

  it('switches layers off before it switches any on', () => {
    // coal-supply-chain clears the OSM network and brings generators up —
    // a story with both halves, so the seam between them is visible.
    applyPreset(presetOf('coal-supply-chain'));
    const firstOn = visibilityCalls.findIndex(([, on]) => on);
    const lastOff = visibilityCalls.map(([, on]) => on).lastIndexOf(false);
    expect(firstOn).toBeGreaterThanOrEqual(0);
    expect(lastOff).toBeGreaterThanOrEqual(0);
    expect(lastOff).toBeLessThan(firstOn);
    expect(visibilityCalls).toContainEqual(['osm-transmission-lines', false]);
    expect(visibilityCalls).toContainEqual(['eia-generators', true]);
  });

  it('carries the fields a preset actually sets, not just the defaults', () => {
    applyPreset(presetOf('columbia-hydro'));
    expect(state.basemap).toBe('hydro');
    expect(state.terrain3d).toBe(true);
    expect(state.hillshade).toBe(true);
    expect([...state.legendFilters.fuel].sort()).toEqual(['hydro', 'pumped_storage']);
    expect([...state.legendFilters.kv].sort()).toEqual(['500-549', '550+']);
    expect(state.layerVisibility['osm-plants-points']).toBe(true);

    applyPreset(presetOf('wecc-paths-and-plans'));
    expect(state.westtecColorBy).toBe('dataset');

    applyPreset(presetOf('wildfires-and-smoke'));
    expect(state.smokeOpacity).toBe(0.6);

    applyPreset(presetOf('live-temperature-grid-load'));
    expect(state.weatherVar).toBe('temp');

  });
});

// ─── 2. The transition — a story never inherits the one before it ─────────────

describe('applying one view after another', () => {
  // No catalogue entry sets all four at once (none sets ogfColorBy at all), so
  // the worst case is built here: two colour-by modes, a smoke opacity and a
  // legend filter, every one of them a value the codec omits at its default.
  const LEAKY: MapExperience['state'] = {
    layersOn: ['ogf-planned-transmission', 'westtec-10yr', 'wildfire-smoke', 'eia-generators'],
    basemap: 'dark',
    legendFilters: { fuel: ['coal'] },
    ogfColorBy: 'status',
    westtecColorBy: 'dataset',
    smokeOpacity: 0.4,
    terrain3d: true,
  };
  // Layers and a basemap only — it speaks for none of the four fields above.
  const PLAIN = 'interconnections-dc-seams';

  it('a view that sets none of them comes out clean after one that sets all', () => {
    applyPreset(presetOf(PLAIN));
    const clean = snapshot();
    // Guards against a vacuous pass: the clean view really is at the defaults.
    expect(clean.ogfColorBy).toBe('region');
    expect(clean.westtecColorBy).toBe('scenario');
    expect(clean.smokeOpacity).toBe(1);
    expect(clean.terrain3d).toBe(false);

    applyPreset(LEAKY);
    expect(state.ogfColorBy).toBe('status');
    expect(state.westtecColorBy).toBe('dataset');
    expect(state.smokeOpacity).toBe(0.4);
    expect([...state.legendFilters.fuel]).toEqual(['coal']);

    applyPreset(presetOf(PLAIN));
    expect(snapshot()).toEqual(clean);
  });

  // Every plain view setting at a value other than its default. Not a catalogue
  // entry: it pairs terrain with the globe.
  it('a preset may name every plain view setting, keeps it on the link and leaves none behind', () => {
    const all: MapExperience['state'] = {
      mwFilter: { min: 2, max: 3000 },
      yearFilter: { enabled: true, year: 1999 },
      ogfColorBy: 'status',
      westtecColorBy: 'dataset',
      weatherVar: 'temp',
      nriHazard: 'WFIR',
      routeConcern: 'land-manager',
      gridHour: Date.UTC(2024, 2, 1, 12),
      gridGroup: 'region',
      gridGlyph: 'disc',
      gridNumbers: false,
      smokeOpacity: 0,
      basemap: 'dark',
      projection: 'globe',
      terrain3d: true,
      buildings3d: true,
      hillshade: true,
      basemapLabels: false,
      region: 'global',
    };
    const expected = {
      mwFilter: { min: 2, max: 3000 },
      yearFilter: { enabled: true, year: 1999 },
      ogfColorBy: 'status',
      westtecColorBy: 'dataset',
      weatherVar: 'temp',
      nriHazard: 'WFIR',
      routeConcern: 'land-manager',
      gridHour: 1709294400000,
      gridGroup: 'region',
      gridGlyph: 'disc',
      gridNumbers: false,
      smokeOpacity: 0,
      basemap: 'dark',
      projection: 'globe',
      terrain3d: true,
      buildings3d: true,
      hillshade: true,
      basemapLabels: false,
      regionScope: 'global',
    };
    applyPreset(presetOf(PLAIN));
    const clean = snapshot();

    applyView(experienceUrlState(all));
    expect(snapshot()).toMatchObject(expected);

    applyPreset(presetOf(PLAIN));
    applyPreset(all);
    expect(snapshot()).toMatchObject(expected);

    applyPreset(presetOf(PLAIN));
    expect(snapshot()).toEqual(clean);
  });

  it('every story in the catalogue leaves the next one clean', () => {
    applyPreset(presetOf(PLAIN));
    const clean = snapshot();
    for (const exp of EXPERIENCES) {
      applyPreset(exp.state);
      applyPreset(presetOf(PLAIN));
      expect(snapshot(), `"${exp.id}" leaked into the next story`).toEqual(clean);
    }
  });
});

// ─── 2b. One view, one URL write ──────────────────────────────────────────────

describe('applyView', () => {
  it('writes the URL once, however many layers it switches', () => {
    let writes = 0;
    const count = () => { writes++; };
    on('url:write', count);
    applyPreset({ layersOn: ['ogf-planned-transmission', 'westtec-10yr', 'wildfire-smoke', 'eia-generators'] });
    expect(visibilityCalls.length).toBeGreaterThan(1);
    expect(writes + writeUrlStateCalls.length).toBe(1);
  });

  it('carries basemap labels: lb=0 turns them off, and Reset (applyView({})) turns them back on', () => {
    applyView(parseUrlState(new URLSearchParams('lb=0')));
    expect(state.basemapLabels).toBe(false);
    expect(formatUrlState(currentView()).join('&')).toContain('lb=0');
    applyView({});
    expect(state.basemapLabels).toBe(true);
    expect(formatUrlState(currentView()).join('&')).not.toContain('lb=');
  });

  it('where and style are replaced wholesale: a following {} leaves both empty, in state and in currentView()', () => {
    const data = {
      where: { 'eia-generators': [{ field: 'sector_name', op: 'in' as const, value: ['Electric Utility'] }] },
      style: { 'osm-generators': { opacity: 0.5 } },
    };
    applyView(data);
    expect(state.where).toEqual(data.where);
    expect(state.styleOverrides).toEqual(data.style);
    expect(state.where).not.toBe(data.where);
    expect(currentView().style).toEqual(data.style);
    expect(currentView().style).not.toBe(state.styleOverrides);
    applyView({ where: undefined });
    expect(state.where).toEqual({});
    expect(state.styleOverrides).toEqual({});
    expect(currentView().where).toEqual({});
    expect(currentView().style).toEqual({});
  });

  it('where and style reach the link only as vx, and only when non-empty', () => {
    expect(formatUrlState(defaultView())).toEqual(formatUrlState({ ...defaultView(), where: {}, style: {} }));
    const parts = formatUrlState({ ...defaultView(), where: { x: [{ field: 'f', op: 'has' }] }, style: { x: { opacity: 0.5 } } });
    expect(parts.map(p => p.split('=')[0])).toEqual(['vx']);
  });

  it('lands a view naming two members of an exclusive group the way seedView does', () => {
    const data = parseUrlState(new URLSearchParams('l=OUT.NRI'));
    seedView(data);
    const seeded = { ...state.layerVisibility };
    seedView({});
    applyView(data);
    expect(state.layerVisibility).toEqual(seeded);
    expect(seeded['odin-outages']).toBe(false);
    expect(seeded['fema-nri']).toBe(true);
  });
});

// ─── 3. Smoke opacity is storable in the `so` param's integer percent ─────────

describe('smokeOpacity', () => {
  it('every catalogue value fits the integer-percent param', () => {
    for (const exp of EXPERIENCES) {
      const so = exp.state.smokeOpacity;
      if (so === undefined) continue;
      expect(Math.round(so * 100) / 100, `"${exp.id}" smokeOpacity ${so}`).toBe(so);
      const data = experienceUrlState(exp.state);
      expect(roundTrip(data).smokeOpacity ?? 1, `"${exp.id}" smokeOpacity`).toBe(so);
    }
  });
});

// ─── 4. applyExperience — the dirty-flag ordering around the apply ────────────

describe('applyExperience', () => {
  it('produces the same state as applying the preset through the codec', () => {
    const exp = EXPERIENCES.find(e => e.id === 'columbia-hydro')!;
    applyPreset(exp.state);
    const direct = snapshot();
    applyExperience(exp.id, 'jump');
    expect(snapshot()).toEqual(direct);
    expect(activeExperienceId()).toBe(exp.id);
  });

  it('holds the story id back until the whole view has landed', () => {
    applyExperience('columbia-hydro');
    // Every write raised while the view is being built sees no active story, so
    // none of them can be read as the reader editing their way out of one. The
    // id goes on only for the final write, which records the fresh snapshot.
    expect(writeUrlStateCalls.length).toBeGreaterThan(0);
    expect(writeUrlStateCalls.slice(0, -1).every(id => id === null)).toBe(true);
    expect(writeUrlStateCalls.at(-1)).toBe('columbia-hydro');
    expect(experienceIsDirty()).toBe(false);
    // No snapshot yet: the next URL write is recorded as the reference point,
    // not compared against one, so it leaves the story clean.
    expect(noteUrlWrite('next-write')).toBe(true);
    expect(experienceIsDirty()).toBe(false);
  });

  it('flies by default and jumps for a cold deep link', () => {
    const map = state.map as unknown as { flyTo: ReturnType<typeof vi.fn>; jumpTo: ReturnType<typeof vi.fn> };
    applyExperience('pacific-hvdc-intertie');
    expect(map.flyTo).toHaveBeenCalledTimes(1);
    applyExperience('pacific-hvdc-intertie', 'jump');
    expect(map.jumpTo).toHaveBeenCalledTimes(1);
  });

  it('keeps an aerial story under the imagery ceiling', () => {
    const aerial = EXPERIENCES.find(e => e.state.basemap === 'aerial');
    if (!aerial) return;
    const map = state.map as unknown as { jumpTo: ReturnType<typeof vi.fn> };
    applyExperience(aerial.id, 'jump');
    expect(map.jumpTo.mock.calls[0][0].zoom).toBeLessThanOrEqual(15.5);
  });

  it('drops a retired slug instead of leaving it on the link', () => {
    beginExperience('retired-story');
    expect(applyExperience('retired-story')).toBeNull();
    expect(activeExperienceId()).toBeNull();
  });
});
