/**
 * Закрытые вопросы модели принятия решений и детерминированный перевод её ответов
 * в параметры подборщика (протокол прототипа: buildParseRequest + mapParseAnswers).
 *
 * Модель выбирает варианты и отвечает «да/нет», но не пишет параметры сама:
 * любой её ответ либо назван в перечисленных вариантах, либо разбор считается неудачным.
 * Вопросы о видах и цветах строятся из фактического склада проекта.
 *
 * Бюджет задан каскадом из прототипа: широкий диапазон и уточнение шагом 500 ₽.
 * Время задано часом (0–23) и четвертью часа (00, 15, 30, 45): крайний срок не
 * округляется вверх, чтобы не стать позже названного.
 */

import { z } from 'zod';
import { formatDeadline, MOSCOW_OFFSET_MS, moscowCalendarDate } from '../domain/deadline.js';
import type { Rules, Size, Wish } from '../domain/types.js';
import type { EngineQuery } from '../engine/compose.js';
import type { DecisionQuestion } from './decisions.js';

/** Порог вероятности для «да/нет»: ниже — считаем, что признак не назван. */
const NOUL_THRESHOLD = 0.8;

export type BudgetKind = 'none' | 'max' | 'min' | 'about';

/** Размер, если покупатель его не назвал: по бюджету, чтобы букет помещался в названную сумму */
export function sizeForBudget(budgetMaxKop: number): Size {
  if (budgetMaxKop <= 250_000) return 'S';
  if (budgetMaxKop >= 1_000_000) return 'L';
  return 'M';
}

/** Шаг уточняющего бюджетного вопроса, рубли: названную сумму уточняем до 500 ₽. */
export const BUDGET_STEP_RUB = 500;
/** Выше этой суммы — одна открытая корзина: точность 500 ₽ нужна до неё. */
const OPEN_RANGE_LIMIT_RUB = 12_000;

export interface BudgetRange {
  key: string;
  from: number;
  to: number;
  step: number;
}

/**
 * Широкие диапазоны бюджета из прототипа, выровненные по шагу 500 ₽.
 * Сумма называется числом рублей; время и количество стеблей деньгами не считаются.
 */
export const BUDGET_RANGES: BudgetRange[] = [
  { key: 'b0', from: 0, to: 1500, step: BUDGET_STEP_RUB },
  { key: 'b1500', from: 1500, to: 3000, step: BUDGET_STEP_RUB },
  { key: 'b3000', from: 3000, to: 5000, step: BUDGET_STEP_RUB },
  { key: 'b5000', from: 5000, to: 8000, step: BUDGET_STEP_RUB },
  { key: 'b8000', from: 8000, to: OPEN_RANGE_LIMIT_RUB, step: BUDGET_STEP_RUB },
];

/** Открытая корзина для сумм от 12 000 ₽: уточнять их шагом 500 ₽ незачем. */
export const OPEN_BUDGET_RANGE_KEY = 'b12000';

export interface ParseContext {
  /** виды склада: одна группа — один вид, lotIds — его партии */
  species: { key: string; label: string; speciesId: string; lotIds: string[] }[];
  /** фактические цвета партий */
  colors: string[];
  /** палитры правил флориста */
  palettes: string[];
}

const rub = (n: number) => `${n.toLocaleString('ru-RU')} ₽`;
const rangeText = (from: number, to: number) =>
  to === Infinity ? `от ${rub(from)} и больше` : `от ${rub(from)} до ${rub(to - 1)}`;
const sumText = (from: number, to: number) => `В тексте названо число рублей ${rangeText(from, to)}`;
/** Как люди пишут суммы: без знака рубля, сокращённо и жаргоном. Это подсказка модели, не словарь кода. */
const MONEY_STYLE =
  'Знака рубля в сообщении обычно нет; тысяча пишется сокращённо или жаргоном: «к», «т», «тр», «тыс», «тыща», «косарь», «тонна», «штука»; ' +
  '«2к» — это 2000.';

const SUM_INSTRUCTIONS =
  'Какое число рублей названо в тексте? Сумма может быть написана цифрами, словами, разговорно или сокращённо; ' +
  `${MONEY_STYLE} Слова «до», «от», «около», «не дороже» само число не меняют. ` +
  'Часы, минуты и количество стеблей — не сумма денег.';

/** Уточняющие корзины внутри широкого диапазона: [from, to), шаг 500 ₽. */
export function fineBuckets(range: BudgetRange): { from: number; to: number }[] {
  const buckets: { from: number; to: number }[] = [];
  for (let from = range.from; from < range.to; from += range.step) buckets.push({ from, to: from + range.step });
  return buckets;
}

const HOUR_KEYS = Array.from({ length: 24 }, (_, h) => `hour${h}`);
export const QUARTER_KEYS = ['q00', 'q15', 'q30', 'q45'] as const;
const QUARTER_MINUTES: Record<string, number> = { q00: 0, q15: 15, q30: 30, q45: 45 };

const hourLabel = (h: number) =>
  h === 0 ? 'полночь, 0 часов' : h === 12 ? 'полдень, 12 часов' : `${h} час${h % 10 === 1 && h !== 11 ? '' : 'ов'}`;

/**
 * Вопросы бюджета: тип ограничения, широкая корзина и уточнение шагом 500 ₽.
 * Один набор на первичный разбор и на уточнение фильтров в диалоге: смысл сумм
 * и разговорных названий тысячи задаётся здесь, а не в двух местах.
 */
export function budgetQuestions(): Record<string, DecisionQuestion> {
  const questions: Record<string, DecisionQuestion> = {
    budget_kind: {
      type: 'choice',
      instructions:
        `Как в тексте названа цена букета в рублях. ${MONEY_STYLE} ` +
        'Часы, минуты и количество стеблей — не цена.',
      criteria: {
        none: 'Цена, бюджет или сумма в рублях не упоминаются',
        max: 'Верхняя граница: до, не дороже, не больше, максимум, в пределах',
        min: 'Нижняя граница: от, не дешевле, не меньше, минимум',
        about: 'Примерная цена: около, примерно, в районе, или просто сумма без «до» и «от»',
      },
    },
    budget_range: {
      type: 'choice',
      instructions: SUM_INSTRUCTIONS,
      criteria: {
        none: 'Сумма в рублях за букет не названа; часы, минуты и количество стеблей — не сумма',
        zero: 'Названа сумма ноль рублей',
        ...Object.fromEntries(BUDGET_RANGES.map((r) => [r.key, sumText(r.from, r.to)])),
        [OPEN_BUDGET_RANGE_KEY]: sumText(OPEN_RANGE_LIMIT_RUB, Infinity),
      },
    },
  };
  // Уточнение цены внутри каждого широкого диапазона идёт тем же запросом:
  // отдельный второй вызов модели не нужен, вопросов у Jev может быть много.
  for (const range of BUDGET_RANGES) {
    questions[`budget_fine_${range.key}`] = {
      type: 'choice',
      instructions: SUM_INSTRUCTIONS,
      criteria: Object.fromEntries(fineBuckets(range).map((b) => [`f${b.from}`, sumText(b.from, b.to)])),
    };
  }
  return questions;
}

export const DECISION_QUESTIONS = (ctx: ParseContext) => {
  const questions: Record<string, DecisionQuestion> = {
    ...budgetQuestions(),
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
    deadline_hour: {
      type: 'choice',
      instructions:
        'Который час на часах назван крайним сроком: выбери час от 0 до 23. Считай фактическое время, в том числе ' +
        'разговорную запись: «без N минут M» — это час M−1 (без 15 минут 8 — час 7), «пол» или «половина M-го» — ' +
        'час M−1, «четверть M-го» — час M−1. Минуты выбираются в вопросе о четверти. Если названо только время ' +
        'суток без названного часа на часах — выбери none. Если время не названо — none. ' +
        'Число рублей, количество стеблей и дату часом не считать.',
      criteria: { none: 'Время не указано', ...Object.fromEntries(HOUR_KEYS.map((k, h) => [k, hourLabel(h)])) },
    },
    deadline_quarter: {
      type: 'choice',
      instructions:
        'В какую четверть часа попадают минуты названного времени. Считай фактическое время, в том числе ' +
        'разговорную запись: «без N минут M» — это 60−N минут, «пол» или «половина» — 30 минут, «четверть» — ' +
        '15 минут. Четверти: 00–14, 15–29, 30–44, 45–59. Срок ставится на начало этой четверти, поэтому он не ' +
        'позже названного времени. Если минуты не названы — none.',
      criteria: {
        none: 'Минуты не указаны',
        q00: 'Минуты 00–14',
        q15: 'Минуты 15–29',
        q30: 'Минуты 30–44',
        q45: 'Минуты 45–59',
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
  /** Нижний край выбранной корзины в рублях, если сумма названа модели */
  fromRub?: number;
  /** Верхний край корзины; Infinity — открытый верх */
  toRub?: number;
  /** Явно названный ноль: отдельный ответ, а не отсутствие бюджета */
  zero?: boolean;
}

export interface MappedParameters {
  wish: Wish;
  query: EngineQuery;
  recognized: string[];
  budget: ResolvedBudget;
}

/** Ответ-выбор: только названный вариант или объявленный «none». */
export function choice(answers: Record<string, unknown>, name: string, allowed: string[]): string | null {
  const raw = answers[name];
  if (raw === undefined) throw new InvalidParseResponse(`Модель не ответила на вопрос ${name}`, name);
  const parsed = ChoiceAnswerSchema.safeParse(raw);
  if (!parsed.success) throw new InvalidParseResponse(`Ответ на вопрос ${name} не выбор варианта`, name);
  // «none» — объявленный вариант «не указано»: он есть в каждом вопросе о признаке.
  // Низкая confidence не превращает названный вариант в «не указано»: иначе молча
  // терялись бы явные ограничения (бюджет, запреты), поэтому ответ берётся как есть.
  if (parsed.data.choice === 'none') return null;
  if (!allowed.includes(parsed.data.choice)) {
    throw new InvalidParseResponse(`Ответ на вопрос ${name} вне перечисленных вариантов: ${parsed.data.choice}`, name);
  }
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

const round100 = (n: number) => Math.round(n / 100) * 100;

/**
 * Бюджет из типа ограничения и корзины [from, to). Точность 500 ₽ позволяет «до N» и
 * «около N» допускать сумму до N + 250 ₽; для «от N» сохраняется рассчитанный потолок.
 * Формулы не подбираются по фразе.
 */
export function budgetFromBucket(kind: Exclude<BudgetKind, 'none'>, from: number, to: number): ResolvedBudget {
  if (kind === 'max') return { kind, budgetMaxKop: (from + BUDGET_STEP_RUB / 2) * 100, fromRub: from, toRub: to };
  if (kind === 'min') return { kind, budgetMaxKop: round100(from * 1.5) * 100, fromRub: from, toRub: to };
  // «Около N» — это N и допуск ±250 ₽: корзина шириной 500 ₽ целиком укладывается в него
  return { kind, budgetMaxKop: (from + BUDGET_STEP_RUB / 2) * 100, fromRub: from, toRub: to };
}

/**
 * Бюджет целиком из ответов Decisions: вид ограничения, широкий диапазон и уточнение.
 * Отсутствие суммы, явный ноль и ошибка разбора — разные исходы, молчаливой
 * подстановки бюджета по умолчанию здесь нет.
 */
export function resolveBudgetFromAnswers(answers: Record<string, unknown>): ResolvedBudget {
  const kind = choice(answers, 'budget_kind', ['max', 'min', 'about']) as Exclude<BudgetKind, 'none'> | null;
  const rangeKeys = BUDGET_RANGES.map((r) => r.key);
  const range = choice(answers, 'budget_range', ['zero', ...rangeKeys, OPEN_BUDGET_RANGE_KEY]);

  if (range === null) {
    if (kind !== null) {
      throw new InvalidParseResponse('Тип бюджетного ограничения назван, а сумма в рублях — нет', 'budget_range');
    }
    return { kind: 'none', budgetMaxKop: 0 };
  }
  if (range === 'zero') return { kind: 'max', budgetMaxKop: 0, fromRub: 0, zero: true };
  if (kind === null) {
    throw new InvalidParseResponse('Сумма в рублях названа, а тип ограничения (до, от, около) — нет', 'budget_kind');
  }
  if (range === OPEN_BUDGET_RANGE_KEY) return budgetFromBucket(kind, OPEN_RANGE_LIMIT_RUB, Infinity);
  const wide = BUDGET_RANGES.find((r) => r.key === range)!;
  const buckets = fineBuckets(wide);
  const fineKey = `budget_fine_${wide.key}`;
  const fine = choice(answers, fineKey, buckets.map((b) => `f${b.from}`));
  if (fine === null) {
    throw new InvalidParseResponse('Широкий диапазон бюджета назван, а уточняющий — нет', fineKey);
  }
  const from = Number(fine.slice(1));
  const bucket = buckets.find((b) => b.from === from);
  if (!bucket) throw new InvalidParseResponse(`Уточнение ${fine} вне диапазона ${wide.key}`, fineKey);
  return budgetFromBucket(kind, bucket.from, bucket.to);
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

/**
 * Дата срока в московском времени. Явно названные час и четверть часа берутся
 * из ответов модели как есть; если минуты не названы, срок ставится на начало
 * названного часа — это не позже покупателя.
 */
export function deadlineIso(day: string | null, hour: string | null, quarter: string | null, now: Date): string | undefined {
  if (!day && !hour) return undefined;
  const dayOffset = day === 'today' ? 0 : day === 'tomorrow' ? 1 : day === 'day_after' ? 2 : 0;
  if (!hour) return moscowCalendarDate(now, dayOffset);

  const hours = Number(hour.slice(4));
  const minutes = quarter ? QUARTER_MINUTES[quarter] : 0;
  if (!Number.isInteger(hours) || hours < 0 || hours > 23) throw new InvalidParseResponse(`Час ${hour} вне 0–23`, 'deadline_hour');
  if (!Number.isInteger(minutes)) throw new InvalidParseResponse(`Четверть ${quarter} не из 00/15/30/45`, 'deadline_quarter');

  let offset = dayOffset;
  if (!day) {
    const today = moscowCalendarDate(now);
    const todayAtTime = Date.parse(`${today}T${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:00.000Z`);
    const moscowNow = new Date(now.getTime() + MOSCOW_OFFSET_MS);
    offset = todayAtTime > moscowNow.getTime() ? 0 : 1;
  }
  const targetDay = moscowCalendarDate(now, offset);
  const wall = Date.parse(`${targetDay}T${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:00.000Z`);
  return new Date(wall - MOSCOW_OFFSET_MS).toISOString();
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

  const sizeRaw = choice(answers, 'size', ['S', 'M', 'L']) as Size | null;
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
  const hour = choice(answers, 'deadline_hour', HOUR_KEYS);
  const quarter = hour ? choice(answers, 'deadline_quarter', [...QUARTER_KEYS]) : null;
  const deadline = deadlineIso(day, hour, quarter, options.now);
  if (deadline) recognized.push(`срок ${formatDeadline(deadline)}`);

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
      ? { kind: 'none', budgetMaxKop: options.defaultBudgetKop }
      : options.budget;
  if (budget.zero) recognized.push('бюджет 0 ₽');
  else if (budget.kind === 'none') recognized.push(`бюджет по умолчанию до ${Math.round(budget.budgetMaxKop / 100)} ₽`);
  else if (budget.fromRub !== undefined) {
    const maxRub = Math.round(budget.budgetMaxKop / 100);
    recognized.push(
      budget.kind === 'max'
        ? `бюджет до ${budget.fromRub} ₽`
        : budget.kind === 'min'
          ? `бюджет от ${budget.fromRub} ₽ (потолок ${maxRub} ₽)`
          : `бюджет около ${budget.fromRub} ₽`,
    );
  }

  const size: Size = sizeRaw ?? sizeForBudget(budget.budgetMaxKop);

  // Wish.exclude проверяет validateProposal целым словом по названию вида и цвету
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
