import { Bot, InlineKeyboard, InputFile, type Context } from 'grammy';
import type { DB } from '../db/db.js';
import type { PricedProposal, Rules, Wish } from '../domain/types.js';
import { formatRub } from '../domain/types.js';
import { findSubstitutes } from '../composer/composer.js';
import { composeFromStock, type ComposeFromStockResult, type EngineQuery } from '../engine/compose.js';
import { renderBouquetPng, type RenderOptions } from '../engine/render.js';
import { WishParseError, type WishParser } from '../parse/wish-parser.js';
import type { ActiveFilters } from '../parse/refine.js';
import type { ResolvedBudget } from '../parse/questions.js';
import { adjustLot, getLots, getSpecies, reservedMap, stockView } from '../db/stock.js';
import { Guard, GuardError } from '../guard/guard.js';
import { McpToolError } from '../mcp/yookassa.js';
import {
  getOrder,
  getProposal,
  getWish,
  listOrders,
  reserveAndCreateOrder,
  saveProposal,
  saveWish,
  setOrderStatus,
  setProposalStatus,
  supersedeProposals,
  type OrderRow,
} from '../orders/orders.js';
import type { SyncEvents } from '../orders/sync.js';
import { sendReceiptStub } from '../receipts/receipts.js';
import { isOwner, roleOf, type RoleConfig } from '../auth/roles.js';
import { ageDays, type StockView } from '../pricing/stock-view.js';
import { card, esc, floristTask, lineText, wishSummary } from './format.js';
import { importCsv, type ImportPlan } from './import.js';

export interface AppDeps {
  db: DB;
  rules: Rules;
  guard: Guard;
  /** Разбор пожелания моделью принятия решений; в тестах — тестовый двойник. */
  wishParser: WishParser;
  roles: RoleConfig;
  previewBaseUrl: string;
  /** Бот увидел группу или его убрали из неё: кабинет показывает список групп */
  onChat?: (chat: { id: number; title: string; type: string }, member: boolean) => void;
  /** Ссылка входа в кабинет мастерской для команды /admin */
  cabinetLink?: () => string;
  /** Название мастерской для приветствия покупателя */
  shopName?: () => string;
  /** Адрес Bot API; в тестах — локальный двойник Telegram */
  apiRoot?: string;
}

const HTML = { parse_mode: 'HTML' as const, link_preview_options: { is_disabled: true } };
const EXAMPLES = [
  { label: '🎓 Учительнице · нежно · 3 000 ₽', text: 'Учительнице к 8:30 завтра, что-то нежное, до 3 000 ₽, без лилий' },
  { label: '🎂 Маме · ярко · 4 500 ₽', text: 'Маме на день рождения, ярко, до 4 500 ₽' },
  { label: '💌 Свидание · романтично · 3 500 ₽', text: 'На свидание сегодня вечером, романтично, до 3 500 ₽' },
];

/** Активный диалог подбора: с какими фильтрами живёт текущая подборка и чьи карточки на экране. */
interface Dialogue {
  wishId: number;
  filters: ActiveFilters;
}

export function createBot(token: string, deps: AppDeps): { bot: Bot; events: SyncEvents } {
  const { db, rules, guard, wishParser, roles } = deps;
  const bot = new Bot(token, deps.apiRoot ? { client: { apiRoot: deps.apiRoot } } : undefined);
  const pendingImports = new Map<number, ImportPlan>();
  const busy = new Set<number>();
  // Состояние диалога живёт в памяти: после перезапуска текст покупателя разбирается заново
  const dialogues = new Map<number, Dialogue>();

  const actor = (ctx: Context) => `tg:${ctx.from?.id ?? '?'}`;

  // Запоминаем группы до всех обработчиков: из них владелец выбирает чат флористов в кабинете
  bot.use(async (ctx, next) => {
    const chat = ctx.chat;
    if (deps.onChat && chat && (chat.type === 'group' || chat.type === 'supergroup')) {
      const status = ctx.myChatMember?.new_chat_member.status;
      const member = status ? !['left', 'kicked'].includes(status) : true;
      deps.onChat({ id: chat.id, title: chat.title, type: chat.type }, member);
    }
    await next();
  });

  // Карточка уходит фотографией: PNG рисует сервер ровно по строкам предложения
  async function sendProposals(ctx: Context, wishId: number, proposals: PricedProposal[], view: StockView, scene: RenderOptions) {
    let sent = 0;
    for (const [i, p] of proposals.entries()) {
      const pid = saveProposal(db, wishId, p);
      let png: Buffer;
      try {
        png = renderBouquetPng(p.lines, view, rules, scene).png;
      } catch (e) {
        // Без картинки карточку не показываем: обещали фото именно этого состава
        console.error(`[render] proposal ${pid}:`, (e as Error).message);
        continue;
      }
      const kb = new InlineKeyboard().text(`Беру — ${formatRub(p.price.totalKop)}`, `take:${pid}`);
      await ctx.replyWithPhoto(new InputFile(png, `bouquet-${pid}.png`), {
        caption: card(p, view, i + 1),
        ...HTML,
        reply_markup: kb,
      });
      sent += 1;
    }
    return sent;
  }

  /** Показывает подборку и честный отказ одинаково для первого разбора и для уточнения. */
  async function presentProposals(
    ctx: Context,
    args: {
      wishId: number;
      wish: Wish;
      query: EngineQuery;
      budget: ResolvedBudget;
      view: StockView;
      res: ComposeFromStockResult;
      /** Что предложить, если состав нашёлся, а картинку построить не удалось */
      retryHint: string;
    },
  ) {
    const { wishId, wish, query, budget, view, res, retryHint } = args;
    if (!res.proposals.length) {
      // Явно названный ноль или сумма ниже минимальной цены — честный отказ, а не «нет остатков»
      if (wish.budgetMaxKop < rules.pricing.minPrice) {
        return ctx.reply(
          `Понял: ${esc(wishSummary(wish, budget))}.\nС таким бюджетом букет не собрать: минимальная цена букета — ${formatRub(rules.pricing.minPrice)}. Назовите бюджет от ${formatRub(rules.pricing.minPrice)} — соберу из остатков.`,
          HTML,
        );
      }
      return ctx.reply(
        `Понял: ${esc(wishSummary(wish, budget))}.\nИз сегодняшних остатков под это пожелание букет не собрать. Попробуйте поднять бюджет или выбрать другую палитру.`,
        HTML,
      );
    }
    const lead = res.proposals.length === 1 ? 'Вот такой букет можем вам собрать:' : 'Вот такие букеты можем вам собрать:';
    await ctx.reply(`${esc(wishSummary(wish, budget))}\n${lead}`, HTML);
    const sent = await sendProposals(ctx, wishId, res.proposals, view, { size: wish.size, density: query.density, shape: query.shape });
    if (!sent) {
      return ctx.reply(`Состав нашёлся, но картинку сейчас не построить. ${retryHint}`);
    }
  }

  async function handleWish(ctx: Context, text: string) {
    const chatId = ctx.chat!.id;
    if (busy.has(chatId)) return ctx.reply('Ещё собираю прошлый запрос, секунду.');
    busy.add(chatId);
    try {
      await ctx.replyWithChatAction('typing');
      const parseView = stockView(db);
      let parsed;
      try {
        parsed = await wishParser.parse(text, parseView, rules, parseView.now);
      } catch (e) {
        // Модель не ответила или ответила не по схеме: честно говорим об этом, эвристики нет
        const reason = e instanceof WishParseError ? `${e.code}: ${e.message}` : (e as Error).message;
        console.error(`[parse] ${reason}`);
        return ctx.reply(
          'Сейчас не могу разобрать запрос: модель принятия решений недоступна или ответила не по схеме. ' +
            'Попробуйте ещё раз через минуту — или напишите в мастерскую, мы соберём вручную.',
        );
      }
      const { wish, query } = parsed;
      const wait = await ctx.reply(`Понял: ${esc(wishSummary(wish, parsed.budget))}.\nСобираю из того, что есть сейчас…`, HTML);
      const view = stockView(db);
      const res = composeFromStock(wish, query, view, rules);
      const wishId = saveWish(db, chatId, ctx.from!.id, {
        ...wish,
        includeColors: query.includeColors,
        requiredSpeciesGroups: query.requiredSpeciesGroups,
      });
      // С этой минуты текст покупателя уточняет именно эти фильтры
      dialogues.set(chatId, { wishId, filters: { wish, query, budget: parsed.budget } });
      await ctx.api.deleteMessage(chatId, wait.message_id).catch(() => undefined);
      return presentProposals(ctx, {
        wishId,
        wish,
        query,
        budget: parsed.budget,
        view,
        res,
        retryHint: 'Напишите пожелание ещё раз через минуту.',
      });
    } finally {
      busy.delete(chatId);
    }
  }

  /**
   * Текст в активном диалоге — уточнение текущих фильтров, а не новый разбор с нуля:
   * меняются только названные поля, прежние ограничения остаются. Старые карточки
   * после пересбора выбрать нельзя: их состав не соответствует обновлённым фильтрам.
   */
  async function handleRefinement(ctx: Context, dialogue: Dialogue, text: string) {
    const chatId = ctx.chat!.id;
    if (busy.has(chatId)) return ctx.reply('Ещё собираю прошлый запрос, секунду.');
    busy.add(chatId);
    try {
      await ctx.replyWithChatAction('typing');
      const parseView = stockView(db);
      let refined;
      try {
        refined = await wishParser.refine(text, dialogue.filters, parseView, rules);
      } catch (e) {
        // Модель не ответила или ответила не по схеме: старые варианты остаются в силе
        const reason = e instanceof WishParseError ? `${e.code}: ${e.message}` : (e as Error).message;
        console.error(`[refine] ${reason}`);
        return ctx.reply(
          'Сейчас не могу разобрать уточнение: модель принятия решений недоступна или ответила не по схеме. ' +
            'Прежние варианты остаются в силе — пришлите уточнение ещё раз через минуту.',
        );
      }
      if (!refined.recognized.length) {
        return ctx.reply(
          'Не нашёл в сообщении, что уточнить. Напишите, что поменять: «подешевле», «побольше», «без роз» — и я пересоберу варианты.',
        );
      }
      const wait = await ctx.reply(`Уточнил: ${esc(refined.recognized.join(', '))}.\nСобираю заново…`, HTML);
      const view = stockView(db);
      const res = composeFromStock(refined.wish, refined.query, view, rules);
      const wishId = saveWish(db, chatId, ctx.from!.id, {
        ...refined.wish,
        includeColors: refined.query.includeColors,
        requiredSpeciesGroups: refined.query.requiredSpeciesGroups,
      });
      supersedeProposals(db, dialogue.wishId);
      dialogues.set(chatId, { wishId, filters: { wish: refined.wish, query: refined.query, budget: refined.budget } });
      await ctx.api.deleteMessage(chatId, wait.message_id).catch(() => undefined);
      return presentProposals(ctx, {
        wishId,
        wish: refined.wish,
        query: refined.query,
        budget: refined.budget,
        view,
        res,
        retryHint: 'Пришлите уточнение ещё раз через минуту.',
      });
    } finally {
      busy.delete(chatId);
    }
  }

  async function startPayment(ctx: Context, order: OrderRow) {
    try {
      const pay = await guard.createPaymentForOrder(order.id, actor(ctx));
      const kb = new InlineKeyboard().url(`Оплатить ${formatRub(order.price_kop)}`, pay.url);
      if (guard.mode === 'mock') kb.row().text('Оплатить (тестовая имитация)', `mockpay:${order.id}`);
      const until = new Date(order.reserve_until).toLocaleTimeString('ru-RU', { timeZone: 'Europe/Moscow', hour: '2-digit', minute: '2-digit' });
      await ctx.reply(
        `Заказ <b>${order.code}</b> на ${formatRub(order.price_kop)}.\nДержу цветы до ${until}. После оплаты флорист начнёт собирать и пришлёт фото.`,
        { ...HTML, reply_markup: kb },
      );
    } catch (e) {
      const msg = e instanceof GuardError || e instanceof McpToolError ? e.message : 'не удалось создать платёж';
      await ctx.reply(`Платёж не создан: ${esc(msg)}. Цветы пока держу, попробуйте ещё раз.`, {
        ...HTML,
        reply_markup: new InlineKeyboard().text('Попробовать ещё раз', `pay:${order.id}`),
      });
    }
  }

  async function take(ctx: Context, proposalId: number) {
    const found = getProposal(db, proposalId);
    if (!found) return ctx.reply('Этот вариант уже не найти, соберу заново — напишите пожелание.');
    if (found.status === 'superseded') {
      // Кнопка из прежней подборки: фильтры уже уточнены, состав ей больше не соответствует
      return ctx.reply('Эта карточка собрана по прежним условиям — вы уже их уточнили. Выберите вариант из новых карточек или пришлите уточнение ещё раз.');
    }
    const res = reserveAndCreateOrder(db, rules, {
      chatId: ctx.chat!.id,
      userId: ctx.from!.id,
      userName: ctx.from?.username ?? ctx.from?.first_name,
      proposalId,
      proposal: found.proposal,
    });
    if (res.ok) {
      // Заказ создан: следующий текст — уже новое пожелание, а не уточнение выбранного
      dialogues.delete(ctx.chat!.id);
      return startPayment(ctx, res.order);
    }

    setProposalStatus(db, proposalId, 'stale');
    const wish = getWish(db, found.wishId)!;
    const view = stockView(db);
    const short = res.shortages[0];
    const subs = findSubstitutes(found.proposal, short.lotId, wish, view, rules);
    const lost = lineText(short.lotId, short.need, view);
    if (!subs.options.length) {
      return ctx.reply(`${esc(lost)}: стеблей уже нет, и замены той же роли в рамках бюджета не нашлось. Напишите пожелание ещё раз — соберу из того, что осталось.`, HTML);
    }
    const kb = new InlineKeyboard();
    for (const o of subs.options) {
      const pid = saveProposal(db, found.wishId, o.proposal, proposalId);
      setProposalStatus(db, pid, 'offered');
      kb.text(`Согласен — ${formatRub(o.proposal.price.totalKop)}`, `take:${pid}`).row();
    }
    kb.text('Собрать заново', `again:${found.wishId}`);
    const lines = subs.options.map((o, i) => `${i + 1}. ${esc(o.note)}`).join('\n');
    const rej = subs.rejected.length ? `\n<i>Не подошло: ${esc(subs.rejected[0])}</i>` : '';
    await ctx.reply(
      `Пока вы выбирали, ${esc(lost.toLowerCase())} купили в магазине (свободно ${short.free}).\nМогу заменить на цветок той же роли:\n${lines}${rej}\n\nСогласны?`,
      { ...HTML, reply_markup: kb },
    );
  }

  bot.command('start', async (ctx) => {
    const role = roleOf(ctx, roles);
    if (role === 'florist') return ctx.reply('Я буду присылать сюда задания по оплаченным заказам. Команды: /stock — остатки, /sold L09 2 — продано на кассе.');
    if (ctx.chat.type !== 'private') {
      return ctx.reply(`Вижу группу «${ctx.chat.title ?? ''}». Чтобы сюда приходили задания по заказам, владелец выбирает её в кабинете мастерской: «Подключение» → «Чат флористов».`);
    }
    // /start — всегда с чистого листа: прежние фильтры («без роз», бюджет) не переносятся
    dialogues.delete(ctx.chat.id);
    const ownerHint = isOwner(ctx, roles)
      ? '\n\nВы владелец: /admin — кабинет мастерской в браузере, /stock, /orders, /log, /rules, а файл CSV с остатками можно просто прислать.'
      : '';
    await ctx.reply(
      `Здравствуйте! Это ${deps.shopName?.() ?? 'мастерская'}. Я соберу букет из того, что есть прямо сейчас.\n` +
        `Напишите своими словами, кому букет, какое настроение, бюджет и к какому времени. ` +
        `Например: «маме на день рождения, нежное, до 4000 к 18:00».${ownerHint}`,
    );
  });

  bot.command('id', async (ctx) => {
    console.log(`[id] user ${ctx.from?.id} (${ctx.from?.username ?? ctx.from?.first_name}) chat ${ctx.chat.id} (${ctx.chat.type})`);
    await ctx.reply(
      ctx.chat.type === 'private'
        ? `Ваш Telegram id: ${ctx.from?.id}\nЕго вписывают в ADMIN_TG_IDS, чтобы стать владельцем.`
        : `Id этого чата: ${ctx.chat.id}\nЕго вписывают в FLORIST_CHAT_ID, чтобы чат стал чатом флористов.`,
    );
  });

  bot.command('admin', async (ctx) => {
    if (ctx.chat.type !== 'private' || !isOwner(ctx, roles)) return ctx.reply('Эта команда для владельца, в личном чате.');
    if (!deps.cabinetLink) return ctx.reply('Кабинет не запущен.');
    await ctx.reply(`Кабинет мастерской: ${deps.cabinetLink()}\nСсылка открывается на компьютере, где запущен бот. Никому её не пересылайте.`, {
      link_preview_options: { is_disabled: true },
    });
  });

  bot.command('help', (ctx) => ctx.reply('Напишите пожелание обычным текстом: повод, настроение, бюджет, срок, без чего. Я предложу три букета из сегодняшних остатков.'));

  bot.command('stock', async (ctx) => {
    const role = roleOf(ctx, roles);
    if (role === 'buyer') return ctx.reply('Эта команда для мастерской.');
    const view = stockView(db);
    const reserved = reservedMap(db);
    const species = new Map(getSpecies(db).map((s) => [s.id, s]));
    const rows = getLots(db)
      .filter((l) => l.qty > 0)
      .map((l) => `<code>${l.id}</code> ${esc(species.get(l.speciesId)?.name ?? '')} ${esc(l.color)}: ${l.qty} шт${reserved.get(l.id) ? `, в резерве ${reserved.get(l.id)}` : ''} · ${ageDays(l, view.now)} дн.`);
    const kb = new InlineKeyboard();
    if (role === 'florist') {
      getLots(db)
        .filter((l) => l.qty > 0)
        .forEach((l, i) => {
          kb.text(`${l.id} −1`, `sold:${l.id}`);
          if (i % 4 === 3) kb.row();
        });
    }
    await ctx.reply(`Остатки:\n${rows.join('\n')}${role === 'florist' ? '\n\nПродали на кассе — нажмите партию.' : ''}`, {
      ...HTML,
      reply_markup: role === 'florist' ? kb : undefined,
    });
  });

  bot.command('sold', async (ctx) => {
    if (roleOf(ctx, roles) === 'buyer') return ctx.reply('Эта команда для мастерской.');
    const [lotId, qtyRaw] = (ctx.match ?? '').trim().split(/\s+/);
    const qty = Number(qtyRaw ?? 1);
    if (!lotId || !Number.isInteger(qty) || qty < 1) return ctx.reply('Формат: /sold L09 2');
    try {
      const left = adjustLot(db, lotId.toUpperCase(), -qty, 'продано на кассе', actor(ctx));
      await ctx.reply(`${lotId.toUpperCase()}: списал ${qty}, осталось ${left}.`);
    } catch (e) {
      await ctx.reply((e as Error).message);
    }
  });

  bot.command('orders', async (ctx) => {
    if (!isOwner(ctx, roles)) return ctx.reply('Эта команда для владельца.');
    const since = new Date(Date.now() - 24 * 3600_000).toISOString();
    const rows = listOrders(db, since).map((o) => `${o.code} · ${formatRub(o.price_kop)} · ${o.status} · ${esc(o.user_name ?? String(o.user_id))}`);
    await ctx.reply(rows.length ? `Заказы за сутки:\n${rows.join('\n')}` : 'За сутки заказов нет.', HTML);
  });

  bot.command('log', async (ctx) => {
    if (!isOwner(ctx, roles)) return ctx.reply('Эта команда для владельца.');
    const rows = db.prepare('SELECT * FROM mcp_log ORDER BY id DESC LIMIT 12').all() as {
      at: string;
      tool: string;
      args: string;
      ok: number;
      result: string;
      ms: number;
      actor: string;
    }[];
    const text = rows
      .reverse()
      .map((r) => {
        const t = new Date(r.at).toLocaleTimeString('ru-RU', { timeZone: 'Europe/Moscow' });
        return `${r.ok ? '✅' : '⛔'} ${t} <b>${esc(r.tool)}</b> · ${esc(r.actor)} · ${r.ms} мс\n<code>${esc(r.args.slice(0, 140))}</code>\n→ ${esc(r.result.slice(0, 160))}`;
      })
      .join('\n\n');
    await ctx.reply(text || 'Журнал пуст.', HTML);
  });

  bot.command('rules', async (ctx) => {
    if (!isOwner(ctx, roles)) return ctx.reply('Эта команда для владельца.');
    await ctx.reply(
      [
        `Наценка ×${rules.pricing.markup}, округление до ${formatRub(rules.pricing.roundTo)}, минимум ${formatRub(rules.pricing.minPrice)}.`,
        `Размеры: ${Object.entries(rules.sizes).map(([k, v]) => `${k} ${v.flowers[0]}–${v.flowers[1]} цв., работа ${formatRub(v.labor)}, упаковка ${formatRub(v.wrap)}`).join('; ')}.`,
        `Нечётное число цветков до ${rules.oddCount.until}. Резерв ${rules.reserveMinutes} мин.`,
        `Палитры: ${Object.keys(rules.palettes).join(', ')}.`,
        'Правила лежат в data/rules.json.',
      ].join('\n'),
    );
  });

  bot.on('message:document', async (ctx) => {
    if (!isOwner(ctx, roles)) return;
    const file = await ctx.getFile();
    const url = `https://api.telegram.org/file/bot${token}/${file.file_path}`;
    const csv = await (await fetch(url)).text();
    const plan = importCsv(csv, getLots(db), getSpecies(db));
    if (!plan.changes.length) return ctx.reply(`Изменений нет.${plan.errors.length ? '\n' + plan.errors.join('\n') : ''}`);
    pendingImports.set(ctx.from!.id, plan);
    const lines = plan.changes.slice(0, 30).map((c) => `${c.lotId} ${esc(c.label)}: ${c.from} → ${c.to}`);
    await ctx.reply(`Было → стало:\n${lines.join('\n')}${plan.errors.length ? `\n\nНе разобрал: ${esc(plan.errors.slice(0, 5).join('; '))}` : ''}`, {
      ...HTML,
      reply_markup: new InlineKeyboard().text('✓ Применить', 'import:ok').text('Отмена', 'import:no'),
    });
  });

  bot.on('message:photo', async (ctx) => {
    if (roleOf(ctx, roles) !== 'florist') return;
    const replyTo = ctx.message.reply_to_message?.message_id;
    if (!replyTo) return ctx.reply('Ответьте фото прямо на сообщение с заданием, чтобы я понял, какой это заказ.');
    const task = db.prepare('SELECT * FROM florist_tasks WHERE chat_id = ? AND message_id = ?').get(ctx.chat.id, replyTo) as
      | { order_id: number }
      | undefined;
    if (!task) return;
    const fileId = ctx.message.photo.at(-1)!.file_id;
    db.prepare("UPDATE florist_tasks SET photo_file_id = ?, status = 'photo_sent' WHERE order_id = ?").run(fileId, task.order_id);
    setOrderStatus(db, task.order_id, 'photo_sent');
    const order = getOrder(db, task.order_id)!;
    await ctx.api.sendPhoto(order.chat_id, fileId, {
      caption: `Ваш букет по заказу ${order.code} готов. Нравится?`,
      reply_markup: new InlineKeyboard().text('Нравится', `like:${order.id}`).text('Поправить', `fix:${order.id}`),
    });
    await ctx.reply(`Фото отправил покупателю (${order.code}).`);
  });

  bot.on('message:text', async (ctx) => {
    if (ctx.chat.type !== 'private') return;
    if (ctx.message.text.startsWith('/')) return;
    const dialogue = dialogues.get(ctx.chat.id);
    if (dialogue) return handleRefinement(ctx, dialogue, ctx.message.text);
    await handleWish(ctx, ctx.message.text);
  });

  bot.on('callback_query:data', async (ctx) => {
    const [kind, arg] = ctx.callbackQuery.data.split(':');
    await ctx.answerCallbackQuery().catch(() => undefined);
    const id = Number(arg);
    switch (kind) {
      case 'ex':
        return handleWish(ctx, (EXAMPLES[id] ?? EXAMPLES[0]).text);
      case 'take':
        return take(ctx, id);
      case 'pay': {
        const o = getOrder(db, id);
        return o && o.user_id === ctx.from.id ? startPayment(ctx, o) : undefined;
      }
      case 'again': {
        const w = getWish(db, id);
        return w ? handleWish(ctx, w.text) : undefined;
      }
      case 'mockpay': {
        const o = getOrder(db, id);
        if (o?.payment_id && guard.mode === 'mock' && o.user_id === ctx.from.id) {
          guard.mockPay(o.payment_id);
          return ctx.reply('Имитация оплаты отправлена, проверяю статус…');
        }
        return;
      }
      case 'took': {
        if (roleOf(ctx, roles) !== 'florist') return;
        const who = ctx.from.username ? `@${ctx.from.username}` : ctx.from.first_name;
        db.prepare("UPDATE florist_tasks SET status = 'taken', taken_by = ? WHERE order_id = ?").run(who, id);
        setOrderStatus(db, id, 'assembling');
        await ctx
          .editMessageReplyMarkup({ reply_markup: new InlineKeyboard().text(`Собирает ${who}`, 'noop:0').text('Не могу собрать', `decline:${id}`) })
          .catch(() => undefined);
        const o = getOrder(db, id)!;
        return ctx.api.sendMessage(o.chat_id, `Флорист начал собирать заказ ${o.code}.`);
      }
      case 'decline': {
        if (roleOf(ctx, roles) !== 'florist') return;
        const o = getOrder(db, id);
        if (!o || (o.status !== 'paid' && o.status !== 'assembling')) return;
        const who = ctx.from.username ? `@${ctx.from.username}` : ctx.from.first_name;
        setOrderStatus(db, id, 'refund_wait');
        db.prepare("UPDATE florist_tasks SET status = 'declined', taken_by = ? WHERE order_id = ?").run(who, id);
        await ctx.editMessageReplyMarkup({ reply_markup: new InlineKeyboard().text(`Не собрать (${who}) · ждёт возврата`, 'noop:0') }).catch(() => undefined);
        await ctx.api.sendMessage(o.chat_id, `К сожалению, флорист не может собрать заказ ${o.code}. Мастерская вернёт ${formatRub(o.price_kop)} — пришлю, когда деньги уйдут.`);
        await askOwnersToRefund(getOrder(db, id)!, `флорист ${who} не может собрать заказ`);
        return;
      }
      case 'refund': {
        if (!isOwner(ctx, roles)) return;
        const o = getOrder(db, id);
        if (!o) return;
        try {
          const r = await guard.refundOrder(id, 'букет не может быть собран', actor(ctx));
          await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => undefined);
          await ctx.reply(`Возврат по ${o.code} создан через MCP ЮKassa: ${formatRub(o.price_kop)}, статус ${r.status}.`);
          await ctx.api.sendMessage(o.chat_id, `Деньги по заказу ${o.code} возвращены: ${formatRub(o.price_kop)}. Срок зачисления на карту зависит от банка.`);
          if (roles.floristChatId) await ctx.api.sendMessage(roles.floristChatId, `Возврат по заказу ${o.code} оформлен.`).catch(() => undefined);
        } catch (e) {
          const msg = e instanceof GuardError || e instanceof McpToolError ? e.message : 'не удалось создать возврат';
          await ctx.reply(`Возврат по ${o.code} не создан: ${msg}`);
        }
        return;
      }
      case 'sold': {
        if (roleOf(ctx, roles) !== 'florist') return;
        const left = adjustLot(db, arg, -1, 'продано на кассе', actor(ctx));
        return ctx.reply(`${arg}: продано 1, осталось ${left}.`);
      }
      case 'like': {
        const o = getOrder(db, id);
        if (!o || o.user_id !== ctx.from.id) return;
        setOrderStatus(db, id, 'ready');
        await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => undefined);
        await ctx.reply('Спасибо! Букет ждёт вас.');
        if (roles.floristChatId) await ctx.api.sendMessage(roles.floristChatId, `Покупателю нравится букет ${o.code} ✓`);
        return;
      }
      case 'fix': {
        const o = getOrder(db, id);
        if (!o || o.user_id !== ctx.from.id) return;
        setOrderStatus(db, id, 'assembling');
        await ctx.reply('Передал флористу, он поправит и пришлёт новое фото.');
        if (roles.floristChatId) await ctx.api.sendMessage(roles.floristChatId, `Покупатель просит поправить букет ${o.code}. Пришлите новое фото ответом на задание.`);
        return;
      }
      case 'import': {
        if (!isOwner(ctx, roles)) return;
        const plan = pendingImports.get(ctx.from.id);
        pendingImports.delete(ctx.from.id);
        await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => undefined);
        if (arg !== 'ok' || !plan) return ctx.reply('Импорт отменён.');
        plan.apply(db, actor(ctx));
        return ctx.reply(`Остатки обновлены: ${plan.changes.length} партий.`);
      }
      default:
        return;
    }
  });

  bot.catch((err) => console.error('[bot]', err.error));

  // Возврат — только по кнопке владельца: деньги не уходят без решения человека
  async function askOwnersToRefund(order: OrderRow, reason: string) {
    for (const admin of roles.adminIds) {
      await bot.api
        .sendMessage(admin, `⚠️ Нужен возврат по заказу ${order.code}: ${reason}. Сумма ${formatRub(order.price_kop)}, платёж ${order.payment_id}.`, {
          reply_markup: new InlineKeyboard().text(`Вернуть ${formatRub(order.price_kop)}`, `refund:${order.id}`),
        })
        .catch(() => undefined);
    }
  }

  const events: SyncEvents = {
    async paid(order) {
      const found = getProposal(db, order.proposal_id)!;
      const view = stockView(db);
      sendReceiptStub(db, order.code, found.proposal, order.price_kop);
      await bot.api.sendMessage(order.chat_id, `Оплачено ✓ Заказ ${order.code}. Флорист уже получил задание и пришлёт фото букета.`);
      if (roles.floristChatId) {
        const msg = await bot.api.sendMessage(roles.floristChatId, floristTask(order.code, found.proposal, getWish(db, found.wishId), view), {
          ...HTML,
          reply_markup: new InlineKeyboard().text('Взял', `took:${order.id}`).text('Не могу собрать', `decline:${order.id}`),
        });
        db.prepare("INSERT OR IGNORE INTO florist_tasks (order_id, chat_id, message_id, status, created_at) VALUES (?, ?, ?, 'new', ?)").run(
          order.id,
          roles.floristChatId,
          msg.message_id,
          new Date().toISOString(),
        );
      }
      for (const admin of roles.adminIds) {
        await bot.api.sendMessage(admin, `💐 Оплачен заказ ${order.code}: ${found.proposal.name}, ${formatRub(order.price_kop)}.`).catch(() => undefined);
      }
    },
    async expired(order) {
      await bot.api.sendMessage(order.chat_id, `Резерв по заказу ${order.code} истёк, цветы вернулись в продажу.`, {
        reply_markup: new InlineKeyboard().text('Собрать заново', `again:${getProposal(db, order.proposal_id)!.wishId}`),
      });
    },
    async canceled(order) {
      await bot.api.sendMessage(order.chat_id, `Платёж по заказу ${order.code} отменён. Цветы вернулись в продажу.`);
    },
    async lateNoStock(order) {
      await bot.api.sendMessage(order.chat_id, `Оплата по заказу ${order.code} пришла после истечения резерва, а стеблей уже нет. Мастерская вернёт деньги или предложит замену.`);
      await askOwnersToRefund(order, 'оплата пришла после резерва, стеблей нет');
    },
  };

  return { bot, events };
}

export async function setCommands(bot: Bot, roles: RoleConfig) {
  await bot.api.setMyCommands([
    { command: 'start', description: 'Собрать букет' },
    { command: 'help', description: 'Как это работает' },
  ]);
  for (const id of roles.adminIds) {
    await bot.api
      .setMyCommands(
        [
          { command: 'start', description: 'Собрать букет' },
          { command: 'admin', description: 'Кабинет мастерской' },
          { command: 'stock', description: 'Остатки' },
          { command: 'orders', description: 'Заказы за сутки' },
          { command: 'log', description: 'Журнал вызовов MCP' },
          { command: 'rules', description: 'Правила флориста' },
        ],
        { scope: { type: 'chat', chat_id: id } },
      )
      .catch(() => undefined);
  }
  if (roles.floristChatId) {
    await bot.api
      .setMyCommands(
        [
          { command: 'stock', description: 'Остатки и «продано»' },
          { command: 'sold', description: 'Продано на кассе: /sold L09 2' },
        ],
        { scope: { type: 'chat', chat_id: roles.floristChatId } },
      )
      .catch(() => undefined);
  }
}
