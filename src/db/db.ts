import Database from 'better-sqlite3';
import type { Species, StemLot } from '../domain/types.js';

export type DB = Database.Database;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS species (id TEXT PRIMARY KEY, json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS stem_lots (
  id TEXT PRIMARY KEY, species_id TEXT NOT NULL, color TEXT NOT NULL, color_family TEXT NOT NULL,
  hex TEXT NOT NULL, length_cm INTEGER NOT NULL, received_at TEXT NOT NULL,
  qty INTEGER NOT NULL, cost_kop INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS stock_moves (
  id INTEGER PRIMARY KEY AUTOINCREMENT, lot_id TEXT NOT NULL, delta INTEGER NOT NULL,
  reason TEXT NOT NULL, actor TEXT NOT NULL, order_id INTEGER, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS wishes (
  id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id INTEGER NOT NULL, user_id INTEGER NOT NULL,
  json TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS proposals (
  id INTEGER PRIMARY KEY AUTOINCREMENT, wish_id INTEGER NOT NULL, json TEXT NOT NULL,
  price_kop INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'shown', parent_id INTEGER, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT UNIQUE, chat_id INTEGER NOT NULL, user_id INTEGER NOT NULL,
  user_name TEXT, proposal_id INTEGER NOT NULL, price_kop INTEGER NOT NULL, floor_kop INTEGER NOT NULL,
  status TEXT NOT NULL, payment_id TEXT, confirmation_url TEXT, reserve_until TEXT NOT NULL,
  created_at TEXT NOT NULL, paid_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS orders_payment ON orders(payment_id) WHERE payment_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS reservations (
  id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER NOT NULL, lot_id TEXT NOT NULL,
  qty INTEGER NOT NULL, until TEXT NOT NULL, status TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS florist_tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER NOT NULL UNIQUE, chat_id INTEGER,
  message_id INTEGER, photo_file_id TEXT, status TEXT NOT NULL, taken_by TEXT, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS mcp_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, tool TEXT NOT NULL, args TEXT NOT NULL,
  ok INTEGER NOT NULL, result TEXT NOT NULL, ms INTEGER NOT NULL, actor TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS chats (
  id INTEGER PRIMARY KEY, title TEXT NOT NULL, type TEXT NOT NULL, member INTEGER NOT NULL, updated_at TEXT NOT NULL
);
`;

export function openDb(path: string): DB {
  const db = new Database(path);
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 3000');
  db.exec(SCHEMA);
  return db;
}

export function seedIfEmpty(db: DB, species: Species[], lots: StemLot[]): boolean {
  const n = (db.prepare('SELECT COUNT(*) AS n FROM stem_lots').get() as { n: number }).n;
  if (n > 0) return false;
  const insSp = db.prepare('INSERT OR REPLACE INTO species (id, json) VALUES (?, ?)');
  const insLot = db.prepare(
    `INSERT INTO stem_lots (id, species_id, color, color_family, hex, length_cm, received_at, qty, cost_kop)
     VALUES (@id, @speciesId, @color, @colorFamily, @hex, @lengthCm, @receivedAt, @qty, @costKop)`,
  );
  const move = db.prepare(
    "INSERT INTO stock_moves (lot_id, delta, reason, actor, created_at) VALUES (?, ?, 'стартовые остатки', 'seed', ?)",
  );
  const now = new Date().toISOString();
  db.transaction(() => {
    for (const s of species) insSp.run(s.id, JSON.stringify(s));
    for (const l of lots) {
      insLot.run(l);
      move.run(l.id, l.qty, now);
    }
  })();
  return true;
}
