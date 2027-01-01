// ensureSubstationIndex() over the real layer-data.ts and a stubbed fetch: a failed and an empty file are refused alike;
// the next call fetches a failed file again and refuses an empty one without a second fetch.
// Deps: substation-index.ts, state.ts, constants.ts (DATA); fflate (the reply is a gzip stream).
import { beforeEach, expect, it, vi } from 'vitest';
import { gzipSync, strToU8 } from 'fflate';
import { state } from '../../state.js';
import { DATA } from '../../constants.js';
import { _resetSubstationIndex, ensureSubstationIndex } from './substation-index.js';

const file = (features: object[]) => gzipSync(strToU8(JSON.stringify({ type: 'FeatureCollection', features })));
const SUB = {
  type: 'Feature', geometry: { type: 'Point', coordinates: [-119.8, 39.5] },
  properties: { hifld_id: '1', name: 'ALPHA', max_kv: 345, states: '|NV|', ba: '|NEVP|' },
};
const REFUSED = { ok: false, reason: 'the substation list could not be loaded; try again' };
const fetchMock = vi.fn<(url: string) => Promise<Response>>();
vi.stubGlobal('fetch', fetchMock);
vi.spyOn(console, 'warn').mockImplementation(() => {});

beforeEach(() => {
  _resetSubstationIndex();
  fetchMock.mockReset();
  state.sourcesLoaded = {};
  state.sourcesData = {};
});

it('refuses when the file cannot be loaded, and the next call fetches it again', async () => {
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 404 })).mockResolvedValueOnce(new Response(file([SUB])));
  expect(await ensureSubstationIndex()).toEqual(REFUSED);
  const next = await ensureSubstationIndex();
  expect(next.ok && next.result.subs.map(s => s.id)).toEqual(['1']);
  expect(fetchMock.mock.calls.map(c => c[0])).toEqual([DATA.hifld_substations, DATA.hifld_substations]);
});

it('refuses a file without features, and the next call refuses without a second fetch', async () => {
  fetchMock.mockResolvedValue(new Response(file([])));
  expect(await ensureSubstationIndex()).toEqual(REFUSED);
  expect(await ensureSubstationIndex()).toEqual(REFUSED);
  expect(fetchMock.mock.calls.map(c => c[0])).toEqual([DATA.hifld_substations]);
});
