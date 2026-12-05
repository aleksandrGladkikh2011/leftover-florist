import type { Context } from 'grammy';

export type UserRole = 'owner' | 'florist' | 'buyer';

export interface RoleConfig {
  adminIds: readonly number[];
  floristChatId?: number;
}

// Роль определяется на сервере по Telegram id, меню команд — только для удобства
export function roleOf(ctx: Context, cfg: RoleConfig): UserRole {
  if (cfg.floristChatId !== undefined && ctx.chat?.id === cfg.floristChatId) return 'florist';
  if (ctx.from && cfg.adminIds.includes(ctx.from.id)) return 'owner';
  return 'buyer';
}

export function isOwner(ctx: Context, cfg: RoleConfig): boolean {
  return !!ctx.from && cfg.adminIds.includes(ctx.from.id);
}
