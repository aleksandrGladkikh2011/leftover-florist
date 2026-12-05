import type { Species, StemLot } from '../domain/types.js';
import { makeStockView, type StockView } from '../pricing/stock-view.js';
import type { DB } from './db.js';

interface LotRow {
  id: string;
  species_id: string;
  color: string;
  color_family: string;
  hex: string;
  length_cm: number;
  received_at: string;
  qty: number;
  cost_kop: number;
}

const toLot = (r: LotRow): StemLot => ({
  id: r.id,
  speciesId: r.species_id,
  color: r.color,
  colorFamily: r.color_family,
  hex: r.hex,
  lengthCm: r.length_cm,
  receivedAt: r.received_at,
  qty: r.qty,
  costKop: r.cost_kop,
});

export function getSpecies(db: DB): Species[] {
  return (db.prepare('SELECT json FROM species').all() as { json: string }[]).map((r) => JSON.parse(r.json));
}

export function getLots(db: DB): StemLot[] {
  return (db.prepare('SELECT * FROM stem_lots ORDER BY id').all() as LotRow[]).map(toLot);
}

export function getLot(db: DB, id: string): StemLot | undefined {
  const r = db.prepare('SELECT * FROM stem_lots WHERE id = ?').get(id) as LotRow | undefined;
  return r ? toLot(r) : undefined;
}

export function reservedMap(db: DB, now = new Date()): Map<string, number> {
  const rows = db
    .prepare("SELECT lot_id, SUM(qty) AS qty FROM reservations WHERE status = 'held' AND until > ? GROUP BY lot_id")
    .all(now.toISOString()) as { lot_id: string; qty: number }[];
  return new Map(rows.map((r) => [r.lot_id, r.qty]));
}

export function stockView(db: DB, now = new Date()): StockView {
  return makeStockView(getSpecies(db), getLots(db), reservedMap(db, now), now);
}

export function adjustLot(db: DB, lotId: string, delta: number, reason: string, actor: string, orderId?: number): number {
  const lot = getLot(db, lotId);
  if (!lot) throw new Error(`Нет партии ${lotId}`);
  const next = Math.max(0, lot.qty + delta);
  db.prepare('UPDATE stem_lots SET qty = ? WHERE id = ?').run(next, lotId);
  db.prepare(
    'INSERT INTO stock_moves (lot_id, delta, reason, actor, order_id, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(lotId, next - lot.qty, reason, actor, orderId ?? null, new Date().toISOString());
  return next;
}

export function setLotQty(db: DB, lotId: string, qty: number, reason: string, actor: string): void {
  const lot = getLot(db, lotId);
  if (!lot) throw new Error(`Нет партии ${lotId}`);
  adjustLot(db, lotId, qty - lot.qty, reason, actor);
}
