// points-per-polygon's page half: classes and colours, the county overlay with its legend function, outlines for
// other regions, the figures over totalOnce, and `regions: true` in the card's action context.
// Deps: points-per-polygon.js over per-region.js, region names from a stub; show-template.js for the merged payload
//       and the action context; dataset-query.js's shapeRows, layer-data.js and templateActions mocked.

import { describe, it, expect, vi, afterEach } from 'vitest';
import type { ShapeResult } from '../../query/dataset-core.js';

const m = vi.hoisted(() => ({ shape: vi.fn(), actions: vi.fn((_ctx: unknown) => () => {}) }));
vi.mock('../../query/dataset-query.js', async orig => ({ ...(await orig<typeof import('../../query/dataset-query.js')>()), shapeRows: m.shape }));
vi.mock('../../layers/layer-data.js', () => ({ loadFeatures: async (id: string) => state.sourcesData[layerSourceId(id)] ?? null, liveGeneratedUtc: () => undefined }));
vi.mock('../template-actions.js', async orig => ({ ...(await orig<typeof import('../template-actions.js')>()), templateActions: m.actions }));

import { page } from './points-per-polygon.js';
import { RAMP } from '../per-region.js';
import { showTemplate } from '../show-template.js';
import { validateTemplateArgs } from '../template-accepts.js';
import { state } from '../../state.js';
import { layerSourceId } from '../../layers/layer-source.js';
import { loadDictionary, setLocale, getLocale } from '../../../src/i18n/index.js';
import type { PageInput } from '../page-half.js';
import type { TemplatePayload } from '../payload.js';

const src = layerSourceId('us-states');
const box = (code: string, x: number) => ({ type: 'Feature', properties: { stusps: code },
  geometry: { type: 'Polygon', coordinates: [[[x, 30], [x + 4, 30], [x + 4, 32], [x, 32], [x, 30]]] } });
const withStates = () => {
  state.sourcesLoaded[src] = true;
  state.sourcesData[src] = [box('TX', -100), box('OH', -84), box('CA', -120)] as never;
};
const locale = getLocale();
afterEach(() => { delete state.sourcesData[src]; delete state.sourcesLoaded[src]; setLocale(locale); });

const regionNames: PageInput['regionNames'] = async (field, codes) => Object.fromEntries([...codes].map(c => [`value.${field}.${c}`, `Name ${c}`]));
async function parts(by: string, rows: ShapeResult['rows'], totals: ShapeResult['totals'], title = () => 'T') {
  const v = validateTemplateArgs({ template: 'points-per-polygon', layer: 'eia-generators', by, measure: 'count', area: null, where: [] });
  if (!v.ok) throw new Error(v.reason);
  const byFields = v.result.fields.filter(f => f.name === by);
  const out = await page.parts({ r: v.result, shaped: { scope: 'area', measure: 'count', totals } as ShapeResult, rows, byFields, labels: {}, regionNames, title } as Partial<PageInput> as PageInput);
  if (!out.ok) throw new Error(out.reason);
  return out.result;
}
const COUNTIES = [{ counties: '48201', count: 1200 }, { counties: '39049', count: 9 }, { counties: '06037', count: 3 }, { counties: 'none', count: 2 }];

describe('points-per-polygon page half', () => {
  it('by counties: one class colour per county, the class rows, and an overlay in place of features', async () => {
    const p = await parts('counties', COUNTIES, { count: 1214 });
    const colours = { '48201': RAMP[RAMP.length - 1], '39049': p.colours!.class['1'], '06037': RAMP[0] };
    expect(p.colours!.counties).toEqual(colours);
    expect(p.overlay!.colours).toEqual(colours);
    expect(Object.keys(p.colours!.class)).toEqual(['0', '1', '2']);
    expect(p.features).toBeUndefined();
    expect(p.totalOnce).toEqual({ count: 1214 });
    expect(p.labels).toEqual({
      'value.counties.48201': 'Name 48201', 'value.counties.39049': 'Name 39049', 'value.counties.06037': 'Name 06037',
      'value.counties.none': 'Outside every region', 'value.class.0': '3', 'value.class.1': '4–9', 'value.class.2': '10–1,200',
      'ppp.onMap': 'The main map shows each county in these colours. Click a county below to show only its features.',
    });
  });

  it('says the legend again in the language of the moment: title, class ranges and note', async () => {
    setLocale('en');
    const p = await parts('counties', COUNTIES, { count: 1000 }, () => `title ${getLocale()}`);
    const { legend } = p.overlay!;
    expect(legend()).toEqual({
      title: 'title en', classes: ['3', '4–9', '10–1,200'].map((label, i) => ({ colour: p.colours!.class[i], label })),
      note: 'Counties with none are not shaded. The colours are not saved in the link. Regions overlap: a feature in several regions counts in each; values are not split at boundaries.',
    });
    await loadDictionary('it');
    setLocale('it');
    const it = legend();
    expect(it.title).toBe('title it');
    expect(it.classes[2].label).toMatch(/^10–1\.?200$/);
    expect(it.note).toMatch(/^Le contee senza valore non sono colorate\..* Le regioni si sovrappongono:/);
  });

  it('without values: the totals and one line, nothing to colour or paint', async () => {
    expect(await parts('counties', [{ counties: 'none', count: 3 }], { count: 3 })).toEqual({
      totalOnce: { count: 3 },
      labels: { 'value.counties.none': 'Outside every region', 'ppp.noValues': 'No values to show for this choice.' },
    });
  });

  it('by states: the outlines of the states with rows, no overlay', async () => {
    withStates();
    const p = await parts('states', [{ states: 'TX', count: 5 }, { states: 'OH', count: 2 }], { count: 7 });
    expect(p.features!.map(f => f.id).sort()).toEqual(['OH', 'TX']);
    expect(p.overlay).toBeUndefined();
    expect(p.labels!['ppp.noMap']).toBeUndefined();
    expect(p.labels!['ppp.onMap']).toBeUndefined();
  });

  it('without outlines: classes and colours still, and the card says why there is no map', async () => {
    const p = await parts('states', [{ states: 'TX', count: 5 }], { count: 5 });
    expect(p.features).toBeUndefined();
    expect(p.labels!['ppp.noMap']).toMatch(/^No outlines/);
    expect(p.labels!['value.class.0']).toBe('5');
    expect(Object.keys(p.colours!.states)).toEqual(['TX']);
  });

  it('shares regions over the features, each once, and says they overlap', () => {
    // 10 features, 4 of them in both states.
    const p = {
      rows: [{ states: 'TX', count: 8 }, { states: 'OH', count: 6 }], totalOnce: { count: 10 }, colours: {},
      labels: { 'value.states.TX': 'Texas', 'value.states.OH': 'Ohio', 'ppp.overlap': 'x' }, roles: { by: [{ field: 'states' }], measure: { name: 'count' } },
    } as unknown as TemplatePayload;
    const top = [{ key: 'Texas', value: 8, share: 0.8 }, { key: 'Ohio', value: 6, share: 0.6 }];
    expect(page.figures!(p)).toEqual({ overlap: true, groups: 2, top });
    expect(page.figures!({ ...p, labels: { 'value.states.TX': 'Texas', 'value.states.OH': 'Ohio' } })).toEqual({ groups: 2, top });
  });

  it('through showTemplate: outlines without coordinate labels, and `regions: true` with the card\'s actions', async () => {
    withStates();
    m.shape.mockImplementation(async (layerId: string) => ({ ok: true, result: {
      layerId, scope: 'area', by: ['states'], measure: 'count', rows: [{ states: 'TX', count: 5 }], totals: { count: 5 }, complete: true, truncated: false,
    } }));
    let payload: TemplatePayload | undefined;
    const r = await showTemplate({ template: 'points-per-polygon', layer: 'eia-generators', by: 'states', measure: 'count', area: null },
      { render: async (...a: unknown[]) => { payload = a[3] as TemplatePayload; return { shown: true } as never; } });
    expect(r.ok).toBe(true);
    expect(payload!.features!.map(f => f.id)).toEqual(['TX']);
    expect(payload!.labels['field.longitude']).toBeUndefined();
    expect(m.actions.mock.calls[0][0]).toMatchObject({ regions: true });
  });
});
