// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { HourData, BaHour } from './ba-graph.js';

const HOUR = 3_600_000;
const AT = 1_700_000_000_000 - (1_700_000_000_000 % HOUR);
const fake: HourData = {
  at: AT,
  bas: new Map<string, BaHour>([
    ['BPAT', { load: 100, gen: 150, net: 50, fuels: { hydro: 150 } }],
    ['PGE', { load: 200, gen: 50, net: -150, fuels: { gas: 50 } }],
  ]),
  pairs: [{ ba: 'BPAT', adj: 'PGE', mw: 50 }],
};
vi.mock('./eia930-read.js', () => ({
  hourRange: async () => ({ ok: true, first: AT - 10 * HOUR, last: AT }),
  readHour: async () => ({ ok: true, hour: fake }),
}));

import { state } from '../state.js';
import { on, emit } from '../state-bus.js';
import { initGridOps, setGridView, setGridNumbers, setGridGroup, ringSpec, RING_COLORS, gridShown, onGridPaint } from './grid-ops.js';
import { FUEL_LEGEND } from '../../src/colors/fuel.js';

function fakeMap() {
  const data: Record<string, { features: { properties: Record<string, unknown> }[] }> = {};
  const images = new Set<string>();
  const src = (k: string) => ({ setData: (d: unknown) => { data[k] = d as (typeof data)[string]; } });
  const sources: Record<string, ReturnType<typeof src>> = { 'ba-interchange-nodes': src('nodes'), 'ba-interchange-edges': src('edges') };
  return {
    data, images,
    map: {
      getSource: (id: string) => sources[id],
      getLayer: () => undefined,
      hasImage: (id: string) => images.has(id),
      addImage: (id: string) => { if (images.has(id)) throw new Error('exists'); images.add(id); },
      removeImage: (id: string) => { images.delete(id); },
    },
  };
}
const flush = () => new Promise(r => setTimeout(r, 20));

beforeEach(() => {
  HTMLCanvasElement.prototype.getContext = (() => ({
    scale() {}, beginPath() {}, arc() {}, fill() {}, stroke() {}, moveTo() {}, lineTo() {}, closePath() {}, setLineDash() {},
    getImageData: () => ({ width: 1, height: 1, data: new Uint8ClampedArray(4) }),
  })) as unknown as typeof HTMLCanvasElement.prototype.getContext;
  state.gridNumbers = null;
  state.gridGroup = 'ba';
  state.gridGlyph = 'bubble';
});

describe('setGridView numbers', () => {
  it('keeps gridNumbers when the 4th arg is omitted, sets it when given', () => {
    state.gridNumbers = true;
    setGridView(null, 'ba', 'bubble');
    expect(state.gridNumbers).toBe(true);
    setGridView(null, 'ba', 'bubble', false);
    expect(state.gridNumbers).toBe(false);
    setGridView(null, 'ba', 'bubble', null);
    expect(state.gridNumbers).toBeNull();
    setGridView(null, 'ba', 'bubble', undefined);
    expect(state.gridNumbers).toBeNull();
  });
  it('setGridGroup keeps the choice', () => {
    state.gridNumbers = false;
    setGridGroup('region');
    expect(state.gridNumbers).toBe(false);
  });
});

describe('painting', () => {
  async function paintWith(numbers: boolean | null, glyph = 'bubble') {
    const m = fakeMap();
    state.map = m.map as unknown as typeof state.map;
    state.layerVisibility['ba-interchange'] = true;
    setGridView(AT, 'ba', glyph, numbers);
    await flush();
    return m;
  }
  it('has detail lines when numbers are on and none when off; rings painted; listener fires', async () => {
    const seen: unknown[] = [];
    const off = onGridPaint(s => { seen.push(s); throw new Error('listener bug'); });
    let m = await paintWith(true);
    const on = m.data.nodes.features.find((f) => f.properties.id === 'BPAT')?.properties;
    expect(on?.detail).not.toBe('');
    expect(on?.ring).toBe('bai-ring-BPAT');
    expect((on as unknown as { early: boolean }).early).toBe(true);
    expect(m.images.has('bai-ring-BPAT')).toBe(true);
    expect(gridShown()?.nodes.length).toBeGreaterThan(0);
    expect(seen.length).toBeGreaterThan(0);
    m = await paintWith(false);
    expect(m.data.nodes.features.every((f) => f.properties.detail === '')).toBe(true);
    expect(m.data.nodes.features.every((f) => (f.properties as unknown as { early: boolean }).early === false)).toBe(true);
    off();
    state.layerVisibility['ba-interchange'] = false;
  });
  it('marks the nodes for the glyph and leaves the bubble opacity alone', async () => {
    const m = fakeMap();
    const setPaintProperty = vi.fn();
    state.map = { ...m.map, getLayer: () => ({}), setPaintProperty } as unknown as typeof state.map;
    state.layerVisibility['ba-interchange'] = true;
    for (const glyph of ['disc', 'bubble']) {
      setGridView(AT, 'ba', glyph);
      await flush();
      const marks = m.data.nodes.features.map(f => f.properties.disc);
      expect(marks.length).toBeGreaterThan(0);
      expect(new Set(marks)).toEqual(new Set([glyph === 'disc']));
    }
    expect(setPaintProperty).not.toHaveBeenCalled();
    state.layerVisibility['ba-interchange'] = false;
  });
  it('writes the ties of GRID under its label in the western groupings, numbers on or off, and not by BA', async () => {
    const pairs = [...fake.pairs];
    fake.bas.set('GRID', { load: null, gen: 1300, net: 1265, fuels: {} });
    fake.bas.set('AZPS', { load: 500, gen: 545, net: 45, fuels: {} });
    fake.pairs.push({ ba: 'GRID', adj: 'BPAT', mw: 1310 }, { ba: 'AZPS', adj: 'GRID', mw: 45 }, { ba: 'GRID', adj: 'PNM', mw: 0.3 });
    const m = fakeMap();
    state.map = m.map as unknown as typeof state.map;
    state.layerVisibility['ba-interchange'] = true;
    const grid = async (group: string, numbers: boolean | null) => {
      setGridView(AT, group, 'bubble', numbers);
      await flush();
      return m.data.nodes.features.find(f => f.properties.id === 'GRID')!.properties;
    };
    try {
      expect(await grid('zone', null)).toMatchObject({ early: true, detail: '→ Pacific\nNorthwest\n1,310 MW\n← Arizona\n45 MW' });
      expect((await grid('wecc', null)).detail).toBe('→ A40: NW\n1,310 MW\n← A14: APS\n45 MW');
      expect((await grid('zone', true)).detail).toBe('L –\nG 1,300\nEXP 1,265\n→ Pacific\nNorthwest\n1,310 MW\n← Arizona\n45 MW');
      expect(await grid('ba', false)).toMatchObject({ early: false, detail: '' });
    } finally {
      fake.pairs.splice(0, Infinity, ...pairs);
      fake.bas.delete('GRID');
      fake.bas.delete('AZPS');
      state.layerVisibility['ba-interchange'] = false;
    }
  });
  it('setGridNumbers sets state and repaints', async () => {
    const m = await paintWith(true);
    setGridNumbers(false);
    expect(state.gridNumbers).toBe(false);
    expect(m.data.nodes.features.every((f) => f.properties.detail === '')).toBe(true);
    state.layerVisibility['ba-interchange'] = false;
  });
});

describe('ringSpec', () => {
  it('maps cover to a ring', () => {
    expect(ringSpec(null)).toBeNull();
    expect(ringSpec(1)).toEqual({ full: true, frac: 1 });
    expect(ringSpec(1.7)).toEqual({ full: true, frac: 1 });
    expect(ringSpec(0.4)).toEqual({ full: false, frac: 0.4 });
    expect(ringSpec(0)).toEqual({ full: false, frac: 0 });
    expect(ringSpec(-1)).toEqual({ full: false, frac: 0 });
  });
  it('uses colours no fuel uses', () => {
    const fuel = new Set(FUEL_LEGEND.map(f => f.color.toLowerCase()));
    for (const c of RING_COLORS) expect(fuel.has(c)).toBe(false);
  });
});

describe('setGridGroup', () => {
  it('closes an open popup when the grouping changes, and only then', () => {
    const remove = vi.fn();
    state.popup = { remove } as unknown as typeof state.popup;
    state.gridGroup = 'wecc';
    setGridGroup('wecc');
    expect(remove).not.toHaveBeenCalled();
    setGridGroup('ba');
    expect(remove).toHaveBeenCalledTimes(1);
    state.popup = null;
  });
});

describe('playback', () => {
  // The only initGridOps() call in this file: it subscribes to the shared bus.
  it('stops when a view is applied, and leaves the link to that view', async () => {
    document.body.innerHTML = `<div id="gridOpsTimebar" hidden><button type="button" data-gridops="play"></button>
      <input type="date"><input type="range" min="0" max="23"></div>`;
    const play = document.querySelector<HTMLButtonElement>('[data-gridops=play]')!;
    state.map = fakeMap().map as unknown as typeof state.map;
    state.mapReady = true;
    state.layerVisibility['ba-interchange'] = true;
    state.gridHour = AT - 5 * HOUR;
    initGridOps();
    await flush();
    play.click();
    await vi.waitFor(() => expect(state.gridHour).toBe(AT - 4 * HOUR));
    expect(play.textContent).toBe('❚❚');

    const wrote = vi.fn();
    on('url:write', wrote);
    state.gridHour = AT - 5 * HOUR;
    emit('view:applied');
    await new Promise(r => setTimeout(r, 1100));   // more than one playback step
    expect.soft(state.gridHour).toBe(AT - 5 * HOUR);
    expect.soft(play.textContent).toBe('▶');
    expect.soft(wrote).not.toHaveBeenCalled();

    // Pressing pause still commits the hour once.
    play.click();
    await vi.waitFor(() => expect(state.gridHour).toBe(AT - 4 * HOUR));
    play.click();
    expect(play.textContent).toBe('▶');
    expect(wrote).toHaveBeenCalledTimes(1);
    state.layerVisibility['ba-interchange'] = false;
  });
});

describe('WECC region shading', () => {
  type Zones = { features: { properties: { zone: string; on: boolean } }[] };
  const square = { type: 'FeatureCollection', features: [{ type: 'Feature', properties: { zone: 'NW' }, geometry: { type: 'Polygon', coordinates: [] } }] };
  // A fresh controller per test, its shape file answered by `shapes`.
  async function setUp(shapes: () => Promise<unknown>) {
    vi.resetModules();
    vi.doMock('../../src/registry/wecc-zones.json', shapes);
    const g = await import('./grid-ops.js');
    const { state } = await import('../state.js');
    const m = fakeMap();
    const vis: Record<string, string> = {};
    const setData = vi.fn<(d: Zones) => void>();
    const zonesSrc = { setData };
    state.map = {
      ...m.map,
      getSource: (id: string) => id === 'ba-interchange-zones' ? zonesSrc : m.map.getSource(id),
      getLayer: (id: string) => id.startsWith('bai-zone') ? {} : undefined,
      setLayoutProperty: (id: string, _p: string, v: string) => { vis[id] = v; },
    } as unknown as typeof state.map;
    state.layerVisibility['ba-interchange'] = true;
    const show = async (group: string) => { g.setGridView(AT, group, 'bubble'); await vi.dynamicImportSettled(); await flush(); };
    return { g, state, m, vis, setData, show };
  }
  const answer = async () => ({ default: square });
  const hidden = { 'bai-zones': 'none', 'bai-zone-lines': 'none' };
  const visible = { 'bai-zones': 'visible', 'bai-zone-lines': 'visible' };

  it('shows only in the WECC region grouping, and not once the layer is off', async () => {
    const { state, vis, setData, show } = await setUp(answer);
    for (const group of ['ba', 'region', 'interconnect', 'wecc']) {
      await show(group);
      expect(vis, group).toEqual(hidden);
    }
    expect(setData).not.toHaveBeenCalled();
    await show('zone');
    expect(vis).toEqual(visible);
    expect(setData).toHaveBeenCalled();
    state.layerVisibility['ba-interchange'] = false;
    await show('zone');
    expect(vis).toEqual(hidden);
  });

  it('draws nothing when the shapes land after the layer is switched off', async () => {
    let land!: () => void;
    const gate = new Promise<void>(r => { land = r; });
    const { g, state, vis, setData, show } = await setUp(async () => { await gate; return { default: square }; });
    await show('zone');
    state.layerVisibility['ba-interchange'] = false;
    g.setGridView(AT, 'zone', 'bubble');
    land();
    await vi.dynamicImportSettled();
    await flush();
    expect(setData).not.toHaveBeenCalled();
    expect(vis).toEqual(hidden);
  });

  it('keeps the bubbles when the shapes fail to load, and tries again at the next paint', async () => {
    let fail = true;
    const { m, setData, show } = await setUp(async () => {
      if (fail) { fail = false; throw new Error('offline'); }
      return { default: square };
    });
    let diagnostics = 0;
    const count = () => { diagnostics++; };
    window.addEventListener('tm:diagerror', count);
    await show('zone');
    await vi.waitFor(() => expect(diagnostics).toBeGreaterThan(0));
    window.removeEventListener('tm:diagerror', count);
    expect(diagnostics).toBe(1);
    expect(m.data.nodes.features.length).toBeGreaterThan(0);
    await show('zone');
    expect(setData).toHaveBeenCalled();
  });

  it('sets the shading once for hour after hour, and a selection redraws it without a paint', async () => {
    const { g, setData, show } = await setUp(answer);
    await show('zone');
    await show('zone');
    expect(setData).toHaveBeenCalledTimes(1);
    const painted = vi.fn();
    g.onGridPaint(painted);
    g.setGridSelection('Z-NW');
    expect(setData).toHaveBeenCalledTimes(2);
    expect(setData.mock.lastCall![0].features[0].properties.on).toBe(true);
    expect(painted).not.toHaveBeenCalled();
  });
});
