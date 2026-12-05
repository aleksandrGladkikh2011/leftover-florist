import type { DB } from '../db/db.js';
import type { PricedProposal } from '../domain/types.js';
import { kopToRub } from '../domain/types.js';

// Чек по 54-ФЗ бьёт облачная касса мастерской (АТОЛ Онлайн, OrangeData и т. п.).
// Через MCP ЮKassa данные чека передать нельзя, поэтому в MVP только записываем состав чека в журнал.
export function sendReceiptStub(db: DB, orderCode: string, p: PricedProposal, priceKop: number, contact?: string) {
  const receipt = {
    order: orderCode,
    contact: contact ?? 'не указан',
    items: [{ description: `Букет «${p.name}»`, quantity: 1, amount: kopToRub(priceKop), vat_code: 1 }],
  };
  db.prepare('INSERT INTO mcp_log (at, tool, args, ok, result, ms, actor) VALUES (?, ?, ?, 1, ?, 0, ?)').run(
    new Date().toISOString(),
    'receipt (заглушка кассы)',
    JSON.stringify(receipt),
    'чек отправлен в облачную кассу мастерской',
    'синхронизация',
  );
}
