import { describe, expect, it } from 'vitest';
import { loadRules, loadStockSeed } from '../src/data/load.js';
import { makeStockView } from '../src/pricing/stock-view.js';
import { validateProposal } from '../src/pricing/validate.js';
import type { Proposal, Species, StemLot } from '../src/domain/types.js';
import { DecisionApiError, type DecisionClient, type DecisionsRequest, type ExtractionsRequest } from '../src/parse/decisions.js';
import { DECISION_QUESTIONS } from '../src/parse/questions.js';
import { ModelWishParser, WishParseError, parseContext } from '../src/parse/wish-parser.js';

/**
 * Тестовый двойник модели: отвечает подготовленными ответами вместо сети.
 * Настоящий разбор с OpenRouter проверяется отдельным e2e-прогоном.
 */
class FakeDecisionClient implements DecisionClient {
  asks = 0;
  extracts = 0;

  constructor(
    private readonly overrides: Record<string, unknown>,
    private readonly extraction: { model: string; answers: Record<string, unknown> },
    private readonly failure?: Error,
  ) {}

  async ask(request: DecisionsRequest) {
    this.asks += 1;
    if (this.failure) throw this.failure;
    const questions = request.questions;
    const answers: Record<string, unknown> = {};
    for (const [name, q] of Object.entries(questions)) {
      if (q.type === 'choice') {
        answers[name] = { type: 'choice', choice: this.overrides[name] ?? 'none', confidence: 0.9 };
      } else {
        answers[name] = { type: 'noul', noul: this.overrides[name] ?? 0 };
      }
    }
    return { model: 'typesafe/test-decision-1', answers };
  }

  async extract(_request: ExtractionsRequest) {
    this.extracts += 1;
    if (this.failure) throw this.failure;
    return this.extraction;
  }
}

const now = new Date('2026-12-05T20:00:00+03:00');
const rules = loadRules();
const stock = loadStockSeed(now);
const realView = makeStockView(stock.species, stock.lots, new Map(), now);

const MAX_AMOUNT: { model: string; answers: Record<string, unknown> } = {
  model: 'liquid/test-extraction-1',
  answers: { budget_rub: { type: 'number', value: 3000, p_null: 0.004 } },
};
const NO_AMOUNT: { model: string; answers: Record<string, unknown> } = {
  model: 'liquid/test-extraction-1',
  answers: { budget_rub: { type: 'number', value: null, p_null: 0.8 } },
};

function parser(overrides: Record<string, unknown>, extraction = MAX_AMOUNT, failure?: Error) {
  return new ModelWishParser(new FakeDecisionClient({ budget_kind: 'max', ...overrides }, extraction, failure));
}

describe('разбор пожелания моделью принятия решений', () => {
  it('вопросы строятся из фактических видов и цветов склада', () => {
    const ctx = parseContext(realView, rules);
    const questions = DECISION_QUESTIONS(ctx);
    const names = Object.keys(questions);
    expect(names).toContain('size');
    expect(names).toContain('budget_kind');
    // по паре вопросов на каждый вид склада и каждый цвет партии
    for (const group of ctx.species) {
      expect(names).toContain(`species_want_${group.key}`);
      expect(names).toContain(`species_avoid_${group.key}`);
    }
    ctx.colors.forEach((color, i) => {
      expect(questions[`color_want_${i}`]).toMatchObject({ type: 'noul' });
      expect(JSON.stringify(questions[`color_avoid_${i}`])).toContain(color);
    });
    // вопросы закрытые: для выбора перечислены варианты, для да/нет — только инструкция
    for (const q of Object.values(questions)) {
      if (q.type === 'choice') expect(Object.keys(q.criteria).length).toBeGreaterThan(1);
    }
  });

  it('фраза из примеров бота: нежная палитра, бюджет 3 000 ₽, срок завтра утром', async () => {
    const p = parser({ size: 'S', palette: 'нежная', mood: 'tender', occasion: 'teacher', deadline_day: 'tomorrow', deadline_slot: 'morning' });
    const parsed = await p.parse('Учительнице к 8:30 завтра, что-то нежное, до 3 000 ₽', realView, rules, now);
    expect(parsed.wish.size).toBe('S');
    expect(parsed.wish.palette).toBe('нежная');
    expect(parsed.wish.occasion).toBe('учителю');
    expect(parsed.wish.budgetMaxKop).toBe(300000);
    expect(parsed.budget.valueRub).toBe(3000);
    // срок — завтра, утро по Москве
    expect(parsed.wish.deadline).toBe('2026-12-06T06:00:00.000Z');
    expect(parsed.decisionModel).toBe('typesafe/test-decision-1');
  });

  it('бюджет сохраняется точно, без округления до корзин', async () => {
    const p = parser({ budget_kind: 'max' }, { model: 'liquid/test-extraction-1', answers: { budget_rub: { type: 'number', value: 4370, p_null: 0.01 } } });
    const parsed = await p.parse('что-нибудь до 4 370 ₽', realView, rules, now);
    expect(parsed.wish.budgetMaxKop).toBe(437000);
    expect(parsed.budget.valueRub).toBe(4370);
  });

  it('«без лилий» исключает вид, если он есть на складе', async () => {
    const species: Species[] = [
      { id: 'rose', name: 'Роза', role: 'focal', vaseLifeDays: 8 },
      { id: 'lily', name: 'Лилия', role: 'focal', vaseLifeDays: 9 },
      { id: 'eustoma', name: 'Эустома', role: 'secondary', vaseLifeDays: 12 },
      { id: 'gypsophila', name: 'Гипсофила', role: 'filler', vaseLifeDays: 10 },
      { id: 'eucalyptus', name: 'Эвкалипт', role: 'greenery', vaseLifeDays: 14 },
    ];
    const lots: StemLot[] = [
      { id: 'L01', speciesId: 'rose', color: 'красный', colorFamily: 'красный', hex: '#B3122E', lengthCm: 60, receivedAt: now.toISOString(), qty: 9, costKop: 12000 },
      { id: 'L02', speciesId: 'lily', color: 'белый', colorFamily: 'белый', hex: '#F6F2EA', lengthCm: 60, receivedAt: now.toISOString(), qty: 9, costKop: 12000 },
      { id: 'L03', speciesId: 'eustoma', color: 'сиреневый', colorFamily: 'сиреневый', hex: '#C9B6E4', lengthCm: 50, receivedAt: now.toISOString(), qty: 9, costKop: 9000 },
      { id: 'L04', speciesId: 'gypsophila', color: 'белый', colorFamily: 'белый', hex: '#F3F1EA', lengthCm: 50, receivedAt: now.toISOString(), qty: 9, costKop: 5000 },
      { id: 'L05', speciesId: 'eucalyptus', color: 'серо-зелёный', colorFamily: 'серо-зелёный', hex: '#9DB3A3', lengthCm: 60, receivedAt: now.toISOString(), qty: 9, costKop: 7000 },
    ];
    const view = makeStockView(species, lots, new Map(), now);
    const p = parser({ size: 'S', species_avoid_lily: 0.96, budget_kind: 'max' });
    const parsed = await p.parse('небольшой букет, без лилий, до 3 000 ₽', view, rules, now);
    expect(parsed.query.excludedSpeciesIds).toEqual(['lily']);
    expect(parsed.wish.exclude).toContain('лилия');

    const lilyProposal: Proposal = {
      name: 'С лилией',
      idea: 'проверка',
      palette: 'нежная',
      lines: [
        { lotId: 'L02', qty: 3, role: 'focal' },
        { lotId: 'L03', qty: 2, role: 'secondary' },
        { lotId: 'L05', qty: 2, role: 'greenery' },
      ],
    };
    const check = validateProposal(lilyProposal, parsed.wish, view, rules);
    expect(check.ok).toBe(false);
    expect(check.errors.join(' ')).toContain('без');
  });

  it('недоступная модель — явная ошибка, эвристики нет', async () => {
    const p = parser({}, MAX_AMOUNT, new DecisionApiError('/api/alpha/decisions: HTTP 503', 503));
    await expect(p.parse('нежное до 3 000 ₽', realView, rules, now)).rejects.toMatchObject({
      name: 'WishParseError',
      code: 'model-unavailable',
    });
  });

  it('ответ вне перечисленных вариантов — ошибка разбора', async () => {
    const p = parser({ size: 'XL' });
    await expect(p.parse('огромный букет до 3 000 ₽', realView, rules, now)).rejects.toMatchObject({
      name: 'WishParseError',
      code: 'invalid-response',
    });
  });

  it('модель молчит об одном из вопросов — ошибка, а не «не указано»', async () => {
    const client: DecisionClient = {
      async ask() {
        return { model: 'typesafe/test-decision-1', answers: { size: { type: 'choice', choice: 'S', confidence: 0.9 } } };
      },
      async extract() {
        return MAX_AMOUNT;
      },
    };
    await expect(new ModelWishParser(client).parse('до 3 000 ₽', realView, rules, now)).rejects.toBeInstanceOf(WishParseError);
  });

  it('сумма извлечена, а вид ограничения не назван — ошибка, а не бюджет по умолчанию', async () => {
    const p = parser({ budget_kind: 'none' });
    await expect(p.parse('нежное, 3 000 ₽', realView, rules, now)).rejects.toMatchObject({ code: 'budget-extraction' });
  });

  it('вид ограничения назван, а суммы нет — ошибка, ограничение не теряется', async () => {
    const p = parser({ budget_kind: 'max' }, NO_AMOUNT);
    await expect(p.parse('примерно до трёх тысяч', realView, rules, now)).rejects.toMatchObject({ code: 'budget-extraction' });
  });

  it('бюджета в тексте нет — вид «none» и сумма отсутствует дают бюджет по умолчанию', async () => {
    const p = parser({ budget_kind: 'none', size: 'S' }, NO_AMOUNT);
    const parsed = await p.parse('нежный букет, сюрприз', realView, rules, now);
    expect(parsed.budget.kind).toBe('none');
    expect(parsed.wish.budgetMaxKop).toBeGreaterThan(0);
  });
});
