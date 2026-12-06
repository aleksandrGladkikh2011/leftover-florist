import { describe, expect, it } from 'vitest';
import { loadRules, loadStockSeed } from '../src/data/load.js';
import { makeStockView } from '../src/pricing/stock-view.js';
import { parseBudget, parseDeadline, RuleWishParser } from '../src/parse/rule-parser.js';
import { composeFromStock } from '../src/engine/compose.js';

// 06.12.2026 07:00 по Москве
const NOW = new Date('2026-12-06T04:00:00.000Z');
const rules = loadRules();
const seed = loadStockSeed(NOW);
const view = makeStockView(seed.species, seed.lots, new Map(), NOW);
const parser = new RuleWishParser();

describe('бюджет без модели', () => {
  it.each([
    ['до 3 000 ₽', 'max', 300_000],
    ['до 3000', 'max', 300_000],
    ['не дороже 3к', 'max', 300_000],
    ['до 3.5 тыс', 'max', 350_000],
    ['около 3500', 'about', 375_000],
    ['от 4000 р', 'min', 600_000],
    ['бюджет 2500 руб', 'max', 250_000],
  ])('%s', (text, kind, kop) => {
    const b = parseBudget(text);
    expect(b.kind).toBe(kind);
    expect(b.budgetMaxKop).toBe(kop);
  });

  it('время и количество не принимаются за деньги', () => {
    expect(parseBudget('к 8:30 завтра, 7 тюльпанов').kind).toBe('none');
    expect(parseBudget('до 8:30').kind).toBe('none');
  });

  it('явный ноль', () => {
    expect(parseBudget('до 0 ₽').zero).toBe(true);
  });
});

describe('срок по Москве', () => {
  it('«завтра к 8:30» — 07.12 08:30 МСК', () => {
    expect(parseDeadline('к 8:30 завтра', NOW)).toBe('2026-12-07T05:30:00.000Z');
  });
  it('время без дня, ещё не наступило — сегодня', () => {
    expect(parseDeadline('к 18:00', NOW)).toBe('2026-12-06T15:00:00.000Z');
  });
  it('время без дня, уже прошло — завтра', () => {
    expect(parseDeadline('к 6:00', NOW)).toBe('2026-12-07T03:00:00.000Z');
  });
  it('«сегодня вечером» — 19:00', () => {
    expect(parseDeadline('сегодня вечером', NOW)).toBe('2026-12-06T16:00:00.000Z');
  });
  it('минуты округляются вниз до четверти: срок не позже названного', () => {
    expect(parseDeadline('к 8:40 завтра', NOW)).toBe('2026-12-07T05:30:00.000Z');
  });
  it('без срока', () => {
    expect(parseDeadline('маме, ярко', NOW)).toBeUndefined();
  });
});

describe('разбор пожелания правилами', () => {
  it('учительнице: повод, палитра, бюджет, срок', async () => {
    const r = await parser.parse('Учительнице к 8:30 завтра, что-то нежное, до 3 000 ₽, без лилий', view, rules, NOW);
    expect(r.wish).toMatchObject({ occasion: 'учителю', palette: 'нежная', budgetMaxKop: 300_000, deadline: '2026-12-07T05:30:00.000Z' });
    expect(r.decisionModel).toBe('правила');
  });

  it('«без роз» убирает розы, но не розовый цвет', async () => {
    const r = await parser.parse('Маме, ярко, до 4500, без роз', view, rules, NOW);
    expect(r.query.excludedSpeciesIds).toEqual(expect.arrayContaining(['rose', 'rose_spray']));
    expect(r.query.excludeColors).not.toContain('розовый');
  });

  it('«без жёлтого» убирает жёлтый цвет', async () => {
    const r = await parser.parse('Коллеге, без жёлтого, до 3000', view, rules, NOW);
    expect(r.query.excludeColors.some((c) => c.startsWith('жёлт'))).toBe(true);
  });

  it('бюджет не назван — бюджет мастерской по умолчанию', async () => {
    const r = await parser.parse('Что-нибудь на свидание', view, rules, NOW);
    expect(r.budget.kind).toBe('none');
    expect(r.wish.budgetMaxKop).toBe(500_000);
  });

  it.each([
    'Учительнице к 8:30 завтра, что-то нежное, до 3 000 ₽, без лилий',
    'Маме на день рождения, ярко, до 4 500 ₽',
    'На свидание сегодня вечером, романтично, до 3 500 ₽',
  ])('кнопка-пример собирается в букеты: %s', async (text) => {
    const r = await parser.parse(text, view, rules, NOW);
    const res = composeFromStock(r.wish, r.query, view, rules);
    expect(res.proposals.length).toBeGreaterThan(0);
    for (const p of res.proposals) expect(p.price.totalKop).toBeLessThanOrEqual(r.wish.budgetMaxKop);
  }, 20_000);
});
