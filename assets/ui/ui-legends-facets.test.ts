// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { LEGEND_VISIBILITY } from './ui-legends.js';
import { FACETS } from '../../src/colors/facets.js';
import { LAYERS } from '../../src/registry/index.js';

describe('facet legend cards', () => {
  it.each(FACETS)('$key is placed by its registry layers or by a hand row, not both', f => {
    const placed = LAYERS.some(l => f.layerRef
      ? l.id === f.layerRef
      : l.mapLayerIds.some(m => f.mapLayerIds?.includes(m)));
    const hand = LEGEND_VISIBILITY.some(r => r.el === (f.legendId ?? `${f.key}Legend`));
    expect(placed !== hand,
      `facet "${f.key}": ${placed ? 'has registry layers and a hand row' : 'has no registry layer and no hand row'}`,
    ).toBe(true);
  });
});
