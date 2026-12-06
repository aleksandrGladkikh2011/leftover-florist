import { afterEach, describe, expect, it } from 'vitest';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { openDb, seedIfEmpty } from '../src/db/db.js';
import { loadRules, loadStockSeed } from '../src/data/load.js';
import { MockYooKassaMcp } from '../src/mcp/yookassa.js';
import { Guard } from '../src/guard/guard.js';
import { BotRuntime } from '../src/app/runtime.js';
import { startCabinet } from '../src/cabinet/server.js';
import { buildDashboard } from '../src/cabinet/stats.js';
import { RuleWishParser } from '../src/parse/rule-parser.js';
import { ensureCabinetKey, getSetting, listGroups, upsertChat } from '../src/settings/settings.js';
import { getLot, stockView } from '../src/db/stock.js';
import { reserveAndCreateOrder, saveProposal, saveWish } from '../src/orders/orders.js';
import { PaymentSync } from '../src/orders/sync.js';
import { composeFromStock } from '../src/engine/compose.js';

const servers: Server[] = [];
afterEach(() => servers.splice(0).forEach((s) => s.close()));

function setup() {
  const db = openDb(':memory:');
  const seed = loadStockSeed();
  seedIfEmpty(db, seed.species, seed.lots);
  const rules = loadRules();
  const mcp = new MockYooKassaMcp(db);
  const guard = new Guard(db, mcp);
  const runtime = new BotRuntime({ db, rules, guard, wishParser: new RuleWishParser(), roles: { adminIds: [] }, previewBaseUrl: '' });
  const key = ensureCabinetKey(db);
  const server = startCabinet({ db, rules, runtime, key, envToken: '', parserName: 'rules', mcpMode: 'mock' }, 0, '127.0.0.1');
  servers.push(server);
  return { db, rules, mcp, guard, runtime, key, server };
}

async function base(server: Server) {
  if (!server.listening) await new Promise((r) => server.once('listening', r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function login(url: string, key: string) {
  const res = await fetch(`${url}/login?key=${key}`, { redirect: 'manual' });
  expect(res.status).toBe(302);
  return res.headers.get('set-cookie')!.split(';')[0];
}

const post = (url: string, cookie: string, body: unknown) =>
  fetch(url, { method: 'POST', headers: { cookie, 'Content-Type': 'application/json', 'X-Cabinet': '1' }, body: JSON.stringify(body) });

describe('кабинет мастерской', () => {
  it('без входа API закрыт, по ссылке со своим ключом открыт', async () => {
    const s = setup();
    const url = await base(s.server);
    expect((await fetch(`${url}/api/state`)).status).toBe(401);
    expect((await fetch(`${url}/login?key=чужой`, { redirect: 'manual' })).status).toBe(403);
    const cookie = await login(url, s.key);
    const state = await (await fetch(`${url}/api/state`, { headers: { cookie } })).json();
    expect(state.bot.state).toBe('no_token');
    expect(state.stockLoaded).toBe(true);
    expect(state.dashboard.stock.length).toBe(25);
  });

  it('изменения только со страницы кабинета', async () => {
    const s = setup();
    const url = await base(s.server);
    const cookie = await login(url, s.key);
    const res = await fetch(`${url}/api/admins`, { method: 'POST', headers: { cookie }, body: '{"ids":"1"}' });
    expect(res.status).toBe(403);
  });

  it('CSV: предпросмотр «было → стало», затем применение', async () => {
    const s = setup();
    const url = await base(s.server);
    const cookie = await login(url, s.key);
    const csv = 'партия;количество\nL09;5\nL99;1';
    const preview = await (await post(`${url}/api/stock/preview`, cookie, { csv })).json();
    expect(preview.changes).toEqual([expect.objectContaining({ lotId: 'L09', from: 2, to: 5 })]);
    expect(preview.errors).toHaveLength(1);
    expect((await post(`${url}/api/stock/apply`, cookie, { csv })).status).toBe(400);
    const ok = await post(`${url}/api/stock/apply`, cookie, { csv: 'партия;количество\nL09;5' });
    expect(ok.status).toBe(200);
    expect(getLot(s.db, 'L09')!.qty).toBe(5);
  });

  it('владельцы и чат флористов сохраняются и сразу действуют в боте', async () => {
    const s = setup();
    const url = await base(s.server);
    const cookie = await login(url, s.key);
    upsertChat(s.db, { id: -100123, title: 'Leftover-florist-group', type: 'supergroup' }, true);
    await post(`${url}/api/admins`, cookie, { ids: '250749705, 42' });
    await post(`${url}/api/florist`, cookie, { chatId: -100123 });
    expect(s.runtime.roles).toEqual({ adminIds: [250749705, 42], floristChatId: -100123 });
    expect(getSetting(s.db, 'florist_chat_id')).toBe('-100123');
    const state = await (await fetch(`${url}/api/state`, { headers: { cookie } })).json();
    expect(state.groups).toEqual([{ id: -100123, title: 'Leftover-florist-group', member: true }]);
    upsertChat(s.db, { id: -100123, title: 'Leftover-florist-group', type: 'supergroup' }, false);
    expect(listGroups(s.db)[0].member).toBe(0);
  });

  it('неверный токен бота не сохраняется', async () => {
    const s = setup();
    const url = await base(s.server);
    const cookie = await login(url, s.key);
    const res = await post(`${url}/api/bot`, cookie, { token: 'не токен' });
    expect(res.status).toBe(400);
    expect(getSetting(s.db, 'bot_token')).toBeUndefined();
  });
});

describe('дашборд', () => {
  it('оплата через бота даёт выручку, проданные и спасённые стебли', async () => {
    const s = setup();
    const view = stockView(s.db);
    const parsed = await new RuleWishParser().parse('Учительнице, нежное, до 3 000 ₽', view, s.rules, view.now);
    const p = composeFromStock(parsed.wish, parsed.query, view, s.rules).proposals[0];
    const pid = saveProposal(s.db, saveWish(s.db, 1, 1, parsed.wish), p);
    const r = reserveAndCreateOrder(s.db, s.rules, { chatId: 1, userId: 1, proposalId: pid, proposal: p });
    if (!r.ok) throw new Error('резерв не прошёл');
    const pay = await s.guard.createPaymentForOrder(r.order.id, 'test');
    s.mcp.mockPay(pay.paymentId);
    await new PaymentSync(s.db, s.guard, s.runtime.syncEvents).tick().catch(() => undefined);

    const d = buildDashboard(s.db, s.rules);
    const stems = p.lines.reduce((n, l) => n + l.qty, 0);
    expect(d.today).toMatchObject({ paidOrders: 1, revenueKop: p.price.totalKop, wishes: 1, ordersCreated: 1, stemsSold: stems });
    expect(d.today.rescuedStems).toBeGreaterThanOrEqual(0);
    expect(d.today.rescuedStems).toBeLessThanOrEqual(stems);
    expect(d.revenueByDay.at(-1)!.revenueKop).toBe(p.price.totalKop);
    expect(d.orders[0]).toMatchObject({ status: 'paid', bouquet: p.name });
    expect(d.mcp.some((m) => m.tool.startsWith('create_payment'))).toBe(true);
    expect(d.ageBuckets.reduce((n, b) => n + b.stems, 0)).toBe(d.stock.reduce((n, x) => n + x.qty, 0));
  }, 20_000);
});
