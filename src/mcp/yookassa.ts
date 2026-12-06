import { randomUUID } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { DB } from '../db/db.js';

export interface YkPayment {
  id: string;
  status: 'pending' | 'waiting_for_capture' | 'succeeded' | 'canceled';
  amount: { value: string; currency: string };
  description?: string;
  confirmation_url?: string;
  created_at?: string;
}

export interface YkRefund {
  id: string;
  payment_id: string;
  status: 'pending' | 'succeeded' | 'canceled';
  amount: { value: string; currency: string };
}

export class McpToolError extends Error {
  constructor(public tool: string, message: string) {
    super(`${tool}: ${message}`);
  }
}

type ToolResult = {
  content?: { type: string; text?: string }[];
  structuredContent?: unknown;
  isError?: boolean;
};

export interface YooKassaMcp {
  readonly mode: 'live' | 'mock';
  call<T = unknown>(tool: string, args: Record<string, unknown>, actor: string): Promise<T>;
  mockPay?(paymentId: string): void;
}

function logCall(db: DB, tool: string, args: unknown, ok: boolean, result: unknown, ms: number, actor: string) {
  db.prepare('INSERT INTO mcp_log (at, tool, args, ok, result, ms, actor) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
    new Date().toISOString(),
    tool,
    JSON.stringify(args),
    ok ? 1 : 0,
    typeof result === 'string' ? result : JSON.stringify(result),
    ms,
    actor,
  );
}

function parseResult(tool: string, res: ToolResult): unknown {
  const texts = (res.content ?? []).map((c) => c.text ?? '').filter(Boolean);
  if (res.isError) throw new McpToolError(tool, texts.join(' · ') || 'ошибка без описания');
  if (res.structuredContent !== undefined) return res.structuredContent;
  const first = texts[0];
  if (!first) return null;
  try {
    return JSON.parse(first);
  } catch {
    return first;
  }
}

export class LiveYooKassaMcp implements YooKassaMcp {
  readonly mode = 'live' as const;
  private client?: Client;
  private clientToken?: string;

  /** token — строка или функция: мастерская может поменять MCP-токен в кабинете без перезапуска */
  constructor(private db: DB, private url: string, private token: string | (() => string)) {}

  private async connect(): Promise<Client> {
    const token = typeof this.token === 'function' ? this.token() : this.token;
    if (this.client && this.clientToken === token) return this.client;
    if (!token) throw new Error('нет MCP-токена ЮKassa: вставьте его в кабинете мастерской');
    const client = new Client({ name: 'leftover-florist', version: '0.1.0' });
    const transport = new StreamableHTTPClientTransport(new URL(this.url), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    });
    await client.connect(transport);
    this.client = client;
    this.clientToken = token;
    return client;
  }

  async call<T>(tool: string, args: Record<string, unknown>, actor: string): Promise<T> {
    const started = Date.now();
    try {
      const client = await this.connect();
      const res = (await client.callTool({ name: tool, arguments: args })) as ToolResult;
      const parsed = parseResult(tool, res);
      logCall(this.db, tool, args, true, parsed, Date.now() - started, actor);
      return parsed as T;
    } catch (e) {
      logCall(this.db, tool, args, false, (e as Error).message, Date.now() - started, actor);
      if (!(e instanceof McpToolError)) this.client = undefined;
      throw e;
    }
  }
}

// Имитация для разработки, пока у тестового магазина включены чеки
export class MockYooKassaMcp implements YooKassaMcp {
  readonly mode = 'mock' as const;
  private payments = new Map<string, YkPayment>();

  constructor(private db: DB) {}

  mockPay(paymentId: string) {
    const p = this.payments.get(paymentId);
    if (p) p.status = 'succeeded';
  }

  async call<T>(tool: string, args: Record<string, unknown>, actor: string): Promise<T> {
    const started = Date.now();
    let result: unknown;
    if (tool === 'create_payment') {
      const id = randomUUID();
      const p: YkPayment = {
        id,
        status: 'pending',
        amount: args.amount as YkPayment['amount'],
        description: String(args.description ?? ''),
        confirmation_url: `https://yoomoney.ru/checkout/payments/v2/contract?orderId=${id}`,
        created_at: new Date().toISOString(),
      };
      this.payments.set(id, p);
      result = p;
    } else if (tool === 'get_payment') {
      result = this.payments.get(String(args.id)) ?? null;
      if (!result) {
        logCall(this.db, tool, args, false, 'not_found', 0, actor);
        throw new McpToolError(tool, 'not_found');
      }
    } else if (tool === 'create_refund') {
      const r: YkRefund = { id: randomUUID(), payment_id: String(args.payment_id), status: 'succeeded', amount: args.amount as YkRefund['amount'] };
      result = r;
    } else if (tool === 'get_payments') {
      result = { items: [...this.payments.values()].filter((p) => !args.status || p.status === args.status) };
    } else {
      result = { items: [] };
    }
    logCall(this.db, `${tool} (имитация)`, args, true, result, Date.now() - started, actor);
    return result as T;
  }
}
