// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { state as StateSingleton } from '../state.js';
import type { emit as BusEmit } from '../state-bus.js';
import type { ZoneAlertEntry } from './nws-zone-join.js';

// The double keeps setLayerVisibility()'s contract: state, panel checkbox, then
// 'layer:visibility' on the bus, all before it returns. The holder carries the
// state and bus of the module graph under test, filled by start().
const graph = vi.hoisted(() => ({} as { state: typeof StateSingleton; emit: typeof BusEmit }));
vi.mock('../visibility.js', () => ({
  setLayerVisibility: vi.fn((id: string, visible: boolean) => {
    graph.state.layerVisibility[id] = visible;
    const cb = document.querySelector<HTMLInputElement>(`input[type=checkbox][data-layer-id="${id}"]`);
    if (cb) cb.checked = visible;
    graph.emit('layer:visibility', { id, visible });
  }),
}));
vi.mock('../layers/layer-init.js', () => ({ ensureCountyBoundaries: vi.fn() }));

// jsdom's HTMLDialogElement has no showModal/close.
if (!HTMLDialogElement.prototype.showModal) {
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) { this.open = true; };
}
if (!HTMLDialogElement.prototype.close) {
  HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) { this.open = false; };
}

const MIN = 60_000;
const HOUR = 60 * MIN;

type Target = { source: string; sourceLayer: string; id: string };

const PAINTED_KEYS = { nws_group: 'other', nws_sev: null, nws_multi: false };
const PAINTED = { zone: PAINTED_KEYS, county: PAINTED_KEYS };
const UNPAINTED = { zone: {}, county: {} };

const alert = (over: Partial<ZoneAlertEntry> = {}): ZoneAlertEntry => ({
  zones: [['forecast', 'CAZ041']], fips: ['06037'], event: 'Test', id: 'a', _group: 'other', ...over,
});

const now = () => new Date().toISOString();

// The alerts file: polygons, each stamped with the pull time, and the zone
// sidecar. An undefined `gen` makes an undated pull; an undefined `zones`
// leaves the key out, as the fetch script does when there are none.
const alertsFile = (gen: string | undefined, zones?: ZoneAlertEntry[], event = 'held') => ({
  type: 'FeatureCollection' as const,
  ...(gen ? { generated_utc: gen } : {}),
  features: [{
    type: 'Feature' as const,
    geometry: { type: 'Point' as const, coordinates: [0, 0] },
    properties: { event, ...(gen ? { generated_utc: gen } : {}) },
  }],
  ...(zones ? { zone_alerts: zones } : {}),
});
type AlertsFile = ReturnType<typeof alertsFile>;

const reply = (file: AlertsFile) => ({ ok: true, status: 200, statusText: 'OK', json: vi.fn(async () => file) });
const answer = (file: AlertsFile) => async () => reply(file);
const fail = async (): Promise<ReturnType<typeof reply>> => { throw new Error('network down'); };

// Both modules wired in ui.ts's order, over a map double with a real per-feature
// state bag. No polygons are held yet. vi.resetModules() gives each test its own
// state and bus, so both are imported after it.
async function boot() {
  document.body.innerHTML = '<input type="checkbox" data-layer-id="nws-alerts" checked>';
  const { state } = await import('../state.js');
  const bus = await import('../state-bus.js');
  graph.state = state;
  graph.emit = bus.emit;
  state.layerVisibility = { 'nws-alerts': true };

  const bags = new Map<string, Record<string, unknown>>();
  const fid = (t: Target) => `${t.source}/${t.id}`;
  const handlers: Array<[string, (e: unknown) => void]> = [];
  const setData = vi.fn();   // every source's; only the alert polygons are GeoJSON here
  const map = {
    on: vi.fn((type: string, fn: (e: unknown) => void) => { handlers.push([type, fn]); }),
    once: vi.fn((type: string, fn: (e: unknown) => void) => { handlers.push([type, fn]); }),
    getSource: vi.fn(() => ({ setData })),
    getLayer: vi.fn(() => undefined),
    addSource: vi.fn(),
    addLayer: vi.fn(),
    setLayoutProperty: vi.fn(),
    setFeatureState: vi.fn((t: Target, s: Record<string, unknown>) => {
      bags.set(fid(t), { ...bags.get(fid(t)), ...s });
    }),
    removeFeatureState: vi.fn((t: Target, key?: string) => {
      const bag = bags.get(fid(t));
      if (!bag) return;
      if (key === undefined) bags.delete(fid(t)); else delete bag[key];
    }),
  };
  state.map = map as unknown as typeof StateSingleton.map;

  const feed = vi.fn<(url?: string, init?: RequestInit) => ReturnType<typeof fail>>(fail);
  vi.stubGlobal('fetch', feed);

  const { initNwsStaleness } = await import('./nws-staleness.js');
  const join = await import('./nws-zone-join.js');
  const { keepFcMeta } = await import('../layers/layer-data.js');
  const { getDiagLog } = await import('../diag-log.js');
  initNwsStaleness();
  join.initNwsZoneJoin();

  // Lands a polygon pull as layer-data.ts's loader does.
  const deliver = async (file: AlertsFile) => {
    state.sourcesData['nws-alerts'] = file.features;
    keepFcMeta('nws-alerts', file);
    state.sourcesLoaded['nws-alerts'] = true;
    bus.emit('layer:data', { id: 'nws-alerts' });
    await vi.advanceTimersByTimeAsync(0);
  };

  const dlg = () => document.getElementById('nwsStaleDialog') as HTMLDialogElement;

  return {
    state, feed, join, deliver, dlg, getDiagLog,
    drawn: () => setData.mock.lastCall?.[0].features,
    switchOn: () => {
      state.layerVisibility['nws-alerts'] = true;
      bus.emit('layer:visibility', { id: 'nws-alerts', visible: true });
    },
    keys: () => ({
      zone: bags.get('nws_zones/zCAZ041') ?? {},
      county: bags.get('county_boundaries/06037') ?? {},
    }),
    // MapLibre rebuilds the style without its feature-state, then settles.
    restoreContext: () => {
      bags.clear();
      for (const event of ['webglcontextrestored', 'idle']) {
        for (const [type, fn] of [...handlers]) if (type === event) fn({});
      }
    },
  };
}
type Harness = Awaited<ReturnType<typeof boot>>;

// A fresh pull with one alerted zone and county, painted.
async function start(zones: ZoneAlertEntry[] = [alert()]) {
  const h = await boot();
  const file = alertsFile(now(), zones);
  h.feed.mockImplementation(answer(file));
  await h.deliver(file);
  expect(h.keys()).toEqual(PAINTED);
  expect(h.state.layerVisibility['nws-alerts']).toBe(true);
  expect(h.dlg().open).toBe(false);
  return { ...h, file };
}

function expectSwitchedOffWithDialog(h: Harness) {
  expect(h.state.layerVisibility['nws-alerts']).toBe(false);
  expect(h.dlg().open).toBe(true);
}

// Moves the clock past the 3 h cutoff and lets the 60 s tick see it.
async function ageOut() {
  vi.setSystemTime(Date.now() + 3 * HOUR + MIN);
  await vi.advanceTimersByTimeAsync(MIN);
}

async function accept() {
  document.getElementById('nwsStaleReenable')!
    .dispatchEvent(new Event('click', { bubbles: true }));
  await vi.advanceTimersByTimeAsync(0);
}

async function startKilled(zones?: ZoneAlertEntry[]) {
  const h = await start(zones);
  await ageOut();
  expectSwitchedOffWithDialog(h);
  expect(h.keys()).toEqual(UNPAINTED);
  return h;
}

// Each init listens on the document and window, which outlive a module reset.
let removeListeners: Array<() => void> = [];

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-07-16T12:00:00Z'));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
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
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('nws staleness: polygons and zones', () => {
  it('D7: accepting stale alerts with the feed unreachable paints zones and counties again', async () => {
    const h = await startKilled();
    h.feed.mockImplementation(fail);
    await accept();
    expect(h.state.layerVisibility['nws-alerts']).toBe(true);
    expect(h.dlg().open).toBe(false);
    expect(h.keys()).toEqual(PAINTED);
  });

  it('D9: an undated polygon pull switches the layer off and warns', async () => {
    const h = await boot();
    expect(h.state.layerVisibility['nws-alerts']).toBe(true);
    expect(h.dlg().open).toBe(false);
    const file = alertsFile(undefined, [alert()]);
    h.feed.mockImplementation(answer(file));
    await h.deliver(file);
    expect(h.state.sourcesData['nws-alerts']).toEqual(file.features);
    expectSwitchedOffWithDialog(h);
  });

  // Pin: holds already.
  it('D9: an undated poll answer does not replace a dated pull', async () => {
    const h = await start();
    // A newer dated answer does replace the held pull, so the poll is live.
    await vi.advanceTimersByTimeAsync(MIN);
    const newer = alertsFile(now(), [alert()], 'newer');
    h.feed.mockImplementation(answer(newer));
    await vi.advanceTimersByTimeAsync(5 * MIN);
    expect(h.state.sourcesData['nws-alerts']).toEqual(newer.features);

    const undated = reply(alertsFile(undefined, [alert()], 'undated'));
    h.feed.mockImplementation(async () => undated);
    await vi.advanceTimersByTimeAsync(5 * MIN);
    expect(undated.json).toHaveBeenCalled();
    expect(h.state.sourcesData['nws-alerts']).toEqual(newer.features);
  });

  it('D10: zone alerts past the cutoff come down even while polygons stay fresh', async () => {
    const h = await start();
    h.feed.mockImplementation(fail);
    // Polygons land by hand each hour, so every rejected request is a poll or a zone fetch.
    for (let hour = 1; hour <= 4; hour++) {
      await vi.advanceTimersByTimeAsync(HOUR);
      await h.deliver(alertsFile(now()));
    }
    expect(h.state.layerVisibility['nws-alerts']).toBe(true);
    expect(h.dlg().open).toBe(false);
    expect(h.keys()).toEqual(UNPAINTED);
  });

  it('D10: a failed zone fetch is logged and retried within 5 min', async () => {
    const h = await boot();
    const file = alertsFile(now(), [alert()]);
    // The polygons land by hand, so the first request is the zone fetch.
    h.feed.mockImplementation(answer(file)).mockImplementationOnce(fail);
    await h.deliver(file);
    expect(h.keys()).toEqual(UNPAINTED);
    await vi.advanceTimersByTimeAsync(5 * MIN);
    expect(h.state.layerVisibility['nws-alerts']).toBe(true);
    expect.soft(h.keys()).toEqual(PAINTED);
    expect.soft(h.getDiagLog()).toHaveLength(1);
  });

  // P3
  it('removes the zone and county paint when the kill switch fires', async () => {
    await startKilled();
  });

  // P4
  it('paints zones and counties again on accept while the feed is reachable', async () => {
    const h = await startKilled();
    await accept();
    expect(h.state.layerVisibility['nws-alerts']).toBe(true);
    expect(h.keys()).toEqual(PAINTED);
  });

  // P5
  it('keeps zones unpainted through a legend-chip change after the kill switch', async () => {
    const h = await startKilled();
    h.join.setZoneGroupFilter(['other']);
    expect(h.keys()).toEqual(UNPAINTED);
  });

  // P6
  it('keeps zones unpainted through a WebGL context restore after the kill switch', async () => {
    const h = await startKilled();
    h.restoreContext();
    expect(h.keys()).toEqual(UNPAINTED);
  });

  // P7
  it('keeps zones unpainted through an expiry prune after the kill switch', async () => {
    // Expires after the kill switch, so the next tick has something to prune.
    const soon = alert({
      id: 'soon', zones: [['fire', 'ORZ601']], fips: ['41051'],
      ends: new Date(Date.now() + 4 * HOUR).toISOString(),
    });
    const h = await startKilled([alert(), soon]);
    vi.setSystemTime(Date.now() + HOUR);
    await vi.advanceTimersByTimeAsync(MIN);
    expect(h.keys()).toEqual(UNPAINTED);
  });

  // P8
  it('forgets the zone alerts when a pull has none, even for an accepted stale pull', async () => {
    const h = await start();
    expect(h.join.lookupByFips('06037')).not.toEqual([]);
    await vi.advanceTimersByTimeAsync(10 * MIN);
    const none = alertsFile(now());
    h.feed.mockImplementation(answer(none));
    await h.deliver(none);
    expect(h.join.lookupByFips('06037')).toEqual([]);
    expect(h.keys()).toEqual(UNPAINTED);
    await ageOut();
    expectSwitchedOffWithDialog(h);
    h.feed.mockImplementation(fail);
    await accept();
    expect(h.state.layerVisibility['nws-alerts']).toBe(true);
    expect(h.keys()).toEqual(UNPAINTED);
  });

  it('keeps zones past the cutoff down when the gate re-opens and the zone fetch fails', async () => {
    const h = await startKilled();
    h.feed.mockImplementation(fail);
    await h.deliver(alertsFile(now()));
    expect(h.join.lookupByFips('06037')).not.toEqual([]);
    expect(h.keys()).toEqual(UNPAINTED);
  });

  it('paints nothing on accept until a zone pull as new as the accepted polygons lands', async () => {
    const h = await start();
    vi.setSystemTime(Date.now() + 10 * MIN);
    h.feed.mockImplementation(fail);
    const newer = alertsFile(now(), [alert()]);
    await h.deliver(newer);
    await ageOut();
    expectSwitchedOffWithDialog(h);
    let land!: () => void;
    const landing = new Promise<void>((resolve) => { land = resolve; });
    h.feed.mockImplementation(async () => { await landing; return reply(newer); });
    await accept();
    expect(h.state.layerVisibility['nws-alerts']).toBe(true);
    expect(h.keys()).toEqual(UNPAINTED);
    land();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.keys()).toEqual(PAINTED);
  });

  it('paints no undated zone pull on accepting a dated old polygon pull', async () => {
    const h = await boot();
    h.feed.mockImplementation(answer(alertsFile(undefined, [alert()])));
    await h.deliver(alertsFile(now()));
    expect(h.join.lookupByFips('06037')).not.toEqual([]);
    h.feed.mockImplementation(fail);
    await ageOut();
    expectSwitchedOffWithDialog(h);
    await accept();
    expect(h.state.layerVisibility['nws-alerts']).toBe(true);
    expect(h.keys()).toEqual(UNPAINTED);
  });

  it('keeps the dated zone alerts and logs it when the zone answer is undated', async () => {
    const h = await start();
    h.feed.mockImplementation(answer(alertsFile(undefined)));
    await h.deliver(alertsFile(now()));
    expect(h.keys()).toEqual(PAINTED);
    expect(h.getDiagLog().map((e) => e.detail)).toEqual([expect.stringContaining('nws-alerts zones')]);
  });

  it('aborts a zone fetch without an answer after 2 min, and the retry paints the zones', async () => {
    const h = await boot();
    const file = alertsFile(now(), [alert()]);
    h.feed.mockImplementation(answer(file)).mockImplementationOnce((_url, init) => new Promise((_, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
    }));
    await h.deliver(file);
    expect(h.keys()).toEqual(UNPAINTED);
    await vi.advanceTimersByTimeAsync(5 * MIN);
    expect(h.keys()).toEqual(PAINTED);
  });

  it.each([
    ['on visibilitychange', async () => { document.dispatchEvent(new Event('visibilitychange')); }],
    ['after a clock jump with no event', async () => { await vi.advanceTimersByTimeAsync(1000); }],
  ])('a waking page asks the feed and takes stale alerts down %s', async (_name, wake) => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    const h = await start();
    h.feed.mockClear();
    h.feed.mockImplementation(() => new Promise(() => {}));
    vi.setSystemTime(Date.now() + 3 * HOUR + MIN);
    await wake();
    expect(h.feed).toHaveBeenCalled();
    expect(h.drawn()).toEqual([]);
    expect(h.keys()).toEqual(UNPAINTED);
    expect(h.dlg().open).toBe(false);
    await vi.advanceTimersByTimeAsync(10_000);
    expectSwitchedOffWithDialog(h);
    expect(h.keys()).toEqual(UNPAINTED);
  });

  it('after "Keep disabled", a switch-on draws the fresh pull the feed now serves', async () => {
    const h = await startKilled();
    document.getElementById('nwsStaleDismiss')!.click();
    const fresh = alertsFile(now(), [alert()], 'fresh');
    h.feed.mockImplementation(answer(fresh));
    h.switchOn();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.state.layerVisibility['nws-alerts']).toBe(true);
    expect(h.drawn()).toEqual(fresh.features);
    expect(h.keys()).toEqual(PAINTED);
    expect(h.dlg().open).toBe(false);
  });

  // A layer switched on over a pull that has passed the cutoff, the feed not answering until answerAll().
  async function switchedOnStale() {
    const h = await start();
    h.state.layerVisibility['nws-alerts'] = false;
    const waiting: Array<() => void> = [];
    h.feed.mockImplementation(() => new Promise((resolve) => { waiting.push(() => resolve(reply(h.file))); }));
    vi.setSystemTime(Date.now() + 3 * HOUR + MIN);
    h.switchOn();
    await vi.advanceTimersByTimeAsync(0);
    const answerAll = async () => {
      waiting.splice(0).forEach((land) => land());
      await vi.advanceTimersByTimeAsync(0);
    };
    return { ...h, answerAll };
  }

  it('draws nothing while the feed is silent, and warns at 10 s', async () => {
    const h = await switchedOnStale();
    expect(h.drawn()).toEqual([]);
    expect(h.keys()).toEqual(UNPAINTED);
    expect(h.state.sourcesData['nws-alerts']).toEqual(h.file.features);
    expect(h.state.layerVisibility['nws-alerts']).toBe(true);
    expect(h.dlg().open).toBe(false);
    await vi.advanceTimersByTimeAsync(10_000);
    expectSwitchedOffWithDialog(h);
  });

  it('accepting fills the source again, and an unchanged answer leaves it filled', async () => {
    const h = await switchedOnStale();
    await vi.advanceTimersByTimeAsync(10_000);
    await accept();
    expect(h.state.layerVisibility['nws-alerts']).toBe(true);
    expect(h.drawn()).toEqual(h.file.features);
    await h.answerAll();
    expect(h.state.layerVisibility['nws-alerts']).toBe(true);
    expect(h.drawn()).toEqual(h.file.features);
  });
});
