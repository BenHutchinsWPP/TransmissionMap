// A whole-dataset read recovers by itself (dataset-query.ts scope 'dataset', the real reader over
// columns/fixtures): after the reader module failed to load, after index.json named a file the host no longer
// has, and after a held file went away between two calls.
// Deps: dataset-query.js, columns/columns-read.js (its import made to fail in one case), columns/fixtures (served by a fetch stub).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';

const FIX = 'assets/columns/fixtures/analysis/';
const TL = 'osm-transmission-lines';
const FILE = 'columns/osm_transmission_lines.9159ada3.parquet';
const READER = '../columns/columns-read.js';

let staleIndexes = 0;     // how many index.json replies still name a file the host does not have
let fileGone = false;
let indexFetches = 0;

async function serve(url: string, init?: RequestInit): Promise<Response> {
  const name = url.replace(/^data\/analysis\//, '');
  if (name === 'index.json') {
    indexFetches++;
    const text = readFileSync(`${FIX}index.json`, 'utf8');
    return new Response(staleIndexes-- > 0 ? text.replace('osm_transmission_lines.9159ada3', 'osm_transmission_lines.00000000') : text);
  }
  if (name !== FILE || fileGone) return new Response('', { status: 404 });
  const bytes = readFileSync(FIX + name);
  const m = new Headers(init?.headers).get('range')!.match(/^bytes=(\d+)-(\d+)$/)!;
  return new Response(new Uint8Array(bytes.subarray(Number(m[1]), Number(m[2]) + 1)), { status: 206 });
}

beforeEach(() => {
  vi.resetModules();
  staleIndexes = 0;
  fileGone = false;
  indexFetches = 0;
  vi.stubGlobal('fetch', vi.fn(serve));
});
afterEach(() => { vi.doUnmock(READER); vi.unstubAllGlobals(); });

const WHOLE = { ok: true, result: { complete: true } };

describe('a whole-dataset read', () => {
  it('works on the next call after the reader failed to load', async () => {
    let down = true;
    vi.doMock(READER, async importOriginal => {
      if (down) throw new Error('chunk not loaded');
      return importOriginal();
    });
    const { count } = await import('./dataset-query.js');
    expect(await count(TL)).not.toMatchObject(WHOLE);
    down = false;
    expect(await count(TL)).toMatchObject(WHOLE);
  });

  it('reads the index again, once, when it names a file that is gone', async () => {
    const { count } = await import('./dataset-query.js');
    staleIndexes = 1;
    expect(await count(TL)).toMatchObject(WHOLE);
    expect(indexFetches).toBe(2);
  });

  it('stops after one retry, and the next call starts from a new index', async () => {
    const { count } = await import('./dataset-query.js');
    staleIndexes = 2;
    expect(await count(TL)).not.toMatchObject(WHOLE);
    expect(indexFetches).toBe(2);
    expect(await count(TL)).toMatchObject(WHOLE);
    expect(indexFetches).toBe(3);
  });

  it('works on the next call after a held file went away during a read', async () => {
    const { count, aggregate } = await import('./dataset-query.js');
    expect(await count(TL)).toMatchObject(WHOLE);   // the footer is held now
    fileGone = true;
    expect(await aggregate(TL, { groupBy: 'admin1' })).not.toMatchObject(WHOLE);
    expect(indexFetches).toBe(1);
    fileGone = false;
    expect(await aggregate(TL, { groupBy: 'admin1' })).toMatchObject(WHOLE);
    expect(indexFetches).toBe(2);
  });
});
