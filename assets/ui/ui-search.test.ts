// @vitest-environment jsdom
// Feature search finds only what the map draws: a feature an Area filter (or
// any layer filter) hides is not a result. A result reads as featureName() names
// the feature, over the rows of feature-names.cases.json. A closed list stays closed.
// A past fire is listed once with its year, and never in a production build.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { featureFilter } from '@maplibre/maplibre-gl-style-spec';
import type { FilterSpecification } from 'maplibre-gl';
import { drawnBy, resultName, wireFeatureSearch, SEARCH_SOURCES } from './ui-search.js';
import { state } from '../state.js';
import { emit } from '../state-bus.js';
import { layerById } from '../../src/registry/index.js';
import { featureName } from '../../src/registry/feature-name.js';
import cases from '../feature-names.cases.json';
import { toMapLibreFilter } from '../../src/registry/condition-compile.js';

const plant = (states: string | undefined, type: GeoJSON.Geometry['type'] = 'Point'): GeoJSON.Feature => ({
  type: 'Feature',
  properties: states === undefined ? { plant_name: 'x' } : { plant_name: 'x', states },
  geometry: (type === 'Point' ? { type, coordinates: [0, 0] } : { type: 'LineString', coordinates: [[0, 0], [1, 1]] }) as GeoJSON.Geometry,
});

describe('drawnBy', () => {
  const inTexas = toMapLibreFilter('eia_generators', [{ field: 'states', op: 'contains_any', value: ['TX'] }]) as unknown as FilterSpecification;

  it('drops a feature the Area filter hides', () => {
    const drawn = drawnBy([inTexas], featureFilter, 5);
    expect(drawn(plant('|TX|'))).toBe(true);
    expect(drawn(plant('|NM|TX|'))).toBe(true);
    expect(drawn(plant('|NM|'))).toBe(false);
    expect(drawn(plant(undefined))).toBe(false);
  });

  it('keeps a feature any one map layer draws', () => {
    const pointsOnly = ['==', ['geometry-type'], 'Point'] as FilterSpecification;
    const drawn = drawnBy([pointsOnly, inTexas], featureFilter, 5);
    expect(drawn(plant('|NM|'))).toBe(true);
    expect(drawn(plant('|NM|', 'LineString'))).toBe(false);
  });

  it('keeps everything when a map layer has no filter, or there is none to read', () => {
    expect(drawnBy([inTexas, null], featureFilter, 5)(plant('|NM|'))).toBe(true);
    expect(drawnBy([], featureFilter, 5)(plant('|NM|'))).toBe(true);
  });
});

describe('search results', () => {
  const rows = cases.picker as unknown as { layer: string; case: string; properties: Record<string, unknown> }[];

  it('have the name featureName() gives, for every source but HIFLD lines', () => {
    const uncompared: string[] = [];
    for (const src of SEARCH_SOURCES) {
      const id = src.layerId ?? src.sourceId;
      if (id === 'hifld-transmission-lines') continue;
      const mapLayerIds = layerById(id)?.mapLayerIds ?? [id];
      const named = rows.filter(r => mapLayerIds.includes(r.layer) && featureName(r.layer, r.properties) !== null);
      if (!named.length) uncompared.push(id);
      for (const r of named) {
        expect(resultName(src, r.properties), `${r.layer}: ${r.case}`).toBe(featureName(r.layer, r.properties));
      }
    }
    expect(uncompared).toEqual([]);
  });

  it('are HIFLD lines by owner, so one utility is one result', () => {
    const src = SEARCH_SOURCES.find(s => s.sourceId === 'hifld-transmission-lines')!;
    expect(resultName(src, { SUB_1: 'MIDPOINT', SUB_2: 'HEMINGWAY', OWNER: 'IDAHO POWER CO' })).toBe('IDAHO POWER CO');
  });

  describe('in the list', () => {
    let sources: Record<string, Record<string, unknown>[]>;
    const { map, sourcesData, layerVisibility } = state;

    beforeAll(() => {
      document.body.innerHTML = '<input id="searchInput"><div id="searchResults" hidden></div>';
      wireFeatureSearch();
    });
    beforeEach(() => {
      sources = {};
      state.sourcesData = {};
      state.map = {
        getSource: (id: string) => sources[id], getLayer: () => undefined, getZoom: () => 5,
        querySourceFeatures: (id: string) => sources[id].map(properties => ({ ...plant(undefined), properties })),
      } as unknown as typeof state.map;
    });
    afterEach(() => { Object.assign(state, { map, sourcesData, layerVisibility }); });

    const search = async (query: string) => {
      state.layerVisibility = Object.fromEntries(Object.keys(sources).map(id => [id, true]));
      const list = document.getElementById('searchResults')!;
      list.innerHTML = '';
      const input = document.getElementById('searchInput') as HTMLInputElement;
      input.value = query;
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
      await vi.waitFor(() => expect(list.innerHTML).not.toBe(''));
      return [...list.querySelectorAll('.search-result-name')].map(e => e.textContent);
    };

    it('lists two sub-regions of one NERC region', async () => {
      const region = 'WESTERN ELECTRICITY COORDINATING COUNCIL';
      sources['nerc-regions'] = [
        { sub_nm: 'CA-MX US', code: 'WECC', region }, { sub_nm: 'NWPP', code: 'WECC', region },
      ];
      expect(await search('western')).toEqual(['CA-MX US', 'NWPP']);
    });

    it('lists a past fire once with its year, however many lines it reached', async () => {
      sources['fire-history-lines'] = [
        { id: '1', fire_id: 'A', fire: 'CEDAR', year: '2010' }, { id: '2', fire_id: 'A', fire: 'CEDAR', year: '2010' },
        { id: '3', fire_id: 'B', fire: 'CEDAR', year: '2018' }, { id: '4', fire_id: 'C', fire: null, year: '2018' },
        { id: '5', fire_id: 'D', fire: 'ELK', year: '2018' },
      ];
      expect(await search('cedar')).toEqual(['CEDAR, 2010', 'CEDAR, 2018']);
      expect(document.querySelector('.search-result-label')!.textContent).toBe('Past Fire');
    });

    it('lists two fires of one name and year, each with its state', async () => {
      sources['fire-history-lines'] = [
        { fire_id: 'A', fire: 'BEAR', year: '2012', states: '|OR|' }, { fire_id: 'B', fire: 'BEAR', year: '2012', states: '|MT|' },
        { fire_id: 'B', fire: 'BEAR', year: '2012', states: '|ID|' },
      ];
      expect(await search('bear')).toEqual(['BEAR, 2012', 'BEAR, 2012']);
      expect([...document.querySelectorAll('.search-result-label')].map(e => e.textContent)).toEqual(['Past Fire, OR', 'Past Fire, MT']);
    });

    it('offers no past fire in a production build', async () => {
      const page = document.body.innerHTML;
      vi.stubEnv('DEV', false);
      vi.resetModules();
      try {
        const own = (await import('../state.js')).state;
        own.layerVisibility = { 'fire-history-lines': true, mines: true };
        own.sourcesData = {
          'fire-history-lines': [{ ...plant(undefined), properties: { fire: 'CEDAR', year: '2010' } }],
          mines: [{ ...plant(undefined), properties: { name: 'Cedar Mine' } }],
        };
        own.map = { getSource: () => ({}), getLayer: () => undefined, getZoom: () => 5 } as unknown as typeof own.map;
        document.body.innerHTML = '<input id="searchInput"><div id="searchResults" hidden></div>';
        (await import('./ui-search.js')).wireFeatureSearch();
        const input = document.getElementById('searchInput') as HTMLInputElement;
        input.value = 'cedar';
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
        await vi.waitFor(() => expect([...document.querySelectorAll('.search-result-name')].map(e => e.textContent)).toEqual(['Cedar Mine']));
      } finally {
        vi.unstubAllEnvs();
        vi.resetModules();
        document.body.innerHTML = page;
        wireFeatureSearch();
      }
    });

    it('finds an unnamed OSM substation by its operator', async () => {
      sources['osm-substations-points'] = [{ name: '', operator: 'Oncor' }];
      expect(await search('oncor')).toEqual(['Oncor']);
    });

    describe('once closed', () => {
      const input = () => document.getElementById('searchInput') as HTMLInputElement;
      const list = () => document.getElementById('searchResults')!;
      const press = (key: string) => input().dispatchEvent(new KeyboardEvent('keydown', { key }));
      const type = (text: string) => {
        input().value = text;
        input().dispatchEvent(new Event('input'));
      };
      const settle = async () => {
        await vi.advanceTimersByTimeAsync(300);
        await vi.dynamicImportSettled();
      };

      beforeEach(() => {
        sources['mines'] = [{ name: 'Bingham Canyon' }];
        state.layerVisibility = { mines: true };
        list().hidden = true;
        vi.useFakeTimers();
      });
      afterEach(() => { vi.useRealTimers(); });

      it('stays closed after Escape before the search starts', async () => {
        type('bingham');
        await vi.advanceTimersByTimeAsync(100);
        press('Escape');
        await settle();
        expect(list().hidden).toBe(true);
      });

      it('stays closed after Escape while the search waits for the filter chunk', async () => {
        type('bingham');
        press('Enter');
        press('Escape');
        await settle();
        expect(list().hidden).toBe(true);
      });

      it('stays closed when the data of a layer lands', async () => {
        type('bingham');
        await settle();
        expect(list().hidden).toBe(false);
        press('Escape');
        emit('layer:data', { id: 'mines' });
        await settle();
        expect(list().hidden).toBe(true);
      });

      it('opens again on Enter', async () => {
        type('bingham');
        press('Escape');
        press('Enter');
        await settle();
        expect(list().hidden).toBe(false);
      });
    });

    it('searches again while open when the data of a layer lands', async () => {
      sources['mines'] = [{ name: 'Bingham Canyon' }];
      expect(await search('bingham')).toEqual(['Bingham Canyon']);
      sources['mines'].push({ name: 'Bingham West' });
      emit('layer:data', { id: 'mines' });
      await vi.waitFor(() => expect(document.querySelectorAll('.search-result-item')).toHaveLength(2));
    });
  });
});
