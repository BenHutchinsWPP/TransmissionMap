// One Proximity run over fake pairs and CSV workers that hold every call open, a cancelled one
// included, until the test answers it: the groups of a new run, late answers after a threshold
// change, a new file, Cancel and close, the pairs CSV sequence, and the marked rows.
// Deps: prox-run.js.

import { describe, it, expect, vi } from 'vitest';
import { createProxRun, type RunPoints, type RunWorkers } from './prox-run.js';
import type { CsvResult } from '../../proximity/csv-open.js';
import type { PairsResult } from '../../proximity/proximity.js';
import type { PairsCsvInput } from '../../proximity/pairs-csv.js';

type PairsOutcome = Awaited<ReturnType<RunWorkers['runPairs']>>;

// Points 0 and 1 are about 111 m apart, 2 and 3 about 55 m; the two couples are far from each other.
const points = (): RunPoints => ({
  lon: Float64Array.of(0, 0, 10, 10), lat: Float64Array.of(0, 0.001, 10, 10.0005),
  rowNo: Int32Array.of(0, 1, 2, 3), ids: null,
});
const PAIRS: PairsResult = { a: Int32Array.of(2, 0), b: Int32Array.of(3, 1), km: Float64Array.of(0.055, 0.111), truncated: false };
const CSV: CsvResult = { ok: true, blob: new Blob(['x']) };
const input = () => ({}) as PairsCsvInput;
const flush = () => new Promise(r => setTimeout(r, 0));

function setup() {
  const pairCalls: { km: number; answer: (o: PairsOutcome) => void; progress: (n: number) => void }[] = [];
  const csvCalls: { answer: (o: CsvResult) => void; progress: (n: number) => void }[] = [];
  const cancelPairs = vi.fn();
  const cancelCsv = vi.fn();
  const later = vi.fn();
  const w: RunWorkers = {
    runPairs: (_lon, _lat, km, o) => new Promise(answer => { pairCalls.push({ km, answer, progress: o!.onProgress! }); }),
    cancelPairs,
    runPairsCsv: (_input, o) => new Promise(answer => { csvCalls.push({ answer, progress: o!.onProgress! }); }),
    cancelCsv,
  };
  const run = createProxRun<RunPoints>(w, later);
  const cancels = () => [cancelPairs.mock.calls.length, cancelCsv.mock.calls.length];
  const clearCancels = () => { cancelPairs.mockClear(); cancelCsv.mockClear(); };
  return { run, pairCalls, csvCalls, later, cancels, clearCancels };
}

const found: PairsOutcome = { ok: true, result: PAIRS };

/** A started run with its pairs CSV in the CSV worker. */
async function building() {
  const s = setup();
  s.run.start(points(), 1);
  const result = s.run.pairsCsv(input);
  s.pairCalls[0].answer(found);
  await flush();
  return { ...s, result };
}

describe('a Proximity run', () => {
  it('groups and orders a new run; a null threshold keeps the points only; its own calls stay quiet', () => {
    const { run, later } = setup();
    const data = points();
    run.start(data, 1);
    expect([...run.now().res!.group]).toEqual([1, 1, 2, 2]);
    expect([...run.now().order]).toEqual([0, 1, 2, 3]);
    expect(run.now().km).toBe(1);
    run.mark(1);
    expect(run.cancel()).toBe(false);
    run.start(data, null);
    expect(run.now()).toMatchObject({ data, km: null, res: null, pairs: null, focused: -1 });
    expect(run.now().order).toHaveLength(0);
    run.close();
    expect(run.now().data).toBeNull();
    expect(later).not.toHaveBeenCalled();
  });

  it('drops the late pairs answer of the old threshold and takes the new one', async () => {
    const { run, pairCalls, later, cancels, clearCancels } = setup();
    const data = points();
    run.start(data, 1);
    run.findPairs();
    run.findPairs();
    expect(pairCalls).toHaveLength(1);
    clearCancels();
    run.start(data, 2);
    expect(cancels()).toEqual([1, 1]);
    pairCalls[0].progress(7);
    pairCalls[0].answer(found);
    await flush();
    expect(run.now()).toMatchObject({ pairs: null, pairState: 'idle', found: 0 });
    expect(later).not.toHaveBeenCalled();
    run.findPairs();
    expect(pairCalls.map(c => c.km)).toEqual([1, 2]);
    pairCalls[1].progress(1);
    expect(run.now().found).toBe(1);
    pairCalls[1].answer(found);
    await flush();
    expect(run.now().pairs).toBe(PAIRS);
    expect(later.mock.calls).toEqual([['progress'], ['run']]);
  });

  it('builds the pairs CSV after the pairs, with progress', async () => {
    const { run, pairCalls, csvCalls } = setup();
    run.start(points(), 1);
    const result = run.pairsCsv(input);
    expect(run.now()).toMatchObject({ csvBusy: true, csv: null, pairState: 'running' });
    expect(csvCalls).toHaveLength(0);
    pairCalls[0].answer(found);
    await flush();
    expect(run.now().csv).toEqual({ rows: 0, total: 2 });
    csvCalls[0].progress(1);
    expect(run.now().csv).toEqual({ rows: 1, total: 2 });
    csvCalls[0].answer(CSV);
    expect(await result).toBe(CSV);
    expect(run.now()).toMatchObject({ csvBusy: false, csv: null });
  });

  it('Cancel while the CSV waits for pairs gives null and never calls the CSV worker', async () => {
    const { run, pairCalls, csvCalls } = setup();
    run.start(points(), 1);
    const result = run.pairsCsv(input);
    expect(run.cancel()).toBe(true);
    expect(run.now()).toMatchObject({ pairState: 'idle', csvBusy: false });
    pairCalls[0].answer(found);
    expect(await result).toBeNull();
    expect(csvCalls).toHaveLength(0);
  });

  it('a new file during a CSV build drops the old build', async () => {
    const { run, csvCalls, result, cancels, clearCancels } = await building();
    clearCancels();
    run.start(points(), 1);
    expect(cancels()).toEqual([1, 1]);
    const fresh = run.now();
    csvCalls[0].progress(1);
    csvCalls[0].answer(CSV);
    expect(await result).toBeNull();
    expect(run.now()).toBe(fresh);
  });

  it.each(['pairs running', 'CSV waiting', 'CSV building'])('close with %s empties the run for good', async (when) => {
    const { run, pairCalls, csvCalls, cancels, clearCancels } = setup();
    run.start(points(), 1);
    let result: Promise<CsvResult | null> | null = null;
    if (when === 'pairs running') run.findPairs();
    else result = run.pairsCsv(input);
    if (when === 'CSV building') { pairCalls[0].answer(found); await flush(); }
    clearCancels();
    run.close();
    expect(cancels()).toEqual([1, 1]);
    const empty = run.now();
    expect(empty).toMatchObject({ data: null, res: null, pairs: null, pairState: 'idle', csvBusy: false, csv: null });
    if (when === 'CSV building') csvCalls[0].answer(CSV);
    else pairCalls[0].answer(found);
    await flush();
    if (result) expect(await result).toBeNull();
    expect(run.now()).toBe(empty);
  });

  it('a CSV cancelled mid-build leaves the next one busy when it answers', async () => {
    const { run, csvCalls, result } = await building();
    expect(run.cancel()).toBe(false);
    const second = run.pairsCsv(input);
    await flush();
    csvCalls[1].progress(1);
    csvCalls[0].answer({ ok: false, reason: 'cancelled' });
    expect(await result).toBeNull();
    expect(run.now()).toMatchObject({ csvBusy: true, csv: { rows: 1, total: 2 } });
    csvCalls[1].answer(CSV);
    expect(await second).toBe(CSV);
  });

  it('keeps data, result and pairs as the same objects across mark, progress and cancel', async () => {
    const { run, csvCalls } = await building();
    const { data, res, pairs } = run.now();
    const same = () => { expect(run.now().data).toBe(data); expect(run.now().res).toBe(res); expect(run.now().pairs).toBe(pairs); };
    run.mark(2, 0);
    run.mark(1);
    expect(run.now()).toMatchObject({ focused: 1, focusedPair: 0 });
    same();
    csvCalls[0].progress(1);
    same();
    run.cancel();
    same();
  });

  it('says when the pairs search failed and can search again, and builds one CSV at a time', async () => {
    const { run, pairCalls, csvCalls } = setup();
    run.start(points(), 1);
    const first = run.pairsCsv(input);
    expect(await run.pairsCsv(input)).toBeNull();
    pairCalls[0].answer({ ok: false, reason: 'failed' });
    expect(await first).toBeNull();
    expect(run.now()).toMatchObject({ pairState: 'failed', csvBusy: false });
    expect(csvCalls).toHaveLength(0);
    run.findPairs();
    expect(pairCalls).toHaveLength(2);
  });
});
