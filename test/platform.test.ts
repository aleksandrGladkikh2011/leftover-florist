import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { loadRules } from '../src/data/load.js';
import { RuleWishParser } from '../src/parse/rule-parser.js';
import { Platform } from '../src/platform/platform.js';
import { shopSlug } from '../src/platform/registry.js';

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'lf-platform-'));
  const basePort = 41000 + Math.floor(Math.random() * 2000);
  const platform = new Platform(dir, basePort, {
    cabinetHost: '127.0.0.1',
    rules: loadRules(),
    wishParser: new RuleWishParser(),
    parserName: 'rules',
    mcpMode: 'mock',
    mcpUrl: 'https://mcp.yookassa.ru/hackathon',
    defaultMcpToken: '',
    previewBaseUrl: '',
    paymentPollMs: 60_000,
  });
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  cleanups.push(() => platform.stopAll());
  return { dir, basePort, platform };
}

async function listen(server: Server) {
  if (!server.listening) await new Promise((r) => server.once('listening', r));
  cleanups.push(() => new Promise<void>((r) => server.close(() => r())));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe('платформа мастерских', () => {
  it('латинский id из названия, без повторов', () => {
    expect(shopSlug('Пион на Арбате', [])).toBe('pion-na-arbate');
    expect(shopSlug('Пион на Арбате', ['pion-na-arbate'])).toBe('pion-na-arbate-2');
    expect(shopSlug('!!!', [])).toBe('shop');
  });

  it('страница подключения создаёт мастерскую и отдаёт ссылку в её кабинет', async () => {
    const { platform, basePort } = setup();
    const url = await listen(platform.serve(0, '127.0.0.1'));
    expect((await fetch(`${url}/`)).status).toBe(200);

    const denied = await fetch(`${url}/api/shops`, { method: 'POST', body: '{"name":"Пион"}' });
    expect(denied.status).toBe(403);

    const res = await fetch(`${url}/api/shops`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Connect': '1' },
      body: JSON.stringify({ name: 'Пион на Арбате' }),
    });
    const out = await res.json();
    expect(res.status).toBe(200);
    expect(out).toMatchObject({ id: 'pion-na-arbate', name: 'Пион на Арбате' });
    expect(out.link).toContain(`:${basePort}/login?key=`);

    // Кабинет новой мастерской живой, со своим демо-складом и названием
    const login = await fetch(out.link, { redirect: 'manual' });
    expect(login.status).toBe(302);
    const cookie = login.headers.get('set-cookie')!.split(';')[0];
    const state = await (await fetch(`http://127.0.0.1:${basePort}/api/state`, { headers: { cookie } })).json();
    expect(state.shopName).toBe('Пион на Арбате');
    expect(state.stockLoaded).toBe(true);
    expect(state.bot.state).toBe('no_token');

    expect(platform.records().map((r) => r.id)).toEqual(['pion-na-arbate']);
    expect((await (await fetch(`${url}/api/info`)).json()).shops).toBe(1);
  });

  it('вторая мастерская — свой порт и своя база; пустое название отклоняется', async () => {
    const { platform, basePort, dir } = setup();
    const a = await platform.create('Пион');
    const b = await platform.create('Ромашка');
    expect([a.port, b.port]).toEqual([basePort, basePort + 1]);
    expect(platform.records().map((r) => r.dbPath)).toEqual([join(dir, 'pion.db'), join(dir, 'romashka.db')]);
    await expect(platform.create(' ')).rejects.toThrow('Назовите мастерскую');
  });

  it('после перезапуска мастерские поднимаются из реестра', async () => {
    const { platform, dir, basePort } = setup();
    await platform.create('Пион');
    await platform.stopAll();
    const again = new Platform(dir, basePort, (platform as unknown as { defaults: never }).defaults);
    cleanups.push(() => again.stopAll());
    await again.startAll(undefined);
    expect([...again.shops.keys()]).toEqual(['pion']);
  });
});
