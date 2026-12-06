import { describe, expect, it } from 'vitest';
import { loadRules, loadStockSeed } from '../src/data/load.js';
import { makeStockView } from '../src/pricing/stock-view.js';
import { validateProposal } from '../src/pricing/validate.js';
import type { Proposal } from '../src/domain/types.js';
import { DecisionApiError, type DecisionClient, type DecisionsRequest } from '../src/parse/decisions.js';
import { budgetFromBucket, type ParseContext } from '../src/parse/questions.js';
import { parseContext, ModelWishParser, WishParseError } from '../src/parse/wish-parser.js';
import { refinementQuestions, STEP_BUDGET_KOP, type ActiveFilters } from '../src/parse/refine.js';
import { composeFromStock } from '../src/engine/compose.js';

/**
 * Тестовый двойник модели: отвечает подготовленными ответами вместо сети.
 * Настоящий поход в OpenRouter проверяется отдельным e2e-прогоном.
 */
class ScriptedClient implements DecisionClient {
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
        // «none» есть у всех вопросов уточнения; у бюджетных уточнений его нет — берём первый бакет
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
const view = makeStockView(stock.species, stock.lots, new Map(), now);
const ctx = parseContext(view, rules);

const producer = (overrides: Record<string, unknown> = {}, failure?: Error) => {
  const client = new ScriptedClient(overrides, failure);
  return { parser: new ModelWishParser(client), client };
};

/** Диалог, в котором покупатель уже назвал размер S, нежное настроение и бюджет до 3 000 ₽. */
function current(): ActiveFilters {
  const budget = budgetFromBucket('max', 3000, 3500);
  return {
    wish: { text: 'нежный букет до 3 000 ₽', size: 'S', budgetMaxKop: budget.budgetMaxKop, exclude: [] },
    query: {
      size: 'S',
      density: 'airy',
      colorScheme: 'any',
      mood: 'tender',
      shape: 'round',
      includeColors: [],
      excludeColors: [],
      requiredSpeciesGroups: [],
      excludedSpeciesIds: [],
    },
    budget,
  };
}

const roseGroup = (from: ParseContext) => from.species.find((g) => g.speciesId === 'rose')!;
const tulipGroup = (from: ParseContext) => from.species.find((g) => g.speciesId === 'tulip')!;

describe('вопросы уточнения фильтров', () => {
  it('спрашивают каждый фильтр отдельно и дают ответ «не назван»', () => {
    const questions = refinementQuestions(ctx);
    expect(questions.size.type).toBe('choice');
    expect(Object.keys((questions.size as { criteria: Record<string, string> }).criteria)).toEqual(
      expect.arrayContaining(['none', 'S', 'M', 'L']),
    );
    expect(Object.keys((questions.mood as { criteria: Record<string, string> }).criteria)).toEqual(
      expect.arrayContaining(['none', 'tender', 'bright', 'romantic']),
    );
    const direction = questions.budget_direction as { criteria: Record<string, string> };
    expect(Object.keys(direction.criteria)).toEqual(['none', 'more', 'less']);
    // бюджет спрашивается тем же каскадом: явная сумма должна перебивать «дороже/дешевле»
    for (const name of ['budget_kind', 'budget_range', 'budget_fine_b3000']) expect(questions[name]).toBeDefined();
    for (const group of ctx.species) {
      const q = questions[`species_set_${group.key}`] as { criteria: Record<string, string> };
      expect(Object.keys(q.criteria)).toEqual(['none', 'want', 'only', 'avoid', 'clear']);
    }
    ctx.colors.forEach((color, i) => {
      const q = questions[`color_set_${i}`] as { criteria: Record<string, string> };
      expect(JSON.stringify(q)).toContain(color);
      expect(Object.keys(q.criteria)).toEqual(['none', 'want', 'avoid', 'clear']);
    });
  });

  it('уточнение — один запрос к модели', async () => {
    const { parser, client } = producer({ size: 'M' });
    await parser.refine('побольше', current(), view, rules);
    expect(client.asks).toBe(1);
  });
});

describe('уточнение меняет только названные поля', () => {
  it('ничего не названо — фильтры остаются прежними', async () => {
    const { parser } = producer();
    const before = current();
    const refined = await parser.refine('спасибо, посмотрю', before, view, rules);
    expect(refined.recognized).toEqual([]);
    expect(refined.wish).toEqual(before.wish);
    expect(refined.query).toEqual(before.query);
    expect(refined.budget).toEqual(before.budget);
  });

  it('размер меняется, настроение и бюджет остаются', async () => {
    const { parser } = producer({ size: 'M' });
    const refined = await parser.refine('побольше', current(), view, rules);
    expect(refined.wish.size).toBe('M');
    expect(refined.query.size).toBe('M');
    expect(refined.query.mood).toBe('tender');
    expect(refined.wish.budgetMaxKop).toBe(325000);
    expect(refined.recognized).toContain('размер M');
  });

  it('настроение меняется, размер и бюджет остаются', async () => {
    const { parser } = producer({ mood: 'bright' });
    const refined = await parser.refine('поярче', current(), view, rules);
    expect(refined.query.mood).toBe('bright');
    expect(refined.wish.size).toBe('S');
    expect(refined.query.size).toBe('S');
    expect(refined.wish.budgetMaxKop).toBe(325000);
    expect(refined.recognized).toContain('настроение bright');
  });

  it('новое настроение меняет сам подбор, а не только подпись', async () => {
    const tender = await producer({ mood: 'tender' }).parser.refine('нежнее', current(), view, rules);
    const bright = await producer({ mood: 'bright' }).parser.refine('поярче', current(), view, rules);
    const tenderLines = composeFromStock(tender.wish, tender.query, view, rules).proposals.map((p) =>
      p.lines.map((l) => l.lotId).join(','),
    );
    const brightLines = composeFromStock(bright.wish, bright.query, view, rules).proposals.map((p) =>
      p.lines.map((l) => l.lotId).join(','),
    );
    expect(tenderLines.length).toBeGreaterThan(0);
    expect(brightLines.length).toBeGreaterThan(0);
    expect(brightLines).not.toEqual(tenderLines);
  });
});

describe('бюджет: дороже, дешевле и явная сумма', () => {
  it('«дороже» без суммы — один шаг 500 ₽, допуск ±250 ₽ не меняется', async () => {
    const { parser } = producer({ budget_direction: 'more' });
    const before = current();
    const refined = await parser.refine('подороже', before, view, rules);
    expect(refined.wish.budgetMaxKop).toBe(before.wish.budgetMaxKop + STEP_BUDGET_KOP);
    expect(refined.wish.budgetMaxKop).toBe(375000);
    expect(refined.budget).toMatchObject({ kind: 'max', fromRub: 3750, budgetMaxKop: 375000 });
    expect(refined.query.mood).toBe('tender');
    expect(refined.wish.size).toBe('S');
  });

  it('«дешевле» без суммы — один шаг 500 ₽ вниз', async () => {
    const { parser } = producer({ budget_direction: 'less' });
    const refined = await parser.refine('подешевле', current(), view, rules);
    expect(refined.wish.budgetMaxKop).toBe(275000);
    expect(refined.budget).toMatchObject({ kind: 'max', fromRub: 2750 });
  });

  it('явная сумма перебивает направление и разбирается прежним каскадом', async () => {
    const { parser } = producer({
      budget_direction: 'less',
      budget_kind: 'max',
      budget_range: 'b5000',
      budget_fine_b5000: 'f5000',
    });
    const refined = await parser.refine('дешевле, до 5 000 ₽', current(), view, rules);
    expect(refined.budget).toMatchObject({ kind: 'max', fromRub: 5000, budgetMaxKop: 525000 });
    expect(refined.wish.budgetMaxKop).toBe(525000);
  });

  it('ноль в уточнении — явный ноль, подбор пуст', async () => {
    const { parser } = producer({ budget_kind: 'max', budget_range: 'zero' });
    const refined = await parser.refine('денег нет', current(), view, rules);
    expect(refined.wish.budgetMaxKop).toBe(0);
    expect(composeFromStock(refined.wish, refined.query, view, rules).proposals).toEqual([]);
  });

  it('направление без суммы и без суммы вообще не превращается в бюджет по умолчанию', async () => {
    const { parser } = producer({ budget_direction: 'less' });
    const before = current();
    const refined = await parser.refine('дешевле', before, view, rules);
    expect(refined.wish.budgetMaxKop).toBeLessThan(before.wish.budgetMaxKop);
    expect(refined.wish.budgetMaxKop).not.toBe(500000);
  });
});

describe('ограничения: добавить, снять, оставить только', () => {
  it('«без роз» добавляет запрет и не теряет прежний запрет на тюльпаны', async () => {
    const before = current();
    before.wish.exclude = [tulipGroup(ctx).label];
    before.query.excludedSpeciesIds = ['tulip'];

    const { parser } = producer({ species_set_rose: 'avoid' });
    const refined = await parser.refine('без роз, пожалуйста', before, view, rules);
    expect(refined.query.excludedSpeciesIds.sort()).toEqual(['rose', 'tulip']);
    expect(refined.wish.exclude.sort()).toEqual([roseGroup(ctx).label, tulipGroup(ctx).label].sort());
    // Прежние размер, настроение и бюджет не тронуты
    expect(refined.wish.size).toBe('S');
    expect(refined.query.mood).toBe('tender');
    expect(refined.wish.budgetMaxKop).toBe(325000);
  });

  it('«можно розы» снимает прежний запрет и оставляет остальные', async () => {
    const before = current();
    before.wish.exclude = [roseGroup(ctx).label, tulipGroup(ctx).label];
    before.query.excludedSpeciesIds = ['rose', 'tulip'];

    const { parser } = producer({ species_set_rose: 'clear' });
    const refined = await parser.refine('розы можно', before, view, rules);
    expect(refined.query.excludedSpeciesIds).toEqual(['tulip']);
    expect(refined.wish.exclude).toEqual([tulipGroup(ctx).label]);
  });

  it('добавленный запрет действительно убирает вид из подбора', async () => {
    const { parser } = producer({ species_set_rose: 'avoid' });
    const refined = await parser.refine('без роз', current(), view, rules);
    const res = composeFromStock(refined.wish, refined.query, view, rules);
    expect(res.proposals.length).toBeGreaterThan(0);
    for (const p of res.proposals) {
      for (const line of p.lines) {
        const speciesId = view.lots.get(line.lotId)!.speciesId;
        expect(['rose', 'rose_spray']).not.toContain(speciesId);
      }
    }
  });

  it('«только розы» требует розы и исключает остальные виды, а не только требует розу', async () => {
    const { parser } = producer({ species_set_rose: 'only' });
    const refined = await parser.refine('только розы', current(), view, rules);

    const rose = roseGroup(ctx);
    expect(refined.query.requiredSpeciesGroups).toEqual([rose.lotIds]);
    const others = ctx.species.filter((g) => g.speciesId !== 'rose').map((g) => g.speciesId);
    expect(refined.query.excludedSpeciesIds.sort()).toEqual(others.sort());
    expect(refined.wish.exclude).toEqual(expect.arrayContaining(ctx.species.filter((g) => g.speciesId !== 'rose').map((g) => g.label)));

    // Состав с другим видом теперь не проходит проверку мастерской
    const withGerbera: Proposal = {
      name: 'С герберой',
      idea: 'проверка',
      palette: 'по остаткам',
      lines: [
        { lotId: 'L08', qty: 3, role: 'focal' },
        { lotId: 'L10', qty: 2, role: 'secondary' },
        { lotId: 'L20', qty: 2, role: 'greenery' },
      ],
    };
    const rejected = validateProposal(withGerbera, refined.wish, view, rules);
    expect(rejected.ok).toBe(false);
    expect(rejected.errors.join(' ')).toContain('без');

    // Под правилами мастерской монобукет из одних роз не проходит (нужны второстепенные и зелень):
    // честный отказ вместо тихой подмены состава
    expect(composeFromStock(refined.wish, refined.query, view, rules).proposals).toEqual([]);
  });

  it('снятие запрета возвращает вид в подбор', async () => {
    const before = current();
    before.wish.exclude = [roseGroup(ctx).label];
    before.query.excludedSpeciesIds = ['rose'];
    const { parser } = producer({ species_set_rose: 'clear' });
    const refined = await parser.refine('розы можно', before, view, rules);
    expect(refined.query.excludedSpeciesIds).toEqual([]);
    expect(validateProposal({ name: 'Проверка', idea: '', palette: 'по остаткам', lines: [{ lotId: 'L03', qty: 1, role: 'focal' }] }, refined.wish, view, rules).errors.join(' ')).not.toContain('покупатель просил без');
  });

  it('цвет меняется отдельно от видов', async () => {
    const red = ctx.colors.indexOf('красный');
    expect(red).toBeGreaterThanOrEqual(0);
    const { parser } = producer({ [`color_set_${red}`]: 'want' });
    const refined = await parser.refine('добавь красного', current(), view, rules);
    expect(refined.query.includeColors).toEqual(['красный']);
    expect(refined.query.excludedSpeciesIds).toEqual([]);
    // Цвет «хочу» — не запрет: в wish.exclude попадают только исключения
    expect(refined.wish.exclude).toEqual([]);
    expect(refined.wish.size).toBe('S');
  });
});

describe('ошибки уточнения', () => {
  it('недоступная модель — явная ошибка, фильтры не подменяются', async () => {
    const { parser } = producer({}, new DecisionApiError('/api/alpha/decisions: HTTP 503', 503));
    await expect(parser.refine('подороже', current(), view, rules)).rejects.toMatchObject({
      name: 'WishParseError',
      code: 'model-unavailable',
    });
  });

  it('модель молчит о вопросе — ошибка, а не «ничего не менять»', async () => {
    const client: DecisionClient = {
      async ask() {
        return { model: 'typesafe/test-decision-1', answers: { size: { type: 'choice', choice: 'M', confidence: 0.9 } } };
      },
    };
    await expect(new ModelWishParser(client).refine('побольше', current(), view, rules)).rejects.toBeInstanceOf(WishParseError);
  });

  it('ответ вне перечисленных вариантов — ошибка разбора', async () => {
    const { parser } = producer({ budget_direction: 'cheaper' });
    await expect(parser.refine('дешевле', current(), view, rules)).rejects.toMatchObject({ code: 'invalid-response' });
  });

  it('согласованность ответов бюджета проверяется и при уточнении', async () => {
    const { parser } = producer({ budget_kind: 'max' });
    await expect(parser.refine('дороже', current(), view, rules)).rejects.toMatchObject({ code: 'budget' });
  });
});
