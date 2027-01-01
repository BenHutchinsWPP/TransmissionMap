// The labels joinPoints and crossings give a polygon: the hand-written `after`
// text of each `joins` row in feature-names.cases.json.
// Deps: spatial-join.js, dataset-query.js (mocked), dataset-core.js
// (allowedFields), ../feature-names.cases.json.
import { describe as suite, it, expect, vi } from 'vitest';
import type { QueryResult } from './dataset-query.js';
import type { Outcome } from '../../src/outcome.js';

const m = vi.hoisted(() => ({ rows: {} as Record<string, unknown[]> }));
vi.mock('./dataset-query.js', () => ({
  QUERY_MAX_ROWS: 5000,
  describe: (id: string) => ({ ok: true, result: { layerId: id, queryable: true, kind: 'geojson' } }),
  query: async (id: string): Promise<Outcome<QueryResult>> => ({ ok: true, result: {
    layerId: id, complete: true, fields: [], rows: m.rows[id] as never, total: m.rows[id].length, truncated: false,
  } }),
}));

import { joinPoints, crossings } from './spatial-join.js';
import { allowedFields } from './dataset-core.js';
import cases from '../feature-names.cases.json';

interface JoinCase { layer: string; case: string; properties: Record<string, unknown>; after: string }
const rows = cases.joins as unknown as JoinCase[];

const ring = [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]];
function load(row: JoinCase) {
  m.rows = {
    pts: [{ id: 1, props: {}, feature: { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [5, 5] } } }],
    [row.layer]: [{ id: 10, props: row.properties, feature: { type: 'Feature', properties: row.properties,
      geometry: { type: 'Polygon', coordinates: [ring] } } }],
  };
}

async function joinLabel(row: JoinCase) {
  load(row);
  const r = await joinPoints({ points: 'pts', polygons: row.layer });
  if (!r.ok) throw new Error(r.reason);
  expect(r.result.rows).toHaveLength(1);
  return r.result.rows[0].polygonLabel;
}

async function crossingLabel(row: JoinCase) {
  load(row);
  const r = await crossings({ geometry: { type: 'LineString', coordinates: [[-1, 5], [11, 5]] }, polygons: [row.layer] });
  if (!r.ok) throw new Error(r.reason);
  expect(r.result.rows).toHaveLength(1);
  return r.result.rows[0].label;
}

suite('join cases', () => {
  it('carry only properties a query row has, in row order', () => {
    for (const row of rows) {
      const keys = Object.keys(row.properties);
      expect(allowedFields(row.layer).filter(f => keys.includes(f)), `${row.layer}: ${row.case}`).toEqual(keys);
    }
  });
});

suite('join labels', () => {
  for (const row of rows) {
    it(`${row.layer}: ${row.case}`, async () => {
      expect(await joinLabel(row)).toBe(row.after);
      expect(await crossingLabel(row)).toBe(row.after);
    });
  }

  it('leave out a county that has no name of its own', async () => {
    const row = { layer: 'us-counties', case: 'no name', properties: { STATE_NAME: 'Texas', NAME: '' }, after: '' };
    expect(await joinLabel(row)).toBeUndefined();
    expect(await crossingLabel(row)).toBeUndefined();
  });
});
