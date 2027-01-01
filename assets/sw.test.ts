// Which copy of a same-origin file sw.js answers with: the network's or the
// stored one. Runs the real sw.js with a fake network and a fake cache, so
// install, activation and the browser's own cache matching are not covered.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const SOURCE = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
const ORIGIN = 'https://map.example';
const SCRIPT = '/assets/a-1.js';

function reply(body: string, status = 200, type = 'text/javascript'): Response {
  return new Response(body, { status, headers: { 'content-type': type } });
}

/** Ask the worker for `path`; `stored` is the body cached for it before the request. */
async function ask(path: string, network: () => Response, stored?: string) {
  const store = new Map<string, Response>();
  const url = ORIGIN + path;
  if (stored !== undefined) store.set(url, reply(stored));

  type FetchEvent = { request: Request; respondWith(r: Promise<Response>): void };
  let onFetch: ((e: FetchEvent) => void) | undefined;
  runInNewContext(SOURCE, {
    URL,
    self: {
      location: { origin: ORIGIN },
      addEventListener(type: string, fn: (e: FetchEvent) => void) { if (type === 'fetch') onFetch = fn; },
    },
    caches: {
      open: async () => ({ put: async (req: Request, res: Response) => { store.set(req.url, res); } }),
      match: async (req: Request) => store.get(req.url)?.clone(),
    },
    fetch: async () => network(),
  });

  let answer: Promise<Response> | undefined;
  onFetch!({ request: new Request(url), respondWith(r) { answer = r; } });
  const response = await answer!;
  return { status: response.status, body: await response.text(), stored: await store.get(url)?.text() };
}

describe('sw.js: network first, with the stored copy behind it', () => {
  it('answers with the stored code file when the server no longer has it', async () => {
    expect(await ask(SCRIPT, () => reply('gone', 404, 'text/html'), 'old code'))
      .toEqual({ status: 200, body: 'old code', stored: 'old code' });
  });

  it('passes the 404 on when no copy is stored', async () => {
    expect(await ask(SCRIPT, () => reply('gone', 404, 'text/html')))
      .toEqual({ status: 404, body: 'gone', stored: undefined });
  });

  it('never answers for a page from a stored copy while the server answers', async () => {
    expect(await ask('/canvas.html', () => reply('gone', 404, 'text/html'), 'old page'))
      .toMatchObject({ status: 404, body: 'gone' });
  });

  it.each([
    [SCRIPT, 'text/javascript'],
    ['/canvas.html', 'text/html'],
  ])('answers from the network and stores the copy: %s', async (path, type) => {
    expect(await ask(path, () => reply('new', 200, type), 'old'))
      .toEqual({ status: 200, body: 'new', stored: 'new' });
  });

  it('answers with the stored copy when the network fails', async () => {
    expect(await ask('/canvas.html', () => { throw new TypeError('offline'); }, 'old page'))
      .toMatchObject({ status: 200, body: 'old page' });
  });

  it('keeps the stored code file when the server sends a page in its place', async () => {
    expect(await ask(SCRIPT, () => reply('<html>', 200, 'text/html; charset=utf-8'), 'old code'))
      .toEqual({ status: 200, body: 'old code', stored: 'old code' });
  });
});
