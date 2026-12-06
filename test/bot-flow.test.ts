import { describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { InputFile, type Bot } from 'grammy';
import type { Update } from 'grammy/types';
import { createBot } from '../src/bot/bot.js';
import { openDb, seedIfEmpty, type DB } from '../src/db/db.js';
import { getProposal } from '../src/orders/orders.js';
import { loadRules, loadStockSeed } from '../src/data/load.js';
import { MockYooKassaMcp } from '../src/mcp/yookassa.js';
import { Guard } from '../src/guard/guard.js';
import { adjustLot, getLots, setLotQty, stockView } from '../src/db/stock.js';
import { composeFromStock, type EngineQuery } from '../src/engine/compose.js';
import { renderBouquetPng } from '../src/engine/render.js';
import { formatRub, type Wish } from '../src/domain/types.js';
import { WishParseError, type ParsedWish, type WishParser } from '../src/parse/wish-parser.js';

const renderControl = vi.hoisted(() => ({ fail: false }));
const composeControl = vi.hoisted(() => ({ result: null as unknown }));
vi.mock('../src/engine/compose.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/engine/compose.js')>();
  return {
    ...actual,
    composeFromStock: (...args: Parameters<typeof actual.composeFromStock>) =>
      composeControl.result
        ? (composeControl.result as ReturnType<typeof actual.composeFromStock>)
        : actual.composeFromStock(...args),
  };
});
vi.mock('../src/engine/render.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/engine/render.js')>();
  return {
    ...actual,
    renderBouquetPng: (...args: Parameters<typeof actual.renderBouquetPng>) => {
      if (renderControl.fail) throw new Error('test render failure');
      return actual.renderBouquetPng(...args);
    },
  };
});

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

function depleteStock(db: DB, reason: string): void {
  for (const lot of getLots(db)) {
    if (lot.qty > 0) adjustLot(db, lot.id, -lot.qty, reason, 'test');
  }
}

class StockDepletingWishParser implements WishParser {
  constructor(private readonly db: DB) {}

  async parse(text: string): Promise<ParsedWish> {
    depleteStock(this.db, 'продано во время разбора');
    return { ...parsed(WISH), wish: { ...WISH, text } };
  }
}

function setup(parser: WishParser | ((db: DB) => WishParser), onApiCall?: (db: DB, call: Call) => void) {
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
    const call = { method, payload };
    calls.push(call);
    onApiCall?.(db, call);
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

function callbackUpdate(data: string): Update {
  return {
    update_id: 2,
    callback_query: {
      id: 'test-callback',
      from: { id: 100, is_bot: false, first_name: 'Тест' },
      message: {
        message_id: 1,
        date: Math.floor(Date.now() / 1000),
        chat: { id: 100, type: 'private', first_name: 'Тест' },
        text: 'Вариант букета',
      },
      chat_instance: 'test-chat-instance',
      data,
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

  it('не обещает ручной эскиз, если не удалось построить ни одну картинку', async () => {
    const s = setup(new FakeWishParser(parsed(WISH)));
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    composeControl.result = {
      proposals: [
        {
          name: 'Тестовый состав',
          idea: 'Проверка',
          palette: 'по остаткам',
          lines: [],
          price: { stemsKop: 0, markup: 1, laborKop: 0, wrapKop: 0, rawKop: 0, totalKop: 0, floorKop: 0 },
          vaseDays: 1,
          flowers: 0,
        },
      ],
      candidates: 1,
      rejected: [],
    };
    renderControl.fail = true;
    try {
      await s.bot.handleUpdate(update(WISH.text));
    } finally {
      composeControl.result = null;
      renderControl.fail = false;
      errorLog.mockRestore();
    }

    const replies = s.calls.filter((call) => call.method === 'sendMessage').map((call) => String(call.payload.text));
    expect(replies[replies.length - 1]).toBe(
      'Состав нашёлся, но картинку сейчас не построить. Напишите пожелание ещё раз через минуту.',
    );
    expect(s.calls.filter((call) => call.method === 'sendPhoto')).toHaveLength(0);
  });

  it('обновляет склад после разбора до подбора и не предлагает уже проданные партии', async () => {
    const s = setup((db) => new StockDepletingWishParser(db));
    await s.bot.handleUpdate(update(WISH.text));

    expect(s.calls.filter((c) => c.method === 'sendPhoto')).toHaveLength(0);
    const replies = s.calls.filter((c) => c.method === 'sendMessage').map((c) => String(c.payload.text));
    expect(replies.some((text) => text.includes('Из сегодняшних остатков под это пожелание букет не собрать.'))).toBe(true);
  });

  it('снимает склад после ответа о ходе работы перед подбором', async () => {
    const s = setup(new FakeWishParser(parsed(WISH)), (db, call) => {
      if (call.method === 'sendMessage' && String(call.payload.text).includes('Собираю из того, что есть сейчас')) {
        depleteStock(db, 'продано во время ответа');
      }
    });
    await s.bot.handleUpdate(update(WISH.text));

    expect(s.calls.filter((c) => c.method === 'sendPhoto')).toHaveLength(0);
    const replies = s.calls.filter((c) => c.method === 'sendMessage').map((c) => String(c.payload.text));
    expect(replies.some((text) => text.includes('Из сегодняшних остатков под это пожелание букет не собрать.'))).toBe(true);
  });

  it('в замене сохраняется ограничение на запрошенный цвет', async () => {
    const redWish = { ...WISH, palette: undefined, occasion: undefined };
    const redParsed: ParsedWish = {
      ...parsed(redWish),
      query: { ...QUERY, mood: 'any', includeColors: ['красный'] },
    };
    const s = setup(new FakeWishParser(redParsed));
    s.db.prepare('UPDATE stem_lots SET color = ?, color_family = ?, hex = ?, qty = ? WHERE id = ?').run(
      'красный',
      'красный',
      '#B3122E',
      20,
      'L09',
    );
    await s.bot.handleUpdate(update('красный букет'));

    const photo = s.calls.find((call) => call.method === 'sendPhoto');
    expect(photo).toBeDefined();
    const buttons = (photo!.payload.reply_markup.inline_keyboard as { callback_data?: string }[][]).flat();
    const take = buttons.find((button) => button.callback_data?.startsWith('take:'))!;
    const proposalId = Number(take.callback_data!.slice('take:'.length));
    const selected = getProposal(s.db, proposalId)!.proposal;
    const missing = selected.lines.find((line) => line.lotId === 'L03')!;
    expect(missing).toBeDefined();
    setLotQty(s.db, missing.lotId, 0, 'продано до выбора', 'test');

    await s.bot.handleUpdate(callbackUpdate(take.callback_data!));

    const replies = s.calls.filter((call) => call.method === 'sendMessage').map((call) => String(call.payload.text));
    expect(replies.some((text) => text.includes('замены той же роли в рамках бюджета не нашлось'))).toBe(true);
    expect(replies.some((text) => text.includes('Могу заменить на цветок той же роли'))).toBe(false);
  });

  it('в замене сохраняется обязательная группа видов', async () => {
    const groupWish = { ...WISH, palette: undefined, occasion: undefined };
    const groupParsed: ParsedWish = {
      ...parsed(groupWish),
      query: { ...QUERY, mood: 'any', requiredSpeciesGroups: [['L09']] },
    };
    const s = setup(new FakeWishParser(groupParsed));
    s.db.prepare('UPDATE stem_lots SET qty = 20 WHERE id = ?').run('L09');
    s.db.prepare('UPDATE stem_lots SET qty = 0 WHERE id = ?').run('L10');
    await s.bot.handleUpdate(update('букет с эустомой'));

    const photo = s.calls.find((call) => call.method === 'sendPhoto');
    expect(photo).toBeDefined();
    const buttons = (photo!.payload.reply_markup.inline_keyboard as { callback_data?: string }[][]).flat();
    const take = buttons.find((button) => button.callback_data?.startsWith('take:'))!;
    const proposalId = Number(take.callback_data!.slice('take:'.length));
    const selected = getProposal(s.db, proposalId)!.proposal;
    const missing = selected.lines.find((line) => line.lotId === 'L09')!;
    expect(missing).toBeDefined();
    setLotQty(s.db, missing.lotId, 0, 'продано до выбора', 'test');

    await s.bot.handleUpdate(callbackUpdate(take.callback_data!));

    const replies = s.calls.filter((call) => call.method === 'sendMessage').map((call) => String(call.payload.text));
    expect(replies.some((text) => text.includes('замены той же роли в рамках бюджета не нашлось'))).toBe(true);
    expect(replies.some((text) => text.includes('Могу заменить на цветок той же роли'))).toBe(false);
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
