import { describe, expect, it } from 'vitest';
import { loadRules, loadStockSeed } from '../src/data/load.js';
import { makeStockView } from '../src/pricing/stock-view.js';
import { priceProposal } from '../src/pricing/price.js';
import { validateProposal } from '../src/pricing/validate.js';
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

describe('правила флориста', () => {
  it('Утро учителя проходит все проверки', () => {
    const r = validateProposal(morning, wish, view, rules);
    expect(r.errors).toEqual([]);
    expect(r.priced?.vaseDays).toBe(4);
    expect(r.priced?.flowers).toBe(5);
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
