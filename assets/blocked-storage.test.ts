// @vitest-environment jsdom
// The startup disclaimer and the 3D hint with site storage blocked: both still
// open and close, whether a storage call throws or reading `localStorage` does.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('./basemap.js', () => ({ switchBasemap: vi.fn(), switchProjection: vi.fn(), setBasemapLabels: vi.fn() }));
vi.mock('./terrain.js', () => ({ setTerrain3d: vi.fn(), setBuildings3d: vi.fn(), setHillshade: vi.fn() }));

import { wireDisclaimerDialog } from './ui/ui.js';

const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')!;
const denied = () => { throw new DOMException('denied', 'SecurityError'); };

const BLOCKED: [string, () => void][] = [
  ['its calls throw', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(denied);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(denied);
  }],
  ['the property throws', () => {
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, get: denied });
  }],
];

function disclaimerPage() {
  document.body.innerHTML = '<dialog id="disclaimerDialog"><button id="disclaimerAccept"></button></dialog>';
  const dialog = document.getElementById('disclaimerDialog') as HTMLDialogElement;
  dialog.showModal = vi.fn();
  dialog.close = vi.fn();
  return { dialog, accept: document.getElementById('disclaimerAccept')! };
}

// A fresh module: the hint remembers that this page has shown it.
async function hintPage() {
  document.body.innerHTML = '<div id="rotateHintToast" hidden><button id="rotateHintDismiss"></button></div>';
  vi.resetModules();
  const { maybeShowRotateHint } = await import('./terrain-hint.js');
  return {
    maybeShowRotateHint,
    toast: document.getElementById('rotateHintToast')!,
    dismiss: document.getElementById('rotateHintDismiss')!,
  };
}

// An error thrown in a listener reaches `window`, not the caller of click().
const uncaught: unknown[] = [];
const noteError = (e: ErrorEvent) => { uncaught.push(e.error); e.preventDefault(); };

beforeEach(() => {
  localStorage.clear();
  uncaught.length = 0;
  window.addEventListener('error', noteError);
});

afterEach(() => {
  window.removeEventListener('error', noteError);
  vi.restoreAllMocks();
  Object.defineProperty(globalThis, 'localStorage', original);
});

describe.each(BLOCKED)('site storage blocked: %s', (_name, block) => {
  it('shows the 3D hint once per page load', async () => {
    const { maybeShowRotateHint, toast, dismiss } = await hintPage();
    block();
    expect(() => maybeShowRotateHint()).not.toThrow();
    expect(toast.hidden).toBe(false);
    dismiss.click();
    expect(toast.hidden).toBe(true);
    maybeShowRotateHint();
    expect(toast.hidden).toBe(true);
  });

  it('opens the disclaimer and closes it on accept', () => {
    const { dialog, accept } = disclaimerPage();
    block();
    expect(() => wireDisclaimerDialog()).not.toThrow();
    expect(dialog.showModal).toHaveBeenCalledOnce();
    accept.click();
    expect(dialog.close).toHaveBeenCalledOnce();
    expect(uncaught).toEqual([]);
  });
});

describe('site storage working', () => {
  it('stores an accepted disclaimer and does not open it again', () => {
    const first = disclaimerPage();
    wireDisclaimerDialog();
    expect(first.dialog.showModal).toHaveBeenCalledOnce();
    first.accept.click();
    expect(localStorage.getItem('tm_disclaimer_accepted')).toBe('1');

    const second = disclaimerPage();
    wireDisclaimerDialog();
    expect(second.dialog.showModal).not.toHaveBeenCalled();
  });

  it('shows the 3D hint on the first visit only', async () => {
    const first = await hintPage();
    first.maybeShowRotateHint();
    expect(first.toast.hidden).toBe(false);
    first.dismiss.click();

    const second = await hintPage();
    second.maybeShowRotateHint();
    expect(second.toast.hidden).toBe(true);
  });
});
