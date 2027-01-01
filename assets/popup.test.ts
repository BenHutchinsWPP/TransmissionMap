// @vitest-environment jsdom
// Tests for popup.ts's route-pick guard: while state.routePick is set the map
// tap handler opens (or closes) no popup, so a pick tap only places the end;
// and for the buttons a tiled feature's popup gets from the geometry files
// (Copy only once the files answer, length for lines, Line tools for transmission),
// a point layer's Copy, and edit mode's one-time probe of the files; and for the
// outline of a tapped feature, which goes with its layer; a fire popup's "Copy summary".
// Deps: popup.js, map-input.js (mocked), maplibre-gl (mocked Popup), state.js,
// state-bus.js, lines/line-read.js (mocked). And the Past view's click on a line
// (ui/line-open.js as it is, ui/ui-line.js mocked).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const input = vi.hoisted(() => ({ tap: null as null | ((e: unknown) => void) }));
vi.mock('./map-input.js', () => ({
  onMapTap: (f: (e: unknown) => void) => { input.tap = f; return () => {}; },
  onMapHover: () => () => {},
  onMapPointLeave: () => () => {},
  tapBox: () => [[0, 0], [1, 1]],
}));
vi.mock('maplibre-gl', () => {
  const Popup = class { on() {} };
  return { default: { Popup }, Popup };
});
const files = vi.hoisted(() => ({ index: false, geometry: 'line' as 'line' | 'polygon', probes: 0, gate: null as null | Promise<void> }));
vi.mock('./lines/line-read.js', () => ({
  lookup: async () => (files.index ? { ok: true, result: { row: 0, length_km: 2, chain: -1, circuits: 1, geometry: files.geometry } }
    : { ok: false, reason: 'unavailable' }),
  lineDataset: async () => { files.probes++; await files.gate; return files.index ? { ok: true, result: {} } : { ok: false, reason: 'unavailable' }; },
}));

const copied = vi.hoisted(() => ({ calls: [] as unknown[][] }));
vi.mock('./lines/line-copy.js', () => ({
  copyLines: async (...a: unknown[]) => { copied.calls.push(a); return { kind: 'refused', reason: 'not-found' }; },
}));

const rowCopies = vi.hoisted(() => ({ calls: [] as unknown[][] }));
vi.mock('./user-data/copy-rows.js', () => ({
  copyRows: async (...a: unknown[]) => { rowCopies.calls.push(a); return { kind: 'copied', n: 1, simplified: 0 }; },
}));

const opened = vi.hoisted(() => vi.fn());
vi.mock('./ui/ui-line.js', () => ({ openLineTools: opened }));

import { initPopups, setRouteTapClaims, resetAnalysisProbe } from './popup.js';
import { state } from './state.js';
import { emit } from './state-bus.js';
import { highlightUserFeature, clearUserHighlight } from './user-data/user-data.js';
import { layerById } from '../src/registry/index.js';
import { copyMode } from './user-data/copy-mode.js';
import { layerSourceId } from './layers/layer-source.js';

describe('popup tap handler', () => {
  const query = vi.fn(() => [] as unknown[]);
  const remove = vi.fn();

  beforeEach(() => {
    query.mockClear();
    remove.mockClear();
    state.routePick = false;
    setRouteTapClaims(null);
    state.measure.active = false;
    state.editMode = 'view';
    state.userLayers = [{ id: 'u1' }] as unknown as typeof state.userLayers;
    state.map = {
      getLayer: () => ({}),
      getSource: () => undefined,
      isMoving: () => false,
      setFilter: () => {},
      setLayoutProperty: () => {},
      setPaintProperty: () => {},
      getLayoutProperty: () => 'visible',
      queryRenderedFeatures: query,
      on: () => {},
      getCanvas: () => document.createElement('canvas'),
    } as unknown as typeof state.map;
    initPopups();
    state.popup = { remove } as unknown as typeof state.popup;
  });

  const tap = () => input.tap!({ point: { x: 5, y: 5 }, lngLat: { lng: 0, lat: 0 } });

  it('acts on a tap when not picking (empty hit closes the popup)', () => {
    tap();
    expect(query).toHaveBeenCalled();
    expect(remove).toHaveBeenCalled();
  });

  it('does nothing on a tap the route pane claims (a hole in its similar-cost areas)', () => {
    setRouteTapClaims(() => true);
    tap();
    expect(query).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  });

  it('does nothing while a route end is being picked', () => {
    state.routePick = true;
    tap();
    expect(query).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  });

  it('closes the popup on a tap with every clickable layer hidden, unless a shape is being drawn', () => {
    let clock = 4e8;
    const now = vi.spyOn(performance, 'now').mockImplementation(() => (clock += 1000));
    state.map!.getLayoutProperty = (() => 'none') as never;
    state.draw = { getMode: () => 'draw_polygon' } as never;
    tap();
    expect(remove).not.toHaveBeenCalled();
    state.draw = undefined as never;
    tap();
    expect(remove).toHaveBeenCalledTimes(1);
    now.mockRestore();
  });
});

describe('outlines leave with their layer', () => {
  const setData = vi.fn();
  const setFilter = vi.fn();
  const EMPTY = { type: 'FeatureCollection', features: [] };
  const info = () => document.getElementById('featureInfo')!;
  const off = (id: string) => emit('layer:visibility', { id, visible: false });
  let clock = 5e8;

  beforeEach(() => {
    vi.spyOn(performance, 'now').mockImplementation(() => (clock += 1000));
    document.body.innerHTML = '<div id="featureInfo" hidden></div>';
    state.routePick = false; state.measure.active = false; state.editMode = 'view';
    state.userLayers = []; state.userHighlightKey = null;
    state.map = {
      getLayer: (id: string) => (id === 'px-points' ? undefined : {}),
      getSource: (id: string) => ({ setData: id === 'user-highlight' ? setData : () => {} }),
      isMoving: () => false, setFilter, setLayoutProperty: () => {}, setPaintProperty: () => {},
      getLayoutProperty: () => 'visible', on: () => {}, getZoom: () => 6,
      getCanvas: () => document.createElement('canvas'),
    } as unknown as typeof state.map;
    initPopups();
    const popup = { setLngLat: () => popup, addTo: () => popup, setHTML: () => popup, remove: () => {},
      getElement: () => undefined, isOpen: () => true };
    state.popup = popup as unknown as typeof state.popup;
    setData.mockClear(); setFilter.mockClear();
  });

  const tap = (layer: string, properties: Record<string, unknown> = { name: 'N' }) => {
    state.map!.queryRenderedFeatures = (() => [{ id: 1, layer: { id: layer }, properties,
      geometry: { type: 'Point', coordinates: [0, 0] } }]) as never;
    input.tap!({ point: { x: 5, y: 5 }, lngLat: { lng: 0, lat: 0 } });
  };
  const weccFilters = () => setFilter.mock.calls.filter(c => c[0] === 'wecc-path-lines-highlight');

  it('the tapped feature: its layer off clears it, another layer off does not', () => {
    tap('nerc-fill');
    setData.mockClear();
    off('railroads');
    emit('layer:visibility', { id: 'nerc-regions', visible: true });
    expect(setData).not.toHaveBeenCalled();
    off('nerc-regions');
    expect(setData).toHaveBeenLastCalledWith(EMPTY);
  });

  it('a map tap after a My Data pick: layer off clears it', () => {
    state.userHighlightKey = 'file/1';
    tap('nerc-fill');
    off('nerc-regions');
    expect(setData).toHaveBeenLastCalledWith(EMPTY);
  });

  const pick = () => {
    state.userHighlightKey = 'file/1';
    highlightUserFeature({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [1, 1] } });
  };

  it('a tap takes the highlight over from a picked My Data row', () => {
    document.body.insertAdjacentHTML('beforeend', '<div class="my-feature-row my-feature-row--active"></div>');
    pick();
    tap('nerc-fill');
    expect(state.userHighlightKey).toBeNull();
    expect(document.querySelector('.my-feature-row--active')).toBeNull();
    expect(setData.mock.lastCall![0].features).toHaveLength(1);
  });

  it('a My Data row picked, unpicked and picked again around the tap: layer off leaves it', () => {
    pick();
    tap('nerc-fill');
    clearUserHighlight();
    pick();
    setData.mockClear();
    off('nerc-regions');
    expect(setData).not.toHaveBeenCalled();
    expect(state.userHighlightKey).toBe('file/1');
  });

  it('the outline cleared since the tap: layer off leaves the info line', () => {
    tap('nerc-fill');
    clearUserHighlight();
    info().textContent = 'a drawing';
    off('nerc-regions');
    expect(info().textContent).toBe('a drawing');
  });

  it('a My Data pick after the tap: layer off leaves it', () => {
    tap('nerc-fill');
    pick();
    setData.mockClear();
    off('nerc-regions');
    expect(setData).not.toHaveBeenCalled();
    expect(state.userHighlightKey).toBe('file/1');
  });

  it('layer off during a measurement keeps the readout', () => {
    tap('nerc-fill');
    state.measure.active = true; state.measure.finished = false; state.measure.points = [[0, 0], [1, 1]];
    off('nerc-regions');
    expect(setData).toHaveBeenLastCalledWith(EMPTY);
    expect(info().hidden).toBe(false);
    expect(info().textContent).toContain('📏');
    state.measure.active = false; state.measure.points = [];
  });

  it('WECC path lines: another feature clears them, a WECC path keeps them, and they go with the layer', () => {
    tap('wecc-paths-circles', { number: 66, name: 'COI' });
    expect(weccFilters()).toEqual([]);
    tap('nerc-fill');
    expect(weccFilters()).toHaveLength(1);
    off('nerc-regions');
    expect(weccFilters()).toHaveLength(1);
    setFilter.mockClear();
    off('wecc-paths');
    expect(weccFilters().at(-1)).toEqual(['wecc-path-lines-highlight', ['==', ['get', 'path'], -1]]);
  });
});


describe('tiled feature popups', () => {
  let content: HTMLElement;
  let featureLayer = 'osm-substations-polygons-fill';
  let geometry: unknown = { type: 'Polygon', coordinates: [] };
  const hit = (layer: string, geom: unknown, extra: Record<string, unknown> = {}) =>
    ({ id: 123, layer: { id: layer }, sourceLayer: 'x', properties: { name: 'N' }, geometry: geom, ...extra });
  const ids = () => [...content.querySelectorAll('.popup-copy-btn, .popup-line-tools-btn')].map(b => b.className.split(' ').pop());
  const settle = () => new Promise(r => setTimeout(r, 20));

  let clock = 1e9;
  beforeEach(() => {
    vi.spyOn(performance, 'now').mockImplementation(() => (clock += 1000));   // every tap is past the double-tap window
    files.index = false; files.geometry = 'line'; files.probes = 0; files.gate = null; resetAnalysisProbe();
    state.routePick = false; state.measure.active = false; state.editMode = 'view';
    state.userLayers = [];
    content = document.createElement('div');
    content.className = 'maplibregl-popup-content';
    const el = document.createElement('div');
    el.append(content);
    state.map = {
      getLayer: (id: string) => (id === 'px-points' ? undefined : {}), getSource: () => ({ setData: () => {} }), isMoving: () => false,
      setFilter: () => {}, setLayoutProperty: () => {},
      setPaintProperty: () => {}, getLayoutProperty: () => 'visible', on: () => {}, getZoom: () => 6,
      queryRenderedFeatures: () => [hit(featureLayer, geometry)],
      getCanvas: () => document.createElement('canvas'),
    } as unknown as typeof state.map;
    initPopups();
    const popup = {
      setLngLat: () => popup, addTo: () => popup, remove: vi.fn(), getLngLat: () => ({ lng: 0, lat: 0 }),
      setHTML: (h: string) => { content.innerHTML = h; return popup; },
      getElement: () => el, isOpen: () => true,
    };
    state.popup = popup as unknown as typeof state.popup;
  });
  const tap = () => input.tap!({ point: { x: 5, y: 5 }, lngLat: { lng: 0, lat: 0 } });

  it('no index.json: a substation polygon popup has no Copy', async () => {
    tap(); await settle();
    expect(content.querySelector('.copy-popup-btn, .popup-copy-btn')).toBeNull();
    expect(content.textContent).toBeTruthy();
  });

  it('no index.json: a NERC region popup (GeoJSON, string id) has no Copy', async () => {
    expect(layerById('nerc-regions')!.data!.analysis).toBe('nerc_regions');
    featureLayer = 'nerc-fill'; geometry = { type: 'Polygon', coordinates: [] };
    state.map!.queryRenderedFeatures = (() => [hit('nerc-fill', geometry, { id: 'CA-MX US', sourceLayer: undefined, properties: { sub_nm: 'CA-MX US', region: 'WECC' } })]) as never;
    tap(); await settle();
    expect(content.textContent).toBeTruthy();
    expect(content.querySelector('.copy-popup-btn, .popup-copy-btn')).toBeNull();
  });

  it('with the files: region layers (GeoJSON and tiled) get Copy, and edit mode copies a GeoJSON region from the files by its string id', async () => {
    files.index = true; files.geometry = 'polygon';
    for (const [layer, mapLayer, id, sourceLayer] of [['nerc-regions', 'nerc-fill', 'CA-MX US', undefined],
      ['eia-ba', 'eiaba-fill', 'AESO', undefined], ['control-areas', 'ba-fill', '19547', undefined], ['retail-territories', 'retail-fill', '40429', 'retail_territories'],
      // a native tile id (not an OSM id) at the top of PAD-US's range, and a promoted integer property
      ['padus', 'padus-fill', 4503599627370495, 'padus'], ['crithab', 'crithab-fill', 11686, 'crithab'],
      // string ids that look numeric or zero-padded must reach the copy unchanged
      ['countries', 'countries-fill', '115', undefined], ['admin1', 'admin1-fill', '1110', undefined],
      ['us-states', 'us-states-fill', 'TX', undefined], ['tribal-lands', 'tribal-fill', '0010R', undefined],
      ['us-counties', 'us-counties-fill', '08123', undefined], ['us-zcta', 'us-zcta-fill', '00501', 'us_zcta'],
      ['bia-tribal-lands', 'bia-tribal-fill', 'LAR0001', undefined], ['boem-wind-leases', 'boem-wind-leases-fill', '0a1b2c3d4e5f', undefined]] as const) {
      const decl = layerById(layer)!.data!.id!;
      state.map!.queryRenderedFeatures = (() => [hit(mapLayer, { type: 'Polygon', coordinates: [] }, { id, sourceLayer, properties: decl.native ? { name: 'N' } : { [decl.field]: id, name: 'N' } })]) as never;
      resetAnalysisProbe(); state.editMode = 'view';
      tap();
      await vi.waitFor(() => expect(ids(), layer).toEqual(['popup-copy-btn']));
      copied.calls.length = 0; resetAnalysisProbe(); state.editMode = 'edit';
      tap();
      await vi.waitFor(() => expect(content.querySelector('.copy-popup-btn')).not.toBeNull());
      content.querySelector<HTMLButtonElement>('.copy-popup-btn')!.click();
      await vi.waitFor(() => expect(copied.calls.length).toBe(1));
      expect(copied.calls.map(c => [c[0], (c[1] as { fid: unknown }[])[0].fid]), layer).toEqual([[layer, id]]);
    }
  });

  describe('edit mode, no geometry files: a GeoJSON layer copies from the loaded source data', () => {
    const PIECE = { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] };
    const FULL = { type: 'Polygon', coordinates: [[[0, 0], [9, 0], [9, 9], [0, 9], [0, 0]]] };
    // the one 'exact' layer that draws polygons (state fills) beside the 'full' NERC regions
    const cases = [['nerc-regions', 'nerc-fill'], ['control-areas', 'ba-fill'], ['dc-moratoriums', 'dcm-state-fill'], ['tribal-lands', 'tribal-fill'],
      ['bia-tribal-lands', 'bia-tribal-fill'], ['boem-wind-leases', 'boem-wind-leases-fill']];

    const clickOn = async (layer: string, mapLayer: string) => {
      const l = layerById(layer)!;
      const id = 'ID 1';
      const props = { [l.data!.id!.field]: id, name: 'N' };
      state.sourcesData[layerSourceId(layer)] = [
        { type: 'Feature', properties: { ...props, [l.data!.id!.field]: 'other' }, geometry: PIECE },
        { type: 'Feature', properties: props, geometry: FULL }];
      state.map!.queryRenderedFeatures = (() => [hit(mapLayer, PIECE, { id, sourceLayer: undefined, properties: props })]) as never;
      rowCopies.calls.length = 0; copied.calls.length = 0; state.editMode = 'edit';
      tap();
      await vi.waitFor(() => expect(content.querySelector('.copy-popup-btn')).not.toBeNull());
      return id;
    };

    it.each(cases)('%s: the source feature by its id, not the rendered piece', async (layer, mapLayer) => {
      expect(files.index).toBe(false);
      expect(copyMode(layer)).toBe(layer === 'dc-moratoriums' ? 'exact' : 'full');
      const id = await clickOn(layer, mapLayer);
      content.querySelector<HTMLButtonElement>('.copy-popup-btn')!.click();
      await vi.waitFor(() => expect(rowCopies.calls.length).toBe(1));
      const [layerId, rows, , , fromSource] = rowCopies.calls[0] as [string, { id: string; feature: GeoJSON.Feature }[], unknown, unknown, boolean];
      expect(layerId).toBe(layer);
      expect(rows).toHaveLength(1);
      expect(rows[0].id).toBe(id);
      expect(rows[0].feature.geometry).toEqual(FULL);
      expect(fromSource).toBe(true);
      expect(copied.calls).toHaveLength(0);
    });

    it('no source data for the layer: nothing is copied and the can\'t-copy note shows', async () => {
      await clickOn('nerc-regions', 'nerc-fill');
      state.sourcesData[layerSourceId('nerc-regions')] = [];
      content.querySelector<HTMLButtonElement>('.copy-popup-btn')!.click();
      await vi.waitFor(() => expect(content.querySelector('.copy-popup-note')).not.toBeNull());
      expect(rowCopies.calls).toHaveLength(0);
      expect(copied.calls).toHaveLength(0);
    });
  });

  it('with the files: a polygon gets Copy, no length row and no Line tools', async () => {
    files.index = true; files.geometry = 'polygon';
    tap(); await settle();
    expect(ids()).toEqual(['popup-copy-btn']);
    expect(content.querySelector<HTMLElement>('.popup-line-length')?.hidden ?? true).toBe(true);
  });

  it('a transmission line gets its length, Copy and Line tools', async () => {
    files.index = true;
    featureLayer = 'osm-transmission-lines-hv'; geometry = { type: 'LineString', coordinates: [[0, 0], [1, 1]] };
    tap(); await settle();
    expect(ids()).toEqual(expect.arrayContaining(['popup-copy-btn', 'popup-line-tools-btn']));
    expect(content.querySelector<HTMLElement>('.popup-line-length')?.hidden).toBe(false);
  });

  it('a pipeline popup has its length and Copy but no Line tools', async () => {
    files.index = true;
    for (const [layer, mapLayer] of [['osm-pipelines-lines', 'osm-pipelines-lines'], ['hifld-natgas-lines', 'hifld-natgas-interstate']]) {
      expect(layerById(layer)!.data!.analysis, layer).toBeTruthy();
      featureLayer = mapLayer; geometry = { type: 'LineString', coordinates: [[0, 0], [1, 1]] };
      tap(); await settle();
      expect(ids(), layer).toEqual(['popup-copy-btn']);
      expect(content.querySelector<HTMLElement>('.popup-line-length')?.hidden, layer).toBe(false);
    }
  });

  it('a railroad popup has its length and Copy but no Line tools', async () => {
    files.index = true;
    expect(layerById('railroads')!.data!.analysis).toBe('railroads');
    featureLayer = 'railroads'; geometry = { type: 'LineString', coordinates: [[0, 0], [1, 1]] };
    tap(); await settle();
    expect(ids()).toEqual(['popup-copy-btn']);
    expect(content.querySelector<HTMLElement>('.popup-line-length')?.hidden).toBe(false);
  });

  it('a WECC path marker has no Line tools or length; edit mode offers the exact Copy', async () => {
    expect(layerById('wecc-paths')!.data!.analysis).toBeUndefined();
    expect(copyMode('wecc-paths')).toBe('exact');
    files.index = true;
    featureLayer = 'wecc-paths-circles'; geometry = { type: 'Point', coordinates: [0, 0] };
    state.map!.queryRenderedFeatures = (() => [hit(featureLayer, geometry, { id: undefined, sourceLayer: undefined,
      properties: { id: '66', number: 66, name: '66: California-Oregon Intertie (COI)', isCorridor: false } })]) as never;
    tap(); await settle();
    expect(ids()).toEqual([]);
    expect(content.querySelector('.popup-line-length')).toBeNull();
    state.editMode = 'edit'; resetAnalysisProbe();
    tap();
    await vi.waitFor(() => expect(content.querySelector('.copy-popup-btn')).not.toBeNull());
    expect(content.querySelector('.popup-line-tools-btn')).toBeNull();
  });

  it('a substation point gets Copy at once, files or not', () => {
    featureLayer = 'osm-substations-points-hv'; geometry = { type: 'Point', coordinates: [0, 0] };
    tap();
    expect(ids()).toEqual(['popup-copy-btn']);
  });

  it('edit mode with the files: the first click waits for the probe and opens the copy popup, not the note', async () => {
    files.index = true;
    state.editMode = 'edit';
    featureLayer = 'osm-substations-polygons-fill'; geometry = { type: 'Polygon', coordinates: [] };
    tap(); await settle();
    expect(content.querySelector('.copy-popup-btn')).not.toBeNull();
    expect(content.querySelector('.copy-popup-note')).toBeNull();
  });

  it('a probe that answers late drops its click when edit mode was left or another click came', async () => {
    files.index = true;
    let release!: () => void;
    files.gate = new Promise<void>(r => { release = r; });
    state.editMode = 'edit';
    featureLayer = 'osm-substations-polygons-fill'; geometry = { type: 'Polygon', coordinates: [] };
    tap();
    state.editMode = 'view';
    release(); await settle();
    expect(content.innerHTML).toBe('');
    resetAnalysisProbe();
    state.editMode = 'edit';
    let release2!: () => void;
    files.gate = new Promise<void>(r => { release2 = r; });
    tap();
    state.map!.queryRenderedFeatures = (() => []) as never;
    tap();   // a later click: it resolves its own, the first answer is stale
    release2(); await settle();
    expect(content.querySelector('.copy-popup-btn')).toBeNull();
  });

  it('the click resolves the features captured at click time, not what sits under the pixels when the probe answers', async () => {
    files.index = true;
    let release!: () => void;
    files.gate = new Promise<void>(r => { release = r; });
    state.editMode = 'edit';
    featureLayer = 'osm-substations-polygons-fill'; geometry = { type: 'Polygon', coordinates: [] };
    tap();
    state.map!.queryRenderedFeatures = (() => []) as never;   // the map moved on
    release(); await settle();
    expect(content.querySelector('.copy-popup-btn')).not.toBeNull();
  });

  it('a click on a feature with no geometry files does not wait for the probe', () => {
    state.editMode = 'edit';
    state.map!.queryRenderedFeatures = (() => [hit('hifld-substations-hv', { type: 'Point', coordinates: [0, 0] }, { sourceLayer: undefined })]) as never;
    tap();
    expect(files.probes).toBe(0);
    expect(content.querySelector('.copy-popup-btn')).not.toBeNull();
  });

  it('a probe that answers late drops its click when a shape is being drawn or a tool took over', async () => {
    for (const take of [() => { state.draw = { getMode: () => 'draw_polygon' } as never; }, () => { state.measure.active = true; }]) {
      files.index = true; resetAnalysisProbe(); content.innerHTML = '';
      let release!: () => void;
      files.gate = new Promise<void>(r => { release = r; });
      state.editMode = 'edit';
      featureLayer = 'osm-substations-polygons-fill'; geometry = { type: 'Polygon', coordinates: [] };
      tap();
      take();
      release(); await settle();
      expect(content.innerHTML).toBe('');
      state.draw = undefined as never; state.measure.active = false;
    }
  });

  it('edit mode probes the files once: without them a polygon is the "can\'t copy" note, a point copies', async () => {
    state.editMode = 'edit';
    featureLayer = 'osm-substations-polygons-fill'; geometry = { type: 'Polygon', coordinates: [] };
    tap();
    await vi.waitFor(() => expect(content.querySelector('.copy-popup-note')).not.toBeNull());
    expect(files.probes).toBeGreaterThan(0);
    expect(content.querySelector('.copy-popup-btn')).toBeNull();
    const n = files.probes;
    featureLayer = 'osm-substations-points-hv'; geometry = { type: 'Point', coordinates: [0, 0] };
    tap();
    await vi.waitFor(() => expect(content.querySelector('.copy-popup-btn')).not.toBeNull());
    expect(files.probes).toBe(n);   // answered: not asked again
  });
});

describe('a fire popup\'s "Copy summary"', () => {
  const near = { near_result: 'line', near_kv: 230, near_mi: 1.9, near_owner: 'BPA', near_200: 1.9, near_from: 'perimeter' };
  const fire = { _type: 'perimeter', country: 'US', name: 'Smith', state: 'US-OR', type_cat: 'WF', updated_dt: '2026-07-14T04:15:00Z' };
  const TEXT = [
    'Smith',
    'Type: WF — Wildfire',
    'Nearest mapped line (100 kV and up): 230 kV, 1.9 mi from the perimeter mapped Mon 21:15 PDT',
    'Perimeter: Mon 21:15 PDT',
    'State: US-OR',
    'Sources: NIFC WFIGS. Lines: OpenStreetMap',
    'Not an alarm. Confirm with your own tools and the incident command.',
  ].join('\n');
  let content: HTMLElement;
  let hits: unknown[] = [];
  let clock = 9e9;
  const writeText = vi.fn(async (_text: string) => {});

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-07-14T20:00:00Z') });
    vi.spyOn(performance, 'now').mockImplementation(() => (clock += 1000));
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    writeText.mockClear();
    document.body.innerHTML = '';
    const el = document.body.appendChild(document.createElement('div'));
    content = el.appendChild(document.createElement('div'));
    content.className = 'maplibregl-popup-content';
    state.routePick = false; state.measure.active = false; state.editMode = 'view';
    state.userLayers = [{ id: 'u1' }] as unknown as typeof state.userLayers;
    state.liveFcMeta = {};
    state.map = {
      getLayer: (id: string) => (id === 'px-points' ? undefined : {}), getSource: () => ({ setData: () => {} }),
      isMoving: () => false, on: () => {}, getZoom: () => 6, setFilter: () => {}, setLayoutProperty: () => {},
      setPaintProperty: () => {}, getPaintProperty: () => undefined, getLayoutProperty: () => 'visible',
      queryRenderedFeatures: () => hits, getCanvas: () => document.createElement('canvas'),
    } as unknown as typeof state.map;
    initPopups();
    const popup = { setLngLat: () => popup, addTo: () => popup, remove: () => {}, isOpen: () => true,
      setHTML: (h: string) => { content.innerHTML = h; return popup; }, getElement: () => content.parentElement };
    state.popup = popup as unknown as typeof state.popup;
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  const tap = (layer: string, properties: Record<string, unknown>) => {
    hits = [{ layer: { id: layer }, properties, state: {}, geometry: { type: 'Point', coordinates: [0, 0] } }];
    input.tap!({ point: { x: 5, y: 5 }, lngLat: { lng: 0, lat: 0 } });
  };
  const button = () => [...content.querySelectorAll('button')].find(b => b.textContent === 'Copy summary');

  it('is on a fire with line distances only', () => {
    tap('wildfire-perimeters-fill', { ...fire, ...near });
    expect(button()).toBeDefined();
    tap('wildfire-incidents-circle', { ...fire, _type: 'incident', ...near });
    expect(button()).toBeDefined();
    tap('wildfire-perimeters-fill', fire);
    expect(content.textContent).toContain('Smith');
    expect(button()).toBeUndefined();
    tap('wildfire-hotspots-circle', near);
    expect(content.textContent).not.toBe('');
    expect(button()).toBeUndefined();
  });

  it('is a native button that copies the text and says so', async () => {
    tap('wildfire-perimeters-fill', { ...fire, ...near });
    const btn = button()!;
    expect(btn.tagName).toBe('BUTTON');
    expect(btn.type).toBe('button');
    btn.focus();
    expect(document.activeElement).toBe(btn);
    btn.click();
    expect(writeText).toHaveBeenCalledWith(TEXT);
    await vi.waitFor(() => expect(btn.textContent).toBe('Copied'));
  });

  it('is on a board flame once, beside "Show in table", with the text of the popup as opened', () => {
    const row = { fire_id: 'f1', fire: 'Smith Fire, OR', status: 'Nearer', near_key: 'k', nearest_mi: 2.5, nearest_kv: 230,
      state: 'OR', data_utc: '2026-07-14T04:15:00Z' };
    const feedWith = (mi: number) => {
      state.sourcesData['wildfire-live'] = [{ type: 'Feature', properties: { ...fire, ...near, near_key: 'k', near_mi: mi } }];
    };
    feedWith(1.9);
    tap('wildfire-board-symbols', row);
    const texts = [...content.querySelectorAll('button')].map(b => b.textContent);
    expect(texts.filter(x => x === 'Copy summary')).toHaveLength(1);
    expect(texts.filter(x => x === 'Show in table')).toHaveLength(1);
    feedWith(0.7);
    button()!.click();
    expect(writeText).toHaveBeenCalledWith(TEXT.replace('Smith\n', 'Smith Fire, OR\nNearer\n'));
    delete state.sourcesData['wildfire-live'];
  });

  it('is on a copy in My Data that carries the distances', () => {
    tap('user-u1-fill', { ...fire, ...near, __src: 'wildfire-perimeters-fill' });
    button()!.click();
    expect(writeText).toHaveBeenCalledWith(TEXT);
  });
});

describe('a click on a line while the Past view is open', () => {
  const PAST = 'fire-history-lines';
  const OSM = 'osm-transmission-lines';
  const line = { type: 'LineString', coordinates: [[0, 0], [1, 1]] };
  const area = { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] };
  const feature = (layer: string, properties: Record<string, unknown>, geometry: object = line, id = 1) =>
    ({ id, layer: { id: layer }, properties, geometry });
  const stretch = feature('fire-history-lines-stretch',
    { line_id: '900', line: 'Burnt 230', nominal_kv: 230, operator: 'Op', fire: 'Rim' });
  const osm = (id = 102) => feature(layerById(OSM)!.mapLayerIds[0], { name: 'Plain 500', nominal_kv: 500 }, line, id);
  const setHTML = vi.fn(), remove = vi.fn();
  let clock = 2e10;

  beforeEach(() => {
    vi.spyOn(performance, 'now').mockImplementation(() => (clock += 1000));
    document.body.innerHTML = `<div class="table-drawer" data-layer="${PAST}"></div>`;
    state.routePick = false; state.measure.active = false; state.editMode = 'view'; state.userLayers = [];
    state.layerVisibility = { [PAST]: true, [OSM]: true };
    state.map = {
      getLayer: (id: string) => (id === 'px-points' ? undefined : {}), getSource: () => ({ setData: () => {} }), isMoving: () => false,
      setFilter: () => {}, setLayoutProperty: () => {}, setPaintProperty: () => {}, getLayoutProperty: () => 'visible',
      on: () => {}, getZoom: () => 6, getCanvas: () => document.createElement('canvas'),
    } as unknown as typeof state.map;
    initPopups();
    const popup = { setLngLat: () => popup, addTo: () => popup, setHTML: (h: string) => { setHTML(h); return popup; },
      remove, getElement: () => undefined, isOpen: () => true };
    state.popup = popup as unknown as typeof state.popup;
    opened.mockClear(); setHTML.mockClear(); remove.mockClear();
  });
  afterEach(() => { state.layerVisibility = {}; state.editMode = 'view'; state.measure.active = false; });

  async function tap(features: unknown[], more: object = {}) {
    state.map!.queryRenderedFeatures = (() => features) as never;
    input.tap!({ point: { x: 5, y: 5 }, lngLat: { lng: 0, lat: 0 }, ...more });
    await import('./ui/ui-line.js');
    await import('@maplibre/maplibre-gl-style-spec'); // the first picker opens once this has loaded
    await new Promise(r => setTimeout(r, 0));
  }
  const request = () => opened.mock.calls.map(c => c[0]);
  const STRETCH = { layerId: OSM, fid: '900', properties: { name: 'Burnt 230', nominal_kv: 230, operator: 'Op' }, fromPast: true };
  const PLAIN = { layerId: OSM, fid: 102, properties: { name: 'Plain 500', nominal_kv: 500 }, fromPast: true };
  /** No Line tab, and a popup or picker. */
  const asToday = () => {
    expect(opened).not.toHaveBeenCalled();
    expect(setHTML).toHaveBeenCalled();
  };

  it('opens the Line tab on a stretch’s line, with no popup', async () => {
    await tap([stretch]);
    expect(request()).toEqual([STRETCH]);
    expect(setHTML).not.toHaveBeenCalled();
    expect(remove).toHaveBeenCalled();
  });

  it('opens it on a plain OSM line, over a polygon under it', async () => {
    await tap([osm(), feature('nerc-fill', { name: 'WECC' }, area)]);
    expect(request()).toEqual([PLAIN]);
    expect(setHTML).not.toHaveBeenCalled();
  });

  it('takes the stretch’s line before another line under the tap', async () => {
    await tap([stretch, osm()]);
    expect(request()).toEqual([STRETCH]);
  });

  it('works with the transmission layer off, and by touch', async () => {
    state.layerVisibility[OSM] = false;
    await tap([stretch], { pointerType: 'touch' });
    expect(request()).toEqual([STRETCH]);
  });

  it('opens each of two lines in turn', async () => {
    await tap([stretch]);
    await tap([osm()]);
    expect(request()).toEqual([STRETCH, PLAIN]);
  });

  it('leaves a point over a line to the popup', async () => {
    await tap([feature('user-u1-circle', { name: 'Pt' }, { type: 'Point', coordinates: [0, 0] }), stretch, osm()]);
    asToday();
  });

  it('leaves a HIFLD line to the popup', async () => {
    await tap([feature(layerById('hifld-transmission-lines')!.mapLayerIds[0], { VOLTAGE: 345, ID: '7' })]);
    asToday();
  });

  it('leaves edit mode to its copy popup and a measuring click to the ruler', async () => {
    state.editMode = 'edit';
    await tap([stretch]);
    expect(opened).not.toHaveBeenCalled();
    state.editMode = 'view';
    state.measure.active = true;
    await tap([stretch]);
    expect(opened).not.toHaveBeenCalled();
  });

  it.each([
    ['the table closed', () => { delete document.querySelector<HTMLElement>('.table-drawer')!.dataset.layer; }],
    ['another layer’s table', () => { document.querySelector<HTMLElement>('.table-drawer')!.dataset.layer = 'mines'; }],
    ['the fire history layer off', () => { state.layerVisibility[PAST] = false; }],
  ])('gives the popup with %s', async (_name, set) => {
    set();
    await tap([stretch]);
    asToday();
  });
});
