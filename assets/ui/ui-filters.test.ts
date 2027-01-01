// @vitest-environment jsdom
// The generator MW filter: a typed value is stored and shown as typed, whichever
// control moves next, and a view's MW range shows its own numbers in the boxes.
// Year playback stops when its layer goes off, and a whole-view re-filter runs
// the generator filters once.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import type { Map as MaplibreMap } from 'maplibre-gl';
import { state } from '../state.js';
import { emit } from '../state-bus.js';
import { applyAllFilters, mwToPos } from '../filters.js';
import { seedView } from '../view-state.js';
import { stopYearPlayback, wireMwFilter, wireYearFilter } from './ui-filters.js';
import { syncPanel } from './panel-mirror.js';

const el = (id: string) => document.getElementById(id) as HTMLInputElement;
function type(id: string, value: string) {
  el(id).value = value;
  el(id).dispatchEvent(new Event('change', { bubbles: true }));
}
function slide(id: string, pos: number) {
  el(id).value = String(pos);
  el(id).dispatchEvent(new Event('input', { bubbles: true }));
}
function view(min: number, max: number) {
  state.mwFilter = { min, max };
  syncPanel();
}

describe('generator MW filter', () => {
  beforeEach(() => {
    document.body.innerHTML = `
      <input type="range" id="mwSliderMin" min="0" max="4000" value="0">
      <input type="range" id="mwSliderMax" min="0" max="4000" value="4000">
      <input type="number" id="mwMinInput"><input type="number" id="mwMaxInput">`;
    view(0, 10000);
    wireMwFilter();
  });

  it.each([1234, 1])('stores and shows a typed minimum of %i', (mw) => {
    type('mwMinInput', String(mw));
    expect(state.mwFilter).toEqual({ min: mw, max: 10000 });
    expect(el('mwMinInput').value).toBe(String(mw));
    expect(el('mwMaxInput').value).toBe('');
  });

  it('keeps a typed value when the other slider handle moves', () => {
    type('mwMinInput', '1234');
    slide('mwSliderMax', 3700);
    expect(state.mwFilter).toEqual({ min: 1234, max: 5012 });
    expect(el('mwMinInput').value).toBe('1234');

    view(0, 10000);
    type('mwMaxInput', '1234');
    slide('mwSliderMin', 1000);
    expect(state.mwFilter).toEqual({ min: 10, max: 1234 });
  });

  it('shows the range of a view in the boxes', () => {
    view(1, 100);
    expect(el('mwMinInput').value).toBe('1');
    expect(el('mwMaxInput').value).toBe('100');
  });

  it('keeps the other end of a view when one end is typed', () => {
    view(100.5, 500);
    type('mwMaxInput', '600');
    expect(state.mwFilter).toEqual({ min: 100.5, max: 600 });
  });

  it('clears an end when its box is emptied', () => {
    view(50, 500);
    type('mwMaxInput', '');
    expect(state.mwFilter).toEqual({ min: 50, max: 10000 });
    type('mwMinInput', '');
    expect(state.mwFilter).toEqual({ min: 0, max: 10000 });
  });

  it('pushes the other end along when a typed value passes it', () => {
    view(50, 500);
    type('mwMinInput', '1234');
    expect(state.mwFilter.min).toBe(1234);
    expect(state.mwFilter.max).toBeGreaterThanOrEqual(1234);
    expect(Number(el('mwSliderMax').value)).toBe(mwToPos(1234) + 1);

    type('mwMaxInput', '20');
    expect(state.mwFilter.max).toBe(20);
    expect(state.mwFilter.min).toBeLessThanOrEqual(20);
  });

  it.each([[5000, 5005], [500, 500], [1000, 1001]])('keeps a typed range of %i to %i, whichever end is typed last', (min, max) => {
    type('mwMinInput', String(min));
    type('mwMaxInput', String(max));
    expect(state.mwFilter).toEqual({ min, max });
    expect(el('mwMinInput').value).toBe(String(min));
    expect(Number(el('mwSliderMin').value)).toBeLessThan(Number(el('mwSliderMax').value));

    view(0, 10000);
    type('mwMaxInput', String(max));
    type('mwMinInput', String(min));
    expect(state.mwFilter).toEqual({ min, max });
    expect(el('mwMaxInput').value).toBe(String(max));
  });

  it('never lets a dragged end pass the one that stays', () => {
    view(0, 1.6);
    slide('mwSliderMin', 4000);
    expect(state.mwFilter.min).toBeLessThanOrEqual(1.6);

    view(1.4, 100);
    slide('mwSliderMax', 0);
    expect(state.mwFilter.max).toBeGreaterThanOrEqual(1.4);
  });
});

describe('year playback', () => {
  beforeAll(wireYearFilter);
  beforeEach(() => {
    vi.useFakeTimers();
    document.body.innerHTML = '<button id="yearPlayBtn"></button>';
    el('yearPlayBtn').click();
  });
  afterEach(() => {
    stopYearPlayback();
    vi.useRealTimers();
  });

  it('stops when the generators layer goes off', () => {
    expect(state.yearPlayback.active).toBe(true);
    emit('layer:visibility', { id: 'eia-generators', visible: false });
    expect(state.yearPlayback.active).toBe(false);
    const { year } = state.yearFilter;
    vi.advanceTimersByTime(state.yearPlayback.speedMs * 3);
    expect(state.yearFilter.year).toBe(year);
  });

  it('goes on when another layer goes off or its own comes on', () => {
    emit('layer:visibility', { id: 'osm-substations-points', visible: false });
    emit('layer:visibility', { id: 'eia-generators', visible: true });
    expect(state.yearPlayback.active).toBe(true);
  });
});

describe('applyAllFilters', () => {
  afterEach(() => {
    state.map = null;
    state.mapReady = false;
  });

  it('writes the generator filter once for the appliers and once for the conditions', () => {
    seedView({});
    const setFilter = vi.fn();
    state.map = { getLayer: () => ({}), setFilter, setFeatureState: () => {}, getSource: () => undefined } as unknown as MaplibreMap;
    state.mapReady = true;
    applyAllFilters();
    expect(setFilter.mock.calls.filter(([id]) => id === 'eia-gen-circles')).toHaveLength(2);
  });
});
