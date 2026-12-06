import { describe, expect, it } from 'vitest';
import { loadRules, loadStockSeed } from '../src/data/load.js';
import { handoverDaysFor, makeStockView } from '../src/pricing/stock-view.js';
import { priceProposal } from '../src/pricing/price.js';
import { validateProposal } from '../src/pricing/validate.js';
import { floristTask, wishSummary } from '../src/bot/format.js';
import type { Proposal, Wish } from '../src/domain/types.js';

const now = new Date('2026-12-05T20:00:00+03:00');
const rules = loadRules();
const { species, lots } = loadStockSeed(now);
const view = makeStockView(species, lots, new Map(), now);

const wish: Wish = {
  text: 'Учительнице к 8:30 завтра, нежное, до 3 000 ₽',
  occasion: 'учителю',
  palette: 'нежная',
  size: 'S',
  budgetMaxKop: 300000,
  deadline: '2026-12-06T08:30:00+03:00',
  exclude: ['лилии'],
};

const morning: Proposal = {
  name: 'Утро учителя',
  idea: 'Пудровая роза в центре, белое облако вокруг',
  palette: 'нежная',
  lines: [
    { lotId: 'L01', qty: 3, role: 'focal' },
    { lotId: 'L09', qty: 2, role: 'secondary' },
    { lotId: 'L18', qty: 1, role: 'filler' },
    { lotId: 'L20', qty: 2, role: 'greenery' },
  ],
};

describe('цена по составу', () => {
  it('Утро учителя: 690 ₽ стеблей × 2,5 + 550 ₽ → 2 300 ₽', () => {
    const p = priceProposal(morning, 'S', view, rules);
    expect(p.stemsKop).toBe(69000);
    expect(p.rawKop).toBe(227500);
    expect(p.totalKop).toBe(230000);
    expect(p.floorKop).toBe(124000);
  });

  it('не ниже минимальной цены магазина', () => {
    const tiny: Proposal = { ...morning, lines: [{ lotId: 'L22', qty: 1, role: 'greenery' }] };
    expect(priceProposal(tiny, 'S', view, rules).totalKop).toBe(rules.pricing.minPrice);
  });
});

describe('срок вручения и сообщение покупателю', () => {
  it('считает дни вручения по календарю Москвы, включая срок без часа', () => {
    const nowAtMoscowMidnight = new Date('2026-12-05T21:00:00.000Z');
    expect(handoverDaysFor('2026-12-06T05:30:00.000Z', nowAtMoscowMidnight)).toBe(0);
    expect(handoverDaysFor('2026-12-07T05:30:00.000Z', nowAtMoscowMidnight)).toBe(1);
    expect(handoverDaysFor('2026-12-06', nowAtMoscowMidnight)).toBe(0);
  });

  it('показывает нижний бюджет и его расчётный потолок', () => {
    const summary = wishSummary({ ...wish, budgetMaxKop: 230000 }, { kind: 'min', fromRub: 1500 }).replace(/\s+/gu, ' ');
    expect(summary).toContain('от 1 500 ₽ (потолок 2 300 ₽)');
    expect(summary).not.toContain('до 2 300 ₽');
  });

  it('показывает названный предел, а не допуск для бюджета «до»', () => {
    const summary = wishSummary({ ...wish, budgetMaxKop: 175000 }, { kind: 'max', fromRub: 1500 }).replace(/\s+/gu, ' ');
    expect(summary).toContain('до 1 500 ₽');
    expect(summary).not.toContain('1 750 ₽');
  });

  it('показывает срок покупателю и флористу без выдуманного часа', () => {
    const dayOnlyWish = { ...wish, deadline: '2026-12-06' };
    const priced = validateProposal(morning, dayOnlyWish, view, rules).priced!;
    expect(wishSummary(dayOnlyWish)).toContain('к 06.12');
    expect(wishSummary(dayOnlyWish)).not.toContain('12:00');
    expect(floristTask('LF-1', priced, dayOnlyWish, view)).toContain('к 06.12');
    expect(floristTask('LF-1', priced, dayOnlyWish, view)).not.toContain('12:00');
    const timedProposal = validateProposal(morning, wish, view, rules).priced!;
    expect(wishSummary(wish)).toContain('08:30');
    expect(floristTask('LF-1', timedProposal, wish, view)).toContain('08:30');
  });
});

describe('правила флориста', () => {
  it('Утро учителя проходит все проверки', () => {
    const r = validateProposal(morning, wish, view, rules);
    expect(r.errors).toEqual([]);
    expect(r.priced?.vaseDays).toBe(4);
    expect(r.priced?.flowers).toBe(5);
  });

  it('«до 1 500 ₽» допускает проверенный букет за 1 550 ₽', () => {
    const freshLots = lots.map((lot) => (lot.id === 'L06' ? { ...lot, receivedAt: now.toISOString() } : lot));
    const freshView = makeStockView(species, freshLots, new Map(), now);
    const maxWish = { ...wish, occasion: undefined, palette: undefined, deadline: undefined, budgetMaxKop: 175000 };
    const proposal: Proposal = {
      name: 'Букет в пределах точности',
      idea: 'Проверка допуска бюджета',
      palette: 'по остаткам',
      lines: [
        { lotId: 'L03', qty: 1, role: 'focal' },
        { lotId: 'L06', qty: 2, role: 'focal' },
        { lotId: 'L13', qty: 2, role: 'secondary' },
        { lotId: 'L22', qty: 1, role: 'greenery' },
      ],
    };

    const result = validateProposal(proposal, maxWish, freshView, rules);
    expect(result.priced?.price.totalKop).toBe(155000);
    expect(result.errors).toEqual([]);
  });

  it('чётное число цветков отклоняется', () => {
    const even: Proposal = {
      ...morning,
      lines: [
        { lotId: 'L01', qty: 3, role: 'focal' },
        { lotId: 'L13', qty: 3, role: 'secondary' },
        { lotId: 'L20', qty: 2, role: 'greenery' },
      ],
    };
    const r = validateProposal(even, wish, view, rules);
    expect(r.ok).toBe(false);
    expect(r.errors.join(' ')).toContain('чётное');
  });

  it('нарцисс нельзя в смешанный букет', () => {
    const mixed: Proposal = {
      ...morning,
      lines: [...morning.lines.slice(1), { lotId: 'L23', qty: 3, role: 'focal' }],
    };
    const r = validateProposal(mixed, { ...wish, palette: undefined }, view, rules);
    expect(r.errors.join(' ')).toContain('Нарцисс');
  });

  it('нельзя взять больше, чем свободно с учётом резервов', () => {
    const reserved = makeStockView(species, lots, new Map([['L09', 1]]), now);
    const r = validateProposal(morning, wish, reserved, rules);
    expect(r.errors.join(' ')).toContain('свободно 1');
  });

  it('цвет вне палитры и превышение бюджета отклоняются', () => {
    const red: Proposal = { ...morning, lines: [{ ...morning.lines[0], lotId: 'L03' }, ...morning.lines.slice(1)] };
    const r = validateProposal(red, { ...wish, budgetMaxKop: 200000 }, view, rules);
    expect(r.errors.join(' ')).toContain('палитру');
    expect(r.errors.join(' ')).toContain('выше бюджета');
  });
});
