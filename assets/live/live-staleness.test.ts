// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { fmtAge, fmtAgeShort, downFor, feedIssue } from './feed-age.js';
import { initLiveStaleness } from './live-staleness.js';
import { state } from '../state.js';
import { emit, on } from '../state-bus.js';
import { WILDFIRE_LIVE } from './wildfire-staleness.js';
import { BOARD_LIVE } from './wildfire-board-staleness.js';
import { AHEAD_LIVE } from './wildfire-ahead-staleness.js';
import { NWS_LIVE } from './nws-staleness.js';
import { ODIN_STALE } from './odin-outages.js';
import { staleDialog, type StaleDialogCfg } from './stale-dialog.js';
import { layerSourceId } from '../layers/layer-source.js';
import { LAYERS } from '../../src/registry/index.js';

// nws-staleness.ts's zone join pulls the layer-init chain; the configs need none of it.
vi.mock('./nws-zone-join.js', () => ({
  pruneExpiredZoneAlerts: vi.fn(),
  clearZoneAlerts: vi.fn(),
  refetchZoneAlerts: vi.fn(),
}));
vi.mock('../visibility.js', () => ({
  setLayerVisibility: vi.fn((id: string, on: boolean) => { state.layerVisibility[id] = on; }),
}));

// jsdom's HTMLDialogElement doesn't implement showModal/close — stub them.
if (!HTMLDialogElement.prototype.showModal) {
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) { this.open = true; };
}
if (!HTMLDialogElement.prototype.close) {
  HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) { this.open = false; };
}

// Every gate of this file listens to the one document: none may still wait to
// return, and so poll, in a later test.
afterEach(() => { emit('view:applied'); });

let seq = 0;
function uniqueKey(): string {
  seq += 1;
  return `test-src-${seq}`;
}

interface Setup {
  sourceKey: string;
  layerId: string;
  dialogId: string;
  ageElId: string;
  reenableId: string;
  dismissId: string;
  src: { setData: ReturnType<typeof vi.fn> };
  refreshMs: number;
  maxAgeMs: number;
  init: (extra?: Partial<Parameters<typeof initLiveStaleness>[0]>) => void;
}

function setupTest(): Setup {
  const sourceKey = uniqueKey();
  const layerId = `${sourceKey}-layer`;
  const dialogId = `${sourceKey}-dlg`;
  const ageElId = `${sourceKey}-age`;
  const reenableId = `${sourceKey}-re`;
  const dismissId = `${sourceKey}-dis`;

  document.body.innerHTML =
    `<dialog id="${dialogId}"><span id="${ageElId}"></span>` +
    `<button id="${reenableId}"></button><button id="${dismissId}"></button></dialog>` +
    `<input type="checkbox" data-layer-id="${layerId}">`;

  state.layerVisibility = { [layerId]: true };
  state.sourcesData = {};
  state.liveFcMeta = {};

  const src = { setData: vi.fn() };
  state.map = { getSource: vi.fn(() => src) } as unknown as typeof state.map;

  const refreshMs = 15 * 60_000;
  const maxAgeMs = 6 * 60 * 60_000;

  const init = (extra?: Partial<Parameters<typeof initLiveStaleness>[0]>) => {
    initLiveStaleness({
      sourceKey,
      layerIds: [layerId],
      dataUrl: () => 'https://example.com/feed.json',
      refreshMs,
      maxAgeMs,
      dialogId,
      ageElId,
      reenableId,
      dismissId,
      ...extra,
    });
  };

  return { sourceKey, layerId, dialogId, ageElId, reenableId, dismissId, src, refreshMs, maxAgeMs, init };
}

function fireLayerData(sourceKey: string) {
  emit('layer:data', { id: sourceKey });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-07-16T12:00:00Z'));
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('fmtAge', () => {
  it('renders minutes only under an hour', () => {
    expect(fmtAge(42 * 60_000)).toBe('42m');
  });
  it('renders hours + minutes', () => {
    expect(fmtAge((3 * 60 + 5) * 60_000)).toBe('3h 5m');
  });
  it('renders days + hours past 24h', () => {
    expect(fmtAge(49 * 60 * 60_000)).toBe('2d 1h');
  });
});

describe('fmtAgeShort', () => {
  it('renders minutes under an hour', () => {
    expect(fmtAgeShort(42 * 60_000)).toBe('42m');
  });
  it('rounds up to hours', () => {
    expect(fmtAgeShort(90 * 60_000)).toBe('2h');
  });
  it('rounds to days past 24h', () => {
    expect(fmtAgeShort(25 * 60 * 60_000)).toBe('1d');
  });
});

describe('downFor', () => {
  it('renders the elapsed time since a valid lastOk timestamp', () => {
    const lastOk = new Date(Date.now() - 3 * 60 * 60_000).toISOString();
    expect(downFor(lastOk)).toBe(' 3h');
  });
  it('renders empty string for a null lastOk', () => {
    expect(downFor(null)).toBe('');
  });
  it('renders empty string for an undefined lastOk', () => {
    expect(downFor(undefined)).toBe('');
  });
  it('renders empty string for an unparseable lastOk', () => {
    expect(downFor('not-a-date')).toBe('');
  });
});

describe('feedIssue', () => {
  it('returns null for a fresh (ok) feed', () => {
    expect(feedIssue('smoke', 'ok', new Date().toISOString())).toBeNull();
  });
  it('reports a stale-fallback feed by age in days, ignoring lastOk', () => {
    expect(feedIssue('perimeters_us', 'fallback-3d', null)).toBe('US perim 3d old');
  });
  it('reports an explicitly-down feed with its downFor suffix', () => {
    const lastOk = new Date(Date.now() - 3 * 60 * 60_000).toISOString();
    expect(feedIssue('perimeters_ca', 'failed', lastOk)).toBe('CA perim down 3h');
  });
  it('reports a down feed with no known lastOk with an empty age suffix', () => {
    expect(feedIssue('incidents', 'failed')).toBe('incidents down');
  });
  it('falls back to the raw feed key when the name map has no entry', () => {
    expect(feedIssue('mystery_feed', 'failed')).toBe('mystery_feed down');
  });
});

describe('staleness gate', () => {
  it('fresh data: no layers disabled, modal stays closed', () => {
    const t = setupTest();
    t.init();
    state.sourcesData[t.sourceKey] = [
      { type: 'Feature', properties: { generated_utc: new Date().toISOString() }, geometry: null } as unknown as GeoJSON.Feature,
    ];
    fireLayerData(t.sourceKey);

    expect(state.layerVisibility[t.layerId]).toBe(true);
    const dlg = document.getElementById(t.dialogId) as HTMLDialogElement;
    expect(dlg.open).toBeFalsy();
  });

  it('stale data with a visible layer disables it and opens the modal', () => {
    const t = setupTest();
    t.init();
    const old = new Date(Date.now() - 7 * 60 * 60_000).toISOString();
    state.sourcesData[t.sourceKey] = [
      { type: 'Feature', properties: { generated_utc: old }, geometry: null } as unknown as GeoJSON.Feature,
    ];
    fireLayerData(t.sourceKey);

    expect(state.layerVisibility[t.layerId]).toBe(false);
    const dlg = document.getElementById(t.dialogId) as HTMLDialogElement;
    expect(dlg.open).toBe(true);
    expect(document.getElementById(t.ageElId)!.textContent).toMatch(/h/);
  });

  it('stale data with no visible layers disables nothing and does not open the modal', () => {
    const t = setupTest();
    state.layerVisibility[t.layerId] = false;
    t.init();
    const old = new Date(Date.now() - 7 * 60 * 60_000).toISOString();
    state.sourcesData[t.sourceKey] = [
      { type: 'Feature', properties: { generated_utc: old }, geometry: null } as unknown as GeoJSON.Feature,
    ];
    fireLayerData(t.sourceKey);

    const dlg = document.getElementById(t.dialogId) as HTMLDialogElement;
    expect(dlg.open).toBeFalsy();
  });

  it('re-enable button restores layers, closes modal, and suppresses re-prompting on the next stale tick', () => {
    const t = setupTest();
    t.init();
    const old = new Date(Date.now() - 7 * 60 * 60_000).toISOString();
    state.sourcesData[t.sourceKey] = [
      { type: 'Feature', properties: { generated_utc: old }, geometry: null } as unknown as GeoJSON.Feature,
    ];
    fireLayerData(t.sourceKey);
    expect(state.layerVisibility[t.layerId]).toBe(false);

    document.getElementById(t.reenableId)!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(state.layerVisibility[t.layerId]).toBe(true);
    const dlg = document.getElementById(t.dialogId) as HTMLDialogElement;
    expect(dlg.open).toBe(false);

    // Manually re-hide to observe whether a subsequent stale tick reopens the modal.
    state.layerVisibility[t.layerId] = true;
    fireLayerData(t.sourceKey);
    expect(dlg.open).toBe(false); // acknowledged suppression — modal does not reopen
  });

  it('falls back to liveFcMeta.generated_utc when features are empty', () => {
    const t = setupTest();
    t.init();
    state.sourcesData[t.sourceKey] = [];
    state.liveFcMeta[t.sourceKey] = { generated_utc: new Date(Date.now() - 7 * 60 * 60_000).toISOString() };
    fireLayerData(t.sourceKey);

    expect(state.layerVisibility[t.layerId]).toBe(false);
    const dlg = document.getElementById(t.dialogId) as HTMLDialogElement;
    expect(dlg.open).toBe(true);
  });
});

describe('staleness gate on a switch-on (Undo, a link)', () => {
  // As setLayerVisibility(id, true, false) does: state and the bus, no change event.
  function switchOn(id: string) {
    state.layerVisibility[id] = true;
    emit('layer:visibility', { id, visible: true });
  }

  it('a stale layer switched on without a change event is switched off with the modal after 10 s, once', async () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
    const t = setupTest();
    state.layerVisibility[t.layerId] = false;
    t.init();
    const old = new Date(Date.now() - 7 * 60 * 60_000).toISOString();
    state.sourcesData[t.sourceKey] = [
      { type: 'Feature', properties: { generated_utc: old }, geometry: null } as unknown as GeoJSON.Feature,
    ];
    fireLayerData(t.sourceKey);
    const dlg = document.getElementById(t.dialogId) as HTMLDialogElement;
    const showModal = vi.spyOn(dlg, 'showModal');

    switchOn(t.layerId);
    switchOn(t.layerId);
    expect(state.layerVisibility[t.layerId]).toBe(true);   // vetted after the switch lands
    await vi.advanceTimersByTimeAsync(0);
    expect(state.layerVisibility[t.layerId]).toBe(true);   // the feed is being asked
    expect(showModal).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10_000);

    expect(state.layerVisibility[t.layerId]).toBe(false);
    expect(showModal).toHaveBeenCalledTimes(1);
  });

  it('a fresh layer switched on stays on', async () => {
    const t = setupTest();
    state.layerVisibility[t.layerId] = false;
    t.init();
    state.sourcesData[t.sourceKey] = [
      { type: 'Feature', properties: { generated_utc: new Date().toISOString() }, geometry: null } as unknown as GeoJSON.Feature,
    ];
    switchOn(t.layerId);
    await Promise.resolve();
    expect(state.layerVisibility[t.layerId]).toBe(true);
  });
});

describe('a switch-on asks the feed', () => {
  const HOUR = 60 * 60_000;
  const pull = (utc: string) =>
    [{ type: 'Feature', properties: { generated_utc: utc }, geometry: null }] as unknown as GeoJSON.Feature[];

  // The layer is off and holds a pull of the given age; the feed serves one stamped now.
  function heldPull(ageMs: number, loaded = true) {
    const t = setupTest();
    state.layerVisibility[t.layerId] = false;
    t.init();
    state.sourcesData[t.sourceKey] = pull(new Date(Date.now() - ageMs).toISOString());
    if (loaded) state.sourcesLoaded[t.sourceKey] = true;
    const utc = new Date().toISOString();
    const current = pull(utc);
    const fetchMock = vi.fn(async () => ({
      ok: true, json: async () => ({ type: 'FeatureCollection', generated_utc: utc, features: current }),
    }));
    vi.stubGlobal('fetch', fetchMock);
    const switchOn = () => {
      state.layerVisibility[t.layerId] = true;
      emit('layer:visibility', { id: t.layerId, visible: true });
    };
    return { t, current, fetchMock, switchOn };
  }

  it('a pull inside the cutoff is replaced by the current one', async () => {
    const { t, current, switchOn } = heldPull(2 * HOUR);
    switchOn();
    await vi.advanceTimersByTimeAsync(0);
    expect(state.sourcesData[t.sourceKey]).toEqual(current);
    expect(state.layerVisibility[t.layerId]).toBe(true);
  });

  it('a pull past the cutoff waits for the answer, and the current one is drawn with no dialog', async () => {
    const { t, current, switchOn } = heldPull(7 * HOUR);
    const dlg = document.getElementById(t.dialogId) as HTMLDialogElement;
    switchOn();
    await vi.advanceTimersByTimeAsync(0);
    expect(state.layerVisibility[t.layerId]).toBe(true);
    expect(t.src.setData.mock.lastCall![0].features).toEqual(current);
    expect(dlg.open).toBe(false);
  });

  it('the first load is left to ensureLayerData', async () => {
    const { fetchMock, switchOn } = heldPull(2 * HOUR, false);
    switchOn();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('a stale pull asks the feed before it warns', () => {
  const HOUR = 60 * 60_000;
  const pull = (utc: string) =>
    [{ type: 'Feature', properties: { generated_utc: utc }, geometry: null }] as unknown as GeoJSON.Feature[];
  const reply = (utc: string) =>
    ({ ok: true, json: async () => ({ type: 'FeatureCollection', generated_utc: utc, features: pull(utc) }) });

  afterEach(() => { vi.unstubAllGlobals(); });

  it('after "Keep disabled", a switch-on draws the fresh pull the feed now serves', async () => {
    const t = setupTest();
    t.init();
    state.sourcesData[t.sourceKey] = pull(new Date(Date.now() - 7 * HOUR).toISOString());
    state.sourcesLoaded[t.sourceKey] = true;
    fireLayerData(t.sourceKey);
    const dlg = document.getElementById(t.dialogId) as HTMLDialogElement;
    expect(dlg.open).toBe(true);
    document.getElementById(t.dismissId)!.click();

    const utc = new Date().toISOString();
    vi.stubGlobal('fetch', vi.fn(async () => reply(utc)));
    state.layerVisibility[t.layerId] = true;
    emit('layer:visibility', { id: t.layerId, visible: true });
    await vi.advanceTimersByTimeAsync(0);

    expect(state.layerVisibility[t.layerId]).toBe(true);
    expect(t.src.setData.mock.lastCall![0].features).toEqual(pull(utc));
    expect(dlg.open).toBe(false);
  });

  // A layer switched on over a pull that has passed the cutoff, the feed not answering until answer().
  async function switchedOnStale() {
    const t = setupTest();
    state.layerVisibility[t.layerId] = false;
    t.init();
    const utc = new Date().toISOString();
    const held = pull(utc);
    state.sourcesData[t.sourceKey] = held;
    state.sourcesLoaded[t.sourceKey] = true;
    let land!: (r: unknown) => void;
    vi.stubGlobal('fetch', vi.fn(() => new Promise((resolve) => { land = resolve; })));
    vi.setSystemTime(Date.now() + 7 * HOUR);
    state.layerVisibility[t.layerId] = true;
    emit('layer:visibility', { id: t.layerId, visible: true });
    await vi.advanceTimersByTimeAsync(0);
    const answer = async () => { land(reply(utc)); await vi.advanceTimersByTimeAsync(0); };
    const drawn = () => t.src.setData.mock.lastCall?.[0].features;
    const dlg = document.getElementById(t.dialogId) as HTMLDialogElement;
    return { t, held, answer, drawn, dlg };
  }

  it('draws nothing while the feed is silent, and warns at 10 s', async () => {
    const { t, held, drawn, dlg } = await switchedOnStale();
    expect(drawn()).toEqual([]);
    expect(state.sourcesData[t.sourceKey]).toBe(held);
    expect(state.layerVisibility[t.layerId]).toBe(true);
    expect(dlg.open).toBe(false);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(state.layerVisibility[t.layerId]).toBe(false);
    expect(dlg.open).toBe(true);
  });

  it('accepting fills the source again, and an unchanged answer leaves it filled', async () => {
    const { t, held, answer, drawn } = await switchedOnStale();
    await vi.advanceTimersByTimeAsync(10_000);
    document.getElementById(t.reenableId)!.click();
    expect(state.layerVisibility[t.layerId]).toBe(true);
    expect(drawn()).toEqual(held);
    await answer();
    expect(state.layerVisibility[t.layerId]).toBe(true);
    expect(drawn()).toEqual(held);
  });
});

describe('refetchLive (via the refresh-interval timer)', () => {
  it('successful fetch with a newer generated_utc calls setData, updates state, and emits layer:data', async () => {
    const t = setupTest();
    const initial = new Date(Date.now() - 30 * 60_000).toISOString();
    state.sourcesData[t.sourceKey] = [
      { type: 'Feature', properties: { generated_utc: initial }, geometry: null } as unknown as GeoJSON.Feature,
    ];
    const newer = new Date().toISOString();
    const payload = {
      type: 'FeatureCollection',
      generated_utc: newer,
      lines_date: '2026-10-03', sample: true, board: { heat_places: 2 },
      features: [{ type: 'Feature', properties: { generated_utc: newer }, geometry: null }],
    };
    const fetchMock = vi.fn(async () => ({ ok: true, json: async () => payload }));
    vi.stubGlobal('fetch', fetchMock);

    const dispatchSpy = vi.fn();
    on('layer:data', ({ id }) => { if (id === t.sourceKey) dispatchSpy(id); });

    t.init();
    await vi.advanceTimersByTimeAsync(t.refreshMs);

    expect(t.src.setData).toHaveBeenCalledTimes(1);
    expect(state.sourcesData[t.sourceKey]).toEqual(payload.features);
    expect(state.liveFcMeta[t.sourceKey]).toMatchObject({ generated_utc: newer, lines_date: '2026-10-03', sample: true, board: { heat_places: 2 } });
    expect(dispatchSpy).toHaveBeenCalledWith(t.sourceKey);
  });

  it('monotonic dedupe: a non-newer generated_utc does not call setData', async () => {
    const t = setupTest();
    const now = new Date().toISOString();
    state.sourcesData[t.sourceKey] = [
      { type: 'Feature', properties: { generated_utc: now }, geometry: null } as unknown as GeoJSON.Feature,
    ];
    const payload = {
      type: 'FeatureCollection',
      generated_utc: now,
      features: [{ type: 'Feature', properties: { generated_utc: now }, geometry: null }],
    };
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => payload })));

    t.init();
    await vi.advanceTimersByTimeAsync(t.refreshMs);

    expect(t.src.setData).not.toHaveBeenCalled();
  });

  it('a rejected fetch does not throw and leaves prior sourcesData intact', async () => {
    const t = setupTest();
    const initialFeatures = [
      { type: 'Feature', properties: { generated_utc: new Date().toISOString() }, geometry: null } as unknown as GeoJSON.Feature,
    ];
    state.sourcesData[t.sourceKey] = initialFeatures;
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('network down'); }));

    t.init();
    await expect(vi.advanceTimersByTimeAsync(t.refreshMs)).resolves.not.toThrow();

    expect(t.src.setData).not.toHaveBeenCalled();
    expect(state.sourcesData[t.sourceKey]).toBe(initialFeatures);
  });

  it('pruneExpired drops features before setData and sourcesData reflects the pruned list', async () => {
    const t = setupTest();
    const initial = new Date(Date.now() - 30 * 60_000).toISOString();
    state.sourcesData[t.sourceKey] = [
      { type: 'Feature', properties: { generated_utc: initial }, geometry: null } as unknown as GeoJSON.Feature,
    ];
    const newer = new Date().toISOString();
    const payload = {
      type: 'FeatureCollection',
      generated_utc: newer,
      features: [
        { type: 'Feature', properties: { generated_utc: newer, keep: true }, geometry: null },
        { type: 'Feature', properties: { generated_utc: newer, keep: false }, geometry: null },
      ],
    };
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => payload })));

    const pruneExpired = (features: GeoJSON.Feature[]) =>
      features.filter(f => (f.properties as { keep?: boolean })?.keep !== false);

    t.init({ pruneExpired });
    await vi.advanceTimersByTimeAsync(t.refreshMs);

    expect(state.sourcesData[t.sourceKey]).toHaveLength(1);
    const setDataArg = t.src.setData.mock.calls[0][0] as { features: GeoJSON.Feature[] };
    expect(setDataArg.features).toHaveLength(1);
  });
});

describe('a waking page', () => {
  const HOUR = 60 * 60_000;
  const pull = (utc: string) =>
    [{ type: 'Feature', properties: { generated_utc: utc }, geometry: null }] as unknown as GeoJSON.Feature[];

  afterEach(() => {
    delete (document as { visibilityState?: string }).visibilityState;
    vi.unstubAllGlobals();
  });

  const wakes = [
    ['on visibilitychange', async () => { document.dispatchEvent(new Event('visibilitychange')); }],
    ['after a clock jump with no event', async () => { await vi.advanceTimersByTimeAsync(1000); }],
  ] as const;

  // A fresh pull on screen, then the clock past the cutoff; the request stays
  // open until land() answers it with a pull stamped at that moment.
  function asleep() {
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    const t = setupTest();
    t.init();
    state.sourcesData[t.sourceKey] = pull(new Date().toISOString());
    state.sourcesLoaded[t.sourceKey] = true;
    fireLayerData(t.sourceKey);
    expect(state.layerVisibility[t.layerId]).toBe(true);
    let answer!: (reply: unknown) => void;
    const fetchMock = vi.fn(() => new Promise((resolve) => { answer = resolve; }));
    vi.stubGlobal('fetch', fetchMock);
    const land = async () => {
      const utc = new Date().toISOString();
      answer({ ok: true, json: async () => ({ type: 'FeatureCollection', generated_utc: utc, features: pull(utc) }) });
      await vi.advanceTimersByTimeAsync(0);
    };
    vi.setSystemTime(Date.now() + 7 * HOUR);
    const dlg = document.getElementById(t.dialogId) as HTMLDialogElement;
    return { t, fetchMock, land, dlg };
  }

  it.each(wakes)('asks the feed and takes a stale pull down %s', async (_name, wake) => {
    const { t, fetchMock, dlg } = asleep();
    await wake();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(t.src.setData.mock.lastCall![0].features).toEqual([]);
    expect(dlg.open).toBe(false);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(state.layerVisibility[t.layerId]).toBe(false);
    expect(dlg.open).toBe(true);
  });

  it('accepting after the fresh answer restores the layer and a later stale pull warns again', async () => {
    const { t, land, dlg } = asleep();
    document.dispatchEvent(new Event('visibilitychange'));
    expect(t.src.setData.mock.lastCall![0].features).toEqual([]);
    expect(dlg.open).toBe(false);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(state.layerVisibility[t.layerId]).toBe(false);
    expect(dlg.open).toBe(true);
    await land();
    document.getElementById(t.reenableId)!.click();
    expect(state.layerVisibility[t.layerId]).toBe(true);
    expect(dlg.open).toBe(false);
    vi.setSystemTime(Date.now() + 7 * HOUR);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(state.layerVisibility[t.layerId]).toBe(false);
    expect(dlg.open).toBe(true);
  });
});

describe('a layer switched off for old data', () => {
  const HOUR = 60 * 60_000;
  const pull = (utc: string) =>
    [{ type: 'Feature', properties: { generated_utc: utc }, geometry: null }] as unknown as GeoJSON.Feature[];

  afterEach(() => {
    delete (document as { visibilityState?: string }).visibilityState;
    vi.unstubAllGlobals();
  });

  // Catches the layer staying off although the feed is fresh again.
  it.each([
    ['at the next poll', (refreshMs: number) => vi.advanceTimersByTimeAsync(refreshMs)],
    ['when the page is shown again', async () => {
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(0);
    }],
  ])('returns drawn after "Keep disabled" %s', async (_name, pass) => {
    const t = setupTest();
    t.init();
    state.sourcesData[t.sourceKey] = pull(new Date(Date.now() - 7 * HOUR).toISOString());
    state.sourcesLoaded[t.sourceKey] = true;
    fireLayerData(t.sourceKey);
    const dlg = document.getElementById(t.dialogId) as HTMLDialogElement;
    document.getElementById(t.dismissId)!.click();
    expect(state.layerVisibility[t.layerId]).toBe(false);

    const utc = new Date().toISOString();
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true, json: async () => ({ type: 'FeatureCollection', generated_utc: utc, features: pull(utc) }),
    })));
    await pass(t.refreshMs);

    expect(state.layerVisibility[t.layerId]).toBe(true);
    expect(t.src.setData.mock.lastCall![0].features).toEqual(pull(utc));
    expect(dlg.open).toBe(false);
  });
});

const LIVE_CONFIGS = { WILDFIRE_LIVE, BOARD_LIVE, AHEAD_LIVE, NWS_LIVE };

describe('DOM-id drift-guard', () => {
  it('every id referenced by the wildfire/board/ahead/nws/odin staleness configs exists in the built, translated dialog', () => {
    // Other tests in this file reset document.body, so build each dialog from its config afresh.
    document.body.innerHTML = '';
    const feeds = [
      ...Object.entries(LIVE_CONFIGS).map(([name, cfg]) => [name.replace('_LIVE', '').toLowerCase(), cfg] as const),
      ['odin', ODIN_STALE] as const,
    ];
    for (const [feed, cfg] of feeds) {
      const dlg = staleDialog({ ...cfg, feed: feed as StaleDialogCfg['feed'] });
      for (const id of [cfg.ageElId, cfg.reenableId, cfg.dismissId]) {
        expect(dlg.querySelector(`#${id}`), `missing id="${id}" in #${cfg.dialogId}`).not.toBeNull();
      }
    }
  });
});

// The kill switch hides only the layers a config lists; a registry layer added
// on the same source but left out of layerIds would keep drawing stale data.
describe('live config layerIds', () => {
  for (const [name, cfg] of Object.entries(LIVE_CONFIGS)) {
    it(`${name}.layerIds is every registry layer on the ${cfg.sourceKey} source`, () => {
      const onSource = LAYERS.filter(l => layerSourceId(l.id) === cfg.sourceKey).map(l => l.id);
      expect([...cfg.layerIds].sort()).toEqual(onSource.sort());
    });
  }
});
