// @vitest-environment jsdom
// The reload notice: what a failed dynamic import shows, and that only a click reloads.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { initReloadNotice } from './reload-notice.js';

const reload = vi.fn();
const notices = () => [...document.querySelectorAll<HTMLElement>('.rotate-hint-toast--top')];
const buttons = () => [...notices()[0].querySelectorAll('button')];

function fail(): Event {
  const e = new Event('vite:preloadError', { cancelable: true });
  window.dispatchEvent(e);
  return e;
}

beforeAll(() => initReloadNotice());

beforeEach(() => {
  document.body.innerHTML = '<main><div id="rotateHintToast" hidden></div></main>';
  reload.mockClear();
  vi.stubGlobal('location', { reload });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the reload notice', () => {
  it('shows one notice with Reload and a close button, beside the rotate hint', () => {
    fail();
    fail();
    expect(notices()).toHaveLength(1);
    const el = notices()[0];
    expect(el.parentElement?.tagName).toBe('MAIN');
    expect(el.getAttribute('role')).toBe('status');
    expect(el.querySelector('span')?.textContent)
      .toBe('Part of the map could not be loaded. A newer version may be available.');
    expect(buttons().map(b => b.getAttribute('aria-label') ?? b.textContent)).toEqual(['Reload', 'Dismiss']);
  });

  it('leaves the event alone, so the import still rejects for its caller', () => {
    expect(fail().defaultPrevented).toBe(false);
    expect(notices()).toHaveLength(1);
  });

  it('reloads on the Reload button only, once', () => {
    fail();
    expect(reload).not.toHaveBeenCalled();
    buttons()[0].click();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('goes away when dismissed and comes back for a later failure', () => {
    fail();
    buttons()[1].click();
    expect(notices()).toHaveLength(0);
    expect(reload).not.toHaveBeenCalled();
    fail();
    expect(notices()).toHaveLength(1);
  });

  it('shows nothing while the browser is offline', () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    fail();
    expect(notices()).toHaveLength(0);
  });
});
