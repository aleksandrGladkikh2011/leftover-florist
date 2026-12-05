import { config } from './config.js';
import { openDb, seedIfEmpty } from './db/db.js';
import { loadRules, loadStockSeed } from './data/load.js';
import { LiveYooKassaMcp, MockYooKassaMcp } from './mcp/yookassa.js';
import { Guard } from './guard/guard.js';
import { AnthropicLlm, OpenAiCompatibleLlm } from './composer/llm.js';
import { createBot, setCommands } from './bot/bot.js';
import { PaymentSync } from './orders/sync.js';

const db = openDb(config.dbPath);
const seed = loadStockSeed();
if (seedIfEmpty(db, seed.species, seed.lots)) console.log(`Залил стартовые остатки: ${seed.lots.length} партий`);

const rules = loadRules();
const mcp = config.mcpMode === 'live' ? new LiveYooKassaMcp(db, config.mcpUrl, config.mcpToken) : new MockYooKassaMcp(db);
const guard = new Guard(db, mcp);
const llm = config.anthropicKey
  ? new AnthropicLlm(config.anthropicKey, config.anthropicModel)
  : config.llmBaseUrl && config.llmApiKey && config.llmModel
    ? new OpenAiCompatibleLlm(config.llmBaseUrl, config.llmApiKey, config.llmModel)
    : undefined;
const llmName = config.anthropicKey ? config.anthropicModel : config.llmModel;

console.log(`MCP ЮKassa: ${mcp.mode === 'live' ? 'боевой режим, ' + config.mcpUrl : 'имитация платежей'}`);
console.log(`Сборщик: ${llm ? 'LLM ' + llmName + ' + проверка кодом' : 'алгоритм на правилах (нет ключа LLM)'}`);

if (!config.botToken) {
  console.error('Нет TELEGRAM_BOT_TOKEN в .env: создайте бота в @BotFather и вставьте токен.');
  process.exit(1);
}

const roles = { adminIds: config.adminIds, floristChatId: config.floristChatId };
const { bot, events } = createBot(config.botToken, { db, rules, guard, llm, roles, previewBaseUrl: config.previewBaseUrl });
new PaymentSync(db, guard, events).start(config.paymentPollMs);
await setCommands(bot, roles).catch((e) => console.error('setMyCommands:', (e as Error).message));

const stop = () => bot.stop();
process.once('SIGINT', stop);
process.once('SIGTERM', stop);

await bot.start({
  drop_pending_updates: true,
  onStart: (me) => console.log(`Бот @${me.username} запущен. Владельцы: ${roles.adminIds.join(', ') || 'не заданы'}, чат флористов: ${roles.floristChatId ?? 'не задан'}`),
});
