// @vitest-environment jsdom
// The Past layer: the sample fits the layer's fields and its rows agree with each other, the table groups by
// year and sums each mile once a year, the Area filter reaches its rows, the timeline fits and no line becomes a
// grouping, the line lies over the transmission lines and under the flames and is tapped before them, the popup gives
// the miles inside one perimeter with the record's limits, outside text stays text, and a production build holds none
// of it. The fire outlines: the sample outlines hold the sample rows, the fill lies under the lines, is not tapped or
// queried, has the rows' credit and its own card.
// Deps: scripts/fixtures/fire_history_sample.geojson and fire_history_fires.geojson, ./index.js, ./area-filter.js,
// ./field-schema.js, assets/layers
// (map-layers-conditions.ts, add-all-layers.ts), assets/ui (ui-table.ts, wildfire-legend.ts, wildfire-cells.ts),
// assets/query (dataset-query.ts, dataset-core.ts), assets/popup-format.ts, assets/popup.ts, assets/templates.
import { describe, it, expect, vi, beforeAll, afterAll, afterEach, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { createPropertyExpression, featureFilter, v8 } from '@maplibre/maplibre-gl-style-spec';
import type { FilterSpecification } from 'maplibre-gl';

// jsdom has no CSS.escape.
(globalThis as { CSS?: unknown }).CSS ??= { escape: (s: string) => s.replace(/["\\]/g, '\\$&') };

import { layerById, LAYERS } from './index.js';
import { areaFlag, type AreaFilter } from './area-filter.js';
import { featureName } from './feature-name.js';
import { FIELD_SCHEMA } from './field-schema.js';
import { rolesOf } from './field-roles.js';
import { OSM_CREDIT } from './sources.js';
import { state } from '../../assets/state.js';
import { layerSourceId } from '../../assets/layers/layer-source.js';
import { planFireHistoryLines, planFireHistoryFires } from '../../assets/layers/map-layers-conditions.js';
import { addAllLayers } from '../../assets/layers/add-all-layers.js';
import { showTable, closeTable, defaultColumns, defaultSumField } from '../../assets/ui/ui-table.js';
import { labelOf } from '../../assets/ui/wildfire-cells.js';
import { updateWildfireLegends } from '../../assets/ui/wildfire-legend.js';
import { installDrawerEnv, resetDrawerEnv } from '../../assets/ui/test-drawer-env.js';
import { allowedFields, aggregate, describe as describeLayer, query } from '../../assets/query/dataset-query.js';
import { shapeSlots } from '../../assets/query/dataset-core.js';
import { buildPopupHtml } from '../../assets/popup-format.js';
import { CLICKABLE_LAYERS } from '../../assets/popup.js';
import { templatesFor } from '../../assets/templates/catalogue.js';
import { formChoices, validateTemplateArgs } from '../../assets/templates/template-accepts.js';

const ID = 'fire-history-lines';
const FIXTURE: GeoJSON.Feature[] =
  JSON.parse(readFileSync('scripts/fixtures/fire_history_sample.geojson', 'utf8')).features;
const props = (f: GeoJSON.Feature) => f.properties as Record<string, unknown> & {
  id: string; line_id: string; fire_id: string; year: string; states: string; miles: number; miles_inside: number;
  spans: [number, number][] | null;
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
const sums = async (opts: { area?: AreaFilter } = {}) => {
  const r = await aggregate(ID, { groupBy: 'year', sum: ['miles'], ...opts });
  if (!r.ok) throw new Error(JSON.stringify(r));
  return Object.fromEntries(r.result.groups.map(g => [String(g.key), Math.round(g.sums.miles * 1000) / 1000]));
};

beforeEach(() => { load(FIXTURE); state.where = {}; state.area = null; state.liveFcMeta = {}; });

/** The style layers addAllLayers adds, bottom first. */
const addedOrder = () => {
  const added: string[] = [];
  const known: Record<string, unknown> = {
    addLayer: (spec: { id: string }) => { added.push(spec.id); },
    getLayer: (id: string) => added.includes(id) ? {} : undefined,
    getSource: () => undefined,
    getZoom: () => 0,
    getContainer: () => document.createElement('div'),
  };
  const map = state.map;
  state.map = new Proxy(known, { get: (t, k: string) => t[k] ?? vi.fn() }) as unknown as typeof state.map;
  try { addAllLayers(); } finally { state.map = map; }
  const at = (id: string) => { const i = added.indexOf(id); expect(i, id).toBeGreaterThanOrEqual(0); return i; };
  return { added, at };
};

describe('fire history sample', () => {
  it('has unique ids of line, fire and state, and no mile counted beyond the miles inside', () => {
    const all = FIXTURE.map(props);
    expect(new Set(all.map(p => p.id)).size).toBe(all.length);
    for (const p of all) {
      expect(p.id).toBe(`${p.line_id}:${p.fire_id}:${p.states.replaceAll('|', '')}`);
      expect(p.miles, p.id).toBeLessThanOrEqual(p.miles_inside);
    }
  });

  it('counts on each way and year the union of the spans', () => {
    const rows = FIXTURE.map(props).filter(p => p.spans);
    const widths = (spans: [number, number][]) => spans.reduce((n, [a, b]) => n + b - a, 0);
    const length = new Map(rows.map(p => [p.line_id, p.miles_inside / widths(p.spans!)]));
    const groups = new Map<string, typeof rows>();
    for (const p of rows) groups.set(`${p.line_id} ${p.year}`, [...(groups.get(`${p.line_id} ${p.year}`) ?? []), p]);
    for (const [key, group] of groups) {
      const union: [number, number][] = [];
      for (const [a, b] of group.flatMap(p => p.spans!).sort((x, y) => x[0] - y[0])) {
        const last = union.at(-1);
        if (last && a <= last[1]) last[1] = Math.max(last[1], b);
        else union.push([a, b]);
      }
      const counted = group.reduce((n, p) => n + p.miles, 0);
      expect(counted, key).toBeCloseTo(widths(union) * length.get(group[0].line_id)!, 2);
    }
  });
});

describe('fire history fields', () => {
  it('allows every sample property but spans', () => {
    for (const f of FIXTURE) expect(Object.keys(f.properties!).filter(k => !allowedFields(ID).includes(k))).toEqual(['spans']);
    expect(fields().fields.map(f => f.name)).not.toContain('spans');
  });

  it('has its fields in order and a closed list of text years that holds every row', () => {
    const schema = FIELD_SCHEMA.fire_history_lines;
    expect(Object.keys(schema)).toEqual(['year', 'miles', 'miles_inside', 'fire_acres', 'nominal_kv', 'fire',
      'operator', 'source', 'states', 'counties', 'ba', 'nerc']);
    expect(schema.year.type).toBe('string');
    expect(schema.year.values).toEqual(Array.from({ length: 2026 - 1984 + 1 }, (_, i) => String(1984 + i)));
    for (const f of FIXTURE) expect(schema.year.values).toContain(props(f).year);
    expect(Object.entries(schema).filter(([, d]) => d.values && !d.list).map(([name]) => name)).toEqual(['year']);
  });

  it('adds the miles up by year', async () => {
    expect(await sums()).toEqual({ 1987: 3.5, 1996: 3.2, 2002: 6.5, 2008: 1.4, 2010: 4.7, 2014: 1.8, 2018: 6.6,
      2020: 13, 2021: 5.7, 2024: 2.4, 2025: 0.7 });
  });

  it('adds the miles of one state up by year', async () => {
    expect(await sums({ area: { kind: 'states', codes: ['CA'] } }))
      .toEqual({ 1996: 1, 2002: 3.859, 2008: 1.4, 2014: 1.8, 2018: 1.5, 2020: 11, 2024: 2.4 });
  });

  it.each([
    ['balancing area', { kind: 'ba', codes: ['BPAT'] }],
    ['state', { kind: 'states', codes: ['OR'] }],
  ] as [string, Extract<AreaFilter, { codes: unknown }>][])('keeps the rows of one %s', async (_name, area) => {
    const r = await query(ID, { area });
    if (!r.ok) throw new Error(JSON.stringify(r));
    const inside = FIXTURE.filter(f => String(f.properties![area.kind]).includes(`|${area.codes[0]}|`));
    expect(inside.length).toBeGreaterThan(0);
    expect(r.result.rows).toHaveLength(inside.length);
    for (const row of r.result.rows) expect(row.props[area.kind]).toContain(`|${area.codes[0]}|`);
  });

  it('starts with the eight columns under their labels and sums miles', () => {
    const { fields: f, idField } = fields();
    const columns = defaultColumns(ID, f, idField);
    expect(columns).toEqual(['year', 'fire', 'miles', 'line', 'nominal_kv', 'operator', 'states', 'ba']);
    expect(columns.map(c => labelOf(ID, c))).toEqual(['Year', 'Fire', 'Line miles inside', 'Line', 'Voltage (kV)',
      'Operator', 'State', 'Balancing area']);
    expect(['miles_inside', 'fire_acres', 'source', 'counties', 'nerc', 'line_id', 'fire_id', 'lines_date']
      .map(c => labelOf(ID, c))).toEqual(['Miles inside this perimeter', 'Fire size (acres)', 'Source', 'County',
      'NERC region', 'Line id', 'Fire id', 'Lines as of']);
    expect(defaultSumField(f)).toBe('miles');
  });

  it('is named by its fire and year', () => {
    expect(featureName('fire-history-lines-stretch', { fire: 'CEDAR', year: '2010' })).toBe('CEDAR, 2010');
    expect(featureName(ID, { fire: null, year: '2010' })).toBeNull();
  });

});

describe('fire history popup', () => {
  const LAYER = 'fire-history-lines-stretch';
  const lines = (over: Record<string, unknown> = {}) => {
    const el = document.createElement('div');
    el.innerHTML = buildPopupHtml(LAYER, { fire: '<img src=x>', year: '2010', miles: 0, miles_inside: 3.2, line: 'A to B',
      nominal_kv: 230, source: 'MTBS', lines_date: '2026-11-30', ...over })!;
    expect(el.querySelector('img')).toBeNull();
    return [...el.children].map(c => c.textContent);
  };

  it('gives the miles inside its own perimeter, not the counted ones, with the record\'s limits', () => {
    expect(lines()).toEqual(['<img src=x>, 2010', 'Miles inside this perimeter 3.2', 'Line A to B', 'Voltage (kV) 230', 'Source MTBS',
      'Small and older fires may be missing from the record.',
      'Lines as mapped in Nov 2026; a line may be newer than the fire.',
      'Planning reference, not a risk rating.']);
  });

  it('calls a NIFC fire preliminary right after its source, and no MTBS fire', () => {
    const said = lines({ source: 'NIFC', year: '2025' });
    expect(said[said.indexOf('Source NIFC') + 1]).toBe('Preliminary: this outline can still change.');
    expect(lines().join(' ')).not.toMatch(/preliminary/i);
  });

  it('is headed by the year alone for a fire without a name, and says when the date of the lines is not known', () => {
    const said = lines({ fire: null, line: null, lines_date: null });
    expect(said[0]).toBe('2010');
    expect(said).not.toContain('Line ');
    expect(said).toContain('Lines as mapped, date not known; a line may be newer than the fire.');
  });

  it('says that a sample fire is invented', () => {
    state.liveFcMeta = { [ID]: { sample: true } };
    expect(lines()[0]).toBe('Sample: invented fires and figures.');
  });

  it('comes before the transmission lines and after substations on a tap', () => {
    const at = (id: string) => { const i = CLICKABLE_LAYERS.indexOf(id); expect(i, id).toBeGreaterThanOrEqual(0); return i; };
    const clickable = (id: string) => Object.keys(layerById(id)!.clickPriority!);
    for (const id of ['osm-transmission-lines', 'hifld-transmission-lines'].flatMap(clickable)) expect(at(LAYER), id).toBeLessThan(at(id));
    for (const id of clickable('osm-substations-points')) expect(at(LAYER), id).toBeGreaterThan(at(id));
  });
});

describe('fire history templates', () => {
  it('fits the timeline', () => {
    expect(templatesFor(ID).map(d => d.id)).toContain('timeline');
    expect(validateTemplateArgs({ template: 'timeline', layer: ID })).toMatchObject({ ok: true });
  });

  it('sums miles only: the length of the stretches would count overlapping fires twice', () => {
    expect(rolesOf(ID)!.derived).toEqual(['count']);
    expect(shapeSlots(ID)!.measure).toEqual(['count', 'miles']);
    expect(shapeSlots(ID)!.bins).not.toContain('length_km');
  });

  it('says that a stretch counts whole in every region it touches', () => {
    expect(FIELD_SCHEMA.fire_history_lines.miles.description).toMatch(/whole in each county, balancing authority and NERC region/);
  });

  it('offers no line or fire id as a grouping', () => {
    const offered = [...shapeSlots(ID)!.by, ...templatesFor(ID).flatMap(d => {
      const c = formChoices(d, ID)!;
      return [...c.by, ...c.split].map(f => f.name);
    })];
    expect(offered).toContain('fire');
    for (const name of ['line', 'line_id', 'fire_id']) expect(offered).not.toContain(name);
    expect(rolesOf(ID)!.label).toBe('fire');
  });
});

describe('fire history on the map', () => {
  const styles = () => planFireHistoryLines().flatMap(s => 'layer' in s ? [s.layer.id] : []);

  it('plans the layer the registry lists', () => {
    expect(styles()).toEqual(layerById(ID)!.mapLayerIds);
  });

  it('lies over the transmission lines and under substations and flames', () => {
    const { added, at } = addedOrder();
    const own = at('fire-history-lines-stretch');
    for (const id of ['osm-transmission-lines', 'hifld-transmission-lines'].flatMap(l => layerById(l)!.mapLayerIds)
      .filter(id => added.includes(id))) expect(own, id).toBeGreaterThan(at(id));
    expect(added.some(id => layerById('osm-transmission-lines')!.mapLayerIds.includes(id))).toBe(true);
    for (const id of [layerById('osm-substations-points')!.mapLayerIds[0], 'wildfire-board-symbols', 'wildfire-incidents-circle']) {
      expect(own, id).toBeLessThan(at(id));
    }
  });

  it('credits OpenStreetMap, MTBS and NIFC, and says what the record holds', () => {
    const { credit } = layerById(ID)!.data!;
    expect(credit.startsWith(OSM_CREDIT)).toBe(true);
    expect(credit).toContain('<a href="https://www.mtbs.gov/">MTBS, USGS and USDA Forest Service</a>');
    expect(credit).toContain('<a href="https://data-nifc.opendata.arcgis.com/">NIFC WFIGS</a>');
    expect(credit).toContain('1984 to 2026');
    expect(credit).toContain('2025 and 2026 are preliminary: outlines can still change, and some fires have none.');
    expect(credit).toContain('over 1,000 acres in the West, 500 in the East');
    expect(credit).toContain('2023 and 2024 may still gain fires');
    expect(credit).toContain('Small and older fires may be missing from the record.');
  });

  it('has a legend card with one row', () => {
    document.body.innerHTML = '<div id="legendContainer"></div>';
    state.layerVisibility = { [ID]: true };
    expect(updateWildfireLegends()).toBe(true);
    const card = document.getElementById(`${ID}-legend`)!;
    expect(card.querySelector('.legend-title-label')!.textContent).toBe('Wildfire: Past');
    expect([...card.querySelectorAll('.legend-item')].map(e => e.textContent)).toEqual(['Inside a recorded fire perimeter, 1984–2026']);
    expect(card.querySelector('.legend-age')).toBeNull();
    state.layerVisibility = {};
  });
});

describe('fire history outlines', () => {
  type Ring = [number, number][];
  const OUTLINES: GeoJSON.Feature<GeoJSON.Polygon | GeoJSON.MultiPolygon>[] =
    JSON.parse(readFileSync('scripts/fixtures/fire_history_fires.geojson', 'utf8')).features;
  const rings = (g: GeoJSON.Polygon | GeoJSON.MultiPolygon) =>
    (g.type === 'Polygon' ? [g.coordinates] : g.coordinates).map(p => p[0] as Ring);
  const inRing = ([x, y]: number[], ring: Ring) => ring.slice(1).reduce((inside, [x2, y2], i) => {
    const [x1, y1] = ring[i];
    return (y1 > y) !== (y2 > y) && x < x1 + (y - y1) * (x2 - x1) / (y2 - y1) ? !inside : inside;
  }, false);
  const inFire = (point: number[], f: typeof OUTLINES[number]) => rings(f.geometry).some(r => inRing(point, r));
  const attrs = (f: GeoJSON.Feature) => {
    const { fire_id, fire, year, fire_acres, source } = f.properties!;
    return JSON.stringify({ fire_id, fire, year, fire_acres, source });
  };
  const vertices = (f: GeoJSON.Feature) => {
    const g = f.geometry as GeoJSON.LineString | GeoJSON.MultiLineString;
    return g.type === 'LineString' ? g.coordinates : g.coordinates.flat();
  };
  const outlineOf = (id: string) => OUTLINES.find(f => f.properties!.fire_id === id)!;

  it('has one sample outline for each fire of the sample rows, with the same attributes', () => {
    expect(OUTLINES.map(attrs).sort()).toEqual([...new Set(FIXTURE.map(attrs))].sort());
  });

  it('holds every vertex of every sample row', () => {
    for (const f of FIXTURE) {
      for (const v of vertices(f)) expect(inFire(v, outlineOf(props(f).fire_id)), `${props(f).id} ${v}`).toBe(true);
    }
  });

  it('has outlines of different years overlapping 1.5 km or more across', () => {
    const km = 1 / 111.195;
    const around = ([x, y]: number[]) => [[0, 0], [0.75, 0], [-0.75, 0], [0, 0.75], [0, -0.75]]
      .map(([dx, dy]) => [x + dx * km / Math.cos(y * Math.PI / 180), y + dy * km]);
    expect(FIXTURE.flatMap(vertices).some(v => {
      const years = OUTLINES.filter(f => around(v).every(p => inFire(p, f))).map(f => f.properties!.year);
      return new Set(years).size > 1;
    })).toBe(true);
  });

  const FIRES = 'fire-history-fires';

  it('plans the layer the registry lists', () => {
    expect(planFireHistoryFires().flatMap(s => 'layer' in s ? [s.layer.id] : [])).toEqual(layerById(FIRES)!.mapLayerIds);
  });

  it('lies under the transmission lines, the line stretches and the live perimeters', () => {
    const { added, at } = addedOrder();
    const lines = LAYERS.flatMap(l => l.id.includes('transmission') ? l.mapLayerIds : []).filter(id => added.includes(id));
    expect(lines.length).toBeGreaterThan(0);
    for (const own of layerById(FIRES)!.mapLayerIds) {
      for (const id of [...lines, 'fire-history-lines-stretch', 'wildfire-perimeters-fill']) expect(at(own), id).toBeLessThan(at(id));
    }
    expect(at('fire-history-fires-preliminary')).toBe(at('fire-history-fires-fill') + 1);
  });

  it('draws a dashed edge on a NIFC fire and a solid one on an MTBS fire, never both', () => {
    const styled = (id: string) => planFireHistoryFires()
      .flatMap(s => 'layer' in s ? [s.layer as unknown as { id: string; filter?: FilterSpecification; paint: Record<string, unknown> }] : [])
      .find(s => s.id === id)!;
    const fill = styled('fire-history-fires-fill');
    const dashed = styled('fire-history-fires-preliminary');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const spec = (v8.paint_fill as any)['fill-outline-color'];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const edge = createPropertyExpression(fill.paint['fill-outline-color'] as any, 'fill-outline-color', spec);
    if (edge.result !== 'success') throw new Error(JSON.stringify(edge.value));
    const drawn = (source: string) => {
      const feature = { type: 3 as const, properties: { source } };
      return {
        solid: (edge.value.evaluate({ zoom: 6 }, feature) as { a: number }).a > 0,
        dashed: featureFilter(dashed.filter!, 'fire-history-fires-preliminary').filter({ zoom: 6 }, feature),
      };
    };
    expect(drawn('NIFC')).toEqual({ solid: false, dashed: true });
    expect(drawn('MTBS')).toEqual({ solid: true, dashed: false });
    expect(dashed.paint['line-dasharray']).toEqual(expect.any(Array));
  });

  it('is not tapped, has no table and no template, and the Area reaches it as it reaches the rows', () => {
    const layer = layerById(FIRES)!;
    for (const id of layer.mapLayerIds) expect(CLICKABLE_LAYERS).not.toContain(id);
    expect(describeLayer(FIRES)).toMatchObject({ ok: true, result: { queryable: false } });
    expect(templatesFor(FIRES)).toEqual([]);
    expect(areaFlag(layer, { kind: 'states', codes: ['CA'] })).toBeNull();
    expect(areaFlag(layer, { kind: 'retail', codes: ['14328'] })).toBe('area.reason.linesNoRetail');
    expect(areaFlag(layer, null)).toBeNull();
  });

  it('has the credit of the line rows', () => {
    expect(layerById(FIRES)!.data!.credit).toBe(layerById(ID)!.data!.credit);
  });

  it('has a legend card that shows the dashed edge as preliminary', () => {
    document.body.innerHTML = '<div id="legendContainer"></div>';
    state.layerVisibility = { [FIRES]: true };
    expect(updateWildfireLegends()).toBe(true);
    const card = document.getElementById(`${FIRES}-legend`)!;
    expect(card.querySelector('.legend-title-label')!.textContent).toBe('Wildfire: Past perimeters');
    expect([...card.querySelectorAll('.legend-item')].map(e => e.textContent))
      .toEqual(['Recorded fire perimeter', 'Preliminary perimeter', 'Several years overlap']);
    expect([...card.querySelectorAll<HTMLElement>('.legend-swatch')].map(e => e.style.borderStyle)).toEqual(['solid', 'dashed', 'solid']);
    expect(card.querySelector('.legend-age')).toBeNull();
    state.layerVisibility = {};
  });
});

describe('fire history table', () => {
  const all = (sel: string) => [...document.querySelectorAll<HTMLElement>(sel)];
  const rows = () => all('.td-row').sort((a, b) => Number(a.dataset.i) - Number(b.dataset.i));
  const column = (field: string) => all('.tabulator-col').findIndex(c => c.querySelector(`.td-sort[data-sort="${field}"]`));
  const cells = (field: string) => rows().map(r => r.querySelectorAll<HTMLElement>('.tabulator-cell')[column(field)].textContent);
  const select = (sel: string) => document.querySelector<HTMLSelectElement>(sel)!;
  const open = async (n: number) => {
    await showTable({ layerId: ID });
    await vi.waitFor(() => expect(rows()).toHaveLength(n));
  };
  beforeAll(() => {
    const env = installDrawerEnv();
    Object.defineProperty(env.container, 'clientHeight', { value: 2000, configurable: true });
  });
  afterAll(resetDrawerEnv);
  afterEach(closeTable);

  const row = (over: Record<string, unknown>): GeoJSON.Feature =>
    ({ ...FIXTURE[0], properties: { ...FIXTURE[0].properties, ...over } });

  it('groups by year, sums miles and offers no other distance, size or voltage as a sum', async () => {
    await showTable({ layerId: ID });
    await vi.waitFor(() => expect(rows().length).toBeGreaterThan(0));
    expect(select('.td-groupby').value).toBe('year');
    expect(select('.td-sum').value).toBe('miles');
    const offered = [...select('.td-sum').options].map(o => o.value);
    expect(offered).toContain('miles');
    for (const name of ['miles_inside', 'fire_acres', 'nominal_kv']) expect(offered).not.toContain(name);
  });

  it('shows 0 miles as 0 and leaves a missing operator and line name blank', async () => {
    load([row({ id: 'z', miles: 0, miles_inside: 1, operator: null, line: null })]);
    await open(1);
    expect(cells('miles')).toEqual(['0']);
    expect(cells('operator')).toEqual(['']);
    expect(cells('line')).toEqual(['']);
  });

  it('keeps an outside fire name as text', async () => {
    load([row({ fire: '<img src=x onerror=alert(1)>' })]);
    await open(1);
    expect(cells('fire')).toEqual(['<img src=x onerror=alert(1)>']);
    expect(document.querySelector('.td-row img')).toBeNull();
  });
});

describe('fire history in production', () => {
  it('is not in the registry, plans nothing and has no card, lines and outlines alike', async () => {
    const both = [ID, 'fire-history-fires'];
    const urlCodes = both.map(id => layerById(id)!.urlCode);
    vi.stubEnv('DEV', false);
    vi.resetModules();
    try {
      const registry = await import('./index.js');
      const layers = await import('../../assets/layers/map-layers-conditions.js');
      const legend = await import('../../assets/ui/wildfire-legend.js');
      const own = (await import('../../assets/state.js')).state;
      for (const id of both) expect(registry.layerById(id)).toBeNull();
      expect(registry.LAYERS.filter(l => both.includes(l.id) || urlCodes.includes(l.urlCode))).toEqual([]);
      expect(layers.planFireHistoryLines()).toEqual([]);
      expect(layers.planFireHistoryFires()).toEqual([]);
      own.layerVisibility = Object.fromEntries(both.map(id => [id, true]));
      document.body.innerHTML = '<div id="legendContainer"></div>';
      expect(legend.updateWildfireLegends()).toBe(false);
      for (const id of both) expect(document.getElementById(`${id}-legend`)).toBeNull();
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });
});
