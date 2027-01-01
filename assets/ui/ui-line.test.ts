// @vitest-environment jsdom
// The Line tab's fault locator over a stubbed reader and map: the chain's ends
// and notes, a pin from each end, the refusals, a distance kept while it is typed, and the lt- layers added and removed;
// opened from the wildfire Past view, the order of its sections, the failed read and the way back to the table;
// the Past outlines held to the line's fires while the tab is in view, over the real fire-history-outlines.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installDrawerEnv, resetDrawerEnv } from './test-drawer-env.js';
import { state } from '../state.js';
import { emit } from '../state-bus.js';
import { t } from '../../src/i18n/index.js';
import { setUnits, DEFAULT_UNITS } from '../../src/units.js';
import cases from '../feature-names.cases.json';
import type { Chain, LineOutcome, IdxRow } from '../lines/line-read.js';

const reader = vi.hoisted(() => ({
  chain: null as unknown as LineOutcome<Chain>,
  idx: null as unknown as LineOutcome<IdxRow>,
}));
vi.mock('../lines/line-read.js', () => ({
  chainGeometry: vi.fn(async () => reader.chain),
  lookup: vi.fn(async () => reader.idx),
}));
const ways = vi.hoisted(() => ({ answer: { ok: false, reason: 'failed' } as unknown }));
vi.mock('../lines/way-records.js', () => ({ wayRecords: vi.fn(async () => ways.answer) }));

const subs = vi.hoisted(() => ({ features: [] as GeoJSON.Feature[] }));
vi.mock('../layers/layer-data.js', async () => {
  const { state } = await import('../state.js');
  return {
    loadFeatures: vi.fn(async (id: string) => id === 'hifld-substations' ? subs.features : state.sourcesData[id] ?? []),
    loadSource: async (id: string) => { state.sourcesLoaded[id] = true; },
  };
});

vi.mock('./wildfire-open.js', () => ({ openWildfireView: vi.fn(async () => {}) }));

const { loadFeatures } = await import('../layers/layer-data.js');
const { openLineTools } = await import('./ui-line.js');
const { closeLine, linePanel } = await import('./drawer-test-names.js');
const { bindTable, openPane } = await import('./drawer.js');
const { openWildfireView } = await import('./wildfire-open.js');
const { startFireHistoryOutlines } = await import('../layers/fire-history-outlines.js');
const { layerSourceId } = await import('../layers/layer-source.js');

// Two ways on the equator, the second drawn backwards: 0.1° each.
const DEG_M = 6371.0088e3 * Math.PI / 180;
const CHAIN: Chain = {
  chain: 7, startSub: 12342, endSub: null, snapshot: '2026-11-30',
  ways: [
    { fid: 102, rev: false, length_km: 0.1 * DEG_M / 1000, geometry: { type: 'LineString', coordinates: [[0, 0], [0.1, 0]] } },
    { fid: 202, rev: true, length_km: 0.1 * DEG_M / 1000, geometry: { type: 'LineString', coordinates: [[0.2, 0], [0.1, 0]] } },
  ],
};

let sources: Map<string, unknown>, layers: Map<string, unknown>, filters: Map<string, unknown>;
const PAST = ['fire-history-fires-fill', 'fire-history-fires-preliminary'];
function stubMap() {
  sources = new Map(); layers = new Map(); filters = new Map();
  Object.assign(state.map!, {
    getSource: (id: string) => sources.has(id) ? { setData: (d: unknown) => sources.set(id, d) } : undefined,
    addSource: (id: string, spec: { data: unknown }) => sources.set(id, spec.data),
    removeSource: (id: string) => sources.delete(id),
    getLayer: (id: string) => layers.get(id) ?? (PAST.includes(id) ? { id } : undefined),
    getFilter: (id: string) => filters.get(id),
    setFilter: (id: string, f: unknown) => filters.set(id, f),
    addLayer: (spec: { id: string }) => layers.set(spec.id, spec),
    removeLayer: (id: string) => layers.delete(id),
    querySourceFeatures: () => [],
  });
}

const panel = () => linePanel().textContent ?? '';
const flush = () => new Promise(r => setTimeout(r, 0));
async function locate(a: string, b: string) {
  (linePanel().querySelector('#lt-da') as HTMLInputElement).value = a;
  (linePanel().querySelector('#lt-db') as HTMLInputElement).value = b;
  linePanel().querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
}

beforeEach(() => {
  installDrawerEnv();
  stubMap();
  setUnits({ ...DEFAULT_UNITS, distance: 'km' });
  reader.chain = { ok: true, result: CHAIN };
  reader.idx = { ok: true, result: { row: 1, length_km: 0.1, chain: 7, circuits: 2 } };
  delete state.sourcesLoaded['fire-history-lines'];
  ways.answer = { ok: false, reason: 'failed' };
});
afterEach(() => { closeLine(); resetDrawerEnv(); setUnits(DEFAULT_UNITS); });

const osm = { layerId: 'osm-transmission-lines', fid: 102, properties: { name: 'Test 500', nominal_kv: 500 } };

describe('the Line tab', () => {
  it('shows the chain, its ends and the notes', async () => {
    await openLineTools(osm);
    await flush();
    const txt = panel();
    expect(txt).toContain('Test 500');
    expect(txt).toContain('The whole chain: 2 ways');
    expect(txt).toContain('substation (OSM way 1234)');
    expect(txt).toMatch(/End B: the chain ends at a branch/);
    expect(txt).toContain('This line carries 2 circuits');
    expect([...layers.keys()].every(id => id.startsWith('lt-'))).toBe(true);
    expect([...sources.keys()].sort()).toEqual(['lt-line', 'lt-pts', 'lt-span']);
  });

  it('puts Recorded fires before the profile for an OSM line, and keeps typed distances through its press', async () => {
    await openLineTools(osm);
    await flush();
    const fires = linePanel().querySelector('.lt-fires')!;
    expect(fires.previousElementSibling!.className).toBe('lt-grid');
    expect(fires.nextElementSibling!.className).toBe('lt-profile');
    (linePanel().querySelector('#lt-da') as HTMLInputElement).value = '7';
    fires.querySelector<HTMLButtonElement>('.lt-fires-show')!.click();
    await flush();
    expect(fires.textContent).toContain(t('wf.line.failed'));
    expect(fires.textContent).toContain('Lines as mapped in Nov 2026');
    expect((linePanel().querySelector('#lt-da') as HTMLInputElement).value).toBe('7');
  });

  const order = () => [...linePanel().querySelector('.lt')!.children].map(e => e.className.split(' ').at(-1));

  it('from the Past view stands Recorded fires under the title, already pressed, with the profile last', async () => {
    await openLineTools(osm);
    await flush();
    expect(order()).toEqual(['lt-head', 'lt-grid', 'lt-fires', 'lt-profile']);
    closeLine();
    await openLineTools({ ...osm, fromPast: true });
    await flush();
    expect(order()).toEqual(['lt-back', 'lt-head', 'lt-fires', 'lt-grid', 'lt-profile']);
    expect(linePanel().querySelector('.lt-fires-show')).toBeNull();
    closeLine();
    delete state.sourcesLoaded['fire-history-lines'];
    await openLineTools(osm);   // the popup's Line tools, after
    await flush();
    expect(order()).toEqual(['lt-head', 'lt-grid', 'lt-fires', 'lt-profile']);
    expect(linePanel().querySelector('.lt-fires-show')).not.toBeNull();
  });

  it('from the Past view says the fire history did not load of a line that cannot be read', async () => {
    reader.chain = { ok: false, reason: 'offline' };
    await openLineTools({ ...osm, fromPast: true });
    await flush();
    const said = [...linePanel().querySelectorAll('.lt-back, .lt-sub, .lt-refuse')].map(e => e.textContent);
    expect(said.slice(0, 3)).toEqual([t('wf.line.back'), t('wf.line.title'), t('wf.line.failed')]);
    expect(said[3]).toMatch(/needs the line's full geometry/);
  });

  it('has no Recorded fires for a HIFLD line', async () => {
    await openLineTools({ layerId: 'hifld-transmission-lines', fid: 102, properties: {} });
    await flush();
    expect(linePanel().querySelector('.lt-profile')).not.toBeNull();
    expect(linePanel().querySelector('.lt-fires')).toBeNull();
  });

  it('shows the voltage in its head only where it is known', async () => {
    const head = () => linePanel().querySelector('.lt-head')!.textContent;
    await openLineTools(osm);
    expect(head()).toContain('500 kV');
    await openLineTools({ ...osm, properties: { name: 'Unknown', nominal_kv: -1 } });
    expect(head()).toContain('Unknown');
    expect(head()).not.toContain('kV');
  });

  it('titles a HIFLD line by its picker name, or as a HIFLD line where it has none', async () => {
    const rows = cases.picker.filter(r => r.layer.startsWith('hifld-transmission-lines-'));
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) {
      await openLineTools({ layerId: 'hifld-transmission-lines', fid: 102, properties: r.properties });
      expect(linePanel().querySelector('.lt-title')!.textContent, r.case).toBe(r.nameless ? t('popup.hifldTransmissionLine') : r.after);
    }
  });

  it('places a pin from each end on the true geometry, consistent with the length', async () => {
    await openLineTools(osm);
    await flush();
    await locate('5', '5');
    const pins = (sources.get('lt-pts') as GeoJSON.FeatureCollection).features.filter(f => f.properties!.kind === 'pin');
    expect(pins).toHaveLength(2);
    const [a, b] = pins.map(f => (f.geometry as GeoJSON.Point).coordinates);
    expect(a[0]).toBeCloseTo(5000 / DEG_M, 9);
    expect(b[0]).toBeCloseTo(0.2 - 5000 / DEG_M, 9);
    expect(panel()).toContain(`Gap between the pins: ${((0.2 * DEG_M - 10_000) / 1000).toFixed(2)} km`);
    expect((sources.get('lt-span') as GeoJSON.FeatureCollection).features).toHaveLength(2);
  });

  it('refuses a distance longer than the line', async () => {
    await openLineTools(osm);
    await flush();
    await locate('50', '');
    expect(panel()).toMatch(/50\.00 km from end A is longer than the line \(22\.24 km\)/);
  });

  it('refuses when the full geometry cannot be read, and draws nothing', async () => {
    reader.chain = { ok: false, reason: 'offline' };
    await openLineTools(osm);
    await flush();
    expect(panel()).toMatch(/needs the line's full geometry/);
    expect(sources.size).toBe(0);
  });

  it('refuses ways that do not meet, and draws the pieces', async () => {
    reader.chain = { ok: true, result: { ...CHAIN, ways: [CHAIN.ways[0], { ...CHAIN.ways[1], geometry: { type: 'LineString', coordinates: [[0.3, 0], [0.2, 0]] } }] } };
    await openLineTools(osm);
    await flush();
    expect(panel()).toContain('2 pieces that do not meet');
    const line = (sources.get('lt-line') as GeoJSON.FeatureCollection).features[0].geometry as GeoJSON.MultiLineString;
    expect(line.coordinates).toHaveLength(2);
  });

  const hifld = { layerId: 'hifld-transmission-lines', fid: 102, properties: { SUB_1: 'NORTH', SUB_2: 'TAP123', VOLTAGE: 345 } };
  const sub = (name: string, x: number): GeoJSON.Feature => ({ type: 'Feature', properties: { name }, geometry: { type: 'Point', coordinates: [x, 0.001] } });

  it('names HIFLD ends from SUB_1 / SUB_2, placed by the substations of those names, and removes its layers on close', async () => {
    reader.chain = { ok: true, result: { chain: -1, startSub: null, endSub: null, snapshot: null, ways: [CHAIN.ways[0]] } };
    reader.idx = { ok: true, result: { row: 1, length_km: 0.1, chain: -1, circuits: -1 } };
    subs.features = [sub('North', 0.1), sub('Tap123', 0)];   // the substations file is title case   // SUB_1 at the geometry's far end
    await openLineTools(hifld);
    await flush();
    expect(panel()).toContain('Distance from A (NORTH)');
    expect(panel()).toContain('Distance from B (TAP123)');
    expect(panel()).toContain('matched to HIFLD substations by name');
    expect(panel()).not.toContain('Measure along');
    await locate('1', '');
    const pin = (sources.get('lt-pts') as GeoJSON.FeatureCollection).features.find(f => f.properties!.kind === 'pin')!;
    expect((pin.geometry as GeoJSON.Point).coordinates[0]).toBeCloseTo(0.1 - 1000 / DEG_M, 9);
    closeLine();
    expect(layers.size + sources.size).toBe(0);
  });

  it('says when HIFLD ends cannot be placed, and Swap turns the line round', async () => {
    reader.chain = { ok: true, result: { chain: -1, startSub: null, endSub: null, snapshot: null, ways: [CHAIN.ways[0]] } };
    reader.idx = { ok: true, result: { row: 1, length_km: 0.1, chain: -1, circuits: -1 } };
    subs.features = [];
    await openLineTools(hifld);
    await flush();
    expect(panel()).toContain('A and B may be swapped');
    const a0 = (sources.get('lt-pts') as GeoJSON.FeatureCollection).features.find(f => f.properties!.label === 'A')!;
    expect((a0.geometry as GeoJSON.Point).coordinates).toEqual([0, 0]);
    (linePanel().querySelector('.lt-swap') as HTMLButtonElement).click();
    const a1 = (sources.get('lt-pts') as GeoJSON.FeatureCollection).features.find(f => f.properties!.label === 'A')!;
    expect((a1.geometry as GeoJSON.Point).coordinates).toEqual([0.1, 0]);
  });

  it('keeps a distance being typed, and its focus, when the substations arrive; Clear and a unit change empty it', async () => {
    emit('units:changed');
    reader.chain = { ok: true, result: { chain: -1, startSub: null, endSub: null, snapshot: null, ways: [CHAIN.ways[0]] } };
    let arrive!: () => void;
    vi.mocked(loadFeatures).mockImplementationOnce(() => new Promise((res) => { arrive = () => res(subs.features); }));
    void openLineTools(hifld);
    await flush();
    expect(panel()).toContain(t('line.hifldPending'));
    const field = () => linePanel().querySelector<HTMLInputElement>('#lt-da')!;
    field().value = '12.4';
    field().focus();
    arrive();
    await flush();
    expect(panel()).not.toContain(t('line.hifldPending'));
    expect(field().value).toBe('12.4');
    expect(document.activeElement).toBe(field());
    linePanel().querySelector<HTMLButtonElement>('.lt-clear')!.click();
    expect(field().value).toBe('');
    field().value = '3';
    setUnits({ ...DEFAULT_UNITS, distance: 'km', elevation: DEFAULT_UNITS.elevation === 'm' ? 'ft' : 'm' });
    emit('units:changed');
    expect(field().value).toBe('3');
    setUnits({ ...DEFAULT_UNITS, distance: 'mi' });
    emit('units:changed');
    expect(field().value).toBe('');
  });

  // Past on with the year 2020 pressed: its outlines are those of fire-1 and fire-2.
  async function pastWithAYear() {
    const rows = [['102', 'fire-1', '2020'], ['999', 'fire-2', '2020'], ['202', 'fire-3', '2019']].map(([line_id, fire_id, year]) =>
      ({ type: 'Feature' as const, geometry: { type: 'LineString' as const, coordinates: [[0, 0], [1, 1]] },
        properties: { id: fire_id, line_id, fire_id, year, fire: fire_id, spans: [[0.2, 0.5]], lines_date: CHAIN.snapshot, miles: 1, states: '|OR|' } }));
    const line = { nominal_kv: 230, is_undergrnd: 0, countries: '|USA|' };
    ways.answer = { ok: true, snapshot: CHAIN.snapshot, records: new Map([['102', line], ['202', line]]) };
    state.sourcesData[layerSourceId('fire-history-lines')] = rows;
    state.layerVisibility['fire-history-fires'] = true;
    state.where = { 'fire-history-lines': [{ field: 'year', op: 'in', value: ['2020'] }] };
    state.mapReady = true;
    startFireHistoryOutlines();
    emit('view:applied');
    await vi.waitFor(() => expect(shown()).toEqual(['fire-1', 'fire-2']));
  }
  const shown = () => (filters.get(PAST[0]) as [string, unknown, [string, string[]]] | undefined)?.[2][1];
  const marked = () => sources.has('lt-burned');
  const past = async () => vi.waitFor(() => { expect(shown()).toEqual(['fire-1', 'fire-2']); expect(marked()).toBe(false); });
  const line = () => vi.waitFor(() => { expect(shown()).toEqual(['fire-1', 'fire-3']); expect(marked()).toBe(true); });

  it('holds the outlines to the line\'s fires until the tab closes or takes another line', async () => {
    await pastWithAYear();
    await openLineTools({ ...osm, fromPast: true });
    await line();
    closeLine();
    await past();
    await openLineTools({ ...osm, fromPast: true });
    await line();
    await openLineTools({ layerId: 'hifld-transmission-lines', fid: 102, properties: {} });
    await past();
    state.where = {};
    delete state.layerVisibility['fire-history-fires'];
  });

  it('writes the fires\' sizes in the area unit just chosen, and keeps what is typed', async () => {
    setUnits(DEFAULT_UNITS);
    emit('units:changed');
    await pastWithAYear();
    for (const f of state.sourcesData[layerSourceId('fire-history-lines')] as GeoJSON.Feature[]) f.properties!.fire_acres = 1000;
    await openLineTools({ ...osm, fromPast: true });
    await line();
    const title = () => linePanel().querySelector<HTMLElement>('[data-fire="fire-1"] .lt-fires-label')!.title;
    expect(title()).toContain('acres');
    linePanel().querySelector<HTMLInputElement>('#lt-da')!.value = '3';
    setUnits({ ...DEFAULT_UNITS, area: 'ha' });
    emit('units:changed');
    expect(title()).toContain('405 ha');
    expect(linePanel().querySelector<HTMLInputElement>('#lt-da')!.value).toBe('3');
    setUnits(DEFAULT_UNITS);
    emit('units:changed');
    closeLine();
    state.where = {};
    delete state.layerVisibility['fire-history-fires'];
  });

  // Last: they bind a stand-in table to the drawer.
  it('gives the outlines back behind another tab, and shows the marks again on return', async () => {
    bindTable({ isOpen: () => true, onShow: vi.fn(), focusTarget: () => null, close: vi.fn(() => null),
      sizePromptPending: () => false, mount: vi.fn() });
    openPane('table');
    const drawer = document.querySelector<HTMLElement>('.table-drawer')!;
    drawer.dataset.layer = 'fire-history-lines';
    await pastWithAYear();
    state.layerVisibility['fire-history-lines'] = true;
    await openLineTools({ ...osm, fromPast: true });
    await line();
    const tab = (id: string) => document.getElementById(id)!.click();
    linePanel().querySelector<HTMLButtonElement>('.lt-back')!.click();
    await past();
    expect(layers.has('lt-line')).toBe(true);
    tab('td-tab-line');
    await line();
    tab('td-tab');
    await past();
    tab('td-tab-line');
    await line();
    state.where = {};
    delete state.layerVisibility['fire-history-fires'];
    delete state.layerVisibility['fire-history-lines'];
  });

  // It binds a stand-in table to the drawer.
  it('goes back to the table behind it, neither closing nor reopening it', async () => {
    const table = { isOpen: () => true, onShow: vi.fn(), focusTarget: () => null, close: vi.fn(() => null),
      sizePromptPending: () => false, mount: vi.fn() };
    bindTable(table);
    openPane('table');
    const drawer = document.querySelector<HTMLElement>('.table-drawer')!;
    drawer.dataset.layer = 'fire-history-lines';
    state.layerVisibility['fire-history-lines'] = true;
    await openLineTools({ ...osm, fromPast: true });
    await flush();
    const selected = () => document.querySelector('.table-drawer [role="tab"][aria-selected="true"]')!;
    expect(selected().textContent).toContain(t('line.tab'));
    table.onShow.mockClear();
    linePanel().querySelector<HTMLButtonElement>('.lt-back')!.click();
    expect(selected().querySelector('.td-tab-name')).not.toBeNull();
    expect(document.activeElement).toBe(selected());
    expect(table.onShow).toHaveBeenCalledTimes(1);
    expect(table.close).not.toHaveBeenCalled();
    expect(openWildfireView).not.toHaveBeenCalled();

    drawer.dataset.layer = 'mines';   // another layer's table came in its place
    linePanel().querySelector<HTMLButtonElement>('.lt-back')!.click();
    expect(openWildfireView).toHaveBeenCalledWith('past');
    delete state.layerVisibility['fire-history-lines'];
  });
});
