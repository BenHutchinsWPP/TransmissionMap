// @vitest-environment jsdom
// The WebGL help card's Reload Page button works through a listener: the
// production policy's script-src runs no inline handler.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { initMap } from './map.js';

vi.mock('maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url', () => ({ default: 'worker.js' }));
vi.mock('maplibre-gl', () => ({
  setWorkerUrl: () => {},
  addProtocol: () => {},
  Map: class { constructor() { throw new Error('no WebGL2'); } },
}));

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('the WebGL help card', () => {
  it('reloads the page from its button, with no inline handler', () => {
    const reload = vi.fn();
    vi.stubGlobal('location', { hash: '', reload });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    document.body.innerHTML = '<div id="map"></div>';

    initMap();

    const card = document.querySelector('.webgl-error')!;
    expect(card.querySelector('[onclick]')).toBeNull();
    card.querySelector('button')!.click();
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
