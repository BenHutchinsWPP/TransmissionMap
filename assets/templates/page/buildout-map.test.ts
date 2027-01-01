// buildout-map's page half: the undated wording, the title, the span and group figures, and a date field read by
// month through showTemplate.
// Deps: buildout-map.js; template-accepts.js (validateTemplateArgs); show-template.js with dataset-query.js's
//       shapeRows and layer-data.js mocked.

import { describe, it, expect, vi } from 'vitest';
import type { ShapeOpts, ShapeResult } from '../../query/dataset-core.js';

const m = vi.hoisted(() => ({ shape: vi.fn() }));
vi.mock('../../query/dataset-query.js', async orig => ({ ...(await orig<typeof import('../../query/dataset-query.js')>()), shapeRows: m.shape }));
vi.mock('../../layers/layer-data.js', () => ({ loadFeatures: async () => null, liveGeneratedUtc: () => undefined }));

import { page } from './buildout-map.js';
import { showTemplate } from '../show-template.js';
import { validateTemplateArgs } from '../template-accepts.js';
import type { PageInput } from '../page-half.js';
import type { TemplatePayload } from '../payload.js';

const resolved = (layer: string) => {
  const v = validateTemplateArgs({ template: 'buildout-map', layer, area: null, where: [] });
  if (!v.ok) throw new Error(v.reason);
  return v.result;
};
async function undated(layer: string, timeBin: 'year' | 'month') {
  const out = await page.parts({ r: resolved(layer), shaped: { timeBin } as ShapeResult } as Partial<PageInput> as PageInput);
  if (!out.ok) throw new Error(out.reason);
  expect(out.result.labels).toMatchObject({ 'bo.play': 'Play', 'bo.pause': 'Pause' });
  return out.result.labels!.undated;
}
const payload = (rows: Record<string, unknown>[]) => ({
  rows, colours: {}, labels: {}, roles: { by: [{ field: 'k' }], time: { field: 'y' }, measure: { name: 'mw' } },
}) as unknown as TemplatePayload;

describe('buildout-map page half', () => {
  it('words the undated note for a year field and for a date field', async () => {
    const year = await undated('eia-generators', 'year');
    const month = await undated('dc-moratoriums', 'month');
    expect(await undated('dc-moratoriums', 'year')).toBe(month);
    expect(year).toBe('Left out: {n} without a usable year.');
    expect(month).toBe('Left out: {n} without a usable date.');
  });

  it('titles the card by the layer and the template\'s name', () => {
    expect(page.title!(resolved('eia-generators'), { layer: 'L', value: 'V', fields: [] })).toBe('L: Build-out map');
  });

  it('gives the span, then the groups', () => {
    const f = page.figures!(payload([
      { k: 'a', y: 2010, count: 1, sum: 50 }, { k: 'b', y: 2001, count: 1, sum: 10 }, { k: 'a', y: 2005, count: 1, sum: 40 },
      { k: 'b', y: null, count: 1, sum: 100 },
    ]));
    expect(f).toEqual({ span: { first: 2001, last: 2010, peak: 2010 }, groups: 2, top: [{ key: 'b', value: 110, share: 0.55 }, { key: 'a', value: 90, share: 0.45 }] });
    expect(Object.keys(f)).toEqual(['span', 'groups', 'top']);
  });

  it('has no span without a dated row', () => {
    const f = page.figures!(payload([{ k: 'a', y: null, count: 1, sum: 5 }]));
    expect(f).toEqual({ groups: 1, top: [{ key: 'a', value: 5, share: 1 }] });
    expect('span' in f).toBe(false);
  });
});

describe('buildout-map through showTemplate', () => {
  it('reads a date field by month: the span holds month keys and the undated note the date wording', async () => {
    m.shape.mockImplementation(async (layerId: string, o: ShapeOpts) => ({ ok: true, result: {
      layerId, scope: 'area', by: o.by ?? [], measure: 'count', time: o.time!.field, timeBin: o.time!.bin,
      rows: o.time!.bin === 'month'
        ? [{ cls: 'ban', last_event: '2025-03', count: 1 }, { cls: 'ban', last_event: '2026-07', count: 3 }, { cls: 'ban', last_event: '2025-11', count: 1 }]
        : [{ cls: 'ban', last_event: 2025, count: 2 }, { cls: 'ban', last_event: 2026, count: 3 }],
      totals: { count: 5 }, features: [], complete: true, truncated: false,
    } }));
    let sent: TemplatePayload | undefined;
    const r = await showTemplate({ template: 'buildout-map', layer: 'dc-moratoriums', area: null },
      { render: async (...a: unknown[]) => { sent = a[3] as TemplatePayload; return { shown: true } as never; } });
    if (!r.ok) throw new Error(r.reason);
    expect(m.shape.mock.calls.map(c => (c[1] as ShapeOpts).time?.bin)).toEqual(['year', 'month']);
    expect(r.result.summary.span).toEqual({ first: '2025-03', last: '2026-07', peak: '2026-07' });
    expect(sent!.labels.undated).toBe('Left out: {n} without a usable date.');
  });
});
