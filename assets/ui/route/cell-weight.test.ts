// Tests for the cell-weight overlay: when it fetches, waits, asks again or gives up,
// which late replies it drops, the rows' one window fetch per route, and what `view`
// says meanwhile. The solver slot and the image store are the real ones; the worker,
// its held window and the map overlay are fakes, and `find` stands for the pane's solve.
// Deps: cell-weight.js, solve-slot.js, shown-route.js, route-request.js, ui/route/tabs/fixture.js, i18n.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { createCellWeight, type CellWeight } from './cell-weight.js';
import { createSolveSlot, type SolveSlot } from './solve-slot.js';
import { solveLanded, weightArrived } from './shown-route.js';
import { makeRequestBuilder } from './route-request.js';
import { FIXTURE_RESULT, FIXTURE_SESSION } from './tabs/fixture.js';
import { loadRouteStrings } from '../../../src/i18n/index.js';
import type { OverlayMode, RepaintRequest, RepaintRowsRequest, RouteRequest, RouteResult, RowPick, RowsImage, WeightImage, WeightMode } from '../../route/route.js';
import type { Outcome } from '../../../src/outcome.js';
import type { RouteSession } from './tabs/types.js';

type Call<Q, R> = { req: Q; res: (o: Outcome<R>) => void };
const NO_WINDOW = { ok: false, reason: 'no cached window' } as const;
const PICK: RowPick = { row: 0, band: 'forest' as RowPick['band'], slot: 0 };
const PATCH = { multipliers: { grass: 2 } } as never;

const image = <M extends OverlayMode>(mode: M) => ({
  mode, width: 1, height: 1, rgba: new Uint8ClampedArray([1, 1, 1, 255]),
  coordinates: [[0, 1], [1, 1], [1, 0], [0, 0]] as WeightImage['coordinates'],
});

/** The worker: solves and, when `manual`, repaints wait for the test; repaints need the window a weight solve leaves. */
let solves: Call<RouteRequest, RouteResult>[];
let repaints: Call<RepaintRequest, { image: WeightImage; mode: WeightMode }>[];
let rowRepaints: Call<RepaintRowsRequest, { image: RowsImage }>[];
let held: boolean;
let manual: boolean;
let routeOn: boolean;
let layer: boolean;
let canvas: { src: WeightImage | RowsImage; mode: OverlayMode } | null;
let session: RouteSession;
let slot: SolveSlot;
let weight: CellWeight;

const { methodFor, requestFor } = makeRequestBuilder(() => []);
const drop = vi.fn(() => { held = false; });
const store = vi.fn((img: WeightImage, copyOf?: RouteResult | null) => weightArrived(session, img, copyOf));
const switched = vi.fn();
const paintMenu = vi.fn();
const paintLegend = vi.fn();

const ov = {
  has: (id: string) => (id === 'rp-route' ? routeOn : layer),
  showWeight(img: WeightImage | RowsImage) {
    if (canvas?.src === img && layer) return 'kept' as const;
    if (canvas?.src !== img) { canvas = { src: img, mode: img.mode }; img.rgba = new Uint8ClampedArray(0); }
    layer = true;
    return 'drawn' as const;
  },
  hideWeight(img: unknown) { if (canvas?.src !== img) canvas = null; layer = false; },
  weightHeld: () => canvas,
};
/** The mode of the weight image on the map, or null. */
const onMap = () => (layer ? canvas!.mode : null);
const flush = async () => { for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(0); };
/** Solves asked for that carry a weight image and no profile: the overlay's own fetches. */
const fetches = () => solves.filter((c) => c.req.weightImage && !c.req.profile);

async function answer(c: Call<RouteRequest, RouteResult>): Promise<void> {
  const weightImage = c.req.weightImage ? image(c.req.weightMode!) : undefined;
  if (weightImage) held = true;
  c.res({ ok: true, result: { ...FIXTURE_RESULT, weightImage } });
  await flush();
}
async function refuse(c: Call<unknown, never> | Call<RouteRequest, RouteResult>, reason = 'no path'): Promise<void> {
  c.res({ ok: false, reason });
  await flush();
}

/** The pane's solve, in its order of calls. `moved` gives end B a new place first. */
async function find(moved = false): Promise<Call<RouteRequest, RouteResult>> {
  if (moved) session.inputs = { ...session.inputs, b: { lngLat: [session.inputs.b!.lngLat[0] - 0.3, 44], hit: null } };
  const v = weight.view;
  const req = requestFor(session.inputs, { patch: session.inputs.patch, profile: true, alternatives: 0, surface: false }, v.on ? v.mode : null) as RouteRequest;
  slot.cancel();
  const inputs = { ...session.inputs };
  weight.started(moved);
  if (moved) { canvas = null; layer = false; routeOn = false; }
  const at = solves.length;
  void slot.run(req).then((out) => {
    if (out.ok) {
      solveLanded(session, out.result, inputs, moved);
      routeOn = true;
      weight.draw();
      weight.landed();
    } else if (out.reason === 'cancelled') {
      routeOn = true;
      weight.draw();
      weight.restored();
    }
  });
  await flush();
  return solves[at];
}
async function cancelSolve(): Promise<void> { slot.cancel(); await flush(); }

/** Weights on and drawn from one fetch. */
async function on(): Promise<void> {
  weight.show(true);
  await answer(solves.at(-1)!);
}
/** A row picked: no window yet, so one fetch, then the rows. */
async function onRows(): Promise<void> {
  weight.highlight([PICK]);
  await flush();
  await answer(solves.at(-1)!);
}

beforeAll(() => loadRouteStrings());
beforeEach(() => {
  vi.useFakeTimers();
  solves = []; repaints = []; rowRepaints = [];
  held = false; manual = false; routeOn = true; layer = false; canvas = null;
  for (const f of [drop, store, switched, paintMenu, paintLegend]) f.mockClear();
  session = { ...FIXTURE_SESSION(), result: { ...FIXTURE_RESULT } };
  slot = createSolveSlot({
    route: (req) => new Promise((res) => solves.push({ req, res })),
    cancel: () => { held = false; for (const c of solves) c.res({ ok: false, reason: 'cancelled' }); },
  });
  weight = createCellWeight({
    session, slot, ov, method: methodFor,
    request: (inp, mode) => requestFor(inp, { patch: inp.patch, profile: false, alternatives: 0, surface: false }, mode),
    repaint: (req) => new Promise((res) => {
      repaints.push({ req, res });
      if (!manual) res(held ? { ok: true, result: { image: image(req.mode), mode: req.mode } } : NO_WINDOW);
    }),
    repaintRows: (req) => new Promise((res) => {
      rowRepaints.push({ req, res });
      if (!manual) res(held ? { ok: true, result: { image: image('rows') } } : NO_WINDOW);
    }),
    drop, store, switched, paintMenu, paintLegend,
  });
});
afterEach(() => { vi.useRealTimers(); });

describe('cell weight: switching and fetching', () => {
  it('fetches once for a shown route and draws it', async () => {
    weight.show(true);
    expect(weight.view).toEqual({ on: true, mode: 'route', loading: true, stale: false, error: null });
    expect(weight.fetching).toBe(true);
    expect(switched).toHaveBeenLastCalledWith(true);
    await answer(solves[0]);
    expect(onMap()).toBe('route');
    expect(weight.view.loading).toBe(false);
    expect(weight.fetching).toBe(false);
    expect(solves).toHaveLength(1);
  });

  it('takes the layer off and asks nothing when switched off and on again', async () => {
    await on();
    weight.show(false);
    expect(onMap()).toBeNull();
    expect(switched).toHaveBeenLastCalledWith(false);
    weight.show(true);
    expect(onMap()).toBe('route');
    expect(solves).toHaveLength(1);
  });

  it('waits for a solve of ours, without counting as fetching, and takes the image that solve brings', async () => {
    const solve = await find();
    weight.show(true);
    expect(weight.view.loading).toBe(true);
    expect(weight.fetching).toBe(false);
    expect(solves).toHaveLength(1);
    await answer(solve);                       // asked before the switch: no image
    expect(solves).toHaveLength(2);
    expect(weight.fetching).toBe(true);
    await answer(solves[1]);
    expect(onMap()).toBe('route');

    weight.show(false);
    session.result!.weightImage = undefined;
    canvas = null;
    weight.show(true);                         // a fetch, cancelled by the next solve
    const next = await find();
    await answer(next);                        // this one brings the image
    expect(solves).toHaveLength(4);
    expect(weight.view.loading).toBe(false);
    expect(onMap()).toBe('route');
  });

  it("asks a fetch that a visitor's solve cancelled once more, not as an error", async () => {
    weight.show(true);
    const solve = await find();
    expect(weight.view).toMatchObject({ on: true, loading: true, error: null });
    expect(weight.fetching).toBe(false);
    solve.res({ ok: true, result: { ...FIXTURE_RESULT } });
    await flush();
    expect(fetches()).toHaveLength(2);
    expect(weight.fetching).toBe(true);
    await answer(solves.at(-1)!);
    expect(onMap()).toBe('route');
    expect(solves).toHaveLength(3);
  });

  it('switches off with the reason when the fetch is refused, and leaves Inspect on', async () => {
    weight.show(true);
    await refuse(solves[0], 'too far');
    expect(weight.view).toMatchObject({ on: false, loading: false, error: 'too far' });
    expect(switched.mock.calls).toEqual([[true]]);
    expect(solves).toHaveLength(1);
  });

  it('stores nothing and asks nothing for a reply that lands after dispose', async () => {
    weight.show(true);
    weight.dispose();
    expect(drop).toHaveBeenCalledTimes(1);
    await answer(solves[0]);
    expect(store).not.toHaveBeenCalled();
    expect(solves).toHaveLength(1);
  });
});

describe('cell weight: repaints', () => {
  it('drops the reply of a repaint once the ends moved', async () => {
    await on();
    manual = true;
    weight.edited(PATCH);
    await vi.advanceTimersByTimeAsync(150);
    expect(repaints).toHaveLength(1);
    await answer(await find(true));
    store.mockClear();
    repaints[0].res({ ok: true, result: { image: image('route'), mode: 'route' } });
    await flush();
    expect(store).not.toHaveBeenCalled();
    expect(weight.repaintMs).toBeNull();
  });

  it('repaints once, after the last of several edits, and notes the time', async () => {
    await on();
    weight.edited(PATCH);
    await vi.advanceTimersByTimeAsync(100);
    weight.edited(PATCH);
    await vi.advanceTimersByTimeAsync(149);
    expect(repaints).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(repaints).toHaveLength(1);
    expect(weight.repaintMs).not.toBeNull();
  });

  it('drops a queued edit repaint on dispose', async () => {
    await on();
    weight.edited(PATCH);
    weight.dispose();
    await vi.advanceTimersByTimeAsync(150);
    expect(repaints).toHaveLength(0);
  });

  it('brings a landed re-solve to the mode picked while it ran', async () => {
    await on();
    const solve = await find();
    weight.pickMode('cost');
    await flush();
    repaints.length = 0;
    await answer(solve);                       // asked in 'route'
    expect(repaints.map((c) => c.req.mode)).toEqual(['cost']);
    expect(onMap()).toBe('cost');
    expect(weight.view.stale).toBe(false);
  });

  it('repaints a landed fetch with the edit made while it ran', async () => {
    weight.show(true);
    session.inputs = { ...session.inputs, patch: PATCH };
    weight.edited(PATCH);
    await vi.advanceTimersByTimeAsync(150);    // refused: the worker holds no window yet
    await answer(solves[0]);
    expect(repaints).toHaveLength(2);
    expect(repaints[1].req.presetPatch).toMatchObject(PATCH);
  });

  it('repaints after a landed re-solve when an edit was repainted while it ran', async () => {
    await on();
    const solve = await find();
    manual = true;
    weight.edited(PATCH);
    await vi.advanceTimersByTimeAsync(150);
    await answer(solve);
    expect(repaints).toHaveLength(2);
  });
});

describe('cell weight: rows', () => {
  it('spends one window fetch per route, and another only for new ends', async () => {
    await onRows();
    expect(onMap()).toBe('rows');
    expect(fetches()).toHaveLength(1);
    const again = await find();
    held = false;
    again.res({ ok: true, result: { ...FIXTURE_RESULT } });
    await flush();
    expect(fetches()).toHaveLength(1);
    expect(weight.view.error).toBe('no cached window');
    const moved = await find(true);
    held = false;
    moved.res({ ok: true, result: { ...FIXTURE_RESULT } });
    await flush();
    expect(fetches()).toHaveLength(2);
  });

  it('gives up after the one window fetch when it leaves no window, not a loop', async () => {
    weight.highlight([PICK]);
    await flush();
    solves[0].res({ ok: true, result: { ...FIXTURE_RESULT, weightImage: image('route') } });
    await flush();
    expect(solves).toHaveLength(1);
    expect(rowRepaints).toHaveLength(2);
    expect(weight.view).toMatchObject({ loading: false, error: 'no cached window' });
  });

  it("counts a solve's own weight image as the window fetch of its new ends", async () => {
    await onRows();
    const moved = await find(true);
    moved.res({ ok: true, result: { ...FIXTURE_RESULT, weightImage: image('route') } });
    await flush();
    expect(solves).toHaveLength(2);
    expect(weight.view.error).toBe('no cached window');
  });

  it('shows the reason of a refused window fetch and asks nothing more', async () => {
    weight.highlight([PICK]);
    await flush();
    await refuse(solves[0]);
    expect(solves).toHaveLength(1);
    expect(rowRepaints).toHaveLength(1);
    expect(weight.view).toMatchObject({ on: true, loading: false, error: 'no path' });
  });

  it('turns Inspect on for picks also when the overlay was already on', async () => {
    await on();
    switched.mockClear();
    weight.highlight([PICK]);
    expect(switched.mock.calls).toEqual([[true]]);
    expect(weight.view.mode).toBe('rows');
  });

  it('takes the rows layer off when the picks are cleared or the overlay is switched off', async () => {
    await onRows();
    weight.show(false);
    expect(onMap()).toBeNull();
    weight.show(true);
    await flush();
    expect(onMap()).toBe('rows');
    weight.highlight([]);
    expect(onMap()).toBeNull();
    expect(weight.view).toMatchObject({ on: false, mode: 'route' });
  });

  it('leaves the map as it is while the rows image is on its way', async () => {
    await on();
    manual = true;
    weight.highlight([PICK]);
    paintLegend.mockClear();
    weight.draw();
    expect(onMap()).toBe('route');
    expect(paintLegend).toHaveBeenCalledTimes(1);
    expect(rowRepaints).toHaveLength(1);
  });

  it('paints the menu, not the legend, when a solve cancels the fetch', async () => {
    weight.show(true);
    paintLegend.mockClear();
    paintMenu.mockClear();
    slot.cancel();
    void slot.run({} as RouteRequest);
    await flush();
    expect(paintMenu).toHaveBeenCalled();
    expect(paintLegend).not.toHaveBeenCalled();
  });
});

describe('cell weight: cancelled, refused and quick picks', () => {
  it('W1: a cancelled Find with new ends gets the old route its weights again', async () => {
    await on();
    await find(true);
    await cancelSolve();
    expect(weight.fetching).toBe(true);
    expect(fetches()).toHaveLength(2);
    expect(fetches()[1].req.to).toEqual(session.resultInputs!.b!.lngLat);
    await answer(solves.at(-1)!);
    expect(onMap()).toBe('route');
  });

  it('W1-rows: the same for picked rows, after the window fetch was spent', async () => {
    await onRows();
    await find(true);
    await cancelSolve();
    expect(fetches()).toHaveLength(2);
    await answer(solves.at(-1)!);
    expect(onMap()).toBe('rows');
  });

  it('W2: a mode picked during the first fetch is the one drawn', async () => {
    weight.show(true);
    weight.pickMode('cost');
    await flush();
    expect(solves).toHaveLength(1);
    await answer(solves[0]);
    expect(onMap()).toBe('cost');
    expect(weight.view.stale).toBe(false);
  });

  it('W3: a refused Find with new ends asks nothing more for the waiting fetch', async () => {
    weight.show(true);
    await refuse(await find(true));
    expect(solves).toHaveLength(2);
    expect(onMap()).toBeNull();
    expect(weight.view).toMatchObject({ on: true, loading: false });
  });

  it('a refused Find with new ends, weights drawn, asks for nothing', async () => {
    await on();
    await refuse(await find(true));
    expect(solves).toHaveLength(2);
    expect(repaints).toHaveLength(0);
    expect(onMap()).toBeNull();
  });
});
