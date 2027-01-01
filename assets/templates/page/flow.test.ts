// flow's page half: region names (a legend's name wins), the overlap note, the title, the links figures, and what
// reaches the model through showTemplate: at most three links, the largest first, within 1,024 bytes.
// Deps: flow.js with region names from a stub; template-accepts.js (validateTemplateArgs); show-template.js with
//       dataset-query.js's shapeRows and layer-data.js mocked.

import { describe, it, expect, vi } from 'vitest';
import type { ShapeOpts, ShapeResult } from '../../query/dataset-core.js';

const m = vi.hoisted(() => ({ shape: vi.fn() }));
vi.mock('../../query/dataset-query.js', async orig => ({ ...(await orig<typeof import('../../query/dataset-query.js')>()), shapeRows: m.shape }));
vi.mock('../../layers/layer-data.js', () => ({ loadFeatures: async () => null, liveGeneratedUtc: () => undefined }));

import { page } from './flow.js';
import { showTemplate } from '../show-template.js';
import { validateTemplateArgs } from '../template-accepts.js';
import type { PageInput } from '../page-half.js';
import type { TemplatePayload } from '../payload.js';

const resolved = () => {
  const v = validateTemplateArgs({ template: 'flow', layer: 'eia-generators', area: null, where: [] });
  if (!v.ok) throw new Error(v.reason);
  return v.result;
};
const AREA = ['states'];
const regionNames: PageInput['regionNames'] = async (field, codes) =>
  AREA.includes(field) ? Object.fromEntries([...codes].map(c => [`value.${field}.${c}`, `Name ${c}`])) : {};
const byFields = [{ name: 'energy_source' }, { name: 'states' }] as unknown as PageInput['byFields'];
async function parts(rows: ShapeResult['rows'], count: number, labels: Record<string, string> = {}) {
  const out = await page.parts({ r: resolved(), shaped: { scope: 'area', totals: { count } } as ShapeResult, rows, byFields, labels, regionNames, title: () => 'T' } as Partial<PageInput> as PageInput);
  if (!out.ok) throw new Error(out.reason);
  return out.result;
}
const row = (states: string, count = 1) => ({ energy_source: 'gas', states, count });
const WORDS = {
  'flow.hint': 'Hover a band or a group to trace it; click one to filter the map.', 'flow.only': 'Show only “{name}” on the map',
  noData: 'Nothing to show for this selection.', smaller: 'Smaller groups',
};

describe('flow page half', () => {
  it('names the regions, not `none`, and leaves a legend name as it is', async () => {
    const p = await parts([row('TX'), row('OH'), row('none')], 3, { 'value.states.OH': 'Buckeye', 'value.energy_source.gas': 'Gas' });
    expect(p.labels).toEqual({ 'value.states.TX': 'Name TX', 'value.states.OH': 'Buckeye', 'value.energy_source.gas': 'Gas', ...WORDS });
    expect(p.rows).toBeUndefined();
  });

  it('notes overlap from all rows, the `none` ones too', async () => {
    expect((await parts([row('TX', 2), row('none', 2)], 3)).labels!['flow.overlap']).toMatch(/^Regions overlap/);
    expect((await parts([row('TX', 2), row('none', 1)], 3)).labels!['flow.overlap']).toBeUndefined();
  });

  it('titles the card from one side to the other', () => {
    expect(page.title!(resolved(), { layer: 'L', value: 'V', fields: ['A', 'B'] })).toBe('L: V from A to B');
  });

  it('gives the source groups\' count and every link, largest first, names whole', () => {
    const long = 'n'.repeat(200);
    const p = {
      rows: [
        { a: 'x', b: 'p', count: 1, sum: 100 }, { a: 'y', b: null, count: 1, sum: 300 }, { a: 'x', b: long, count: 1, sum: 200 },
        { a: 'z', b: 'p', count: 1, sum: 400 },
      ],
      labels: { 'value.a.x': 'Ex', none: '(none)' }, roles: { by: [{ field: 'a' }, { field: 'b' }] },
    } as unknown as TemplatePayload;
    expect(page.figures!(p)).toEqual({ groups: 3, links: [
      { from: 'z', to: 'p', value: 400, share: 0.4 }, { from: 'y', to: '(none)', value: 300, share: 0.3 },
      { from: 'Ex', to: long, value: 200, share: 0.2 }, { from: 'Ex', to: 'p', value: 100, share: 0.1 },
    ] });
  });
});

describe('flow summary through showTemplate', () => {
  async function summary(links: [string, string, number][]) {
    m.shape.mockImplementation(async (layerId: string, o: ShapeOpts) => ({ ok: true, result: {
      layerId, scope: 'area', by: o.by!, measure: 'nameplate_mw', unit: 'MW',
      rows: links.map(([a, b, sum]) => ({ [o.by![0]]: a, [o.by![1]]: b, count: 1, sum })),
      totals: { count: links.length, sum: 1000 }, complete: true, truncated: false,
    } }));
    const r = await showTemplate({ template: 'flow', layer: 'eia-generators', by: 'prime_mover', split: 'status', area: null },
      { render: async () => ({ shown: true }) as never });
    if (!r.ok) throw new Error(r.reason);
    return r.result.summary;
  }
  const [a, b, c, d, e, f] = ['甲', '乙', '丙', '丁', '戊', '己'].map(x => x.repeat(60));

  it('stays within 1,024 bytes: the largest links stay, their names cut to 20 characters', async () => {
    const s = await summary([[e, f, 200], [a, b, 500], [c, d, 300]]);
    const cut = (x: string) => x.slice(0, 20);
    expect(s.links).toEqual([
      { from: cut(a), to: cut(b), value: 500, share: 0.5 }, { from: cut(c), to: cut(d), value: 300, share: 0.3 },
    ]);
    expect(s.groups).toBe(3);
    expect(new TextEncoder().encode(JSON.stringify(s)).length).toBeLessThanOrEqual(1024);
  });

  it('drops a fourth link, the smallest, and cuts a 200-character name to 60', async () => {
    const s = await summary([['q', 'r', 50], ['庚'.repeat(200), 'b', 500], ['c', 'd', 300], ['e', 'f', 150]]);
    expect(s.links!.map(l => [l.from, l.to])).toEqual([['庚'.repeat(60), 'b'], ['c', 'd'], ['e', 'f']]);
    expect(s.groups).toBe(4);
  });
});
