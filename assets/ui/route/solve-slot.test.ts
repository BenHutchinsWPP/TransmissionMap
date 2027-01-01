// Tests for the solver slot: cancel only while a call runs, busy over overlapping
// calls, when the idle listener is called, and dispose.
// Deps: solve-slot.js.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createSolveSlot, type SolveSlot } from './solve-slot.js';
import type { RouteRequest, RouteResult, RouteStep } from '../../route/route.js';
import type { Outcome } from '../../../src/outcome.js';

type Call = { req: RouteRequest; res: (o: Outcome<RouteResult>) => void; rej: (e: Error) => void };

const REQ = {} as RouteRequest;
const DONE = { ok: true, result: {} } as unknown as Outcome<RouteResult>;

let calls: Call[];
let slot: SolveSlot;
const route = vi.fn((req: RouteRequest, _onStep?: (s: RouteStep) => void) =>
  new Promise<Outcome<RouteResult>>((res, rej) => calls.push({ req, res, rej })));
const cancel = vi.fn(() => { for (const c of calls) c.res({ ok: false, reason: 'cancelled' }); });
const idle = vi.fn();
const flush = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
  calls = [];
  route.mockClear();
  cancel.mockClear();
  idle.mockReset();
  slot = createSolveSlot({ route, cancel });
  slot.onIdle(idle);
});
afterEach(() => { vi.useRealTimers(); });

describe('solve slot', () => {
  it('cancels only while a call of ours runs', async () => {
    slot.cancel();
    expect(cancel).not.toHaveBeenCalled();
    const out = slot.run(REQ);
    slot.cancel();
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(await out).toEqual({ ok: false, reason: 'cancelled' });
    slot.cancel();
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('calls the solver in the same tick and passes onStep on', () => {
    const onStep = vi.fn();
    void slot.run(REQ, onStep);
    expect(route).toHaveBeenCalledWith(REQ, onStep);
    expect(slot.busy).toBe(true);
  });

  it('stays busy while a new call follows a cancelled one', async () => {
    void slot.run(REQ);
    slot.cancel();
    const second = slot.run(REQ);
    await flush();
    expect(slot.busy).toBe(true);
    expect(idle).not.toHaveBeenCalled();
    calls[1].res(DONE);
    await second;
    expect(slot.busy).toBe(false);
    await flush();
    expect(idle).toHaveBeenCalledTimes(1);
  });

  it('calls idle once, after the caller has continued', async () => {
    const log: string[] = [];
    idle.mockImplementation(() => log.push('idle'));
    const caller = (async () => { await slot.run(REQ); log.push('caller'); })();
    calls[0].res(DONE);
    await caller;
    await flush();
    expect(log).toEqual(['caller', 'idle']);
  });

  it('does not call idle when a new call starts before the timer', async () => {
    const first = slot.run(REQ);
    calls[0].res(DONE);
    await first;
    void slot.run(REQ);
    await flush();
    expect(idle).not.toHaveBeenCalled();
  });

  it('counts a rejected call down', async () => {
    const out = slot.run(REQ);
    calls[0].rej(new Error('worker'));
    await expect(out).rejects.toThrow('worker');
    expect(slot.busy).toBe(false);
    await flush();
    expect(idle).toHaveBeenCalledTimes(1);
  });

  it('calls nobody after dispose, also for a call that settles later', async () => {
    const done = slot.run(REQ);
    calls[0].res(DONE);
    await done;                 // the idle timer is armed
    slot.dispose();
    await flush();
    cancel.mockImplementationOnce(() => {});
    const late = slot.run(REQ);
    calls[1].res(DONE);
    await late;
    await flush();
    expect(idle).not.toHaveBeenCalled();
  });

  it('cancels a running call on dispose, and cancel still works after it', async () => {
    void slot.run(REQ);
    slot.dispose();
    expect(cancel).toHaveBeenCalledTimes(1);
    await flush();
    void slot.run(REQ);
    slot.cancel();
    expect(cancel).toHaveBeenCalledTimes(2);
    await flush();
    expect(idle).not.toHaveBeenCalled();
  });
});
