// @vitest-environment jsdom
// The map credit box, with MapLibre's own AttributionControl on a small fake map:
// when it folds by itself, when it stays, and the legend edge the CSS wraps it beside.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AttributionControl, type Map as MapLibreMap } from 'maplibre-gl';
import { foldCreditsOnce, trackLegendEdge } from './map.js';
import { emit } from './state-bus.js';

vi.mock('maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url', () => ({ default: 'worker.js' }));
vi.mock('maplibre-gl', async (importOriginal) => ({
  ...await importOriginal<typeof import('maplibre-gl')>(),
  setWorkerUrl: () => {},
  addProtocol: () => {},
}));

type Handler = (e: object) => void;

function setup({ width = 390, credit = true } = {}) {
  const container = document.body.appendChild(document.createElement('div'));
  Object.defineProperty(container, 'clientWidth', { value: width });
  const handlers = new Map<string, Set<Handler>>();
  const tileManagers: Record<string, object> = {};
  const map = {
    style: { stylesheet: {}, tileManagers },
    on(type: string, fn: Handler) { handlers.set(type, (handlers.get(type) ?? new Set()).add(fn)); },
    off(type: string, fn: Handler) { handlers.get(type)?.delete(fn); },
    fire(type: string, data: object = {}) { handlers.get(type)?.forEach(fn => fn({ type, ...data })); },
    getContainer: () => container,
    getCanvasContainer: () => ({ offsetWidth: width }),
    _getUIString: (key: string) => key,
  };
  const control = new AttributionControl({ compact: true });
  const box = control.onAdd(map as unknown as MapLibreMap);
  container.appendChild(box);
  foldCreditsOnce(map as unknown as MapLibreMap, control);

  const addCredit = () => {
    tileManagers.a = { used: true, getSource: () => ({ attribution: '<a href="https://example.org/">Source</a>' }) };
    map.fire('sourcedata', { dataType: 'source', sourceDataType: 'metadata' });
  };
  if (credit) addCredit();
  return {
    box,
    addCredit,
    isOpen: () => box.classList.contains('maplibregl-compact-show'),
    click: () => box.querySelector('summary')!.click(),
    readerMove: () => map.fire('movestart', { originalEvent: new Event('wheel') }),
    appMove: () => map.fire('movestart'),
    drag: () => map.fire('drag'),
  };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); document.body.innerHTML = ''; });

describe('the credit box on a small map', () => {
  it('folds 5 s after map:ready, not before', () => {
    const m = setup();
    vi.advanceTimersByTime(60_000);
    emit('map:ready');
    vi.advanceTimersByTime(4999);
    expect(m.isOpen()).toBe(true);
    vi.advanceTimersByTime(1);
    expect(m.isOpen()).toBe(false);
  });

  it("folds at the reader's move, not at the app's own", () => {
    const m = setup();
    m.appMove();
    expect(m.isOpen()).toBe(true);
    m.readerMove();
    expect(m.isOpen()).toBe(false);
  });

  it.each(['the timer', "the reader's move"])('folds once only: opened again after %s, it stays', (first) => {
    const m = setup();
    emit('map:ready');
    if (first === 'the timer') vi.advanceTimersByTime(5000); else m.readerMove();
    expect(m.isOpen()).toBe(false);
    m.click();
    m.readerMove();
    m.drag();
    vi.advanceTimersByTime(60_000);
    expect(m.isOpen()).toBe(true);
  });

  it('opened by hand before map:ready, it stays', () => {
    const m = setup();
    m.click();
    m.click();
    emit('map:ready');
    vi.advanceTimersByTime(60_000);
    m.readerMove();
    m.drag();
    expect(m.isOpen()).toBe(true);
  });

  it('closed by hand, it stays closed', () => {
    const m = setup();
    emit('map:ready');
    m.click();
    m.readerMove();
    vi.advanceTimersByTime(60_000);
    expect(m.isOpen()).toBe(false);
  });

  it('keeps its one fold while there is no credit yet', () => {
    const m = setup({ credit: false });
    emit('map:ready');
    m.readerMove();
    vi.advanceTimersByTime(5000);
    m.addCredit();
    expect(m.isOpen()).toBe(true);
    m.readerMove();
    expect(m.isOpen()).toBe(false);
  });

  it('stays while the focus is inside, and folds at the next move after it leaves', () => {
    const m = setup();
    const link = m.box.querySelector('a')!;
    link.focus();
    emit('map:ready');
    m.readerMove();
    vi.advanceTimersByTime(5000);
    expect(m.isOpen()).toBe(true);
    link.blur();
    m.readerMove();
    expect(m.isOpen()).toBe(false);
  });
});

describe('the credit box on a wide map', () => {
  it('folds by neither time nor a move that is no drag', () => {
    const m = setup({ width: 1440 });
    emit('map:ready');
    m.readerMove();
    vi.advanceTimersByTime(60_000);
    expect(m.isOpen()).toBe(true);
  });

  it('folds on drag until its button is used', () => {
    const m = setup({ width: 1440 });
    m.drag();
    expect(m.isOpen()).toBe(false);
    m.click();
    m.drag();
    expect(m.isOpen()).toBe(true);
  });
});

describe('the legend edge', () => {
  it("follows the legend's size, and is 0px when it is hidden", () => {
    let resized = () => {};
    let observed: Element | undefined;
    vi.stubGlobal('ResizeObserver', class {
      constructor(fn: () => void) { resized = fn; }
      observe(el: Element) { observed = el; }
    });
    document.body.innerHTML = '<div id="map"></div><div id="legendContainer"></div>';
    const map = document.getElementById('map')!;
    const legend = document.getElementById('legendContainer')!;
    let width = 0;
    Object.defineProperty(legend, 'offsetLeft', { get: () => (width ? 12 : 0) });
    Object.defineProperty(legend, 'offsetWidth', { get: () => width });
    trackLegendEdge(map);
    expect(observed).toBe(legend);
    const edgeAt = (w: number) => {
      width = w;
      resized();
      return map.style.getPropertyValue('--legend-right');
    };
    expect(edgeAt(206)).toBe('218px');
    expect(edgeAt(260)).toBe('272px');
    expect(edgeAt(0)).toBe('0px');
  });
});
