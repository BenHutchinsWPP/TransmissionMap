// @vitest-environment jsdom
// Tests for the cell inspector: the hover debounce, the cached cell, late preview and
// card replies, the Esc order, nothing asked while busy, reset, hide, dispose, when
// `changed` runs, focus and relabel.
// Deps: cell-inspector.js, state.js, route/grid.js, i18n.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { createCellInspector, type CellInspector } from './cell-inspector.js';
import { state } from '../../state.js';
import { albersForward } from '../../route/grid.js';
import { loadRouteStrings } from '../../../src/i18n/index.js';
import type { InspectRequest, InspectResult } from '../../route/route.js';
import type { Outcome } from '../../../src/outcome.js';

beforeAll(() => loadRouteStrings());

const GRID = { x0: -2493045, y0: 3310005, cell: 250 };
const HEAD = 'Public airfield ≤ 5 km · routing ×100';

/** A reply for the cell holding (lng, lat). */
function reply(lng = -118, lat = 45): Outcome<InspectResult> {
  const [x, y] = albersForward(lng, lat);
  return {
    ok: true,
    result: {
      values: { flags: 4 }, cell: [Math.floor((x - GRID.x0) / GRID.cell), Math.floor((GRID.y0 - y) / GRID.cell)], grid: GRID,
      decoded: [], explain: { routeW: 100, costX: 1.2, barrier: null, cause: HEAD, head: HEAD, rows: [], exempted: [] },
    },
  } as unknown as Outcome<InspectResult>;
}

type Ask = { req: InspectRequest; res: (o: Outcome<InspectResult>) => void };

let host: HTMLElement;
let inspector: CellInspector;
let asks: Ask[];
let busy: boolean;
let threshold: number;
const changed = vi.fn();
const inspectCell = vi.fn((req: InspectRequest) => new Promise<Outcome<InspectResult>>((res) => asks.push({ req, res })));

const spot = (lng = -118, lat = 45) => ({ lngLat: { lng, lat }, point: { x: 50, y: 60 } });
const itip = () => host.querySelector<HTMLElement>('.rp-itip')!;
const card = () => host.querySelector<HTMLElement>('.rp-icard')!;
const flush = () => vi.advanceTimersByTimeAsync(0);
const wait = (ms = 150) => vi.advanceTimersByTimeAsync(ms);
function esc(): KeyboardEvent {
  const e = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  window.dispatchEvent(e);
  return e;
}

beforeEach(() => {
  vi.useFakeTimers();
  asks = [];
  busy = false;
  threshold = 0.10;
  changed.mockReset();
  inspectCell.mockClear();
  host = document.body.appendChild(document.createElement('div'));
  state.map = { getContainer: () => host } as unknown as typeof state.map;
  inspector = createCellInspector({
    panel: host,
    request: (lngLat) => ({ lngLat, preset: 'p', lineType: 'l' }) as unknown as InspectRequest,
    inspectCell,
    busy: () => busy,
    threshold: () => threshold,
    changed,
  });
});

afterEach(() => {
  inspector.dispose();
  host.remove();
  state.map = null as unknown as typeof state.map;
  vi.useRealTimers();
});

describe('cell inspector', () => {
  it('asks once, 120 ms after the last hover point', async () => {
    inspector.set(true);
    inspector.hover(spot(-117), false);
    await wait(100);
    inspector.hover(spot(), false);
    await wait(100);
    expect(inspectCell).not.toHaveBeenCalled();
    await wait(30);
    expect(inspectCell).toHaveBeenCalledTimes(1);
    expect(asks[0].req.lngLat).toEqual([-118, 45]);
    asks[0].res(reply());
    await flush();
    expect(itip().hidden).toBe(false);
    expect(itip().textContent).toBe(HEAD);
  });

  it('answers the same cell from the last reply', async () => {
    inspector.set(true);
    inspector.hover(spot(), false);
    await wait();
    asks[0].res(reply());
    await flush();
    inspector.hide();
    inspector.hover(spot(), false);
    expect(itip().hidden).toBe(false);
    await wait();
    expect(inspectCell).toHaveBeenCalledTimes(1);
  });

  it('drops a late preview', async () => {
    inspector.set(true);
    inspector.hover(spot(), false);
    await wait();
    inspector.hide();
    asks[0].res(reply());
    await flush();
    expect(itip().hidden).toBe(true);
  });

  it('drops a late card reply after Inspect is switched off', async () => {
    inspector.set(true);
    inspector.tap(spot(), false);
    inspector.set(false);
    asks[0].res(reply());
    await flush();
    expect(card().hidden).toBe(true);
  });

  it('Esc closes the card first, then turns Inspect off', async () => {
    inspector.set(true);
    inspector.tap(spot(), false);
    asks[0].res(reply());
    await flush();
    expect(card().hidden).toBe(false);
    expect(esc().defaultPrevented).toBe(true);
    expect(card().hidden).toBe(true);
    expect(inspector.on).toBe(true);
    expect(esc().defaultPrevented).toBe(true);
    expect(inspector.on).toBe(false);
    expect(state.routeInspect).toBe(false);
    expect(esc().defaultPrevented).toBe(false);
  });

  it('asks nothing while the solver is busy', async () => {
    inspector.set(true);
    busy = true;
    inspector.hover(spot(), false);
    inspector.tap(spot(), false);
    await wait();
    expect(inspectCell).not.toHaveBeenCalled();
    expect(itip().hidden).toBe(true);
    expect(card().hidden).toBe(true);
  });

  it('reset closes the card and the same cell is asked again', async () => {
    inspector.set(true);
    inspector.tap(spot(), false);
    asks[0].res(reply());
    await flush();
    inspector.reset();
    expect(card().hidden).toBe(true);
    expect(inspector.on).toBe(true);
    inspector.tap(spot(), false);
    expect(inspectCell).toHaveBeenCalledTimes(2);
  });

  it('dispose turns Inspect off, removes both elements and drops a waiting tap', async () => {
    inspector.set(true);
    inspector.tap(spot(), false);
    const el = card(), tip = itip();
    changed.mockClear();
    inspector.dispose();
    expect(changed).toHaveBeenCalledTimes(1);
    expect(state.routeInspect).toBe(false);
    expect(el.isConnected).toBe(false);
    expect(tip.isConnected).toBe(false);
    asks[0].res(reply());
    await flush();
    expect(el.hidden).toBe(true);
    expect(esc().defaultPrevented).toBe(false);
  });

  it('has the new state in place when `changed` runs', () => {
    const seen: [boolean | undefined, boolean][] = [];
    changed.mockImplementation(() => seen.push([state.routeInspect, inspector.on]));
    inspector.toggle();
    inspector.toggle();
    expect(seen).toEqual([[true, true], [false, false]]);
  });

  it('focuses a card as it opens; relabel redraws it and leaves the focus alone', async () => {
    inspector.relabel();
    expect(card().hidden).toBe(true);
    inspector.tap(spot(), true);
    asks[0].res(reply());
    await flush();
    expect(document.activeElement).toBe(card());
    expect(card().textContent).toContain('10 %');
    const outside = host.appendChild(document.createElement('button'));
    outside.focus();
    threshold = 0.05;
    inspector.relabel();
    expect(card().textContent).toContain('5 %');
    expect(card().textContent).not.toContain('10 %');
    expect(document.activeElement).toBe(outside);
    expect(inspectCell).toHaveBeenCalledTimes(1);
  });

  it('hide leaves a waiting tap alive', async () => {
    inspector.set(true);
    inspector.tap(spot(), false);
    inspector.hide();
    asks[0].res(reply());
    await flush();
    expect(card().hidden).toBe(false);
  });
});
