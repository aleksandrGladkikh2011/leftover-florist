import type { Server } from 'node:http';
import { openDb, seedIfEmpty } from '../db/db.js';
import { loadStockSeed } from '../data/load.js';
import type { Rules } from '../domain/types.js';
import { LiveYooKassaMcp, MockYooKassaMcp } from '../mcp/yookassa.js';
import { Guard } from '../guard/guard.js';
import type { WishParser } from '../parse/wish-parser.js';
import { PaymentSync } from '../orders/sync.js';
import { BotRuntime } from './runtime.js';
import { startCabinet } from '../cabinet/server.js';
import { ensureCabinetKey, getSetting, parseIds, setSetting, upsertChat } from '../settings/settings.js';

export interface ShopOptions {
  id: string;
  name: string;
  dbPath: string;
  cabinetPort: number;
  cabinetHost: string;
  /** Адрес в ссылках входа; по умолчанию адрес, на котором слушает кабинет */
  publicHost?: string;
  rules: Rules;
  wishParser: WishParser;
  parserName: string;
  mcpMode: 'live' | 'mock';
  mcpUrl: string;
  /** MCP-токен по умолчанию из .env; свой мастерская вставляет в кабинете */
  defaultMcpToken: string;
  previewBaseUrl: string;
  paymentPollMs: number;
  /** Адрес Bot API; в тестах — локальный двойник Telegram */
  telegramApiRoot?: string;
  /** Значения из .env — только для мастерской по умолчанию */
  env?: { botToken?: string; adminIds?: number[]; floristChatId?: number };
}

export interface RunningShop {
  id: string;
  name: () => string;
  port: number;
  link: () => string;
  runtime: BotRuntime;
  stop: () => Promise<void>;
}

/**
 * Одна мастерская: своя база, свой бот, свой опрос оплат и свой кабинет на своём порту.
 * Платформа запускает столько мастерских, сколько подключено, в одном процессе.
 */
export async function startShop(o: ShopOptions): Promise<RunningShop> {
  const db = openDb(o.dbPath);
  const seed = loadStockSeed();
  if (seedIfEmpty(db, seed.species, seed.lots)) console.log(`[${o.id}] залил демо-склад: ${seed.lots.length} партий`);
  if (!getSetting(db, 'shop_name')) setSetting(db, 'shop_name', o.name);

  const mcpToken = () => getSetting(db, 'mcp_token') || o.defaultMcpToken;
  const mcp = o.mcpMode === 'live' ? new LiveYooKassaMcp(db, o.mcpUrl, mcpToken) : new MockYooKassaMcp(db);
  const guard = new Guard(db, mcp);

  // Настройки из кабинета важнее .env: владелец меняет их без перезапуска
  const savedAdmins = getSetting(db, 'admin_ids');
  const savedFlorist = getSetting(db, 'florist_chat_id');
  const roles = {
    adminIds: savedAdmins !== undefined ? parseIds(savedAdmins) : (o.env?.adminIds ?? []),
    floristChatId: savedFlorist !== undefined ? (savedFlorist ? Number(savedFlorist) : undefined) : o.env?.floristChatId,
  };

  const key = ensureCabinetKey(db);
  const host = o.publicHost ?? (o.cabinetHost === '0.0.0.0' ? 'localhost' : o.cabinetHost);
  const link = () => `http://${host}:${o.cabinetPort}/login?key=${key}`;
  const name = () => getSetting(db, 'shop_name') ?? o.name;

  const runtime = new BotRuntime({
    db,
    rules: o.rules,
    guard,
    wishParser: o.wishParser,
    roles,
    previewBaseUrl: o.previewBaseUrl,
    onChat: (chat, member) => upsertChat(db, chat, member),
    cabinetLink: link,
    shopName: () => `«${name()}»`,
    apiRoot: o.telegramApiRoot,
  });

  const server: Server = startCabinet(
    {
      db,
      rules: o.rules,
      runtime,
      key,
      envToken: o.env?.botToken ?? '',
      parserName: o.parserName,
      mcpMode: mcp.mode,
      defaultMcpToken: o.defaultMcpToken,
      mcpUrl: o.mcpUrl,
    },
    o.cabinetPort,
    o.cabinetHost,
  );
  await new Promise<void>((resolve, reject) => {
    server.once('listening', () => resolve());
    server.once('error', reject);
  });

  const sync = new PaymentSync(db, guard, runtime.syncEvents);
  sync.start(o.paymentPollMs);

  const token = getSetting(db, 'bot_token') || o.env?.botToken;
  if (token) {
    const status = await runtime.start(token);
    if (status.state === 'error') console.error(`[${o.id}] ${status.error}`);
  }

  return {
    id: o.id,
    name,
    port: o.cabinetPort,
    link,
    runtime,
    stop: async () => {
      sync.stop();
      await runtime.stop();
      await new Promise((r) => server.close(() => r(undefined)));
      db.close();
    },
  };
}
