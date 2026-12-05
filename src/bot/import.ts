import type { DB } from '../db/db.js';
import type { Species, StemLot } from '../domain/types.js';
import { setLotQty } from '../db/stock.js';

export interface ImportChange {
  lotId: string;
  label: string;
  from: number;
  to: number;
}

export interface ImportPlan {
  changes: ImportChange[];
  errors: string[];
  apply(db: DB, actor: string): void;
}

const ID_COLS = ['id', 'партия', 'lot', 'код'];
const QTY_COLS = ['qty', 'количество', 'остаток', 'шт', 'кол-во'];

// Импорт остатков из CSV: колонки «партия» и «количество» в любом порядке, разделитель ; или ,
export function importCsv(csv: string, lots: StemLot[], species: Species[]): ImportPlan {
  const rows = csv
    .replace(/^﻿/, '')
    .split(/\r?\n/)
    .map((r) => r.trim())
    .filter(Boolean);
  const errors: string[] = [];
  const changes: ImportChange[] = [];
  if (!rows.length) return { changes, errors: ['пустой файл'], apply: () => undefined };
  const sep = rows[0].includes(';') ? ';' : ',';
  const head = rows[0].split(sep).map((h) => h.trim().toLowerCase());
  const idIdx = head.findIndex((h) => ID_COLS.some((c) => h.includes(c)));
  const qtyIdx = head.findIndex((h) => QTY_COLS.some((c) => h.includes(c)));
  if (idIdx < 0 || qtyIdx < 0) {
    return { changes, errors: ['нужны колонки «партия» и «количество»'], apply: () => undefined };
  }
  const byId = new Map(lots.map((l) => [l.id, l]));
  const spName = new Map(species.map((s) => [s.id, s.name]));
  for (const [n, row] of rows.slice(1).entries()) {
    const cells = row.split(sep).map((c) => c.trim());
    const id = (cells[idIdx] ?? '').toUpperCase();
    const qty = Number((cells[qtyIdx] ?? '').replace(',', '.'));
    const lot = byId.get(id);
    if (!lot) {
      errors.push(`строка ${n + 2}: партии ${id || '?'} нет`);
      continue;
    }
    if (!Number.isInteger(qty) || qty < 0) {
      errors.push(`строка ${n + 2}: количество «${cells[qtyIdx]}»`);
      continue;
    }
    if (qty !== lot.qty) changes.push({ lotId: id, label: `${spName.get(lot.speciesId) ?? ''} ${lot.color}`, from: lot.qty, to: qty });
  }
  return {
    changes,
    errors,
    apply(db, actor) {
      db.transaction(() => {
        for (const c of changes) setLotQty(db, c.lotId, c.to, 'импорт остатков', actor);
      })();
    },
  };
}
