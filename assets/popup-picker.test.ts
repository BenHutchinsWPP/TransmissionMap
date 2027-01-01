// @vitest-environment jsdom
// Tests for the click picker's row text in popup.ts: one tap hits two features
// of one layer and each row reads the hand-written `after` text of
// feature-names.cases.json.
// Deps: popup.js, feature-names.cases.json, map-input.js (mocked), maplibre-gl
// (mocked Popup), lines/line-read.js (mocked), state.js.
import { describe, it, expect, beforeEach, vi } from 'vitest';

const input = vi.hoisted(() => ({ tap: null as null | ((e: unknown) => void) }));
vi.mock('./map-input.js', () => ({
  onMapTap: (f: (e: unknown) => void) => { input.tap = f; return () => {}; },
  onMapHover: () => () => {},
  onMapPointLeave: () => () => {},
  tapBox: () => [[0, 0], [1, 1]],
}));
vi.mock('maplibre-gl', () => {
  const Popup = class { on() {} };
  return { default: { Popup }, Popup };
});
vi.mock('./lines/line-read.js', () => ({
  lookup: async () => ({ ok: false, reason: 'unavailable' }),
  lineDataset: async () => ({ ok: false, reason: 'unavailable' }),
}));

import { initPopups, CLICKABLE_LAYERS } from './popup.js';
import { state } from './state.js';
import cases from './feature-names.cases.json';

interface PickerCase {
  layer: string; case: string; properties: Record<string, unknown>; state?: Record<string, unknown>;
  after: string;
}
const rows = cases.picker as unknown as PickerCase[];
const outsideRegistry = (layer: string) => layer.startsWith('user-') || layer.startsWith('svc-');

describe('picker cases', () => {
  it('cover every clickable layer and name no other', () => {
    const covered = new Set(rows.map(r => r.layer));
    expect(CLICKABLE_LAYERS.filter(id => !covered.has(id))).toEqual([]);
    expect([...covered].filter(id => !outsideRegistry(id) && !CLICKABLE_LAYERS.includes(id))).toEqual([]);
  });
});

describe('picker row text', () => {
  let content: HTMLElement;
  let hits: unknown[] = [];
  let clock = 1e9;

  beforeEach(() => {
    vi.spyOn(performance, 'now').mockImplementation(() => (clock += 1000));   // every tap is past the double-tap window
    state.routePick = false; state.measure.active = false; state.editMode = 'view';
    state.userLayers = [];
    content = document.createElement('div');
    content.className = 'maplibregl-popup-content';
    const el = document.createElement('div');
    el.append(content);
    state.map = {
      getLayer: (id: string) => (id === 'px-points' ? undefined : {}), getSource: () => ({ setData: () => {} }), isMoving: () => false,
      setFilter: () => {}, setLayoutProperty: () => {},
      setPaintProperty: () => {}, getLayoutProperty: () => 'visible', on: () => {}, getZoom: () => 6,
      queryRenderedFeatures: () => hits,
      getCanvas: () => document.createElement('canvas'),
    } as unknown as typeof state.map;
    initPopups();
    const popup = {
      setLngLat: () => popup, addTo: () => popup, remove: vi.fn(), getLngLat: () => ({ lng: 0, lat: 0 }),
      setHTML: (h: string) => { content.innerHTML = h; return popup; },
      getElement: () => el, isOpen: () => true,
    };
    state.popup = popup as unknown as typeof state.popup;
  });

  // Waits for the two rows only, so a text mismatch fails at the assertion.
  async function pickerText(row: PickerCase) {
    hits = [1, 2].map(id => ({
      id, layer: { id: row.layer }, properties: { ...row.properties }, state: row.state ?? {},
      geometry: { type: 'Point', coordinates: [0, 0] },
    }));
    input.tap!({ point: { x: 5, y: 5 }, lngLat: { lng: 0, lat: 0 } });
    await vi.waitFor(() => expect(content.querySelectorAll('.feat-pick-btn')).toHaveLength(2));
    return [...content.querySelectorAll('.feat-pick-btn')].map(b => b.textContent);
  }

  for (const row of rows) {
    it(`${row.layer}: ${row.case}`, async () => {
      expect(await pickerText(row)).toEqual([row.after, row.after]);
    });
  }

  for (const layer of ['user-u1-fill', 'svc-s1-fill']) {
    it(`${layer}: a county reads with its state`, async () => {
      const properties = { STATE_NAME: 'Texas', NAME: 'Travis' };
      expect(await pickerText({ layer, case: 'county', properties, after: '' })).toEqual(['Travis, Texas', 'Travis, Texas']);
    });
  }
});
