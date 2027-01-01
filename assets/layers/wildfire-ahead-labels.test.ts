// @vitest-environment jsdom
// The Near-term labels: one point per alert with a shape, the words on it, and the points following the layer's rows
// and the feed's freshness gate.
// Deps: ./wildfire-ahead-labels.js, ../live/wildfire-ahead-staleness.js (visibility.js mocked), ../state.js, ../state-bus.js, scripts/fixtures/wildfire_ahead.geojson.
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { labelPoints, startWildfireAheadLabels } from './wildfire-ahead-labels.js';
import { state } from '../state.js';
import { emit } from '../state-bus.js';

const ID = 'wildfire-ahead';
const NOW = new Date('2026-07-14T21:20:00Z');   // Tue 14:20 PDT
const FIXTURE: GeoJSON.Feature[] =
  JSON.parse(readFileSync('scripts/fixtures/wildfire_ahead.geojson', 'utf8')).features;
const changed = (over: Record<string, unknown>): GeoJSON.Feature =>
  ({ ...FIXTURE[0], properties: { ...FIXTURE[0].properties, ...over } });
const label = (over: Record<string, unknown>) => labelPoints([changed(over)], NOW)[0].properties!.label;

describe('near-term labels', () => {
  it('gives one point per alert, though one has two parts', () => {
    expect((FIXTURE[0].geometry as GeoJSON.MultiPolygon).coordinates).toHaveLength(2);
    const points = labelPoints(FIXTURE, NOW);
    expect(points.map(p => p.properties!.label)).toEqual([
      'Red Flag Warning, NWS Medford\nThu 11:00 PDT to Fri 20:00 PDT',
      'Red Flag Warning, NWS Reno\ntoday 12:00 PDT to today 21:00 PDT',
      'Fire Weather Watch, NWS Boise\nWed 13:00 PDT to Wed 22:00 PDT',
    ]);
    // In the larger, northern part of Medford's area, with the row's fields for the filters.
    const [lon, lat] = points[0].geometry.coordinates;
    expect(lat).toBeGreaterThan(42.02);
    expect(lon).toBeGreaterThan(-123.2);
    expect(lon).toBeLessThan(-119.8);
    expect(points[0].properties).toMatchObject(FIXTURE[0].properties!);
  });

  it('gives none for an alert without a shape', () => {
    expect(labelPoints([{ ...FIXTURE[0], geometry: null as unknown as GeoJSON.Geometry }], NOW)).toEqual([]);
  });

  it('leaves a missing office or time out', () => {
    expect(label({ office: null })).toBe('Red Flag Warning\nThu 11:00 PDT to Fri 20:00 PDT');
    expect(label({ ends_utc: null })).toBe('Red Flag Warning, NWS Medford\nStarts Thu 11:00 PDT');
    expect(label({ starts_utc: null })).toBe('Red Flag Warning, NWS Medford\nEnds Fri 20:00 PDT');
    expect(label({ office: null, starts_utc: null, ends_utc: null })).toBe('Red Flag Warning');
  });

  it('draws again when the rows land and when the layer is switched on', () => {
    const setData = vi.fn();
    const drawn = () => (setData.mock.lastCall![0] as GeoJSON.FeatureCollection).features.length;
    state.map = { getSource: (id: string) => id === 'wildfire-ahead-labels' ? { setData } : undefined } as unknown as typeof state.map;
    state.sourcesData[ID] = [];
    startWildfireAheadLabels();
    expect(drawn()).toBe(0);
    state.sourcesData[ID] = FIXTURE;
    emit('layer:data', { id: ID });
    expect(drawn()).toBe(3);
    state.sourcesData[ID] = FIXTURE.slice(1);
    emit('layer:visibility', { id: ID, visible: true });
    expect(drawn()).toBe(2);
    setData.mockClear();
    emit('layer:visibility', { id: ID, visible: false });
    emit('layer:data', { id: 'mines' });
    expect(setData).not.toHaveBeenCalled();
  });

  it('takes the labels down while a pull past 3 h is asked about, and draws them on accept', async () => {
    vi.useFakeTimers({ now: NOW });
    vi.resetModules();
    try {
      const { state: st } = await import('../state.js');
      const bus = await import('../state-bus.js');
      vi.doMock('../visibility.js', () => ({
        setLayerVisibility: (id: string, visible: boolean) => {
          st.layerVisibility[id] = visible;
          bus.emit('layer:visibility', { id, visible });
        },
      }));
      HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) { this.open = true; };
      HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) { this.open = false; };
      vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
      const labels = vi.fn();
      const drawn = () => (labels.mock.lastCall![0] as GeoJSON.FeatureCollection).features;
      st.map = { getSource: (id: string) => ({ setData: id === 'wildfire-ahead-labels' ? labels : vi.fn() }) } as unknown as typeof st.map;
      st.layerVisibility = { [ID]: false };
      st.sourcesData[ID] = FIXTURE;
      st.sourcesLoaded[ID] = true;
      st.liveFcMeta[ID] = { generated_utc: new Date(NOW.getTime() - 4 * 3_600_000).toISOString() };
      (await import('../live/wildfire-ahead-staleness.js')).initAheadStaleness();
      (await import('./wildfire-ahead-labels.js')).startWildfireAheadLabels();

      st.layerVisibility[ID] = true;
      bus.emit('layer:visibility', { id: ID, visible: true });
      await vi.advanceTimersByTimeAsync(0);
      expect(st.layerVisibility[ID]).toBe(true);
      expect(drawn()).toEqual([]);

      await vi.advanceTimersByTimeAsync(10_000);
      expect(st.layerVisibility[ID]).toBe(false);
      document.getElementById('aheadStaleReenable')!.click();
      expect(drawn()).toHaveLength(3);
    } finally {
      vi.doUnmock('../visibility.js');
      vi.unstubAllGlobals();
      vi.useRealTimers();
      vi.resetModules();
    }
  });

  it('says the day anew after midnight Pacific, and draws in a newly chosen language', async () => {
    vi.useFakeTimers({ now: new Date('2026-07-15T06:50:00Z') });   // Tue 23:50 PDT
    vi.resetModules();   // a module that has not started, so its timer is a fake one
    try {
      const own = await import('./wildfire-ahead-labels.js');
      const { state: st } = await import('../state.js');
      const bus = await import('../state-bus.js');
      const setData = vi.fn();
      const words = (i: number) => (setData.mock.lastCall![0] as GeoJSON.FeatureCollection).features[i].properties!.label;
      const reno = () => words(1), boise = () => words(2);
      st.map = { getSource: () => ({ setData }) } as unknown as typeof st.map;
      st.sourcesData[ID] = FIXTURE;
      own.startWildfireAheadLabels();
      expect(reno()).toContain('today 12:00 PDT');
      setData.mockClear();
      vi.advanceTimersByTime(5 * 60_000);
      expect(setData).not.toHaveBeenCalled();
      vi.advanceTimersByTime(6 * 60_000);
      expect(setData).toHaveBeenCalledTimes(1);
      expect(reno()).not.toContain('today');
      expect(boise()).toContain('today 13:00 PDT');
      const i18n = await import('../../src/i18n/index.js');
      await i18n.loadDictionary('de');
      i18n.setLocale('de');
      bus.emit('lang:changed', { locale: 'de' });
      expect(boise()).toContain('heute 13:00 PDT');
    } finally { vi.useRealTimers(); vi.resetModules(); }
  });
});
