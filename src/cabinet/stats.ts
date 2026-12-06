import type { DB } from '../db/db.js';
import { moscowCalendarDate, MOSCOW_OFFSET_MS } from '../domain/deadline.js';
import type { Rules } from '../domain/types.js';
import { stockView } from '../db/stock.js';
import { ageDays, vaseDaysLeft } from '../pricing/stock-view.js';

const PAID = "('paid','assembling','photo_sent','ready')";
const DAY_MS = 86_400_000;

/** Начало московских суток в UTC, ISO */
function moscowDayStart(now: Date, offsetDays = 0): string {
  return new Date(Date.parse(`${moscowCalendarDate(now, offsetDays)}T00:00:00.000Z`) - MOSCOW_OFFSET_MS).toISOString();
}

export interface StockRow {
  id: string;
  species: string;
  color: string;
  hex: string;
  qty: number;
  reserved: number;
  free: number;
  ageDays: number;
  vaseDaysLeft: number;
  costKop: number;
  atRisk: boolean;
}

export interface Dashboard {
  today: {
    revenueKop: number;
    paidOrders: number;
    avgCheckKop: number;
    wishes: number;
    ordersCreated: number;
    stemsSold: number;
    rescuedStems: number;
    rescuedCostKop: number;
  };
  atRisk: { stems: number; costKop: number; lots: number };
  revenueByDay: { day: string; revenueKop: number; orders: number }[];
  ageBuckets: { label: string; stems: number }[];
  stock: StockRow[];
  orders: {
    code: string;
    createdAt: string;
    customer: string;
    bouquet: string;
    priceKop: number;
    status: string;
    paymentId: string | null;
  }[];
  mcp: { at: string; tool: string; ok: boolean; ms: number; actor: string; summary: string }[];
}

/** Возраст, с которого проданный стебель считается спасённым от списания */
export const RESCUE_AGE_DAYS = 3;

export function buildDashboard(db: DB, rules: Rules, now = new Date()): Dashboard {
  const since = moscowDayStart(now);
  const view = stockView(db, now);
  const minLeft = rules.freshness.minVaseDaysAfterHandover;

  const paid = db
    .prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(price_kop), 0) AS sum FROM orders WHERE status IN ${PAID} AND paid_at >= ?`)
    .get(since) as { n: number; sum: number };
  const wishes = (db.prepare('SELECT COUNT(*) AS n FROM wishes WHERE created_at >= ?').get(since) as { n: number }).n;
  const ordersCreated = (db.prepare('SELECT COUNT(*) AS n FROM orders WHERE created_at >= ?').get(since) as { n: number }).n;

  // Продажи ботом: списания при оплате. Спасённые — стебли, которым на момент продажи было 3+ дня
  const sold = db
    .prepare(
      `SELECT m.delta, m.created_at, l.received_at, l.cost_kop FROM stock_moves m
       JOIN stem_lots l ON l.id = m.lot_id WHERE m.actor = 'оплата' AND m.created_at >= ?`,
    )
    .all(since) as { delta: number; created_at: string; received_at: string; cost_kop: number }[];
  let stemsSold = 0;
  let rescuedStems = 0;
  let rescuedCostKop = 0;
  for (const s of sold) {
    const qty = -s.delta;
    stemsSold += qty;
    const age = Math.floor((Date.parse(s.created_at) - Date.parse(s.received_at)) / DAY_MS);
    if (age >= RESCUE_AGE_DAYS) {
      rescuedStems += qty;
      rescuedCostKop += qty * s.cost_kop;
    }
  }

  const stock: StockRow[] = [...view.lots.values()].map((lot) => {
    const sp = view.species.get(lot.speciesId);
    const free = view.free(lot.id);
    const left = sp ? vaseDaysLeft(lot, sp, now, 0) : 0;
    return {
      id: lot.id,
      species: sp?.name ?? lot.speciesId,
      color: lot.color,
      hex: lot.hex,
      qty: lot.qty,
      reserved: lot.qty - free,
      free,
      ageDays: ageDays(lot, now),
      vaseDaysLeft: left,
      costKop: lot.costKop,
      // Ещё можно продать сегодня, но завтра стебель уже не пройдёт правило свежести
      atRisk: free > 0 && left <= minLeft + 1,
    };
  });
  const risky = stock.filter((s) => s.atRisk);

  const revenueByDay = Array.from({ length: 7 }, (_, i) => {
    const from = moscowDayStart(now, i - 6);
    const to = moscowDayStart(now, i - 5);
    const r = db
      .prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(price_kop), 0) AS sum FROM orders WHERE status IN ${PAID} AND paid_at >= ? AND paid_at < ?`)
      .get(from, to) as { n: number; sum: number };
    return { day: moscowCalendarDate(now, i - 6), revenueKop: r.sum, orders: r.n };
  });

  const buckets: [string, (a: number) => boolean][] = [
    ['0–1 день', (a) => a <= 1],
    ['2–3 дня', (a) => a >= 2 && a <= 3],
    ['4–5 дней', (a) => a >= 4 && a <= 5],
    ['6+ дней', (a) => a >= 6],
  ];
  const ageBuckets = buckets.map(([label, fits]) => ({
    label,
    stems: stock.filter((s) => fits(s.ageDays)).reduce((n, s) => n + s.qty, 0),
  }));

  const orders = (
    db
      .prepare(
        `SELECT o.code, o.created_at, o.user_name, o.price_kop, o.status, o.payment_id, p.json AS proposal
         FROM orders o LEFT JOIN proposals p ON p.id = o.proposal_id ORDER BY o.id DESC LIMIT 30`,
      )
      .all() as { code: string; created_at: string; user_name: string | null; price_kop: number; status: string; payment_id: string | null; proposal: string | null }[]
  ).map((o) => ({
    code: o.code,
    createdAt: o.created_at,
    customer: o.user_name ?? '—',
    bouquet: o.proposal ? (JSON.parse(o.proposal).name as string) : '—',
    priceKop: o.price_kop,
    status: o.status,
    paymentId: o.payment_id,
  }));

  const mcp = (
    db.prepare('SELECT at, tool, ok, ms, actor, result FROM mcp_log ORDER BY id DESC LIMIT 30').all() as {
      at: string;
      tool: string;
      ok: number;
      ms: number;
      actor: string;
      result: string;
    }[]
  ).map((r) => ({ at: r.at, tool: r.tool, ok: !!r.ok, ms: r.ms, actor: r.actor, summary: summarize(r.result) }));

  return {
    today: {
      revenueKop: paid.sum,
      paidOrders: paid.n,
      avgCheckKop: paid.n ? Math.round(paid.sum / paid.n) : 0,
      wishes,
      ordersCreated,
      stemsSold,
      rescuedStems,
      rescuedCostKop,
    },
    atRisk: {
      stems: risky.reduce((n, s) => n + s.free, 0),
      costKop: risky.reduce((n, s) => n + s.free * s.costKop, 0),
      lots: risky.length,
    },
    revenueByDay,
    ageBuckets,
    stock,
    orders,
    mcp,
  };
}

/** Короткая строка из ответа MCP: статус и сумма платежа, если есть */
function summarize(result: string): string {
  try {
    const r = JSON.parse(result);
    const parts = [r.status, r.amount?.value && `${r.amount.value} ${r.amount.currency ?? ''}`.trim(), r.id && String(r.id).slice(0, 8)];
    const items = Array.isArray(r.items) ? `${r.items.length} платежей` : undefined;
    return [...parts, items].filter(Boolean).join(' · ') || result.slice(0, 80);
  } catch {
    return result.slice(0, 80);
  }
}

/** Текущие остатки в CSV: владелец скачивает, правит количества и загружает обратно */
export function stockCsv(db: DB, rules: Rules, now = new Date()): string {
  const rows = buildDashboard(db, rules, now).stock;
  return ['партия;вид;цвет;количество', ...rows.map((r) => `${r.id};${r.species};${r.color};${r.qty}`)].join('\n') + '\n';
}
