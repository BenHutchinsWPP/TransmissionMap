// pies-per-region's page half: the largest regions by size, outlines and centres, its title and figures, and
// `regions: true` in the card's action context.
// Deps: pies-per-region.js over per-region.js, region names from a stub; show-template.js for the action context;
//       dataset-query.js's shapeRows, layer-data.js and templateActions mocked.

import { describe, it, expect, vi, afterEach } from 'vitest';
import type { ShapeResult } from '../../query/dataset-core.js';

const m = vi.hoisted(() => ({ shape: vi.fn(), actions: vi.fn((_ctx: unknown) => () => {}) }));
vi.mock('../../query/dataset-query.js', async orig => ({ ...(await orig<typeof import('../../query/dataset-query.js')>()), shapeRows: m.shape }));
vi.mock('../../layers/layer-data.js', () => ({ loadFeatures: async (id: string) => state.sourcesData[layerSourceId(id)] ?? null, liveGeneratedUtc: () => undefined }));
vi.mock('../template-actions.js', async orig => ({ ...(await orig<typeof import('../template-actions.js')>()), templateActions: m.actions }));

import { page, MAX_PIES } from './pies-per-region.js';
import { showTemplate } from '../show-template.js';
import { validateTemplateArgs } from '../template-accepts.js';
import { state } from '../../state.js';
import { layerSourceId } from '../../layers/layer-source.js';
import type { PageInput } from '../page-half.js';
import type { TemplatePayload } from '../payload.js';

const src = layerSourceId('us-states');
function withTexas() {
  state.sourcesLoaded[src] = true;
  state.sourcesData[src] = [{ type: 'Feature', properties: { stusps: 'TX' },
    geometry: { type: 'Polygon', coordinates: [[[-100, 30], [-96, 30], [-96, 32], [-100, 32], [-100, 30]]] } }] as never;
}
afterEach(() => { delete state.sourcesData[src]; delete state.sourcesLoaded[src]; });

const resolved = () => {
  const v = validateTemplateArgs({ template: 'pies-per-region', layer: 'eia-generators', area: null, where: [] });
  if (!v.ok) throw new Error(v.reason);
  return v.result;
};
const regionNames: PageInput['regionNames'] = async (field, codes) => Object.fromEntries([...codes].map(c => [`value.${field}.${c}`, `Name ${c}`]));
async function parts(rows: ShapeResult['rows'], totals = { count: rows.length, sum: 500 }) {
  const out = await page.parts({ r: resolved(), shaped: { scope: 'area', totals } as ShapeResult, rows, byFields: [], labels: {}, regionNames, title: () => 'T' } as Partial<PageInput> as PageInput);
  if (!out.ok) throw new Error(out.reason);
  return out.result;
}
const row = (states: string, sum: number) => ({ energy_source: 'NG', states, count: 1, sum });

describe('pies-per-region page half', () => {
  it('keeps the 250 largest regions by size, negative sums too', async () => {
    expect(MAX_PIES).toBe(250);
    const rows = [row('TINY', 1), row('NEG', -5000), ...Array.from({ length: 250 }, (_, i) => row(`S${i}`, 100 + i))];
    const p = await parts(rows);
    const kept = p.rows!.map(x => x.states);
    expect(kept).toHaveLength(250);
    expect(kept).toContain('NEG');
    expect(kept).not.toContain('TINY');
    expect(kept).not.toContain('S0');
    expect(p.labels!['pie.more']).toBe('The 250 largest of 252 regions.');
  });

  it('names the regions and sends their outlines, centres, coordinate labels and the totals', async () => {
    withTexas();
    const p = await parts([row('TX', 5)], { count: 1, sum: 5 });
    expect(p.features!.map(f => f.id)).toEqual(['TX']);
    expect(p.centres).toEqual({ TX: [-98, 31] });
    expect(p.totalOnce).toEqual({ count: 1, sum: 5 });
    expect(p.labels).toEqual({
      'value.states.TX': 'Name TX', 'field.longitude': 'Longitude', 'field.latitude': 'Latitude',
      'pie.size': 'Pie area shows the total', 'pie.only': 'Show only “{name}” on the map', noData: 'Nothing to show for this selection.',
    });
  });

  it('says so without outlines and sends no features, centres or coordinate labels; notes overlap', async () => {
    const p = await parts([row('TX', 5), row('OH', 5)], { count: 1, sum: 10 });
    expect(p.features).toBeUndefined();
    expect(p.centres).toBeUndefined();
    expect(p.labels!['pie.noMap']).toMatch(/^No outlines/);
    expect(p.labels!['pie.overlap']).toMatch(/^Regions overlap/);
    expect(p.labels!['field.longitude']).toBeUndefined();
  });

  it('titles the card by the slice field across the region field', () => {
    expect(page.title!(resolved(), { layer: 'L', value: 'V', fields: ['F', 'R'] })).toBe('L: V by F across R');
  });

  it('shares groups over their own sum, not totalOnce, and gives no top to a region of 0 or less', () => {
    const p = {
      rows: [
        { energy_source: 'g', states: 'TX', count: 1, sum: 600 }, { energy_source: 's', states: 'OH', count: 1, sum: 80 },
        { energy_source: 's', states: 'CA', count: 1, sum: -200 },
      ],
      totalOnce: { count: 3, sum: 500 }, colours: {}, labels: { 'value.energy_source.g': 'Gas', 'value.energy_source.s': 'Solar' },
      roles: { by: [{ field: 'energy_source' }, { field: 'states' }], measure: { name: 'mw' } },
    } as unknown as TemplatePayload;
    expect(page.figures!(p)).toEqual({
      groups: 2, regionCount: 3,
      top: [{ key: 'Gas', value: 600, share: 0.68 }, { key: 'Solar', value: 280, share: 0.32 }],
      regions: [{ key: 'TX', value: 600, top: { key: 'Gas', share: 1 } }, { key: 'OH', value: 80, top: { key: 'Solar', share: 1 } }, { key: 'CA', value: -200 }],
    });
  });

  it('lists the five largest regions of a longer list', () => {
    const p = {
      rows: [6, 5, 4, 3, 2, 1].map(n => ({ energy_source: 'g', states: `R${n}`, count: 1, sum: n })), colours: {}, labels: {},
      roles: { by: [{ field: 'energy_source' }, { field: 'states' }] },
    } as unknown as TemplatePayload;
    const f = page.figures!(p);
    expect(f.regionCount).toBe(6);
    expect(f.regions!.map(x => x.key)).toEqual(['R6', 'R5', 'R4', 'R3', 'R2']);
  });

  it('sends `regions: true` with the card\'s actions', async () => {
    m.shape.mockImplementation(async (layerId: string) => ({ ok: true, result: {
      layerId, scope: 'area', by: ['energy_source', 'states'], measure: 'nameplate_mw', unit: 'MW',
      rows: [row('TX', 5)], totals: { count: 1, sum: 5 }, complete: true, truncated: false,
    } }));
    const r = await showTemplate({ template: 'pies-per-region', layer: 'eia-generators', area: null }, { render: async () => ({ shown: true }) as never });
    expect(r.ok).toBe(true);
    expect(m.actions.mock.calls[0][0]).toMatchObject({ regions: true });
  });
});
