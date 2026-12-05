import { describe, expect, it } from 'vitest';
import { openDb, seedIfEmpty } from '../src/db/db.js';
import { loadRules, loadStockSeed } from '../src/data/load.js';
import { MockYooKassaMcp } from '../src/mcp/yookassa.js';
import { Guard, GuardError } from '../src/guard/guard.js';
import { compose } from '../src/composer/composer.js';
import { adjustLot, getLot, stockView } from '../src/db/stock.js';
import { getOrder, reserveAndCreateOrder, saveProposal, saveWish, type OrderRow } from '../src/orders/orders.js';
import { PaymentSync } from '../src/orders/sync.js';
import type { Wish } from '../src/domain/types.js';

function setup() {
  const db = openDb(':memory:');
  const { species, lots } = loadStockSeed();
  seedIfEmpty(db, species, lots);
  const rules = loadRules();
  const mcp = new MockYooKassaMcp(db);
  const guard = new Guard(db, mcp);
  const paid: OrderRow[] = [];
  const sync = new PaymentSync(db, guard, {
    paid: async (o) => void paid.push(o),
    expired: async () => undefined,
    canceled: async () => undefined,
    lateNoStock: async () => undefined,
  });
  return { db, rules, mcp, guard, sync, paid };
}

// Пожелание задано явно: разбор фразы идёт через модель принятия решений,
// а этот тест проверяет путь резерва и оплаты, а не разбор.
const WISH: Wish = {
  text: 'Учительнице к 8:30 завтра, нежное, до 3 000 ₽',
  occasion: 'учителю',
  palette: 'нежная',
  size: 'S',
  budgetMaxKop: 300000,
  deadline: new Date(Date.now() + 12 * 3600_000).toISOString(),
  exclude: [],
};

async function firstOrder(s: ReturnType<typeof setup>) {
  const wish = WISH;
  const res = await compose(wish, stockView(s.db), s.rules);
  const p = res.proposals[0];
  const wishId = saveWish(s.db, 1, 1, wish);
  const pid = saveProposal(s.db, wishId, p);
  return { p, pid, wishId };
}

describe('заказ от резерва до оплаты', () => {
  it('резерв → Guard → оплата → стебли списаны', async () => {
    const s = setup();
    const { p, pid } = await firstOrder(s);
    const r = reserveAndCreateOrder(s.db, s.rules, { chatId: 1, userId: 1, proposalId: pid, proposal: p });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const lot = p.lines[0].lotId;
    const before = getLot(s.db, lot)!.qty;
    expect(stockView(s.db).free(lot)).toBe(before - p.lines[0].qty);

    const pay = await s.guard.createPaymentForOrder(r.order.id, 'test');
    const again = await s.guard.createPaymentForOrder(r.order.id, 'test');
    expect(again.reused).toBe(true);
    expect(again.paymentId).toBe(pay.paymentId);

    s.mcp.mockPay(pay.paymentId);
    await s.sync.tick();
    expect(getOrder(s.db, r.order.id)!.status).toBe('paid');
    expect(getLot(s.db, lot)!.qty).toBe(before - p.lines[0].qty);
    expect(s.paid).toHaveLength(1);
    const log = s.db.prepare("SELECT tool FROM mcp_log WHERE tool LIKE 'create_payment%'").all();
    expect(log).toHaveLength(1);
  });

  it('Guard не пускает сумму, отличную от цены заказа', async () => {
    const s = setup();
    const { p, pid } = await firstOrder(s);
    const r = reserveAndCreateOrder(s.db, s.rules, { chatId: 1, userId: 1, proposalId: pid, proposal: p });
    if (!r.ok) throw new Error('резерв не прошёл');
    await expect(s.guard.createPaymentForOrder(r.order.id, 'test', r.order.price_kop - 100)).rejects.toBeInstanceOf(GuardError);
  });

  it('если стебли продали на кассе, резерв не проходит и называет нехватку', async () => {
    const s = setup();
    const { p, pid } = await firstOrder(s);
    const line = p.lines[1];
    const lot = getLot(s.db, line.lotId)!;
    adjustLot(s.db, line.lotId, -(lot.qty - line.qty + 1), 'продано на кассе', 'test');
    const r = reserveAndCreateOrder(s.db, s.rules, { chatId: 1, userId: 1, proposalId: pid, proposal: p });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.shortages[0].lotId).toBe(line.lotId);
  });
});
