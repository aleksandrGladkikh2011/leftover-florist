import 'dotenv/config';
import { z } from 'zod';

const list = (v: string | undefined) =>
  (v ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map(Number)
    .filter((n) => Number.isFinite(n));

const schema = z.object({
  TELEGRAM_BOT_TOKEN: z.string().default(''),
  YOOKASSA_MCP_URL: z.string().url().default('https://mcp.yookassa.ru/hackathon'),
  YOOKASSA_MCP_TOKEN: z.string().default(''),
  // Пустая строка из .env («MCP_MODE=» в скопированном .env.example) — то же, что не задано
  MCP_MODE: z.enum(['', 'live', 'mock']).optional().transform((v) => v || undefined),
  ANTHROPIC_API_KEY: z.string().default(''),
  ANTHROPIC_MODEL: z.string().default('claude-sonnet-5-5'),
  LLM_BASE_URL: z.string().default(''),
  LLM_API_KEY: z.string().default(''),
  LLM_MODEL: z.string().default(''),
  OPENROUTER_API_KEY: z.string().default(''),
  OPENROUTER_BASE_URL: z.string().default('https://openrouter.ai'),
  OPENROUTER_DECISION_MODEL: z.string().default('~typesafe/jev-latest'),
  WISH_PARSER: z.enum(['', 'jev', 'rules']).optional().transform((v) => v || undefined),
  CONNECT_PORT: z.coerce.number().default(3000),
  CABINET_PORT: z.coerce.number().default(3001),
  SHOPS_DIR: z.string().default('./shops'),
  CABINET_HOST: z.string().default('127.0.0.1'),
  PUBLIC_HOST: z.string().optional(),
  ADMIN_TG_IDS: z.string().default(''),
  FLORIST_CHAT_ID: z.string().default(''),
  PREVIEW_BASE_URL: z.string().default('https://aleksandrgladkikh2011.github.io/leftover-florist/preview/'),
  DB_PATH: z.string().default('./florist.db'),
  PAYMENT_POLL_MS: z.coerce.number().default(7000),
});

const env = schema.parse(process.env);

export const config = {
  botToken: env.TELEGRAM_BOT_TOKEN,
  mcpUrl: env.YOOKASSA_MCP_URL,
  mcpToken: env.YOOKASSA_MCP_TOKEN,
  mcpMode: env.MCP_MODE ?? (env.YOOKASSA_MCP_TOKEN ? 'live' : 'mock'),
  anthropicKey: env.ANTHROPIC_API_KEY,
  anthropicModel: env.ANTHROPIC_MODEL,
  llmBaseUrl: env.LLM_BASE_URL,
  llmApiKey: env.LLM_API_KEY,
  llmModel: env.LLM_MODEL,
  openrouterKey: env.OPENROUTER_API_KEY,
  openrouterBaseUrl: env.OPENROUTER_BASE_URL,
  decisionModel: env.OPENROUTER_DECISION_MODEL,
  wishParser: env.WISH_PARSER ?? (env.OPENROUTER_API_KEY ? 'jev' : 'rules'),
  connectPort: env.CONNECT_PORT,
  cabinetPort: env.CABINET_PORT,
  shopsDir: env.SHOPS_DIR,
  cabinetHost: env.CABINET_HOST,
  publicHost: env.PUBLIC_HOST || (env.CABINET_HOST === '0.0.0.0' ? 'localhost' : env.CABINET_HOST),
  adminIds: list(env.ADMIN_TG_IDS),
  floristChatId: env.FLORIST_CHAT_ID ? Number(env.FLORIST_CHAT_ID) : undefined,
  previewBaseUrl: env.PREVIEW_BASE_URL,
  dbPath: env.DB_PATH,
  paymentPollMs: env.PAYMENT_POLL_MS,
} as const;
