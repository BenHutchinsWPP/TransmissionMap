// ─── The shown route ─────────────────────────────────────────────────────────
// Role: the transitions of a RouteSession's solved route: a solve landing, showing an
//       alternative and going back, new alternatives, the cell-weight image (one per
//       solve), and the exact crossings request with its staleness rule. Once the pane
//       has created its session, this is the writer of `result`, `resultInputs`, `previous`,
//       `fromAlt`, `optimal`, the `exact*` fields and the results' `weightImage`.
//       Synchronous, with no DOM and no map.
// Deps: route-format.ts (pathKey), ui/route/tabs/types.ts, route/route.ts and
//       src/outcome.ts (types only).
// Consumers: ui-route.ts, cell-weight.ts.

import type { ExactCrossingsResult, RouteResult, WeightImage } from '../../route/route.js';
import type { Outcome } from '../../../src/outcome.js';
import { pathKey } from './route-format.js';
import type { PreviousRoute, RouteInputs, RouteSession } from './tabs/types.js';

/** Only what the delta chip reads, so the replaced result's images and profile can be freed. */
const slimRoute = (r: RouteResult | null): PreviousRoute | null => (r ? { path: r.path, lengthMi: r.lengthMi, cost: r.cost } : null);

const exactRequests = new WeakMap<RouteSession, object>();
const clearExact = (s: RouteSession): void => { exactRequests.delete(s); s.exact = null; s.exactBusy = false; s.exactError = null; };

/** The solve behind the shown route: its lowest-score result. The same object before and after a wait means the same solve. */
export function lowestScore(s: RouteSession): RouteResult | null {
  return s.optimal ?? s.result;
}

/** A solve landed: `result` is shown, solved with `inputs`; `previous` is the route it replaces, or null when the ends moved.
 *  Clears the exact crossings; a reply still pending is dropped. */
export function solveLanded(s: RouteSession, result: RouteResult, inputs: RouteInputs, moved: boolean): void {
  s.previous = moved ? null : slimRoute(s.result);
  s.result = result;
  clearExact(s);
  s.fromAlt = undefined;
  s.optimal = undefined;
  s.resultInputs = inputs;
}

/** Show alternative `i` (0-based, as in the lowest-score result's list), or go back with i < 0. False: nothing changed, skip the redraw.
 *  `previous` becomes the route shown before. Clears the exact crossings; a reply still pending is dropped. */
export function showAlternative(s: RouteSession, i: number): boolean {
  const r = s.result, opt = lowestScore(s);
  if (!r || !opt) return false;
  if (i < 0) {
    if (!s.optimal) return false;
    s.result = opt;
    clearExact(s);
    s.fromAlt = s.optimal = undefined;
  } else {
    const alt = opt.alternatives?.[i];
    if (!alt || s.fromAlt === i + 1) return false;
    // The lowest-score result's alternatives stay as they are (numbering kept); otherRoutes()
    // lists them without the shown one, and the lowest-score route as "Lowest routing score".
    s.result = {
      ...opt, path: alt.path, lengthMi: alt.lengthMi, cost: alt.cost, segments: [], tribalMiles: alt.cost.tribalMiles,
      profile: alt.crossings ? { runs: [], samples: [], crossings: alt.crossings } : undefined,
    };
    clearExact(s);
    s.optimal = opt;
    s.fromAlt = i + 1;
  }
  s.previous = slimRoute(r);
  return true;
}

/** New alternatives for the shown solve: merged into a copy of the lowest-score result, which is shown. `previous` stays.
 *  Clears the exact crossings; a reply still pending is dropped. */
export function alternativesFound(s: RouteSession, found: Pick<RouteResult, 'alternatives' | 'surface' | 'altFound' | 'altSkipped'>): void {
  const base = lowestScore(s);
  if (!base) return;
  const { alternatives, surface, altFound, altSkipped } = found;
  s.result = { ...base, alternatives, surface, altFound, altSkipped };
  clearExact(s);
  s.fromAlt = s.optimal = undefined;
}

/** The solve's one weight image, written in place on the shown and the lowest-score result; the shown one is copied instead when it is `copyOf`. */
export function weightArrived(s: RouteSession, img: WeightImage, copyOf?: RouteResult | null): void {
  const r = s.result;
  if (!r) return;
  if (s.optimal) s.optimal.weightImage = img;   // in place: going back gives the same object
  if (r === copyOf) s.result = { ...r, weightImage: img };
  else r.weightImage = img;
}

/** Exact crossings of the shown result asked for: marks them busy. Null: no profile, or already busy.
 *  Call the returned function once with the reply; false: the reply is stale and nothing changed. */
export function startExact(s: RouteSession): ((out: Outcome<ExactCrossingsResult>) => boolean) | null {
  const r = s.result;
  if (!r?.profile || s.exactBusy) return null;
  const key = pathKey(r.path, r.lengthMi);
  const token = {};
  exactRequests.set(s, token);
  s.exactBusy = true;
  s.exactError = null;
  return (out) => {
    const now = s.result;
    if (!now || exactRequests.get(s) !== token || pathKey(now.path, now.lengthMi) !== key || !s.exactBusy) return false;
    s.exactBusy = false;
    if (out.ok) s.exact = { ...out.result, forPath: key };
    else if (out.reason !== 'cancelled') s.exactError = out.reason;
    return true;
  };
}
