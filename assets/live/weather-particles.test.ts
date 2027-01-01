// @vitest-environment jsdom
// The particle canvas carries the weather layer's opacity override, set before
// or after the canvas exists, and returns to full opacity when it clears.
// The arrows follow the newest forecast hour asked for, whatever order loads land in,
// and stop when that hour's field fails to load.
import { it, expect, vi, afterEach } from 'vitest';
import type { Map as MaplibreMap } from 'maplibre-gl';
import { state } from '../state.js';
import { setParticleOpacity, startWindParticles, stopWindParticles, updateWindField } from './weather-particles.js';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it('fades the particle canvas with the weather opacity override', async () => {
  const container = document.createElement('div');
  state.map = {
    getContainer: () => container,
    getCanvas: () => ({ clientWidth: 100, clientHeight: 100 }),
    getBounds: () => ({ getWest: () => 0, getEast: () => 1, getSouth: () => 0, getNorth: () => 1 }),
    on: () => {}, off: () => {},
  } as unknown as MaplibreMap;
  vi.stubGlobal('fetch', () => Promise.resolve({
    ok: true, json: () => Promise.resolve({ vars: { wind: { bbox: [0, 0, 1, 1], uv_min: -1, uv_max: 1 } } }),
  }));
  vi.stubGlobal('Image', class { crossOrigin = ''; src = ''; naturalWidth = 1; naturalHeight = 1; decode() { return Promise.resolve(); } });
  vi.stubGlobal('requestAnimationFrame', () => 0);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage() {}, scale() {}, getImageData: () => ({ data: new Uint8ClampedArray(4) }),
  } as unknown as CanvasRenderingContext2D);

  setParticleOpacity(0.4);                       // override restored before particles start
  await startWindParticles();
  const canvas = container.querySelector<HTMLCanvasElement>('canvas')!;
  expect(canvas.style.opacity).toBe('0.4');
  setParticleOpacity(1);                         // override cleared
  expect(canvas.style.opacity).toBe('1');
  stopWindParticles();
});

it('keeps the wind of the newest forecast hour when an older load lands last', async () => {
  const container = document.createElement('div');
  const bounds = { getWest: () => 0, getEast: () => 1, getSouth: () => 0, getNorth: () => 1 };
  state.map = {
    getContainer: () => container,
    getCanvas: () => ({ clientWidth: 100, clientHeight: 100 }),
    getBounds: () => bounds, getZoom: () => 5,
    project: ([lon, lat]: [number, number]) => ({ x: lon * 100, y: (1 - lat) * 100 }),
    on: () => {}, off: () => {},
  } as unknown as MaplibreMap;
  vi.stubGlobal('fetch', () => Promise.resolve({
    ok: true, json: () => Promise.resolve({ vars: { wind: { bbox: [0, 0, 1, 1], uv_min: -1, uv_max: 1 } } }),
  }));
  const land = new Map<string, () => void>();     // one hand-settled decode per hour
  class HeldImage {
    crossOrigin = ''; src = ''; naturalWidth = 1; naturalHeight = 1;
    decode() { return new Promise<void>(r => land.set(this.src.includes('_3h') ? '3h' : 'base', r)); }
  }
  vi.stubGlobal('Image', HeldImage);
  let frame: FrameRequestCallback | undefined;
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { frame = cb; return 1; });
  vi.stubGlobal('cancelAnimationFrame', () => {});
  const steps: number[] = [];                     // eastward pixels of each drawn segment
  vi.stubGlobal('Path2D', class {
    x = 0;
    moveTo(x: number) { this.x = x; }
    lineTo(x: number) { steps.push(x - this.x); }
  });
  let drawn = '';
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage(img: HeldImage) { drawn = img.src; },
    getImageData: () => ({ data: new Uint8ClampedArray(drawn.includes('_3h') ? [255, 128, 0, 255] : [0, 128, 0, 255]) }),
    scale() {}, fillRect() {}, stroke() {}, clearRect() {},
  } as unknown as CanvasRenderingContext2D);

  const base = startWindParticles('', 'v');
  const later = updateWindField('_3h', 'v');
  await vi.waitFor(() => expect(land.size).toBe(2));
  land.get('3h')!();
  await later;
  land.get('base')!();
  await base;
  frame!(16);
  stopWindParticles();
  expect(steps.length).toBeGreaterThan(0);
  expect(steps.every(dx => dx > 0)).toBe(true);   // the 3 h field blows east, the base one west
});

it('stops the arrows when the next field fails to load, unless a newer load replaced it', async () => {
  const container = document.createElement('div');
  state.map = {
    getContainer: () => container,
    getCanvas: () => ({ clientWidth: 100, clientHeight: 100 }),
    getBounds: () => ({ getWest: () => 0, getEast: () => 1, getSouth: () => 0, getNorth: () => 1 }),
    on: () => {}, off: () => {},
  } as unknown as MaplibreMap;
  vi.stubGlobal('fetch', () => Promise.resolve({
    ok: true, json: () => Promise.resolve({ vars: { wind: { bbox: [0, 0, 1, 1], uv_min: -1, uv_max: 1 } } }),
  }));
  vi.stubGlobal('Image', class {
    crossOrigin = ''; src = ''; naturalWidth = 1; naturalHeight = 1;
    calls = 0;
    decode() { return this.src.includes('_bad') || (this.src.includes('_flaky') && ++this.calls === 1) ? Promise.reject(new Error('no image')) : Promise.resolve(); }
  });
  vi.stubGlobal('requestAnimationFrame', () => 1);
  vi.stubGlobal('cancelAnimationFrame', () => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage() {}, scale() {}, getImageData: () => ({ data: new Uint8ClampedArray(4) }),
  } as unknown as CanvasRenderingContext2D);

  await startWindParticles('', 'v');
  const replaced = updateWindField('_bad', 'v');
  const newer = updateWindField('_3h', 'v');
  expect.soft(await replaced).toBe(true);
  await newer;
  expect.soft(container.querySelector('canvas')).not.toBeNull();

  expect.soft(await updateWindField('_flaky', 'v')).toBe(true); // the second decode() succeeds
  expect.soft(container.querySelector('canvas')).not.toBeNull();

  expect.soft(await updateWindField('_bad', 'v')).toBe(false);
  expect.soft(container.querySelector('canvas')).toBeNull();
  stopWindParticles();
});
