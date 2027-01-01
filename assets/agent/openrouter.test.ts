// A reply that stopped at its token limit: chat() marks it `truncated`, ask()
// passes the mark to the answer and does not dispatch a tool call the limit
// cut. fetch is stubbed (no request leaves the test) and the map API is mocked.
// Deps: openrouter.ts, loop.ts, ../map-api.js (mocked).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../map-api.js', () => {
  const calls = ['listLayers', 'setLayerVisible', 'setWhere', 'setArea', 'setStyle', 'clearStyle',
    'setBasemap', 'setCamera', 'fitTo', 'describe', 'query', 'count', 'aggregate', 'setSelection',
    'showTable', 'copyToMyData', 'undo', 'redo', 'reset', 'shareLink'];
  return {
    BASEMAPS: ['light', 'dark', 'street', 'topo', 'aerial', 'hydro'],
    ...Object.fromEntries(calls.map(n => [n, vi.fn(() => ({ ok: true, result: { done: n } }))])),
  };
});

import * as api from '../map-api.js';
import { ask, newSession, type Session } from './loop.js';
import { chat, type ChatMessage } from './openrouter.js';

const KEY = 'sk-or-v1-' + '0123456789abcdef'.repeat(4);
const fn = (name: string) => (api as unknown as Record<string, ReturnType<typeof vi.fn>>)[name];

let callSeq = 0;
const reply = (finish: string, content: string | null, ...calls: [string, string][]) => new Response(JSON.stringify({
  choices: [{ finish_reason: finish, message: { role: 'assistant', content,
    ...(calls.length && { tool_calls: calls.map(([name, args]) => ({ id: `call_${++callSeq}`, type: 'function', function: { name, arguments: args } })) }) } }],
  usage: { cost: 0.0002 },
}), { status: 200 });

function serve(...queue: Response[]) {
  vi.stubGlobal('fetch', vi.fn(async () => {
    const next = queue.shift();
    if (!next) throw new Error('unexpected request');
    return next;
  }));
}
const toolMessages = (s: Session) => s.messages.filter((m): m is Extract<ChatMessage, { role: 'tool' }> => m.role === 'tool');

let session: Session;
beforeEach(() => {
  vi.clearAllMocks();
  session = newSession();
  vi.stubGlobal('location', { href: 'https://www.wpptx.org/TransmissionMap/', origin: 'https://www.wpptx.org' });
});
afterEach(() => { vi.unstubAllGlobals(); });

const CUT_ARGS = '{"layerId":"eia-gen';

describe('a reply that stopped at its token limit', () => {
  it('chat() marks it truncated, and leaves the key out of a finished one', async () => {
    serve(reply('length', 'partial'), reply('stop', 'done'));
    expect(await chat([], [], { key: KEY })).toMatchObject({ ok: true, truncated: true });
    expect(await chat([], [], { key: KEY })).not.toHaveProperty('truncated');
  });

  it('ask() answers with the partial text, marked truncated', async () => {
    serve(reply('length', 'The largest plants are'));
    expect(await ask(session, 'x', { key: KEY })).toMatchObject({ kind: 'answer', text: 'The largest plants are', truncated: true });
  });

  it('ask() marks an answer with no text at all', async () => {
    serve(reply('length', null));
    expect(await ask(session, 'x', { key: KEY })).toMatchObject({ kind: 'answer', text: '', truncated: true });
  });

  it('a cut call is not dispatched, is told why, and the loop goes on', async () => {
    serve(reply('length', null, ['setWhere', CUT_ARGS]), reply('stop', 'done'));
    const r = await ask(session, 'x', { key: KEY });
    expect(fn('setWhere')).not.toHaveBeenCalled();
    expect(r).toMatchObject({ kind: 'answer', text: 'done', runs: [{ name: 'setWhere', outcome: { ok: false, reason: expect.stringMatching(/token limit/) } }] });
    expect(toolMessages(session)).toHaveLength(1);
    expect(toolMessages(session)[0].content).toMatch(/token limit/);
    expect(r).not.toHaveProperty('truncated');
  });

  it('a cut last call with blank arguments is not dispatched', async () => {
    serve(reply('length', null, ['clearStyle', '']), reply('stop', 'done'));
    await ask(session, 'x', { key: KEY });
    expect(fn('clearStyle')).not.toHaveBeenCalled();
  });

  it('a complete call before a cut one runs', async () => {
    serve(reply('length', null, ['clearStyle', '{}'], ['setWhere', CUT_ARGS]), reply('stop', 'done'));
    await ask(session, 'x', { key: KEY });
    expect(fn('clearStyle')).toHaveBeenCalledTimes(1);
    expect(fn('setWhere')).not.toHaveBeenCalled();
    expect(toolMessages(session)[1].content).toMatch(/token limit/);
  });
});
