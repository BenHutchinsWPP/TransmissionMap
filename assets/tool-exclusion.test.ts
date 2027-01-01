// @vitest-environment jsdom
// Starting Measure or edit mode closes the map selection tool (through toolHooks.deactivateSelect), view mode does not,
// and edit mode hides the Select button.
// Deps: measure.js, user-data/user-data-draw.js (setMode), tool-mode.js, state.js, all real; map-input.js is real too,
//       over a stub map.
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import { initMeasure } from './measure.js';
import { setMode } from './user-data/user-data-draw.js';
import { toolHooks } from './tool-mode.js';
import { state } from './state.js';

const select = vi.fn<() => void>();
const measureBtn = () => document.getElementById('measureBtn')!;

beforeAll(() => {
  document.body.innerHTML = '<button id="measureBtn" aria-pressed="false"></button><button id="selectBtn"></button>';
  state.map = {
    getSource: () => ({ setData() {} }),
    getCanvas: () => document.createElement('canvas'),
    doubleClickZoom: { disable() {}, enable() {} },
  } as unknown as typeof state.map;
  initMeasure();
});
beforeEach(() => {
  setMode('view');
  select.mockClear();
  toolHooks.deactivateSelect = select;
});

describe('the selection tool gives way', () => {
  it('to Measure, which still starts and stops by its button', () => {
    measureBtn().click();
    expect(state.measure.active).toBe(true);
    expect(select).toHaveBeenCalledTimes(1);
    measureBtn().click();
    expect(state.measure.active).toBe(false);
    expect(select).toHaveBeenCalledTimes(1);
  });

  // Opening the card leaves edit mode through setMode('view'), so that must not close it.
  it('to edit mode, not to view mode', () => {
    setMode('view');
    expect(select).not.toHaveBeenCalled();
    setMode('edit');
    expect(select).toHaveBeenCalledTimes(1);
  });

  it('its button is hidden in edit mode only', () => {
    const btn = document.getElementById('selectBtn')!;
    setMode('edit');
    expect(btn.hidden).toBe(true);
    setMode('view');
    expect(btn.hidden).toBe(false);
  });
});
