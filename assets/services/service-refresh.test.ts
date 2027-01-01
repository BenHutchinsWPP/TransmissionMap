// @vitest-environment jsdom
// Live library services reload when their refreshMinutes have passed, and only
// while switched on in a visible tab; static ones never do.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('./service-render.js', () => ({
  serviceLibraryEntry: (s: { id: string }) => ({ refreshMinutes: { tiles: 10, points: 60 }[s.id] }),
}));
const reloadService = vi.hoisted(() => vi.fn());
vi.mock('./service-load.js', () => ({ reloadService }));

import { state } from '../state.js';
import { initServiceRefresh } from './service-refresh.js';
import type { LinkedService } from './service-spec.js';

const MIN = 60_000;
const svc = (id: string, kind: LinkedService['kind']) => ({ id, kind, url: 'https://a.gov/x', host: 'a.gov', visible: true }) as LinkedService;
const setTiles = vi.fn();
const show = (v: string) => {
  Object.defineProperty(document, 'visibilityState', { value: v, configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
};

describe('initServiceRefresh', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); state.services = []; state.map = null; });

  it('reloads each live service on its own schedule', () => {
    state.map = { getSource: (id: string) => ({ type: id === 'svc-points' ? 'geojson' : 'raster', setTiles }) } as unknown as typeof state.map;
    state.services = [svc('tiles', 'xyz'), svc('points', 'arcgis-feature'), svc('static', 'xyz')];
    initServiceRefresh();
    vi.advanceTimersByTime(10 * MIN);
    expect(setTiles).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1 * MIN);
    expect(setTiles).toHaveBeenCalledTimes(1);
    expect(reloadService).not.toHaveBeenCalled();
    vi.advanceTimersByTime(50 * MIN);
    expect(setTiles).toHaveBeenCalledTimes(6);
    expect(reloadService.mock.calls).toEqual([['points']]);

    state.services = [{ ...svc('tiles', 'xyz'), visible: false }];
    vi.advanceTimersByTime(30 * MIN);
    expect(setTiles).toHaveBeenCalledTimes(6);

    state.services = [svc('tiles', 'xyz')];
    show('hidden');
    vi.advanceTimersByTime(30 * MIN);
    expect(setTiles).toHaveBeenCalledTimes(6);
    show('visible');
    expect(setTiles).toHaveBeenCalledTimes(7);
  });
});
