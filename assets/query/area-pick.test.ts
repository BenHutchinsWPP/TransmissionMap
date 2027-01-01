// @vitest-environment jsdom
// area-pick.ts with dataset-query.ts's drawnPieces/pickableLayers, on a stub
// map: tile pieces combined per id, the drawn filters and zoom ranges, layers
// that cannot be picked or read.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { state } from '../state.js';
import { seedView } from '../view-state.js';
import { BASE_LAYER_FILTERS } from '../layers/base-filters.js';
import { pickInRings } from './area-pick.js';
import { drawnPieces, pickableLayers, QUERY_MAX_ROWS } from './dataset-query.js';
import { worldRings } from './shape-pick.js';

const LINES = 'osm-transmission-lines';
const SUBS = 'osm-substations-points';
const EIA = 'eia-generators';

// The drawn square: lng and lat 0 to 10.
const RINGS = worldRings([[0, 0], [10, 0], [10, 10], [0, 10]])!;

type MapLayer = { source: string; sourceLayer?: string; type?: string; minzoom?: number; visibility?: string };
const line = (id: number | undefined, x0: number, x1: number, kv = 345) =>
  ({ type: 'Feature', id, properties: { nominal_kv: kv }, geometry: { type: 'LineString', coordinates: [[x0, 5], [x1, 5]] } }) as GeoJSON.Feature;
const point = (id: number, kv: number) =>
  ({ type: 'Feature', id, properties: { nominal_kv: kv }, geometry: { type: 'Point', coordinates: [5, 5] } }) as GeoJSON.Feature;
const plant = (fid: unknown, x = 5) =>
  ({ type: 'Feature', properties: { fid }, geometry: { type: 'Point', coordinates: [x, 5] } }) as GeoJSON.Feature;

/** Tiles are keyed `source`, or `source/sourceLayer` when both are listed apart. */
function fakeMap(layers: Record<string, MapLayer>, tiles: Record<string, GeoJSON.Feature[]> = {}) {
  state.map = {
    getLayer: (id: string) => layers[id],
    getLayoutProperty: (id: string) => layers[id].visibility,
    getSource: () => ({ setData: vi.fn() }),
    getZoom: () => 4,
    querySourceFeatures: (src: string, o: { sourceLayer?: string } = {}) => tiles[`${src}/${o.sourceLayer}`] ?? tiles[src] ?? [],
    setFilter: vi.fn(),
    on: vi.fn(),
  } as unknown as typeof state.map;
  state.mapReady = true;
}

const HV = `${LINES}-hv`;
const lineLayers = { [HV]: { source: LINES, sourceLayer: 'osm_transmission_lines', type: 'line' } };

function lines(...features: GeoJSON.Feature[]) {
  fakeMap(lineLayers, { [LINES]: features });
  state.layerVisibility[LINES] = true;
}

function plants(features: GeoJSON.Feature[]) {
  state.sourcesData[EIA] = features;
  state.sourcesLoaded[EIA] = true;
  state.layerVisibility[EIA] = true;
}
const plantLayers = { 'eia-gen-circles': { source: EIA, type: 'circle' } };

const highVolts = ['>=', ['get', 'nominal_kv'], 100] as never;
const lowVolts = ['<', ['get', 'nominal_kv'], 100] as never;

beforeEach(() => {
  state.map = null;
  state.mapReady = false;
  state.layerVisibility = {};
  state.legendFilters = {};
  state.layerFilters = {};
  state.genMode = {};
  state.sourcesData = {};
  state.sourcesLoaded = {};
  seedView({});
});
afterEach(() => {
  for (const k of Object.keys(BASE_LAYER_FILTERS)) delete BASE_LAYER_FILTERS[k];
});

describe('tile pieces of one feature', () => {
  it('a piece in and a piece out: touching, not inside, listed once', async () => {
    lines(line(12, 1, 5), line(12, 20, 30));
    expect(await pickInRings(RINGS, 'touching', [LINES])).toEqual({ ids: { [LINES]: [12] }, total: 1, failed: [] });
    expect(await pickInRings(RINGS, 'inside', [LINES])).toEqual({ ids: {}, total: 0, failed: [] });
  });

  it('only the second piece touching: found', async () => {
    lines(line(12, 20, 30), line(12, 1, 5));
    expect((await pickInRings(RINGS, 'touching', [LINES])).ids).toEqual({ [LINES]: [12] });
    expect((await pickInRings(RINGS, 'inside', [LINES])).ids).toEqual({});
  });

  it('inside when every piece is; ids keep the order they were first met; a piece without an id is skipped', async () => {
    lines(line(22, 1, 2), line(undefined, 1, 2), line(12, 3, 4), line(22, 5, 6), line(32, 40, 50));
    expect(await pickInRings(RINGS, 'inside', [LINES])).toEqual({ ids: { [LINES]: [22, 12] }, total: 2, failed: [] });
  });

  it('drawnPieces gives every piece, unmerged, of the ids asked for', async () => {
    lines(line(12, 1, 2), line(22, 1, 2), line(12, 20, 30));
    const r = await drawnPieces(LINES, [12]);
    expect(r.ok && r.result).toEqual([line(12, 1, 2), line(12, 20, 30)]);
  });
});

describe('only what the map draws', () => {
  it('leaves out a feature the where filter hides', async () => {
    lines(line(12, 1, 2, 500), line(22, 1, 2, 230));
    state.where = { [LINES]: [{ field: 'nominal_kv', op: '>=', value: 400 }] };
    expect((await pickInRings(RINGS, 'touching', [LINES])).ids).toEqual({ [LINES]: [12] });
  });

  it('leaves out a feature only an out-of-zoom map layer would draw', async () => {
    BASE_LAYER_FILTERS[`${SUBS}-hv`] = highVolts;
    BASE_LAYER_FILTERS[`${SUBS}-lv`] = lowVolts;
    const at = { source: 'osm', sourceLayer: 'subs', type: 'circle' };
    fakeMap({ [`${SUBS}-hv`]: { ...at, minzoom: 6 }, [`${SUBS}-lv`]: at }, { osm: [point(12, 345), point(22, 69)] });
    state.layerVisibility[SUBS] = true;
    expect((await pickInRings(RINGS, 'touching', [SUBS])).ids).toEqual({ [SUBS]: [22] });
  });

  it('a label layer without a filter lets no filtered feature in', async () => {
    BASE_LAYER_FILTERS[HV] = highVolts;
    fakeMap({ ...lineLayers, [`${LINES}-label`]: { ...lineLayers[HV], type: 'symbol' } },
      { [LINES]: [line(12, 1, 2, 345), line(22, 1, 2, 69)] });
    state.layerVisibility[LINES] = true;
    expect((await pickInRings(RINGS, 'touching', [LINES])).ids).toEqual({ [LINES]: [12] });
  });

  it('tests each source layer with its own map layers\' filters', async () => {
    BASE_LAYER_FILTERS[`${SUBS}-hv`] = highVolts;
    BASE_LAYER_FILTERS[`${SUBS}-lv`] = lowVolts;
    fakeMap({
      [`${SUBS}-hv`]: { source: 'osm', sourceLayer: 'high', type: 'circle' },
      [`${SUBS}-lv`]: { source: 'osm', sourceLayer: 'low', type: 'circle' },
    }, {
      'osm/high': [point(12, 345), point(22, 69)],
      'osm/low': [point(32, 69), point(42, 345)],
    });
    state.layerVisibility[SUBS] = true;
    expect((await pickInRings(RINGS, 'touching', [SUBS])).ids).toEqual({ [SUBS]: [12, 32] });
  });

  it('reads a GeoJSON layer from memory', async () => {
    fakeMap(plantLayers);
    plants([plant('1:1'), plant('2:1', 20), plant('3:1')]);
    expect(await pickInRings(RINGS, 'inside', [EIA])).toEqual({ ids: { [EIA]: ['1:1', '3:1'] }, total: 2, failed: [] });
  });

  it('counts every feature, past the query row cap', async () => {
    fakeMap(plantLayers);
    plants(Array.from({ length: QUERY_MAX_ROWS + 1 }, (_, i) => plant(`${i}:1`)));
    const r = await pickInRings(RINGS, 'touching', [EIA]);
    expect(r.total).toBe(5001);
    expect(r.ids[EIA]).toHaveLength(5001);
  });
});

describe('pickableLayers', () => {
  it('lists the layers on, with a stable id and features drawn at this zoom, in registry order', () => {
    fakeMap({
      ...plantLayers,
      ...lineLayers,
      [`${SUBS}-label`]: { source: 'osm', type: 'symbol' },           // labels only
      [`${SUBS}-hv`]: { source: 'osm', type: 'circle', minzoom: 6 },  // out of zoom
      'nexrad-radar': { source: 'nexrad', type: 'raster' },
      'hifld-substations-hv': { source: 'hifld', type: 'circle' },    // off
    });
    state.layerVisibility = { [EIA]: true, [LINES]: true, [SUBS]: true, 'nexrad-radar': true };
    expect(pickableLayers()).toEqual([LINES, EIA]);
    state.layerVisibility[LINES] = false;
    expect(pickableLayers()).toEqual([EIA]);
  });
});

describe('a layer that is not read', () => {
  it('is named in failed when its read is refused, and the others answer', async () => {
    fakeMap({ ...plantLayers, ...lineLayers });
    plants([plant('1:1')]);
    state.layerVisibility[LINES] = true;
    state.mapReady = false;   // a tiled layer cannot be read, one in memory can
    expect(await pickInRings(RINGS, 'touching', [LINES, EIA])).toEqual({ ids: { [EIA]: ['1:1'] }, total: 1, failed: [LINES] });
  });

  // Catches "Nothing found" said of a layer that is on while its source has not loaded, or did not load.
  it('is named in failed while its map layers wait for their source', async () => {
    plants([plant('1:1')]);
    fakeMap({ [HV]: { ...lineLayers[HV], visibility: 'none' }, ...plantLayers });
    state.layerVisibility[LINES] = true;
    expect(await pickInRings(RINGS, 'touching', [LINES, EIA])).toEqual({ ids: { [EIA]: ['1:1'] }, total: 1, failed: [LINES] });
  });

  it('is named in failed when its read throws', async () => {
    fakeMap({ ...plantLayers, ...lineLayers }, { [LINES]: [null as never] });
    plants([plant('1:1')]);
    state.layerVisibility[LINES] = true;
    expect(await pickInRings(RINGS, 'touching', [LINES, EIA])).toEqual({ ids: { [EIA]: ['1:1'] }, total: 1, failed: [LINES] });
  });

  it('is named in failed when a selection refuses an id it holds', async () => {
    fakeMap({ ...plantLayers, ...lineLayers }, { [LINES]: [line(12, 1, 2)] });
    plants([plant('1:1'), plant(7)]);   // EIA ids are strings
    state.layerVisibility[LINES] = true;
    expect(await pickInRings(RINGS, 'touching', [EIA, LINES])).toEqual({ ids: { [LINES]: [12] }, total: 1, failed: [EIA] });
  });
});
