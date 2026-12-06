import { afterEach, describe, expect, it } from 'vitest';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { openDb, seedIfEmpty } from '../src/db/db.js';
import { loadRules, loadStockSeed } from '../src/data/load.js';
import { LiveYooKassaMcp, McpToolError, MockYooKassaMcp } from '../src/mcp/yookassa.js';
import { Guard } from '../src/guard/guard.js';
import { BotRuntime } from '../src/app/runtime.js';
import { startCabinet } from '../src/cabinet/server.js';
import { RuleWishParser } from '../src/parse/rule-parser.js';
import { ensureCabinetKey, getSetting } from '../src/settings/settings.js';
import { fakeTelegram, fakeYooKassaMcp } from './helpers/fakes.js';

const GOOD_BOT = '111111:AAgood-token-value-for-tests-000000';
const OTHER_BOT = '222222:AAother-token-value-for-tests-00000';
const MCP_TOKEN = 'mcp-test-token-0123456789abcdef';
const MCP_TOKEN_2 = 'mcp-test-token-second-0123456789';

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const f of cleanup.splice(0).reverse()) await f();
});

function shopDb() {
  const db = openDb(':memory:');
  const seed = loadStockSeed();
  seedIfEmpty(db, seed.species, seed.lots);
  return db;
}

async function setup(opts: { mcpUrl?: string; defaultMcpToken?: string } = {}) {
  const tg = await fakeTelegram({ [GOOD_BOT]: 'flower_shop_bot', [OTHER_BOT]: 'other_shop_bot' });
  cleanup.push(tg.close);
  const db = shopDb();
  const rules = loadRules();
  const guard = new Guard(db, new MockYooKassaMcp(db));
  const runtime = new BotRuntime({
    db,
    rules,
    guard,
    wishParser: new RuleWishParser(),
    roles: { adminIds: [7] },
    previewBaseUrl: '',
    apiRoot: tg.url,
  });
  cleanup.push(() => runtime.stop());
  const key = ensureCabinetKey(db);
  const server = startCabinet(
    { db, rules, runtime, key, envToken: '', parserName: 'rules', mcpMode: 'live', mcpUrl: opts.mcpUrl, defaultMcpToken: opts.defaultMcpToken },
    0,
    '127.0.0.1',
  );
  cleanup.push(() => new Promise((r) => server.close(r)));
  return { db, runtime, tg, key, server };
}

async function cabinet(server: Server, key: string) {
  if (!server.listening) await new Promise((r) => server.once('listening', r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const login = await fetch(`${url}/login?key=${key}`, { redirect: 'manual' });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const post = (path: string, body: unknown) =>
    fetch(`${url}${path}`, { method: 'POST', headers: { cookie, 'Content-Type': 'application/json', 'X-Cabinet': '1' }, body: JSON.stringify(body) });
  const state = async () => (await fetch(`${url}/api/state`, { headers: { cookie } })).json();
  return { url, cookie, post, state };
}

describe('бот из кабинета: запуск, смена токена, остановка', () => {
  it('без токена события оплаты не теряются молча, а откладываются', async () => {
    const s = await setup();
    expect(s.runtime.status.state).toBe('no_token');
    await expect(s.runtime.syncEvents.paid({} as never)).rejects.toThrow(/бот не запущен/);
    await expect(s.runtime.send(1, 'привет')).rejects.toThrow(/бот не запущен/);
  });

  it('проверка токена спрашивает Telegram и не запускает бота', async () => {
    const s = await setup();
    expect(await s.runtime.checkToken(GOOD_BOT)).toBe('flower_shop_bot');
    await expect(s.runtime.checkToken('333:AAunknown-token-value-xxxxxxxxxxxxx')).rejects.toThrow();
    expect(s.tg.calls.some((c) => c.method === 'getUpdates')).toBe(false);
  });

  it('запуск ставит меню команд владельцу, опрашивает обновления и пишет в чаты', async () => {
    const s = await setup();
    const status = await s.runtime.start(GOOD_BOT);
    expect(status).toMatchObject({ state: 'running', username: 'flower_shop_bot' });
    const scoped = s.tg.calls.find((c) => c.method === 'setMyCommands' && c.payload.scope);
    expect(scoped?.payload.scope).toEqual({ type: 'chat', chat_id: 7 });
    expect((scoped?.payload.commands as { command: string }[]).map((c) => c.command)).toContain('admin');

    await s.runtime.send(-500, 'проверка');
    expect(s.tg.calls.find((c) => c.method === 'sendMessage')?.payload).toMatchObject({ chat_id: -500, text: 'проверка' });

    await s.runtime.updateRoles({ floristChatId: -500 });
    expect(s.runtime.roles.floristChatId).toBe(-500);
    const florist = s.tg.calls.filter((c) => c.method === 'setMyCommands').find((c) => (c.payload.scope as { chat_id?: number })?.chat_id === -500);
    expect((florist?.payload.commands as { command: string }[]).map((c) => c.command)).toEqual(['stock', 'sold']);
  });

  it('новый токен заменяет бота: старый перестаёт опрашивать Telegram', async () => {
    const s = await setup();
    await s.runtime.start(GOOD_BOT);
    const second = await s.runtime.start(OTHER_BOT);
    expect(second.username).toBe('other_shop_bot');
    await new Promise((r) => setTimeout(r, 300));
    const before = s.tg.calls.filter((c) => c.method === 'getUpdates' && c.token === GOOD_BOT).length;
    await new Promise((r) => setTimeout(r, 300));
    const after = s.tg.calls.filter((c) => c.method === 'getUpdates' && c.token === GOOD_BOT).length;
    expect(after).toBe(before);
    await s.runtime.stop();
    expect(s.runtime.status.state).toBe('no_token');
  });

  it('токен, который Telegram не принял, даёт статус ошибки', async () => {
    const s = await setup();
    const status = await s.runtime.start('444:AAunknown-token-value-yyyyyyyyyyyyy');
    expect(status.state).toBe('error');
    expect(status.error).toMatch(/Telegram не принял токен/);
  });
});

describe('кабинет: подключение бота и чата флористов', () => {
  it('токен бота проверяется, сохраняется и запускает бота', async () => {
    const s = await setup();
    const c = await cabinet(s.server, s.key);
    expect((await c.post('/api/bot', { token: 'не токен' })).status).toBe(400);
    const rejected = await c.post('/api/bot', { token: '555:AAunknown-token-value-zzzzzzzzzzzzz' });
    expect(rejected.status).toBe(400);
    expect((await rejected.json()).error).toMatch(/Telegram не принял токен/);
    expect(getSetting(s.db, 'bot_token')).toBeUndefined();

    const ok = await c.post('/api/bot', { token: GOOD_BOT });
    expect(await ok.json()).toMatchObject({ ok: true, username: 'flower_shop_bot' });
    expect(getSetting(s.db, 'bot_token')).toBe(GOOD_BOT);
    const state = await c.state();
    expect(state.bot).toMatchObject({ state: 'running', tokenSource: 'кабинет' });
    expect(state.bot.token).not.toContain('good-token-value');
  });

  it('выбранный чат флористов получает приветствие; сброс отключает чат', async () => {
    const s = await setup();
    const c = await cabinet(s.server, s.key);
    const offline = await (await c.post('/api/florist', { chatId: -500 })).json();
    expect(offline).toEqual({ ok: true, notified: false });

    await c.post('/api/bot', { token: GOOD_BOT });
    const online = await (await c.post('/api/florist', { chatId: -600 })).json();
    expect(online.notified).toBe(true);
    const hello = s.tg.calls.find((m) => m.method === 'sendMessage' && m.payload.chat_id === -600);
    expect(String(hello?.payload.text)).toMatch(/чат флористов/);
    expect(s.runtime.roles.floristChatId).toBe(-600);

    expect((await c.post('/api/florist', { chatId: 'abc' })).status).toBe(400);
    await c.post('/api/florist', { chatId: '' });
    expect(s.runtime.roles.floristChatId).toBeUndefined();
    expect(getSetting(s.db, 'florist_chat_id')).toBe('');
  });

  it('название мастерской и список владельцев', async () => {
    const s = await setup();
    const c = await cabinet(s.server, s.key);
    expect((await c.post('/api/shop', { name: '  ' })).status).toBe(400);
    await c.post('/api/shop', { name: 'Пион на Арбате' });
    expect((await c.state()).shopName).toBe('Пион на Арбате');
    const admins = await (await c.post('/api/admins', { ids: '7, 8; abc 9' })).json();
    expect(admins.adminIds).toEqual([7, 8, 9]);
    expect(s.runtime.roles.adminIds).toEqual([7, 8, 9]);
  });

  it('выгрузка остатков CSV, неизвестный адрес и битый JSON', async () => {
    const s = await setup();
    const c = await cabinet(s.server, s.key);
    const csv = await fetch(`${c.url}/stock.csv`, { headers: { cookie: c.cookie } });
    expect(csv.headers.get('content-disposition')).toMatch(/stock\.csv/);
    const text = await csv.text();
    expect(text.split('\n').length).toBeGreaterThan(20);
    expect((await fetch(`${c.url}/nope`, { headers: { cookie: c.cookie } })).status).toBe(404);
    const bad = await fetch(`${c.url}/api/shop`, { method: 'POST', headers: { cookie: c.cookie, 'X-Cabinet': '1' }, body: '{не json' });
    expect(bad.status).toBe(400);
    const broken = await c.post('/api/stock/apply', { csv: 'id;qty\nL01;много' });
    expect(broken.status).toBe(400);
  });
});

describe('MCP ЮKassa по настоящему протоколу', () => {
  it('вызов идёт с Bearer-токеном, результат и время пишутся в журнал', async () => {
    const mcp = await fakeYooKassaMcp([MCP_TOKEN]);
    cleanup.push(mcp.close);
    const db = shopDb();
    const client = new LiveYooKassaMcp(db, mcp.url, MCP_TOKEN);
    const pay = await client.call<{ id: string; confirmation_url: string }>('create_payment', { amount: { value: '2100.00', currency: 'RUB' }, description: 'Z-0001' }, 'тест');
    expect(pay).toMatchObject({ id: 'pay-1', confirmation_url: 'https://yoomoney.example/pay-1' });
    expect(await client.call('get_payments', { limit: 1 }, 'тест')).toEqual({ items: [] });
    expect(mcp.calls.map((c) => c.tool)).toEqual(['create_payment', 'get_payments']);
    const log = db.prepare('SELECT tool, ok, actor FROM mcp_log ORDER BY id').all();
    expect(log).toEqual([
      { tool: 'create_payment', ok: 1, actor: 'тест' },
      { tool: 'get_payments', ok: 1, actor: 'тест' },
    ]);
  });

  it('ошибка инструмента — McpToolError с текстом ЮKassa, в журнале ok = 0', async () => {
    const mcp = await fakeYooKassaMcp([MCP_TOKEN]);
    cleanup.push(mcp.close);
    const db = shopDb();
    const client = new LiveYooKassaMcp(db, mcp.url, MCP_TOKEN);
    const err = (await client.call('get_payment', { id: 'nope' }, 'тест').catch((e) => e)) as Error;
    expect(err).toBeInstanceOf(McpToolError);
    expect(err.message).toBe('get_payment: Payment not found');
    expect(db.prepare('SELECT ok, result FROM mcp_log').get()).toEqual({ ok: 0, result: 'get_payment: Payment not found' });
  });

  it('смена токена в кабинете переподключает клиента без перезапуска', async () => {
    const mcp = await fakeYooKassaMcp([MCP_TOKEN, MCP_TOKEN_2]);
    cleanup.push(mcp.close);
    const db = shopDb();
    let token = MCP_TOKEN;
    const client = new LiveYooKassaMcp(db, mcp.url, () => token);
    await client.call('get_payments', {}, 'тест');
    token = MCP_TOKEN_2;
    await client.call('get_payments', {}, 'тест');
    expect(mcp.calls.map((c) => c.token)).toEqual([MCP_TOKEN, MCP_TOKEN_2]);
  });

  it('без токена и с чужим токеном вызов не проходит', async () => {
    const mcp = await fakeYooKassaMcp([MCP_TOKEN]);
    cleanup.push(mcp.close);
    const db = shopDb();
    await expect(new LiveYooKassaMcp(db, mcp.url, () => '').call('get_payments', {}, 'тест')).rejects.toThrow(/нет MCP-токена/);
    await expect(new LiveYooKassaMcp(db, mcp.url, 'чужой-токен-0123456789').call('get_payments', {}, 'тест')).rejects.toThrow();
    expect(mcp.calls).toHaveLength(0);
  });

  it('кабинет: токен магазина проверяется вызовом get_payments и только потом сохраняется', async () => {
    const mcp = await fakeYooKassaMcp([MCP_TOKEN]);
    cleanup.push(mcp.close);
    const s = await setup({ mcpUrl: mcp.url, defaultMcpToken: 'общий-токен-из-env-0000000' });
    const c = await cabinet(s.server, s.key);
    expect((await c.state()).payments).toMatchObject({ source: 'shared' });

    expect((await c.post('/api/mcp', { token: 'короткий' })).status).toBe(400);
    const wrong = await c.post('/api/mcp', { token: 'чужой-токен-0123456789abcdef' });
    expect(wrong.status).toBe(400);
    expect((await wrong.json()).error).toMatch(/ЮKassa не приняла токен/);
    expect(getSetting(s.db, 'mcp_token')).toBeUndefined();

    expect(await (await c.post('/api/mcp', { token: MCP_TOKEN })).json()).toEqual({ ok: true });
    expect(mcp.calls).toEqual([{ token: MCP_TOKEN, tool: 'get_payments', args: { limit: 1 } }]);
    expect(getSetting(s.db, 'mcp_token')).toBe(MCP_TOKEN);
    const payments = (await c.state()).payments;
    expect(payments.source).toBe('own');
    expect(payments.token).not.toBe(MCP_TOKEN);
  });
});
