// regionFeatures() over the real layer-data.ts and a stubbed fetch: null (no outlines) when the boundary file cannot be
// loaded, an empty list for a file without features.
// Deps: per-region.ts, state.ts, constants.ts (DATA); fflate (the reply is a gzip stream).
import { beforeEach, expect, it, vi } from 'vitest';
import { gzipSync, strToU8 } from 'fflate';
import { state } from '../state.js';
import { DATA } from '../constants.js';
import { regionFeatures } from './per-region.js';

const EMPTY = gzipSync(strToU8('{"type":"FeatureCollection","features":[]}'));
const fetchMock = vi.fn<(url: string) => Promise<Response>>();
vi.stubGlobal('fetch', fetchMock);
vi.spyOn(console, 'warn').mockImplementation(() => {});

beforeEach(() => {
  fetchMock.mockReset();
  state.sourcesLoaded = {};
  state.sourcesData = {};
});

it('gives null when the boundary file cannot be loaded', async () => {
  fetchMock.mockResolvedValue(new Response(null, { status: 404 }));
  expect(await regionFeatures('states', new Set(['TX']))).toBeNull();
  expect(fetchMock.mock.calls.map(c => c[0])).toEqual([DATA.us_states]);
});

it('gives an empty list for a boundary file without features', async () => {
  fetchMock.mockResolvedValue(new Response(EMPTY));
  expect(await regionFeatures('states', new Set(['TX']))).toEqual([]);
  expect(fetchMock.mock.calls.map(c => c[0])).toEqual([DATA.us_states]);
});
