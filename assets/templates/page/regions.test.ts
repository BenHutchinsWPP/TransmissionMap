// The shared region step: which regions are kept (named first, signed or by size, `none` left out), the overlap
// test and the per-region figures.
// Deps: regions.js; payload.ts (types).

import { describe, it, expect } from 'vitest';
import { largestRegions, overlaps, regionFigures } from './regions.js';
import type { TemplatePayload } from '../payload.js';

const rows = [
  { states: 'TX', count: 1, sum: -100 }, { states: 'OH', count: 1, sum: 10 }, { states: 'CA', count: 1, sum: 30 },
  { states: 'CA', count: 1, sum: 20 }, { states: 'none', count: 1, sum: 999 }, { states: null, count: 1, sum: 999 },
];

describe('largestRegions', () => {
  it('ranks by the signed sum, leaving out `none` and no value', () => {
    const r = largestRegions(rows, 'states', 2);
    expect([...r.keep]).toEqual(['CA', 'OH']);
    expect(r.of).toBe(3);
    expect(r.rows).toEqual([{ states: 'OH', count: 1, sum: 10 }, { states: 'CA', count: 1, sum: 30 }, { states: 'CA', count: 1, sum: 20 }]);
  });

  it('ranks by size with `absolute`', () => {
    expect([...largestRegions(rows, 'states', 2, { absolute: true }).keep]).toEqual(['TX', 'CA']);
  });

  it('keeps the named regions that have rows, largest first', () => {
    const r = largestRegions(rows, 'states', 6, { named: ['TX', 'WY', 'OH'] });
    expect([...r.keep]).toEqual(['OH', 'TX']);
    expect(r.of).toBe(2);
  });

  it('counts a code named twice twice in `of`', () => {
    expect(largestRegions(rows, 'states', 6, { named: ['OH', 'OH'] }).of).toBe(2);
  });

  it('takes all when no named region has rows', () => {
    expect([...largestRegions(rows, 'states', 6, { named: ['WY'] }).keep]).toEqual(['CA', 'OH', 'TX']);
  });
});

describe('overlaps', () => {
  it('is more tagged counts than features', () => {
    expect(overlaps(rows, { count: 5 })).toBe(true);
    expect(overlaps(rows, { count: 6 })).toBe(false);
  });
});

describe('regionFigures', () => {
  it('gives each region its value and largest group, largest first, and every group', () => {
    const long = 'L'.repeat(80);
    const p = {
      rows: [
        { energy_source: 'g', states: 'TX', count: 1, sum: -30 }, { energy_source: 'g', states: 'OH', count: 1, sum: 4 },
        { energy_source: 's', states: 'OH', count: 1, sum: 8 },
      ],
      roles: { by: [{ field: 'energy_source' }, { field: 'states' }] }, colours: {},
      labels: { 'value.energy_source.g': 'Gas', 'value.energy_source.s': long, 'value.states.OH': 'Ohio' },
    } as unknown as TemplatePayload;
    const f = regionFigures(p);
    expect(f.all.map(g => [g.label, g.value])).toEqual([['Gas', 34], [long, 8]]);
    expect(f.regions).toEqual([{ key: 'Ohio', value: 12, top: { key: long, share: 0.67 } }, { key: 'TX', value: -30 }]);
  });
});
