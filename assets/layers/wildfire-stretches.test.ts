// @vitest-environment jsdom
// Tests for wildfire-stretches.ts on the two committed samples: which near_line features of the feed the casing
// draws is judged by running its filter, after the Area, a condition, a selection or a new file changed the board.
// Deps: scripts/fixtures/wildfire_board.geojson and wildfire/feed-now.geojson, wildfire-stretches.js,
// map-layers-conditions.js, base-filters.js, near-stretch.js (CASING), filters.js, state.js, state-bus.js.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { featureFilter } from '@maplibre/maplibre-gl-style-spec';
import type { FilterSpecification } from 'maplibre-gl';
import { state } from '../state.js';
import { emit } from '../state-bus.js';
import { setArea, setSelection, setWhere } from '../filters.js';
import { layerById } from '../../src/registry/index.js';
import { planWildfireStretches, startWildfireStretches } from './wildfire-stretches.js';
import { planWildfireBoard, planWildfireLiveAreas, planWildfireLivePoints } from './map-layers-conditions.js';
import { registerBaseFilter } from './base-filters.js';
import { CASING } from './near-stretch.js';

type Feature = { type: 'Feature'; properties: Record<string, unknown> };
const read = (name: string): Feature[] => JSON.parse(readFileSync(`scripts/fixtures/${name}`, 'utf8')).features;

const BOARD = 'wildfire-board';
const ID = 'wildfire-board-stretches';
let rows: Feature[];
let feed: Feature[];
let filter: FilterSpecification;

const keyOf = (fire: string) => rows.find(f => f.properties.fire_id === fire)!.properties.near_key as string;
/** The near_keys of the feed's stretches the casing draws now. */
function lit(): string[] {
  const test = featureFilter(filter as never, 'filter' as never).filter;
  const drawn = feed.filter(f => test({ zoom: 8 }, { type: 2, properties: f.properties } as never));
  expect(drawn.every(f => f.properties._type === 'near_line' && f.properties.kind !== 'link')).toBe(true);
  return [...new Set(drawn.map(f => f.properties.near_key as string))].sort();
}
const stretchKeys = (of: Feature[]) =>
  [...new Set(of.filter(f => f.properties._type === 'near_line').map(f => f.properties.near_key as string))].sort();

startWildfireStretches();

beforeEach(async () => {
  rows = read('wildfire_board.geojson');
  feed = read('wildfire/feed-now.geojson');
  // As applyLayerPlan does: each planned layer's own filter is its base.
  for (const step of [...planWildfireStretches(), ...planWildfireLiveAreas(), ...planWildfireLivePoints(), ...planWildfireBoard()]) {
    if (!('layer' in step)) continue;
    const own = (step.layer as { filter?: FilterSpecification }).filter ?? null;
    registerBaseFilter(step.layer.id, own);
    if (step.layer.id === ID) filter = own!;
  }
  state.map = {
    getLayer: (id: string) => (layerById(BOARD)!.mapLayerIds.includes(id) ? {} : undefined),
    getZoom: () => 5,
    setFilter: (id: string, f: FilterSpecification) => { if (id === ID) filter = f; },
  } as unknown as typeof state.map;
  state.mapReady = true;
  state.where = {}; state.area = null; state.sel = null;
  state.layerVisibility = { [BOARD]: true };
  state.sourcesData[BOARD] = rows as unknown as GeoJSON.Feature[];
  state.sourcesLoaded[BOARD] = true;
});

/** Announces the board's rows and waits for the casing to answer. */
async function landed(expected: string[]) {
  emit('layer:data', { id: BOARD });
  await vi.waitFor(() => expect(lit()).toEqual(expected));
}

describe('the stretches of the Wildfire board', () => {
  it('lights nothing before the board has landed', () => {
    expect(lit()).toEqual([]);
  });

  it('lights the stretch of every fire on the board, in the look of an open popup\'s', async () => {
    const all = stretchKeys(feed).filter(k => rows.some(r => r.properties.near_key === k));
    expect(all.length).toBeGreaterThan(2);
    await landed(all);
    expect(planWildfireStretches()[0]).toMatchObject({ layer: { id: ID, source: 'wildfire-live', ...CASING } });
  });

  it.each<[string, () => void]>([
    ['an Area', () => { setArea({ kind: 'states', codes: ['OR'] }); }],
    ['a condition', () => { setWhere(BOARD, [{ field: 'nearest_mi', op: '=', value: 1.9 }]); }],
    ['an isolating selection', () => { setSelection({ mode: 'isolate', ids: { [BOARD]: ['sample-03'] } }); }],
  ])('puts out the stretches of rows %s hides', async (_what, change) => {
    expect(stretchKeys(feed)).toContain(keyOf('sample-03'));
    await landed(stretchKeys(feed).filter(k => rows.some(r => r.properties.near_key === k)));
    change();
    emit('url:write');
    await vi.waitFor(() => {
      expect(lit()).toContain(keyOf('sample-03'));
      expect(lit()).not.toContain(keyOf('sample-09'));
    });
  });

  it('lights nothing for a fire whose near_key the feed no longer has', async () => {
    const all = stretchKeys(feed).filter(k => rows.some(r => r.properties.near_key === k));
    await landed(all);
    const old = keyOf('sample-03');
    for (const f of feed) if (f.properties.near_key === old) f.properties.near_key = `${old}-new`;
    expect(lit()).toEqual(all.filter(k => k !== old));
  });

  it('a new board file with another near_key puts the old stretch out', async () => {
    const all = stretchKeys(feed).filter(k => rows.some(r => r.properties.near_key === k));
    await landed(all);
    const old = keyOf('sample-03');
    state.sourcesData[BOARD] = rows.map(f => f.properties.near_key === old
      ? { ...f, properties: { ...f.properties, near_key: `${old}-new` } } : f) as unknown as GeoJSON.Feature[];
    await landed(all.filter(k => k !== old));
  });

  it('without the live feed lights nothing and reports no error', async () => {
    feed = [];
    delete state.sourcesData['wildfire-live'];
    await landed([]);
  });

  it('is absent from a production build', async () => {
    vi.stubEnv('DEV', false);
    vi.resetModules();
    try {
      const bus = await import('../state-bus.js');
      const heard = vi.spyOn(bus, 'on');
      const fresh = await import('./wildfire-stretches.js');
      expect(fresh.planWildfireStretches()).toEqual([]);
      fresh.startWildfireStretches();
      expect(heard).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });
});
