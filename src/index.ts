import { config } from './config.js';
import { openDb, seedIfEmpty } from './db/db.js';
import { loadRules, loadStockSeed } from './data/load.js';
import { LiveYooKassaMcp, MockYooKassaMcp } from './mcp/yookassa.js';
import { Guard } from './guard/guard.js';
import { OpenRouterDecisions } from './parse/decisions.js';
import { ModelWishParser, type WishParser } from './parse/wish-parser.js';
import { RuleWishParser } from './parse/rule-parser.js';
import { PaymentSync } from './orders/sync.js';
import { BotRuntime } from './app/runtime.js';
import { startCabinet } from './cabinet/server.js';
import { ensureCabinetKey, getSetting, parseIds, upsertChat } from './settings/settings.js';

const db = openDb(config.dbPath);
const seed = loadStockSeed();
if (seedIfEmpty(db, seed.species, seed.lots)) console.log(`Залил стартовые остатки: ${seed.lots.length} партий`);

const rules = loadRules();
const mcp = config.mcpMode === 'live' ? new LiveYooKassaMcp(db, config.mcpUrl, config.mcpToken) : new MockYooKassaMcp(db);
const guard = new Guard(db, mcp);
console.log(`MCP ЮKassa: ${mcp.mode === 'live' ? 'боевой режим, ' + config.mcpUrl : 'имитация платежей'}`);

const useJev = config.wishParser === 'jev' && !!config.openrouterKey;
const wishParser: WishParser = useJev
  ? new ModelWishParser(
      new OpenRouterDecisions({ apiKey: config.openrouterKey, decisionModel: config.decisionModel, baseUrl: config.openrouterBaseUrl }),
    )
  : new RuleWishParser();
console.log(`Разбор пожелания: ${useJev ? `${config.decisionModel} через OpenRouter Decisions` : 'правила, без внешней модели'}`);

// Настройки из кабинета важнее .env: владелец меняет их без перезапуска
const savedAdmins = getSetting(db, 'admin_ids');
const savedFlorist = getSetting(db, 'florist_chat_id');
const roles = {
  adminIds: savedAdmins !== undefined ? parseIds(savedAdmins) : config.adminIds,
  floristChatId: savedFlorist !== undefined ? (savedFlorist ? Number(savedFlorist) : undefined) : config.floristChatId,
};

const cabinetKey = ensureCabinetKey(db);
const cabinetUrl = `http://${config.cabinetHost === '0.0.0.0' ? 'localhost' : config.cabinetHost}:${config.cabinetPort}`;
const cabinetLink = () => `${cabinetUrl}/login?key=${cabinetKey}`;

const runtime = new BotRuntime({
  db,
  rules,
  guard,
  wishParser,
  roles,
  previewBaseUrl: config.previewBaseUrl,
  onChat: (chat, member) => upsertChat(db, chat, member),
  cabinetLink,
});

startCabinet(
  { db, rules, runtime, key: cabinetKey, envToken: config.botToken, parserName: useJev ? 'jev' : 'rules', mcpMode: mcp.mode },
  config.cabinetPort,
  config.cabinetHost,
);
console.log(`Кабинет мастерской: ${cabinetLink()}`);

new PaymentSync(db, guard, runtime.syncEvents).start(config.paymentPollMs);

const token = getSetting(db, 'bot_token') || config.botToken;
if (token) {
  const status = await runtime.start(token);
  if (status.state === 'error') console.error(status.error);
} else {
  console.log('Токена бота нет: откройте кабинет и вставьте токен от @BotFather.');
}

const stop = () => {
  void runtime.stop().finally(() => process.exit(0));
};
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
