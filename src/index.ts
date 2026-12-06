import { config } from './config.js';
import { loadRules } from './data/load.js';
import { OpenRouterDecisions } from './parse/decisions.js';
import { ModelWishParser, type WishParser } from './parse/wish-parser.js';
import { RuleWishParser } from './parse/rule-parser.js';
import { Platform } from './platform/platform.js';

const rules = loadRules();
const mcpMode = config.mcpMode;
console.log(`MCP ЮKassa: ${mcpMode === 'live' ? 'боевой режим, ' + config.mcpUrl : 'имитация платежей'}`);

const useJev = config.wishParser === 'jev' && !!config.openrouterKey;
const wishParser: WishParser = useJev
  ? new ModelWishParser(
      new OpenRouterDecisions({ apiKey: config.openrouterKey, decisionModel: config.decisionModel, baseUrl: config.openrouterBaseUrl }),
    )
  : new RuleWishParser();
console.log(`Разбор пожелания: ${useJev ? `${config.decisionModel} через OpenRouter Decisions` : 'правила, без внешней модели'}`);

const platform = new Platform(config.shopsDir, config.cabinetPort, {
  cabinetHost: config.cabinetHost,
  rules,
  wishParser,
  parserName: useJev ? 'jev' : 'rules',
  mcpMode,
  mcpUrl: config.mcpUrl,
  defaultMcpToken: config.mcpToken,
  previewBaseUrl: config.previewBaseUrl,
  paymentPollMs: config.paymentPollMs,
});

// Первая мастерская — существующая база и значения из .env
platform.ensureDefault({ name: 'Мастерская', dbPath: config.dbPath });
await platform.startAll({ botToken: config.botToken, adminIds: config.adminIds, floristChatId: config.floristChatId });

platform.serve(config.connectPort, config.cabinetHost);
const host = config.cabinetHost === '0.0.0.0' ? 'localhost' : config.cabinetHost;
console.log(`Подключение новых мастерских: http://${host}:${config.connectPort}/`);

const stop = () => {
  void platform.stopAll().finally(() => process.exit(0));
};
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
