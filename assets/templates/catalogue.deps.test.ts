// catalogue.ts is in the boot bundle (the layer rows ask templatesFor): importing it and asking which templates a
// layer fits must not touch showTemplate or any page half.
import { describe, it, expect, vi } from 'vitest';
import { existsSync } from 'node:fs';

const boom = vi.hoisted(() => (name: string) => () => { throw new Error(`catalogue reached ${name}`); });
vi.mock('./show-template.js', boom('show-template.js'));
vi.mock('./page/compare-regions.js', boom('page/compare-regions.js'));
vi.mock('./page/pies-per-region.js', boom('page/pies-per-region.js'));
vi.mock('./page/flow.js', boom('page/flow.js'));
vi.mock('./page/buildout-map.js', boom('page/buildout-map.js'));
vi.mock('./page/points-per-polygon.js', boom('page/points-per-polygon.js'));
vi.mock('./page/nearest.js', boom('page/nearest.js'));

describe('catalogue dependencies', () => {
  it('mocks files that exist', () => {
    for (const f of ['./show-template.ts', './page/compare-regions.ts', './page/pies-per-region.ts', './page/flow.ts', './page/buildout-map.ts',
      './page/points-per-polygon.ts', './page/nearest.ts']) {
      expect(existsSync(new URL(f, import.meta.url)), f).toBe(true);
    }
  });

  it('imports and lists a layer\'s templates without them', async () => {
    const { templatesFor } = await import('./catalogue.js');
    expect(templatesFor('eia-generators').length).toBeGreaterThan(0);
  });
});
