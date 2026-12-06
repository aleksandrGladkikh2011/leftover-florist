import { randomBytes } from 'node:crypto';
import type { DB } from '../db/db.js';

/** Настройки мастерской, которые владелец меняет в кабинете. Значения в базе важнее .env. */
export type SettingKey = 'bot_token' | 'florist_chat_id' | 'admin_ids' | 'shop_name' | 'cabinet_key' | 'mcp_token';

export function getSetting(db: DB, key: SettingKey): string | undefined {
  const r = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
  return r?.value;
}

export function setSetting(db: DB, key: SettingKey, value: string): void {
  db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(key, value, new Date().toISOString());
}

export function deleteSetting(db: DB, key: SettingKey): void {
  db.prepare('DELETE FROM settings WHERE key = ?').run(key);
}

/** Ключ входа в кабинет: создаётся один раз и печатается в консоль при запуске. */
export function ensureCabinetKey(db: DB): string {
  const existing = getSetting(db, 'cabinet_key');
  if (existing) return existing;
  const key = randomBytes(18).toString('base64url');
  setSetting(db, 'cabinet_key', key);
  return key;
}

export function parseIds(raw: string | undefined): number[] {
  return (raw ?? '')
    .split(/[,;\s]+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map(Number)
    .filter((n) => Number.isSafeInteger(n));
}

export interface ChatRow {
  id: number;
  title: string;
  type: string;
  member: number;
  updated_at: string;
}

/** Группы, где бот состоит или состоял: из них владелец выбирает чат флористов. */
export function upsertChat(db: DB, chat: { id: number; title: string; type: string }, member: boolean): void {
  db.prepare(
    `INSERT INTO chats (id, title, type, member, updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET title = excluded.title, type = excluded.type, member = excluded.member, updated_at = excluded.updated_at`,
  ).run(chat.id, chat.title, chat.type, member ? 1 : 0, new Date().toISOString());
}

export function listGroups(db: DB): ChatRow[] {
  return db.prepare("SELECT * FROM chats WHERE type IN ('group', 'supergroup') ORDER BY member DESC, updated_at DESC").all() as ChatRow[];
}

export const maskToken = (t: string | undefined) => (t ? `${t.slice(0, t.indexOf(':') + 1 || 4)}••••${t.slice(-4)}` : '');
