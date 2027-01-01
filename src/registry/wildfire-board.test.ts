// @vitest-environment jsdom
// The Wildfire table layer: the committed fixture fits the layer's fields, the
// table groups and sums it as planned, the Area filter and a time sort reach
// its rows, it matches the feed sample, the map icons follow the status, its
// rows copy as points, its clicks win over the areas, and a production build
// holds none of it.
// Deps: scripts/fixtures/wildfire_board.geojson and wildfire/feed-now.geojson, ./index.js, ./field-schema.js,
// assets/layers/map-layers-conditions.ts, assets/ui/ui-table.ts,
// assets/query/dataset-query.ts, assets/icons.ts, assets/user-data/copy-rows.ts.
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { createExpression } from '@maplibre/maplibre-gl-style-spec';
import { layerById } from './index.js';
import type { AreaFilter } from './area-filter.js';
import { FIELD_SCHEMA } from './field-schema.js';
import { state } from '../../assets/state.js';
import { layerSourceId } from '../../assets/layers/layer-source.js';
import { planWildfireBoard } from '../../assets/layers/map-layers-conditions.js';
import { defaultColumns, defaultSumField } from '../../assets/ui/ui-table.js';
import { allowedFields, describe as describeLayer, query } from '../../assets/query/dataset-query.js';
import { ICON_SVG } from '../../assets/icons.js';
import { copyMode, copyRows } from '../../assets/user-data/copy-rows.js';

const added = vi.hoisted(() => [] as GeoJSON.Feature[]);
vi.mock('../../assets/user-data/user-data.js', async original => ({
  ...await original<object>(),
  addCopiedFeatures: (copies: GeoJSON.Feature[]) => { added.push(...copies); return { saved: true }; },
  storedUserDataChars: () => 0,
}));

const ID = 'wildfire-board';
const STATUS = ['Line now inside', 'Nearer', 'New on the list', 'No longer listed', 'Farther', 'No change', 'No newer data', 'Cannot compare'];
const BAND = ['Line inside the perimeter', 'Within 2 mi', '2 to 6 mi', '6 to 30 mi'];
const MEASURED_FROM = ['Perimeter', 'Reported point', 'Satellite heat', 'Estimated outline'];

const features: { properties: Record<string, unknown> }[] =
  JSON.parse(readFileSync('scripts/fixtures/wildfire_board.geojson', 'utf8')).features;
const feed: { features: { properties: Record<string, unknown> }[] } =
  JSON.parse(readFileSync('scripts/fixtures/wildfire/feed-now.geojson', 'utf8'));

const table = () => {
  const d = describeLayer(ID);
  if (!d.ok || !d.result.queryable) throw new Error(`${ID} is not queryable`);
  return d.result;
};

describe('wildfire board fields', () => {
  it('allows every fixture property', () => {
    expect(features.length).toBeGreaterThan(0);
    const allowed = allowedFields(ID);
    for (const f of features) {
      expect(Object.keys(f.properties).filter(k => !allowed.includes(k))).toEqual([]);
    }
  });

  it('lists the statuses, bands and sources in order, and holds every fixture value', () => {
    const schema = FIELD_SCHEMA.wildfire_board;
    expect(Object.keys(schema).slice(0, 3)).toEqual(['status', 'band', 'measured_from']);
    expect(schema.status.values).toEqual(STATUS);
    expect(schema.band.values).toEqual(BAND);
    expect(schema.measured_from.values).toEqual(MEASURED_FROM);
    for (const f of features) {
      expect(STATUS).toContain(f.properties.status);
      expect(BAND).toContain(f.properties.band);
      expect(MEASURED_FROM).toContain(f.properties.measured_from);
    }
  });

  it('groups by status, band and source only, and sums nothing', () => {
    const groupable = table().fields.filter(f => (f.values || f.valueCount) && !f.list).map(f => f.name);
    expect(groupable).toEqual(['status', 'band', 'measured_from']);
    expect(defaultSumField(table().fields)).toBe('');
    const numbers = Object.values(FIELD_SCHEMA.wildfire_board).filter(d => d.type === 'number');
    expect(numbers.map(d => d.additive)).toEqual(numbers.map(() => false));
  });

  it('starts the table with nine columns, the earlier distance and its time after the distance', () => {
    const { fields, idField } = table();
    expect(defaultColumns(ID, fields, idField))
      .toEqual(['status', 'fire', 'nearest_mi', 'earlier_mi', 'earlier_utc', 'nearest_kv', 'owner', 'measured_from', 'data_utc']);
  });

  it('gives each fire on the board but the gone one a feed record at the same distance', () => {
    for (const { properties: p } of features) {
      if (p.status === 'No longer listed') {
        expect(p.near_key).toBeNull();
        continue;
      }
      expect(p.near_key, String(p.fire_id)).toEqual(expect.any(String));
      const records = feed.features.filter(f => f.properties.near_key === p.near_key && f.properties._type !== 'near_line');
      expect(records.length, String(p.fire_id)).toBeGreaterThan(0);
      for (const r of records) expect(r.properties.near_mi).toBe(p.nearest_mi);
    }
  });
});

describe('wildfire board rows', () => {
  const ids = async (opts: Parameters<typeof query>[1]) => {
    const src = layerSourceId(ID);
    state.sourcesData[src] = features as unknown as GeoJSON.Feature[];
    state.sourcesLoaded[src] = true;
    const r = await query(ID, { limit: 100, ...opts });
    if (!r.ok) throw new Error(JSON.stringify(r));
    return r.result.rows.map(row => String(row.id));
  };

  const USA = ['sample-01', 'sample-02', 'sample-03', 'sample-04', 'sample-05', 'sample-06', 'sample-07', 'sample-08',
    'sample-09', 'sample-10', 'sample-11', 'sample-12', 'sample-13', 'sample-15', 'sample-16', 'sample-17'];
  const AREAS: [string, AreaFilter, string[]][] = [
    ['USA', { kind: 'countries', codes: ['USA'] }, USA],
    ['Canada', { kind: 'countries', codes: ['CAN'] }, ['ca--124.60-51.90']],
    ['Oregon', { kind: 'states', codes: ['OR'] }, ['sample-01', 'sample-03', 'sample-04', 'sample-13']],
    ['WECC', { kind: 'nerc', codes: ['WECC'] }, ['ca--124.60-51.90', ...USA]],
  ];

  it.each(AREAS)('keeps the fires whose nearest line is in %s', async (_name, area, expected) => {
    expect((await ids({ area })).sort()).toEqual(expected);
  });

  it('sorts the ISO data times in the order of time', async () => {
    const time = new Map(features.map(f => [String(f.properties.fire_id), Date.parse(String(f.properties.data_utc))]));
    const sorted = (await ids({ orderBy: { field: 'data_utc' } })).map(id => time.get(id)!);
    expect(sorted).toHaveLength(17);
    expect(sorted).toEqual([...sorted].sort((a, b) => a - b));
  });
});

describe('wildfire board map layer', () => {
  it('gives each status its icon, and any other the bare flame', () => {
    const step = planWildfireBoard()[1];
    if (!step || !('layer' in step)) throw new Error('no style layer');
    expect(layerById(ID)!.mapLayerIds)
      .toEqual([step.layer.id, `${ID}-near-casing`, `${ID}-near-link`, `${ID}-near-label`, `${ID}-stretches`]);
    const made = createExpression((step.layer as { layout: Record<string, unknown> }).layout['icon-image'], 'layers[0].layout.icon-image');
    if (made.result !== 'success') throw new Error('icon-image does not parse');
    const icon = (status: string) =>
      String(made.value.evaluate({ zoom: 5 }, { type: 'Point', properties: { status } } as never));
    const icons = [...STATUS, 'something else'].map(icon);
    expect(icons).toEqual([
      'wildfire-changed', 'wildfire-changed', 'wildfire-changed', 'wildfire-gone', 'wildfire-changed',
      'wildfire-same', 'wildfire-nodata', 'wildfire-plain', 'wildfire-plain',
    ]);
    for (const name of icons) expect(Object.keys(ICON_SVG)).toContain(name);
  });

  it('gives a quiet fire the dashed ring, and a row without the field its status icon', () => {
    const step = planWildfireBoard()[1];
    if (!step || !('layer' in step)) throw new Error('no style layer');
    const made = createExpression((step.layer as { layout: Record<string, unknown> }).layout['icon-image'], 'layers[0].layout.icon-image');
    if (made.result !== 'success') throw new Error('icon-image does not parse');
    const icon = (properties: Record<string, unknown>) =>
      String(made.value.evaluate({ zoom: 5 }, { type: 'Point', properties } as never));
    expect(icon({ status: 'No change', quiet: true })).toBe('wildfire-nodata');
    expect(icon({ status: 'Cannot compare', quiet: true })).toBe('wildfire-nodata');
    expect(icon({ status: 'No change', quiet: false })).toBe('wildfire-same');
    expect(icon({ status: 'No change' })).toBe('wildfire-same');
  });
});

describe('wildfire board map label', () => {
  const label = (properties: Record<string, unknown>, zoom = 7) => {
    const step = planWildfireBoard()[1];
    if (!step || !('layer' in step)) throw new Error('no style layer');
    const made = createExpression((step.layer as { layout: Record<string, unknown> }).layout['text-field'], 'layers[0].layout.text-field');
    if (made.result !== 'success') throw new Error('text-field does not parse');
    return String(made.value.evaluate({ zoom }, { type: 'Point', properties } as never));
  };

  it('gives the fire and under it the distance as the table prints it', () => {
    for (const [mi, text] of [[1.9, '1.9 mi'], [0, '0 mi'], [14, '14 mi'], [2, '2 mi']] as const)
      expect(label({ fire: 'Smith Fire, OR', nearest_mi: mi })).toBe(`Smith Fire, OR\n${text}`);
  });

  it('is left out below zoom 6', () => {
    expect(label({ fire: 'Smith Fire, OR', nearest_mi: 1.9 }, 5)).toBe('');
  });
});

describe('wildfire board copy', () => {
  it('copies a fire to My Data as its point', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false })));
    try {
      expect(copyMode(ID)).toBe('exact');
      const feature = features[0] as unknown as GeoJSON.Feature;
      const row = { id: 'sample-16', props: {}, feature };
      expect(await copyRows(ID, [row], 'Wildfire')).toMatchObject({ kind: 'copied', n: 1 });
      expect(added).toHaveLength(1);
      expect(added[0].geometry).toEqual(feature.geometry);
      expect(added[0].geometry.type).toBe('Point');
      expect(added[0].properties).toMatchObject({ __src: 'wildfire-board-symbols' });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('wildfire board clicks', () => {
  it('wins over weather alerts and every other area under it', () => {
    const priorities = Object.values(layerById(ID)!.clickPriority ?? {});
    expect(priorities.length).toBeGreaterThan(0);
    for (const p of priorities) expect(p).toBeGreaterThan(610);
  });
});

describe('wildfire board in production', () => {
  it('is not in the registry and plans nothing', async () => {
    const urlCode = layerById(ID)!.urlCode;
    vi.stubEnv('DEV', false);
    vi.resetModules();
    try {
      const registry = await import('./index.js');
      const layers = await import('../../assets/layers/map-layers-conditions.js');
      expect(registry.layerById(ID)).toBeNull();
      expect(registry.LAYERS.filter(l => l.id === ID || l.urlCode === urlCode)).toEqual([]);
      expect(layers.planWildfireBoard()).toEqual([]);
      const ids = [...layers.planWildfireLiveAreas(), ...layers.planWildfireLivePoints()]
        .flatMap(s => 'layer' in s ? [s.layer.id] : []);
      expect(ids.filter(id => id.startsWith(ID))).toEqual([]);
      expect(ids.filter(id => id.includes('-near-')).sort()).toEqual(['wildfire-live', 'wildfire-incidents']
        .flatMap(r => ['casing', 'label', 'link'].map(p => `${r}-near-${p}`)).sort());
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });
});
