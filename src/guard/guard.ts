import { kopToRub } from '../domain/types.js';
import type { DB } from '../db/db.js';
import type { YkPayment, YooKassaMcp } from '../mcp/yookassa.js';
import { getOrder, getProposal, reservationAlive } from '../orders/orders.js';

export class GuardError extends Error {}

// Единственный путь к деньгам: сумма и описание берутся из заказа, а не из ответа модели
export class Guard {
  constructor(private db: DB, private mcp: YooKassaMcp) {}

  get mode() {
    return this.mcp.mode;
  }

  async createPaymentForOrder(orderId: number, actor: string, requestedAmountKop?: number): Promise<{ url: string; paymentId: string; reused: boolean }> {
    const order = getOrder(this.db, orderId);
    if (!order) throw new GuardError('Заказ не найден.');
    if (requestedAmountKop !== undefined && requestedAmountKop !== order.price_kop) {
      this.audit('guard_reject', { orderId, requestedAmountKop, priceKop: order.price_kop }, actor);
      throw new GuardError('Сумма не совпадает с ценой заказа. Платёж не создан.');
    }
    if (order.payment_id && order.confirmation_url && order.status === 'awaiting_payment') {
      return { url: order.confirmation_url, paymentId: order.payment_id, reused: true };
    }
    if (order.status !== 'awaiting_payment') throw new GuardError('Заказ уже не ждёт оплаты.');
    if (!reservationAlive(this.db, orderId)) throw new GuardError('Резерв стеблей истёк. Соберём букет заново.');
    if (order.price_kop < order.floor_kop) throw new GuardError('Цена ниже пола магазина. Платёж не создан.');

    const p = getProposal(this.db, order.proposal_id)!.proposal;
    const stems = p.lines.reduce((s, l) => s + l.qty, 0);
    const description = `Последний букет · ${order.code} · ${p.name}, ${stems} стеблей`.slice(0, 128);

    const payment = await this.mcp.call<YkPayment>(
      'create_payment',
      { amount: { value: kopToRub(order.price_kop), currency: 'RUB' }, description },
      actor,
    );
    if (!payment?.id || !payment.confirmation_url) throw new GuardError('ЮKassa не вернула ссылку на оплату.');
    this.db
      .prepare('UPDATE orders SET payment_id = ?, confirmation_url = ? WHERE id = ?')
      .run(payment.id, payment.confirmation_url, orderId);
    return { url: payment.confirmation_url, paymentId: payment.id, reused: false };
  }

  getPayment(id: string, actor: string) {
    return this.mcp.call<YkPayment>('get_payment', { id }, actor);
  }

  listPayments(args: { created_at_gte?: string; status?: string; limit?: number }, actor: string) {
    return this.mcp.call<{ items: YkPayment[] }>('get_payments', args, actor);
  }

  mockPay(paymentId: string) {
    this.mcp.mockPay?.(paymentId);
  }

  private audit(tool: string, args: unknown, actor: string) {
    this.db
      .prepare('INSERT INTO mcp_log (at, tool, args, ok, result, ms, actor) VALUES (?, ?, ?, 0, ?, 0, ?)')
      .run(new Date().toISOString(), tool, JSON.stringify(args), 'отклонено Guard', actor);
  }
}
