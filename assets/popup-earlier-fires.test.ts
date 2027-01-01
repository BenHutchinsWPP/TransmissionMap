// @vitest-environment jsdom
// "Earlier fires here" through the real tap handler of popup.ts, over the sample feed's records and the sample fire
// history rows: what is loaded and when, each answer's text, the link and the focus.
// Deps: popup-earlier-fires.js, popup.js, map-input.js, maplibre-gl, layers/layer-data.js (loadSource) and
// ui/wildfire-open.js (all four mocked), state.js, scripts/fixtures.
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Props = Record<string, unknown>;

const input = vi.hoisted(() => ({ tap: null as null | ((e: unknown) => void) }));
vi.mock('./map-input.js', () => ({
  onMapTap: (f: (e: unknown) => void) => { input.tap = f; return () => {}; },
  onMapHover: () => () => {},
  onMapPointLeave: () => () => {},
  tapBox: () => [[0, 0], [1, 1]],
}));
const placed = vi.hoisted(() => ({ n: 0 }));
vi.mock('maplibre-gl', () => {
  // As maplibre-gl's Popup: its element is in the document only while open, and addTo on an open popup removes it first.
  class Popup {
    private open = false;
    private closers: (() => void)[] = [];
    private at: unknown;
    private el = Object.assign(document.createElement('div'), { innerHTML: '<div class="maplibregl-popup-content"></div>' });
    on(type: string, fn: () => void) { if (type === 'close') this.closers.push(fn); return this; }
    setLngLat(at: unknown) { this.at = at; placed.n++; return this; }
    getLngLat() { return this.at; }
    setHTML(h: string) { this.el.firstElementChild!.innerHTML = h; return this; }
    addTo() { if (this.open) this.remove(); this.open = true; document.body.append(this.el); return this; }
    remove() { if (this.open) { this.open = false; this.el.remove(); this.closers.forEach(f => f()); } return this; }
    isOpen() { return this.open; }
    getElement() { return this.el; }
  }
  return { default: { Popup }, Popup };
});
const load = vi.hoisted(() => ({
  rows: [] as Record<string, unknown>[],
  fails: null as null | 'throw' | 'quiet',
  wait: null as null | Promise<void>,
  reads: 0,
}));
vi.mock('./layers/layer-data.js', async original => {
  const { state } = await import('./state.js');
  return {
    ...await original<typeof import('./layers/layer-data.js')>(),
    loadSource: vi.fn(async (id: string) => {
      if (state.sourcesLoaded[id]) return;
      load.reads++;
      await load.wait;
      if (load.fails === 'throw') throw new Error('offline');
      if (load.fails === 'quiet') return;
      state.sourcesData[id] = load.rows.map(p => ({ type: 'Feature', properties: p, geometry: null }));
      state.liveFcMeta[id] = { sample: true };
      state.sourcesLoaded[id] = true;
    }),
  };
});
const opened = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('./ui/wildfire-open.js', () => ({ openWildfireView: opened }));

import { initPopups } from './popup.js';
import { state } from './state.js';
import { loadSource } from './layers/layer-data.js';
import { setUnits, DEFAULT_UNITS } from '../src/units.js';

const fixture = (file: string) => (JSON.parse(readFileSync(`scripts/fixtures/${file}`, 'utf8')) as
  { features: { properties: Props }[] }).features.map(f => f.properties);
const FEED = fixture('wildfire/feed-now.geojson');
const HISTORY = fixture('fire_history_sample.geojson');
const feed = (name: string, type = 'perimeter') => FEED.find(p => p.name === name && p._type === type)!;
const CEDAR = feed('Cedar Ridge');
const SMITH = feed('Smith');

const PERIMETER = 'wildfire-perimeters-fill';
const INCIDENT = 'wildfire-incidents-circle';
const FLAME = 'wildfire-board-symbols';

let clock = 1e9;
let hits: unknown[];

function tap(properties: Props, layer = PERIMETER) {
  hits = [{ layer: { id: layer }, properties, state: {}, geometry: { type: 'Point', coordinates: [0, 0] } }];
  input.tap!({ point: { x: 5, y: 5 }, lngLat: { lng: 0, lat: 0 } });
}
const popup = () => state.popup!.getElement()!;
const section = () => popup().querySelector<HTMLElement>('.popup-fires');
const buttons = () => [...section()!.querySelectorAll<HTMLButtonElement>('button')];
const said = () => [...section()!.children].map(e => e.textContent);
const flush = () => new Promise(r => setTimeout(r, 0));
async function ask(properties: Props, layer = PERIMETER) {
  tap(properties, layer);
  buttons()[0].click();
  await flush();
}

const TITLE = 'Earlier fires here';
const SHOW = 'Earlier fires here (fire history: up to 5 MB)';
const SAMPLE = 'Sample: invented fires and figures.';
const SECTION = 'A section is one line as mapped in OpenStreetMap; the rest of the line may have other recorded fires.';
const FIXED = [
  'Recorded large fires, 1984 to 2026 (over 1,000 acres in the West, 500 in the East).',
  '2023 and 2024 may still gain fires.',
  '2025 and 2026 are preliminary: outlines can still change, and some fires have none.',
  'Small and older fires may be missing from the record.',
  'Planning reference, not a risk rating.',
];
const DATED = 'Lines as mapped in Nov 2026; a line may be newer than the fire.';
const LINK = 'Fire history of mapped lines';
const VERSION = 'Fire history is not available for this version of the line.';
const SCOPE = 'Fire history covers US overhead lines of 100 kV and up.';
const OUTSIDE_US = 'Part of this section lies outside the US; the fire history covers US fires only.';
const list = (kv: number, fires: string) =>
  `Recorded fires on this section of the ${kv} kV line since 1984, with the length inside each perimeter: ${fires}`;
const CEDAR_LIST = list(230, '2024 MILL CANYON, 1.0 mi; 2018 PONDEROSA GULCH, 1.5 mi; 1996 SAGE FLAT, 1.0 mi');
const INSIDE = 'Of the lines inside this fire, only this section was looked up; others may have other recorded fires.';
/** The whole section of an answer about the fires of a section of line: near the fire, and inside it (Cedar Ridge). */
const readNear = (...answer: string[]) => [TITLE, SAMPLE, ...answer, SECTION, ...FIXED, DATED, LINK];
const read = (...answer: string[]) => readNear(...answer, INSIDE);

const row = (fire_id: string, fire: string | null, year: string, miles_inside: number, line_id = '104779212') =>
  ({ line_id, fire_id, fire, year, miles_inside, lines_date: '2026-11-30' });

beforeEach(() => {
  vi.spyOn(performance, 'now').mockImplementation(() => (clock += 1000));   // every tap is past the double-tap window
  setUnits({ ...DEFAULT_UNITS, distance: 'mi' });
  Object.assign(load, { rows: HISTORY, fails: null, wait: null, reads: 0 });
  vi.mocked(loadSource).mockClear();
  opened.mockClear();
  delete state.sourcesData['fire-history-lines'];
  delete state.sourcesLoaded['fire-history-lines'];
  delete state.liveFcMeta['fire-history-lines'];
  state.liveFcMeta['wildfire-live'] = { lines_date: '2026-11-30' };
  state.routePick = false; state.measure.active = false; state.editMode = 'view'; state.userLayers = [];
  state.map = {
    getLayer: (id: string) => (id === 'px-points' ? undefined : {}),
    getSource: () => ({ setData: () => {} }),
    isMoving: () => false, on: () => {}, getZoom: () => 8, setPaintProperty: () => {}, getPaintProperty: () => undefined,
    setFilter: () => {}, setLayoutProperty: () => {}, getLayoutProperty: () => 'visible',
    queryRenderedFeatures: () => hits,
    getCanvas: () => document.createElement('canvas'),
  } as unknown as typeof state.map;
  initPopups();
});
afterEach(() => {
  state.popup?.remove();
  setUnits(DEFAULT_UNITS);
  delete state.sourcesData['wildfire-live'];
  document.body.replaceChildren();
});

describe('Earlier fires here', () => {
  it('loads nothing before the tap and once after it, and a later popup answers from the loaded file', async () => {
    tap(CEDAR);
    await flush();
    expect(said()).toEqual([SHOW]);
    expect(loadSource).not.toHaveBeenCalled();
    buttons()[0].click();
    expect(said()).toEqual([TITLE, 'Reading the fire history…']);
    expect(section()!.querySelector('[role="status"]')!.textContent).toBe('Reading the fire history…');
    await flush();
    expect(loadSource).toHaveBeenCalledTimes(1);
    expect(load.reads).toBe(1);

    await ask(SMITH);
    expect(load.reads).toBe(1);
    tap(CEDAR);
    expect(said()).toEqual([TITLE]);
  });

  it('lists the fires of the section, newest first, with the fixed sentences, and places the popup again', async () => {
    tap(CEDAR);
    buttons()[0].click();
    const before = placed.n;
    await flush();
    expect(said()).toEqual(read(CEDAR_LIST));
    expect(placed.n).toBe(before + 1);
    expect(section()!.getAttribute('aria-label')).toBe(TITLE);
    expect(section()!.getAttribute('tabindex')).toBe('-1');
  });

  it('answers for an incident too, and stands before Copy summary', async () => {
    await ask(feed('Smith', 'incident'), INCIDENT);
    expect(said()).toEqual(readNear(list(500, '2021 COPPER BUTTE, 2.0 mi; 2018 PONDEROSA GULCH, 3.0 mi; 1996 SAGE FLAT, 2.2 mi')));
    expect(section()!.nextElementSibling!.textContent).toBe('Copy summary');
  });

  it('names the three newest of more, with their number', async () => {
    load.rows = [...HISTORY, row('F-OAK', 'OAK', '2007', 0.5)];
    await ask(CEDAR);
    expect(said()).toEqual(read('Recorded fires on this section of the 230 kV line since 1984, the 3 newest of 4, with the '
      + 'length inside each perimeter: 2024 MILL CANYON, 1.0 mi; 2018 PONDEROSA GULCH, 1.5 mi; 2007 OAK, 0.5 mi'));
  });

  it('adds up a fire in two states, leaves out a missing name and orders one year by miles', async () => {
    load.rows = [row('A', 'ASH', '2010', 0.4), row('B', null, '2010', 2), row('A', 'ASH', '2010', 0.7)];
    await ask(CEDAR);
    expect(said()).toEqual(read(list(230, '2010, 2.0 mi; 2010 ASH, 1.1 mi')));
    expect(load.rows[0].miles_inside).toBe(0.4);
  });

  it('says none for a section without rows, and only its US part on a border way', async () => {
    await ask({ ...CEDAR, near_id: 1 });
    expect(said()).toEqual(read('No recorded large fire on this section of the 230 kV line, 1984 to 2026.'));
    await ask({ ...CEDAR, near_id: 1, near_countries: '|CAN|USA|' });
    expect(said()).toEqual(read('No recorded large fire on the US part of this section of the 230 kV line, 1984 to 2026.'));
  });

  it('says that other lines inside were not looked up only of a fire with a line inside', async () => {
    await ask({ ...CEDAR, near_id: 1, near_inside_kv: '230, 115' });
    expect(said()).toContain(INSIDE);
    await ask({ ...CEDAR, near_id: 1, near_mi: 0.1, near_inside_kv: null });
    expect(said()).toEqual(readNear('No recorded large fire on this section of the 230 kV line, 1984 to 2026.'));
  });

  it('says under a border way\'s fires that part of it is not covered', async () => {
    await ask({ ...CEDAR, near_countries: '|CAN|USA|' });
    expect(said()).toEqual(read(CEDAR_LIST, OUTSIDE_US));
  });

  it.each([
    ['another line date', () => { load.rows = HISTORY.map(p => ({ ...p, lines_date: '2026-10-31' })); }],
    ['a history without rows', () => { load.rows = []; }],
    ['rows without a line date', () => { load.rows = HISTORY.map(p => ({ ...p, lines_date: null })); }],
  ])('has no answer for %s', async (_, arrange) => {
    arrange();
    await ask(CEDAR);
    expect(said()).toEqual([TITLE, SAMPLE, VERSION, ...FIXED, LINK]);
  });

  it('loads nothing without the feed\'s line date', async () => {
    state.liveFcMeta['wildfire-live'] = {};
    tap(CEDAR);
    expect(said()).toEqual([TITLE]);
    buttons()[0].click();
    expect(said()).toEqual([TITLE, VERSION, ...FIXED, LINK]);
    expect(loadSource).not.toHaveBeenCalled();
  });

  it.each([
    ['a Canadian outline', { ...CEDAR, country: 'CA', state: null }],
    ['an incident in British Columbia', { ...CEDAR, country: null, state: 'CA-BC' }],
    ['a way in Canada', { ...CEDAR, near_countries: '|CAN|' }],
    ['a way without countries', { ...CEDAR, near_countries: null }],
  ])('says what the history covers for %s, without a load', async (_, record) => {
    tap(record);
    expect(said()).toEqual([TITLE]);
    buttons()[0].click();
    expect(said()).toEqual([TITLE, SCOPE, ...FIXED, LINK]);
    expect(loadSource).not.toHaveBeenCalled();
  });

  it.each(['throw', 'quiet'] as const)('says a failed load (%s) and loads again on Try again', async how => {
    load.fails = how;
    tap(CEDAR);
    buttons()[0].focus();
    buttons()[0].click();
    await flush();
    expect(said()).toEqual([TITLE, 'The fire history did not load.', 'Try again']);
    expect(section()!.querySelector('[role="alert"]')!.textContent).toBe('The fire history did not load.');
    expect(document.activeElement).toBe(buttons()[0]);
    load.fails = null;
    buttons()[0].click();
    await flush();
    expect(said()).toEqual(read(CEDAR_LIST));
    expect(load.reads).toBe(2);
    expect(document.activeElement).toBe(section());
  });

  it('has a section at 6 mi and none beyond, without a line, or in a copy', () => {
    tap({ ...CEDAR, near_mi: 6 });
    expect(section()).not.toBeNull();
    for (const more of [{ near_mi: 6.2 }, { near_result: 'none' }, { near_result: 'outside' }, { near_result: 'failed' },
      { near_id: null }, { near_kv: null }, { near_mi: null }, { __src: PERIMETER }]) {
      tap({ ...CEDAR, ...more });
      expect(popup().textContent).toContain('Cedar Ridge');
      expect(section()).toBeNull();
    }
  });

  it('never gives a My Data layer the section', () => {
    tap({ ...CEDAR, __src: PERIMETER }, 'user-u1-fill');
    expect(popup().querySelector('.popup-fires')).toBeNull();
    tap(CEDAR, 'user-u1-fill');
    expect(popup().querySelector('.popup-fires')).toBeNull();
  });

  it('is on a board flame whose feed record is loaded, and only there', async () => {
    const flame = { fire_id: 'f', fire: 'Cedar Ridge', status: 'Nearer', near_key: CEDAR.near_key, nearest_mi: 0, nearest_kv: 230 };
    tap(flame, FLAME);
    expect(popup().textContent).toContain('Cedar Ridge');
    expect(section()).toBeNull();
    state.sourcesData['wildfire-live'] = [{ type: 'Feature', properties: CEDAR, geometry: null }];
    await ask(flame, FLAME);
    expect(said()).toEqual(read(CEDAR_LIST));
  });

  it('keeps the line date the popup opened with', async () => {
    tap(CEDAR);
    state.liveFcMeta['wildfire-live'] = { lines_date: '2026-12-31' };
    buttons()[0].click();
    await flush();
    expect(said()).toEqual(read(CEDAR_LIST));
  });

  it.each([
    ['closed', () => { state.popup!.remove(); }],
    ['showing another feature', () => { tap(SMITH); }],
  ])('changes nothing when the popup is %s during the load', async (_, leave) => {
    let arrive!: () => void;
    load.wait = new Promise<void>(r => { arrive = r; });
    tap(CEDAR);
    buttons()[0].click();
    const old = section()!;
    leave();
    const before = [old.innerHTML, popup().innerHTML, placed.n];
    arrive();
    await flush();
    expect([old.innerHTML, popup().innerHTML, placed.n]).toEqual(before);
  });

  it('shows a name with markup as text', async () => {
    load.rows = [row('X', '<img src=x> {kv} $&', '2011', 1)];
    await ask(CEDAR);
    expect(section()!.querySelector('img')).toBeNull();
    expect(said()).toContain(list(230, '2011 <img src=x> {kv} $&, 1.0 mi'));
  });

  it('gives the lengths in km', async () => {
    setUnits({ distance: 'km' });
    await ask(CEDAR);
    expect(said()).toContain(list(230, '2024 MILL CANYON, 1.6 km; 2018 PONDEROSA GULCH, 2.4 km; 1996 SAGE FLAT, 1.6 km'));
  });

  it('closes the popup and opens the Past view from the link', async () => {
    await ask(CEDAR);
    buttons().at(-1)!.click();
    expect(state.popup!.isOpen()).toBe(false);
    await vi.waitFor(() => expect(opened).toHaveBeenCalledWith('past'));
  });

  it('keeps the focus in the section through the redraws, and leaves it elsewhere', async () => {
    tap(CEDAR);
    buttons()[0].focus();
    buttons()[0].click();
    expect(document.activeElement).toBe(section());
    await flush();
    expect(document.activeElement).toBe(section());

    delete state.sourcesLoaded['fire-history-lines'];
    tap(SMITH);
    buttons()[0].click();
    await flush();
    expect(document.activeElement).toBe(document.body);
  });

  it('is not in a production build', async () => {
    vi.stubEnv('DEV', false);
    vi.resetModules();
    try {
      const { state: own } = await import('./state.js');
      own.map = state.map;
      own.editMode = 'view';
      (await import('./popup.js')).initPopups();
      hits = [{ layer: { id: PERIMETER }, properties: CEDAR, state: {}, geometry: { type: 'Point', coordinates: [0, 0] } }];
      input.tap!({ point: { x: 5, y: 5 }, lngLat: { lng: 0, lat: 0 } });
      expect(own.popup!.getElement()!.textContent).toContain('Cedar Ridge');
      expect(own.popup!.getElement()!.querySelector('.popup-fires')).toBeNull();
      own.popup!.remove();
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });
});
