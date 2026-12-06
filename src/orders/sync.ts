import type { DB } from '../db/db.js';
import type { Guard } from '../guard/guard.js';
import { getOrder, getOrderByPayment, markPaid, releaseReservation, setOrderStatus, type OrderRow } from './orders.js';

export interface SyncEvents {
  paid(order: OrderRow): Promise<void>;
  expired(order: OrderRow): Promise<void>;
  canceled(order: OrderRow): Promise<void>;
  lateNoStock(order: OrderRow): Promise<void>;
}

// Статус платежа берём только из ЮKassa: опрос get_payment по открытым заказам и сверка get_payments раз в минуту
export class PaymentSync {
  private busy = false;
  private lastReconcile = 0;
  private timer?: NodeJS.Timeout;

  constructor(private db: DB, private guard: Guard, private events: SyncEvents) {}

  start(intervalMs: number) {
    const tick = () => this.tick().catch((e) => console.error('[sync]', (e as Error).message));
    this.timer = setInterval(tick, intervalMs);
    tick();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  async tick() {
    if (this.busy) return;
    this.busy = true;
    try {
      const now = new Date();
      const open = this.db
        .prepare(
          `SELECT * FROM orders WHERE payment_id IS NOT NULL AND
           (status = 'awaiting_payment' OR (status = 'expired' AND created_at > ?))`,
        )
        .all(new Date(now.getTime() - 2 * 3600_000).toISOString()) as OrderRow[];
      for (const o of open) await this.check(o, 'опрос оплаты');

      const lapsed = this.db
        .prepare("SELECT * FROM orders WHERE status = 'awaiting_payment' AND reserve_until <= ?")
        .all(now.toISOString()) as OrderRow[];
      for (const o of lapsed) {
        releaseReservation(this.db, o.id, 'expired');
        setOrderStatus(this.db, o.id, 'expired');
        await this.events.expired(getOrder(this.db, o.id)!);
      }

      if (Date.now() - this.lastReconcile > 60_000) {
        this.lastReconcile = Date.now();
        await this.reconcile();
      }
    } finally {
      this.busy = false;
    }
  }

  async check(o: OrderRow, actor: string) {
    const payment = await this.guard.getPayment(o.payment_id!, actor);
    if (payment?.status === 'succeeded') await this.onSucceeded(o.id);
    else if (payment?.status === 'canceled' && o.status === 'awaiting_payment') {
      releaseReservation(this.db, o.id, 'released');
      setOrderStatus(this.db, o.id, 'canceled');
      await this.events.canceled(getOrder(this.db, o.id)!);
    }
  }

  async onSucceeded(orderId: number) {
    const before = getOrder(this.db, orderId)!;
    if (before.status !== 'awaiting_payment' && before.status !== 'expired') return;
    const r = markPaid(this.db, orderId);
    const after = getOrder(this.db, orderId)!;
    if (r.ok) await this.events.paid(after);
    else {
      setOrderStatus(this.db, orderId, 'refund_wait');
      await this.events.lateNoStock(getOrder(this.db, orderId)!);
    }
  }

  async reconcile() {
    const since = new Date(Date.now() - 2 * 3600_000).toISOString();
    const res = await this.guard.listPayments({ created_at_gte: since, status: 'succeeded', limit: 100 }, 'сверка раз в минуту');
    for (const p of res?.items ?? []) {
      const o = getOrderByPayment(this.db, p.id);
      if (o && (o.status === 'awaiting_payment' || o.status === 'expired')) await this.onSucceeded(o.id);
    }
  }
}
