// Highlights on a fake map: the line/polygon highlight layers start hidden,
// show when search sets line features, and hide again on clear (an empty
// visible source still costs 3D terrain a per-frame drape); a clear by one
// owner leaves the other owner's highlight alone; points are a ring for the
// selection and a disc for the other owners.
// Deps: highlights.ts, state.ts.
import { afterEach, describe, it, expect } from 'vitest';
import type { Map as MaplibreMap } from 'maplibre-gl';
import { state } from './state.js';
import { addHighlightLayers, setHighlightFeatures, clearHighlights } from './highlights.js';

function fakeMap() {
  const vis = new Map<string, unknown>();
  const paint: Record<string, Record<string, unknown>> = {};
  const map = {
    addSource: () => {},
    addLayer: (spec: { id: string; layout?: { visibility?: string }; paint?: Record<string, unknown> }) => {
      vis.set(spec.id, spec.layout?.visibility ?? 'visible');
      paint[spec.id] = { ...spec.paint };
    },
    getSource: () => ({ setData: () => {} }),
    setLayoutProperty: (id: string, _k: string, v: unknown) => vis.set(id, v),
    setPaintProperty: (id: string, k: string, v: unknown) => { paint[id][k] = v; },
  };
  return { map: map as unknown as MaplibreMap, vis, paint };
}

const line: GeoJSON.Feature = {
  type: 'Feature', properties: {},
  geometry: { type: 'LineString', coordinates: [[0, 0], [1, 1]] },
};
const point: GeoJSON.Feature = {
  type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [0, 0] },
};

describe('highlight line layers', () => {
  it('stay hidden while empty, show with line features, hide on clear', () => {
    const { map, vis } = fakeMap();
    state.map = map;
    state.mapReady = true;
    addHighlightLayers();
    expect(vis.get('highlight-lines')).toBe('none');
    expect(vis.get('highlight-poly-fill')).toBe('none');

    setHighlightFeatures([point], 'search');
    expect(vis.get('highlight-lines')).toBe('none');

    setHighlightFeatures([line, point], 'search');
    expect(vis.get('highlight-lines')).toBe('visible');
    expect(vis.get('highlight-poly-fill')).toBe('visible');

    clearHighlights('search');
    expect(vis.get('highlight-lines')).toBe('none');
    expect(vis.get('highlight-poly-fill')).toBe('none');
    state.map = null;
    state.mapReady = false;
  });

  it('clears only the owner\'s highlight', () => {
    const { map, vis } = fakeMap();
    state.map = map;
    state.mapReady = true;
    addHighlightLayers();
    setHighlightFeatures([line], 'table');
    clearHighlights('search');            // a map tap closing search's results
    expect(vis.get('highlight-lines')).toBe('visible');
    clearHighlights('table');
    expect(vis.get('highlight-lines')).toBe('none');
    setHighlightFeatures([line], 'table');
    setHighlightFeatures([line], 'search');   // search takes it over
    clearHighlights('table');
    expect(vis.get('highlight-lines')).toBe('visible');
    clearHighlights('search');
    expect(vis.get('highlight-lines')).toBe('none');
    state.map = null;
    state.mapReady = false;
  });
});

describe('highlight points', () => {
  const disc = {
    'circle-color': '#facc15', 'circle-radius': 13, 'circle-opacity': 0.85,
    'circle-stroke-color': '#fff', 'circle-stroke-width': 2.5, 'circle-stroke-opacity': 1,
  };
  const ring = { ...disc, 'circle-radius': 9, 'circle-opacity': 0, 'circle-stroke-color': '#facc15' };
  /** Fresh layers on a fresh map; returns the points' paint as it now is. */
  const start = () => {
    const fake = fakeMap();
    state.map = fake.map;
    state.mapReady = true;
    addHighlightLayers();
    return () => fake.paint['highlight-pts'];
  };
  afterEach(() => { state.map = null; state.mapReady = false; });

  // Catches discs over the selected symbols, and a ring left on a table row or a search result.
  it('are a ring for the selection and a disc for every other owner', () => {
    const paint = start();
    expect(paint()).toEqual(disc);
    for (const other of ['table', 'search'] as const) {
      setHighlightFeatures([point], 'select');
      expect(paint()).toEqual(ring);
      setHighlightFeatures([point], other);
      expect(paint()).toEqual(disc);
    }
    setHighlightFeatures([point], 'select');
    clearHighlights('select');
    setHighlightFeatures([point], 'table');
    expect(paint()).toEqual(disc);
  });

  // Catches a remembered ring that leaves freshly added layers with the disc under the selection.
  it('are a ring again after the layers are added anew', () => {
    start();
    setHighlightFeatures([point], 'select');
    const paint = start();
    expect(paint()).toEqual(disc);
    setHighlightFeatures([point], 'select');
    expect(paint()).toEqual(ring);
  });
});
