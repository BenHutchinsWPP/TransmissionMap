// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { state as StateSingleton } from '../state.js';
import type { emit as BusEmit } from '../state-bus.js';

// The gate reaches visibility.js -> url-state.js -> url-state-codec.js, which
// reads LEGEND_FILTERS at module load; mock both ends so the chain stays out.
// The double keeps setLayerVisibility()'s contract: state, panel checkbox, then
// 'layer:visibility' on the bus, all before it returns. The holder carries the
// state and bus of the module graph under test, filled by makeMap().
const graph = vi.hoisted(() => ({} as { state: typeof StateSingleton; emit: typeof BusEmit }));
vi.mock('../visibility.js', () => ({
  setLayerVisibility: vi.fn((id: string, visible: boolean) => {
    graph.state.layerVisibility[id] = visible;
    const cb = document.querySelector<HTMLInputElement>(`input[type=checkbox][data-layer-id="${id}"]`);
    if (cb) cb.checked = visible;
    graph.emit('layer:visibility', { id, visible });
  }),
}));

// jsdom's HTMLDialogElement has no showModal/close.
if (!HTMLDialogElement.prototype.showModal) {
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) { this.open = true; };
}
if (!HTMLDialogElement.prototype.close) {
  HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) { this.open = false; };
}

const REFRESH_MS = 15 * 60_000;

type Target = { source: string; sourceLayer: string; id: string };

// A map double holding a real per-feature state bag, merged by setFeatureState
// and cleared key by key by removeFeatureState, as MapLibre does. `on` keeps the
// handlers so a test can fire them.
// vi.resetModules() gives odin-outages.js its OWN copy of state.js's module
// singleton, distinct from anything imported statically at file scope here —
// so `state` and the bus must be re-imported dynamically, in the same reset
// module graph, after each reset.
async function makeMap() {
  const { state } = await import('../state.js');
  graph.state = state;
  graph.emit = (await import('../state-bus.js')).emit;
  state.layerVisibility = { 'odin-outages': true };
  const bags = new Map<string, Record<string, unknown>>();
  const handlers = new Map<string, (e: unknown) => void>();
  const map = {
    on: vi.fn((type: string, fn: (e: unknown) => void) => { handlers.set(type, fn); }),
    once: vi.fn((type: string, fn: (e: unknown) => void) => { handlers.set(type, fn); }),
    getSource: vi.fn((): object | undefined => ({})),
    setFeatureState: vi.fn((t: Target, s: Record<string, unknown>) => {
      bags.set(t.id, { ...bags.get(t.id), ...s });
    }),
    removeFeatureState: vi.fn((t: Target, key?: string) => {
      const bag = bags.get(t.id);
      if (!bag) return;
      if (key === undefined) bags.delete(t.id); else delete bag[key];
    }),
  };
  state.map = map as unknown as typeof StateSingleton.map;
  return {
    map,
    state,
    painted: () => bags.get('06037')?.odin_out,
    // MapLibre rebuilds the style without its feature-state, then settles.
    restoreContext: () => {
      bags.clear();
      handlers.get('webglcontextrestored')?.({});
      handlers.get('idle')?.({});
    },
    loadTiles: () => handlers.get('sourcedata')!({ sourceId: 'county_boundaries', isSourceLoaded: true }),
  };
}

async function setupMap() {
  document.body.innerHTML = '<span id="odinAge"></span>';
  return (await makeMap()).map;
}

async function setupWithDialog() {
  document.body.innerHTML =
    '<input type="checkbox" data-layer-id="odin-outages" checked>' +
    '<span id="odinAge"></span>';
  return makeMap();
}

// Each init listens on the document and window, which outlive a module reset.
let removeListeners: Array<() => void> = [];

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-07-16T12:00:00Z'));
  removeListeners = [document, window].map((target: EventTarget) => {
    const spy = vi.spyOn(target, 'addEventListener');
    return () => {
      for (const [type, fn, opts] of spy.mock.calls) target.removeEventListener(type, fn, opts);
    };
  });
});

afterEach(() => {
  removeListeners.forEach((remove) => remove());
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('odin-outages', () => {
  it('paints fresh data via setFeatureState and marks the age chip fresh', async () => {
    const map = await setupMap();
    const now = new Date().toISOString();
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({ generated_utc: now, counties: { '06037': [1200, 3] } }),
    })));

    const mod = await import('./odin-outages.js');
    mod.initOdinOutages();
    await vi.advanceTimersByTimeAsync(0);

    expect(map.setFeatureState).toHaveBeenCalledWith(
      { source: 'county_boundaries', sourceLayer: 'county_boundaries', id: '06037' },
      { odin_out: 1200, odin_n: 3, odin_utils: null },
    );
    const el = document.getElementById('odinAge')!;
    expect(el.textContent).not.toBe('');
    expect(el.className).toContain('fresh');
  });

  it('does not paint a stale snapshot on the success path', async () => {
    const map = await setupMap();
    const old = new Date(Date.now() - 7 * 60 * 60_000).toISOString();
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({ generated_utc: old, counties: { '06037': [1200, 3] } }),
    })));

    const mod = await import('./odin-outages.js');
    mod.initOdinOutages();
    await vi.advanceTimersByTimeAsync(0);

    expect(map.setFeatureState).not.toHaveBeenCalled();
  });

  it('unpaints a previously-fresh snapshot once a later success response arrives stale', async () => {
    const map = await setupMap();
    const fresh = new Date().toISOString();
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ generated_utc: fresh, counties: { '06037': [1200, 3] } }),
    }));
    vi.stubGlobal('fetch', fetchMock);

    const mod = await import('./odin-outages.js');
    mod.initOdinOutages();
    await vi.advanceTimersByTimeAsync(0);
    expect(map.setFeatureState).toHaveBeenCalledTimes(1);

    // Advance the clock so the SAME generated_utc is now stale, and the next
    // poll's response also reports that (unchanged) stale timestamp.
    vi.setSystemTime(new Date(Date.now() + 7 * 60 * 60_000));

    await vi.advanceTimersByTimeAsync(REFRESH_MS);

    expect(map.removeFeatureState).toHaveBeenCalledWith(
      { source: 'county_boundaries', sourceLayer: 'county_boundaries', id: '06037' },
      'odin_out',
    );
  });

  it('catch-path unpaints when the last snapshot has gone stale and the refetch fails', async () => {
    const map = await setupMap();
    const fresh = new Date().toISOString();
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ generated_utc: fresh, counties: { '06037': [1200, 3] } }),
    }));
    vi.stubGlobal('fetch', fetchMock);

    const mod = await import('./odin-outages.js');
    mod.initOdinOutages();
    await vi.advanceTimersByTimeAsync(0);
    expect(map.setFeatureState).toHaveBeenCalledTimes(1);

    vi.setSystemTime(new Date(Date.now() + 7 * 60 * 60_000));
    fetchMock.mockImplementation(async () => { throw new Error('network down'); });

    await vi.advanceTimersByTimeAsync(REFRESH_MS);
    await vi.advanceTimersByTimeAsync(0);

    expect(map.removeFeatureState).toHaveBeenCalledWith(
      { source: 'county_boundaries', sourceLayer: 'county_boundaries', id: '06037' },
      'odin_out',
    );
    expect(map.removeFeatureState).toHaveBeenCalledWith(
      { source: 'county_boundaries', sourceLayer: 'county_boundaries', id: '06037' },
      'odin_n',
    );
    expect(map.removeFeatureState).toHaveBeenCalledWith(
      { source: 'county_boundaries', sourceLayer: 'county_boundaries', id: '06037' },
      'odin_utils',
    );
    const el = document.getElementById('odinAge')!;
    expect(el.className).toContain('stale');
  });

  it('catch-path leaves painted data intact when the last snapshot is still fresh', async () => {
    const map = await setupMap();
    const fresh = new Date().toISOString();
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ generated_utc: fresh, counties: { '06037': [1200, 3] } }),
    }));
    vi.stubGlobal('fetch', fetchMock);

    const mod = await import('./odin-outages.js');
    mod.initOdinOutages();
    await vi.advanceTimersByTimeAsync(0);
    expect(map.setFeatureState).toHaveBeenCalledTimes(1);

    // Only a small amount of time passes — well under MAX_AGE_MS (6h) — before
    // the next poll fails.
    fetchMock.mockImplementation(async () => { throw new Error('network down'); });
    await vi.advanceTimersByTimeAsync(REFRESH_MS);
    await vi.advanceTimersByTimeAsync(0);

    expect(map.removeFeatureState).not.toHaveBeenCalled();
  });

  it('clears counties dropped from a newer snapshot and repaints the ones that remain', async () => {
    const map = await setupMap();
    const t1 = new Date().toISOString();
    const counties: Record<string, number[]> = { A: [100, 1], B: [200, 2] };
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ generated_utc: t1, counties }),
    }));
    vi.stubGlobal('fetch', fetchMock);

    const mod = await import('./odin-outages.js');
    mod.initOdinOutages();
    await vi.advanceTimersByTimeAsync(0);
    expect(map.setFeatureState).toHaveBeenCalledTimes(2);

    const t2 = new Date(Date.now() + 60_000).toISOString();
    fetchMock.mockImplementation(async () => ({
      ok: true,
      json: async () => ({ generated_utc: t2, counties: { A: [150, 1] } as Record<string, number[]> }),
    }));
    await vi.advanceTimersByTimeAsync(REFRESH_MS);

    expect(map.removeFeatureState).toHaveBeenCalledWith(
      { source: 'county_boundaries', sourceLayer: 'county_boundaries', id: 'B' },
      'odin_out',
    );
    expect(map.setFeatureState).toHaveBeenCalledWith(
      { source: 'county_boundaries', sourceLayer: 'county_boundaries', id: 'A' },
      { odin_out: 150, odin_n: 1, odin_utils: null },
    );
  });
});

// ── Stale-data modal ─────────────────────────────────────────────────────────
// Past MAX_AGE_MS the layer is switched off and the reader is told why. Without
// this the layer unpainted silently, which is indistinguishable from a fault.
describe('odin-outages stale modal', () => {
  function serveAgedHours(h: number) {
    const gen = new Date(Date.now() - h * 60 * 60_000).toISOString();
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({ generated_utc: gen, counties: { '06037': [1200, 3] } }),
    })));
  }

  const dlg = () => document.getElementById('odinStaleDialog') as HTMLDialogElement;

  it('opens the modal and switches the layer off when the snapshot is stale', async () => {
    const { state } = await setupWithDialog();
    serveAgedHours(8);
    const mod = await import('./odin-outages.js');
    mod.initOdinOutages();
    await vi.advanceTimersByTimeAsync(0);

    expect(document.querySelectorAll('#odinStaleDialog')).toHaveLength(1);
    expect(dlg().open).toBe(true);
    expect(state.layerVisibility['odin-outages']).toBe(false);
    expect(document.getElementById('odinStaleAge')!.textContent).toBeTruthy();
    expect(document.querySelector<HTMLInputElement>('input[data-layer-id="odin-outages"]')!.checked)
      .toBe(false);
  });

  it('leaves a fresh snapshot alone', async () => {
    const { state } = await setupWithDialog();
    serveAgedHours(1);
    const mod = await import('./odin-outages.js');
    mod.initOdinOutages();
    await vi.advanceTimersByTimeAsync(0);

    expect(dlg().open).toBe(false);
    expect(state.layerVisibility['odin-outages']).toBe(true);
  });

  it('re-enable paints the stale snapshot and closes the modal', async () => {
    const { map, state } = await setupWithDialog();
    serveAgedHours(8);
    const mod = await import('./odin-outages.js');
    mod.initOdinOutages();
    await vi.advanceTimersByTimeAsync(0);
    expect(map.setFeatureState).not.toHaveBeenCalled();

    document.getElementById('odinStaleReenable')!
      .dispatchEvent(new Event('click', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(0);

    expect(state.layerVisibility['odin-outages']).toBe(true);
    expect(map.setFeatureState).toHaveBeenCalled();
    expect(dlg().open).toBe(false);
  });

  it('keep-disabled closes the modal and leaves the layer off', async () => {
    const { state } = await setupWithDialog();
    serveAgedHours(8);
    const mod = await import('./odin-outages.js');
    mod.initOdinOutages();
    await vi.advanceTimersByTimeAsync(0);

    document.getElementById('odinStaleDismiss')!
      .dispatchEvent(new Event('click', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(0);

    expect(state.layerVisibility['odin-outages']).toBe(false);
    expect(dlg().open).toBe(false);
  });

  it('re-runs the gate when Undo switches the layer back on, with one modal', async () => {
    const { state } = await setupWithDialog();
    serveAgedHours(8);
    const mod = await import('./odin-outages.js');
    mod.initOdinOutages();
    await vi.advanceTimersByTimeAsync(0);
    document.getElementById('odinStaleDismiss')!
      .dispatchEvent(new Event('click', { bubbles: true }));
    expect(state.layerVisibility['odin-outages']).toBe(false);

    const showModal = vi.spyOn(dlg(), 'showModal');
    const { emit } = await import('../state-bus.js');
    // As setLayerVisibility(id, true, false) does: state, checkbox and the bus, no change event.
    state.layerVisibility['odin-outages'] = true;
    document.querySelector<HTMLInputElement>('input[data-layer-id="odin-outages"]')!.checked = true;
    emit('layer:visibility', { id: 'odin-outages', visible: true });
    await vi.advanceTimersByTimeAsync(0);

    expect(state.layerVisibility['odin-outages']).toBe(false);
    expect(showModal).toHaveBeenCalledTimes(1);
    expect(dlg().open).toBe(true);
  });

  it('stays silent when the layer is not on screen', async () => {
    const { state } = await setupWithDialog();
    state.layerVisibility['odin-outages'] = false;
    serveAgedHours(8);
    const mod = await import('./odin-outages.js');
    mod.initOdinOutages();
    await vi.advanceTimersByTimeAsync(0);

    expect(dlg().open).toBe(false);
  });
});

// ── Stale-data gate across polls, switches and tile loads ────────────────────
describe('odin-outages stale-data gate', () => {
  const MIN = 60_000;
  const HOUR = 60 * MIN;

  const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

  // A feed answer for one county; an undefined `gen` makes an undated pull.
  const answer = (gen: string | undefined, out = 1200) => async (_url?: unknown, _init?: RequestInit) => ({
    ok: true,
    json: async () => ({ generated_utc: gen, counties: { '06037': [out, 3] } }),
  });
  // A request that settles only if its signal aborts it.
  const hang = (_url?: unknown, init?: RequestInit) => new Promise<never>((_, reject) => {
    init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
  });
  const fail = async () => { throw new Error('network down'); };

  const dlg = () => document.getElementById('odinStaleDialog') as HTMLDialogElement;
  const tickBox = () => {
    const box = document.querySelector<HTMLInputElement>('input[data-layer-id="odin-outages"]')!;
    box.checked = true;
    box.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const accept = async () => {
    document.getElementById('odinStaleReenable')!
      .dispatchEvent(new Event('click', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(0);
  };

  // Loads the layer against a feed that answers with `first`.
  async function start(first: ReturnType<typeof answer>) {
    const h = await setupWithDialog();
    const feed = vi.fn(first);
    vi.stubGlobal('fetch', feed);
    const mod = await import('./odin-outages.js');
    mod.initOdinOutages();
    await vi.advanceTimersByTimeAsync(0);
    const { setLayerVisibility } = await import('../visibility.js');
    const setVisible = (on: boolean) => { void setLayerVisibility('odin-outages', on); };
    return { ...h, feed, mod, setVisible };
  }
  type Loaded = Awaited<ReturnType<typeof start>>;

  function expectFreshOnScreen(h: Loaded) {
    expect(h.painted()).toBe(1200);
    expect(h.state.layerVisibility['odin-outages']).toBe(true);
    expect(dlg().open).toBe(false);
  }

  function expectSwitchedOffWithDialog(h: Loaded) {
    expect(h.state.layerVisibility['odin-outages']).toBe(false);
    expect(dlg().open).toBe(true);
  }

  // An 8 h old pull that the reader has accepted.
  async function startAccepted() {
    const h = await start(answer(ago(8 * HOUR)));
    expect(h.painted()).toBeUndefined();
    expectSwitchedOffWithDialog(h);
    await accept();
    expect(h.painted()).toBe(1200);
    expect(h.state.layerVisibility['odin-outages']).toBe(true);
    return h;
  }

  // A pull painted 2 min inside the cutoff, then 3 min with no answer from the feed.
  async function startCrossingCutoff() {
    const h = await start(answer(ago(6 * HOUR - 2 * MIN)));
    expectFreshOnScreen(h);
    h.feed.mockImplementation(hang);
    await vi.advanceTimersByTimeAsync(3 * MIN);
    return h;
  }

  it('D1: accepted stale data stays painted through the next poll', async () => {
    const h = await startAccepted();
    await vi.advanceTimersByTimeAsync(REFRESH_MS);
    expect(h.feed.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(h.state.layerVisibility['odin-outages']).toBe(true);
    expect(h.painted()).toBe(1200);
  });

  it('D2: accepted stale data stays painted when the next poll fails', async () => {
    const h = await startAccepted();
    h.feed.mockImplementation(fail);
    await vi.advanceTimersByTimeAsync(REFRESH_MS);
    expect(h.feed.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(h.state.layerVisibility['odin-outages']).toBe(true);
    expect(h.painted()).toBe(1200);
  });

  // Catches outages going blank under a live legend after the browser resets the GPU.
  it('paints accepted stale data again after a WebGL context restore', async () => {
    const h = await startAccepted();
    h.restoreContext();
    expect(h.painted()).toBe(1200);
  });

  it('a WebGL context restore does not paint a pull past the cutoff', async () => {
    const h = await startCrossingCutoff();
    h.restoreContext();
    expect(h.painted()).toBeUndefined();
  });

  // Catches outages staying blank until the first poll when the source comes after boot.
  it('asks the feed once and paints when the county source appears after boot', async () => {
    const h = await setupWithDialog();
    h.map.getSource.mockReturnValue(undefined);
    const feed = vi.fn(answer(ago(0)));
    vi.stubGlobal('fetch', feed);
    (await import('./odin-outages.js')).initOdinOutages();
    await vi.advanceTimersByTimeAsync(0);
    expect(feed).not.toHaveBeenCalled();

    h.map.getSource.mockReturnValue({});
    h.loadTiles();
    h.loadTiles();
    await vi.advanceTimersByTimeAsync(0);
    h.loadTiles();
    expect(feed).toHaveBeenCalledTimes(1);
    expect(h.painted()).toBe(1200);
  });

  it('D4: a pull that aged out on a failed poll is painted when the reader accepts it', async () => {
    const h = await start(answer(ago(0)));
    expectFreshOnScreen(h);
    vi.setSystemTime(Date.now() + 7 * HOUR);
    h.feed.mockImplementation(fail);
    await vi.advanceTimersByTimeAsync(REFRESH_MS);
    expect(h.painted()).toBeUndefined();
    expectSwitchedOffWithDialog(h);
    await accept();
    expect(h.state.layerVisibility['odin-outages']).toBe(true);
    expect(h.painted()).toBe(1200);
  });

  it('D5: a pull crossing the cutoff in an open tab is taken down within minutes', async () => {
    const h = await start(answer(ago(6 * HOUR - 2 * MIN)));
    expectFreshOnScreen(h);
    await vi.advanceTimersByTimeAsync(4 * MIN);
    expect(h.painted()).toBeUndefined();
    expectSwitchedOffWithDialog(h);
  });

  it('D5: a pull past the cutoff is unpainted while its request is still pending', async () => {
    const h = await startCrossingCutoff();
    expect(h.painted()).toBeUndefined();
  });

  it('D5: a tile load does not paint a pull past the cutoff while its request is pending', async () => {
    const h = await startCrossingCutoff();
    h.loadTiles();
    expect(h.painted()).toBeUndefined();
  });

  it('D5: a request unanswered 10 s past the cutoff check switches the layer off and warns', async () => {
    const h = await startCrossingCutoff();
    await vi.advanceTimersByTimeAsync(10_000);
    expectSwitchedOffWithDialog(h);
  });

  it('D11: a request that never settles does not stop later polls', async () => {
    const h = await start(answer(ago(0)));
    expectFreshOnScreen(h);
    h.feed.mockImplementation(hang);
    await vi.advanceTimersByTimeAsync(REFRESH_MS);
    expect(h.feed.mock.calls.length).toBeGreaterThanOrEqual(2);
    h.feed.mockImplementation(answer(ago(0), 1500));
    await vi.advanceTimersByTimeAsync(REFRESH_MS);
    expect(h.painted()).toBe(1500);
  });

  it('D6: a switch-on without a change event re-checks the age of the held pull', async () => {
    const h = await start(answer(ago(0)));
    expectFreshOnScreen(h);
    h.setVisible(false);
    vi.setSystemTime(Date.now() + 7 * HOUR);
    h.setVisible(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.painted()).toBeUndefined();
    expectSwitchedOffWithDialog(h);
  });

  it('D9: an undated first pull is not painted and is warned about', async () => {
    const h = await start(answer(undefined));
    expect(h.feed).toHaveBeenCalledTimes(1);
    expect(h.painted()).toBeUndefined();
    expectSwitchedOffWithDialog(h);
    expect(h.mod.odinFreshness()).toMatchObject({ held: true, ageMs: null });
  });

  it('D9: an undated pull does not replace a dated one', async () => {
    const h = await start(answer(ago(0)));
    expectFreshOnScreen(h);
    h.feed.mockImplementation(answer(undefined, 1500));
    await vi.advanceTimersByTimeAsync(REFRESH_MS);
    expect(h.feed.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(h.painted()).toBe(1200);
    expect(h.mod.odinFreshness().ageMs).toEqual(expect.any(Number));
  });

  it('D12: a return with a fresh pull does not mute the next warning', async () => {
    const h = await start(answer(ago(8 * HOUR)));
    expectSwitchedOffWithDialog(h);
    h.feed.mockImplementation(answer(ago(0)));
    tickBox();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.mod.odinFreshness().ageMs).toBe(0);
    expect(h.state.layerVisibility['odin-outages']).toBe(true);
    expect(dlg().open).toBe(false);
    h.feed.mockImplementation(fail);
    await vi.advanceTimersByTimeAsync(6 * HOUR + 15 * MIN);
    expectSwitchedOffWithDialog(h);
  });

  it('after "Keep disabled", a switch-on paints the fresh pull the feed now serves', async () => {
    const h = await start(answer(ago(8 * HOUR)));
    expectSwitchedOffWithDialog(h);
    document.getElementById('odinStaleDismiss')!.click();
    h.feed.mockImplementation(answer(ago(0), 1500));
    h.setVisible(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.state.layerVisibility['odin-outages']).toBe(true);
    expect(h.painted()).toBe(1500);
    expect(dlg().open).toBe(false);
  });

  // Catches the layer staying off although the feed is fresh again.
  it('returns drawn at the next poll after "Keep disabled"', async () => {
    const h = await start(answer(ago(8 * HOUR)));
    expectSwitchedOffWithDialog(h);
    document.getElementById('odinStaleDismiss')!.click();
    h.feed.mockImplementation(answer(ago(-REFRESH_MS), 1500));
    await vi.advanceTimersByTimeAsync(REFRESH_MS);
    expect(h.state.layerVisibility['odin-outages']).toBe(true);
    expect(h.painted()).toBe(1500);
    expect(dlg().open).toBe(false);
  });

  // P1
  it('paints a fresh answer on switch-on after hours off, with no dialog', async () => {
    const h = await start(answer(ago(0)));
    expectFreshOnScreen(h);
    h.setVisible(false);
    vi.setSystemTime(Date.now() + 7 * HOUR);
    h.feed.mockImplementation(answer(ago(0), 1500));
    h.setVisible(true);
    tickBox();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.painted()).toBe(1500);
    expect(h.state.layerVisibility['odin-outages']).toBe(true);
    expect(dlg().open).toBe(false);
  });

  it('asks the feed once on a switch-on without a change event while the held pull is fresh', async () => {
    const h = await start(answer(ago(0)));
    expectFreshOnScreen(h);
    h.setVisible(false);
    vi.setSystemTime(Date.now() + 2 * HOUR);
    h.feed.mockImplementation(answer(ago(0), 1500));
    h.setVisible(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.feed).toHaveBeenCalledTimes(2);
    expect(h.painted()).toBe(1500);
  });

  // P2
  it('neither paints nor warns when a stale pull lands while the layer is off', async () => {
    let land!: () => void;
    const late = answer(ago(8 * HOUR));
    const h = await start(() => new Promise((resolve) => { land = () => resolve(late()); }));
    h.setVisible(false);
    land();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.mod.odinFreshness().ageMs).toBe(8 * HOUR);
    expect(h.painted()).toBeUndefined();
    expect(h.state.layerVisibility['odin-outages']).toBe(false);
    expect(dlg().open).toBe(false);
  });

  it.each([
    ['on visibilitychange', async () => { document.dispatchEvent(new Event('visibilitychange')); }],
    ['after a clock jump with no event', async () => { await vi.advanceTimersByTimeAsync(1000); }],
  ])('a waking page asks the feed and unpaints a stale pull %s', async (_name, wake) => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    const h = await start(answer(ago(0)));
    expectFreshOnScreen(h);
    h.feed.mockImplementation(hang);
    vi.setSystemTime(Date.now() + 7 * HOUR);
    await wake();
    expect(h.feed).toHaveBeenCalledTimes(2);
    expect(h.painted()).toBeUndefined();
    expect(h.state.layerVisibility['odin-outages']).toBe(true);
    await vi.advanceTimersByTimeAsync(10_000);
    expectSwitchedOffWithDialog(h);
  });

  it('keeps a good pull painted when the next answer is stamped 2 h ahead', async () => {
    const h = await start(answer(ago(0)));
    expectFreshOnScreen(h);
    h.feed.mockImplementation(answer(ago(-2 * HOUR), 1500));
    await vi.advanceTimersByTimeAsync(REFRESH_MS);
    expect(h.feed).toHaveBeenCalledTimes(2);
    expectFreshOnScreen(h);
  });
});
