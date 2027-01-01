// @vitest-environment jsdom
// Tools ▸ Wildfire: the entry stands after Proximity in the real index.html
// menu, switches the Present view's layers on and opens its table; a production
// registry gets no entry.
// Deps: ui-menubar.js, state.js, state-bus.js, index.html (read);
// table-open.js and proximity-open.js are mocked.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';

const table = vi.hoisted(() => ({
  openTable: vi.fn(async () => {}),
  restoreDrawer: vi.fn(async () => {}),
  zoomToSelection: vi.fn(async () => {}),
}));
vi.mock('./table-open.js', () => table);
vi.mock('./proximity-open.js', () => ({ openProximity: vi.fn(async () => {}) }));

const ID = 'wildfire-board';
const LIVE = 'wildfire-live';
const item = () => document.querySelector<HTMLButtonElement>('[data-action="open-wildfire"]');
const toolsBtn = () => document.querySelector<HTMLButtonElement>('#toolsMenuBtn')!;

// Each wiring comes from fresh modules; the document listeners it adds are taken off after the test.
const added: [string, EventListenerOrEventListenerObject][] = [];
async function wire() {
  vi.resetModules();
  const { state } = await import('../state.js');
  const bus = await import('../state-bus.js');
  const { wireMenubar } = await import('./ui-menubar.js');
  const real = document.addEventListener.bind(document);
  vi.spyOn(document, 'addEventListener').mockImplementation((type: string, fn: EventListenerOrEventListenerObject) => {
    added.push([type, fn]);
    real(type, fn);
  });
  wireMenubar();
  state.mapReady = true;
  state.map = { getLayer: () => undefined, getSource: () => undefined, getZoom: () => 4 } as unknown as typeof state.map;
  const writes = vi.fn();
  bus.on('url:write', writes);
  return { state, writes };
}

beforeEach(() => {
  document.body.innerHTML = new DOMParser()
    .parseFromString(readFileSync('index.html', 'utf8'), 'text/html').querySelector('#menubar')!.outerHTML;
  table.openTable.mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const [type, fn] of added.splice(0)) document.removeEventListener(type, fn);
});

describe('Tools ▸ Wildfire', () => {
  it('stands after Proximity', async () => {
    await wire();
    expect(item()!.textContent).toBe('Wildfire');
    expect(item()!.previousElementSibling!.getAttribute('data-action')).toBe('open-proximity');
    expect(item()!.closest('.menu-wrap')!.contains(toolsBtn())).toBe(true);
  });

  it('switches the layers of the view on in one commit, then opens its table with focus on the Tools button', async () => {
    const { state, writes } = await wire();
    state.layerVisibility[ID] = false;
    let seen: unknown[] = [];
    table.openTable.mockImplementationOnce(async () => { seen = [state.layerVisibility[ID], state.layerVisibility[LIVE], document.activeElement]; });
    toolsBtn().click();
    item()!.click();
    expect(seen).toEqual([true, true, toolsBtn()]);
    expect(table.openTable.mock.calls).toEqual([[{ layerId: ID }]]);
    expect(writes).toHaveBeenCalledTimes(1);
    expect(item()!.closest<HTMLElement>('.menu-dropdown')!.hidden).toBe(true);
  });

  it('only opens the table when the layers are on', async () => {
    const { state, writes } = await wire();
    state.layerVisibility[ID] = state.layerVisibility[LIVE] = true;
    item()!.click();
    expect(state.layerVisibility[ID]).toBe(true);
    expect(writes).not.toHaveBeenCalled();
    expect(table.openTable.mock.calls).toEqual([[{ layerId: ID }]]);
  });

  it('is absent from a production build', async () => {
    vi.stubEnv('DEV', false);
    await wire();
    expect(document.querySelector('[data-action="open-proximity"]')).not.toBeNull();
    expect(item()).toBeNull();
    expect(document.body.textContent).not.toContain('Wildfire');
  });
});
