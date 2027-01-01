// @vitest-environment jsdom
// captureMapDrag in map-input.ts: which events the caller gets, which ones the
// map still gets, and what is left behind after release().
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import { state } from './state.js';
import {
  captureMapDrag, initMapInput, resetMapInput, onMapTap, onMapHover,
} from './map-input.js';

const MOUSE = ['mousedown', 'mousemove', 'mouseup', 'click', 'dblclick', 'contextmenu'];
const TOUCH = ['touchstart', 'touchmove', 'touchend', 'touchcancel'];

// ─── A map with a real container and canvas ──────────────────────────────────
// MapLibre listens on the canvas container in the bubble phase; `reached` holds
// what got there. The canvas sits at 100,50 and is 400 by 300.

type Listener = (e?: unknown) => void;

function makeMap() {
  const container = document.createElement('div');
  const canvas = document.createElement('canvas');
  container.append(canvas);
  document.body.append(container);
  canvas.getBoundingClientRect = () => new DOMRect(100, 50, 400, 300);

  const listeners = new Map<string, Set<Listener>>();
  const emit = (type: string, e?: unknown) => {
    for (const fn of [...listeners.get(type) ?? []]) fn(e);
  };
  const reached: string[] = [];
  for (const type of [...MOUSE, ...TOUCH, 'wheel']) {
    container.addEventListener(type, () => { reached.push(type); });
  }
  container.addEventListener('click', () => emit('click', { point: { x: 1, y: 1 } }));
  return {
    container, canvas, reached, emit,
    getCanvas: () => canvas,
    getCanvasContainer: () => container,
    on(type: string, fn: Listener) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(fn);
    },
    off(type: string, fn: Listener) { listeners.get(type)?.delete(fn); },
    count: (type: string) => listeners.get(type)?.size ?? 0,
  };
}

/** Handlers that write one line per call, e.g. `start 10,20`. */
function recorder() {
  const calls: string[] = [];
  return {
    calls,
    start: (p: [number, number]) => { calls.push(`start ${p}`); },
    move: (p: [number, number]) => { calls.push(`move ${p}`); },
    end: (p: [number, number]) => { calls.push(`end ${p}`); },
    cancel: () => { calls.push('cancel'); },
  };
}

function pointer(target: EventTarget, type: string, x = 110, y = 70, init: PointerEventInit = {}) {
  target.dispatchEvent(new PointerEvent(type, {
    bubbles: true, cancelable: true, pointerId: 1, isPrimary: true, button: 0,
    clientX: x, clientY: y, ...init,
  }));
}

function mouse(target: EventTarget, type: string) {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true });
  target.dispatchEvent(e);
  return e;
}

/** `fingers` is how many are still down on `target` after this event, `others` what further fingers touch. */
function touch(target: EventTarget, type: string, fingers: number, others: EventTarget[] = []) {
  const e = new Event(type, { bubbles: true, cancelable: true });
  const touches = [...Array.from({ length: fingers }, () => target), ...others].map(t => ({ target: t }));
  Object.defineProperty(e, 'touches', { value: touches });
  target.dispatchEvent(e);
}

let map: ReturnType<typeof makeMap>;

beforeEach(() => {
  vi.useFakeTimers();
  map = makeMap();
  state.map = map as unknown as typeof state.map;
  initMapInput();
});

afterEach(() => {
  resetMapInput();
  state.map = null;
  document.body.replaceChildren();
  vi.useRealTimers();
});

// ─── The drag ────────────────────────────────────────────────────────────────

describe('a drag', () => {
  it('gives start, move and end in px from the top left of the map', () => {
    const h = recorder();
    const { overlay } = captureMapDrag(h);
    expect(overlay.parentElement).toBe(map.container);
    expect([overlay.style.position, overlay.style.touchAction]).toEqual(['absolute', 'none']);
    pointer(overlay, 'pointerdown', 110, 70);
    pointer(overlay, 'pointermove', 150, 90);
    pointer(overlay, 'pointerup', 160, 100);
    expect(h.calls).toEqual(['start 10,20', 'move 50,40', 'end 60,50']);
  });

  it('keeps every position inside the map', () => {
    const h = recorder();
    const { overlay } = captureMapDrag(h);
    pointer(overlay, 'pointerdown', 90, 40);
    pointer(overlay, 'pointermove', 900, 900);
    pointer(overlay, 'pointermove', 0, 0);
    pointer(overlay, 'pointerup', 501, 351);
    expect(h.calls).toEqual(['start 0,0', 'move 400,300', 'move 0,0', 'end 400,300']);
  });

  it('starts only from the first finger on the map or the left button', () => {
    const h = recorder();
    const { overlay } = captureMapDrag(h);
    touch(overlay, 'touchstart', 1);
    for (const init of [{ button: 2 }, { button: 1 }, { isPrimary: false }]) {
      pointer(overlay, 'pointerdown', 110, 70, init);
      pointer(overlay, 'pointermove', 120, 70, init);
      pointer(overlay, 'pointerup', 120, 70, init);
    }
    expect(h.calls).toEqual([]);
  });

  it('starts while another finger rests outside the map, and the map does not pan', () => {
    const h = recorder();
    const { overlay } = captureMapDrag(h);
    const thumb = { pointerId: 2, isPrimary: false };
    pointer(overlay, 'pointerdown', 110, 70, thumb);
    touch(overlay, 'touchstart', 1, [document.body]);
    pointer(overlay, 'pointermove', 150, 90, thumb);
    touch(overlay, 'touchmove', 1, [document.body]);
    pointer(overlay, 'pointerup', 160, 100, thumb);
    touch(overlay, 'touchend', 0, [document.body]);
    expect(h.calls).toEqual(['start 10,20', 'move 50,40', 'end 60,50']);
    expect(map.reached).toEqual([]);
  });

  it('ignores the moves and the lift of another pointer', () => {
    const h = recorder();
    const { overlay } = captureMapDrag(h);
    pointer(overlay, 'pointerdown');
    pointer(overlay, 'pointermove', 300, 300, { pointerId: 2 });
    pointer(overlay, 'pointerup', 300, 300, { pointerId: 2 });
    pointer(overlay, 'pointercancel', 300, 300, { pointerId: 2 });
    pointer(overlay, 'pointerup', 110, 70);
    expect(h.calls).toEqual(['start 10,20', 'end 10,20']);
  });

  it('can be followed by another', () => {
    const h = recorder();
    const { overlay } = captureMapDrag(h);
    for (let i = 0; i < 2; i++) {
      pointer(overlay, 'pointerdown');
      pointer(overlay, 'pointerup');
    }
    expect(h.calls).toEqual(['start 10,20', 'end 10,20', 'start 10,20', 'end 10,20']);
  });
});

// ─── Cancelling ──────────────────────────────────────────────────────────────

describe('a drag is cancelled once, with no end after it, by', () => {
  type Capture = ReturnType<typeof captureMapDrag>;
  const causes: [string, (c: Capture) => void][] = [
    ['the wheel', c => c.overlay.dispatchEvent(new Event('wheel', { bubbles: true }))],
    ['the map moving', () => map.emit('move')],
    ['the map resizing', () => map.emit('resize')],
    ['pointercancel', c => pointer(c.overlay, 'pointercancel')],
    ['release()', c => c.release()],
    ['a second finger', c => {
      touch(c.overlay, 'touchstart', 1);
      pointer(c.overlay, 'pointerdown', 200, 200, { pointerId: 2, isPrimary: false });
    }],
  ];
  it.each(causes)('%s', (_name, cause) => {
    const h = recorder();
    const capture = captureMapDrag(h);
    cause(capture); // nothing under way yet, so nothing to cancel
    expect(h.calls).toEqual([]);

    const held = captureMapDrag(h);
    pointer(held.overlay, 'pointerdown');
    cause(held);
    cause(held);
    pointer(held.overlay, 'pointermove', 200, 200);
    pointer(held.overlay, 'pointerup', 200, 200);
    expect(h.calls).toEqual(['start 10,20', 'cancel']);
  });
});

// ─── What the map still gets ─────────────────────────────────────────────────

describe('events on the overlay', () => {
  it.each(MOUSE)('%s does not reach the map', type => {
    const { overlay } = captureMapDrag(recorder());
    mouse(overlay, type);
    expect(map.reached).toEqual([]);
  });

  it('contextmenu opens no browser menu', () => {
    const { overlay } = captureMapDrag(recorder());
    expect(mouse(overlay, 'contextmenu').defaultPrevented).toBe(true);
    expect(mouse(overlay, 'mousedown').defaultPrevented).toBe(false);
  });

  it('wheel reaches the map', () => {
    const { overlay } = captureMapDrag(recorder());
    overlay.dispatchEvent(new Event('wheel', { bubbles: true }));
    expect(map.reached).toEqual(['wheel']);
  });

  it('one finger does not reach the map', () => {
    const { overlay } = captureMapDrag(recorder());
    touch(overlay, 'touchstart', 1);
    touch(overlay, 'touchmove', 1);
    touch(overlay, 'touchend', 0);
    touch(overlay, 'touchstart', 1);
    touch(overlay, 'touchcancel', 0);
    expect(map.reached).toEqual([]);
  });

  it('a pinch reaches the map to its last touchend, and the next single finger does not', () => {
    const { overlay } = captureMapDrag(recorder());
    touch(overlay, 'touchstart', 1);
    expect(map.reached).toEqual([]);
    touch(overlay, 'touchstart', 2);
    touch(overlay, 'touchmove', 2);
    touch(overlay, 'touchend', 1);
    touch(overlay, 'touchmove', 1);
    touch(overlay, 'touchend', 0);
    const pinch = ['touchstart', 'touchmove', 'touchend', 'touchmove', 'touchend'];
    expect(map.reached).toEqual(pinch);
    touch(overlay, 'touchstart', 1);
    touch(overlay, 'touchend', 0);
    expect(map.reached).toEqual(pinch);
  });

  it('a finger on the map from before the capture and one on the overlay are a pinch', () => {
    const h = recorder();
    const { overlay } = captureMapDrag(h);
    const second = { pointerId: 2, isPrimary: false };
    pointer(overlay, 'pointerdown', 110, 70, second);
    touch(overlay, 'touchstart', 1, [map.canvas]);
    pointer(overlay, 'pointerup', 110, 70, second);
    touch(overlay, 'touchend', 0, [map.canvas]);
    expect(h.calls).toEqual(['start 10,20', 'cancel']);
    expect(map.reached).toEqual(['touchstart', 'touchend']);
  });

  it('a finger the map never saw still mutes the mouse events that follow it', () => {
    const hover = vi.fn();
    onMapHover(hover);
    const { overlay } = captureMapDrag(recorder());
    touch(overlay, 'touchstart', 1);
    touch(overlay, 'touchend', 0);
    map.emit('mousemove', {});
    expect(hover).not.toHaveBeenCalled();
    vi.advanceTimersByTime(700);
    map.emit('mousemove', {});
    expect(hover).toHaveBeenCalledTimes(1);
  });
});

// ─── Letting go ──────────────────────────────────────────────────────────────

describe('release()', () => {
  it('gives the map back at once when nothing was dragged, and may be called twice', () => {
    const tapped = vi.fn();
    onMapTap(tapped);
    const { overlay, release } = captureMapDrag(recorder());
    mouse(overlay, 'click');
    expect(tapped).not.toHaveBeenCalled();
    release();
    release();
    expect(overlay.isConnected).toBe(false);
    expect([map.count('move'), map.count('resize')]).toEqual([0, 0]);
    mouse(map.canvas, 'click');
    expect(map.reached).toEqual(['click']);
    expect(tapped).toHaveBeenCalledTimes(1);
  });

  it('inside end: the mouse events of that press stay off the map until the next press', () => {
    const h = recorder();
    const capture = captureMapDrag({ ...h, end: p => { h.end(p); capture.release(); } });
    pointer(capture.overlay, 'pointerdown');
    pointer(capture.overlay, 'pointerup');
    expect(capture.overlay.isConnected).toBe(false);
    for (const type of ['mousemove', 'mousedown', 'mouseup', 'click']) mouse(map.canvas, type);
    mouse(map.container, 'click'); // where a click lands when its two ends differ
    expect(map.reached).toEqual([]);

    pointer(map.canvas, 'pointerdown');
    mouse(map.canvas, 'click');
    expect(map.reached).toEqual(['click']);
    expect(h.calls).toEqual(['start 10,20', 'end 10,20']);
  });

  it('just after a drag: a late click stays off the map for 700 ms', () => {
    const { overlay, release } = captureMapDrag(recorder());
    pointer(overlay, 'pointerdown');
    pointer(overlay, 'pointerup');
    vi.advanceTimersByTime(300);
    release();
    vi.advanceTimersByTime(699);
    mouse(map.canvas, 'click');
    expect(map.reached).toEqual([]);
    vi.advanceTimersByTime(1);
    mouse(map.canvas, 'click');
    expect(map.reached).toEqual(['click']);
  });

  it('with the button still held: the press stays off the map until 700 ms after it lifts', () => {
    const { overlay, release } = captureMapDrag(recorder());
    pointer(overlay, 'pointerdown');
    release();
    vi.advanceTimersByTime(5000);
    pointer(map.canvas, 'pointermove', 200, 200, { buttons: 1 });
    mouse(map.canvas, 'mousemove');
    pointer(map.canvas, 'pointerup');
    mouse(map.canvas, 'mouseup');
    mouse(map.canvas, 'click');
    expect(map.reached).toEqual([]);
    vi.advanceTimersByTime(700);
    mouse(map.canvas, 'click');
    expect(map.reached).toEqual(['click']);
  });

  it('with the button lifted outside the window: the first move without it ends the wait', () => {
    const { overlay, release } = captureMapDrag(recorder());
    pointer(overlay, 'pointerdown');
    release();
    for (let i = 0; i < 2; i++) {
      pointer(map.canvas, 'pointermove');
      vi.advanceTimersByTime(350);
    }
    mouse(map.canvas, 'mousemove');
    expect(map.reached).toEqual(['mousemove']);
  });

  it('long after a drag: the next click reaches the map', () => {
    const { overlay, release } = captureMapDrag(recorder());
    pointer(overlay, 'pointerdown');
    pointer(overlay, 'pointerup');
    vi.advanceTimersByTime(700);
    release();
    mouse(map.canvas, 'click');
    expect(map.reached).toEqual(['click']);
  });

  it('inside cancel: cancels once', () => {
    const h = recorder();
    const capture = captureMapDrag({ ...h, cancel: () => { h.cancel(); capture.release(); } });
    pointer(capture.overlay, 'pointerdown');
    map.emit('move');
    expect(h.calls).toEqual(['start 10,20', 'cancel']);
    expect(capture.overlay.isConnected).toBe(false);
  });

  it('during a pinch: the map gets the last touchend, then the overlay goes', () => {
    const h = recorder();
    const { overlay, release } = captureMapDrag(h);
    touch(overlay, 'touchstart', 2);
    release();
    pointer(overlay, 'pointerdown');
    expect(h.calls).toEqual([]);
    touch(overlay, 'touchend', 1);
    expect(overlay.isConnected).toBe(true);
    touch(overlay, 'touchend', 0);
    expect(map.reached).toEqual(['touchstart', 'touchend', 'touchend']);
    expect(overlay.isConnected).toBe(false);
  });

  it('comes from a second capture', () => {
    const first = recorder(); const second = recorder();
    const a = captureMapDrag(first);
    pointer(a.overlay, 'pointerdown');
    const b = captureMapDrag(second);
    expect(first.calls).toEqual(['start 10,20', 'cancel']);
    expect(a.overlay.isConnected).toBe(false);
    a.release(); // the earlier one's release leaves the new capture alone
    pointer(b.overlay, 'pointerdown');
    pointer(b.overlay, 'pointerup');
    expect(second.calls).toEqual(['start 10,20', 'end 10,20']);
  });

  it('comes from resetMapInput(), which leaves no guard behind', () => {
    const h = recorder();
    const { overlay } = captureMapDrag(h);
    pointer(overlay, 'pointerdown');
    resetMapInput();
    expect(h.calls).toEqual(['start 10,20', 'cancel']);
    expect(overlay.isConnected).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    mouse(map.canvas, 'click');
    expect(map.reached).toEqual(['click']);
  });
});
