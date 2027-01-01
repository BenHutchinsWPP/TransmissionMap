// @vitest-environment jsdom
// Tests for near-stretch.ts through the real tap handler of popup.ts: what is lit is judged by running the
// filters on the fake map over hand-written near_line features.
// Deps: near-stretch.js, popup.js, visibility.js, map-layers-conditions.js, map-input.js (mocked),
// maplibre-gl (mocked Popup), lines/line-read.js (mocked), state.js.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { featureFilter } from '@maplibre/maplibre-gl-style-spec';
import type { FilterSpecification } from 'maplibre-gl';

const input = vi.hoisted(() => ({ tap: null as null | ((e: unknown) => void) }));
vi.mock('../map-input.js', () => ({
  onMapTap: (f: (e: unknown) => void) => { input.tap = f; return () => {}; },
  onMapHover: () => () => {},
  onMapPointLeave: () => () => {},
  tapBox: () => [[0, 0], [1, 1]],
}));
vi.mock('maplibre-gl', () => {
  // As maplibre-gl's Popup: addTo on an open popup removes it first, and every removal fires 'close'.
  class Popup {
    private open = false;
    private closers: (() => void)[] = [];
    private el = Object.assign(document.createElement('div'), { innerHTML: '<div class="maplibregl-popup-content"></div>' });
    on(type: string, fn: () => void) { if (type === 'close') this.closers.push(fn); return this; }
    setLngLat() { return this; }
    setHTML(h: string) { this.el.firstElementChild!.innerHTML = h; return this; }
    addTo() { if (this.open) this.remove(); this.open = true; return this; }
    remove() { if (this.open) { this.open = false; this.closers.forEach(f => f()); } return this; }
    isOpen() { return this.open; }
    getElement() { return this.el; }
  }
  return { default: { Popup }, Popup };
});
vi.mock('../lines/line-read.js', () => ({
  lookup: async () => ({ ok: false, reason: 'unavailable' }),
  lineDataset: async () => ({ ok: false, reason: 'unavailable' }),
}));

import { initPopups } from '../popup.js';
import { state } from '../state.js';
import { setLayerVisibility } from '../visibility.js';
import { setUnits } from '../../src/units.js';
import { layerById } from '../../src/registry/index.js';
import { planWildfireLiveAreas, planWildfireLivePoints } from './map-layers-conditions.js';

type Props = Record<string, unknown>;

const PARTS = ['near-casing', 'near-link', 'near-label'];
const NEAR_IDS = ['wildfire-live', 'wildfire-incidents', 'wildfire-board'].flatMap(r => PARTS.map(p => `${r}-${p}`));

const perimeter = (key: string, more: Props = {}): Props => ({
  _type: 'perimeter', country: 'US', name: 'A', near_result: 'line', near_key: key, near_kv: 500, near_mi: 1.9,
  near_from: 'perimeter', near_line_id: 'osm:1', ...more,
});
const incident = (key: string, more: Props = {}): Props => ({ ...perimeter(key), _type: 'incident', ...more });
const near = (id: string, kind: string, key: string, kv = 500): Props =>
  ({ id, _type: 'near_line', kind, near_key: key, kv, near_mi: 1.9, line_id: 'osm:1' });

let features: Props[];
let filters: Record<string, FilterSpecification>;
let layout: Record<string, Record<string, unknown>>;
let hits: unknown[];
let clock = 1e9;

/** Which hand-written features each near layer draws now; layers drawing none are left out. */
function lit(): Record<string, unknown[]> {
  const out: Record<string, unknown[]> = {};
  for (const id of NEAR_IDS) {
    const test = featureFilter(filters[id] as never, 'filter' as never).filter;
    const drawn = features.filter(p => test({ zoom: 8 }, { type: 2, properties: p } as never)).map(p => p.id);
    if (drawn.length) out[id] = drawn;
  }
  return out;
}
const label = (r = 'wildfire-live') => layout[`${r}-near-label`]['text-field'];

const PERIMETER = 'wildfire-perimeters-fill';
const INCIDENT = 'wildfire-incidents-circle';
const hit = (layer: string, properties: Props) =>
  ({ layer: { id: layer }, properties, state: {}, geometry: { type: 'Point', coordinates: [0, 0] } });
function tap(...h: ReturnType<typeof hit>[]) {
  hits = h;
  input.tap!({ point: { x: 5, y: 5 }, lngLat: { lng: 0, lat: 0 } });
}

beforeEach(() => {
  vi.spyOn(performance, 'now').mockImplementation(() => (clock += 1000));   // every tap is past the double-tap window
  setUnits({ distance: 'mi' });
  state.routePick = false; state.measure.active = false; state.editMode = 'view'; state.userLayers = [];
  const specs = new Map([...planWildfireLiveAreas(), ...planWildfireLivePoints()]
    .flatMap(s => 'layer' in s ? [[s.layer.id, s.layer as { id: string; filter?: unknown; layout?: object }] as const] : []));
  filters = {}; layout = {};
  for (const [id, s] of specs) { filters[id] = s.filter as FilterSpecification; layout[id] = { ...s.layout }; }
  state.map = {
    getLayer: (id: string) => (id === 'px-points' ? undefined : specs.get(id) ?? {}),
    getSource: () => ({ setData: () => {} }),
    isMoving: () => false, on: () => {}, getZoom: () => 8, setPaintProperty: () => {}, getPaintProperty: () => undefined,
    setFilter: (id: string, f: FilterSpecification) => { filters[id] = f; },
    setLayoutProperty: (id: string, p: string, v: unknown) => { (layout[id] ??= {})[p] = v; },
    getLayoutProperty: () => 'visible',
    queryRenderedFeatures: () => hits,
    getCanvas: () => document.createElement('canvas'),
  } as unknown as typeof state.map;
  features = [
    near('a500', 'inside', 'A'), near('a230', 'inside', 'A', 230),
    near('b500', 'inside', 'B'), near('b230', 'inside', 'B', 230),
    near('cNear', 'near', 'C'), near('cLink', 'link', 'C'),
  ];
  initPopups();
});

describe('a fire popup lights its stretch', () => {
  it('lights nothing before a tap', () => {
    expect(lit()).toEqual({});
  });

  it('only the tapped fire, both voltages of a line inside it', () => {
    tap(hit(PERIMETER, perimeter('A')));
    expect(lit()).toEqual({ 'wildfire-live-near-casing': ['a500', 'a230'] });
  });

  it('the stretch, the link and its label for a fire near a line', () => {
    tap(hit(PERIMETER, perimeter('C')));
    expect(lit()).toEqual({
      'wildfire-live-near-casing': ['cNear'],
      'wildfire-live-near-link': ['cLink'],
      'wildfire-live-near-label': ['cLink'],
    });
  });

  it('an incident sharing its perimeter\'s key lights the incident layers', () => {
    tap(hit(INCIDENT, incident('C')));
    expect(Object.keys(lit())).toEqual(PARTS.map(p => `wildfire-incidents-${p}`));
  });

  it('closing the popup clears it', () => {
    tap(hit(PERIMETER, perimeter('C')));
    state.popup!.remove();
    expect(lit()).toEqual({});
  });

  it('tapping a feature without near_key clears it', () => {
    tap(hit(PERIMETER, perimeter('C')));
    tap(hit('nerc-fill', { name: 'N' }));
    expect(lit()).toEqual({});
  });

  it('tapping fire B while A is open lights only B, on either layer', () => {
    tap(hit(PERIMETER, perimeter('A')));
    tap(hit(PERIMETER, perimeter('B')));
    expect(lit()).toEqual({ 'wildfire-live-near-casing': ['b500', 'b230'] });
    tap(hit(INCIDENT, incident('A')));
    expect(lit()).toEqual({ 'wildfire-incidents-near-casing': ['a500', 'a230'] });
  });

  it('the picker lights the row chosen', async () => {
    tap(hit(PERIMETER, perimeter('A')), hit(PERIMETER, perimeter('B')));
    const rows = () => state.popup!.getElement()!.querySelectorAll<HTMLButtonElement>('.feat-pick-btn');
    await vi.waitFor(() => expect(rows()).toHaveLength(2));
    expect(lit()).toEqual({});
    rows()[1].click();
    expect(lit()).toEqual({ 'wildfire-live-near-casing': ['b500', 'b230'] });
  });

  it('a refreshed feed with a new near_key is not matched by the open popup', () => {
    tap(hit(PERIMETER, perimeter('C')));
    for (const f of features) f.near_key = 'C2';
    expect(lit()).toEqual({});
  });

  it('a record without near_key lights nothing', () => {
    const atRest = () => NEAR_IDS.map(id => filters[id]);
    const rest = atRest();
    tap(hit(PERIMETER, { _type: 'perimeter', country: 'US', name: 'A' }));
    tap(hit(INCIDENT, { _type: 'incident', name: 'A' }));
    expect(atRest()).toEqual(rest);
    expect(lit()).toEqual({});
  });

  it('a hotspot lights nothing', () => {
    tap(hit('wildfire-hotspots-circle', { _type: 'hotspot', near_key: 'A' }));
    expect(lit()).toEqual({});
  });
});

describe('a board flame lights its stretch', () => {
  const FLAME = 'wildfire-board-symbols';
  const row = { fire_id: 'f1', fire: 'C Fire', status: 'Nearer', near_key: 'C', nearest_mi: 1.9, nearest_kv: 500 };
  const load = (key: string) => {
    state.sourcesData['wildfire-live'] = [{ type: 'Feature', properties: perimeter(key) }];
  };
  afterEach(() => { delete state.sourcesData['wildfire-live']; });

  it('only the board\'s three layers, for the row\'s key', () => {
    load('C');
    tap(hit(FLAME, row));
    expect(lit()).toEqual({
      'wildfire-board-near-casing': ['cNear'],
      'wildfire-board-near-link': ['cLink'],
      'wildfire-board-near-label': ['cLink'],
    });
    expect(label('wildfire-board')).toBe('1.9 mi to 500 kV');
  });

  it('closing the popup clears it', () => {
    load('C');
    tap(hit(FLAME, row));
    state.popup!.remove();
    expect(lit()).toEqual({});
  });

  it('nothing when the feed holds another key', () => {
    load('C2');
    for (const f of features) f.near_key = 'C2';
    tap(hit(FLAME, row));
    expect(lit()).toEqual({});
  });
});

describe('the distance label', () => {
  const text = (layer: string, p: Props, r?: string) => { tap(hit(layer, p)); return label(r); };

  it('follows the distance unit', () => {
    expect(text(PERIMETER, perimeter('C'))).toBe('1.9 mi to 500 kV');
    setUnits({ distance: 'km' });
    expect(text(PERIMETER, perimeter('C'))).toBe('3.1 km to 500 kV');
  });

  it('says "about" from a reported point and a Canadian outline, not from a perimeter', () => {
    expect(text(INCIDENT, incident('C', { near_from: 'point' }), 'wildfire-incidents')).toBe('about 1.9 mi to 500 kV');
    expect(text(PERIMETER, perimeter('C', { country: 'CA', near_from: 'outline' }))).toBe('about 1.9 mi to 500 kV');
    expect(text(INCIDENT, incident('C'), 'wildfire-incidents')).toBe('1.9 mi to 500 kV');
    expect(text(PERIMETER, perimeter('C'))).toBe('1.9 mi to 500 kV');
  });
});

describe('the near layers', () => {
  it.each(['wildfire-live', 'wildfire-incidents', 'wildfire-board'])('go off with %s', id => {
    state.mapReady = true;
    state.layerVisibility[id] = true;
    setLayerVisibility(id, false, false);
    for (const p of PARTS) {
      expect(layerById(id)!.mapLayerIds).toContain(`${id}-${p}`);
      expect(layout[`${id}-${p}`].visibility).toBe('none');
    }
  });

  it('casings lie with the perimeters, links and labels under the incident icons', () => {
    const ids = (plan: ReturnType<typeof planWildfireLiveAreas>) => plan.flatMap(s => 'layer' in s ? [s.layer.id] : []);
    const areas = ids(planWildfireLiveAreas());
    expect(areas.indexOf('wildfire-live-near-casing')).toBeGreaterThan(areas.indexOf('wildfire-perimeters-line'));
    const points = ids(planWildfireLivePoints());
    for (const id of NEAR_IDS.filter(i => !i.endsWith('casing'))) {
      expect(points.indexOf(id)).toBeGreaterThan(-1);
      expect(points.indexOf(id)).toBeLessThan(points.indexOf('wildfire-incidents-circle'));
    }
  });
});
