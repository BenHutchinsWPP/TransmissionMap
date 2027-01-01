// @vitest-environment jsdom
// The shared live-feed poll loop: the interval runs only while active, and a
// return to the page (visibilitychange → visible, bfcache pageshow) refetches
// at once unless the last run was within the return gap.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { pollWhileVisible } from './live-poll.js';

const show = () => {
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
};
const pageshow = (persisted: boolean) =>
  window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted }));

describe('pollWhileVisible', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('runs on the interval only while active', () => {
    let on = false;
    const run = vi.fn();
    pollWhileVisible({ intervalMs: 1000, active: () => on, run });
    vi.advanceTimersByTime(3000);
    expect(run).not.toHaveBeenCalled();
    on = true;
    vi.advanceTimersByTime(2000);
    expect(run).toHaveBeenCalledTimes(2);
    on = false;
    show();
    pageshow(true);
    expect(run).toHaveBeenCalledTimes(2);   // inactive: no return-to-page run either
  });

  it('refetches on return to the page only after the return gap', () => {
    const run = vi.fn();
    pollWhileVisible({ intervalMs: 10 * 60_000, active: () => true, run, returnGapMs: 60_000 });
    show();
    expect(run).toHaveBeenCalledTimes(1);   // first return: nothing ran yet
    vi.advanceTimersByTime(30_000);
    show();
    expect(run).toHaveBeenCalledTimes(1);   // within the gap
    vi.advanceTimersByTime(31_000);
    show();
    expect(run).toHaveBeenCalledTimes(2);   // past the gap
  });

  it('counts an interval run toward the return gap', () => {
    const run = vi.fn();
    pollWhileVisible({ intervalMs: 5 * 60_000, active: () => true, run });
    vi.advanceTimersByTime(5 * 60_000);
    expect(run).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(10_000);
    show();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('refetches on a bfcache restore (pageshow persisted) only', () => {
    const run = vi.fn();
    pollWhileVisible({ intervalMs: 10 * 60_000, active: () => true, run });
    pageshow(false);
    expect(run).not.toHaveBeenCalled();
    pageshow(true);
    expect(run).toHaveBeenCalledTimes(1);
  });
});

describe('pollWhileVisible onWake', () => {
  const HOURLY = 60 * 60_000;
  const visibility = (value: 'visible' | 'hidden') =>
    Object.defineProperty(document, 'visibilityState', { value, configurable: true });
  // As after a sleep: the clock moves, no timer has run.
  const jump = (ms: number) => vi.setSystemTime(Date.now() + ms);

  beforeEach(() => { vi.useFakeTimers(); visibility('visible'); });
  afterEach(() => {
    vi.useRealTimers();
    delete (document as { visibilityState?: string }).visibilityState;
  });

  function poll(active = () => true) {
    const calls: string[] = [];
    pollWhileVisible({
      intervalMs: HOURLY, active,
      run: () => { calls.push('run'); }, onWake: () => { calls.push('wake'); },
    });
    return calls;
  }

  it.each([
    ['visibilitychange', show],
    ['a bfcache restore', () => pageshow(true)],
    ['a clock jump', () => { jump(11_000); vi.advanceTimersByTime(1000); }],
  ])('runs after run on %s', (_name, wake) => {
    const calls = poll();
    wake();
    expect(calls).toEqual(['run', 'wake']);
  });

  it('runs when the return gap skips the request', () => {
    const calls = poll();
    show();
    vi.advanceTimersByTime(30_000);
    show();
    expect(calls).toEqual(['run', 'wake', 'wake']);
  });

  it('does not run on the interval', () => {
    const calls = poll();
    vi.advanceTimersByTime(HOURLY);
    expect(calls).toEqual(['run']);
  });

  it('does not run on a clock jump while the page is hidden, nor on being visible after it', () => {
    const calls = poll();
    visibility('hidden');
    jump(HOURLY / 2);
    vi.advanceTimersByTime(1000);
    visibility('visible');
    vi.advanceTimersByTime(1000);
    expect(calls).toEqual([]);
  });

  it('does not run on a 5 s clock gap', () => {
    const calls = poll();
    jump(5000);
    vi.advanceTimersByTime(1000);
    expect(calls).toEqual([]);
  });

  it('does not run while inactive', () => {
    const calls = poll(() => false);
    show();
    pageshow(true);
    jump(11_000);
    vi.advanceTimersByTime(1000);
    expect(calls).toEqual([]);
  });

  it('without onWake a clock jump sends nothing', () => {
    const run = vi.fn();
    pollWhileVisible({ intervalMs: HOURLY, active: () => true, run });
    jump(11_000);
    vi.advanceTimersByTime(1000);
    expect(run).not.toHaveBeenCalled();
  });
});
