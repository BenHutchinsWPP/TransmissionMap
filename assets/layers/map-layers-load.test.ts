// @vitest-environment jsdom
// The Grid Operations style layers, read with the MapLibre style spec's validator.
// Deps: map-layers-load.ts (planGridOps), @maplibre/maplibre-gl-style-spec.
import { describe, expect, it } from 'vitest';
import { validateStyleMin } from '@maplibre/maplibre-gl-style-spec';
import { planGridOps } from './map-layers-load.js';

const plan = planGridOps();

describe('Grid Operations style layers', () => {
  it('pass the MapLibre style validator', () => {
    const sources = plan.flatMap(s => ('source' in s ? [s.source] : []));
    const style = {
      version: 8,
      glyphs: 'https://example.invalid/{fontstack}/{range}.pbf',
      sources: Object.fromEntries(sources.map(id => [id, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } }])),
      layers: plan.flatMap(s => ('layer' in s ? [s.layer] : [])),
    };
    expect(validateStyleMin(style as never).map(e => e.message)).toEqual([]);
  });
});
