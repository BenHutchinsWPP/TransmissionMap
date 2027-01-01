// @vitest-environment jsdom
// What the outline filter reads and sets: every fire keeps its outline past the table's row limit, nothing is
// read while the outlines are off or nothing narrows, a file that cannot be read leaves every outline, and a
// production build does none of it. A line in view holds the outlines to its own fires until it is given back.
// Deps: fire-history-outlines.js over the real dataset-query.js, map-layers-conditions.js, base-filters.js.
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import type { FilterSpecification } from 'maplibre-gl';
import { state } from '../state.js';
import { emit } from '../state-bus.js';
import { planFireHistoryFires } from './map-layers-conditions.js';
import { startFireHistoryOutlines, followLine } from './fire-history-outlines.js';
import { registerBaseFilter } from './base-filters.js';
import { layerSourceId } from './layer-source.js';
import { QUERY_MAX_ROWS } from '../query/dataset-query.js';

const LINES = 'fire-history-lines';
const FIRES = 'fire-history-fires';
const FILL = 'fire-history-fires-fill';
const DASHED = 'fire-history-fires-preliminary';

const planned = new Map<string, FilterSpecification | null>();
const filters = new Map<string, unknown>();
const set = vi.fn((id: string, f: unknown) => { filters.set(id, f); });
const fetched = vi.fn(async () => { throw new Error('offline'); });
const row = (n: number): GeoJSON.Feature => ({ type: 'Feature', geometry: { type: 'LineString', coordinates: [[0, 0], [1, 1]] },
  properties: { id: `row-${n}`, fire_id: `fire-${n}`, year: '2020', miles: 1, states: '|OR|' } });
/** The fire ids the fill layer is limited to, or null when it has its planned filter. */
const limit = () => {
  const f = filters.get(FILL) as unknown[] | null;
  return f ? (f[2] as [string, string[]])[1] : null;
};

describe('the outlines of past fires', () => {
  beforeAll(() => {
    state.map = {
      getLayer: (id: string) => ({ id }),
      getFilter: (id: string) => filters.get(id) ?? undefined,
      setFilter: set,
      getSource: () => undefined,
      getZoom: () => 5,
    } as unknown as typeof state.map;
    state.mapReady = true;
    startFireHistoryOutlines();
  });
  beforeEach(() => {
    vi.stubGlobal('fetch', fetched);
    for (const step of planFireHistoryFires()) {
      if (!('layer' in step)) continue;
      const own = (step.layer as { filter?: FilterSpecification }).filter ?? null;
      registerBaseFilter(step.layer.id, own);
      planned.set(step.layer.id, own);
      filters.set(step.layer.id, own);
    }
    Object.assign(state, { where: { [LINES]: [{ field: 'year', op: 'in', value: ['2020'] }] }, area: null, sel: null });
    state.layerVisibility = { [FIRES]: true };
    state.sourcesData = {};
    state.sourcesLoaded = {};
    set.mockClear();
    fetched.mockClear();
  });
  afterEach(() => { followLine(null); vi.unstubAllGlobals(); });

  const land = (features: GeoJSON.Feature[]) => {
    state.sourcesData[layerSourceId(LINES)] = features;
    state.sourcesLoaded[layerSourceId(LINES)] = true;
  };

  it('keeps every fire\'s outline past the table\'s row limit, and sets the same answer once', async () => {
    const n = QUERY_MAX_ROWS + 7;
    land(Array.from({ length: n }, (_, i) => row(i)));
    emit('url:write');
    await vi.waitFor(() => expect(limit()).toHaveLength(n));
    expect(filters.get(DASHED)).toEqual(['all', planned.get(DASHED), filters.get(FILL)]);
    set.mockClear();
    emit('url:write');
    await new Promise(r => setTimeout(r));
    expect(set).not.toHaveBeenCalled();
  });

  it('gives a layer added anew the filter again', async () => {
    land([row(1)]);
    emit('url:write');
    await vi.waitFor(() => expect(limit()).toEqual(['fire-1']));
    filters.set(FILL, planned.get(FILL));
    emit('view:applied');
    await vi.waitFor(() => expect(limit()).toEqual(['fire-1']));
  });

  it('reads nothing while the outlines are off', async () => {
    state.layerVisibility = { [LINES]: true };
    emit('url:write');
    await new Promise(r => setTimeout(r));
    expect(fetched).not.toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled();
  });

  it('reads nothing while nothing narrows the rows', async () => {
    state.where = {};
    state.area = { kind: 'countries', codes: ['USA'] };
    emit('url:write');
    await new Promise(r => setTimeout(r));
    expect(fetched).not.toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled();
  });

  it('shows all outlines when the rows cannot be read', async () => {
    land([row(1)]);
    emit('url:write');
    await vi.waitFor(() => expect(limit()).toEqual(['fire-1']));
    state.sourcesData = {};
    state.sourcesLoaded = {};
    emit('url:write');
    await vi.waitFor(() => expect(filters.get(FILL)).toEqual(planned.get(FILL)));
    expect(filters.get(DASHED)).toEqual(planned.get(DASHED));
    expect(fetched).toHaveBeenCalled();
  });

  const tick = () => new Promise(r => setTimeout(r));
  const years = (...value: string[]) => { state.where = { [LINES]: [{ field: 'year', op: 'in', value }] }; };

  it('holds exactly the line\'s fires with a year on, then gives back the filter there was', async () => {
    land([row(1), row(2)]);
    emit('url:write');
    await vi.waitFor(() => expect(limit()).toEqual(['fire-1', 'fire-2']));
    const before = [filters.get(FILL), filters.get(DASHED)];
    followLine(['fire-7']);
    expect(limit()).toEqual(['fire-7']);
    expect(filters.get(DASHED)).toEqual(['all', planned.get(DASHED), filters.get(FILL)]);
    followLine([]);
    expect(limit()).toEqual([]);
    followLine(null);
    await vi.waitFor(() => expect([filters.get(FILL), filters.get(DASHED)]).toEqual(before));
  });

  it('keeps the line\'s fires while the condition changes, and answers the new one after', async () => {
    land([row(1), { ...row(2), properties: { ...row(2).properties, year: '2019' } }]);
    followLine(['fire-7']);
    years('2019');
    emit('url:write');
    await tick();
    expect(limit()).toEqual(['fire-7']);
    followLine(null);
    await vi.waitFor(() => expect(limit()).toEqual(['fire-2']));
  });

  it('keeps an answer still under way from overwriting the line\'s fires', async () => {
    land([row(1)]);
    emit('url:write');   // asked, not yet answered
    followLine(['fire-7']);
    await new Promise(r => setTimeout(r, 20));
    expect(limit()).toEqual(['fire-7']);
  });

  it('gives an outline layer that is off its planned filter back', () => {
    state.layerVisibility = {};
    followLine(['fire-7']);
    followLine(null);
    expect(filters.get(FILL)).toEqual(planned.get(FILL));
    expect(filters.get(DASHED)).toEqual(planned.get(DASHED));
  });

  it('does nothing in a production build', async () => {
    vi.stubEnv('DEV', false);
    vi.resetModules();
    try {
      const bus = await import('../state-bus.js');
      const heard = vi.spyOn(bus, 'on');
      (await import('./fire-history-outlines.js')).startFireHistoryOutlines();
      expect(heard).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });
});
