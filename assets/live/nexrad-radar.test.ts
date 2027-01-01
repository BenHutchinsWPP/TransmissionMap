// @vitest-environment jsdom
// The radar frame poll: switching the layer on fetches the current frame at
// once, the poll is skipped while the layer is off, and setTiles fires only
// when the frame changes, never back to an older scan. The legend chip shows
// the scan's age, also while the index gives no answer.
import { afterEach, describe, it, expect, vi } from 'vitest';
import type { Map as MaplibreMap } from 'maplibre-gl';
import { state } from '../state.js';
import { emit } from '../state-bus.js';
import { startNexradRadar } from './nexrad-radar.js';

describe('NEXRAD radar frame poll', () => {
  it('fetches on switch-on, polls only while on, swaps tiles on a new frame', async () => {
    vi.useFakeTimers();
    let frame = 'ridge::USCOMP-N0Q-202610101200';
    const tms = vi.fn(async () => new Response(JSON.stringify({
      services: [{ id: 'ridge_uscomp_n0q', layername: frame }],
    })));
    vi.stubGlobal('fetch', tms);
    let vis = 'none';
    const setTiles = vi.fn();
    state.map = {
      getLayer: () => ({}),
      getLayoutProperty: () => vis,
      getSource: (id: string) => (id === 'nexrad-radar' ? { setTiles } : undefined),
    } as unknown as MaplibreMap;
    state.layerVisibility = {};

    startNexradRadar();
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(tms).not.toHaveBeenCalled();           // off: no polling

    vis = 'visible';
    state.layerVisibility = { 'nexrad-radar': true };
    emit('layer:visibility', { id: 'nexrad-radar', visible: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(tms).toHaveBeenCalledTimes(1);         // switch-on: at once
    expect(setTiles).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(tms).toHaveBeenCalledTimes(2);
    expect(setTiles).toHaveBeenCalledTimes(1);    // same frame: no swap

    frame = 'ridge::USCOMP-N0Q-202610101205';
    await vi.advanceTimersByTimeAsync(60_000);
    expect(setTiles).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });
});

describe('NEXRAD radar overlapping fetches', () => {
  it('keeps the newer frame when an older answer lands last', async () => {
    vi.useFakeTimers();
    vi.resetModules();
    const { state: s } = await import('../state.js');
    const bus = await import('../state-bus.js');
    const { startNexradRadar: start } = await import('./nexrad-radar.js');
    const resp = (frame: string) => new Response(JSON.stringify({ services: [{ id: 'ridge_uscomp_n0q', layername: frame }] }));
    const answers: ((r: Response) => void)[] = [];
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(r => answers.push(r))));
    const setTiles = vi.fn();
    s.map = { getLayer: () => ({}), getLayoutProperty: () => 'visible',
      getSource: (id: string) => (id === 'nexrad-radar' ? { setTiles } : undefined) } as unknown as MaplibreMap;
    s.layerVisibility = { 'nexrad-radar': true };

    start();                                                         // boot fetch
    bus.emit('layer:visibility', { id: 'nexrad-radar', visible: true });  // switch-on fetch
    await vi.advanceTimersByTimeAsync(0);
    answers[1](resp('ridge::USCOMP-N0Q-202610101205'));
    await vi.advanceTimersByTimeAsync(0);
    answers[0](resp('ridge::USCOMP-N0Q-202610101200'));
    await vi.advanceTimersByTimeAsync(0);
    expect(setTiles.mock.calls.map(c => c[0][0])).toEqual([expect.stringContaining('202610101205')]);
    vi.useRealTimers();
  });
});

describe('NEXRAD radar scan age', () => {
  const ok = (services: unknown[]) => new Response(JSON.stringify({ services }));
  const scan = (frame: string) => ok([{ id: 'ridge_uscomp_n0q', layername: `ridge::USCOMP-N0Q-${frame}` }]);
  const noAnswer = () => new Response('', { status: 503 });
  const chip = () => document.getElementById('radarAge')!;

  // A fresh module graph with the radar on, at 12:07 UTC on 10 October 2026.
  async function startWith(first: () => Response) {
    vi.useFakeTimers();
    vi.setSystemTime(Date.UTC(2026, 9, 10, 12, 7));
    vi.resetModules();
    document.body.innerHTML = '<span class="legend-age" id="radarAge"></span>';
    const { state: s } = await import('../state.js');
    const { getDiagLog } = await import('../diag-log.js');
    const { startNexradRadar: start } = await import('./nexrad-radar.js');
    const feed = { answer: first };
    vi.stubGlobal('fetch', vi.fn(async () => feed.answer()));
    s.map = { getLayer: () => ({}), getLayoutProperty: () => 'visible',
      getSource: (id: string) => (id === 'nexrad-radar' ? { setTiles: vi.fn() } : undefined) } as unknown as MaplibreMap;
    s.layerVisibility = { 'nexrad-radar': true };
    start();
    await vi.advanceTimersByTimeAsync(0);
    return { feed, entries: () => getDiagLog().filter(e => e.detail.includes('nexrad-radar')) };
  }

  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); document.body.innerHTML = ''; });

  it('ages the last scan while the index gives no answer, and logs the run of failures once', async () => {
    const { feed, entries } = await startWith(() => scan('202610101200'));
    expect(chip().textContent).toBe('7m old');
    expect(chip().className).toContain('legend-age--fresh');
    expect(entries()).toHaveLength(0);

    feed.answer = noAnswer;
    await vi.advanceTimersByTimeAsync(54 * 60_000);
    expect(chip().textContent).toBe('1h old');
    expect(chip().className).toContain('legend-age--stale');
    expect(entries()).toHaveLength(1);

    feed.answer = () => scan('202610101300');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(chip().className).toContain('legend-age--fresh');
    feed.answer = noAnswer;
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(entries()).toHaveLength(2);            // a new run of failures
  });

  it('logs an answer without the US composite once', async () => {
    const { entries } = await startWith(() => ok([{ id: 'other', layername: 'x' }]));
    await vi.advanceTimersByTimeAsync(3 * 60_000);
    expect(entries()).toHaveLength(1);
  });

  it('says the radar is down until a first scan is known', async () => {
    const { feed } = await startWith(noAnswer);
    expect(chip().textContent).toBe('Radar Intensity down');
    expect(chip().className).toContain('legend-age--aging');

    feed.answer = () => scan('202610101200');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(chip().textContent).toBe('8m old');
    expect(chip().textContent).not.toContain('down');
  });
});
