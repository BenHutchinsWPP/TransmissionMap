// ─── Live-feed poll loop ──────────────────────────────────────────────────────
// Role: the one refresh loop every live feed runs on. pollWhileVisible() calls
//       run() every intervalMs while active() is true, and again the moment the
//       page is shown — visibilitychange → visible, or a back/forward-cache
//       restore (pageshow with persisted=true, the common iOS Safari path) —
//       since mobile browsers freeze timers in background tabs. A return within
//       returnGapMs of the last run is skipped, so rapid app-switching does not
//       spam the feed. Hidden-tab polling is left to the browser (not paused).
//       A caller that passes onWake() hears of each wake while active: those two
//       events, and a 1 s timer finding the clock more than 10 s past its last
//       beat with the page visible (a computer back from sleep). The request
//       goes out first, then onWake() runs in the same turn, also when the
//       return gap skipped the request.
// Callers: live-staleness.ts (GeoJSON feeds), odin-outages.ts, weather-live.ts,
//       nexrad-radar.ts, nws-zone-join.ts (retry of a failed fetch). Each keeps its
//       own in-flight guard inside run().
// Deps: none.

export interface PollOptions {
  intervalMs: number;
  active: () => boolean;                 // e.g. "is the layer on?" — false skips every trigger
  run: () => void | Promise<void>;
  returnGapMs?: number;                  // minimum gap before a return-to-page run
  onWake?: () => void;                   // the page woke; runs after the request
}

const BEAT_MS = 1000;
const JUMP_MS = 10_000;

export function pollWhileVisible({ intervalMs, active, run, returnGapMs = 60_000, onWake }: PollOptions): void {
  let lastRun = -Infinity;
  const poll = () => {
    lastRun = Date.now();
    void run();
  };
  const wake = () => {
    if (!active()) return;
    if (Date.now() - lastRun >= returnGapMs) poll();
    onWake?.();
  };
  setInterval(() => { if (active()) poll(); }, intervalMs);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") wake();
  });
  window.addEventListener("pageshow", (e) => { if (e.persisted) wake(); });
  if (!onWake) return;
  let beat = Date.now();
  setInterval(() => {
    const jumped = Date.now() - beat > JUMP_MS;
    beat = Date.now();   // also while hidden, so a throttled tab's gaps do not add up
    if (jumped && document.visibilityState === "visible") wake();
  }, BEAT_MS);
}
