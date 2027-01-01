// @vitest-environment jsdom
// Tests for hover.ts: while state.routePick is set a tap on a hover-enabled
// polygon sets no highlight; a polygon or line highlight goes with its layer.
// Deps: hover.js, map-input.js (mocked), state.js, state-bus.js, registry.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const input = vi.hoisted(() => ({ fills: new Map<string, (e: unknown, f: unknown[]) => void>() }));
vi.mock('./map-input.js', () => ({
  onMapTap: (a: unknown, b?: (e: unknown, f: unknown[]) => void) => {
    if (typeof a === 'string' && b) input.fills.set(a, b);
    return () => {};
  },
  tapBox: () => [[0, 0], [1, 1]],
}));

import { initPolygonHover, initLineHighlight, highlightLine } from './hover.js';
import { state } from './state.js';
import { emit } from './state-bus.js';
import { LAYERS } from '../src/registry/index.js';

const layer = LAYERS.find(l => l.hoverField)!;
const fill = layer.mapLayerIds.find(id => id.endsWith('-fill'))!;

describe('polygon fill tap handler', () => {
  const setFilter = vi.fn();
  const setLayoutProperty = vi.fn();

  beforeEach(() => {
    input.fills.clear();
    setFilter.mockClear();
    setLayoutProperty.mockClear();
    state.routePick = false;
    state.measure.active = false;
    state.editMode = 'view';
    state.map = {
      getLayer: () => ({ source: 's', sourceLayer: 'sl' }),
      getSource: () => ({}),
      addLayer: () => {},
      setFilter,
      setLayoutProperty,
      setPaintProperty: () => {},
      getLayoutProperty: () => 'visible',
    } as unknown as typeof state.map;
    initPolygonHover();
  });
  // every initPolygonHover() so far still listens: leave none of them with an outline
  afterEach(() => emit('layer:visibility', { id: layer.id, visible: false }));

  const tap = () => input.fills.get(fill)!({}, [{ properties: { [layer.hoverField!]: 'X' } }]);

  it('sets a highlight when not picking', () => {
    tap();
    expect(setFilter).toHaveBeenCalled();
  });

  it('sets no highlight while a route end is being picked', () => {
    state.routePick = true;
    tap();
    expect(setFilter).not.toHaveBeenCalled();
    expect(setLayoutProperty).not.toHaveBeenCalled();
  });

  it('hides the outline when its layer goes off, and only then', () => {
    tap();
    setLayoutProperty.mockClear();
    emit('layer:visibility', { id: 'railroads', visible: false });
    emit('layer:visibility', { id: layer.id, visible: true });
    expect(setLayoutProperty).not.toHaveBeenCalled();
    emit('layer:visibility', { id: layer.id, visible: false });
    expect(setLayoutProperty.mock.calls).toEqual([[layer.id + '-hl', 'visibility', 'none']]);
    setLayoutProperty.mockClear();
    tap();   // the same polygon again: outlined, not taken for a second tap on it
    expect(setLayoutProperty.mock.calls).toEqual([[layer.id + '-hl', 'visibility', 'visible']]);
  });
});

describe('line highlight', () => {
  it('hides when its layer goes off, and only then', () => {
    const setLayoutProperty = vi.fn();
    state.map = {
      getLayer: (id: string) => ({ source: id === 'railroads' ? 'rail-src' : 'other-src' }),
      getSource: () => ({}),
      getStyle: () => ({ layers: [{ id: 'railroads', type: 'line', source: 'rail-src' }] }),
      addLayer: () => {}, setFilter: () => {}, setPaintProperty: () => {},
      setLayoutProperty,
    } as unknown as typeof state.map;
    initLineHighlight();
    expect(highlightLine('railroads', { RROWNER1: 'BNSF', SUBDIV: 'Hi Line' })).toBe(true);
    setLayoutProperty.mockClear();
    emit('layer:visibility', { id: layer.id, visible: false });
    emit('layer:visibility', { id: 'railroads', visible: true });
    expect(setLayoutProperty).not.toHaveBeenCalled();
    emit('layer:visibility', { id: 'railroads', visible: false });
    expect(setLayoutProperty.mock.calls).toEqual([['rail-src-line-hl', 'visibility', 'none']]);
  });
});
