import { config } from './config.js';
import { openDb, seedIfEmpty } from './db/db.js';
import { loadRules, loadStockSeed } from './data/load.js';
import { LiveYooKassaMcp, MockYooKassaMcp } from './mcp/yookassa.js';
import { Guard } from './guard/guard.js';
import { createBot, setCommands } from './bot/bot.js';
import { OpenRouterDecisions } from './parse/decisions.js';
import { ModelWishParser } from './parse/wish-parser.js';
import { PaymentSync } from './orders/sync.js';

const db = openDb(config.dbPath);
const seed = loadStockSeed();
if (seedIfEmpty(db, seed.species, seed.lots)) console.log(`Залил стартовые остатки: ${seed.lots.length} партий`);

const rules = loadRules();
const mcp = config.mcpMode === 'live' ? new LiveYooKassaMcp(db, config.mcpUrl, config.mcpToken) : new MockYooKassaMcp(db);
const guard = new Guard(db, mcp);
console.log(`MCP ЮKassa: ${mcp.mode === 'live' ? 'боевой режим, ' + config.mcpUrl : 'имитация платежей'}`);

const decisions = config.openrouterKey
  ? new OpenRouterDecisions({
      apiKey: config.openrouterKey,
      decisionModel: config.decisionModel,
      extractionModel: config.extractionModel,
      baseUrl: config.openrouterBaseUrl,
    })
  : undefined;
const wishParser = decisions ? new ModelWishParser(decisions) : undefined;
console.log(
  `Разбор пожелания: ${decisions ? `${config.decisionModel} + ${config.extractionModel} через OpenRouter` : 'нет OPENROUTER_API_KEY'}`,
);

if (!config.botToken) {
  console.error('Нет TELEGRAM_BOT_TOKEN в .env: создайте бота в @BotFather и вставьте токен.');
  process.exit(1);
}
if (!wishParser) {
  console.error('Нет OPENROUTER_API_KEY: бот не сможет разбирать пожелания. Ключ: secret-tool lookup provider openrouter.');
  process.exit(1);
}

const roles = { adminIds: config.adminIds, floristChatId: config.floristChatId };
const { bot, events } = createBot(config.botToken, { db, rules, guard, wishParser, roles, previewBaseUrl: config.previewBaseUrl });
new PaymentSync(db, guard, events).start(config.paymentPollMs);
await setCommands(bot, roles).catch((e) => console.error('setMyCommands:', (e as Error).message));

const stop = () => bot.stop();
process.once('SIGINT', stop);
process.once('SIGTERM', stop);

await bot.start({
  drop_pending_updates: true,
  onStart: (me) => console.log(`Бот @${me.username} запущен. Владельцы: ${roles.adminIds.join(', ') || 'не заданы'}, чат флористов: ${roles.floristChatId ?? 'не задан'}`),
});
