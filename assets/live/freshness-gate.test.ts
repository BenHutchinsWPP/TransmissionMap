// @vitest-environment jsdom
// The freshness gate through its public interface (a fake clock, an in-memory
// feed, no map), then the GeoJSON factory's request rules.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { freshnessGate, type GateConfig, type HeldPull } from './freshness-gate.js';
import { initLiveStaleness } from './live-staleness.js';
import { state } from '../state.js';
import { emit } from '../state-bus.js';
import { beginExperience, endExperienceLink, experienceIsDirty, noteUrlWrite } from '../experience-link.js';
import { setLayerVisibility } from '../visibility.js';

// setLayerVisibility()'s contract: state, a URL write of its own unless the
// caller writes, then 'layer:visibility' on the bus, all before it returns.
// Every 'url:write' is noted by the open story, as url-state.ts does.
vi.mock('../visibility.js', async () => {
  const { state } = await import('../state.js');
  const { emit, on } = await import('../state-bus.js');
  const { noteUrlWrite } = await import('../experience-link.js');
  let writes = 0;
  on('url:write', () => { noteUrlWrite(`write-${++writes}`); });
  return {
    setLayerVisibility: vi.fn((id: string, visible: boolean, writeUrl = true) => {
      state.layerVisibility[id] = visible;
      if (writeUrl) emit('url:write');
      emit('layer:visibility', { id, visible });
    }),
  };
});

// jsdom's HTMLDialogElement has no showModal/close.
if (!HTMLDialogElement.prototype.showModal) {
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) { this.open = true; };
}
if (!HTMLDialogElement.prototype.close) {
  HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) { this.open = false; };
}

const MIN = 60_000;
const HOUR = 60 * MIN;
const MAX_AGE = HOUR;

const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

let seq = 0;

// Each call has its own ids, so gates of earlier tests do not answer.
function ids() {
  const key = `gate-${++seq}`;
  const cfg = {
    dialogId: `${key}-dlg`, ageElId: `${key}-age`, reenableId: `${key}-yes`, dismissId: `${key}-no`,
  };
  document.body.innerHTML =
    `<dialog id="${cfg.dialogId}"><span id="${cfg.ageElId}"></span>` +
    `<button id="${cfg.reenableId}"></button><button id="${cfg.dismissId}"></button></dialog>`;
  const dlg = document.getElementById(cfg.dialogId) as HTMLDialogElement;
  return {
    key, cfg, dlg,
    ageText: () => document.getElementById(cfg.ageElId)!.textContent,
    accept: () => document.getElementById(cfg.reenableId)!.click(),
  };
}

function setup(extra: Partial<GateConfig> = {}) {
  const t = ids();
  const layers = [`${t.key}-a`, `${t.key}-b`];
  state.layerVisibility = { [layers[0]]: true, [layers[1]]: true };
  let pull: HeldPull | undefined;
  const clear = vi.fn();
  const draw = vi.fn();
  const gate = freshnessGate({
    ...t.cfg, layerIds: layers, maxAgeMs: MAX_AGE, held: () => pull, clear, draw, ...extra,
  });
  return {
    ...t, gate, layers, clear, draw,
    hold: (utc: string | undefined) => { pull = { utc }; },
    shown: () => layers.map(id => !!state.layerVisibility[id]),
  };
}

// A feed that is asked before the layers go off, holding a pull past the cutoff.
function asking(extra: Partial<GateConfig> = {}) {
  const ask = vi.fn();
  const t = setup({ ask, ...extra });
  t.hold(ago(2 * HOUR));
  return { ...t, ask };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-07-16T12:00:00Z'));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  endExperienceLink();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('what is blocked', () => {
  it('a pull past the cutoff goes off the map, with its age in the dialog', () => {
    const t = setup();
    t.hold(ago(3 * HOUR));
    t.gate.landed();
    expect(t.shown()).toEqual([false, false]);
    expect(t.clear).toHaveBeenCalled();
    expect(t.gate.mayDraw()).toBe(false);
    expect(t.dlg.open).toBe(true);
    expect(t.ageText()).toBe('3h 0m');
  });

  it('a pull without a time is blocked, and the dialog gives no age', () => {
    const t = setup();
    t.hold(undefined);
    t.gate.landed();
    expect(t.shown()).toEqual([false, false]);
    expect(t.gate.mayDraw()).toBe(false);
    expect(t.ageText()).toBe('—');
  });

  it.each([[11, false], [9, true]])('a pull dated %i min ahead may be drawn: %s', (ahead, drawn) => {
    const t = setup();
    t.hold(ago(-ahead * MIN));
    t.gate.landed();
    expect(t.gate.mayDraw()).toBe(drawn);
    expect(t.dlg.open).toBe(!drawn);
  });

  it('nothing pulled yet switches nothing off and warns of nothing', () => {
    const t = setup();
    t.gate.check();
    t.gate.landed();
    t.gate.settled();
    vi.advanceTimersByTime(MIN);
    expect(t.shown()).toEqual([true, true]);
    expect(t.dlg.open).toBeFalsy();
    expect(t.clear).not.toHaveBeenCalled();
  });

  it('with no covered layer on, an old pull is refused without a dialog', () => {
    const t = setup();
    state.layerVisibility = {};
    t.hold(ago(2 * HOUR));
    t.gate.landed();
    expect(t.clear).toHaveBeenCalled();
    expect(t.gate.mayDraw()).toBe(false);
    expect(t.dlg.open).toBeFalsy();
  });

  it('a further old pull landing while refused is not drawn', () => {
    const t = setup();
    t.hold(ago(3 * HOUR));
    t.gate.landed();
    t.hold(ago(2 * HOUR));
    t.gate.landed();
    expect(t.gate.mayDraw()).toBe(false);
    expect(t.draw).not.toHaveBeenCalled();
  });
});

describe('acceptance', () => {
  function accepted() {
    const t = setup();
    t.hold(ago(2 * HOUR));
    t.gate.landed();
    t.accept();
    return t;
  }

  it('survives later judging, and the pull is drawn', () => {
    const t = accepted();
    expect(t.draw).toHaveBeenCalled();
    t.gate.landed();
    t.gate.settled();
    vi.advanceTimersByTime(MIN);
    expect(t.shown()).toEqual([true, true]);
    expect(t.gate.mayDraw()).toBe(true);
    expect(t.gate.accepted()).not.toBeNull();
    expect(t.dlg.open).toBe(false);
  });

  it('ends with a fresh pull, so a later old one warns again', () => {
    const t = accepted();
    t.hold(ago(0));
    t.gate.landed();
    t.hold(ago(2 * HOUR));
    t.gate.landed();
    expect(t.shown()).toEqual([false, false]);
    expect(t.dlg.open).toBe(true);
  });

  it('of a pull that has turned fresh records nothing', () => {
    const t = setup();
    t.hold(ago(2 * HOUR));
    t.gate.landed();
    t.hold(ago(0));
    t.gate.landed();
    t.accept();
    expect(t.gate.accepted()).toBeNull();
    vi.advanceTimersByTime(MAX_AGE + MIN);
    expect(t.shown()).toEqual([false, false]);
    expect(t.dlg.open).toBe(true);
  });

  it('gives back only the layers the gate switched off', () => {
    const t = setup();
    state.layerVisibility[t.layers[1]] = false;
    t.hold(ago(2 * HOUR));
    t.gate.landed();
    t.accept();
    expect(t.shown()).toEqual([true, false]);
  });

  it('gives the same layers back after a request ended old under the open dialog', () => {
    const t = setup();
    t.hold(ago(2 * HOUR));
    t.gate.landed();
    t.gate.settled();
    t.accept();
    expect(t.shown()).toEqual([true, true]);
  });
});

describe('a feed that is asked first', () => {
  it('refuses the held pull before asking, and leaves the layers on', () => {
    const t = asking();
    t.ask.mockImplementation(() => {
      expect(t.gate.mayDraw()).toBe(false);
      expect(t.clear).toHaveBeenCalled();
    });
    t.gate.check();
    expect(t.ask).toHaveBeenCalledTimes(1);
    expect(t.shown()).toEqual([true, true]);
    expect(t.dlg.open).toBeFalsy();
  });

  it('judges on the answer', () => {
    const t = asking();
    t.gate.check();
    t.gate.settled();
    expect(t.shown()).toEqual([false, false]);
    expect(t.dlg.open).toBe(true);
  });

  it('judges the held pull after 10 s without an answer', () => {
    const t = asking();
    t.gate.check();
    vi.advanceTimersByTime(9_999);
    expect(t.dlg.open).toBeFalsy();
    vi.advanceTimersByTime(1);
    expect(t.shown()).toEqual([false, false]);
    expect(t.dlg.open).toBe(true);
  });

  it('re-arms and draws on a fresh answer after the 10 s', () => {
    const t = asking();
    t.gate.check();
    vi.advanceTimersByTime(10_000);
    t.hold(ago(0));
    t.gate.landed();
    t.gate.settled();
    expect(t.draw).toHaveBeenCalled();
    expect(t.gate.mayDraw()).toBe(true);
    t.accept();
    expect(t.shown()).toEqual([true, true]);
    expect(t.gate.accepted()).toBeNull();
  });

  it('does not warn on a pull landing while the answer is awaited', () => {
    const t = asking();
    t.gate.check();
    t.gate.landed();
    expect(t.shown()).toEqual([true, true]);
    expect(t.dlg.open).toBeFalsy();
  });

  it('asks again on a switch-on after an answer judged the pull old', async () => {
    const t = asking();
    t.gate.check();
    t.gate.settled();
    state.layerVisibility[t.layers[0]] = true;
    emit('layer:visibility', { id: t.layers[0], visible: true });
    await Promise.resolve();
    expect(t.ask).toHaveBeenCalledTimes(2);
    expect(t.shown()[0]).toBe(true);
  });
});

describe('layers the gate switched off, on a fresh pull', () => {
  // A gate whose old pull has switched its layers off, the dialog open.
  function switchedOff(extra: Partial<GateConfig> = {}) {
    const t = setup(extra);
    t.hold(ago(2 * HOUR));
    t.gate.landed();
    return { ...t, fresh: () => { t.hold(ago(0)); t.gate.landed(); } };
  }

  // Catches the dialog's promise going unkept, or the poll stopping before it can be kept.
  it('come back drawn, and the dialog closes', () => {
    const t = switchedOff();
    expect(t.shown()).toEqual([false, false]);
    expect(t.dlg.open).toBe(true);
    expect(t.gate.pollActive()).toBe(true);
    t.fresh();
    expect(t.shown()).toEqual([true, true]);
    expect(t.draw).toHaveBeenCalled();
    expect(t.dlg.open).toBe(false);
    expect(t.gate.pollActive()).toBe(true);
  });

  // Catches a layer the reader had off being switched on for them.
  it('do not include a layer that was off before', () => {
    const t = setup();
    state.layerVisibility[t.layers[1]] = false;
    t.hold(ago(2 * HOUR));
    t.gate.landed();
    t.hold(ago(0));
    t.gate.landed();
    expect(t.shown()).toEqual([true, false]);
  });

  // Catches the return overriding the reader's later choice.
  it('do not include a layer the reader has switched since', async () => {
    const t = switchedOff();
    setLayerVisibility(t.layers[0], true);
    setLayerVisibility(t.layers[0], false);
    await Promise.resolve();
    t.fresh();
    expect(t.shown()).toEqual([false, true]);
  });

  // Catches a return into a view the reader applied since.
  it('are forgotten when a view is applied', () => {
    const t = switchedOff();
    emit('view:applied');
    expect(t.gate.pollActive()).toBe(false);
    t.fresh();
    expect(t.shown()).toEqual([false, false]);
  });

  // Catches the return reading as the reader's edit of a story.
  it('leave an open story unmodified as they return', () => {
    beginExperience('story');
    noteUrlWrite('as the story left it');
    const t = switchedOff();
    t.fresh();
    expect(t.shown()).toEqual([true, true]);
    expect(experienceIsDirty()).toBe(false);
  });

  // Catches the return switching off a layer the reader opened in the same exclusive group.
  it('leave a rival of the same group on', () => {
    const t = setup({ layerIds: ['odin-outages'] });
    state.layerVisibility['odin-outages'] = true;
    t.hold(ago(2 * HOUR));
    t.gate.landed();
    expect(state.layerVisibility['odin-outages']).toBe(false);
    state.layerVisibility['fema-nri'] = true;
    t.hold(ago(0));
    t.gate.landed();
    expect(state.layerVisibility['odin-outages']).toBe(false);
    expect(state.layerVisibility['fema-nri']).toBe(true);
  });

  // Catches accepted layers being switched on a second time.
  it('do not include accepted layers', () => {
    const t = switchedOff();
    t.accept();
    t.fresh();
    const switchOns = vi.mocked(setLayerVisibility).mock.calls.filter(([id, on]) => t.layers.includes(id) && on);
    expect(switchOns).toHaveLength(2);
    expect(t.dlg.open).toBe(false);
  });
});

describe('an open story', () => {
  it('stays unmodified when the gate switches two layers off', () => {
    const t = setup();
    beginExperience('story');
    noteUrlWrite('as the story left it');
    t.hold(ago(2 * HOUR));
    t.gate.landed();
    expect(t.shown()).toEqual([false, false]);
    expect(experienceIsDirty()).toBe(false);
  });
});

describe('GeoJSON factory requests', () => {
  const pull = (utc: string) =>
    [{ type: 'Feature', properties: { generated_utc: utc }, geometry: null }] as unknown as GeoJSON.Feature[];
  const REFRESH = 5 * MIN;

  function factory() {
    const t = ids();
    const layer = `${t.key}-layer`;
    state.layerVisibility = { [layer]: true };
    state.sourcesData = {};
    state.liveFcMeta = {};
    const src = { setData: vi.fn() };
    state.map = { getSource: () => src } as unknown as typeof state.map;
    initLiveStaleness({
      ...t.cfg, sourceKey: t.key, layerIds: [layer], refreshMs: REFRESH, maxAgeMs: MAX_AGE,
      dataUrl: () => 'https://example.com/feed.json',
    });
    return { ...t, src };
  }

  const serve = (utc: string) => vi.stubGlobal('fetch', vi.fn(async () => ({
    ok: true, json: async () => ({ type: 'FeatureCollection', generated_utc: utc, features: pull(utc) }),
  })));

  it('a request without an answer is aborted after 2 min, and the next poll goes out', async () => {
    const signals: AbortSignal[] = [];
    const fetchMock = vi.fn((_url: string, init: RequestInit) => new Promise((_, reject) => {
      signals.push(init.signal!);
      init.signal!.addEventListener('abort', () => reject(new Error('aborted')));
    }));
    vi.stubGlobal('fetch', fetchMock);
    factory();
    await vi.advanceTimersByTimeAsync(REFRESH + 2 * MIN - 1);
    expect(signals[0].aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(signals[0].aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(REFRESH);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['unreadable', () => 'soon'],
    ['11 min ahead', () => ago(-11 * MIN - REFRESH)],
  ])('an answer whose time is %s does not replace a dated pull', async (_, stamp) => {
    const t = factory();
    const held = pull(ago(0));
    state.sourcesData[t.key] = held;
    serve(stamp());
    await vi.advanceTimersByTimeAsync(REFRESH);
    expect(state.sourcesData[t.key]).toBe(held);
    expect(t.src.setData).not.toHaveBeenCalled();
  });

  it('a current answer replaces a pull dated in the future', async () => {
    const t = factory();
    state.sourcesData[t.key] = pull(ago(-2 * HOUR));
    state.sourcesLoaded[t.key] = true;
    const now = ago(0);
    serve(now);
    emit('layer:visibility', { id: `${t.key}-layer`, visible: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(state.sourcesData[t.key]).toEqual(pull(now));
  });
});
