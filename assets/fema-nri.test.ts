// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { state as StateSingleton } from './state.js';

const TABLE = {
  version: 'December 2025',
  hazards: ['RISK', 'WFIR'],
  counties: { '06007': [96.2, 4, 99.7, 5] },
};

// vi.resetModules() gives fema-nri.js its own state.js singleton, so state and
// diag-log are re-imported in the same reset module graph.
async function setup() {
  const { state } = await import('./state.js');
  const handlers: Record<string, () => void> = {};
  const map = {
    on: vi.fn((ev: string, fn: () => void) => { handlers[ev] = fn; }),
    getSource: vi.fn(() => ({})),
    setFeatureState: vi.fn(),
  };
  state.map = map as unknown as typeof StateSingleton.map;
  state.layerVisibility = { 'fema-nri': true };
  state.nriHazard = 'RISK';
  const nri = await import('./fema-nri.js');
  const diag = await import('./diag-log.js');
  nri.initFemaNri();
  handlers.idle();
  await vi.waitFor(() => expect(map.setFeatureState).toHaveBeenCalled());
  return { map, nri, diag, state, handlers };
}

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => TABLE })));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('fema-nri applyJoin', () => {
  it('joins the selected hazard and the composite', async () => {
    const { map, nri } = await setup();
    nri.setNriHazard('WFIR');
    expect(map.setFeatureState).toHaveBeenLastCalledWith(
      { source: 'county_boundaries', sourceLayer: 'county_boundaries', id: '06007' },
      { nri_r: 5, nri_s: 99.7, nri_cr: 4, nri_cs: 96.2 },
    );
  });

  it('writes a hazard picked while the layer is off once, on the idle after it is switched on', async () => {
    const { map, nri, state, handlers } = await setup();
    map.setFeatureState.mockClear();
    state.layerVisibility = { 'fema-nri': false };
    nri.setNriHazard('WFIR');
    handlers.idle();
    expect(map.setFeatureState).not.toHaveBeenCalled();
    state.layerVisibility = { 'fema-nri': true };
    handlers.idle();
    handlers.idle();
    expect(map.setFeatureState.mock.calls).toEqual([[
      { source: 'county_boundaries', sourceLayer: 'county_boundaries', id: '06007' },
      { nri_r: 5, nri_s: 99.7, nri_cr: 4, nri_cs: 96.2 },
    ]]);
  });

  it('writes the join again on the first idle after a WebGL context restore', async () => {
    const { map, handlers } = await setup();
    map.setFeatureState.mockClear();
    handlers.webglcontextrestored?.();
    expect(map.setFeatureState).not.toHaveBeenCalled();   // the rebuilt style is not loaded yet
    handlers.idle();
    handlers.idle();
    expect(map.setFeatureState).toHaveBeenCalledTimes(1);
  });

  it('paints nothing and logs once when the selected hazard is missing from the table', async () => {
    const { map, nri, diag } = await setup();
    nri.setNriHazard('HRCN');
    nri.setNriHazard('HRCN');
    expect(map.setFeatureState).toHaveBeenLastCalledWith(
      { source: 'county_boundaries', sourceLayer: 'county_boundaries', id: '06007' },
      { nri_r: null, nri_s: null, nri_cr: 4, nri_cs: 96.2 },
    );
    expect(diag.getDiagLog().filter(e => String(e.detail).includes('HRCN'))).toHaveLength(1);
  });
});
