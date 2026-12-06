import { describe, expect, it, vi } from 'vitest';
import type { Bot } from 'grammy';
import type { Update } from 'grammy/types';
import { createBot } from '../src/bot/bot.js';
import { openDb, seedIfEmpty, type DB } from '../src/db/db.js';
import { getProposal } from '../src/orders/orders.js';
import { loadRules, loadStockSeed } from '../src/data/load.js';
import { MockYooKassaMcp } from '../src/mcp/yookassa.js';
import { Guard } from '../src/guard/guard.js';
import { stockView } from '../src/db/stock.js';
import { formatRub, type Wish } from '../src/domain/types.js';
import { DecisionApiError, type DecisionClient, type DecisionsRequest } from '../src/parse/decisions.js';
import { ModelWishParser } from '../src/parse/wish-parser.js';

/**
 * Рендер подменён: тест проверяет диалог и то, что фильтры доходят до картинки,
 * а не пиксели. Настоящий PNG проверяют тесты движка и бота.
 */
const renderControl = vi.hoisted(() => ({ calls: [] as { options: Record<string, unknown>; lotIds: string[] }[] }));
vi.mock('../src/engine/render.js', () => ({
  renderBouquetPng: (lines: { lotId: string }[], _view: unknown, _rules: unknown, options: Record<string, unknown> = {}) => {
    renderControl.calls.push({ options, lotIds: lines.map((l) => l.lotId) });
    return {
      png: Buffer.from('89504e470d0a1a0a', 'hex'),
      width: 1,
      height: 1,
      layout: { stems: [], metrics: {} },
      mesh: { faces: [], vertices: [], boundsCm: {} },
    };
  },
}));

/**
 * Тестовый двойник модели: отвечает по тексту сообщения. Запрос уточнения узнаём по
 * вопросу budget_direction — так проверяется весь путь бота, включая настоящий разбор.
 */
class ScriptedClient implements DecisionClient {
  states: string[] = [];

  constructor(
    private readonly byText: Map<string, Record<string, unknown>>,
    private readonly failures: Set<string> = new Set(),
  ) {}

  async ask(request: DecisionsRequest) {
    this.states.push(request.state);
    if (this.failures.has(request.state)) throw new DecisionApiError('/api/alpha/decisions: HTTP 503', 503);
    const overrides = this.byText.get(request.state) ?? {};
    const answers: Record<string, unknown> = {};
    for (const [name, q] of Object.entries(request.questions)) {
      if (q.type === 'choice') {
        const fallback = name.startsWith('budget_fine_') ? Object.keys(q.criteria)[0] : 'none';
        answers[name] = { type: 'choice', choice: overrides[name] ?? fallback, confidence: 0.9 };
      } else {
        answers[name] = { type: 'noul', noul: overrides[name] ?? 0 };
      }
    }
    return { model: 'typesafe/test-decision-1', answers };
  }
}

const FIRST_WISH = 'Нежный букет маме, средний, до 3 000 ₽';
const FIRST_ANSWERS = {
  size: 'M',
  mood: 'tender',
  occasion: 'mother',
  budget_kind: 'max',
  budget_range: 'b3000',
  budget_fine_b3000: 'f3000',
};

function setup(byText: Map<string, Record<string, unknown>>, failures: Set<string> = new Set()) {
  const db = openDb(':memory:');
  const seed = loadStockSeed();
  seedIfEmpty(db, seed.species, seed.lots);
  const rules = loadRules();
  const guard = new Guard(db, new MockYooKassaMcp(db));
  const client = new ScriptedClient(byText, failures);
  renderControl.calls.length = 0;
  const { bot } = createBot('123456789:AAHtest-token-value', {
    db,
    rules,
    guard,
    wishParser: new ModelWishParser(client),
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
  const calls: { method: string; payload: Record<string, any> }[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
  // Подставной транспорт: сеть заменена записью вызовов, сообщения никуда не уходят
  bot.api.config.use((async (_prev: unknown, method: string, payload: Record<string, any>) => {
    calls.push({ method, payload });
    return { ok: true, result: { message_id: calls.length, date: 0, chat: { id: 100, type: 'private' } } };
  }) as never);
  return { db, rules, bot: bot as Bot, calls, client, view: stockView(db) };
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

type Call = { method: string; payload: Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any

const photoIds = (calls: Call[]): number[] =>
  calls
    .filter((c) => c.method === 'sendPhoto')
    .map((c) => {
      const buttons = (c.payload.reply_markup.inline_keyboard as { callback_data?: string }[][]).flat();
      const take = buttons.find((b) => b.callback_data?.startsWith('take:'))!;
      return Number(take.callback_data!.slice('take:'.length));
    });

const messages = (calls: Call[]): string[] =>
  calls.filter((c) => c.method === 'sendMessage').map((c) => String(c.payload.text));

const proposalStatus = (db: DB, id: number) => (db.prepare('SELECT status FROM proposals WHERE id = ?').get(id) as { status: string }).status;
const orderCount = (db: DB) => (db.prepare('SELECT COUNT(*) AS n FROM orders').get() as { n: number }).n;
const lastWish = (db: DB): Wish => {
  const row = db.prepare('SELECT json FROM wishes ORDER BY id DESC LIMIT 1').get() as { json: string };
  return JSON.parse(row.json) as Wish;
};

function scenario() {
  const byText = new Map<string, Record<string, unknown>>([
    [FIRST_WISH, FIRST_ANSWERS],
    ['поменьше', { size: 'S' }],
    ['подешевле', { budget_direction: 'less' }],
    ['без роз', { species_set_rose: 'avoid' }],
    ['только розы', { species_set_rose: 'only' }],
  ]);
  return setup(byText);
}

const speciesOf = (s: ReturnType<typeof setup>, id: number) =>
  getProposal(s.db, id)!.proposal.lines.map((line) => s.view.lots.get(line.lotId)!.speciesId);

describe('уточнение фильтров в диалоге', () => {
  it('шаги накапливаются: размер, цена, запрет и «только», старые карточки выбрать нельзя', async () => {
    const s = scenario();
    await s.bot.handleUpdate(update(FIRST_WISH));
    const first = photoIds(s.calls);
    expect(first).toHaveLength(3);
    expect(renderControl.calls.map((c) => c.options.size)).toEqual(['M', 'M', 'M']);

    // «поменьше»: меняется только размер, настроение и бюджет прежние
    let mark = s.calls.length;
    await s.bot.handleUpdate(update('поменьше'));
    const smaller = photoIds(s.calls.slice(mark));
    expect(smaller).toHaveLength(3);
    expect(renderControl.calls.slice(-3).map((c) => c.options.size)).toEqual(['S', 'S', 'S']);
    expect(messages(s.calls.slice(mark)).some((t) => t.includes('Уточнил: размер S'))).toBe(true);
    for (const id of first) expect(proposalStatus(s.db, id)).toBe('superseded');
    for (const id of smaller) {
      expect(proposalStatus(s.db, id)).toBe('shown');
      // Карточки описывают именно обновлённые фильтры: размер S — 5–7 цветков
      const saved = getProposal(s.db, id)!.proposal;
      expect(saved.flowers).toBeGreaterThanOrEqual(5);
      expect(saved.flowers).toBeLessThanOrEqual(7);
    }
    expect(lastWish(s.db)).toMatchObject({ size: 'S', budgetMaxKop: 325000, exclude: [] });

    // «подешевле»: бюджет на шаг 500 ₽ ниже, размер и настроение прежние
    mark = s.calls.length;
    await s.bot.handleUpdate(update('подешевле'));
    const cheaper = photoIds(s.calls.slice(mark));
    expect(cheaper).toHaveLength(3);
    for (const id of smaller) expect(proposalStatus(s.db, id)).toBe('superseded');
    expect(lastWish(s.db)).toMatchObject({ size: 'S', budgetMaxKop: 275000, exclude: [] });

    // «без роз»: запрет добавляется, бюджет и размер остаются, роз в составе больше нет
    mark = s.calls.length;
    await s.bot.handleUpdate(update('без роз'));
    const withoutRoses = photoIds(s.calls.slice(mark));
    expect(withoutRoses).toHaveLength(3);
    for (const id of cheaper) expect(proposalStatus(s.db, id)).toBe('superseded');
    expect(lastWish(s.db)).toMatchObject({ size: 'S', budgetMaxKop: 275000, exclude: ['роза'] });
    for (const id of withoutRoses) expect(speciesOf(s, id)).not.toContain('rose');

    // Устаревшая кнопка из первой подборки: заказ не создаётся
    mark = s.calls.length;
    await s.bot.handleUpdate(callbackUpdate(`take:${first[0]}`));
    expect(messages(s.calls.slice(mark)).some((t) => t.includes('прежним условиям'))).toBe(true);
    expect(orderCount(s.db)).toBe(0);

    // «только розы»: под правилами мастерской такой монобукет не проходит — честный отказ
    mark = s.calls.length;
    await s.bot.handleUpdate(update('только розы'));
    expect(photoIds(s.calls.slice(mark))).toHaveLength(0);
    expect(messages(s.calls.slice(mark)).some((t) => t.includes('букет не собрать'))).toBe(true);
    const onlyRoses = lastWish(s.db);
    expect(onlyRoses).toMatchObject({ size: 'S', budgetMaxKop: 275000 });
    expect(onlyRoses.requiredSpeciesGroups).toEqual([['L03', 'L04']]);
    expect(onlyRoses.exclude).toEqual(expect.arrayContaining(['тюльпан', 'пион', 'эустома']));
    expect(onlyRoses.exclude).not.toContain('роза');
    // Прежние карточки тоже больше не выбираются: фильтры другие
    for (const id of withoutRoses) expect(proposalStatus(s.db, id)).toBe('superseded');
    mark = s.calls.length;
    await s.bot.handleUpdate(callbackUpdate(`take:${withoutRoses[0]}`));
    expect(messages(s.calls.slice(mark)).some((t) => t.includes('прежним условиям'))).toBe(true);
    expect(orderCount(s.db)).toBe(0);
  });

  it('уточнение видит только новое сообщение, а выбор из новых карточек создаёт один заказ', async () => {
    const s = scenario();
    await s.bot.handleUpdate(update(FIRST_WISH));
    const first = photoIds(s.calls);
    const mark = s.calls.length;
    await s.bot.handleUpdate(update('поменьше'));
    const smaller = photoIds(s.calls.slice(mark));
    // Модель получает текст уточнения, а не всю историю диалога
    expect(s.client.states).toEqual([FIRST_WISH, 'поменьше']);

    await s.bot.handleUpdate(callbackUpdate(`take:${smaller[0]}`));
    expect(orderCount(s.db)).toBe(1);
    const order = s.db.prepare('SELECT * FROM orders').get() as { proposal_id: number; status: string; price_kop: number };
    expect(order.proposal_id).toBe(smaller[0]);
    expect(order.status).toBe('awaiting_payment');
    expect(messages(s.calls).some((t) => t.includes('Заказ <b>'))).toBe(true);
    // Заказ по выбранной карточке один, устаревшая карточка и после заказа не даёт второй
    await s.bot.handleUpdate(callbackUpdate(`take:${first[0]}`));
    await s.bot.handleUpdate(callbackUpdate(`take:${smaller[0]}`));
    expect(orderCount(s.db)).toBe(1);
  });

  it('недоступная модель при уточнении: честное сообщение, прежние варианты остаются в силе', async () => {
    const byText = new Map<string, Record<string, unknown>>([
      [FIRST_WISH, FIRST_ANSWERS],
      ['подороже', { budget_direction: 'more' }],
    ]);
    const s = setup(byText, new Set(['подороже']));
    await s.bot.handleUpdate(update(FIRST_WISH));
    const first = photoIds(s.calls);
    const mark = s.calls.length;
    await s.bot.handleUpdate(update('подороже'));
    expect(messages(s.calls.slice(mark)).some((t) => t.includes('не могу разобрать уточнение'))).toBe(true);
    expect(photoIds(s.calls.slice(mark))).toHaveLength(0);
    // Прежние карточки живы: ошибка модели не отменяет уже показанные варианты
    for (const id of first) expect(proposalStatus(s.db, id)).toBe('shown');
    await s.bot.handleUpdate(callbackUpdate(`take:${first[0]}`));
    expect(orderCount(s.db)).toBe(1);
  });

  it('в сообщении нечего уточнять: бот говорит об этом и не пересобирает варианты', async () => {
    const byText = new Map<string, Record<string, unknown>>([
      [FIRST_WISH, FIRST_ANSWERS],
      ['спасибо, посмотрю', {}],
    ]);
    const s = setup(byText);
    await s.bot.handleUpdate(update(FIRST_WISH));
    const first = photoIds(s.calls);
    const mark = s.calls.length;
    await s.bot.handleUpdate(update('спасибо, посмотрю'));
    expect(messages(s.calls.slice(mark)).some((t) => t.includes('Не нашёл в сообщении, что уточнить'))).toBe(true);
    expect(photoIds(s.calls.slice(mark))).toHaveLength(0);
    for (const id of first) expect(proposalStatus(s.db, id)).toBe('shown');
    expect(s.db.prepare('SELECT COUNT(*) AS n FROM wishes').get()).toMatchObject({ n: 1 });
  });

  it('карточка без суммы в кнопке называет цену состава, а не прежнюю', async () => {
    const s = scenario();
    await s.bot.handleUpdate(update(FIRST_WISH));
    const mark = s.calls.length;
    await s.bot.handleUpdate(update('поменьше'));
    for (const call of s.calls.slice(mark).filter((c) => c.method === 'sendPhoto')) {
      const buttons = (call.payload.reply_markup.inline_keyboard as { text: string; callback_data: string }[][]).flat();
      const id = Number(buttons[0].callback_data.slice('take:'.length));
      expect(buttons[0].text).toContain(formatRub(getProposal(s.db, id)!.proposal.price.totalKop));
    }
  });
});
