// @vitest-environment jsdom
// A return to the tab refetches the weather meta, and that refetch leaves a
// scrubbed timebar where the user put it. A switch-off while the particle
// chunk loads keeps the particles from starting. While the wind feed is down,
// a view with particles stays on the base step. A look at a failed variable
// leaves the bar following the current hour. A picture or wind field that fails
// to load shows blank, is named as down on the chip and is tried again. With
// no pull time on record, the chip still names the variables that are down.
import { describe, it, expect, vi } from 'vitest';
import type { Map as MaplibreMap } from 'maplibre-gl';
import { state } from '../state.js';
import { initWeatherLive } from './weather-live.js';

const HOUR = 3_600_000;
const NOW = Date.parse('2026-10-10T12:00:00Z');

describe('weather refresh on return to the tab', () => {
  it('refetches but keeps a scrubbed step', async () => {
    vi.useFakeTimers({ now: NOW });
    document.body.innerHTML = `<div><div id="weatherTimebar">
      <button id="weatherPlayBtn"></button><span class="weather-timebar-label"></span>
      <input type="range"><div class="weather-timebar-ticks"></div></div></div>`;
    const range = document.querySelector<HTMLInputElement>('#weatherTimebar input')!;
    const steps = [-2, -1, 0, 1, 2, 3].map(h => ({
      step: h, valid_utc: new Date(NOW + h * HOUR).toISOString(), suffix: h === 0 ? '' : `_${h}`,
    }));
    const metaFetches = vi.fn();
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (!String(url).includes('meta.json')) return new Response('', { status: 404 });
      metaFetches();
      return new Response(JSON.stringify({ generated_utc: new Date(NOW).toISOString(), steps }));
    }));
    vi.stubGlobal('Image', class { crossOrigin = ''; src = ''; decode() { return Promise.resolve(); } });
    state.map = {
      getLayer: () => ({}),
      getSource: () => ({ updateImage: () => {} }),
      setPaintProperty: () => {},
      once: () => {},
    } as unknown as MaplibreMap;
    state.weatherVar = 'temp';
    state.layerVisibility = { 'weather-live': true };

    initWeatherLive();
    await vi.advanceTimersByTimeAsync(0);
    expect(metaFetches).toHaveBeenCalled();
    expect(range.value).toBe('2');                // parked on the step nearest now

    range.value = '5';
    range.dispatchEvent(new Event('input'));      // the user scrubs ahead
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    const before = metaFetches.mock.calls.length;

    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(0);
    expect(metaFetches.mock.calls.length).toBeGreaterThan(before); // refetched on return
    expect(range.value).toBe('5');                // scrub kept
    vi.useRealTimers();
  });
});

describe('wind particles and a switch-off during the chunk import', () => {
  it('does not start particles once the layer is off', async () => {
    vi.useFakeTimers({ now: NOW });
    const start = vi.fn(async () => {});
    vi.doMock('./weather-particles.js', () => ({
      startWindParticles: start, stopWindParticles: vi.fn(), updateWindField: vi.fn(async () => {}), setParticleOpacity: vi.fn(),
    }));
    vi.resetModules();
    const { state: s } = await import('../state.js');
    const bus = await import('../state-bus.js');
    const { initWeatherLive: init } = await import('./weather-live.js');
    document.body.innerHTML = `<div><div id="weatherTimebar"><button id="weatherPlayBtn"></button><span class="weather-timebar-label"></span>
      <input type="range"><div class="weather-timebar-ticks"></div></div></div>`;
    const steps = [0, 1].map(h => ({ step: h, valid_utc: new Date(NOW + h * HOUR).toISOString(), suffix: h === 0 ? '' : `_${h}` }));
    let landMeta!: (m: unknown) => void;
    const meta = new Promise(r => { landMeta = r; });
    vi.stubGlobal('fetch', vi.fn(async (url: string) => String(url).includes('meta.json')
      ? { ok: true, json: () => meta } : new Response('', { status: 404 })));
    vi.stubGlobal('Image', class { crossOrigin = ''; src = ''; decode() { return Promise.resolve(); } });
    s.map = { getLayer: () => ({}), getSource: () => ({ updateImage: () => {} }), setPaintProperty: () => {}, once: () => {} } as unknown as MaplibreMap;
    s.weatherVar = 'wind';
    s.layerVisibility = { 'weather-live': true };
    init();
    await vi.advanceTimersByTimeAsync(0);
    landMeta({ generated_utc: new Date(NOW).toISOString(), steps, vars: { wind: { bbox: [-130, 20, -60, 55] } } });
    queueMicrotask(() => {                     // switched off while the particle chunk loads
      s.layerVisibility['weather-live'] = false;
      bus.emit('layer:visibility', { id: 'weather-live', visible: false });
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(start).not.toHaveBeenCalled();
    vi.doUnmock('./weather-particles.js');
    vi.useRealTimers();
  });
});

describe('a failed wind bake', () => {
  // Opens the layer on `weatherVar` with wind down and three steps, the base one an hour behind now.
  async function open(weatherVar: string) {
    vi.useFakeTimers({ now: NOW });
    const start = vi.fn(async (_suffix: string, _bake: string) => {});
    vi.doMock('./weather-particles.js', () => ({
      startWindParticles: start, stopWindParticles: vi.fn(), updateWindField: vi.fn(async () => {}), setParticleOpacity: vi.fn(),
    }));
    vi.resetModules();
    const { state: s } = await import('../state.js');
    const { initWeatherLive: init } = await import('./weather-live.js');
    document.body.innerHTML = `<div><div id="weatherTimebar"><button id="weatherPlayBtn"></button><span class="weather-timebar-label"></span>
      <input type="range"><div class="weather-timebar-ticks"></div></div></div>`;
    const steps = ['', '_1h', '_2h'].map((suffix, i) => ({ step: i, valid_utc: new Date(NOW + (i - 1) * HOUR).toISOString(), suffix }));
    const meta = { generated_utc: new Date(NOW).toISOString(), steps, feed_status: { temp: 'ok', wind: 'failed' } };
    vi.stubGlobal('fetch', vi.fn(async (url: string) => String(url).includes('meta.json')
      ? new Response(JSON.stringify(meta)) : new Response('', { status: 404 })));
    vi.stubGlobal('Image', class { crossOrigin = ''; src = ''; decode() { return Promise.resolve(); } });
    s.map = { getLayer: () => ({}), getSource: () => ({ updateImage: () => {} }), setPaintProperty: () => {}, once: () => {} } as unknown as MaplibreMap;
    s.weatherVar = weatherVar;
    s.layerVisibility = { 'weather-live': true };
    init();
    await vi.advanceTimersByTimeAsync(0);
    vi.doUnmock('./weather-particles.js');
    vi.useRealTimers();
    return { start, bar: document.getElementById('weatherTimebar')! };
  }

  it('keeps Temp & Wind on the base step, without the slider', async () => {
    const { start, bar } = await open('tempwind');
    expect.soft(start.mock.calls.map(c => c[0])).toEqual(['']);
    expect.soft(bar.style.display).toBe('none');
  });
  it('leaves Temperature its slider and the current hour', async () => {
    const { start, bar } = await open('temp');
    expect(start).not.toHaveBeenCalled();
    expect(bar.style.display).toBe('');
    expect(bar.querySelector('input')!.value).toBe('1');
  });
});

describe('a first bake that made nothing', () => {
  it('names the variables that are down, in the stale colour, though there is no pull time', async () => {
    vi.useFakeTimers({ now: NOW });
    vi.resetModules();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { state: s } = await import('../state.js');
    const { initWeatherLive: init, weatherFreshness } = await import('./weather-live.js');
    document.body.innerHTML = '<span class="legend-age" id="weatherAge"></span>';
    const meta = { feed_status: { temp: 'failed', wind: 'failed' } };
    vi.stubGlobal('fetch', vi.fn(async (url: string) => String(url).includes('meta.json')
      ? new Response(JSON.stringify(meta)) : new Response('', { status: 404 })));
    vi.stubGlobal('Image', class { crossOrigin = ''; src = ''; decode() { return Promise.resolve(); } });
    s.map = { getLayer: () => ({}), getSource: () => ({ updateImage: () => {} }), setPaintProperty: () => {}, once: () => {} } as unknown as MaplibreMap;
    s.weatherVar = 'temp';
    s.layerVisibility = { 'weather-live': true };
    expect(weatherFreshness().held).toBe(false);
    init();
    await vi.advanceTimersByTimeAsync(0);
    // Catches the diagnostics panel calling a loaded bake without a time "not loaded".
    expect(weatherFreshness()).toMatchObject({ held: true, ageMs: null });
    const chip = document.getElementById('weatherAge')!;
    expect.soft(chip.textContent).toMatch(/^Temperature down, Wind\b.* down$/);
    expect.soft(chip.className).toContain('legend-age--stale');
    vi.restoreAllMocks();
    vi.useRealTimers();
  });
});

describe('a look at a failed variable', () => {
  it('shows its base step and leaves the bar following the current hour', async () => {
    vi.useFakeTimers({ now: NOW });
    vi.resetModules();
    const { state: s } = await import('../state.js');
    const { initWeatherLive: init, setWeatherVar } = await import('./weather-live.js');
    document.body.innerHTML = `<div><div id="weatherTimebar"><button id="weatherPlayBtn"></button><span class="weather-timebar-label"></span>
      <input type="range"><div class="weather-timebar-ticks"></div></div></div>`;
    const range = document.querySelector<HTMLInputElement>('#weatherTimebar input')!;
    // The base step is five hours behind now.
    const steps = [0, 1, 2, 3, 4, 5, 6, 7].map(i => ({
      step: i, valid_utc: new Date(NOW + (i - 5) * HOUR).toISOString(), suffix: i === 0 ? '' : `_${i}`,
    }));
    const meta = { generated_utc: new Date(NOW).toISOString(), steps, feed_status: { temp: 'ok', rh: 'failed' } };
    vi.stubGlobal('fetch', vi.fn(async (url: string) => String(url).includes('meta.json')
      ? new Response(JSON.stringify(meta)) : new Response('', { status: 404 })));
    vi.stubGlobal('Image', class { crossOrigin = ''; src = ''; decode() { return Promise.resolve(); } });
    const painted: string[] = [];
    s.map = {
      getLayer: () => ({}),
      getSource: () => ({ updateImage: ({ url }: { url: string }) => painted.push(url) }),
      setPaintProperty: () => {},
      once: () => {},
    } as unknown as MaplibreMap;
    s.weatherVar = 'temp';
    s.layerVisibility = { 'weather-live': true };
    init();
    await vi.advanceTimersByTimeAsync(0);
    expect(range.value).toBe('5');

    setWeatherVar('rh');
    await vi.advanceTimersByTimeAsync(0);
    expect(painted.at(-1)).toContain('/rh.webp');

    setWeatherVar('temp');
    await vi.advanceTimersByTimeAsync(0);
    expect.soft(range.value).toBe('5');
    expect.soft(painted.at(-1)).toContain('/temp_5.webp');

    vi.setSystemTime(NOW + HOUR);
    await vi.advanceTimersByTimeAsync(60_000);
    expect.soft(range.value).toBe('6');
    vi.useRealTimers();
  });
});

describe('a forecast hour that fails to load', () => {
  const failing = new Set<string>(); // address parts whose decode() rejects
  const failingOnce = new Set<string>(); // address parts whose first decode() rejects
  const held = new Set<string>();    // address parts whose decode() never settles

  // Opens the layer on `weatherVar` with hourly steps from now.
  async function open(weatherVar: string) {
    failing.clear();
    failingOnce.clear();
    held.clear();
    vi.useFakeTimers({ now: NOW });
    vi.resetModules();
    const { state: s } = await import('../state.js');
    const { initWeatherLive: init, setWeatherVar } = await import('./weather-live.js');
    const { getDiagLog } = await import('../diag-log.js');
    document.body.innerHTML = `<div><div id="weatherTimebar"><button id="weatherPlayBtn"></button><span class="weather-timebar-label"></span>
      <input type="range"><div class="weather-timebar-ticks"></div></div><span class="legend-age" id="weatherAge"></span></div>`;
    const steps = [0, 1, 2].map(h => ({ step: h, valid_utc: new Date(NOW + h * HOUR).toISOString(), suffix: h === 0 ? '' : `_${h}` }));
    const meta = { generated_utc: new Date(NOW).toISOString(), steps, vars: { wind: { bbox: [0, 0, 1, 1], uv_min: -1, uv_max: 1 } } };
    vi.stubGlobal('fetch', vi.fn(async (url: string) => String(url).includes('meta.json')
      ? new Response(JSON.stringify(meta)) : new Response('', { status: 404 })));
    vi.stubGlobal('Image', class {
      crossOrigin = ''; src = ''; naturalWidth = 1; naturalHeight = 1;
      calls = 0;
      decode() {
        this.calls++;
        if ([...held].some(p => this.src.includes(p))) return new Promise<void>(() => {});
        const bad = [...failing, ...(this.calls === 1 ? failingOnce : [])];
        return bad.some(p => this.src.includes(p)) ? Promise.reject(new Error('no image')) : Promise.resolve();
      }
    });
    const painted: string[] = [];
    const container = document.createElement('div');
    s.map = {
      getLayer: () => ({}),
      getSource: () => ({ updateImage: ({ url }: { url: string }) => painted.push(url) }),
      setPaintProperty: () => {},
      once: () => {},
      getContainer: () => container,
      getCanvas: () => ({ clientWidth: 100, clientHeight: 100 }),
      getBounds: () => ({ getWest: () => 0, getEast: () => 1, getSouth: () => 0, getNorth: () => 1 }),
      on: () => {}, off: () => {},
    } as unknown as MaplibreMap;
    s.weatherVar = weatherVar;
    s.layerVisibility = { 'weather-live': true };

    const pass = async (ms = 0) => {
      await vi.advanceTimersByTimeAsync(ms);
      await vi.dynamicImportSettled();
      await vi.advanceTimersByTimeAsync(0);
    };
    const range = document.querySelector<HTMLInputElement>('#weatherTimebar input')!;
    const scrub = async (i: number) => {
      range.value = String(i);
      range.dispatchEvent(new Event('input'));
      await pass();
    };
    const chip = document.getElementById('weatherAge')!;
    const entries = () => getDiagLog().filter(e => e.detail.startsWith('weather-live'));
    const boot = async () => { init(); await pass(); };
    return { boot, setWeatherVar, pass, scrub, range, chip, painted, container, entries };
  }

  it('shows no picture and says the variable is down', async () => {
    const { boot, setWeatherVar, pass, scrub, chip, painted, entries } = await open('temp');
    await boot();
    failing.add('temp_1').add('temp_2');
    await scrub(1);
    await scrub(2);
    expect.soft(painted.at(-1)).toMatch(/^data:image\/gif/);
    expect.soft(chip.textContent).toContain('Temperature down');
    expect.soft(chip.className).toContain('legend-age--aging');

    await pass(60_000);
    expect.soft(entries()).toHaveLength(1);

    held.add('/rh');
    setWeatherVar('rh');
    await pass();
    expect.soft(chip.textContent).not.toContain('down');
    vi.useRealTimers();
  });

  it('shows a picture whose first decode fails and whose second succeeds', async () => {
    const { boot, scrub, chip, painted, entries } = await open('temp');
    await boot();
    failingOnce.add('temp_2');
    await scrub(2);
    expect.soft(painted.at(-1)).toContain('/temp_2.webp');
    expect.soft(chip.textContent).not.toContain('down');
    expect.soft(entries()).toHaveLength(0);
    vi.useRealTimers();
  });

  it('loads the picture again a minute later', async () => {
    const { boot, pass, scrub, range, chip, painted } = await open('temp');
    await boot();
    failing.add('temp_2');
    await scrub(2);
    expect.soft(painted.at(-1)).toMatch(/^data:image\/gif/);

    failing.clear();
    await pass(60_000);
    expect.soft(painted.at(-1)).toContain('/temp_2.webp');
    expect.soft(chip.textContent).not.toContain('down');
    expect.soft(range.value).toBe('2');
    vi.useRealTimers();
  });

  it('shows no arrows, says wind is down and tries the field again', async () => {
    const { boot, pass, scrub, chip, container, entries } = await open('windstream');
    vi.stubGlobal('requestAnimationFrame', () => 0);
    vi.stubGlobal('cancelAnimationFrame', () => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage() {}, scale() {}, getImageData: () => ({ data: new Uint8ClampedArray(4) }),
    } as unknown as CanvasRenderingContext2D);
    await boot();
    expect(container.querySelector('canvas')).not.toBeNull();

    failing.add('wind_uv_2');
    await scrub(2);
    expect.soft(container.querySelector('canvas')).toBeNull();
    expect.soft(chip.textContent).toContain('Wind down');
    expect.soft(chip.className).toContain('legend-age--aging');

    await pass(60_000);
    await pass(60_000);
    expect.soft(entries()).toHaveLength(1);

    failing.clear();
    await pass(60_000);
    expect.soft(container.querySelector('canvas')).not.toBeNull();
    expect.soft(chip.textContent).not.toContain('down');
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });
});
