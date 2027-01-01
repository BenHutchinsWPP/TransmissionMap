// capSummary (the order of dropping, the cuts, flow's links) and groupFigures, on hand-written summaries.
// Deps: summary.js; payload.ts (types).

import { describe, it, expect } from 'vitest';
import { capSummary, groupFigures, round2, type TemplateSummary } from './summary.js';
import type { TemplatePayload } from './payload.js';

const base: TemplateSummary = { measure: 'mw', total: { count: 9 }, scope: 'area', complete: true };
// 60 characters of 3 bytes each: 180 bytes a name.
const long = '甲'.repeat(60), short = '甲'.repeat(20);
const regions = (n: number) => Array.from({ length: n }, (_, i) => ({ key: long, value: i + 1 }));
const top = (n: number) => Array.from({ length: n }, (_, i) => ({ key: long, value: i + 1, share: 0.1 }));

describe('capSummary', () => {
  it('cuts every string to 60 characters and drops nothing under the limit', () => {
    const s = capSummary({ ...base, top: [{ key: 'k'.repeat(100), value: 1, share: 1 }] });
    expect(s).toEqual({ ...base, top: [{ key: 'k'.repeat(60), value: 1, share: 1 }] });
  });

  it('drops the smallest region and cuts the rest to 20 characters in the same pass', () => {
    expect(capSummary({ ...base, regions: regions(6) }).regions).toEqual(
      [1, 2, 3, 4, 5].map(value => ({ key: short, value })));
  });

  it('cuts a region\'s top name with it', () => {
    const s = capSummary({ ...base, regions: Array.from({ length: 3 }, () => ({ key: long, value: 1, top: { key: long, share: 1 } })) });
    expect(s.regions).toEqual([1, 2].map(() => ({ key: short, value: 1, top: { key: short, share: 1 } })));
  });

  it('drops regions before groups', () => {
    const s = capSummary({ ...base, top: top(3), regions: regions(2) });
    expect(s.regions).toEqual([{ key: short, value: 1 }]);
    expect(s.top).toEqual([1, 2, 3].map(value => ({ key: long, value, share: 0.1 })));
  });

  it('drops groups once no region is left', () => {
    const s = capSummary({ ...base, regions: regions(1), top: top(6) });
    expect(s.regions).toEqual([]);
    expect(s.top).toEqual([1, 2, 3, 4, 5].map(value => ({ key: short, value, share: 0.1 })));
  });

  it('keeps three links, and past the limit drops the smallest of them before a group', () => {
    const link = (value: number, name: string) => ({ from: name, to: name, value, share: 0.1 });
    const four = (name: string) => [4, 3, 2, 1].map(value => link(value, name));
    expect(capSummary({ ...base, links: four('a'), top: top(1) }).links).toEqual([4, 3, 2].map(value => link(value, 'a')));
    const s = capSummary({ ...base, links: four('甲'.repeat(100)), top: top(1) });
    expect(s.links).toEqual([4, 3].map(value => link(value, short)));
    expect(s.top).toEqual([{ key: long, value: 1, share: 0.1 }]);
    expect(new TextEncoder().encode(JSON.stringify(s)).length).toBeLessThanOrEqual(1024);
  });
});

const payload = (more: Partial<TemplatePayload>, by = true): TemplatePayload => ({
  rows: [{ f: 'a', count: 1, sum: 6 }, { f: 'b', count: 1, sum: 3 }, { f: 'c', count: 1, sum: 2 }, { f: 'd', count: 1, sum: 1 }],
  roles: { by: by ? [{ field: 'f', role: 'category' }] : [], measure: { name: 'mw' } }, colours: {}, labels: { 'value.f.a': 'A' }, ...more,
} as TemplatePayload);

describe('groupFigures', () => {
  it('counts the groups and gives the top 3 with their shares', () => {
    expect(groupFigures(payload({}))).toEqual({ groups: 4, top: [{ key: 'A', value: 6, share: 0.5 }, { key: 'b', value: 3, share: 0.25 }, { key: 'c', value: 2, share: 0.17 }] });
  });

  it('shares over totalOnce when there is one', () => {
    expect(groupFigures(payload({ totalOnce: { count: 4, sum: 8 } })).top!.map(g => g.share)).toEqual([0.75, 0.38, 0.25]);
  });

  it('is empty without a by field', () => {
    expect(groupFigures(payload({}, false))).toEqual({});
  });

  it('rounds to 2 decimals', () => {
    expect(round2(2 / 3)).toBe(0.67);
  });
});
