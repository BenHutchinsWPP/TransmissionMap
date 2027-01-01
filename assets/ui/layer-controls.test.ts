// @vitest-environment jsdom
// Pins the eight view-setting inputs on layer rows: their markup (English and
// French, against layer-controls.golden.json), the pick, its one 'url:write' and
// the repaint after an applied view. Rows come from ui-layer-rows.ts, the
// controls on them from layer-controls.ts, an applied view through panel-mirror.ts, on a
// recording fake map built by the real layer builders.
// Rewrite the JSON with:
//   UPDATE_ROW_CONTROLS=1 npm test -- assets/ui/layer-controls.test.ts
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import type { LayerSpecification } from 'maplibre-gl';

vi.mock('../basemap.js', async () => {
  const { state } = await import('../state.js');
  return {
    switchBasemap: vi.fn((b: string) => { state.basemap = b; }),
    switchProjection: vi.fn((p: string) => { state.projection = p; }),
    setBasemapLabels: vi.fn(),
  };
});
vi.mock('../terrain.js', async () => {
  const { state } = await import('../state.js');
  return {
    setTerrain3d: vi.fn((on: boolean) => { state.terrain3d = on; }),
    setBuildings3d: vi.fn((on: boolean) => { state.buildings3d = on; }),
    setHillshade: vi.fn((on: boolean) => { state.hillshade = on; }),
  };
});
vi.mock('../grid-ops/eia930-read.js', () => ({
  hourRange: async () => ({ ok: false, reason: 'offline' }),
  readHour: async () => ({ ok: false, reason: 'offline' }),
}));

import { state } from '../state.js';
import { on } from '../state-bus.js';
import { addAllLayers } from '../layers/add-all-layers.js';
import { LAYERS } from '../../src/registry/index.js';
import { applyView, seedView } from '../view-state.js';
import { setLayerVisibility } from '../visibility.js';
import { panelRows, PANEL_GROUPS } from './ui-layer-rows.js';
import { renderPanel } from './panel-mirror.js';
import { loadDictionary, setLocale } from '../../src/i18n/index.js';
import { wireLayerControls } from './layer-controls.js';

type Spec = LayerSpecification & { paint?: Record<string, unknown>; layout?: Record<string, unknown>; filter?: unknown };

// As in panel-mirror.test.ts.
function recordingMap() {
  const layers = new Map<string, Spec>();
  const sources = new Set<string>();
  // A held source's setUrl lands its metadata at once.
  const handlers: Record<string, ((e: object) => void)[]> = {};
  const known: Record<string, unknown> = {
    on: (t: string, h: (e: object) => void) => { (handlers[t] ??= []).push(h); },
    off: (t: string, h: (e: object) => void) => { handlers[t] = (handlers[t] ?? []).filter(f => f !== h); },
    addLayer: (spec: Spec) => { layers.set(spec.id, structuredClone(spec)); },
    addSource: (id: string) => { sources.add(id); },
    getLayer: (id: string) => layers.get(id),
    getSource: (id: string) => (sources.has(id) ? {
      setUrl: () => [...(handlers.sourcedata ?? [])].forEach(h => h({ type: 'sourcedata', sourceId: id, sourceDataType: 'metadata' })),
      setData: () => {},
      updateImage: () => {},
    } : undefined),
    getZoom: () => 5,
    getCenter: () => ({ lat: 39.5, lng: -98.35 }),
    getBearing: () => 0,
    getPitch: () => 0,
    getContainer: () => document.createElement('div'),
    getPaintProperty: (id: string, p: string) => layers.get(id)?.paint?.[p],
    getLayoutProperty: (id: string, p: string) => layers.get(id)?.layout?.[p],
    setPaintProperty: (id: string, p: string, v: unknown) => {
      const l = layers.get(id)!;
      l.paint = { ...l.paint, [p]: v };
    },
    setLayoutProperty: (id: string, p: string, v: unknown) => {
      const l = layers.get(id)!;
      l.layout = { ...l.layout, [p]: v };
    },
    setFilter: (id: string, f: unknown) => { layers.get(id)!.filter = f ?? undefined; },
  };
  const map = new Proxy(known, { get: (t, k: string) => t[k] ?? vi.fn() });
  state.map = map as unknown as typeof state.map;
  state.mapReady = true;
  addAllLayers();
}

// Once per file: each adds a listener to `document` for good.
function wireAll() {
  wireLayerControls();
}
wireAll();

let urlWrites = 0;
on('url:write', () => { urlWrites++; });

type Value = string | boolean | null;
interface Row {
  name: string;
  selector: string;
  layer: string;
  kind: 'buttons' | 'select' | 'checkbox';
  field: 'ogfColorBy' | 'westtecColorBy' | 'weatherVar' | 'nriHazard' | 'gridGroup' | 'gridGlyph' | 'gridNumbers' | 'routeConcern';
  /** What the control shows: before the pick, after it, after the third view. */
  start: Value; picked: Value; third: Value;
  /** The state field's default, and what the control shows for it. */
  def: Value; shownDef: Value;
  /** The colour-by legends dimmed before and after the pick. */
  dims?: [before: string, after: string];
}

const ROWS: Row[] = [
  { name: 'OGF colour-by', selector: '[data-ogf-colorby]', layer: 'ogf-planned-transmission', kind: 'buttons',
    field: 'ogfColorBy', start: 'region', picked: 'status', third: 'region', def: 'region', shownDef: 'region',
    dims: ['ogfStatusLegend', 'ogfRegionLegend'] },
  { name: 'WestTEC colour-by', selector: '[data-westtec-colorby]', layer: 'westtec-10yr', kind: 'buttons',
    field: 'westtecColorBy', start: 'scenario', picked: 'dataset', third: 'scenario', def: 'scenario', shownDef: 'scenario',
    dims: ['westtecDatasetLegend', 'westtecScenarioLegend'] },
  { name: 'weather variable', selector: 'select[data-weather-var-select]', layer: 'weather-live', kind: 'select',
    field: 'weatherVar', start: 'tempwind', picked: 'rh', third: 'cloud', def: 'tempwind', shownDef: 'tempwind' },
  { name: 'NRI hazard', selector: 'select[data-nri-hazard-select]', layer: 'fema-nri', kind: 'select',
    field: 'nriHazard', start: 'RISK', picked: 'WFIR', third: 'HAIL', def: 'RISK', shownDef: 'RISK' },
  { name: 'grid grouping', selector: 'select[data-grid-group-select]', layer: 'ba-interchange', kind: 'select',
    field: 'gridGroup', start: 'ba', picked: 'wecc', third: 'interconnect', def: 'ba', shownDef: 'ba' },
  { name: 'grid glyph', selector: 'select[data-grid-glyph-select]', layer: 'ba-interchange', kind: 'select',
    field: 'gridGlyph', start: 'bubble', picked: 'disc', third: 'bubble', def: 'bubble', shownDef: 'bubble' },
  { name: 'grid numbers', selector: 'input[data-grid-numbers-toggle]', layer: 'ba-interchange', kind: 'checkbox',
    field: 'gridNumbers', start: true, picked: false, third: true, def: null, shownDef: true },
  { name: 'routing concern', selector: 'select[data-route-concern-select]', layer: 'route-constraints', kind: 'select',
    field: 'routeConcern', start: 'what-constrains', picked: 'floodplain', third: 'tribal', def: 'what-constrains',
    shownDef: 'what-constrains' },
];

const LEGENDS = ['ogfRegionLegend', 'ogfStatusLegend', 'westtecScenarioLegend', 'westtecDatasetLegend'];

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
  HTMLCanvasElement.prototype.getContext = (() => null) as unknown as typeof HTMLCanvasElement.prototype.getContext;
  state.map = null;
  state.mapReady = false;
  state.layerVisibility = {};
  state.legendFilters = {};
  state.layerFilters = {};
  state.genMode = {};
  seedView({});
  state.regionScope = 'usa';
  document.body.innerHTML = `
    <div class="layers-body">
      ${PANEL_GROUPS.map(g => `<div class="layer-section" data-collapsible><div id="layer-rows-${g}"></div></div>`).join('')}
    </div>
    ${LEGENDS.map(id => `<div id="${id}"></div>`).join('')}`;
  recordingMap();
});

const q = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel);

function shown(row: Row): Value | Value[] {
  if (row.kind === 'buttons') {
    const attr = row.selector.slice(1, -1);
    const active = [...document.querySelectorAll(`${row.selector}.gen-mode-btn--active`)].map(b => b.getAttribute(attr));
    return active.length === 1 ? active[0] : active;
  }
  const el = q<HTMLInputElement>(row.selector)!;
  return row.kind === 'checkbox' ? el.checked : el.value;
}

const button = (row: Row, value: Value) => q(`[${row.selector.slice(1, -1)}="${value}"]`)!;

function pick(row: Row, value: Value) {
  if (row.kind === 'buttons') { button(row, value).click(); return; }
  const el = q<HTMLInputElement>(row.selector)!;
  if (row.kind === 'checkbox') el.checked = value as boolean;
  else el.value = value as string;
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

function show(row: Row) {
  setLayerVisibility(row.layer, true);
  renderPanel();
  urlWrites = 0;
}

const dimmed = (row: Row) => LEGENDS
  .filter(id => row.dims!.includes(id) && q(`#${id}`)!.classList.contains('legend--not-color-key'));

// Tests here build and repaint every layer row: seconds of work on a busy machine.
vi.setConfig({ testTimeout: 20_000 });

describe('row control markup', () => {
  const FILE = 'assets/ui/layer-controls.golden.json';   // from the repo root; jsdom has no file: URL

  function blocks(): Record<string, string[]> {
    const visible = Object.fromEntries(LAYERS.map(l => [l.id, true]));
    const host = document.createElement('div');
    host.innerHTML = Object.values(panelRows(LAYERS, { scope: 'usa', visible })).map(r => r.html).join('');
    const out: Record<string, string[]> = {};
    for (const block of host.querySelectorAll('.gen-mode')) {
      if (!ROWS.some(r => block.querySelector(r.selector))) continue;
      let row = block.previousElementSibling!;
      while (!row.matches('.layer-row')) row = row.previousElementSibling!;
      (out[row.querySelector<HTMLElement>('[data-layer-id]')!.dataset.layerId!] ??= []).push(block.outerHTML);
    }
    for (const r of ROWS) expect(host.querySelector(`.gen-mode ${r.selector}`), r.name).not.toBeNull();
    return out;
  }

  it('matches the golden file in English and French', async () => {
    const en = blocks();
    await loadDictionary('fr');
    setLocale('fr');
    let fr: Record<string, string[]>;
    try {
      fr = blocks();
    } finally {
      setLocale('en');
    }
    if (process.env.UPDATE_ROW_CONTROLS === '1') writeFileSync(FILE, `${JSON.stringify({ en, fr }, null, 2)}\n`);
    expect({ en, fr }).toEqual(JSON.parse(readFileSync(FILE, 'utf8')));
  });
});

describe('row control behaviour', () => {
  it.each(ROWS)('$name: a pick writes once and an applied view repaints it', (row) => {
    show(row);
    expect(state[row.field]).toBe(row.def);
    expect(shown(row)).toBe(row.start);
    if (row.dims) expect(dimmed(row)).toEqual([row.dims[0]]);

    pick(row, row.picked);
    expect(state[row.field]).toBe(row.picked);
    expect(urlWrites, 'url:write per pick').toBe(1);
    expect(shown(row)).toBe(row.picked);
    if (row.dims) expect(dimmed(row)).toEqual([row.dims[1]]);

    applyView({ layerVisibility: { [row.layer]: true }, [row.field]: row.third });
    expect(shown(row), 'third value').toBe(row.third);

    // Reset switches the layer off; its row stays, and is painted.
    applyView({});
    expect(state[row.field]).toBe(row.def);
    expect(shown(row), 'default').toBe(row.shownDef);
  });

  it('a grouping pick repaints the numbers checkbox while no choice is held', () => {
    const [group, numbers] = ['grid grouping', 'grid numbers'].map(n => ROWS.find(r => r.name === n)!);
    show(group);
    expect(shown(numbers)).toBe(true);
    pick(group, 'wecc');
    expect(state.gridNumbers).toBeNull();
    expect(shown(numbers)).toBe(false);
  });

  it.each(ROWS.filter(r => r.kind === 'buttons'))('$name: the active button does nothing; a child of a button is handled', (row) => {
    show(row);
    button(row, row.start).click();
    expect(state[row.field]).toBe(row.start);
    expect(urlWrites).toBe(0);
    const child = button(row, row.picked).appendChild(document.createElement('span'));
    child.click();
    expect(state[row.field]).toBe(row.picked);
    expect(urlWrites).toBe(1);
  });
});
