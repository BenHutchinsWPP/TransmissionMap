// compare-regions' page half: the panels' regions (the Area's, a where's, else the largest by signed sum), its
// labels and figures.
// Deps: compare-regions.js with region names from a stub; template-accepts.js (validateTemplateArgs).

import { describe, it, expect } from 'vitest';
import { page, MAX_REGIONS } from './compare-regions.js';
import { validateTemplateArgs } from '../template-accepts.js';
import type { PageInput } from '../page-half.js';
import type { ShapeResult } from '../../query/dataset-core.js';
import type { TemplatePayload } from '../payload.js';

const SUMS: Record<string, number> = { TX: 5, CA: 4, OH: 3, NY: 2, FL: 1, WA: -1, IL: -50, PA: -100 };
const rows = Object.entries(SUMS).map(([states, sum]) => ({ energy_source: 'NG', states, count: 1, sum }));
const regionNames: PageInput['regionNames'] = async (field, codes) => Object.fromEntries([...codes].map(c => [`value.${field}.${c}`, `Name ${c}`]));

async function parts(args: Record<string, unknown> = {}, o: { scope?: 'area' | 'view'; count?: number; labels?: Record<string, string> } = {}) {
  const v = validateTemplateArgs({ template: 'compare-regions', layer: 'eia-generators', split: 'states', area: null, where: [], ...args });
  if (!v.ok) throw new Error(v.reason);
  const shaped = { scope: o.scope ?? 'area', totals: { count: o.count ?? rows.length } } as ShapeResult;
  const out = await page.parts({ r: v.result, shaped, rows, byFields: [], labels: o.labels ?? {}, regionNames, title: () => 'T' } as Partial<PageInput> as PageInput);
  if (!out.ok) throw new Error(out.reason);
  return out.result;
}
const kept = (p: { rows?: PageInput['rows'] }) => p.rows!.map(x => x.states);

describe('compare-regions page half', () => {
  it('keeps the 6 largest by signed sum and says how many there were', async () => {
    expect(MAX_REGIONS).toBe(6);
    const p = await parts();
    expect(kept(p)).toEqual(['TX', 'CA', 'OH', 'NY', 'FL', 'WA']);
    expect(p.labels).toEqual({
      'cmp.more': 'The 6 largest of 8 regions.', 'value.states.TX': 'Name TX', 'value.states.CA': 'Name CA', 'value.states.OH': 'Name OH',
      'value.states.NY': 'Name NY', 'value.states.FL': 'Name FL', 'value.states.WA': 'Name WA',
    });
  });

  it('keeps the regions a `where` names', async () => {
    const p = await parts({ where: [{ field: 'states', op: 'contains_any', value: ['PA', 'OH'] }] });
    expect(kept(p)).toEqual(['OH', 'PA']);
    expect(p.labels!['cmp.more']).toBeUndefined();
  });

  it('keeps the regions the Area names', async () => {
    expect(kept(await parts({ area: { kind: 'states', codes: ['IL', 'CA'] } }))).toEqual(['CA', 'IL']);
  });

  it('takes the largest when the Area\'s codes have no rows', async () => {
    expect(kept(await parts({ area: { kind: 'states', codes: ['WY'] } }))).toEqual(['TX', 'CA', 'OH', 'NY', 'FL', 'WA']);
  });

  it('notes the view scope and overlapping regions', async () => {
    const p = await parts({}, { scope: 'view', count: 7 });
    expect(p.labels!['cmp.view']).toBe('Regions in the current view.');
    expect(p.labels!['cmp.overlap']).toMatch(/^Regions overlap/);
  });

  it('keeps a region name the legend already gave', async () => {
    expect((await parts({}, { labels: { 'value.states.TX': 'Lone Star' } })).labels!['value.states.TX']).toBe('Lone Star');
  });

  it('gives every panel\'s region in its figures, with no top for a value of 0 or less', () => {
    const p = {
      rows: rows.filter(x => x.states !== 'PA'), colours: {}, labels: { 'value.energy_source.NG': 'Gas' },
      roles: { by: [{ field: 'energy_source' }, { field: 'states' }] },
    } as unknown as TemplatePayload;
    const top = { key: 'Gas', share: 1 };
    expect(page.figures!(p)).toEqual({ groups: 1, regions: [
      { key: 'TX', value: 5, top }, { key: 'CA', value: 4, top }, { key: 'OH', value: 3, top }, { key: 'NY', value: 2, top },
      { key: 'FL', value: 1, top }, { key: 'WA', value: -1 }, { key: 'IL', value: -50 },
    ] });
  });
});
