// @vitest-environment jsdom
// The Near-term layer: the committed sample fits the layer's fields, the table groups, sums and sorts it, the Area
// filter reaches its rows, a row without shape or miles stays blank rather than 0, warning and watch differ without
// colour, the outlines keep their own filters, its clicks sit between the weather alerts and a fire's flame, outside
// text stays text, and a production build holds none of it.
// Deps: scripts/fixtures/wildfire_ahead.geojson, ./index.js, ./field-schema.js, assets/layers/map-layers-conditions.ts
// and wildfire-ahead-labels.ts, assets/filters.ts, assets/ui/ui-table.ts, assets/query/dataset-query.ts and
// dataset-core.ts, assets/agent/tools.ts, assets/popup-format.ts.
import { describe, it, expect, vi, beforeAll, afterAll, afterEach, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';

// jsdom has no CSS.escape.
(globalThis as { CSS?: unknown }).CSS ??= { escape: (s: string) => s.replace(/["\\]/g, '\\$&') };

import { layerById } from './index.js';
import type { AreaFilter } from './area-filter.js';
import { featureName } from './feature-name.js';
import { FIELD_SCHEMA } from './field-schema.js';
import { state } from '../../assets/state.js';
import { effectiveFilter, setWhere, setArea } from '../../assets/filters.js';
import { registerBaseFilter } from '../../assets/layers/base-filters.js';
import { layerSourceId } from '../../assets/layers/layer-source.js';
import { planWildfireAhead } from '../../assets/layers/map-layers-conditions.js';
import { planWildfireAheadLabels } from '../../assets/layers/wildfire-ahead-labels.js';
import { showTable, closeTable, defaultColumns, defaultSumField } from '../../assets/ui/ui-table.js';
import { installDrawerEnv, resetDrawerEnv } from '../../assets/ui/test-drawer-env.js';
import { allowedFields, aggregate, describe as describeLayer, query } from '../../assets/query/dataset-query.js';
import { buildPopupHtml } from '../../assets/popup-format.js';
import { shapeSlots, planShape } from '../../assets/query/dataset-core.js';
import { modelView } from '../../assets/agent/tools.js';

const ID = 'wildfire-ahead';
const PRODUCTS = ['Red Flag Warning', 'Fire Weather Watch'];
const FIXTURE: GeoJSON.Feature[] =
  JSON.parse(readFileSync('scripts/fixtures/wildfire_ahead.geojson', 'utf8')).features;

const unknown: GeoJSON.Feature = {
  type: 'Feature', geometry: null as unknown as GeoJSON.Geometry,
  properties: { alert_id: 'none', product: 'Red Flag Warning', office: 'NWS Elko', starts_utc: null, ends_utc: null,
    issued_utc: null, mi_200: null, mi_500: null, ba_miles: null, states: null, ba: null, nerc: null },
};
const zero: GeoJSON.Feature = {
  ...FIXTURE[2], properties: { ...FIXTURE[2].properties, alert_id: 'zero', office: 'NWS Pendleton', mi_200: 0, mi_500: 0, ba_miles: null },
};

const load = (features: GeoJSON.Feature[]) => {
  const src = layerSourceId(ID);
  state.sourcesData[src] = features;
  state.sourcesLoaded[src] = true;
};
const fields = () => {
  const d = describeLayer(ID);
  if (!d.ok || !d.result.queryable) throw new Error(`${ID} is not queryable`);
  return d.result;
};
const offices = async (opts: Parameters<typeof query>[1]) => {
  const r = await query(ID, opts);
  if (!r.ok) throw new Error(JSON.stringify(r));
  return r.result.rows.map(row => row.props.office);
};
const popup = (p: Record<string, unknown>) => {
  const el = document.createElement('div');
  el.innerHTML = buildPopupHtml('wildfire-ahead-fill', p)!;
  return el;
};

beforeEach(() => { load(FIXTURE); state.where = {}; state.area = null; state.liveFcMeta = {}; });

describe('near-term fields', () => {
  it('allows every sample property', () => {
    expect(FIXTURE).toHaveLength(3);
    for (const f of FIXTURE) expect(Object.keys(f.properties!).filter(k => !allowedFields(ID).includes(k))).toEqual([]);
  });

  it('has its fields in order, the products as a closed list, and summable miles', () => {
    const schema = FIELD_SCHEMA.wildfire_ahead;
    expect(Object.keys(schema)).toEqual(['product', 'mi_200', 'mi_500', 'states', 'ba', 'nerc']);
    expect(schema.product.values).toEqual(PRODUCTS);
    for (const f of FIXTURE) expect(PRODUCTS).toContain(f.properties!.product);
    expect([schema.mi_200.additive, schema.mi_500.additive]).toEqual([undefined, undefined]);
    expect([schema.mi_200.areaTotal, schema.mi_500.areaTotal]).toEqual([true, true]);
  });

  it('refuses miles summed by a region list, and counts by one', async () => {
    const summed = await aggregate(ID, { groupBy: 'ba', sum: ['mi_200'] });
    expect(summed).toMatchObject({ ok: false, reason: expect.stringMatching(/"mi_200".*"ba".*each region would get the row's whole amount/) });
    const counted = await aggregate(ID, { groupBy: 'ba' });
    expect(counted.ok && counted.result.groups.length).toBeGreaterThan(1);
  });

  it('counts beside a sum the rows without miles, and only then', async () => {
    load([unknown, FIXTURE[0], FIXTURE[2]]);
    const r = await aggregate(ID, { groupBy: 'product', sum: ['mi_200'] });
    if (!r.ok) throw new Error(JSON.stringify(r));
    expect(r.result.groups.map(g => [g.key, g.sums.mi_200, g.uncounted])).toEqual([
      ['Red Flag Warning', 1240, { mi_200: 1 }], ['Fire Weather Watch', 265, undefined]]);
    expect('uncounted' in r.result.groups[1]).toBe(false);
    const told = modelView('aggregate', r.result, 8192).data as { groups: { uncounted?: unknown }[] };
    expect(told.groups.map(g => g.uncounted)).toEqual([{ mi_200: 1 }, undefined]);
  });

  it('gives templates no miles to sum, only to bin', () => {
    expect(shapeSlots(ID)!.measure).toEqual(['count', 'area_km2']);
    expect(shapeSlots(ID)!.bins).toEqual(expect.arrayContaining(['mi_200', 'mi_500']));
    expect(planShape(ID, { measure: 'mi_200' })).toMatch(/"mi_200" cannot be summed.*sum it with aggregate.*measure takes count, area_km2$/);
  });

  it('starts with the seven columns and sums mi_200 first', () => {
    const { fields: f, idField } = fields();
    expect(defaultColumns(ID, f, idField)).toEqual(['product', 'office', 'starts_utc', 'ends_utc', 'mi_200', 'mi_500', 'ba_miles']);
    expect(defaultSumField(f)).toBe('mi_200');
  });

  it('adds the miles up by product', async () => {
    const r = await aggregate(ID, { groupBy: 'product', sum: ['mi_200'] });
    if (!r.ok) throw new Error(JSON.stringify(r));
    expect(r.result.groups.map(g => [g.key, g.sums.mi_200])).toEqual([['Red Flag Warning', 1660], ['Fire Weather Watch', 265]]);
    expect(r.result.groups.reduce((n, g) => n + g.sums.mi_200, 0)).toBe(1925);
  });

  it('is named by its product and office', () => {
    expect(featureName('wildfire-ahead-fill', FIXTURE[0].properties!)).toBe('Red Flag Warning, NWS Medford');
    expect(featureName(ID, { product: 'Fire Weather Watch', office: null })).toBe('Fire Weather Watch');
  });
});

describe('near-term rows', () => {
  const AREAS: [string, AreaFilter, string[]][] = [
    ['balancing area', { kind: 'ba', codes: ['NEVP'] }, ['NWS Reno']],
    ['WECC', { kind: 'nerc', codes: ['WECC'] }, ['NWS Medford', 'NWS Reno', 'NWS Boise']],
    ['state', { kind: 'states', codes: ['OR'] }, ['NWS Medford']],
  ];

  it.each(AREAS)('are kept by an Area of a %s', async (_name, area, expected) => {
    expect(await offices({ area })).toEqual(expected);
  });

  it('keeps a row without shape or miles, also as on the map', async () => {
    load([...FIXTURE, unknown]);
    const map = state.map;
    state.map = { getLayer: () => ({}), getZoom: () => 5 } as unknown as typeof state.map;
    state.layerVisibility[ID] = true;
    for (const l of planWildfireAhead()) if ('layer' in l) registerBaseFilter(l.layer.id, (l.layer as { filter?: never }).filter ?? null);
    try {
      expect(await offices({})).toContain('NWS Elko');
      expect(await offices({ asDrawn: true })).toContain('NWS Elko');
    } finally {
      state.map = map;
      state.layerVisibility[ID] = false;
    }
  });
});

describe('near-term map layers', () => {
  const styles = () => [...planWildfireAhead(), ...planWildfireAheadLabels()]
    .flatMap(s => 'layer' in s ? [s.layer as unknown as { id: string; filter?: unknown; paint: Record<string, unknown> }] : []);
  const styled = (id: string) => styles().find(s => s.id === id)!;

  it('plans the layers the registry lists', () => {
    expect(styles().map(s => s.id)).toEqual(layerById(ID)!.mapLayerIds);
  });

  it('tells a watch from a warning by its dashed outline', () => {
    expect(styled('wildfire-ahead-warning').paint['line-dasharray']).toBeUndefined();
    expect(styled('wildfire-ahead-watch').paint['line-dasharray']).toEqual(expect.any(Array));
    expect(styled('wildfire-ahead-warning').filter).toEqual(['==', ['get', 'product'], 'Red Flag Warning']);
    expect(styled('wildfire-ahead-watch').filter).toEqual(['==', ['get', 'product'], 'Fire Weather Watch']);
  });

  it('keeps the outlines\' own filters under a condition and an Area', () => {
    for (const s of styles()) registerBaseFilter(s.id, (s.filter as never) ?? null);
    expect(setWhere(ID, [{ field: 'mi_200', op: '>', value: 300 }])).toBeNull();
    expect(setArea({ kind: 'ba', codes: ['NEVP'] })).toBeNull();
    for (const id of ['wildfire-ahead-warning', 'wildfire-ahead-watch']) {
      const made = JSON.stringify(effectiveFilter(id));
      expect(made).toContain(JSON.stringify(styled(id).filter));
      expect(made).toContain('mi_200');
      expect(made).toContain('NEVP');
    }
    for (const id of ['wildfire-ahead-fill', 'wildfire-ahead-label']) expect(JSON.stringify(effectiveFilter(id))).toContain('mi_200');
  });

  it('wins a click over the weather alert areas and loses it to a fire\'s flame', () => {
    const area = layerById(ID)!.clickPriority!['wildfire-ahead-fill'];
    expect(area).toBeGreaterThan(layerById('nws-alerts')!.clickPriority!['nws-alerts-fill']);
    expect(area).toBeLessThan(layerById('wildfire-board')!.clickPriority!['wildfire-board-symbols']);
  });
});

describe('near-term popup', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-07-14T21:20:00Z') }));
  afterEach(() => vi.useRealTimers());
  const lines = (p: Record<string, unknown>) => [...popup(p).children].map(c => c.textContent!.trim());

  it('says the row in words', () => {
    expect(lines(FIXTURE[0].properties!)).toEqual([
      'Red Flag Warning, NWS Medford',
      'Office NWS Medford',
      'Starts Thu 11:00 PDT',
      'Ends Fri 20:00 PDT',
      'Mapped line miles in the area: 1,240 at 200 kV and up, 310 of them at 500 kV and up',
      'Line miles by balancing area BPAT 610, PACW 380, CISO 250',
      'US only: Canada is not covered.',
      'Not an alarm. Confirm with your own tools and the incident command.',
    ]);
  });

  it('says first that a sample file is a sample', () => {
    state.liveFcMeta = { [ID]: { sample: true } };
    expect(lines(FIXTURE[0].properties!)[0]).toBe('Sample: invented fires and figures.');
  });

  it('says not counted for no miles, and 0 for none', () => {
    const none = lines(unknown.properties!);
    expect(none).toContain('Mapped line miles in the area: not counted');
    expect(none.join()).not.toMatch(/null|Starts|Ends|0 at/);
    expect(lines(zero.properties!)).toContain('Mapped line miles in the area: 0 at 200 kV and up, 0 of them at 500 kV and up');
  });

  it('says the area may be incomplete when zones are named and miles are not counted', () => {
    const PART = 'The area shown may be incomplete.';
    const part = lines({ ...unknown.properties, states: '|NV|' });
    expect(part[part.indexOf('Mapped line miles in the area: not counted') + 1]).toBe(PART);
    for (const p of [unknown.properties!, FIXTURE[0].properties!, zero.properties!]) expect(lines(p)).not.toContain(PART);
  });

  it('keeps an outside office as text', () => {
    const el = popup({ ...FIXTURE[0].properties, office: '<img src=x onerror=alert(1)>' });
    expect(el.querySelector('img')).toBeNull();
    expect(el.textContent).toContain('<img src=x onerror=alert(1)>');
  });
});

describe('near-term table', () => {
  const all = (sel: string) => [...document.querySelectorAll<HTMLElement>(sel)];
  const rows = () => all('.td-row').sort((a, b) => Number(a.dataset.i) - Number(b.dataset.i));
  const column = (field: string) => all('.tabulator-col').findIndex(c => c.querySelector(`.td-sort[data-sort="${field}"]`));
  const cells = (field: string) => rows().map(r => r.querySelectorAll<HTMLElement>('.tabulator-cell')[column(field)].textContent);
  const open = async (n: number) => {
    await showTable({ layerId: ID });
    await vi.waitFor(() => expect(rows()).toHaveLength(n));
  };
  beforeAll(() => {
    const env = installDrawerEnv();
    Object.defineProperty(env.container, 'clientHeight', { value: 800, configurable: true });
  });
  afterAll(resetDrawerEnv);
  beforeEach(() => vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-07-14T21:20:00Z') }));
  afterEach(() => { vi.useRealTimers(); closeTable(); });

  it('opens by the miles, largest first, with Pacific times and bars by product', async () => {
    load([FIXTURE[2], FIXTURE[0], FIXTURE[1]]);
    await open(3);
    expect(cells('office')).toEqual(['NWS Medford', 'NWS Reno', 'NWS Boise']);
    expect(cells('mi_200')).toEqual(['1,240', '420', '265']);
    expect(cells('starts_utc')).toEqual(['Thu 11:00 PDT', 'today 12:00 PDT', 'Wed 13:00 PDT']);
    expect(all('.td-bar-val').map(e => e.textContent)).toEqual(['1,660', '265']);
    expect(document.querySelector('.td-total')!.textContent).toBe('1,925');
    expect(all('.td-sort').map(e => e.textContent)).toEqual(['Product', 'Office', 'Starts', 'Ends',
      'Line miles, 200 kV and up', 'Line miles, 500 kV and up', 'Line miles by balancing area']);
  });

  it('leaves miles that were not counted blank and writes 0 for none', async () => {
    load([zero, unknown]);
    await open(2);
    expect(cells('office')).toEqual(['NWS Pendleton', 'NWS Elko']);
    expect(cells('mi_200')).toEqual(['0', '']);
    expect(cells('mi_500')).toEqual(['0', '']);
  });

  const barValues = () => all('.td-bar-val').map(e => e.textContent);
  const total = () => document.querySelector('.td-total')!.textContent;
  const note = () => document.querySelector('.td-note')!.textContent;
  const OVERLAP = 'Overlapping alerts count the same line more than once.';
  const LEFT_OUT = 'Line miles were not counted for 1 warning or watch; the sums leave it out.';

  it('reads a bar with no counted miles as not counted, and the total as a floor', async () => {
    load([unknown, FIXTURE[2]]);
    await open(2);
    expect(barValues()).toEqual(['265', 'not counted']);
    expect(total()).toBe('≥ 265');
    expect(document.querySelector('.td-fold-total')!.textContent).toBe('≥ 265');
    expect(all('.td-bar').map(b => b.title)).toEqual(['Fire Weather Watch: 265 · 1 rows', 'Red Flag Warning: not counted · 1 rows']);
    expect(note()).toBe(`${LEFT_OUT} ${OVERLAP}`);
    const sum = document.querySelector<HTMLSelectElement>('.td-sum')!;
    sum.value = '';
    sum.dispatchEvent(new Event('change', { bubbles: true }));
    await vi.waitFor(() => expect(note()).toBe(''));
    expect(total()).toBe('2');
  });

  it('reads a bar with some rows uncounted as a floor', async () => {
    load([FIXTURE[0], unknown]);
    await open(2);
    expect(barValues()).toEqual(['≥ 1,240']);
    expect(total()).toBe('≥ 1,240');
  });

  it('says not counted for a total with no row counted, and only the overlap for all counted', async () => {
    load([unknown]);
    await open(1);
    expect(total()).toBe('not counted');
    closeTable();
    load(FIXTURE);
    await open(3);
    expect(note()).toBe(OVERLAP);
  });

  it('keeps an outside office as text', async () => {
    load([{ ...FIXTURE[0], properties: { ...FIXTURE[0].properties, office: '<img src=x onerror=alert(1)>' } }]);
    await open(1);
    expect(cells('office')).toEqual(['<img src=x onerror=alert(1)>']);
    expect(document.querySelector('.td-row img')).toBeNull();
  });
});

describe('near-term in production', () => {
  it('is not in the registry, plans nothing, has no card and starts no labels', async () => {
    const urlCode = layerById(ID)!.urlCode;
    vi.stubEnv('DEV', false);
    vi.resetModules();
    try {
      const registry = await import('./index.js');
      const layers = await import('../../assets/layers/map-layers-conditions.js');
      const labels = await import('../../assets/layers/wildfire-ahead-labels.js');
      const legend = await import('../../assets/ui/wildfire-legend.js');
      const own = (await import('../../assets/state.js')).state;
      expect(registry.layerById(ID)).toBeNull();
      expect(registry.LAYERS.filter(l => l.id === ID || l.urlCode === urlCode)).toEqual([]);
      expect(layers.planWildfireAhead()).toEqual([]);
      expect(labels.planWildfireAheadLabels()).toEqual([]);
      const setData = vi.fn();
      own.map = { getSource: () => ({ setData }) } as unknown as typeof own.map;
      labels.startWildfireAheadLabels();
      expect(setData).not.toHaveBeenCalled();
      own.layerVisibility = { [ID]: true };
      document.body.innerHTML = '<div id="legendContainer"></div>';
      expect(legend.updateWildfireLegends()).toBe(false);
      expect(document.getElementById(`${ID}-legend`)).toBeNull();
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });
});
