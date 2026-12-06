import { Bot } from 'grammy';
import type { RoleConfig } from '../auth/roles.js';
import { createBot, setCommands, type AppDeps } from '../bot/bot.js';
import type { SyncEvents } from '../orders/sync.js';

export type BotState = 'no_token' | 'starting' | 'running' | 'error';

export interface BotStatus {
  state: BotState;
  username?: string;
  error?: string;
}

/**
 * Живой бот, которого можно перезапустить из кабинета новым токеном.
 * Опрос оплат работает с постоянным объектом событий, а тот пересылает их текущему боту.
 */
export class BotRuntime {
  status: BotStatus = { state: 'no_token' };
  readonly roles: RoleConfig;
  private bot?: Bot;
  private events?: SyncEvents;
  private generation = 0;

  readonly syncEvents: SyncEvents = {
    paid: (o) => this.forward('paid', o),
    expired: (o) => this.forward('expired', o),
    canceled: (o) => this.forward('canceled', o),
    lateNoStock: (o) => this.forward('lateNoStock', o),
  };

  constructor(private deps: Omit<AppDeps, 'roles'> & { roles: RoleConfig }) {
    this.roles = deps.roles;
  }

  private async forward(kind: keyof SyncEvents, order: Parameters<SyncEvents['paid']>[0]) {
    // Без бота событие нельзя доставить: опрос повторит сверку, когда бот появится
    if (!this.events) throw new Error(`бот не запущен, событие ${kind} отложено`);
    await this.events[kind](order);
  }

  /** Проверяет токен в Telegram, не запуская бота. */
  async checkToken(token: string): Promise<string> {
    const me = await new Bot(token, this.deps.apiRoot ? { client: { apiRoot: this.deps.apiRoot } } : undefined).api.getMe();
    return me.username ?? String(me.id);
  }

  async start(token: string): Promise<BotStatus> {
    await this.stop();
    const gen = ++this.generation;
    this.status = { state: 'starting' };
    const { bot, events } = createBot(token, { ...this.deps, roles: this.roles });
    try {
      await bot.init();
    } catch (e) {
      this.status = { state: 'error', error: `Telegram не принял токен: ${(e as Error).message}` };
      return this.status;
    }
    this.bot = bot;
    this.events = events;
    await setCommands(bot, this.roles).catch((e) => console.error('setMyCommands:', (e as Error).message));
    bot
      .start({
        drop_pending_updates: true,
        onStart: (me) => {
          if (gen !== this.generation) return;
          this.status = { state: 'running', username: me.username };
          console.log(
            `Бот @${me.username} запущен. Владельцы: ${this.roles.adminIds.join(', ') || 'не заданы'}, чат флористов: ${this.roles.floristChatId ?? 'не задан'}`,
          );
        },
      })
      .catch((e) => {
        if (gen !== this.generation) return;
        this.status = { state: 'error', username: bot.botInfo?.username, error: (e as Error).message };
        console.error('[bot]', (e as Error).message);
      });
    this.status = { state: 'running', username: bot.botInfo.username };
    return this.status;
  }

  async stop(): Promise<void> {
    const bot = this.bot;
    this.bot = undefined;
    this.events = undefined;
    this.generation++;
    if (bot?.isRunning()) await bot.stop().catch(() => undefined);
    this.status = { state: 'no_token' };
  }

  /** Новые владельцы или чат флористов: роли читаются на каждом сообщении, меню команд обновляем. */
  async updateRoles(next: Partial<RoleConfig>): Promise<void> {
    if (next.adminIds) this.roles.adminIds = next.adminIds;
    if ('floristChatId' in next) this.roles.floristChatId = next.floristChatId;
    if (this.bot) await setCommands(this.bot, this.roles).catch((e) => console.error('setMyCommands:', (e as Error).message));
  }

  /** Сообщение в чат от имени бота: проверка, что флористы видят задания. */
  async send(chatId: number, text: string): Promise<void> {
    if (!this.bot) throw new Error('бот не запущен');
    await this.bot.api.sendMessage(chatId, text);
  }
}
