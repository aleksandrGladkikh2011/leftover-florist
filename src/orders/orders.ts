import type { OrderStatus, PricedProposal, Rules, Wish } from '../domain/types.js';
import type { DB } from '../db/db.js';
import { adjustLot, stockView } from '../db/stock.js';

export interface OrderRow {
  id: number;
  code: string;
  chat_id: number;
  user_id: number;
  user_name: string | null;
  proposal_id: number;
  price_kop: number;
  floor_kop: number;
  status: OrderStatus;
  payment_id: string | null;
  confirmation_url: string | null;
  reserve_until: string;
  created_at: string;
  paid_at: string | null;
}

export interface Shortage {
  lotId: string;
  need: number;
  free: number;
}

export function saveWish(db: DB, chatId: number, userId: number, wish: Wish): number {
  return Number(
    db
      .prepare('INSERT INTO wishes (chat_id, user_id, json, created_at) VALUES (?, ?, ?, ?)')
      .run(chatId, userId, JSON.stringify(wish), new Date().toISOString()).lastInsertRowid,
  );
}

export function getWish(db: DB, id: number): Wish | undefined {
  const r = db.prepare('SELECT json FROM wishes WHERE id = ?').get(id) as { json: string } | undefined;
  return r ? JSON.parse(r.json) : undefined;
}

export function saveProposal(db: DB, wishId: number, p: PricedProposal, parentId?: number): number {
  return Number(
    db
      .prepare('INSERT INTO proposals (wish_id, json, price_kop, parent_id, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(wishId, JSON.stringify(p), p.price.totalKop, parentId ?? null, new Date().toISOString()).lastInsertRowid,
  );
}

export function getProposal(db: DB, id: number): { wishId: number; proposal: PricedProposal; status: string } | undefined {
  const r = db.prepare('SELECT wish_id, json, status FROM proposals WHERE id = ?').get(id) as
    | { wish_id: number; json: string; status: string }
    | undefined;
  return r ? { wishId: r.wish_id, proposal: { ...JSON.parse(r.json), id }, status: r.status } : undefined;
}

export function setProposalStatus(db: DB, id: number, status: string) {
  db.prepare('UPDATE proposals SET status = ? WHERE id = ?').run(status, id);
}

/**
 * Карточки прежних условий после уточнения фильтров: их состав больше не соответствует
 * фильтрам, поэтому выбрать их нельзя. История остаётся в базе.
 */
export function supersedeProposals(db: DB, wishId: number) {
  db.prepare("UPDATE proposals SET status = 'superseded' WHERE wish_id = ? AND status IN ('shown', 'offered')").run(wishId);
}

export function getOrder(db: DB, id: number): OrderRow | undefined {
  return db.prepare('SELECT * FROM orders WHERE id = ?').get(id) as OrderRow | undefined;
}

export function getOrderByPayment(db: DB, paymentId: string): OrderRow | undefined {
  return db.prepare('SELECT * FROM orders WHERE payment_id = ?').get(paymentId) as OrderRow | undefined;
}

export function listOrders(db: DB, sinceIso: string): OrderRow[] {
  return db.prepare('SELECT * FROM orders WHERE created_at >= ? ORDER BY id DESC').all(sinceIso) as OrderRow[];
}

export function setOrderStatus(db: DB, id: number, status: OrderStatus) {
  db.prepare('UPDATE orders SET status = ? WHERE id = ?').run(status, id);
}

// Атомарно: проверить свободный остаток и удержать стебли, создать заказ с зафиксированной ценой
export function reserveAndCreateOrder(
  db: DB,
  rules: Rules,
  args: { chatId: number; userId: number; userName?: string; proposalId: number; proposal: PricedProposal },
): { ok: true; order: OrderRow } | { ok: false; shortages: Shortage[] } {
  const tx = db.transaction(() => {
    const now = new Date();
    const view = stockView(db, now);
    const need = new Map<string, number>();
    for (const l of args.proposal.lines) need.set(l.lotId, (need.get(l.lotId) ?? 0) + l.qty);
    const shortages: Shortage[] = [];
    for (const [lotId, qty] of need) {
      const free = view.free(lotId);
      if (qty > free) shortages.push({ lotId, need: qty, free });
    }
    if (shortages.length) return { ok: false as const, shortages };

    const until = new Date(now.getTime() + rules.reserveMinutes * 60_000).toISOString();
    const id = Number(
      db
        .prepare(
          `INSERT INTO orders (chat_id, user_id, user_name, proposal_id, price_kop, floor_kop, status, reserve_until, created_at)
           VALUES (?, ?, ?, ?, ?, ?, 'awaiting_payment', ?, ?)`,
        )
        .run(
          args.chatId,
          args.userId,
          args.userName ?? null,
          args.proposalId,
          args.proposal.price.totalKop,
          Math.max(args.proposal.price.floorKop, rules.pricing.minPrice),
          until,
          now.toISOString(),
        ).lastInsertRowid,
    );
    const code = `Z-${String(id).padStart(4, '0')}`;
    db.prepare('UPDATE orders SET code = ? WHERE id = ?').run(code, id);
    const ins = db.prepare("INSERT INTO reservations (order_id, lot_id, qty, until, status) VALUES (?, ?, ?, ?, 'held')");
    for (const [lotId, qty] of need) ins.run(id, lotId, qty, until);
    setProposalStatus(db, args.proposalId, 'chosen');
    return { ok: true as const, order: getOrder(db, id)! };
  });
  return tx.immediate();
}

export function reservationAlive(db: DB, orderId: number, now = new Date()): boolean {
  const r = db
    .prepare("SELECT COUNT(*) AS n FROM reservations WHERE order_id = ? AND status = 'held' AND until > ?")
    .get(orderId, now.toISOString()) as { n: number };
  return r.n > 0;
}

export function releaseReservation(db: DB, orderId: number, status: 'released' | 'expired') {
  db.prepare("UPDATE reservations SET status = ? WHERE order_id = ? AND status = 'held'").run(status, orderId);
}

// Оплата подтверждена: резерв подтверждён, стебли списаны, заказ оплачен
export function markPaid(db: DB, orderId: number): { ok: true } | { ok: false; reason: 'no_stock' } {
  const tx = db.transaction(() => {
    const order = getOrder(db, orderId)!;
    if (order.status !== 'awaiting_payment' && order.status !== 'expired') return { ok: true as const };
    let rows = db
      .prepare("SELECT lot_id, qty FROM reservations WHERE order_id = ? AND status = 'held'")
      .all(orderId) as { lot_id: string; qty: number }[];

    if (!rows.length) {
      // поздняя оплата: пробуем удержать стебли заново
      const proposal = getProposal(db, order.proposal_id)!.proposal;
      const view = stockView(db);
      const need = new Map<string, number>();
      for (const l of proposal.lines) need.set(l.lotId, (need.get(l.lotId) ?? 0) + l.qty);
      for (const [lotId, qty] of need) if (qty > view.free(lotId)) return { ok: false as const, reason: 'no_stock' as const };
      rows = [...need].map(([lot_id, qty]) => ({ lot_id, qty }));
    }
    for (const r of rows) adjustLot(db, r.lot_id, -r.qty, `заказ ${order.code}`, 'оплата', orderId);
    db.prepare("UPDATE reservations SET status = 'confirmed' WHERE order_id = ? AND status = 'held'").run(orderId);
    db.prepare("UPDATE orders SET status = 'paid', paid_at = ? WHERE id = ?").run(new Date().toISOString(), orderId);
    return { ok: true as const };
  });
  return tx.immediate();
}
