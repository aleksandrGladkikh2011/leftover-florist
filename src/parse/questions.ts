/**
 * Закрытые вопросы модели принятия решений и детерминированный перевод её ответов
 * в параметры подборщика (протокол прототипа: buildParseRequest + mapParseAnswers).
 *
 * Модель выбирает варианты и отвечает «да/нет», но не пишет параметры сама:
 * любой её ответ либо назван в перечисленных вариантах, либо разбор считается неудачным.
 * Вопросы о видах и цветах строятся из фактического склада проекта.
 */

import { z } from 'zod';
import type { Rules, Size, Wish } from '../domain/types.js';
import type { EngineQuery } from '../engine/compose.js';

/** Порог уверенности выбора: ниже — считаем, что вариант не назван. */
const MIN_CONFIDENCE = 0.5;
/** Порог вероятности для «да/нет»: ниже — считаем, что признак не назван. */
const NOUL_THRESHOLD = 0.8;

export type BudgetKind = 'none' | 'max' | 'min' | 'about';

export interface ParseContext {
  /** виды склада: одна группа — один вид, lotIds — его партии */
  species: { key: string; label: string; speciesId: string; lotIds: string[] }[];
  /** фактические цвета партий */
  colors: string[];
  /** палитры правил флориста */
  palettes: string[];
}

export const DECISION_QUESTIONS = (ctx: ParseContext) => {
  const questions: Record<string, import('./decisions.js').DecisionQuestion> = {
    budget_kind: {
      type: 'choice',
      instructions: 'Как в тексте названа цена букета в рублях',
      criteria: {
        none: 'Цена или бюджет не упоминаются',
        max: 'Верхняя граница: до, не дороже, не больше, максимум, в пределах',
        min: 'Нижняя граница: от, не дешевле, не меньше, минимум',
        about: 'Примерная цена: около, примерно, в районе, или просто сумма без «до» и «от»',
      },
    },
    size: {
      type: 'choice',
      instructions: 'Размер букета',
      criteria: {
        none: 'Размер не указан',
        S: 'Маленький, небольшой, скромный букет, букетик, комплимент',
        M: 'Средний букет',
        L: 'Большой, пышный, роскошный букет, охапка',
      },
    },
    density: {
      type: 'choice',
      instructions: 'Плотность букета',
      criteria: {
        none: 'Плотность не указана',
        airy: 'Воздушный, лёгкий, свободный букет',
        compact: 'Плотный, тугой, собранный букет',
      },
    },
    mood: {
      type: 'choice',
      instructions: 'Настроение букета',
      criteria: {
        none: 'Настроение не указано',
        spring: 'Весенний',
        tender: 'Нежный, пастельный',
        bright: 'Яркий, сочный',
        classic: 'Классический, строгий',
        warm: 'Тёплый, осенний, тёплые оттенки',
        romantic: 'Романтичный, для любимой, на свидание',
      },
    },
    color_scheme: {
      type: 'choice',
      instructions: 'Сочетание цветов в букете',
      criteria: {
        none: 'Сочетание не указано',
        monochrome: 'Однотонный, все цветы одного цвета',
        analogous: 'Близкие соседние оттенки, плавный переход',
        complementary: 'Контрастный, противоположные цвета',
        triad: 'Разноцветный, пёстрый из трёх разных цветов',
      },
    },
    shape: {
      type: 'choice',
      instructions: 'Форма букета',
      criteria: {
        none: 'Форма не указана',
        round: 'Круглый, купол, шар',
        triangle: 'Треугольный, вытянутый вверх',
        crescent: 'Асимметричный полумесяцем, каскад',
        free: 'Свободный, садовый, растрёпанный',
      },
    },
    palette: {
      type: 'choice',
      instructions: 'Палитра магазина, если покупатель её называет',
      criteria: { none: 'Палитра не названа', ...Object.fromEntries(ctx.palettes.map((p) => [p, `Палитра «${p}»`])) },
    },
    occasion: {
      type: 'choice',
      instructions: 'Повод, для которого покупают букет',
      criteria: {
        none: 'Повод не указан',
        date: 'Свидание, для любимой',
        birthday: 'День рождения',
        teacher: 'Учителю, 1 сентября',
        mother: 'Маме, для мамы',
        colleague: 'Коллеге, для коллеги',
        wedding: 'Свадьба',
        apology: 'Извинение, прости',
        march8: '8 марта',
      },
    },
    deadline_day: {
      type: 'choice',
      instructions: 'На какой день нужен букет',
      criteria: {
        none: 'Срок не указан',
        today: 'Сегодня',
        tomorrow: 'Завтра',
        day_after: 'Послезавтра',
      },
    },
    deadline_slot: {
      type: 'choice',
      instructions: 'К какому времени дня нужен букет',
      criteria: {
        none: 'Время не указано',
        morning: 'Утро, до 12 часов',
        afternoon: 'День, с 12 до 17 часов',
        evening: 'Вечер, после 17 часов',
      },
    },
  };
  for (const group of ctx.species) {
    questions[`species_want_${group.key}`] = {
      type: 'noul',
      instructions: `Покупатель хочет, чтобы в букете были ${group.label}?`,
    };
    questions[`species_avoid_${group.key}`] = {
      type: 'noul',
      instructions: `Покупатель просит обойтись без этих цветов: ${group.label} (без них, только не они, не надо)?`,
    };
  }
  ctx.colors.forEach((color, i) => {
    questions[`color_want_${i}`] = {
      type: 'noul',
      instructions: `Покупатель хочет, чтобы цветы в букете были цвета «${color}»?`,
    };
    questions[`color_avoid_${i}`] = {
      type: 'noul',
      instructions: `Покупатель просит обойтись без цвета «${color}» в букете (без него, только не он, не надо)?`,
    };
  });
  return questions;
};

/** Вид бюджетного ограничения: число рублей спрашивает Extractions, вид — Decisions. */
export function pickBudgetKind(answers: Record<string, unknown>): BudgetKind {
  return (choice(answers, 'budget_kind', ['max', 'min', 'about']) as BudgetKind | null) ?? 'none';
}

export const CHOICE_KEY = z.string().min(1);
const ChoiceAnswerSchema = z.object({ type: z.literal('choice'), choice: CHOICE_KEY, confidence: z.number().optional() });
const NoulAnswerSchema = z.object({ type: z.literal('noul'), noul: z.number().min(0).max(1) });

export class InvalidParseResponse extends Error {
  constructor(
    message: string,
    readonly question?: string,
  ) {
    super(message);
    this.name = 'InvalidParseResponse';
  }
}

export interface ResolvedBudget {
  kind: BudgetKind;
  budgetMaxKop: number;
  /** Названное в тексте число рублей, если его вернула модель извлечения */
  valueRub?: number;
  extractionModel?: string;
}

export interface MappedParameters {
  wish: Wish;
  query: EngineQuery;
  recognized: string[];
  budget: ResolvedBudget;
}

function choice(answers: Record<string, unknown>, name: string, allowed: string[]): string | null {
  const raw = answers[name];
  if (raw === undefined) throw new InvalidParseResponse(`Модель не ответила на вопрос ${name}`, name);
  const parsed = ChoiceAnswerSchema.safeParse(raw);
  if (!parsed.success) throw new InvalidParseResponse(`Ответ на вопрос ${name} не выбор варианта`, name);
  // «none» — вариант «не указано»: он есть в каждом вопросе о признаке
  if (parsed.data.choice === 'none') return null;
  if (!allowed.includes(parsed.data.choice)) {
    throw new InvalidParseResponse(`Ответ на вопрос ${name} вне перечисленных вариантов: ${parsed.data.choice}`, name);
  }
  if (parsed.data.confidence !== undefined && parsed.data.confidence < MIN_CONFIDENCE) return null;
  return parsed.data.choice;
}

function noul(answers: Record<string, unknown>, name: string): number {
  const raw = answers[name];
  if (raw === undefined) throw new InvalidParseResponse(`Модель не ответила на вопрос ${name}`, name);
  const parsed = NoulAnswerSchema.safeParse(raw);
  if (!parsed.success) throw new InvalidParseResponse(`Ответ на вопрос ${name} не «да/нет»`, name);
  return parsed.data.noul;
}

/** «Хочу» против «не надо»: побеждает большая вероятность, иначе признак не назван. */
function verdict(want: number, avoid: number): 'want' | 'avoid' | null {
  if (avoid >= NOUL_THRESHOLD && avoid >= want) return 'avoid';
  if (want >= NOUL_THRESHOLD) return 'want';
  return null;
}

const OCCASION_LABEL: Record<string, string> = {
  date: 'свидание',
  birthday: 'день рождения',
  teacher: 'учителю',
  mother: 'маме',
  colleague: 'коллеге',
  wedding: 'свадьба',
  apology: 'извинение',
  march8: '8 марта',
};

const SLOT_HOUR = { morning: 9, afternoon: 14, evening: 19 } as const;

const MSK_OFFSET_MS = 3 * 60 * 60 * 1000;

/** Дата слота в московском времени: срок в правилах считается днями, а не минутами. */
export function deadlineIso(day: string | null, slot: string | null, now: Date): string | undefined {
  if (!day) return undefined;
  const offset = day === 'today' ? 0 : day === 'tomorrow' ? 1 : 2;
  const hour = slot && slot in SLOT_HOUR ? SLOT_HOUR[slot as keyof typeof SLOT_HOUR] : 12;
  const msk = new Date(now.getTime() + MSK_OFFSET_MS);
  const wall = Date.UTC(msk.getUTCFullYear(), msk.getUTCMonth(), msk.getUTCDate() + offset, hour, 0, 0);
  return new Date(wall - MSK_OFFSET_MS).toISOString();
}

const round100 = (n: number) => Math.round(n / 100) * 100;

/**
 * Бюджет из ответа модели: число рублей приходит из Extractions, вид ограничения — из Decisions.
 * Если модель видит названный бюджет, а число не извлеклось, это ошибка разбора, а не повод
 * молча убрать ограничение.
 */
export function resolveBudget(kind: BudgetKind, valueRub: number | undefined, extractionModel?: string): ResolvedBudget {
  if (kind === 'none') return { kind, budgetMaxKop: 0 };
  if (!valueRub || !Number.isFinite(valueRub) || valueRub <= 0) {
    throw new InvalidParseResponse('Модель увидела названный бюджет, но точное число не извлечено', 'budget');
  }
  const kop = Math.round(valueRub) * 100;
  // «до N» — потолок N; «около N» — запас 10%; «от N» — потолок с запасом 50%.
  // Значения зашиты кодом, а не подобраны перебором: покупатель называет сумму, а не границу модели.
  const budgetMaxKop = kind === 'max' ? kop : kind === 'about' ? round100(kop * 1.1) : round100(kop * 1.5);
  return { kind, budgetMaxKop, valueRub: Math.round(valueRub), extractionModel };
}

export interface MapOptions {
  now: Date;
  budget: ResolvedBudget;
  /** Бюджет по умолчанию, когда в тексте цена не названа: политика магазина, не разбор фразы. */
  defaultBudgetKop: number;
}

export function mapParseAnswers(
  answers: Record<string, unknown>,
  ctx: ParseContext,
  rules: Rules,
  options: MapOptions,
): MappedParameters {
  const recognized: string[] = [];

  const sizeRaw = choice(answers, 'size', ['S', 'M', 'L']);
  const size: Size = (sizeRaw as Size | null) ?? 'M';
  if (sizeRaw) recognized.push(`размер ${sizeRaw}`);

  const densityRaw = choice(answers, 'density', ['airy', 'compact']) as 'airy' | 'compact' | null;
  const density = densityRaw ?? 'airy';
  if (densityRaw) recognized.push(densityRaw === 'airy' ? 'воздушный' : 'плотный');

  const mood = choice(answers, 'mood', ['spring', 'tender', 'bright', 'classic', 'warm', 'romantic']) ?? 'any';
  if (mood !== 'any') recognized.push(`настроение ${mood}`);

  const colorScheme =
    (choice(answers, 'color_scheme', ['monochrome', 'analogous', 'complementary', 'triad']) as
      | 'monochrome'
      | 'analogous'
      | 'complementary'
      | 'triad'
      | null) ?? 'any';
  if (colorScheme !== 'any') recognized.push(`сочетание цветов ${colorScheme}`);

  const shapeRaw = choice(answers, 'shape', ['round', 'triangle', 'crescent', 'free']) as
    | 'round'
    | 'triangle'
    | 'crescent'
    | 'free'
    | null;
  const shape = shapeRaw ?? 'round';
  if (shapeRaw) recognized.push(`форма ${shape}`);

  const paletteRaw = choice(answers, 'palette', ctx.palettes);
  const palette = paletteRaw && rules.palettes[paletteRaw] ? paletteRaw : undefined;
  if (palette) recognized.push(`палитра ${palette}`);

  const occasionRaw = choice(answers, 'occasion', Object.keys(OCCASION_LABEL));
  const occasion = occasionRaw ? OCCASION_LABEL[occasionRaw] : undefined;
  if (occasion) recognized.push(`повод: ${occasion}`);

  const day = choice(answers, 'deadline_day', ['today', 'tomorrow', 'day_after']);
  const slot = choice(answers, 'deadline_slot', ['morning', 'afternoon', 'evening']);
  const deadline = deadlineIso(day, slot, options.now);
  if (deadline) recognized.push(`срок ${new Date(deadline).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}`);

  const includeColors: string[] = [];
  const excludeColors: string[] = [];
  ctx.colors.forEach((color, i) => {
    const v = verdict(noul(answers, `color_want_${i}`), noul(answers, `color_avoid_${i}`));
    if (v === 'want') includeColors.push(color);
    if (v === 'avoid') excludeColors.push(color);
  });

  const requiredSpeciesGroups: string[][] = [];
  const excludedSpeciesIds: string[] = [];
  for (const group of ctx.species) {
    const v = verdict(noul(answers, `species_want_${group.key}`), noul(answers, `species_avoid_${group.key}`));
    if (v === 'want') requiredSpeciesGroups.push(group.lotIds);
    if (v === 'avoid') excludedSpeciesIds.push(group.speciesId);
  }

  if (includeColors.length) recognized.push(`цвета: ${includeColors.join(', ')}`);
  if (excludeColors.length) recognized.push(`без цветов: ${excludeColors.join(', ')}`);

  const requiredNames = ctx.species.filter((g) => requiredSpeciesGroups.includes(g.lotIds)).map((g) => g.label);
  const excludedNames = ctx.species.filter((g) => excludedSpeciesIds.includes(g.speciesId)).map((g) => g.label);
  if (requiredNames.length) recognized.push(`обязательно: ${requiredNames.join(', ')}`);
  if (excludedNames.length) recognized.push(`без: ${excludedNames.join(', ')}`);

  const budget: ResolvedBudget =
    options.budget.kind === 'none'
      ? { kind: 'none', budgetMaxKop: options.defaultBudgetKop, extractionModel: options.budget.extractionModel }
      : options.budget;
  if (budget.kind === 'none') recognized.push(`бюджет по умолчанию до ${Math.round(budget.budgetMaxKop / 100)} ₽`);
  else if (budget.valueRub) recognized.push(`бюджет ${budget.kind === 'max' ? 'до' : budget.kind === 'min' ? 'от' : 'около'} ${budget.valueRub} ₽`);

  // Wish.exclude проверяет validateProposal подстрокой по названию вида и цвету
  const exclude = [
    ...ctx.species.filter((g) => excludedSpeciesIds.includes(g.speciesId)).map((g) => g.label),
    ...excludeColors,
  ];

  const wish: Wish = {
    text: '',
    occasion,
    palette,
    size,
    budgetMaxKop: budget.budgetMaxKop,
    deadline,
    exclude,
  };
  const query: EngineQuery = {
    size,
    density,
    colorScheme,
    mood,
    shape,
    includeColors,
    excludeColors,
    requiredSpeciesGroups,
    excludedSpeciesIds,
  };
  return { wish, query, recognized, budget };
}
