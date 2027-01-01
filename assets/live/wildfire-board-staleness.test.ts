// @vitest-environment jsdom
// The Wildfire table's kill switch beside the fire feed's: each has its own dialog and its own acceptance, a file
// that ages out later asks again, a poll never swaps a newer file for an older one, and a production build has
// neither dialog nor poll.
// Deps: ./wildfire-board-staleness.js and ./wildfire-staleness.js over the real factory, fresh modules per test;
//       visibility.js mocked; fetch stubbed (the file's name ends in .gz, so a reply is gzipped).
import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const HOUR = 3_600_000;
const BOARD = 'wildfire-board';
const FIRES = ['wildfire-live', 'wildfire-smoke', 'wildfire-incidents'];

HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) { this.open = true; };
HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) { this.open = false; };

const NOW = new Date('2026-07-16T12:00:00Z');
const ago = (hours: number) => new Date(Date.now() - hours * HOUR).toISOString();
const click = (id: string) => document.getElementById(id)!.click();
const openDialogs = () => [...document.querySelectorAll('dialog')].filter(d => d.open).map(d => d.id);

async function start(on: string[]) {
  vi.resetModules();
  const { state } = await import('../state.js');
  const { emit } = await import('../state-bus.js');
  vi.doMock('../visibility.js', () => ({
    setLayerVisibility: (id: string, visible: boolean) => {
      state.layerVisibility[id] = visible;
      emit('layer:visibility', { id, visible });
    },
  }));
  const { initBoardStaleness } = await import('./wildfire-board-staleness.js');
  const { initWildfireStaleness } = await import('./wildfire-staleness.js');
  const setData = vi.fn();
  state.map = { getSource: () => ({ setData }) } as unknown as typeof state.map;
  state.layerVisibility = Object.fromEntries(on.map(id => [id, true]));
  state.sourcesData = {};
  state.liveFcMeta = {};
  initWildfireStaleness();
  initBoardStaleness();
  // A file of this age lands for the source, as the first load puts it there.
  const land = (source: string, hours: number) => {
    state.sourcesData[source] = [];
    state.liveFcMeta[source] = { generated_utc: ago(hours) };
    state.sourcesLoaded[source] = true;
    emit('layer:data', { id: source });
  };
  const visible = () => Object.keys(state.layerVisibility).filter(id => state.layerVisibility[id]).sort();
  return { state, land, visible, setData };
}

const fetched = vi.fn();
const read = vi.spyOn(Response.prototype, 'json');
let served: (url: string) => object;
beforeEach(() => {
  document.body.innerHTML = '';
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
  vi.setSystemTime(NOW);
  fetched.mockReset();
  read.mockClear();
  served = () => ({ type: 'FeatureCollection', features: [] });
  vi.stubGlobal('fetch', async (url: string) => {
    fetched(url);
    const text = JSON.stringify(served(url));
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

// Until the feed has taken or refused the nth reply. A gzipped reply is unpacked outside the event loop, so no fixed
// time covers it; the turn after the read lets the feed act on it.
async function replyHandled(n: number) {
  await vi.waitFor(() => expect(read.mock.settledResults.map(r => r.type)).toEqual(Array(n).fill('fulfilled')), 4000);
  await new Promise(resolve => setTimeout(resolve, 0));
}

describe('the Wildfire table past its cut-off', () => {
  it('goes off alone, with its own dialog and age, and leaves the fire layers on', async () => {
    const { land, visible } = await start([BOARD, ...FIRES]);
    land('wildfire-live', 1);
    land(BOARD, 7);
    expect(visible()).toEqual([...FIRES].sort());
    expect(openDialogs()).toEqual(['boardStaleDialog']);
    expect(document.getElementById('boardStaleAge')!.textContent).toBe('7h 0m');
    click('boardStaleDismiss');
    expect(openDialogs()).toEqual([]);
    expect(visible()).toEqual([...FIRES].sort());
  });

  it('stays on up to 6 h', async () => {
    const { land, visible } = await start([BOARD]);
    land(BOARD, 5.9);
    expect(visible()).toEqual([BOARD]);
    expect(openDialogs()).toEqual([]);
  });

  it('is accepted apart from the fire feed when both are old', async () => {
    const { land, visible } = await start([BOARD, ...FIRES]);
    land('wildfire-live', 7);
    land(BOARD, 7);
    expect(visible()).toEqual([]);
    expect(openDialogs()).toEqual(['wildfireStaleDialog', 'boardStaleDialog']);

    click('boardStaleReenable');
    await Promise.resolve();
    expect(visible()).toEqual([BOARD]);
    expect(openDialogs()).toEqual(['wildfireStaleDialog']);

    click('wildfireStaleReenable');
    await Promise.resolve();
    expect(visible()).toEqual([BOARD, ...FIRES].sort());
    expect(openDialogs()).toEqual([]);
  });

  it('asks again when a file that came in fresh ages out later', async () => {
    const { land, visible } = await start([BOARD]);
    served = () => { throw new Error('offline'); };
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    land(BOARD, 7);
    click('boardStaleReenable');
    vi.advanceTimersByTime(2 * 60_000);
    expect(visible()).toEqual([BOARD]);   // accepted: no second question about the same file

    land(BOARD, 0);
    vi.advanceTimersByTime(6 * HOUR);
    expect(openDialogs()).toEqual([]);
    vi.advanceTimersByTime(60_000);
    await new Promise(resolve => setTimeout(resolve, 0));   // the feed is asked first; it answers that it is offline
    expect(visible()).toEqual([]);
    expect(openDialogs()).toEqual(['boardStaleDialog']);
  });
});

describe('the Wildfire table\'s poll', () => {
  const row = { type: 'Feature', geometry: null, properties: { fire_id: 'new' } };

  it.each([['a newer file replaces the one held', 0, 1], ['an older file does not', 3, 0]])('every 15 min: %s', async (_name, hours, times) => {
    const { land, state, setData } = await start([BOARD]);
    land(BOARD, 1);
    const held = state.liveFcMeta[BOARD].generated_utc;
    served = () => ({ type: 'FeatureCollection', generated_utc: ago(hours), features: [row] });
    vi.advanceTimersByTime(14 * 60_000);
    expect(fetched).not.toHaveBeenCalled();
    vi.advanceTimersByTime(60_000);
    expect(fetched.mock.calls).toEqual([[expect.stringMatching(/wildfire_board\.geojson\.gz$/)]]);
    await replyHandled(1);
    expect(setData).toHaveBeenCalledTimes(times);
    expect(state.sourcesData[BOARD]).toEqual(times ? [row] : []);
    expect(state.liveFcMeta[BOARD].generated_utc === held).toBe(!times);
  });
});

describe('a poll reply that is no feed file', () => {
  it.each<[string, object]>([
    ['an empty object', {}], ['a list without a time', { type: 'FeatureCollection', features: [] }],
    ['an error body', { error: 'x' }], ['a time without a list', { generated_utc: '2026-07-16T12:10:00Z' }],
  ])('%s leaves the rows and their time, and the next good file is taken', async (_name, reply) => {
    const { land, state, setData } = await start([BOARD]);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    land(BOARD, 1);
    const held = [{ type: 'Feature', geometry: null, properties: { fire_id: 'held' } }];
    state.sourcesData[BOARD] = held;
    const meta = state.liveFcMeta[BOARD];
    served = () => reply;
    vi.advanceTimersByTime(15 * 60_000);
    await replyHandled(1);
    expect(fetched).toHaveBeenCalledTimes(1);
    expect(setData).not.toHaveBeenCalled();
    expect(state.sourcesData[BOARD]).toBe(held);
    expect(state.liveFcMeta[BOARD]).toBe(meta);

    served = () => ({ type: 'FeatureCollection', generated_utc: ago(0), features: [] });
    vi.advanceTimersByTime(15 * 60_000);
    await replyHandled(2);
    expect(setData).toHaveBeenCalledTimes(1);
  });
});

describe('in a production build', () => {
  it('has no dialog and no poll, also when a link names the layer', async () => {
    vi.stubEnv('DEV', false);
    const { land, visible } = await start([BOARD]);
    land(BOARD, 7);
    vi.advanceTimersByTime(HOUR);
    expect(document.getElementById('boardStaleDialog')).toBeNull();
    expect(document.getElementById('wildfireStaleDialog')).not.toBeNull();
    expect(visible()).toEqual([BOARD]);
    expect(fetched).not.toHaveBeenCalled();
  });
});
