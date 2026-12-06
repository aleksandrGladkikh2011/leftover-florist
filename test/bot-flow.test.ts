import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { InputFile, type Bot } from 'grammy';
import type { Update } from 'grammy/types';
import { createBot } from '../src/bot/bot.js';
import { openDb, seedIfEmpty, type DB } from '../src/db/db.js';
import { loadRules, loadStockSeed } from '../src/data/load.js';
import { MockYooKassaMcp } from '../src/mcp/yookassa.js';
import { Guard } from '../src/guard/guard.js';
import { adjustLot, getLots, stockView } from '../src/db/stock.js';
import { composeFromStock, type EngineQuery } from '../src/engine/compose.js';
import { renderBouquetPng } from '../src/engine/render.js';
import { formatRub, type Wish } from '../src/domain/types.js';
import { WishParseError, type ParsedWish, type WishParser } from '../src/parse/wish-parser.js';

/**
 * Тестовый двойник разбора: модель в тестах не вызывается.
 * Настоящий путь «запрос → Jev → подбор → PNG → sendPhoto» проверяет e2e-прогон.
 */
class FakeWishParser implements WishParser {
  constructor(private readonly result: ParsedWish) {}

  async parse(text: string): Promise<ParsedWish> {
    return { ...this.result, wish: { ...this.result.wish, text } };
  }
}

class FailingWishParser implements WishParser {
  async parse(): Promise<ParsedWish> {
    throw new WishParseError('Модель принятия решений недоступна: HTTP 503', 'model-unavailable');
  }
}

const sha = (buf: Uint8Array) => createHash('sha256').update(buf).digest('hex');

const WISH: Wish = {
  text: 'Учительнице к 8:30 завтра, нечто нежное, до 3 000 ₽',
  occasion: 'учителю',
  palette: 'нежная',
  size: 'S',
  budgetMaxKop: 300000,
  deadline: '2026-12-06T05:30:00.000Z',
  exclude: [],
};

const QUERY: EngineQuery = {
  size: 'S',
  density: 'airy',
  colorScheme: 'any',
  mood: 'tender',
  shape: 'round',
  includeColors: [],
  excludeColors: [],
  requiredSpeciesGroups: [],
  excludedSpeciesIds: [],
};

const parsed = (wish: Wish): ParsedWish => ({
  wish,
  query: { ...QUERY, size: wish.size },
  recognized: [],
  decisionModel: 'typesafe/test-decision-1',
  budget: { kind: 'max', budgetMaxKop: wish.budgetMaxKop, fromRub: wish.budgetMaxKop / 100 },
});

type Call = { method: string; payload: Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any

class StockDepletingWishParser implements WishParser {
  constructor(private readonly db: DB) {}

  async parse(text: string): Promise<ParsedWish> {
    for (const lot of getLots(this.db)) {
      if (lot.qty > 0) adjustLot(this.db, lot.id, -lot.qty, 'продано во время разбора', 'test');
    }
    return { ...parsed(WISH), wish: { ...WISH, text } };
  }
}

function setup(parser: WishParser | ((db: DB) => WishParser)) {
  const db = openDb(':memory:');
  const seed = loadStockSeed();
  seedIfEmpty(db, seed.species, seed.lots);
  const rules = loadRules();
  const guard = new Guard(db, new MockYooKassaMcp(db));
  const { bot } = createBot('123456789:AAHtest-token-value', {
    db,
    rules,
    guard,
    wishParser: typeof parser === 'function' ? parser(db) : parser,
    roles: { adminIds: [], floristChatId: undefined },
    previewBaseUrl: 'https://example.com/preview/',
  });
  bot.botInfo = {
    id: 123456789,
    is_bot: true,
    first_name: 'Test',
    username: 'test_bot',
    can_join_groups: true,
    can_read_all_group_messages: false,
    supports_inline_queries: false,
  } as never;
  const calls: Call[] = [];
  // Подставной транспорт: настоящий бот, но сеть заменена записью вызовов
  bot.api.config.use((async (_prev: unknown, method: string, payload: Record<string, any>) => {
    calls.push({ method, payload });
    return { ok: true, result: { message_id: calls.length, date: 0, chat: { id: 100, type: 'private' } } };
  }) as never);
  const view = stockView(db);
  return { db, rules, bot: bot as Bot, calls, view };
}

function update(text: string): Update {
  return {
    update_id: 1,
    message: {
      message_id: 1,
      date: Math.floor(Date.now() / 1000),
      chat: { id: 100, type: 'private', first_name: 'Тест' },
      from: { id: 100, is_bot: false, first_name: 'Тест' },
      text,
    },
  } as Update;
}

async function inputBytes(file: InputFile): Promise<Buffer> {
  const raw = await file.toRaw();
  if (Buffer.isBuffer(raw)) return raw;
  if (raw instanceof Uint8Array) return Buffer.from(raw);
  const chunks: Uint8Array[] = [];
  for await (const chunk of raw as AsyncIterable<Uint8Array>) chunks.push(chunk);
  return Buffer.concat(chunks);
}

describe('бот: карточка уходит фотографией', () => {
  it('sendPhoto несёт PNG ровно того состава, что сохранён в предложении', async () => {
    const s = setup(new FakeWishParser(parsed(WISH)));
    const expected = composeFromStock(WISH, QUERY, s.view, s.rules).proposals;
    expect(expected).toHaveLength(3);

    await s.bot.handleUpdate(update(WISH.text));

    const photos = s.calls.filter((c) => c.method === 'sendPhoto');
    expect(photos).toHaveLength(3);
    // Ключ карточки — хеш PNG этого состава: подпись и файл относятся к одной строке предложения
    const byHash = new Map(
      expected.map((p) => [
        sha(renderBouquetPng(p.lines, s.view, s.rules, { size: WISH.size, density: QUERY.density, shape: QUERY.shape }).png),
        p,
      ]),
    );
    for (const { payload } of photos) {
      expect(payload.caption).toContain('Стебли');
      const buttons = (payload.reply_markup.inline_keyboard as { callback_data?: string; url?: string }[][]).flat();
      expect(buttons).toHaveLength(1);
      expect(buttons[0].callback_data).toMatch(/^take:\d+$/);
      expect(buttons.some((b) => b.url !== undefined)).toBe(false);
      const png = await inputBytes(payload.photo as InputFile);
      expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
      const p = byHash.get(sha(png));
      expect(p).toBeDefined();
      // Подпись карточки описывает именно тот состав, что на картинке
      for (const line of p!.lines) {
        const lot = s.view.lots.get(line.lotId)!;
        const species = s.view.species.get(lot.speciesId)!;
        expect(payload.caption).toContain(`${species.name} ${lot.color} × ${line.qty}`);
      }
      expect(payload.caption).toContain(p!.name);
      expect(payload.caption).toContain(formatRub(p!.price.totalKop));
    }
  });

  it('обновляет склад после разбора до подбора и не предлагает уже проданные партии', async () => {
    const s = setup((db) => new StockDepletingWishParser(db));
    await s.bot.handleUpdate(update(WISH.text));

    expect(s.calls.filter((c) => c.method === 'sendPhoto')).toHaveLength(0);
    const replies = s.calls.filter((c) => c.method === 'sendMessage').map((c) => String(c.payload.text));
    expect(replies.some((text) => text.includes('Из сегодняшних остатков под это пожелание букет не собрать.'))).toBe(true);
  });

  it('нулевой бюджет: отказ называет ноль и минимальную цену, карточки не отправляются', async () => {
    const s = setup(new FakeWishParser(parsed({ ...WISH, budgetMaxKop: 0, exclude: [] })));
    await s.bot.handleUpdate(update('фиолетовый, денег ноль'));

    expect(s.calls.filter((c) => c.method === 'sendPhoto')).toHaveLength(0);
    const replies = s.calls.filter((c) => c.method === 'sendMessage').map((c) => String(c.payload.text));
    const refusal = replies.find((t) => t.includes('минимальная цена'));
    expect(refusal).toBeDefined();
    expect(refusal).toContain('0 ₽');
    expect(refusal).toContain(`минимальная цена букета — ${formatRub(150000)}`);
    expect(refusal).toContain(`Назовите бюджет от ${formatRub(150000)}`);
  });

  it('недоступная модель: честное сообщение об ошибке без эвристики', async () => {
    const s = setup(new FailingWishParser());
    await s.bot.handleUpdate(update('нежный букет до 3 000 ₽'));
    const replies = s.calls.filter((c) => c.method === 'sendMessage').map((c) => String(c.payload.text));
    expect(replies.some((t) => t.includes('не могу разобрать запрос'))).toBe(true);
    expect(s.calls.filter((c) => c.method === 'sendPhoto')).toHaveLength(0);
  });
});
