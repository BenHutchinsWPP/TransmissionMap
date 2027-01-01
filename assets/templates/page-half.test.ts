// The page-half seam, through showTemplate with a fake half on a real catalogue entry: the summary cap over its
// figures, capPayload over its parts, a loader that rejects, and refusals.
// Deps: show-template.js over the real catalogue and registry; dataset-query.js's shapeRows, county-overlay.js
//       and layer-data.js mocked.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ShapeOpts, ShapeResult } from '../query/dataset-core.js';
import type { PageHalf } from './page-half.js';

const m = vi.hoisted(() => ({ shape: vi.fn(), paint: vi.fn(() => 7), clear: vi.fn() }));
vi.mock('../query/dataset-query.js', async orig => ({ ...(await orig<typeof import('../query/dataset-query.js')>()), shapeRows: m.shape }));
vi.mock('../county-overlay.js', () => ({ paintCountyOverlay: m.paint, clearCountyOverlay: m.clear }));
vi.mock('../layers/layer-data.js', () => ({ loadFeatures: async () => null, liveGeneratedUtc: () => undefined }));

import { showTemplate } from './show-template.js';
import { templateById, type TemplateDef } from './catalogue.js';
import { state } from '../state.js';
import type { TemplatePayload } from './payload.js';

const RESULT: ShapeResult = {
  layerId: 'eia-generators', scope: 'area', by: ['energy_source'], measure: 'nameplate_mw', unit: 'MW',
  rows: [{ energy_source: 'NG', count: 10, sum: 500 }, { energy_source: 'SUN', count: 20, sum: 300 }],
  totals: { count: 30, sum: 800 }, complete: true, truncated: false, precision: 'full geometry',
};

function host() {
  const calls: unknown[][] = [];
  return { calls, render: vi.fn(async (...a: unknown[]) => { calls.push(a); return { shown: true } as never; }) };
}

let restore: (() => void)[] = [];
function fake(id: string, page: TemplateDef['page']) {
  const def = templateById(id)!;
  const before = def.page;
  def.page = page;
  restore.push(() => { def.page = before; });
}
const half = (h: PageHalf) => async () => h;
const rejects = async (): Promise<PageHalf> => { throw new Error('https://host/chunk.js failed'); };

beforeEach(() => {
  m.paint.mockClear();
  m.shape.mockReset();
  m.shape.mockImplementation(async (layerId: string, o: ShapeOpts) => ({ ok: true, result: { ...RESULT, layerId, by: o.by ?? [], measure: o.measure ?? 'count' } }));
  state.area = null;
  state.where = {};
  state.layerVisibility = {};
});
afterEach(() => { restore.forEach(f => f()); restore = []; });

const strings = (v: unknown): string[] => typeof v === 'string' ? [v]
  : v && typeof v === 'object' ? Object.values(v).flatMap(strings) : [];
const bytes = (v: unknown) => new TextEncoder().encode(JSON.stringify(v)).length;

describe('page half seam', () => {
  it('cuts its figures to 60-character names and 1,024 bytes', async () => {
    const long = 'n'.repeat(200);
    fake('composition', half({
      parts: async () => ({ ok: true, result: {} }),
      figures: () => ({
        regions: Array.from({ length: 30 }, (_, i) => ({ key: long, value: i, top: { key: long, share: 1 } })),
        top: [{ key: long, value: 1, share: 1 }],
      }),
    }));
    const r = await showTemplate({ template: 'composition', layer: 'eia-generators' }, host());
    expect(r.ok).toBe(true);
    const summary = r.ok ? r.result.summary : null;
    expect(strings(summary).every(s => s.length <= 60)).toBe(true);
    expect(bytes(summary)).toBeLessThanOrEqual(1024);
    expect(summary!.regions!.length).toBeLessThan(30);
  });

  it('caps the payload after its features are merged', async () => {
    const features: GeoJSON.Feature[] = Array.from({ length: 10_000 }, () => (
      { type: 'Feature', geometry: { type: 'Point', coordinates: [0, 0] }, properties: { note: 'x'.repeat(1000) } }));
    fake('density', half({ parts: async () => ({ ok: true, result: { features } }) }));
    const h = host();
    const r = await showTemplate({ template: 'density', layer: 'eia-generators' }, h);
    expect(r.ok).toBe(true);
    const payload = h.calls[0][3] as TemplatePayload;
    expect(bytes(payload)).toBeLessThanOrEqual(8 * 1024 * 1024);
    expect(payload.truncated).toBe(true);
    expect(payload.features!.length).toBeGreaterThan(0);
    expect(payload.features!.length).toBeLessThan(10_000);
  });

  it('answers a loader that rejects with the bare `unavailable`, with nothing rendered or painted', async () => {
    fake('composition', rejects);
    const h = host();
    expect(await showTemplate({ template: 'composition', layer: 'eia-generators' }, h)).toEqual({ ok: false, reason: 'unavailable' });
    expect(h.render).not.toHaveBeenCalled();
    expect(m.paint).not.toHaveBeenCalled();
  });

  it('names regions for a half, and nothing for a field that is no area kind', async () => {
    let names: unknown[] = [];
    fake('composition', half({ parts: async x => {
      names = [await x.regionNames('states', ['TX', 'OH']), await x.regionNames('energy_source', ['NG'])];
      return { ok: true, result: {} };
    } }));
    expect((await showTemplate({ template: 'composition', layer: 'eia-generators' }, host())).ok).toBe(true);
    expect(names).toEqual([{ 'value.states.TX': 'Texas', 'value.states.OH': 'Ohio' }, {}]);
  });

  it('returns a shapeRows refusal before the half is loaded', async () => {
    const load = vi.fn(rejects);
    fake('composition', load);
    m.shape.mockImplementation(async () => ({ ok: false, reason: 'no rows to read' }));
    expect(await showTemplate({ template: 'composition', layer: 'eia-generators' }, host())).toEqual({ ok: false, reason: 'no rows to read' });
    expect(load).not.toHaveBeenCalled();
  });

  it('returns a refusal from `parts` unchanged, with nothing rendered', async () => {
    fake('composition', half({ parts: async () => ({ ok: false, reason: 'layer2 "x" has no features to measure to' }) }));
    const h = host();
    expect(await showTemplate({ template: 'composition', layer: 'eia-generators' }, h)).toEqual({ ok: false, reason: 'layer2 "x" has no features to measure to' });
    expect(h.render).not.toHaveBeenCalled();
  });
});
