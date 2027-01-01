// ─── The solver slot ─────────────────────────────────────────────────────────
// Role: whether one of the pane's own solver calls is running. It counts the worker
//       calls not yet answered, so a cancel reaches the solver only while one of them
//       runs, and tells one listener when the count is back at 0: a macrotask later,
//       after the caller has handled its outcome. The worker call and its cancel are
//       passed in. Disposing it silences the listener and cancels what runs.
// Deps: route/route.ts and src/outcome.ts (types only).
// Consumers: ui-route.ts, cell-weight.ts.

import type { RouteRequest, RouteResult, RouteStep } from '../../route/route.js';
import type { Outcome } from '../../../src/outcome.js';

export interface SolveSlotDeps {
  route(req: RouteRequest, onStep?: (s: RouteStep) => void): Promise<Outcome<RouteResult>>;   // routeLine
  cancel(): void;                                                                             // cancelRoute
}

export interface SolveSlot {
  /** One of our calls is not answered yet. */
  readonly busy: boolean;
  run(req: RouteRequest, onStep?: (s: RouteStep) => void): Promise<Outcome<RouteResult>>;
  /** Cancels only while a call of ours runs. */
  cancel(): void;
  /** Sets the one idle listener. It can be called twice in a row. */
  onIdle(fn: () => void): void;
  dispose(): void;
}

export function createSolveSlot(deps: SolveSlotDeps): SolveSlot {
  let pending = 0;
  let closed = false;
  let idle: (() => void) | undefined;
  const cancel = () => { if (pending > 0) deps.cancel(); };
  return {
    get busy() { return pending > 0; },
    async run(req, onStep) {
      pending++;
      try { return await deps.route(req, onStep); } finally {
        pending--;
        // A macrotask later, so the caller has handled its outcome and a solve's result is in.
        if (pending === 0) setTimeout(() => { if (pending === 0 && !closed) idle?.(); }, 0);
      }
    },
    cancel,
    onIdle(fn) { idle = fn; },
    dispose() {
      closed = true;
      cancel();
    },
  };
}
