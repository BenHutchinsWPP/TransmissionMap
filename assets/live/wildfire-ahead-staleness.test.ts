// @vitest-environment jsdom
// The Near-term layer's feed: an ended warning leaves the rows and the map by itself and is announced once, its kill
// switch has its own dialog and acceptance beside the Wildfire table's, it polls every 5 min, and a production build
// has neither dialog nor poll.
// Deps: ./wildfire-ahead-staleness.js and ./wildfire-board-staleness.js over the real factory, fresh modules per test;
//       visibility.js mocked; fetch stubbed (the file's name ends in .gz, so a reply is gzipped).
import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const HOUR = 3_600_000;
const MIN = 60_000;
const AHEAD = 'wildfire-ahead';
const BOARD = 'wildfire-board';

HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) { this.open = true; };
HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) { this.open = false; };

const NOW = new Date('2026-07-16T12:00:00Z');
const ago = (hours: number) => new Date(Date.now() - hours * HOUR).toISOString();
const inMin = (min: number) => new Date(Date.now() + min * MIN).toISOString();
const row = (alert_id: string, ends_utc?: string | null): GeoJSON.Feature =>
  ({ type: 'Feature', geometry: null as never, properties: { alert_id, ends_utc } });
const click = (id: string) => document.getElementById(id)!.click();
const openDialogs = () => [...document.querySelectorAll('dialog')].filter(d => d.open).map(d => d.id);
const settle = () => new Promise(resolve => setTimeout(resolve, 50));

async function start(on: string[]) {
  vi.resetModules();
  const { state } = await import('../state.js');
  const bus = await import('../state-bus.js');
  vi.doMock('../visibility.js', () => ({
    setLayerVisibility: (id: string, visible: boolean) => {
      state.layerVisibility[id] = visible;
      bus.emit('layer:visibility', { id, visible });
    },
  }));
  const { initAheadStaleness } = await import('./wildfire-ahead-staleness.js');
  const { initBoardStaleness } = await import('./wildfire-board-staleness.js');
  const setData = vi.fn();
  state.map = { getSource: () => ({ setData }) } as unknown as typeof state.map;
  state.layerVisibility = Object.fromEntries(on.map(id => [id, true]));
  state.sourcesData = {};
  state.liveFcMeta = {};
  initBoardStaleness();
  initAheadStaleness();
  const announced = { times: 0 };
  bus.on('layer:data', ({ id }) => {
    if (id !== AHEAD) return;
    // A runaway announcement ends here: without rows there is nothing to prune, so the count fails the test.
    if (++announced.times > 20) delete state.sourcesData[AHEAD];
  });
  // A file of this age lands for the source, as the first load puts it there.
  const land = (source: string, hours: number, features: GeoJSON.Feature[] = []) => {
    state.sourcesData[source] = features;
    state.liveFcMeta[source] = { generated_utc: ago(hours) };
    state.sourcesLoaded[source] = true;
    bus.emit('layer:data', { id: source });
  };
  const ids = () => (state.sourcesData[AHEAD] as GeoJSON.Feature[]).map(f => f.properties!.alert_id);
  const visible = () => Object.keys(state.layerVisibility).filter(id => state.layerVisibility[id]).sort();
  return { state, land, ids, visible, setData, announced };
}

const fetched = vi.fn();
let served: () => object;
beforeEach(() => {
  document.body.innerHTML = '';
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
  vi.setSystemTime(NOW);
  fetched.mockReset();
  served = () => ({ type: 'FeatureCollection', features: [] });
  vi.stubGlobal('fetch', async (url: string) => {
    fetched(url);
    const text = JSON.stringify(served());
    return new Response(url.endsWith('.gz') ? gzipSync(text) : text);
  });
});
afterEach(() => {
  vi.doUnmock('../visibility.js');
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe('a warning that has ended', () => {
  it('leaves the rows and the map between polls, announced once', async () => {
    const { land, ids, setData, announced } = await start([AHEAD]);
    land(AHEAD, 0, [row('soon', inMin(1.5)), row('later', inMin(600))]);
    await settle();
    expect(announced.times).toBe(1);   // the landing itself
    vi.advanceTimersByTime(MIN);
    await settle();
    expect(ids()).toEqual(['soon', 'later']);
    expect(announced.times).toBe(1);

    vi.advanceTimersByTime(MIN);
    await settle();
    expect(ids()).toEqual(['later']);
    expect(setData).toHaveBeenCalledTimes(1);
    expect(setData.mock.calls[0][0].features.map((f: GeoJSON.Feature) => f.properties!.alert_id)).toEqual(['later']);
    expect(announced.times).toBe(2);

    for (let i = 0; i < 2; i++) {
      vi.advanceTimersByTime(MIN);
      await settle();
    }
    expect(announced.times).toBe(2);
    expect(setData).toHaveBeenCalledTimes(1);
    expect(fetched).not.toHaveBeenCalled();
  });

  it('keeps a row with no readable end, and drops one ended in a landing file', async () => {
    const { land, ids } = await start([AHEAD]);
    land(AHEAD, 0, [row('none', null), row('absent'), row('words', 'soon'), row('now', inMin(0)), row('past', inMin(-1)), row('open', inMin(60))]);
    await settle();
    expect(ids()).toEqual(['none', 'absent', 'words', 'open']);
  });

  it('is dropped from a polled file', async () => {
    const { land, ids, setData } = await start([AHEAD]);
    land(AHEAD, 1);
    served = () => ({ type: 'FeatureCollection', generated_utc: ago(0), features: [row('past', inMin(-1)), row('open', inMin(60)), row('none', null)] });
    vi.advanceTimersByTime(5 * MIN);
    await vi.waitFor(() => expect(ids()).toEqual(['open', 'none']));
    expect(setData.mock.lastCall![0].features).toHaveLength(2);
  });
});

describe('the Near-term list past its cut-off', () => {
  it('goes off past 3 h with its own dialog, and stays on at 2.9 h', async () => {
    const { land, visible } = await start([AHEAD]);
    land(AHEAD, 2.9);
    expect(visible()).toEqual([AHEAD]);
    expect(openDialogs()).toEqual([]);
    land(AHEAD, 3.1);
    expect(visible()).toEqual([]);
    expect(openDialogs()).toEqual(['aheadStaleDialog']);
    expect(document.getElementById('aheadStaleAge')!.textContent).toBe('3h 6m');
    click('aheadStaleDismiss');
    expect(openDialogs()).toEqual([]);
    expect(visible()).toEqual([]);
  });

  it('is accepted apart from the Wildfire table when both are old', async () => {
    const { land, visible } = await start([AHEAD, BOARD]);
    land(BOARD, 7);
    land(AHEAD, 4);
    expect(visible()).toEqual([]);
    expect(openDialogs()).toEqual(['boardStaleDialog', 'aheadStaleDialog']);

    click('aheadStaleReenable');
    await Promise.resolve();
    expect(visible()).toEqual([AHEAD]);
    expect(openDialogs()).toEqual(['boardStaleDialog']);

    click('boardStaleReenable');
    await Promise.resolve();
    expect(visible()).toEqual([AHEAD, BOARD]);
    expect(openDialogs()).toEqual([]);
  });
});

describe('the Near-term poll', () => {
  it('asks every 5 min and takes a newer file', async () => {
    const { land, ids, state } = await start([AHEAD]);
    land(AHEAD, 1);
    const newer = ago(-5 / 60);
    served = () => ({ type: 'FeatureCollection', generated_utc: newer, features: [row('new', inMin(60))] });
    vi.advanceTimersByTime(4 * MIN);
    expect(fetched).not.toHaveBeenCalled();
    vi.advanceTimersByTime(MIN);
    expect(fetched.mock.calls).toEqual([[expect.stringMatching(/wildfire_ahead\.geojson\.gz$/)]]);
    await vi.waitFor(() => expect(ids()).toEqual(['new']));
    expect(state.liveFcMeta[AHEAD].generated_utc).toBe(newer);
    vi.advanceTimersByTime(5 * MIN);
    expect(fetched).toHaveBeenCalledTimes(2);
  });
});

describe('in a production build', () => {
  it('has no dialog and no poll, also when a link names the layer', async () => {
    vi.stubEnv('DEV', false);
    const { land, visible } = await start([AHEAD]);
    land(AHEAD, 7);
    vi.advanceTimersByTime(HOUR);
    expect(document.getElementById('aheadStaleDialog')).toBeNull();
    expect(visible()).toEqual([AHEAD]);
    expect(fetched).not.toHaveBeenCalled();
  });
});
