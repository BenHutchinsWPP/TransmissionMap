// ─── Proximity run: the points, their groups and what is derived from them ───
// Role: createProxRun(workers, later) owns one run: the points, the threshold, the groups and
//       their order, the pairs list, the pairs CSV being built and the marked rows. now() is its
//       plain value, replaced and never written to; the arrays and results in it stay the same
//       objects until a new run. start / cancel / close / mark / findPairs / pairsCsv show in now()
//       at once and the caller draws; `later` is called only for what arrives afterwards.
//       start, cancel and close move `seq`, and an answer that began under another `seq` is dropped.
//       A new derived result is a field in START, a cancel in stop(), its running state reset in
//       cancel() and a `my === seq` check.
//       No DOM, no text, no storage; no value from the file in an error.
// Deps: proximity/proximity.ts (grouping), proximity/pairs-csv.ts (limit), the worker openers' types only.
//       Used by: ui-proximity.ts, which passes the openers in.

import { proximityGroups, MAX_PAIRS, type PairsResult, type ProximityResult } from '../../proximity/proximity.js';
import { MAX_CSV_BYTES, type PairsCsvInput } from '../../proximity/pairs-csv.js';
import type { runPairs, cancelPairs } from '../../proximity/pairs-open.js';
import type { runPairsCsv, cancelCsv, CsvResult } from '../../proximity/csv-open.js';

/** What a run reads of a point set; the panel's own type carries more. */
export interface RunPoints {
  lon: Float64Array;
  lat: Float64Array;
  /** per point: its 0-based CSV data row */
  rowNo: Int32Array;
  ids: Int32Array | null;
}

export interface RunValue<D> {
  data: D | null;
  /** null, like `res`, when the threshold is out of range */
  km: number | null;
  res: ProximityResult | null;
  /** the grouped points in the Groups order */
  order: Int32Array;
  pairs: PairsResult | null;
  pairState: 'idle' | 'running' | 'failed';
  /** pairs found so far while `pairState` is 'running' */
  found: number;
  /** a pairs CSV was asked for: waiting for the pairs, then building */
  csvBusy: boolean;
  /** rows built so far; null while it waits */
  csv: { rows: number; total: number } | null;
  /** the marked point, and the marked row of the pairs list; -1 is none */
  focused: number;
  focusedPair: number;
}

export interface RunWorkers {
  runPairs: typeof runPairs;
  cancelPairs: typeof cancelPairs;
  runPairsCsv: typeof runPairsCsv;
  cancelCsv: typeof cancelCsv;
}

const START: RunValue<never> = {
  data: null, km: null, res: null, order: new Int32Array(0), pairs: null, pairState: 'idle', found: 0,
  csvBusy: false, csv: null, focused: -1, focusedPair: -1,
};

/** Group > 0 points ordered by group, nearest distance, then CSV row. */
export function groupOrder(r: ProximityResult, rowNo: Int32Array): Int32Array {
  const idx: number[] = [];
  for (let i = 0; i < r.group.length; i++) if (r.group[i] > 0) idx.push(i);
  const near = (i: number) => Number.isNaN(r.nearestKm[i]) ? Infinity : r.nearestKm[i];
  idx.sort((a, b) => r.group[a] - r.group[b] || near(a) - near(b) || rowNo[a] - rowNo[b]);
  return Int32Array.from(idx);
}

export function createProxRun<D extends RunPoints>(w: RunWorkers, later: (what: 'run' | 'progress') => void) {
  let now: RunValue<D> = START;
  let seq = 0;
  let running: Promise<PairsResult | null> | null = null;

  function arrive(what: 'run' | 'progress', p: Partial<RunValue<D>>) {
    now = { ...now, ...p };
    later(what);
  }

  function stop() {
    seq++;
    w.cancelPairs();
    w.cancelCsv();
    running = null;
  }

  function pairs(): Promise<PairsResult | null> {
    const { data, res, km } = now;
    if (!data || !res || km === null) return Promise.resolve(null);
    if (now.pairs) return Promise.resolve(now.pairs);
    if (running) return running;
    const my = seq;
    now = { ...now, pairState: 'running', found: 0 };
    running = w.runPairs(data.lon, data.lat, km, {
      ...(data.ids ? { ids: data.ids } : {}), max: MAX_PAIRS,
      onProgress: n => { if (my === seq) arrive('progress', { found: n }); },
    }).then(o => {
      if (my !== seq) return null;
      running = null;
      arrive('run', o.ok ? { pairs: o.result, pairState: 'idle' } : { pairState: o.reason === 'cancelled' ? 'idle' : 'failed' });
      return now.pairs;
    });
    return running;
  }

  return {
    now: (): RunValue<D> => now,

    /** A new run over `data`; `km` null keeps the points and has no result. */
    start(data: D, km: number | null): void {
      stop();
      now = { ...START, data };
      if (km === null) return;
      try {
        const res = proximityGroups(data.lon, data.lat, km, data.ids ? { ids: data.ids } : undefined);
        now = { ...now, km, res, order: groupOrder(res, data.rowNo) };
      } catch { /* refused: no result */ }
    },

    /** Find the pairs unless they are there or on their way. */
    findPairs(): void { void pairs(); },

    /** Wait for the pairs, then build their CSV. Null: one is being built, no pairs, or the run moved on. */
    async pairsCsv(input: (d: D, r: ProximityResult, p: PairsResult) => PairsCsvInput): Promise<CsvResult | null> {
      const { data, res } = now;
      if (now.csvBusy || !data || !res) return null;
      const my = seq;
      now = { ...now, csvBusy: true };
      try {
        const p = await pairs();
        if (!p || my !== seq) return null;
        const total = p.a.length;
        arrive('progress', { csv: { rows: 0, total } });
        const o = await w.runPairsCsv(input(data, res, p), {
          limit: MAX_CSV_BYTES, onProgress: rows => { if (my === seq) arrive('progress', { csv: { rows, total } }); },
        });
        return my === seq ? o : null;
      } finally {
        if (my === seq) arrive('run', { csvBusy: false, csv: null });
      }
    },

    /** Stop what is running and keep the results; true when the pairs were being found. */
    cancel(): boolean {
      const finding = now.pairState === 'running';
      stop();
      now = { ...now, pairState: finding ? 'idle' : now.pairState, csvBusy: false, csv: null };
      return finding;
    },

    /** Mark a point, and the pairs row it was picked from when there is one. */
    mark(point: number, pair = now.focusedPair): void { now = { ...now, focused: point, focusedPair: pair }; },

    /** Drop the points and everything derived from them. */
    close(): void { stop(); now = START; },
  };
}
