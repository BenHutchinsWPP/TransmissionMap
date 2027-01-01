// ─── Shown route tests ───────────────────────────────────────────────────────
// Role: each transition of shown-route.ts over a plain-data session: what it writes, what it
//       leaves alone, object identity across switches, and the staleness of exact crossings.
// Deps: ./shown-route.ts, route/route.ts and ui/route/tabs/types.ts (types only).

import { describe, it, expect } from 'vitest';
import { alternativesFound, lowestScore, showAlternative, solveLanded, startExact, weightArrived } from './shown-route.js';
import type { ExactCrossingsResult, RouteResult, WeightImage } from '../../route/route.js';
import type { RouteInputs, RouteSession } from './tabs/types.js';

const line = (...xs: number[]): GeoJSON.LineString => ({ type: 'LineString', coordinates: xs.map((x) => [x, 40]) });
const cost = (tribalMiles: number) => ({ tribalMiles }) as RouteResult['cost'];
const crossings = [{ kind: 'river' }] as unknown as NonNullable<RouteResult['profile']>['crossings'];
const image = (mode: 'route' | 'cost') => ({ mode }) as unknown as WeightImage;
const exactReply = { routes: ['r0'] } as unknown as ExactCrossingsResult;
const profile = { runs: [], samples: [], crossings: [] } as unknown as RouteResult['profile'];

const alt = (x: number, mi: number) => ({ path: line(-100, x), lengthMi: mi, cost: cost(mi / 10), crossings }) as unknown as NonNullable<RouteResult['alternatives']>[number];
const solved = (x: number, mi: number, extra: Partial<RouteResult> = {}): RouteResult =>
  ({ path: line(-100, x), lengthMi: mi, cost: cost(1), segments: [{}], tribalMiles: 1, profile, ...extra }) as unknown as RouteResult;
const withAlts = () => solved(-99, 50, { alternatives: [alt(-98, 60), alt(-97, 70)] });

const inputs = { presetId: 'p' } as RouteInputs;
const session = (result: RouteResult | null = null): RouteSession =>
  ({ inputs, result, resultInputs: null, previous: null, highlight: [] }) as unknown as RouteSession;
/** Stale values in every exact field, so a test can see them cleared. */
const dirtyExact = (s: RouteSession) => { s.exact = { ...exactReply, forPath: 'k' }; s.exactBusy = true; s.exactError = 'no'; };
const expectCleared = (s: RouteSession) => { expect(s.exact).toBeNull(); expect(s.exactBusy).toBe(false); expect(s.exactError).toBeNull(); };
const slim = (r: RouteResult) => ({ path: r.path, lengthMi: r.lengthMi, cost: r.cost });

describe('lowestScore', () => {
  it('is null, the shown result, or the kept one behind an alternative', () => {
    expect(lowestScore(session())).toBeNull();
    const b = withAlts(), s = session(b);
    expect(lowestScore(s)).toBe(b);
    showAlternative(s, 0);
    expect(s.result).not.toBe(b);
    expect(lowestScore(s)).toBe(b);
  });
});

describe('solveLanded', () => {
  it('shows the result and keeps the replaced one, slimmed, as previous', () => {
    const b = withAlts(), next = solved(-96, 80), s = session(b);
    showAlternative(s, 0);
    const shown = s.result!;
    dirtyExact(s);
    solveLanded(s, next, inputs, false);
    expect(s.result).toBe(next);
    expect(s.resultInputs).toBe(inputs);
    expect(s.previous).toStrictEqual(slim(shown));
    expect(s.fromAlt).toBeUndefined();
    expect(s.optimal).toBeUndefined();
    expectCleared(s);
  });

  it('has no previous when the ends moved, or on the first solve', () => {
    const s = session(withAlts());
    solveLanded(s, solved(-96, 80), inputs, true);
    expect(s.previous).toBeNull();
    const first = session();
    solveLanded(first, solved(-96, 80), inputs, false);
    expect(first.previous).toBeNull();
  });
});

describe('showAlternative', () => {
  it('shows the alternative and keeps the lowest-score result', () => {
    const img = image('route'), surface = { s: 0 } as unknown as RouteResult['surface'];
    const b = { ...withAlts(), weightImage: img, surface }, s = session(b);
    dirtyExact(s);
    expect(showAlternative(s, 0)).toBe(true);
    expect(s.result).toStrictEqual({
      path: line(-100, -98), lengthMi: 60, cost: cost(6), segments: [], tribalMiles: 6,
      profile: { runs: [], samples: [], crossings }, alternatives: b.alternatives, weightImage: img, surface,
    });
    expect(s.optimal).toBe(b);
    expect(s.fromAlt).toBe(1);
    expect(s.previous).toStrictEqual(slim(b));
    expectCleared(s);
  });

  it('gives no profile to an alternative without crossings', () => {
    const b = solved(-99, 50, { alternatives: [{ ...alt(-98, 60), crossings: undefined }] }), s = session(b);
    showAlternative(s, 0);
    expect(s.result!.profile).toBeUndefined();
  });

  it('keeps the numbering and the kept result over Alt 1, Alt 2 and back', () => {
    const b = withAlts(), s = session(b);
    showAlternative(s, 0);
    const a1 = s.result!;
    expect(showAlternative(s, 1)).toBe(true);
    const a2 = s.result!;
    expect(a2.lengthMi).toBe(70);
    expect(s.fromAlt).toBe(2);
    expect(s.optimal).toBe(b);
    expect(a2.alternatives).toBe(b.alternatives);
    expect(s.previous).toStrictEqual(slim(a1));
    dirtyExact(s);
    expect(showAlternative(s, -1)).toBe(true);
    expect(s.result).toBe(b);
    expect(s.fromAlt).toBeUndefined();
    expect(s.optimal).toBeUndefined();
    expect(s.previous).toStrictEqual(slim(a2));
    expectCleared(s);
  });

  it('does nothing, and says so, when there is nothing to switch to', () => {
    expect(showAlternative(session(), 0)).toBe(false);
    const b = withAlts(), s = session(b);
    s.exactError = 'no';
    expect(showAlternative(s, -1)).toBe(false);   // already on the lowest-score route
    expect(showAlternative(s, 2)).toBe(false);    // no such alternative
    expect(s.result).toBe(b);
    expect(s.previous).toBeNull();
    expect(s.exactError).toBe('no');
    showAlternative(s, 0);
    const a1 = s.result;
    s.exactError = 'no';
    expect(showAlternative(s, 0)).toBe(false);    // already shown
    expect(s.result).toBe(a1);
    expect(s.previous).toStrictEqual(slim(b));
    expect(s.exactError).toBe('no');
    expect(showAlternative(session(solved(-99, 50)), 0)).toBe(false);   // no alternatives
  });
});

describe('alternativesFound', () => {
  const found = { alternatives: [alt(-95, 90)], surface: { s: 1 }, altFound: 1, altSkipped: 'short' } as unknown as RouteResult;

  it('merges the four named fields into a copy of the lowest-score result and shows it', () => {
    const img = image('route'), b = withAlts(), s = session(b);
    b.weightImage = img;
    const before = { ...b };
    showAlternative(s, 0);
    const previous = s.previous;
    dirtyExact(s);
    alternativesFound(s, { ...found, path: line(1, 2), lengthMi: 999 } as RouteResult);
    expect(s.result).not.toBe(b);
    expect(s.result).toStrictEqual({ ...before, alternatives: found.alternatives, surface: found.surface, altFound: 1, altSkipped: 'short' });
    expect(b).toStrictEqual(before);
    expect(s.result!.path).toBe(b.path);
    expect(s.result!.lengthMi).toBe(50);
    expect(s.result!.weightImage).toBe(img);
    expect(s.fromAlt).toBeUndefined();
    expect(s.optimal).toBeUndefined();
    expect(s.previous).toBe(previous);
    expectCleared(s);
  });

  it('overwrites a field that is undefined in the new ones', () => {
    const s = session(solved(-99, 50, { altSkipped: 'old' } as unknown as Partial<RouteResult>));
    alternativesFound(s, {});
    expect(s.result!.altSkipped).toBeUndefined();
  });

  it('writes nothing without a result', () => {
    const s = session();
    s.exactError = 'no';
    alternativesFound(s, found);
    expect(s.result).toBeNull();
    expect(s.exactError).toBe('no');
  });
});

describe('weightArrived', () => {
  it('while an alternative is shown, puts the image on both and going back gives the same object', () => {
    const img = image('route'), b = withAlts(), s = session(b);
    showAlternative(s, 0);
    const a = s.result!;
    weightArrived(s, img);
    expect(s.result).toBe(a);
    expect(a.weightImage).toBe(img);
    expect(s.optimal).toBe(b);
    expect(b.weightImage).toBe(img);
    showAlternative(s, -1);
    expect(s.result).toBe(b);
  });

  it('copies only the shown result when it is `copyOf`, leaving the old object unwritten', () => {
    const img = image('route'), b = withAlts(), s = session(b);
    weightArrived(s, img, b);
    expect(s.result).not.toBe(b);
    expect(s.result!.weightImage).toBe(img);
    expect(b.weightImage).toBeUndefined();

    const t = session(withAlts()), kept = t.result!;
    showAlternative(t, 0);
    const a = t.result!;
    weightArrived(t, img, a);
    expect(t.result).not.toBe(a);
    expect(t.result!.weightImage).toBe(img);
    expect(a.weightImage).toBeUndefined();
    expect(t.optimal).toBe(kept);
    expect(kept.weightImage).toBe(img);
  });

  it('writes in place on a repaint, keeping both objects and the exact crossings', () => {
    const b = withAlts(), s = session(b);
    showAlternative(s, 0);
    const a = s.result!;
    dirtyExact(s);
    weightArrived(s, image('route'));
    const second = image('cost');
    weightArrived(s, second);
    expect(s.result).toBe(a);
    expect(s.optimal).toBe(b);
    expect(a.weightImage).toBe(second);
    expect(b.weightImage).toBe(second);
    expect(s.exactBusy).toBe(true);
  });

  it('does nothing without a result', () => {
    const s = session();
    weightArrived(s, image('route'));
    expect(s.result).toBeNull();
  });
});

describe('startExact', () => {
  const key = JSON.stringify([[[-100, 40], [-99, 40]], 50]);
  const ok = { ok: true as const, result: exactReply };

  it('is null without a result or a profile, and while busy', () => {
    expect(startExact(session())).toBeNull();
    const bare = session(solved(-99, 50, { profile: undefined }));
    expect(startExact(bare)).toBeNull();
    expect(bare.exactBusy).toBeUndefined();
    const s = session(withAlts());
    expect(startExact(s)).not.toBeNull();
    expect(startExact(s)).toBeNull();
  });

  it('marks busy, keeps the earlier reply, then keeps the new one under the path key', () => {
    const s = session(withAlts()), old = { ...exactReply, forPath: 'old' };
    s.exact = old;
    s.exactError = 'no';
    const settle = startExact(s)!;
    expect(s.exactBusy).toBe(true);
    expect(s.exactError).toBeNull();
    expect(s.exact).toBe(old);
    expect(settle(ok)).toBe(true);
    expect(s.exactBusy).toBe(false);
    expect(s.exact).toStrictEqual({ routes: ['r0'], forPath: key });
    expect(settle({ ok: false, reason: 'late' })).toBe(false);   // once per request
    expect(s.exactError).toBeNull();
  });

  it('records a refusal, but not a cancel', () => {
    const s = session(withAlts());
    expect(startExact(s)!({ ok: false, reason: 'too long' })).toBe(true);
    expect(s.exactError).toBe('too long');
    expect(s.exactBusy).toBe(false);
    expect(startExact(s)!({ ok: false, reason: 'cancelled' })).toBe(true);
    expect(s.exactError).toBeNull();
    expect(s.exactBusy).toBe(false);
  });

  it('drops a reply that lands after a new solve, also one with the same geometry', () => {
    for (const next of [solved(-96, 80), withAlts()]) {
      const s = session(withAlts()), settle = startExact(s)!;
      solveLanded(s, next, inputs, false);
      expect(settle(ok)).toBe(false);
      expectCleared(s);
    }
  });

  it('drops a reply while a newer request is pending', () => {
    const s = session(withAlts()), stale = startExact(s)!;
    solveLanded(s, withAlts(), inputs, false);
    const fresh = startExact(s)!;
    expect(stale(ok)).toBe(false);
    expect(s.exactBusy).toBe(true);
    expect(s.exact).toBeNull();
    expect(fresh(ok)).toBe(true);
    expect(s.exact).toStrictEqual({ routes: ['r0'], forPath: key });
  });

  it('drops a reply when the shown result was replaced by one of another path', () => {
    const s = session(withAlts()), settle = startExact(s)!;
    s.result = solved(-96, 80);
    expect(settle(ok)).toBe(false);
    expect(s.exactBusy).toBe(true);
    expect(s.exact).toBeUndefined();
  });
});
