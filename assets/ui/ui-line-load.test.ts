// @vitest-environment jsdom
// The Line tab of a HIFLD line over the real layer-data.ts and a stubbed fetch: when the substations file cannot be
// loaded, or holds none, the tab opens and says that its ends may be swapped, with no error of its own.
// Deps: ui-line.ts, test-drawer-env.ts, drawer-test-names.ts, state.ts, constants.ts (DATA); lines/line-read.js is
//       mocked (one way); fflate (the reply is a gzip stream).
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { gzipSync, strToU8 } from 'fflate';
import { installDrawerEnv, resetDrawerEnv } from './test-drawer-env.js';
import { state } from '../state.js';
import { DATA } from '../constants.js';
import { t } from '../../src/i18n/index.js';

vi.mock('../lines/line-read.js', () => ({
  chainGeometry: vi.fn(async () => ({ ok: true, result: {
    chain: -1, startSub: null, endSub: null, snapshot: null,
    ways: [{ fid: 102, rev: false, length_km: 11.1, geometry: { type: 'LineString', coordinates: [[0, 0], [0.1, 0]] } }],
  } })),
  lookup: vi.fn(async () => ({ ok: true, result: { row: 1, length_km: 11.1, chain: -1, circuits: -1 } })),
}));

const { openLineTools } = await import('./ui-line.js');
const { closeLine, linePanel } = await import('./drawer-test-names.js');

const LINE = { layerId: 'hifld-transmission-lines', fid: 102, properties: { SUB_1: 'NORTH', SUB_2: 'TAP123', VOLTAGE: 345 } };
const file = (features: object[]) => gzipSync(strToU8(JSON.stringify({ type: 'FeatureCollection', features })));
const sub = (name: string, x: number) => ({ type: 'Feature', properties: { name }, geometry: { type: 'Point', coordinates: [x, 0.001] } });
const UNKNOWN = t('line.hifldEnds', { a: 'NORTH', b: 'TAP123' });
const MATCHED = t('line.hifldMatched', { a: 'NORTH', b: 'TAP123' });
const fetchMock = vi.fn<(url: string) => Promise<Response>>();

beforeEach(() => {
  installDrawerEnv();
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  Object.assign(state.map!, {
    getSource: () => undefined, addSource: () => {}, removeSource: () => {},
    getLayer: () => undefined, addLayer: () => {}, removeLayer: () => {}, querySourceFeatures: () => [],
  });
  fetchMock.mockReset();
  state.sourcesLoaded = {};
  state.sourcesData = {};
});
afterEach(() => { closeLine(); resetDrawerEnv(); });

it.each([
  ['cannot be loaded', () => new Response(null, { status: 404 }), UNKNOWN],
  ['holds no substation', () => new Response(file([])), UNKNOWN],
  ['holds both names', () => new Response(file([sub('North', 0), sub('Tap123', 0.1)])), MATCHED],
])('names the ends when the substations file %s', async (_, reply, note) => {
  fetchMock.mockImplementation(async () => reply());
  await openLineTools(LINE);
  await vi.waitFor(() => expect(linePanel().textContent).toContain(note));
  expect(linePanel().querySelector('[role="alert"]')?.textContent ?? '').toBe('');
  expect(fetchMock.mock.calls.map(c => c[0])).toEqual([DATA.hifld_substations]);
});
