import { describe, expect, it, vi } from 'vitest';
import type { Bot } from 'grammy';
import type { Update } from 'grammy/types';
import { createBot, setCommands } from '../src/bot/bot.js';
import { openDb, seedIfEmpty } from '../src/db/db.js';
import { loadRules, loadStockSeed } from '../src/data/load.js';
import { MockYooKassaMcp } from '../src/mcp/yookassa.js';
import { Guard } from '../src/guard/guard.js';
import { getLot } from '../src/db/stock.js';
import { getOrder } from '../src/orders/orders.js';
import { PaymentSync } from '../src/orders/sync.js';
import type { Wish } from '../src/domain/types.js';
import type { ParsedWish, WishParser } from '../src/parse/wish-parser.js';
import type { EngineQuery } from '../src/engine/compose.js';

const OWNER = 7;
const BUYER = 100;
const FLORIST = 300;
const FLORIST_CHAT = -500;
const OTHER_GROUP = -900;

const WISH: Wish = {
  text: 'Учительнице, нежно, до 3 000 ₽',
  occasion: 'учителю',
  palette: 'нежная',
  size: 'S',
  budgetMaxKop: 300000,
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

class FakeWishParser implements WishParser {
  async refine(): Promise<never> {
    throw new Error('не используется');
  }
  async parse(text: string): Promise<ParsedWish> {
    return {
      wish: { ...WISH, text },
      query: QUERY,
      recognized: [],
      decisionModel: 'тест',
      budget: { kind: 'max', budgetMaxKop: WISH.budgetMaxKop, fromRub: 3000 },
    };
  }
}

type Call = { method: string; payload: Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
type Chat = { id: number; type: 'private' | 'group' | 'supergroup'; title?: string };

const privateChat = (id: number): Chat => ({ id, type: 'private' });
const floristChat: Chat = { id: FLORIST_CHAT, type: 'supergroup', title: 'Флористы' };
const otherGroup: Chat = { id: OTHER_GROUP, type: 'group', title: 'Новая группа' };

let updateId = 0;
function message(chat: Chat, from: number, text: string, extra: Record<string, unknown> = {}): Update {
  const cmd = text.startsWith('/') ? text.split(/\s/)[0] : '';
  return {
    update_id: ++updateId,
    message: {
      message_id: updateId,
      date: Math.floor(Date.now() / 1000),
      chat: chat as never,
      from: { id: from, is_bot: false, first_name: `u${from}`, username: from === FLORIST ? 'flo' : undefined },
      text,
      ...(cmd ? { entities: [{ type: 'bot_command', offset: 0, length: cmd.length }] } : {}),
      ...extra,
    },
  } as Update;
}

function photo(chat: Chat, from: number, replyTo?: number): Update {
  return {
    update_id: ++updateId,
    message: {
      message_id: updateId,
      date: Math.floor(Date.now() / 1000),
      chat: chat as never,
      from: { id: from, is_bot: false, first_name: 'Флорист', username: 'flo' },
      photo: [
        { file_id: 'small', file_unique_id: 's', width: 90, height: 90 },
        { file_id: 'bouquet-photo', file_unique_id: 'b', width: 1280, height: 1280 },
      ],
      ...(replyTo ? { reply_to_message: { message_id: replyTo, date: 0, chat: chat as never } } : {}),
    },
  } as Update;
}

function callback(chat: Chat, from: number, data: string): Update {
  return {
    update_id: ++updateId,
    callback_query: {
      id: `cb${updateId}`,
      from: { id: from, is_bot: false, first_name: `u${from}`, username: from === FLORIST ? 'flo' : undefined },
      message: { message_id: 1, date: 0, chat: chat as never, text: '…' },
      chat_instance: 'ci',
      data,
    },
  } as Update;
}

function memberUpdate(chat: Chat, status: 'member' | 'left' | 'kicked'): Update {
  return {
    update_id: ++updateId,
    my_chat_member: {
      chat: chat as never,
      from: { id: OWNER, is_bot: false, first_name: 'Владелец' },
      date: 0,
      old_chat_member: { status: 'left', user: { id: 42, is_bot: true, first_name: 'bot' } },
      new_chat_member: { status, user: { id: 42, is_bot: true, first_name: 'bot' } } as never,
    },
  } as Update;
}

function setup(opts: { floristChatId?: number; cabinet?: boolean } = {}) {
  const db = openDb(':memory:');
  const seed = loadStockSeed();
  seedIfEmpty(db, seed.species, seed.lots);
  const rules = loadRules();
  const mcp = new MockYooKassaMcp(db);
  const guard = new Guard(db, mcp);
  const chats: { id: number; title: string; member: boolean }[] = [];
  const roles = { adminIds: [OWNER], floristChatId: 'floristChatId' in opts ? opts.floristChatId : FLORIST_CHAT };
  const { bot, events } = createBot('123456789:AAHtest-token-value', {
    db,
    rules,
    guard,
    wishParser: new FakeWishParser(),
    roles,
    previewBaseUrl: '',
    onChat: (chat, member) => chats.push({ id: chat.id, title: chat.title, member }),
    cabinetLink: opts.cabinet === false ? undefined : () => 'http://127.0.0.1:3001/login?key=секрет',
    shopName: () => '«Пион»',
  });
  bot.botInfo = { id: 42, is_bot: true, first_name: 'Test', username: 'test_bot', can_join_groups: true } as never;
  const calls: Call[] = [];
  bot.api.config.use((async (_prev: unknown, method: string, payload: Record<string, any>) => {
    calls.push({ method, payload });
    return { ok: true, result: { message_id: 1000 + calls.length, date: 0, chat: { id: payload.chat_id ?? 0, type: 'private' } } };
  }) as never);
  const sync = new PaymentSync(db, guard, events);
  const texts = (chatId: number) => calls.filter((c) => c.payload.chat_id === chatId && c.payload.text).map((c) => String(c.payload.text));
  const last = (chatId: number) => texts(chatId).at(-1) ?? '';
  const send = (u: Update) => (bot as Bot).handleUpdate(u);
  return { db, guard, mcp, sync, events, calls, chats, roles, bot: bot as Bot, texts, last, send };
}

type S = ReturnType<typeof setup>;

/** Покупатель пишет пожелание, берёт первый вариант и платит в имитации ЮKassa */
async function buyAndPay(s: S) {
  await s.send(message(privateChat(BUYER), BUYER, WISH.text));
  const card = s.calls.find((c) => c.method === 'sendPhoto')!;
  const take = (card.payload.reply_markup.inline_keyboard as { callback_data: string }[][]).flat().find((b) => b.callback_data.startsWith('take:'))!;
  await s.send(callback(privateChat(BUYER), BUYER, take.callback_data));
  const payMsg = s.calls.filter((c) => c.payload.chat_id === BUYER && c.payload.reply_markup).at(-1)!;
  const mock = (payMsg.payload.reply_markup.inline_keyboard as { callback_data?: string }[][]).flat().find((b) => b.callback_data?.startsWith('mockpay:'))!;
  const orderId = Number(mock.callback_data!.split(':')[1]);
  await s.send(callback(privateChat(BUYER), BUYER, mock.callback_data!));
  await s.sync.tick();
  return orderId;
}

describe('приветствие и роли', () => {
  it('покупатель видит название мастерской и пишет пожелание сам — без кнопок-примеров и команд владельца', async () => {
    const s = setup();
    await s.send(message(privateChat(BUYER), BUYER, '/start'));
    const hello = s.calls.at(-1)!;
    expect(hello.payload.text).toMatch(/^Здравствуйте! Это «Пион»\./);
    expect(hello.payload.text).toMatch(/Напишите своими словами/);
    expect(hello.payload.text).not.toMatch(/\/admin/);
    expect(hello.payload.reply_markup).toBeUndefined();
  });

  it('/start сбрасывает прежние фильтры: следующий текст — новое пожелание, а не уточнение', async () => {
    const s = setup();
    await s.send(message(privateChat(BUYER), BUYER, 'маме нежное без роз'));
    await s.send(message(privateChat(BUYER), BUYER, '/start'));
    const before = s.calls.length;
    await s.send(message(privateChat(BUYER), BUYER, 'свидание, хочу поразить'));
    const texts = s.calls.slice(before).map((c) => String(c.payload.text ?? c.payload.caption ?? ''));
    expect(texts.some((t) => /уточнение/.test(t))).toBe(false);
    expect(texts.some((t) => /^Понял:/.test(t))).toBe(true);
  });

  it('владелец видит подсказку про кабинет', async () => {
    const s = setup();
    await s.send(message(privateChat(OWNER), OWNER, '/start'));
    expect(s.last(OWNER)).toMatch(/Вы владелец: \/admin/);
  });

  it('в чате флористов /start объясняет команды мастерской', async () => {
    const s = setup();
    await s.send(message(floristChat, FLORIST, '/start@test_bot'));
    expect(s.last(FLORIST_CHAT)).toMatch(/задания по оплаченным заказам/);
  });

  it('/help и /id подсказывают покупателю и группе', async () => {
    const s = setup();
    await s.send(message(privateChat(BUYER), BUYER, '/help'));
    expect(s.last(BUYER)).toMatch(/Напишите пожелание/);
    await s.send(message(privateChat(BUYER), BUYER, '/id'));
    expect(s.last(BUYER)).toMatch(`Ваш Telegram id: ${BUYER}`);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await s.send(message(otherGroup, OWNER, '/id'));
    expect(s.last(OTHER_GROUP)).toMatch(`Id этого чата: ${OTHER_GROUP}`);
  });
});

describe('группа флористов появляется в кабинете', () => {
  it('добавление бота в группу записывает её, удаление — снимает', async () => {
    const s = setup();
    await s.send(memberUpdate(otherGroup, 'member'));
    await s.send(memberUpdate(otherGroup, 'kicked'));
    expect(s.chats).toEqual([
      { id: OTHER_GROUP, title: 'Новая группа', member: true },
      { id: OTHER_GROUP, title: 'Новая группа', member: false },
    ]);
  });

  it('/start@бот в неподключённой группе: группа записана, бот объясняет, где её выбрать', async () => {
    const s = setup();
    await s.send(message(otherGroup, OWNER, '/start@test_bot'));
    expect(s.chats).toEqual([{ id: OTHER_GROUP, title: 'Новая группа', member: true }]);
    expect(s.last(OTHER_GROUP)).toMatch(/Вижу группу «Новая группа».*«Подключение» → «Чат флористов»/s);
  });

  it('личные чаты в список групп не попадают', async () => {
    const s = setup();
    await s.send(message(privateChat(BUYER), BUYER, '/start'));
    expect(s.chats).toEqual([]);
  });
});

describe('/admin — ссылка на кабинет', () => {
  it('владельцу в личке приходит ссылка без превью', async () => {
    const s = setup();
    await s.send(message(privateChat(OWNER), OWNER, '/admin'));
    const msg = s.calls.at(-1)!;
    expect(msg.payload.text).toMatch(/Кабинет мастерской: http:\/\/127\.0\.0\.1:3001\/login\?key=/);
    expect(msg.payload.link_preview_options).toEqual({ is_disabled: true });
  });

  it('покупателю и в группе ссылку не даёт', async () => {
    const s = setup();
    await s.send(message(privateChat(BUYER), BUYER, '/admin'));
    expect(s.last(BUYER)).toBe('Эта команда для владельца, в личном чате.');
    await s.send(message(otherGroup, OWNER, '/admin'));
    expect(s.last(OTHER_GROUP)).toBe('Эта команда для владельца, в личном чате.');
    expect(s.calls.some((c) => String(c.payload.text).includes('key='))).toBe(false);
  });

  it('если кабинет не запущен, честно говорит об этом', async () => {
    const s = setup({ cabinet: false });
    await s.send(message(privateChat(OWNER), OWNER, '/admin'));
    expect(s.last(OWNER)).toBe('Кабинет не запущен.');
  });
});

describe('заказ от оплаты до «Нравится»', () => {
  it('оплата: покупателю «Оплачено», флористам задание с кнопкой «Взял», владельцу уведомление, чек', async () => {
    const s = setup();
    const orderId = await buyAndPay(s);
    const order = getOrder(s.db, orderId)!;
    expect(order.status).toBe('paid');
    expect(s.last(BUYER)).toMatch(`Оплачено ✓ Заказ ${order.code}`);
    const task = s.calls.find((c) => c.payload.chat_id === FLORIST_CHAT && String(c.payload.text).includes('Заказ'))!;
    expect(task.payload.text).toMatch(`🧺 <b>Заказ ${order.code}</b>`);
    expect(task.payload.text).toMatch(/ · как можно скорее\n/);
    expect(task.payload.text).not.toMatch(/к как можно/);
    expect(task.payload.reply_markup.inline_keyboard[0][0]).toMatchObject({ text: 'Взял', callback_data: `took:${orderId}` });
    expect(s.last(OWNER)).toMatch(`💐 Оплачен заказ ${order.code}`);
    const receipt = s.db.prepare("SELECT tool FROM mcp_log WHERE tool LIKE 'receipt%'").all();
    expect(receipt).toHaveLength(1);
    const row = s.db.prepare('SELECT chat_id, message_id, status FROM florist_tasks WHERE order_id = ?').get(orderId) as { chat_id: number; status: string };
    expect(row).toMatchObject({ chat_id: FLORIST_CHAT, status: 'new' });
  });

  it('«Взял» → «собирает», фото ответом на задание уходит покупателю, «Поправить» и «Нравится»', async () => {
    const s = setup();
    const orderId = await buyAndPay(s);
    const code = getOrder(s.db, orderId)!.code;
    const taskMsgId = (s.db.prepare('SELECT message_id FROM florist_tasks WHERE order_id = ?').get(orderId) as { message_id: number }).message_id;

    await s.send(callback(floristChat, FLORIST, `took:${orderId}`));
    expect(getOrder(s.db, orderId)!.status).toBe('assembling');
    const edit = s.calls.find((c) => c.method === 'editMessageReplyMarkup')!;
    expect(edit.payload.reply_markup.inline_keyboard[0][0].text).toBe('Собирает @flo');
    expect(s.last(BUYER)).toBe(`Флорист начал собирать заказ ${code}.`);

    await s.send(photo(floristChat, FLORIST));
    expect(s.last(FLORIST_CHAT)).toMatch(/Ответьте фото прямо на сообщение с заданием/);

    await s.send(photo(floristChat, FLORIST, taskMsgId));
    const toBuyer = s.calls.filter((c) => c.method === 'sendPhoto' && c.payload.chat_id === BUYER).at(-1)!;
    expect(toBuyer.payload.photo).toBe('bouquet-photo');
    expect(toBuyer.payload.caption).toBe(`Ваш букет по заказу ${code} готов. Нравится?`);
    const buttons = (toBuyer.payload.reply_markup.inline_keyboard as { text: string; callback_data: string }[][]).flat();
    expect(buttons.map((b) => b.text)).toEqual(['Нравится', 'Поправить']);
    expect(getOrder(s.db, orderId)!.status).toBe('photo_sent');
    expect(s.last(FLORIST_CHAT)).toBe(`Фото отправил покупателю (${code}).`);

    await s.send(callback(privateChat(BUYER), BUYER, `fix:${orderId}`));
    expect(getOrder(s.db, orderId)!.status).toBe('assembling');
    expect(s.last(FLORIST_CHAT)).toMatch(`Покупатель просит поправить букет ${code}`);

    // Чужой человек не может принять букет за покупателя
    await s.send(callback(privateChat(555), 555, `like:${orderId}`));
    expect(getOrder(s.db, orderId)!.status).toBe('assembling');

    await s.send(photo(floristChat, FLORIST, taskMsgId));
    await s.send(callback(privateChat(BUYER), BUYER, `like:${orderId}`));
    expect(getOrder(s.db, orderId)!.status).toBe('ready');
    expect(s.last(BUYER)).toBe('Спасибо! Букет ждёт вас.');
    expect(s.last(FLORIST_CHAT)).toBe(`Покупателю нравится букет ${code} ✓`);
  });

  it('фото и «Взял» не из чата флористов игнорируются', async () => {
    const s = setup();
    const orderId = await buyAndPay(s);
    const before = s.calls.length;
    await s.send(callback(privateChat(BUYER), BUYER, `took:${orderId}`));
    await s.send(photo(privateChat(BUYER), BUYER, 1));
    expect(s.calls.slice(before).filter((c) => c.method !== 'answerCallbackQuery')).toEqual([]);
    expect(getOrder(s.db, orderId)!.status).toBe('paid');
  });

  it('без чата флористов оплата всё равно доходит до покупателя и владельца', async () => {
    const s = setup({ floristChatId: undefined });
    const orderId = await buyAndPay(s);
    expect(getOrder(s.db, orderId)!.status).toBe('paid');
    expect(s.db.prepare('SELECT COUNT(*) AS n FROM florist_tasks').get()).toEqual({ n: 0 });
    expect(s.last(OWNER)).toMatch(/Оплачен заказ/);
  });
});

describe('флорист не может собрать — возврат через MCP после ✓ владельца', () => {
  const ownerRefundButton = (s: S) =>
    (s.calls.filter((c) => c.payload.chat_id === OWNER && c.payload.reply_markup).at(-1)!.payload.reply_markup.inline_keyboard as { text: string; callback_data: string }[][]).flat()[0];

  it('«Не могу собрать» → покупателю обещание, владельцу кнопка, по кнопке create_refund и деньги возвращены', async () => {
    const s = setup();
    const orderId = await buyAndPay(s);
    const o = getOrder(s.db, orderId)!;
    const task = s.calls.find((c) => c.payload.chat_id === FLORIST_CHAT && String(c.payload.text).includes('Заказ'))!;
    expect((task.payload.reply_markup.inline_keyboard as { callback_data: string }[][]).flat().map((b) => b.callback_data)).toEqual([`took:${orderId}`, `decline:${orderId}`]);

    await s.send(callback(floristChat, FLORIST, `took:${orderId}`));
    const edit = s.calls.filter((c) => c.method === 'editMessageReplyMarkup').at(-1)!;
    expect((edit.payload.reply_markup.inline_keyboard as { callback_data: string }[][]).flat().map((b) => b.callback_data)).toContain(`decline:${orderId}`);

    await s.send(callback(floristChat, FLORIST, `decline:${orderId}`));
    expect(getOrder(s.db, orderId)!.status).toBe('refund_wait');
    expect(s.last(BUYER)).toMatch(`флорист не может собрать заказ ${o.code}. Мастерская вернёт`);
    expect(s.last(OWNER)).toMatch(`⚠️ Нужен возврат по заказу ${o.code}: флорист @flo не может собрать заказ`);
    const btn = ownerRefundButton(s);
    expect(btn).toMatchObject({ callback_data: `refund:${orderId}` });
    expect(btn.text).toMatch(/^Вернуть /);

    // Покупатель и флорист кнопку возврата нажать не могут
    await s.send(callback(privateChat(BUYER), BUYER, `refund:${orderId}`));
    await s.send(callback(floristChat, FLORIST, `refund:${orderId}`));
    expect(getOrder(s.db, orderId)!.status).toBe('refund_wait');

    await s.send(callback(privateChat(OWNER), OWNER, `refund:${orderId}`));
    expect(getOrder(s.db, orderId)!.status).toBe('refunded');
    const log = s.db.prepare("SELECT args, actor FROM mcp_log WHERE tool = 'create_refund (имитация)'").all() as { args: string; actor: string }[];
    expect(log).toHaveLength(1);
    expect(JSON.parse(log[0].args)).toMatchObject({ payment_id: o.payment_id, amount: { value: (o.price_kop / 100).toFixed(2), currency: 'RUB' } });
    expect(log[0].actor).toBe(`tg:${OWNER}`);
    expect(s.last(OWNER)).toMatch(`Возврат по ${o.code} создан через MCP ЮKassa`);
    expect(s.last(BUYER)).toMatch(`Деньги по заказу ${o.code} возвращены`);
    expect(s.last(FLORIST_CHAT)).toBe(`Возврат по заказу ${o.code} оформлен.`);

    // Повторное нажатие не создаёт второй возврат
    await s.send(callback(privateChat(OWNER), OWNER, `refund:${orderId}`));
    expect(s.db.prepare("SELECT COUNT(*) AS n FROM mcp_log WHERE tool = 'create_refund (имитация)'").get()).toEqual({ n: 1 });
    expect(s.last(OWNER)).toMatch('уже возвращены');
  });

  it('отказ возможен только по оплаченному заказу и только флористом', async () => {
    const s = setup();
    const orderId = await buyAndPay(s);
    await s.send(callback(privateChat(BUYER), BUYER, `decline:${orderId}`));
    expect(getOrder(s.db, orderId)!.status).toBe('paid');
    await s.send(callback(floristChat, FLORIST, `decline:${orderId}`));
    await s.send(callback(floristChat, FLORIST, `decline:${orderId}`));
    expect(s.texts(OWNER).filter((t) => t.startsWith('⚠️ Нужен возврат'))).toHaveLength(1);
  });

  it('Guard: возврат только из статуса «нужен возврат»; при ошибке ЮKassa заказ снова ждёт возврата', async () => {
    const s = setup();
    const orderId = await buyAndPay(s);
    await expect(s.guard.refundOrder(orderId, 'тест', 'test')).rejects.toThrow('Заказ не ждёт возврата.');
    s.db.prepare("UPDATE orders SET status = 'refund_wait' WHERE id = ?").run(orderId);
    const spy = vi.spyOn(s.mcp, 'call').mockRejectedValueOnce(new Error('сеть'));
    await expect(s.guard.refundOrder(orderId, 'тест', 'test')).rejects.toThrow('сеть');
    expect(getOrder(s.db, orderId)!.status).toBe('refund_wait');
    spy.mockRestore();
    const r = await s.guard.refundOrder(orderId, 'тест', 'test');
    expect(r.status).toBe('succeeded');
    expect(getOrder(s.db, orderId)!.status).toBe('refunded');
  });
});

describe('события опроса оплат', () => {
  it('истёкший резерв, отмена и поздняя оплата без стеблей', async () => {
    const s = setup();
    await s.send(message(privateChat(BUYER), BUYER, WISH.text));
    const card = s.calls.find((c) => c.method === 'sendPhoto')!;
    const take = (card.payload.reply_markup.inline_keyboard as { callback_data: string }[][]).flat().find((b) => b.callback_data.startsWith('take:'))!;
    await s.send(callback(privateChat(BUYER), BUYER, take.callback_data));
    const order = s.db.prepare('SELECT * FROM orders ORDER BY id DESC LIMIT 1').get() as never as Parameters<typeof s.events.paid>[0];

    await s.events.expired(order);
    expect(s.last(BUYER)).toMatch(`Резерв по заказу ${order.code} истёк`);
    await s.events.canceled(order);
    expect(s.last(BUYER)).toMatch(`Платёж по заказу ${order.code} отменён`);
    await s.events.lateNoStock(order);
    expect(s.last(BUYER)).toMatch(/Мастерская вернёт деньги или предложит замену/);
    expect(s.last(OWNER)).toMatch(`⚠️ Нужен возврат по заказу ${order.code}: оплата пришла после резерва, стеблей нет`);
  });
});

describe('команды мастерской', () => {
  it('/sold в чате флористов списывает стебли, покупателю недоступна', async () => {
    const s = setup();
    const before = getLot(s.db, 'L09')!.qty;
    await s.send(message(floristChat, FLORIST, '/sold l09 2'));
    expect(getLot(s.db, 'L09')!.qty).toBe(before - 2);
    expect(s.last(FLORIST_CHAT)).toBe(`L09: списал 2, осталось ${before - 2}.`);
    await s.send(message(floristChat, FLORIST, '/sold'));
    expect(s.last(FLORIST_CHAT)).toBe('Формат: /sold L09 2');
    await s.send(message(floristChat, FLORIST, '/sold L09 0'));
    expect(s.last(FLORIST_CHAT)).toBe('Формат: /sold L09 2');
    await s.send(message(floristChat, FLORIST, '/sold L99 1'));
    expect(getLot(s.db, 'L09')!.qty).toBe(before - 2);
    await s.send(message(privateChat(BUYER), BUYER, '/sold L09 1'));
    expect(s.last(BUYER)).toBe('Эта команда для мастерской.');
  });

  it('/stock: флористам — кнопки «−1», владельцу — без кнопок, покупателю — отказ', async () => {
    const s = setup();
    await s.send(message(floristChat, FLORIST, '/stock'));
    const florist = s.calls.at(-1)!;
    expect(florist.payload.text).toMatch(/^Остатки:\n/);
    const soldBtn = (florist.payload.reply_markup.inline_keyboard as { callback_data: string }[][]).flat()[0];
    expect(soldBtn.callback_data).toMatch(/^sold:L\d+$/);
    const lotId = soldBtn.callback_data.split(':')[1];
    const before = getLot(s.db, lotId)!.qty;
    await s.send(callback(floristChat, FLORIST, soldBtn.callback_data));
    expect(getLot(s.db, lotId)!.qty).toBe(before - 1);

    await s.send(message(privateChat(OWNER), OWNER, '/stock'));
    expect(s.calls.at(-1)!.payload.reply_markup).toBeUndefined();
    await s.send(message(privateChat(BUYER), BUYER, '/stock'));
    expect(s.last(BUYER)).toBe('Эта команда для мастерской.');
  });

  it('/orders, /log и /rules — только владельцу', async () => {
    const s = setup();
    await s.send(message(privateChat(OWNER), OWNER, '/orders'));
    expect(s.last(OWNER)).toBe('За сутки заказов нет.');
    await s.send(message(privateChat(OWNER), OWNER, '/log'));
    expect(s.last(OWNER)).toBe('Журнал пуст.');
    await buyAndPay(s);
    await s.send(message(privateChat(OWNER), OWNER, '/orders'));
    expect(s.last(OWNER)).toMatch(/^Заказы за сутки:\nZ-\d+ · .* · paid/);
    await s.send(message(privateChat(OWNER), OWNER, '/log'));
    expect(s.last(OWNER)).toMatch(/✅ .*<b>create_payment \(имитация\)<\/b> · tg:100/);
    await s.send(message(privateChat(OWNER), OWNER, '/rules'));
    expect(s.last(OWNER)).toMatch(/^Наценка ×/);
    for (const cmd of ['/orders', '/log', '/rules']) {
      await s.send(message(privateChat(BUYER), BUYER, cmd));
      expect(s.last(BUYER)).toBe('Эта команда для владельца.');
    }
  });

  it('меню команд: общее, владельцу и чату флористов', async () => {
    const s = setup();
    await setCommands(s.bot, s.roles);
    const menus = s.calls.filter((c) => c.method === 'setMyCommands');
    const names = (i: number) => (menus[i].payload.commands as { command: string }[]).map((c) => c.command);
    expect(menus).toHaveLength(3);
    expect(names(0)).toEqual(['start', 'help']);
    expect(menus[1].payload.scope).toEqual({ type: 'chat', chat_id: OWNER });
    expect(names(1)).toEqual(['start', 'admin', 'stock', 'orders', 'log', 'rules']);
    expect(menus[2].payload.scope).toEqual({ type: 'chat', chat_id: FLORIST_CHAT });
    expect(names(2)).toEqual(['stock', 'sold']);
  });
});
