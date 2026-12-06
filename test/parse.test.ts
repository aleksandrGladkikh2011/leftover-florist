import { describe, expect, it } from 'vitest';
import { loadRules, loadStockSeed } from '../src/data/load.js';
import { makeStockView } from '../src/pricing/stock-view.js';
import { validateProposal } from '../src/pricing/validate.js';
import type { Proposal, Species, StemLot } from '../src/domain/types.js';
import { DecisionApiError, type DecisionClient, type DecisionsRequest } from '../src/parse/decisions.js';
import {
  BUDGET_RANGES,
  BUDGET_STEP_RUB,
  OPEN_BUDGET_RANGE_KEY,
  DECISION_QUESTIONS,
  QUARTER_KEYS,
  budgetFromBucket,
  resolveBudgetFromAnswers,
} from '../src/parse/questions.js';
import { composeFromStock } from '../src/engine/compose.js';
import { ModelWishParser, WishParseError, parseContext } from '../src/parse/wish-parser.js';

/**
 * Тестовый двойник модели: отвечает подготовленными ответами вместо сети.
 * Настоящий разбор с OpenRouter проверяется отдельным e2e-прогоном.
 */
class FakeDecisionClient implements DecisionClient {
  asks = 0;

  constructor(
    private readonly overrides: Record<string, unknown> = {},
    private readonly failure?: Error,
  ) {}

  async ask(request: DecisionsRequest) {
    this.asks += 1;
    if (this.failure) throw this.failure;
    const answers: Record<string, unknown> = {};
    for (const [name, q] of Object.entries(request.questions)) {
      if (q.type === 'choice') {
        // У уточняющих бюджетных вопросов нет варианта «none»: по умолчанию берём первый бакет
        const fallback = name.startsWith('budget_fine_') ? Object.keys(q.criteria)[0] : 'none';
        answers[name] = { type: 'choice', choice: this.overrides[name] ?? fallback, confidence: 0.9 };
      } else {
        answers[name] = { type: 'noul', noul: this.overrides[name] ?? 0 };
      }
    }
    return { model: 'typesafe/test-decision-1', answers };
  }
}

const now = new Date('2026-12-05T20:00:00+03:00');
const rules = loadRules();
const stock = loadStockSeed(now);
const realView = makeStockView(stock.species, stock.lots, new Map(), now);

const BUDGET_3000 = {
  budget_kind: 'max',
  budget_range: 'b3000',
  budget_fine_b3000: 'f3000',
};

function parser(overrides: Record<string, unknown> = {}, failure?: Error) {
  const client = new FakeDecisionClient(overrides, failure);
  return { parser: new ModelWishParser(client), client };
}

describe('вопросы модели принятия решений', () => {
  it('виды и цвета вопросов строятся из фактического склада, бюджет и время — закрытыми вариантами', () => {
    const ctx = parseContext(realView, rules);
    const questions = DECISION_QUESTIONS(ctx);
    const names = Object.keys(questions);
    expect(names).toContain('budget_kind');
    expect(names).toContain('budget_range');
    for (const group of ctx.species) {
      expect(names).toContain(`species_want_${group.key}`);
      expect(names).toContain(`species_avoid_${group.key}`);
    }
    ctx.colors.forEach((color, i) => {
      expect(questions[`color_want_${i}`]).toMatchObject({ type: 'noul' });
      expect(JSON.stringify(questions[`color_avoid_${i}`])).toContain(color);
    });
    // бюджет: широкая корзина и уточнение шагом 500 ₽ в том же запросе
    for (const range of BUDGET_RANGES) {
      const fine = questions[`budget_fine_${range.key}`];
      expect(fine.type).toBe('choice');
      const buckets = Object.keys((fine as { criteria: Record<string, string> }).criteria).map((k) => Number(k.slice(1)));
      expect(buckets.length).toBeGreaterThan(0);
      buckets.forEach((from, i) => {
        expect(from % BUDGET_STEP_RUB).toBe(0);
        if (i > 0) expect(from - buckets[i - 1]).toBe(BUDGET_STEP_RUB);
      });
    }
    // до 12 000 ₽ точность 500 ₽, выше — открытая корзина
    const top = BUDGET_RANGES[BUDGET_RANGES.length - 1];
    const topBuckets = Object.keys((questions[`budget_fine_${top.key}`] as { criteria: Record<string, string> }).criteria).map((k) => Number(k.slice(1)));
    expect(topBuckets[0]).toBe(8000);
    expect(topBuckets[topBuckets.length - 1]).toBe(11500);
    expect(Object.keys((questions.budget_range as { criteria: Record<string, string> }).criteria)).toContain(OPEN_BUDGET_RANGE_KEY);
    // время: час 0–23 и четверть часа, без вариантов минут 0–59
    const hour = questions.deadline_hour as { type: string; criteria: Record<string, string> };
    expect(hour.type).toBe('choice');
    expect(Object.keys(hour.criteria)).toHaveLength(25); // none + 24 часа
    const quarter = questions.deadline_quarter as { criteria: Record<string, string> };
    expect(Object.keys(quarter.criteria).sort()).toEqual(['none', ...QUARTER_KEYS].sort());
    expect(quarter.criteria.q00).toBe('Минуты 00–14');
    expect(quarter.criteria.q45).toBe('Минуты 45–59');
    for (const q of Object.values(questions)) {
      if (q.type === 'choice') expect(Object.keys(q.criteria).length).toBeGreaterThan(1);
    }
  });

  it('широкие диапазоны и уточнения идут одним запросом: второй вызов модели не нужен', async () => {
    const { parser: p, client } = parser({ ...BUDGET_3000, size: 'S' });
    await p.parse('нежное до 3 000 ₽', realView, rules, now);
    expect(client.asks).toBe(1);
  });
});

describe('бюджет из корзин модели', () => {
  it('размер не назван — берётся по бюджету: 1 500 ₽ → S, без суммы → M; названный размер важнее', async () => {
    const small = await parser({ budget_kind: 'max', budget_range: 'b1500', budget_fine_b1500: 'f1500' }).parser.parse('учительнице до 1 500 ₽', realView, rules, now);
    expect(small.wish.size).toBe('S');
    expect(small.query.size).toBe('S');
    const noBudget = await parser({}).parser.parse('что-нибудь', realView, rules, now);
    expect(noBudget.wish.size).toBe('M');
    const named = await parser({ budget_kind: 'max', budget_range: 'b1500', budget_fine_b1500: 'f1500', size: 'L' }).parser.parse('большой до 1 500 ₽', realView, rules, now);
    expect(named.wish.size).toBe('L');
  });

  it('«до 1 500 ₽» допускает шаг точности, но сохраняет названный предел', async () => {
    const { parser: p } = parser({ budget_kind: 'max', budget_range: 'b1500', budget_fine_b1500: 'f1500' });
    const parsed = await p.parse('нежное до 1 500 ₽', realView, rules, now);
    expect(parsed.budget.kind).toBe('max');
    expect(parsed.budget.fromRub).toBe(1500);
    expect(parsed.wish.budgetMaxKop).toBe(175000);
    expect(parsed.recognized).toContain('бюджет до 1500 ₽');
  });

  it('явно названный бюджет 3 000 ₽ сохраняется без бюджета по умолчанию', async () => {
    const { parser: p } = parser(BUDGET_3000);
    const parsed = await p.parse('до 3 000 ₽', realView, rules, now);
    expect(parsed.wish.budgetMaxKop).toBe(325000);
    expect(parsed.budget.fromRub).toBe(3000);
    expect(parsed.budget.zero).toBeUndefined();
  });

  it('разговорная сумма «за тыщу» становится диапазоном около 1 000 ₽, а не нулём', async () => {
    const redIndex = parseContext(realView, rules).colors.indexOf('красный');
    expect(redIndex).toBeGreaterThanOrEqual(0);
    const { parser: p } = parser({
      budget_kind: 'about',
      budget_range: 'b0',
      budget_fine_b0: 'f1000',
      [`color_want_${redIndex}`]: 0.97,
    });
    const parsed = await p.parse('красный за тыщу', realView, rules, now);
    expect(parsed.budget.kind).toBe('about');
    expect(parsed.budget.fromRub).toBe(1000);
    expect(parsed.wish.budgetMaxKop).toBe(125000);
    expect(parsed.query.includeColors).toContain('красный');
  });

  it('«денег ноль» — явный ноль, а не отсутствие бюджета', async () => {
    const { parser: p } = parser({ budget_range: 'zero' });
    const parsed = await p.parse('фиолетовый, денег ноль', realView, rules, now);
    expect(parsed.budget.zero).toBe(true);
    expect(parsed.wish.budgetMaxKop).toBe(0);
    const res = composeFromStock(parsed.wish, parsed.query, realView, rules);
    expect(res.proposals).toEqual([]);
  });

  it('суммы нет — бюджет по умолчанию, и это отличается от нуля', async () => {
    const { parser: p } = parser({ size: 'S' });
    const parsed = await p.parse('нежный букет, сюрприз', realView, rules, now);
    expect(parsed.budget.kind).toBe('none');
    expect(parsed.budget.zero).toBeUndefined();
    expect(parsed.wish.budgetMaxKop).toBeGreaterThan(rules.pricing.minPrice);
  });

  it('тип ограничения назван, а сумма нет — ошибка, а не бюджет по умолчанию', async () => {
    const { parser: p } = parser({ budget_kind: 'max' });
    await expect(p.parse('не дороже, чем обычно', realView, rules, now)).rejects.toMatchObject({
      name: 'WishParseError',
      code: 'budget',
    });
  });

  it('сумма названа, а тип ограничения нет — ошибка', async () => {
    const { parser: p } = parser({ budget_range: 'b3000', budget_fine_b3000: 'f3000' });
    await expect(p.parse('примерно три тысячи', realView, rules, now)).rejects.toMatchObject({ code: 'budget' });
  });

  it('широкий диапазон без уточнения — ошибка разбора', async () => {
    const { parser: p } = parser({ ...BUDGET_3000, budget_fine_b3000: 'none' });
    await expect(p.parse('до 3 000 ₽', realView, rules, now)).rejects.toMatchObject({ code: 'budget' });
  });

  it('корзины 8000–12000 уточняются шагом 500 ₽, выше — одна открытая', () => {
    const fine = resolveBudgetFromAnswers({
      budget_kind: { type: 'choice', choice: 'max' },
      budget_range: { type: 'choice', choice: 'b8000' },
      budget_fine_b8000: { type: 'choice', choice: 'f11500' },
    });
    expect(fine.budgetMaxKop).toBe(1175000);
    const open = resolveBudgetFromAnswers({
      budget_kind: { type: 'choice', choice: 'about' },
      budget_range: { type: 'choice', choice: OPEN_BUDGET_RANGE_KEY },
    });
    expect(open.fromRub).toBe(12000);
    expect(open.budgetMaxKop).toBe(1225000);
  });

  it('около N — это N ± 250 ₽: тысяча даёт потолок 1 250 ₽', () => {
    expect(budgetFromBucket('about', 1000, 1500).budgetMaxKop).toBe(125000);
    expect(budgetFromBucket('about', 3000, 3500).budgetMaxKop).toBe(325000);
    expect(budgetFromBucket('about', 8000, 8500).budgetMaxKop).toBe(825000);
    // «до» допускает ещё 250 ₽, «от» сохраняет прежний запас
    expect(budgetFromBucket('max', 1500, 2000).budgetMaxKop).toBe(175000);
    expect(budgetFromBucket('min', 1500, 2000).budgetMaxKop).toBe(230000);
  });

  it('невалидный ответ бюджета — явная ошибка', () => {
    expect(() => resolveBudgetFromAnswers({ budget_kind: { type: 'choice', choice: 'max' }, budget_range: { type: 'choice', choice: 'b3000' }, budget_fine_b3000: { type: 'choice', choice: 'f999' } })).toThrow();
  });
});

describe('срок с точностью до 15 минут', () => {
  it('явные 8:30 завтра сохраняются в московском времени', async () => {
    const { parser: p } = parser({
      ...BUDGET_3000,
      size: 'S',
      palette: 'нежная',
      mood: 'tender',
      occasion: 'teacher',
      deadline_day: 'tomorrow',
      deadline_hour: 'hour8',
      deadline_quarter: 'q30',
    });
    const parsed = await p.parse('Учительнице к 8:30 завтра, что-то нежное, до 3 000 ₽', realView, rules, now);
    expect(parsed.wish.deadline).toBe('2026-12-06T05:30:00.000Z');
    expect(parsed.recognized.join(' ')).toContain('06.12, 08:30');
  });

  it('8:40 попадает в четверть 30–44 и становится 8:30, а не 8:45', async () => {
    const { parser: p } = parser({
      ...BUDGET_3000,
      deadline_day: 'tomorrow',
      deadline_hour: 'hour8',
      deadline_quarter: 'q30',
    });
    const parsed = await p.parse('Маме завтра к 8:40, до 3 000 ₽', realView, rules, now);
    expect(parsed.wish.deadline).toBe('2026-12-06T05:30:00.000Z');
  });

  it('«полвосьмого» — это 7:30, «без пятнадцати восемь» — 7:45', async () => {
    const half = parser({ ...BUDGET_3000, deadline_day: 'tomorrow', deadline_hour: 'hour7', deadline_quarter: 'q30' });
    const halfParsed = await half.parser.parse('завтра к полвосьмого, до 3 000 ₽', realView, rules, now);
    expect(halfParsed.wish.deadline).toBe('2026-12-06T04:30:00.000Z');

    const quarter = parser({ ...BUDGET_3000, deadline_day: 'tomorrow', deadline_hour: 'hour7', deadline_quarter: 'q45' });
    const quarterParsed = await quarter.parser.parse('завтра без пятнадцати восемь, до 3 000 ₽', realView, rules, now);
    expect(quarterParsed.wish.deadline).toBe('2026-12-06T04:45:00.000Z');
  });

  it('час без минут ставится на :00', async () => {
    const { parser: p } = parser({ ...BUDGET_3000, deadline_day: 'tomorrow', deadline_hour: 'hour8' });
    const parsed = await p.parse('завтра к восьми, до 3 000 ₽', realView, rules, now);
    expect(parsed.wish.deadline).toBe('2026-12-06T05:00:00.000Z');
  });

  it('время без дня ставится сегодня, если оно ещё впереди в Москве', async () => {
    const { parser: p } = parser({ ...BUDGET_3000, deadline_hour: 'hour8', deadline_quarter: 'q30' });
    const parsed = await p.parse('к 08:30, до 3 000 ₽', realView, rules, new Date('2026-12-05T04:00:00.000Z'));
    expect(parsed.wish.deadline).toBe('2026-12-05T05:30:00.000Z');
  });

  it('время без дня переносится на завтра, если сегодня оно уже прошло в Москве', async () => {
    const { parser: p } = parser({ ...BUDGET_3000, deadline_hour: 'hour8', deadline_quarter: 'q30' });
    const parsed = await p.parse('к 08:30, до 3 000 ₽', realView, rules, new Date('2026-12-05T06:00:00.000Z'));
    expect(parsed.wish.deadline).toBe('2026-12-06T05:30:00.000Z');
  });

  it('день без названного часа сохраняется без выдуманного времени', async () => {
    const { parser: p } = parser({ ...BUDGET_3000, deadline_day: 'tomorrow' });
    const parsed = await p.parse('завтра, до 3 000 ₽', realView, rules, now);
    expect(parsed.wish.deadline).toBe('2026-12-06');
    expect(parsed.recognized.join(' ')).toContain('срок 06.12');
    expect(parsed.recognized.join(' ')).not.toContain('12:00');
  });

  it('время суток без названного часа сохраняет срок только как день', async () => {
    const { parser: p } = parser({
      ...BUDGET_3000,
      occasion: 'date',
      mood: 'romantic',
      deadline_day: 'today',
      deadline_hour: 'none',
    });
    const parsed = await p.parse('На свидание сегодня вечером, романтично, до 3 000 ₽', realView, rules, now);
    expect(parsed.wish.deadline).toBe('2026-12-05');
    expect(parsed.recognized.join(' ')).toContain('срок 05.12');
    expect(parsed.recognized.join(' ')).not.toContain('19:00');
  });

  it('час вне 0–23 — ошибка разбора', async () => {
    const { parser: p } = parser({ ...BUDGET_3000, deadline_day: 'today', deadline_hour: 'hour25' });
    await expect(p.parse('сегодня к 25 часам', realView, rules, now)).rejects.toMatchObject({ code: 'invalid-response' });
  });
});

describe('виды и цвета', () => {
  const species: Species[] = [
    { id: 'rose', name: 'Роза', role: 'focal', vaseLifeDays: 8 },
    { id: 'lily', name: 'Лилия', role: 'focal', vaseLifeDays: 9 },
    { id: 'gerbera', name: 'Гербера', role: 'focal', vaseLifeDays: 8 },
    { id: 'eustoma', name: 'Эустома', role: 'secondary', vaseLifeDays: 12 },
    { id: 'gypsophila', name: 'Гипсофила', role: 'filler', vaseLifeDays: 10 },
    { id: 'eucalyptus', name: 'Эвкалипт', role: 'greenery', vaseLifeDays: 14 },
  ];
  const lots: StemLot[] = [
    { id: 'L01', speciesId: 'rose', color: 'красный', colorFamily: 'красный', hex: '#B3122E', lengthCm: 60, receivedAt: now.toISOString(), qty: 9, costKop: 12000 },
    { id: 'L02', speciesId: 'lily', color: 'белый', colorFamily: 'белый', hex: '#F6F2EA', lengthCm: 60, receivedAt: now.toISOString(), qty: 9, costKop: 12000 },
    { id: 'L03', speciesId: 'gerbera', color: 'розовый', colorFamily: 'розовый', hex: '#E7A6B7', lengthCm: 60, receivedAt: now.toISOString(), qty: 9, costKop: 9000 },
    { id: 'L04', speciesId: 'eustoma', color: 'сиреневый', colorFamily: 'сиреневый', hex: '#C9B6E4', lengthCm: 50, receivedAt: now.toISOString(), qty: 9, costKop: 9000 },
    { id: 'L05', speciesId: 'gypsophila', color: 'белый', colorFamily: 'белый', hex: '#F3F1EA', lengthCm: 50, receivedAt: now.toISOString(), qty: 9, costKop: 5000 },
    { id: 'L06', speciesId: 'eucalyptus', color: 'серо-зелёный', colorFamily: 'серо-зелёный', hex: '#9DB3A3', lengthCm: 60, receivedAt: now.toISOString(), qty: 9, costKop: 7000 },
  ];
  const view = makeStockView(species, lots, new Map(), now);

  it('«без лилий» исключает вид целиком', async () => {
    const { parser: p } = parser({ ...BUDGET_3000, size: 'S', species_avoid_lily: 0.96 });
    const parsed = await p.parse('небольшой букет, без лилий, до 3 000 ₽', view, rules, now);
    expect(parsed.query.excludedSpeciesIds).toEqual(['lily']);
    expect(parsed.wish.exclude).toContain('лилия');

    const lilyProposal: Proposal = {
      name: 'С лилией',
      idea: 'проверка',
      palette: 'нежная',
      lines: [
        { lotId: 'L02', qty: 3, role: 'focal' },
        { lotId: 'L04', qty: 2, role: 'secondary' },
        { lotId: 'L06', qty: 2, role: 'greenery' },
      ],
    };
    const check = validateProposal(lilyProposal, parsed.wish, view, rules);
    expect(check.ok).toBe(false);
    expect(check.errors.join(' ')).toContain('без');
  });

  it('розовая гербера остаётся, когда покупатель просит без роз', async () => {
    const { parser: p } = parser({ ...BUDGET_3000, size: 'S', species_avoid_rose: 0.97 });
    const parsed = await p.parse('небольшой букет без роз, до 3 000 ₽', view, rules, now);
    expect(parsed.query.excludedSpeciesIds).toEqual(['rose']);
    expect(parsed.wish.exclude).toContain('роза');

    const gerberaProposal: Proposal = {
      name: 'С розовой герберой',
      idea: 'проверка',
      palette: 'нежная',
      lines: [
        { lotId: 'L03', qty: 3, role: 'focal' },
        { lotId: 'L04', qty: 2, role: 'secondary' },
        { lotId: 'L06', qty: 2, role: 'greenery' },
      ],
    };
    const check = validateProposal(gerberaProposal, parsed.wish, view, rules);
    expect(check.errors.filter((e) => e.includes('без'))).toEqual([]);
  });
});

describe('ошибки модели', () => {
  it('недоступная модель — явная ошибка, эвристики нет', async () => {
    const { parser: p } = parser({}, new DecisionApiError('/api/alpha/decisions: HTTP 503', 503));
    await expect(p.parse('нежное до 3 000 ₽', realView, rules, now)).rejects.toMatchObject({
      name: 'WishParseError',
      code: 'model-unavailable',
    });
  });

  it('ответ вне перечисленных вариантов — ошибка разбора', async () => {
    const { parser: p } = parser({ ...BUDGET_3000, size: 'XL' });
    await expect(p.parse('огромный букет до 3 000 ₽', realView, rules, now)).rejects.toMatchObject({
      code: 'invalid-response',
    });
  });

  it('модель молчит об одном из вопросов — ошибка, а не «не указано»', async () => {
    const client: DecisionClient = {
      async ask() {
        return { model: 'typesafe/test-decision-1', answers: { size: { type: 'choice', choice: 'S', confidence: 0.9 } } };
      },
    };
    await expect(new ModelWishParser(client).parse('до 3 000 ₽', realView, rules, now)).rejects.toBeInstanceOf(WishParseError);
  });
});
