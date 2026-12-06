import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import type { DB } from '../db/db.js';
import type { Rules } from '../domain/types.js';
import { BotRuntime } from '../app/runtime.js';
import { importCsv } from '../bot/import.js';
import { LiveYooKassaMcp } from '../mcp/yookassa.js';
import { getLots, getSpecies } from '../db/stock.js';
import { getSetting, listGroups, maskToken, parseIds, setSetting } from '../settings/settings.js';
import { buildDashboard, stockCsv } from './stats.js';

export interface CabinetDeps {
  db: DB;
  rules: Rules;
  runtime: BotRuntime;
  key: string;
  envToken: string;
  parserName: string;
  mcpMode: 'live' | 'mock';
  /** MCP-токен из .env: общий тестовый магазин, пока мастерская не вставила свой */
  defaultMcpToken?: string;
  mcpUrl?: string;
}

const PAGE = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
const COOKIE = 'lf_cabinet';

function sameKey(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function cookie(req: IncomingMessage, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return undefined;
}

async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > 2_000_000) throw new HttpError(413, 'Слишком большой запрос');
    chunks.push(c as Buffer);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'Ожидался JSON');
  }
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const json = (res: ServerResponse, status: number, data: unknown) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
};

export function cabinetState(deps: CabinetDeps) {
  const { db, rules, runtime } = deps;
  const dbToken = getSetting(db, 'bot_token');
  const lots = getLots(db);
  return {
    shopName: getSetting(db, 'shop_name') ?? 'Мастерская',
    bot: {
      ...runtime.status,
      token: maskToken(dbToken ?? deps.envToken),
      tokenSource: dbToken ? 'кабинет' : deps.envToken ? '.env' : null,
    },
    roles: { adminIds: runtime.roles.adminIds, floristChatId: runtime.roles.floristChatId ?? null },
    groups: listGroups(db).map((g) => ({ id: g.id, title: g.title, member: !!g.member })),
    parser: deps.parserName,
    mcpMode: deps.mcpMode,
    payments: (() => {
      const own = getSetting(db, 'mcp_token');
      return {
        source: own ? 'own' : deps.defaultMcpToken ? 'shared' : null,
        token: maskToken(own ?? deps.defaultMcpToken),
      };
    })(),
    stockLoaded: lots.length > 0,
    dashboard: buildDashboard(db, rules),
  };
}

export function startCabinet(deps: CabinetDeps, port: number, host: string) {
  const { db, runtime } = deps;

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);

      if (url.pathname === '/login') {
        const key = url.searchParams.get('key') ?? '';
        if (!sameKey(key, deps.key)) throw new HttpError(403, 'Неверная ссылка входа');
        res.writeHead(302, {
          'Set-Cookie': `${COOKIE}=${encodeURIComponent(key)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000`,
          Location: '/',
        });
        return res.end();
      }

      const authed = sameKey(cookie(req, COOKIE) ?? '', deps.key);
      if (url.pathname === '/' || url.pathname === '/index.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(PAGE);
      }
      if (!authed) throw new HttpError(401, 'Нужен вход: откройте ссылку из консоли бота или команду /admin');
      // Запросы на изменение — только со страницы кабинета: защита от подделки запроса с чужого сайта
      if (req.method === 'POST' && req.headers['x-cabinet'] !== '1') throw new HttpError(403, 'Запрос не со страницы кабинета');

      if (req.method === 'GET' && url.pathname === '/api/state') return json(res, 200, cabinetState(deps));

      if (req.method === 'GET' && url.pathname === '/stock.csv') {
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="stock.csv"',
        });
        return res.end('﻿' + stockCsv(db, deps.rules));
      }

      if (req.method === 'POST' && url.pathname === '/api/bot') {
        const token = String((await body(req)).token ?? '').trim();
        if (!/^\d+:[\w-]{30,}$/.test(token)) throw new HttpError(400, 'Токен выглядит не так: его выдаёт @BotFather, вида 123456:ABC…');
        let username: string;
        try {
          username = await BotRuntime.checkToken(token);
        } catch (e) {
          throw new HttpError(400, `Telegram не принял токен: ${(e as Error).message}`);
        }
        setSetting(db, 'bot_token', token);
        const status = await runtime.start(token);
        return json(res, 200, { ok: status.state !== 'error', username, status });
      }

      if (req.method === 'POST' && url.pathname === '/api/mcp') {
        const token = String((await body(req)).token ?? '').trim();
        if (token.length < 20) throw new HttpError(400, 'Токен слишком короткий: скопируйте его целиком из личного кабинета ЮKassa');
        // Проверяем токен настоящим вызовом MCP: список последних платежей магазина
        const probe = new LiveYooKassaMcp(db, deps.mcpUrl ?? 'https://mcp.yookassa.ru/hackathon', token);
        try {
          await probe.call('get_payments', { limit: 1 }, 'кабинет: проверка токена');
        } catch (e) {
          throw new HttpError(400, `ЮKassa не приняла токен: ${(e as Error).message}`);
        }
        setSetting(db, 'mcp_token', token);
        return json(res, 200, { ok: true });
      }

      if (req.method === 'POST' && url.pathname === '/api/florist') {
        const raw = (await body(req)).chatId;
        const chatId = raw === null || raw === '' ? undefined : Number(raw);
        if (chatId !== undefined && !Number.isSafeInteger(chatId)) throw new HttpError(400, 'Неверный id чата');
        setSetting(db, 'florist_chat_id', chatId === undefined ? '' : String(chatId));
        await runtime.updateRoles({ floristChatId: chatId });
        let notified = false;
        if (chatId !== undefined) {
          notified = await runtime
            .send(chatId, '🌷 Этот чат подключён как чат флористов. Сюда будут приходить задания по оплаченным заказам.')
            .then(() => true)
            .catch(() => false);
        }
        return json(res, 200, { ok: true, notified });
      }

      if (req.method === 'POST' && url.pathname === '/api/admins') {
        const ids = parseIds(String((await body(req)).ids ?? ''));
        setSetting(db, 'admin_ids', ids.join(','));
        await runtime.updateRoles({ adminIds: ids });
        return json(res, 200, { ok: true, adminIds: ids });
      }

      if (req.method === 'POST' && url.pathname === '/api/shop') {
        const name = String((await body(req)).name ?? '').trim().slice(0, 80);
        if (!name) throw new HttpError(400, 'Пустое название');
        setSetting(db, 'shop_name', name);
        return json(res, 200, { ok: true });
      }

      if (req.method === 'POST' && (url.pathname === '/api/stock/preview' || url.pathname === '/api/stock/apply')) {
        const csv = String((await body(req)).csv ?? '');
        const plan = importCsv(csv, getLots(db), getSpecies(db));
        if (url.pathname.endsWith('/apply')) {
          if (plan.errors.length) throw new HttpError(400, `В файле ошибки: ${plan.errors.slice(0, 3).join('; ')}`);
          plan.apply(db, 'кабинет');
        }
        return json(res, 200, { changes: plan.changes, errors: plan.errors });
      }

      throw new HttpError(404, 'Нет такой страницы');
    } catch (e) {
      const status = e instanceof HttpError ? e.status : 500;
      if (status === 500) console.error('[cabinet]', e);
      json(res, status, { error: (e as Error).message });
    }
  });

  server.listen(port, host);
  return server;
}
