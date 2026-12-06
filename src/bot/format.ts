import { formatDeadline } from '../domain/deadline.js';
import type { PricedProposal, Role, Wish } from '../domain/types.js';
import { formatRub } from '../domain/types.js';
import type { StockView } from '../pricing/stock-view.js';

const ROLE_RU: Record<Role, string> = { focal: 'акцент', secondary: 'второстепенный', filler: 'заполнитель', greenery: 'зелень' };
const LAYER: Record<Role, string> = { greenery: '1. Зелень', focal: '2. Главные', secondary: '3. Второстепенные', filler: '3. Второстепенные' };

const SWATCH: Record<string, string> = {
  белый: '🤍',
  кремовый: '🤍',
  пудровый: '🩷',
  розовый: '🩷',
  персиковый: '🧡',
  оранжевый: '🧡',
  жёлтый: '💛',
  красный: '❤️',
  сиреневый: '💜',
  'серо-зелёный': '💚',
  зелёный: '💚',
};

export const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function swatches(p: PricedProposal, view: StockView): string {
  const seen = new Set<string>();
  return p.lines
    .map((l) => view.lots.get(l.lotId)?.colorFamily ?? '')
    .filter((c) => c && !seen.has(c) && seen.add(c))
    .map((c) => SWATCH[c] ?? '🌿')
    .join('');
}

export function lineText(lotId: string, qty: number, view: StockView): string {
  const lot = view.lots.get(lotId);
  const sp = lot ? view.species.get(lot.speciesId) : undefined;
  return lot && sp ? `${sp.name} ${lot.color} × ${qty}` : `${lotId} × ${qty}`;
}

export function card(p: PricedProposal, view: StockView, index?: number): string {
  const comp = p.lines
    .map((l) => `• ${esc(lineText(l.lotId, l.qty, view))} <i>(${ROLE_RU[l.role]})</i>`)
    .join('\n');
  const pr = p.price;
  return [
    `${swatches(p, view)} <b>${index ? `${index}. ` : ''}${esc(p.name)}</b> — <b>${formatRub(pr.totalKop)}</b>`,
    `<i>${esc(p.idea)}</i>`,
    '',
    comp,
    '',
    `Простоит около ${Math.max(p.vaseDays, 1)} дн. · цветков ${p.flowers}`,
    `<span class="tg-spoiler">Стебли ${formatRub(pr.stemsKop)} × ${String(pr.markup).replace('.', ',')} + работа ${formatRub(pr.laborKop)} + упаковка ${formatRub(pr.wrapKop)}</span>`,
  ].join('\n');
}

export function wishSummary(w: Wish, budget?: { kind: string; fromRub?: number }): string {
  const budgetText =
    budget?.kind === 'max' && budget.fromRub !== undefined
      ? `до ${formatRub(budget.fromRub * 100)}`
      : budget?.kind === 'about' && budget.fromRub !== undefined
        ? `около ${formatRub(budget.fromRub * 100)}`
        : budget?.kind === 'min' && budget.fromRub !== undefined
          ? `от ${formatRub(budget.fromRub * 100)} (потолок ${formatRub(w.budgetMaxKop)})`
          : `до ${formatRub(w.budgetMaxKop)}`;
  const parts = [
    w.occasion && `повод: ${w.occasion}`,
    w.palette && `палитра: ${w.palette}`,
    `размер ${w.size}`,
    budgetText,
    w.deadline && `к ${formatDeadline(w.deadline)}`,
    w.exclude.length ? `без: ${w.exclude.join(', ')}` : '',
  ].filter(Boolean);
  return parts.join(' · ');
}

export function floristTask(code: string, p: PricedProposal, wish: Wish | undefined, view: StockView): string {
  const layers = new Map<string, string[]>();
  for (const role of ['greenery', 'focal', 'secondary', 'filler'] as Role[]) {
    for (const l of p.lines.filter((x) => x.role === role)) {
      const key = LAYER[role];
      layers.set(key, [...(layers.get(key) ?? []), `${lineText(l.lotId, l.qty, view)} (${l.lotId})`]);
    }
  }
  const deadline = wish?.deadline ? `к ${formatDeadline(wish.deadline)}` : 'как можно скорее';
  return [
    `🧺 <b>Заказ ${code}</b> · ${esc(p.name)} · ${deadline}`,
    `<i>${esc(p.idea)}</i>`,
    '',
    'Сборка по слоям:',
    ...[...layers].map(([k, v]) => `${k}: ${esc(v.join(', '))}`),
    '',
    'Ответьте на это сообщение фото готового букета — оно уйдёт покупателю.',
  ].join('\n');
}
