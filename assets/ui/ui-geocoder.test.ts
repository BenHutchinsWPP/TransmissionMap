// @vitest-environment jsdom
// Place search: closing it ends the running request, and a search that cannot
// be answered says so in place of any earlier results.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { clearDiagLog, getDiagLog } from '../diag-log.js';
import { wireGeocoder } from './ui-geocoder.js';

const build = vi.hoisted(() => ({ key: 'k-secret' }));
vi.mock('../constants.js', async (orig) => ({ ...await orig<object>(), get ESRI_TOKEN() { return build.key; } }));
vi.mock('../map-input.js', () => ({ onMapTap: () => () => {} }));

const denver = () => new Response(JSON.stringify({ candidates: [{ address: 'Denver, CO, USA', location: { x: -105, y: 39.7 } }] }));

let answer: (r: Response) => void;
let signal: AbortSignal;
const input = () => document.getElementById('geocoderInput') as HTMLInputElement;
const results = () => document.getElementById('geocoderResults')!;
const press = (key: string) => input().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
const settle = () => new Promise(r => setTimeout(r, 0));
const UNAVAILABLE = 'Place search is unavailable right now.';

beforeEach(() => {
  build.key = 'k-secret';
  clearDiagLog();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.stubGlobal('fetch', vi.fn((_url: string, init: { signal: AbortSignal }) => new Promise<Response>((resolve, reject) => {
    answer = resolve;
    signal = init.signal;
    signal.addEventListener('abort', () => reject(signal.reason));
  })));
  document.body.innerHTML = '<div id="geocoder"><input id="geocoderInput"><div id="geocoderResults" hidden></div></div>';
  wireGeocoder();
  input().value = 'Denver';
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('place search', () => {
  it('stays closed when Escape is pressed while the request runs', async () => {
    press('Enter');
    press('Escape');
    answer(denver());
    await settle();
    expect(signal.aborted).toBe(true);
    expect(results().hidden).toBe(true);
    expect(results().textContent).toBe('');
    expect(getDiagLog()).toEqual([]);
  });

  it('says it is unavailable when a search fails, and logs it without the key', async () => {
    press('Enter');
    answer(denver());
    await settle();
    expect(results().hidden).toBe(false);
    expect(results().textContent).toContain('Denver');

    press('Enter');
    answer(new Response('', { status: 500 }));
    await settle();
    expect(results().hidden).toBe(false);
    expect(results().querySelector('.search-no-results')?.textContent).toBe(UNAVAILABLE);
    expect(results().textContent).toBe(UNAVAILABLE);
    const log = getDiagLog();
    expect(log).toHaveLength(1);
    expect(log[0].detail).toContain('500');
    expect(log[0].detail).not.toContain('k-secret');
  });

  it('says it is unavailable in a build with no key, and asks nothing', async () => {
    build.key = '';
    press('Enter');
    await settle();
    expect(results().hidden).toBe(false);
    expect(results().textContent).toBe(UNAVAILABLE);
    expect(fetch).not.toHaveBeenCalled();
  });
});
