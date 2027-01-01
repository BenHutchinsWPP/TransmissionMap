// nearest's page half, through showTemplate with the entry made ready for the test: distances and the targets sent,
// numbers only for the model, both refusals, and the scope line beside a US-only second layer.
// Deps: show-template.js over the real catalogue and registry; dataset-query.js's shapeRows and layer-data.js mocked.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ShapeOpts, ShapeResult } from '../../query/dataset-core.js';

const m = vi.hoisted(() => ({ shape: vi.fn() }));
vi.mock('../../query/dataset-query.js', async orig => ({ ...(await orig<typeof import('../../query/dataset-query.js')>()), shapeRows: m.shape }));
vi.mock('../../layers/layer-data.js', () => ({ loadFeatures: async () => null, liveGeneratedUtc: () => undefined }));

import { showTemplate } from '../show-template.js';
import { templateById } from '../catalogue.js';
import { state } from '../../state.js';
import type { TemplatePayload } from '../payload.js';

const pt = (id: string, x: number, y: number, name: string): GeoJSON.Feature =>
  ({ type: 'Feature', id, geometry: { type: 'Point', coordinates: [x, y] }, properties: { name } });
// One degree of latitude is 111.195 km: 0.1°, 0.9° and 10.9° from the target at 40.1° N. The last has no point to measure from.
const POINTS: GeoJSON.Feature[] = [
  pt('point-1', -100, 40, 'DC Alpha'), pt('point-2', -100, 41, 'DC Beta'), pt('point-3', -100, 51, 'DC Gamma'),
  { type: 'Feature', id: 'point-4', geometry: { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] }, properties: { name: 'DC Delta' } },
];
const TARGETS = [pt('target-1', -60, 10, 'Sub Unused'), pt('target-2', -100.0000001, 40.1, 'Sub Near')];
const LAYER = 'osm-datacenters', LAYER2 = 'hifld-substations';

let targets: unknown;
const entry = templateById('nearest') as { ready: boolean };
const wasReady = entry.ready;
beforeEach(() => {
  entry.ready = true;
  state.area = null;
  state.where = {};
  const base = { scope: 'area', measure: 'count', totals: { count: 4 }, rows: [{ count: 4 }], complete: true, truncated: false } as unknown as ShapeResult;
  targets = { ok: true, result: { ...base, layerId: LAYER2, by: [], features: TARGETS } };
  m.shape.mockReset();
  m.shape.mockImplementation(async (layerId: string, o: ShapeOpts) => layerId === LAYER2 ? targets
    : { ok: true, result: { ...base, layerId, by: o.by ?? [], features: POINTS } });
});
afterEach(() => { entry.ready = wasReady; });

async function show(extra: Record<string, unknown> = {}) {
  let payload: TemplatePayload | undefined;
  const render = vi.fn(async (...a: unknown[]) => { payload = a[3] as TemplatePayload; return { shown: true } as never; });
  const r = await showTemplate({ template: 'nearest', layer: LAYER, layer2: LAYER2, within: 20, ...extra }, { render });
  return { r, render, payload: payload! };
}
async function shown(extra?: Record<string, unknown>) {
  const { r, payload } = await show(extra);
  if (!r.ok) throw new Error(r.reason);
  return { payload, summary: r.result.summary };
}

describe('nearest page half', () => {
  it('tells the model numbers only: no name or id of a point or a target', async () => {
    const { summary } = await shown();
    expect(summary.nearest).toEqual({ n: 3, median_km: 100.08, p90_km: 1212.03, within_km: 20, within: 1, share: 0.33, beyond: 2, noTarget: 1, over500km: 1 });
    expect(Object.values(summary.nearest!).every(v => typeof v === 'number')).toBe(true);
    expect(JSON.stringify(summary)).not.toMatch(/DC |Sub |point-|target-/);
    expect(Object.keys(summary).sort()).toEqual(['complete', 'measure', 'nearest', 'scope', 'total', 'usOnly']);
  });

  it('sends a row per point and only the targets used, rounded and without ids, with both credits', async () => {
    const { payload } = await shown();
    expect(payload.rows).toEqual([
      { d_km: 11.12, to: 0, count: 1 }, { d_km: 100.08, to: 0, count: 1 }, { d_km: 1212.03, to: 0, count: 1 }, { d_km: null, to: null, count: 1 },
    ]);
    expect(payload.features!.map(f => f.id)).toEqual(['point-1', 'point-2', 'point-3', 'point-4']);
    expect(payload.second!.layer).toBe(LAYER2);
    expect(payload.second!.features).toEqual([{ type: 'Feature', geometry: { type: 'Point', coordinates: [-100, 40.1] }, properties: { name: 'Sub Near' } }]);
    expect(payload.second!.features.some(f => 'id' in f)).toBe(false);
    expect(payload.second!.credit).toBeTruthy();
    expect(payload.credit.split(' · ').at(-1)).toBe(payload.second!.credit);
    expect(payload.credit.length).toBeGreaterThan(payload.second!.credit.length + 3);
    expect(payload.labels.title).toBe('OSM Data Centers: distance to the nearest HIFLD Substations');
    expect(payload.labels.summary).toBe(payload.labels.title);
  });

  it('says that only US points are measured beside a US-only layer, for the default Area and for the same Area given', async () => {
    const line = 'Only points in the United States: HIFLD Substations covers the US only.';
    for (const extra of [{}, { area: { kind: 'countries', codes: ['USA'] } }]) {
      const { payload, summary } = await shown(extra);
      expect(payload.labels.scopeArea).toBe(line);
      expect(summary.usOnly).toBe(true);
    }
    const whole = await shown({ area: null });
    expect(whole.payload.labels.scopeArea).toBe('Every feature of the layer.');
    expect(whole.summary.usOnly).toBeUndefined();
  });

  it('refuses a second layer that cannot be read or has nothing to measure to, and renders nothing', async () => {
    const where2 = [{ field: 'max_kv', op: '>=', value: 230 }];
    const empty = { ok: true, result: { features: [] } };
    for (const [answer, extra, reason] of [
      [{ ok: false, reason: 'did not load' }, {}, 'layer2 "hifld-substations": did not load'],
      [empty, {}, 'layer2 "hifld-substations" has no features to measure to'],
      [empty, { where2 }, 'layer2 "hifld-substations" has no features that match where2 to measure to'],
    ] as const) {
      targets = answer;
      const { r, render } = await show(extra);
      expect(r).toEqual({ ok: false, reason });
      expect(render).not.toHaveBeenCalled();
    }
    expect(m.shape).toHaveBeenLastCalledWith(LAYER2, { where: where2, geometry: 'point', complete: true });
  });
});
