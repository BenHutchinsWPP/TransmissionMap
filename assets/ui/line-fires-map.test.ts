// @vitest-environment jsdom
// The chosen line's fires on the map, over a stub map that records layers, sources and filters and the real placing
// (lines/line-fires.ts), outline filter and pointer input: where the burned parts lie, their labels, whose outlines
// show with the Past outlines on or off, pointing both ways, and that nothing is left behind.
// Deps: line-fires-map.ts, lines/line-fires.ts, layers/fire-history-outlines.ts, map-input.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { state } from '../state.js';
import { emit } from '../state-bus.js';
import { initMapInput, resetMapInput } from '../map-input.js';
import { lineFires, type FireRow, type FireWay } from '../lines/line-fires.js';
import { assembleWays } from '../lines/along.js';
import type { LineMarks } from './line-fires-section.js';

const calls = vi.hoisted(() => ({ load: vi.fn(async () => {}), pointed: vi.fn() }));
vi.mock('../layers/layer-data.js', async original => ({ ...await original<object>(), loadSource: calls.load }));
vi.mock('./line-fires-section.js', () => ({ pointFires: calls.pointed }));

const { showLineFires, pointOutline, partLabel } = await import('./line-fires-map.js');

const FIRES = 'fire-history-fires';
const PAST_FILL = 'fire-history-fires-fill';

interface Layer { id: string; source: string; filter?: unknown }
let layers: Layer[], sources: Map<string, unknown>, handlers: Record<string, (e?: unknown) => void>;
let under: string[];                 // the fire ids found at any point
let asked: string[][];               // the layers of each query
const setFilter = vi.fn((id: string, f: unknown) => { layers.find(l => l.id === id)!.filter = f; });
const layer = (id: string) => layers.find(l => l.id === id);
const order = () => layers.map(l => l.id);
/** The fire ids a layer's filter admits. */
const ids = (id: string) => {
  const f = layer(id)!.filter as unknown[];
  return ((f[0] === 'all' ? f[2] : f) as [string, unknown, [string, string[]]])[2][1];
};

beforeEach(() => {
  sources = new Map<string, unknown>([[FIRES, {}]]);
  layers = [PAST_FILL, 'lt-line-casing', 'lt-line', 'lt-span', 'lt-pts'].map(id => ({ id, source: id }));
  handlers = {};
  under = [];
  asked = [];
  state.map = {
    getSource: (id: string) => sources.has(id) ? { setData: (d: unknown) => sources.set(id, d) } : undefined,
    addSource: (id: string, spec: { data: unknown }) => sources.set(id, spec.data),
    removeSource: (id: string) => sources.delete(id),
    getLayer: layer,
    addLayer: (spec: Layer, before?: string) => { layers.splice(before ? order().indexOf(before) : layers.length, 0, { ...spec }); },
    removeLayer: (id: string) => { layers = layers.filter(l => l.id !== id); },
    getFilter: (id: string) => layer(id)?.filter,
    setFilter,
    queryRenderedFeatures: (_: unknown, opts: { layers: string[] }) => {
      asked.push(opts.layers);
      return under.map(fire_id => ({ properties: { fire_id } }));
    },
    on: (name: string, fn: (e?: unknown) => void) => { handlers[name] = fn; },
  } as unknown as typeof state.map;
  initMapInput();
  state.layerVisibility = {};
  state.sourcesData = {};
  state.sourcesLoaded = { [FIRES]: true };
  state.where = {};
  vi.clearAllMocks();
});
afterEach(() => { showLineFires(null); resetMapInput(); state.map = null; });

// Two ways on the equator, the second stored backwards: 0.1° each, end A at longitude 0.
const way = (fid: number, rev: boolean, from: number, to: number): FireWay =>
  ({ fid, rev, geometry: { type: 'LineString', coordinates: [[from, 0], [to, 0]] }, nominal_kv: 230, is_undergrnd: 0, countries: '|USA|' });
const WAYS = [way(1, false, 0, 0.1), way(2, true, 0.2, 0.1)];
const fire = (line_id: string, fire_id: string, year: string, spans: [number, number][]): FireRow =>
  ({ line_id, fire_id, fire: fire_id, year, spans });
// Way 2 is measured from its own first vertex at longitude 0.2: its 0 to 0.25 lies at 0.175 to 0.2.
const ROWS = [fire('1', 'rim', '2014', [[0.2, 0.5]]), fire('1', 'early', '2001', [[0.4, 0.6]]), fire('2', 'late', '2020', [[0, 0.25]])];

function marks(flip = false, rows = ROWS): LineMarks {
  const r = lineFires(WAYS, rows, { flip, lineDate: 'd', historyDate: 'd' });
  const whole = assembleWays(WAYS);
  if (!r.ok || !whole.ok) throw new Error('not placed');
  return { line: flip ? [...whole.line].reverse() : whole.line, parts: r.all.bars, fires: r.fires,
    fireIds: r.fires.map(f => f.fire_id).sort() };
}
const features = (id: string) => (sources.get(id) as GeoJSON.FeatureCollection).features;
/** Each burned part's end longitudes, west first. */
const drawn = () => features('lt-burned').map(f => {
  const c = (f.geometry as GeoJSON.LineString).coordinates;
  return [c[0][0], c[c.length - 1][0]].sort((a, b) => a - b).map(x => Math.round(x * 1e4) / 1e4);
}).sort((a, b) => a[0] - b[0]);

describe('the chosen line\'s fires on the map', () => {
  it('draws the burned parts where the All years bars are, flipped too, between the line and the span', () => {
    showLineFires(marks());
    expect(drawn()).toEqual([[0.02, 0.06], [0.175, 0.2]]);
    expect(features('lt-burned-label').map(f => f.properties!.label)).toEqual(['2001, 2014', '2020']);
    const o = order();
    expect(o.indexOf('lt-burned')).toBeGreaterThan(o.indexOf('lt-line'));
    expect(o.indexOf('lt-burned')).toBeLessThan(o.indexOf('lt-span'));
    showLineFires(marks(true));
    expect(drawn()).toEqual([[0.02, 0.06], [0.175, 0.2]]);
  });

  it('labels a part with its years, and past four years with the number of fires', () => {
    const part = { from: 0, to: 10 };
    const at = (...years: string[]) => years.map(year => ({ year, bars: [{ from: 5, to: 8 }] }));
    expect(partLabel(part, [...at('2014'), { year: '1999', bars: [{ from: 20, to: 30 }] }])).toBe('2014');
    expect(partLabel(part, at('2020', '2001', '2014', '2009'))).toBe('2001, 2009, 2014, 2020');
    expect(partLabel(part, at('2020', '2001', '2014', '2009', '1990'))).toBe('5 fires, 1990 to 2020');
    expect(partLabel(part, at('2020', '2001', '2014', '2009', '2009'))).toBe('2001, 2009, 2014, 2020');
  });

  it('with the Past outlines on, limits that layer and adds no outline layer of its own', () => {
    state.layerVisibility = { [FIRES]: true };
    showLineFires(marks());
    expect(ids(PAST_FILL)).toEqual(['early', 'late', 'rim']);
    expect(order().filter(id => id.startsWith('lt-fires-'))).toEqual([]);
    expect(layer('lt-fire-hot')).toBeDefined();
  });

  it('with them off, outlines the line\'s fires from the file in memory, under the line', () => {
    showLineFires(marks());
    expect(ids('lt-fires-fill')).toEqual(['early', 'late', 'rim']);
    expect(ids('lt-fires-preliminary')).toEqual(['early', 'late', 'rim']);
    expect(layer('lt-fires-fill')!.source).toBe(FIRES);
    expect(order().indexOf('lt-fire-hot')).toBeGreaterThan(order().indexOf('lt-fires-preliminary'));
    expect(order().indexOf('lt-fire-hot')).toBeLessThan(order().indexOf('lt-line-casing'));
    showLineFires(marks(false, ROWS.slice(0, 1)));
    expect(ids('lt-fires-fill')).toEqual(['rim']);
  });

  it('with them off and the file not in memory, outlines nothing and fetches nothing', () => {
    state.sourcesLoaded = {};
    const fetched = vi.fn();
    vi.stubGlobal('fetch', fetched);
    showLineFires(marks());
    expect(order().filter(id => id.startsWith('lt-fire'))).toEqual([]);
    expect(calls.load).not.toHaveBeenCalled();
    expect(fetched).not.toHaveBeenCalled();
    state.sourcesLoaded = { [FIRES]: true };
    emit('layer:data', { id: FIRES });
    expect(ids('lt-fires-fill')).toEqual(['early', 'late', 'rim']);
    vi.unstubAllGlobals();
  });

  it('takes over the outlines when Past is switched off while the line is shown, and hands them back', () => {
    state.layerVisibility = { [FIRES]: true };
    showLineFires(marks());
    state.layerVisibility = {};
    emit('layer:visibility', { id: FIRES, visible: false });
    expect(ids('lt-fires-fill')).toEqual(['early', 'late', 'rim']);
    expect(order().indexOf('lt-fires-fill')).toBeLessThan(order().indexOf('lt-fire-hot'));
    state.layerVisibility = { [FIRES]: true };
    emit('layer:visibility', { id: FIRES, visible: true });
    expect(layer('lt-fires-fill')).toBeUndefined();
  });

  it('brings out a bar\'s fire, setting the filter only on a change', () => {
    showLineFires(marks());
    pointOutline(['rim']);
    pointOutline(['rim']);
    expect(ids('lt-fire-hot')).toEqual(['rim']);
    expect(setFilter.mock.calls.filter(c => c[0] === 'lt-fire-hot')).toHaveLength(1);
    pointOutline([]);
    expect(ids('lt-fire-hot')).toEqual([]);
  });

  it.each([['the Past outlines', true, PAST_FILL], ['its own outlines', false, 'lt-fires-fill']])(
    'brings out the bar of an outline pointed at among %s', (_, past, queried) => {
      state.layerVisibility = { [FIRES]: past };
      showLineFires(marks());
      const move = () => handlers.mousemove({ point: { x: 1, y: 1 } });
      under = ['rim', 'early', 'rim'];
      move();
      move();
      expect(asked[0]).toEqual([queried]);
      expect(calls.pointed.mock.calls).toEqual([[['early', 'rim']]]);
      expect(ids('lt-fire-hot')).toEqual(['early', 'rim']);
      handlers.mouseout();
      expect(calls.pointed).toHaveBeenLastCalledWith([]);
      expect(ids('lt-fire-hot')).toEqual([]);
    });

  it('keeps the bar of the outline pointed at marked through a redraw, and drops a fire the new scope has not', () => {
    showLineFires(marks());
    under = ['late', 'rim'];
    handlers.mousemove({ point: { x: 1, y: 1 } });
    calls.pointed.mockClear();
    showLineFires(marks(false, ROWS.slice(0, 1)));
    expect(calls.pointed.mock.calls).toEqual([[['rim']]]);
    expect(ids('lt-fire-hot')).toEqual(['rim']);
  });

  it('leaves nothing behind: every layer, source, subscription and filter', () => {
    showLineFires(marks());
    showLineFires(null);
    showLineFires(null);
    expect(order()).toEqual([PAST_FILL, 'lt-line-casing', 'lt-line', 'lt-span', 'lt-pts']);
    expect([...sources.keys()]).toEqual([FIRES]);
    expect(layer(PAST_FILL)!.filter ?? null).toBeNull();
    under = ['rim'];
    calls.pointed.mockClear();
    handlers.mousemove({ point: { x: 1, y: 1 } });
    emit('layer:visibility', { id: FIRES, visible: false });
    expect(asked).toEqual([]);
    expect(calls.pointed).not.toHaveBeenCalled();
    expect(order().filter(id => id.startsWith('lt-fire'))).toEqual([]);
  });
});
