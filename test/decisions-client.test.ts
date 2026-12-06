import { afterEach, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { DecisionApiError, OpenRouterDecisions } from '../src/parse/decisions.js';

const KEY = 'sk-or-test-secret-key-0123456789';
const servers: Server[] = [];
afterEach(() => servers.splice(0).forEach((s) => (s.close(), s.closeAllConnections())));

type Seen = { path?: string; auth?: string; body?: Record<string, unknown> };

async function server(reply: (seen: Seen) => { status: number; body: string; delayMs?: number }) {
  const seen: Seen = {};
  const srv = createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    Object.assign(seen, { path: req.url, auth: req.headers.authorization, body: JSON.parse(raw) });
    const r = reply(seen);
    if (r.delayMs) await new Promise((ok) => setTimeout(ok, r.delayMs));
    res.writeHead(r.status, { 'Content-Type': 'application/json' });
    res.end(r.body);
  });
  servers.push(srv);
  await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', () => ok()));
  return { url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}/`, seen };
}

const REQUEST = { state: 'Маме, до 3000', questions: { size: { type: 'choice' as const, criteria: { S: 'малый', M: 'средний' } } } };

describe('клиент OpenRouter Decisions', () => {
  it('шлёт модель, состояние и вопросы с ключом в заголовке, возвращает ответы', async () => {
    const s = await server(() => ({ status: 200, body: JSON.stringify({ model: 'typesafe/jev-1', answers: { size: 'S' } }) }));
    const client = new OpenRouterDecisions({ apiKey: KEY, decisionModel: '~typesafe/jev-latest', baseUrl: s.url });
    expect(await client.ask(REQUEST)).toEqual({ model: 'typesafe/jev-1', answers: { size: 'S' } });
    expect(s.seen.path).toBe('/api/alpha/decisions');
    expect(s.seen.auth).toBe(`Bearer ${KEY}`);
    expect(s.seen.body).toEqual({ model: '~typesafe/jev-latest', ...REQUEST });
  });

  it('ошибка HTTP — DecisionApiError со статусом, без ключа в тексте', async () => {
    const s = await server(() => ({ status: 503, body: '{"error":"overloaded"}' }));
    const err = await new OpenRouterDecisions({ apiKey: KEY, decisionModel: 'm', baseUrl: s.url }).ask(REQUEST).catch((e) => e);
    expect(err).toBeInstanceOf(DecisionApiError);
    expect(err.status).toBe(503);
    expect(err.message).toMatch(/HTTP 503: \{"error":"overloaded"\}/);
    expect(err.message).not.toContain(KEY);
  });

  it('ответ не JSON и таймаут — понятные ошибки', async () => {
    const bad = await server(() => ({ status: 200, body: '<html>' }));
    await expect(new OpenRouterDecisions({ apiKey: KEY, decisionModel: 'm', baseUrl: bad.url }).ask(REQUEST)).rejects.toThrow(/ответ не JSON/);
    const slow = await server(() => ({ status: 200, body: '{}', delayMs: 500 }));
    const err = await new OpenRouterDecisions({ apiKey: KEY, decisionModel: 'm', baseUrl: slow.url, timeoutMs: 50 }).ask(REQUEST).catch((e) => e);
    expect(err).toBeInstanceOf(DecisionApiError);
    expect(err.status).toBeUndefined();
    expect(err.message).not.toContain(KEY);
  });
});
