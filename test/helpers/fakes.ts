import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  let raw = '';
  for await (const c of req) raw += c;
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    // grammY шлёт multipart только для файлов; в тестах файлов нет
    return {};
  }
}

async function listen(server: Server): Promise<string> {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

export interface TgCall {
  token: string;
  method: string;
  payload: Record<string, unknown>;
}

/** Двойник Telegram Bot API: принимает только известные токены и записывает вызовы */
export async function fakeTelegram(tokens: Record<string, string>) {
  const calls: TgCall[] = [];
  let messageId = 0;
  const server = createServer(async (req, res) => {
    const m = /^\/bot([^/]+)\/(\w+)/.exec(req.url ?? '');
    const send = (status: number, data: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    if (!m) return send(404, { ok: false, error_code: 404, description: 'Not Found' });
    const [, token, method] = m;
    const payload = await readJson(req);
    const username = tokens[token];
    if (!username) return send(401, { ok: false, error_code: 401, description: 'Unauthorized' });
    calls.push({ token, method, payload });
    switch (method) {
      case 'getMe':
        return send(200, { ok: true, result: { id: 42, is_bot: true, first_name: username, username, can_join_groups: true } });
      case 'getUpdates':
        // Длинный опрос: обновлений нет, отвечаем с небольшой паузой
        await new Promise((r) => setTimeout(r, 100));
        return send(200, { ok: true, result: [] });
      case 'sendMessage':
        return send(200, {
          ok: true,
          result: { message_id: ++messageId, date: 0, chat: { id: payload.chat_id, type: 'private' }, text: payload.text },
        });
      default:
        return send(200, { ok: true, result: true });
    }
  });
  const url = await listen(server);
  return { url, calls, close: () => new Promise((r) => { server.close(r); server.closeAllConnections(); }) };
}

export interface McpCall {
  token: string;
  tool: string;
  args: Record<string, unknown>;
}

/** Двойник MCP-сервера ЮKassa: настоящий протокол MCP поверх HTTP, проверка Bearer-токена */
export async function fakeYooKassaMcp(validTokens: string[]) {
  const calls: McpCall[] = [];
  const server = createServer(async (req, res) => {
    const token = (req.headers.authorization ?? '').replace(/^Bearer /, '');
    if (!validTokens.includes(token)) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'invalid_token' }));
    }
    const mcp = new McpServer({ name: 'fake-yookassa', version: '1.0.0' });
    mcp.registerTool('get_payments', { inputSchema: { limit: z.number().optional() } }, async (args) => {
      calls.push({ token, tool: 'get_payments', args });
      return { content: [{ type: 'text', text: JSON.stringify({ items: [] }) }] };
    });
    mcp.registerTool('create_payment', { inputSchema: { amount: z.object({ value: z.string(), currency: z.string() }), description: z.string().optional() } }, async (args) => {
      calls.push({ token, tool: 'create_payment', args });
      return {
        content: [{ type: 'text', text: 'платёж создан' }],
        structuredContent: { id: 'pay-1', status: 'pending', amount: args.amount, confirmation_url: 'https://yoomoney.example/pay-1' },
      };
    });
    mcp.registerTool('get_payment', { inputSchema: { id: z.string() } }, async (args) => {
      calls.push({ token, tool: 'get_payment', args });
      return { content: [{ type: 'text', text: 'Payment not found' }], isError: true };
    });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => {
      void transport.close();
      void mcp.close();
    });
    await mcp.connect(transport);
    await transport.handleRequest(req, res, req.method === 'POST' ? await readJson(req) : undefined);
  });
  const url = await listen(server);
  return { url, calls, close: () => new Promise((r) => { server.close(r); server.closeAllConnections(); }) };
}
