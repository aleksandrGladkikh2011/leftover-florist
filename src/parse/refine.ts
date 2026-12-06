/**
 * Уточнение фильтров прямо в диалоге: «подешевле», «побольше», «без роз», «только розы».
 *
 * Сообщение покупателя снова уходит в Decisions одним запросом, но вопросы здесь другие:
 * у каждого фильтра есть вариант «не назван», поэтому меняются только поля, которые
 * покупатель действительно назвал. Прежние ограничения, которых в сообщении нет, остаются —
 * уточнение не начинает разбор заново и не подставляет значения по умолчанию.
 *
 * «Дороже/дешевле» понимает модель, шаг бюджета задаёт магазин. Состав ограничивается
 * тем же детерминированным кодом: «только розы» требует розы и исключает остальные виды,
 * «можно розы» снимает прежний запрет. Регулярок и словарей в коде нет.
 */

import { budgetLabel, formatRub, type Rules, type Size, type Wish } from '../domain/types.js';
import type { EngineQuery } from '../engine/compose.js';
import type { DecisionQuestion } from './decisions.js';
import {
  BUDGET_STEP_RUB,
  InvalidParseResponse,
  budgetQuestions,
  choice,
  type ParseContext,
  type ResolvedBudget,
} from './questions.js';

/** Шаг относительного бюджета: «дороже/дешевле» без суммы — 500 ₽, как у корзин разбора. */
export const STEP_BUDGET_KOP = BUDGET_STEP_RUB * 100;

/** Состояние диалога: с чем сравнивается уточнение. Живёт в памяти бота и не переживает перезапуск. */
export interface ActiveFilters {
  wish: Wish;
  query: EngineQuery;
  budget: ResolvedBudget;
}

export interface RefinedWish {
  wish: Wish;
  query: EngineQuery;
  budget: ResolvedBudget;
  /** Что именно поменялось — короткие подписи для ответа покупателю. */
  recognized: string[];
}

export type SpeciesAction = 'want' | 'only' | 'avoid' | 'clear';
export type ColorAction = 'want' | 'avoid' | 'clear';

const SIZES: Size[] = ['S', 'M', 'L'];
const MOODS = ['spring', 'tender', 'bright', 'classic', 'warm', 'romantic'];
const BUDGET_DIRECTIONS = ['more', 'less'];
const SPECIES_ACTIONS: SpeciesAction[] = ['want', 'only', 'avoid', 'clear'];
const COLOR_ACTIONS: ColorAction[] = ['want', 'avoid', 'clear'];

/**
 * Вопросы уточнения. Смысл бюджета, времени и суммы — из общего набора разбора;
 * здесь добавляются только относительные формулировки и «что именно покупатель меняет».
 */
export function refinementQuestions(ctx: ParseContext): Record<string, DecisionQuestion> {
  const questions: Record<string, DecisionQuestion> = {
    ...budgetQuestions(),
    budget_direction: {
      type: 'choice',
      instructions:
        'Покупатель просит букет дороже или дешевле, не называя сумму в рублях. ' +
        'Речь именно о деньгах: если в сообщении есть только размер букета, бюджет не меняется. ' +
        'Если сумма в рублях названа — вариант none: сумма важнее направления.',
      criteria: {
        none: 'Направление не названо, названа сумма в рублях, или покупатель говорит только о размере букета (больше/меньше стеблей), а не о деньгах',
        more: 'Дороже, подороже, повыше бюджет, можно потратить больше, не скупиться — именно про деньги',
        less: 'Дешевле, подешевле, пониже бюджет, поэкономнее, уложиться в меньшую сумму — именно про деньги',
      },
    },
    size: {
      type: 'choice',
      instructions:
        'Размер букета: назван прямо или сравнением с прежним. «Побольше» и «поменьше» — это размер букета, а не бюджет.',
      criteria: {
        none: 'Размер в сообщении не назван и не сравнивается с прежним',
        S: 'Меньше, поменьше, компактнее, скромнее; маленький, небольшой, скромный букет, букетик, комплимент',
        M: 'Средний, обычный букет',
        L: 'Больше, побольше, крупнее, пышнее, роскошнее; большой, пышный, роскошный букет, охапка',
      },
    },
    mood: {
      type: 'choice',
      instructions: 'Настроение букета: названо прямо или сравнением с прежним',
      criteria: {
        none: 'Настроение в сообщении не названо и не сравнивается с прежним',
        spring: 'Весенний, свежий',
        tender: 'Нежный, пастельный, помягче, понежнее',
        bright: 'Яркий, сочный, поярче, повеселее, поэнергичнее',
        classic: 'Классический, строгий, спокойный, поспокойнее',
        warm: 'Тёплый, осенний, тёплые оттенки',
        romantic: 'Романтичный, для любимой, на свидание',
      },
    },
  };
  for (const group of ctx.species) {
    questions[`species_set_${group.key}`] = {
      type: 'choice',
      instructions: `Что покупатель говорит про эти цветы: ${group.label}`,
      criteria: {
        none: `В сообщении эти цветы не упомянуты`,
        want: `Покупатель хочет их в букете: добавь, хочу, пусть будут — ${group.label}`,
        only: `Покупатель оставляет только их: только, исключительно, и больше ничего — ${group.label}`,
        avoid: `Покупатель просит без них: без, убери, не надо, не хочу — ${group.label}`,
        clear: `Покупатель снимает прежнее ограничение по ним: можно, верни, убери запрет — ${group.label}`,
      },
    };
  }
  ctx.colors.forEach((color, i) => {
    questions[`color_set_${i}`] = {
      type: 'choice',
      instructions:
        `Что покупатель говорит про цвет «${color}». Речь именно о цвете цветка, а не о названии растения.`,
      criteria: {
        none: `Цвет «${color}» не назван; названия растений и цветов (розы, пионы, ромашки) — не цвет`,
        want: `Покупатель хочет именно цвет «${color}»: добавь, хочу, пусть будет`,
        avoid: `Покупатель просит именно без цвета «${color}»: «без ${color}», «убери ${color}», «не надо такого цвета». Название растения — не цвет`,
        clear: `Покупатель снимает прежнее ограничение именно по цвету «${color}»: «${color} можно», «верни ${color}»`,
      },
    };
  });
  return questions;
}

/**
 * Переводит ответы модели в обновлённые фильтры. Поле без названного ответа остаётся
 * прежним; состав обновляется только по названным видам и цветам.
 */
export function mapRefinementAnswers(
  answers: Record<string, unknown>,
  ctx: ParseContext,
  current: ActiveFilters,
  options: { budget: ResolvedBudget; stepKop: number },
): RefinedWish {
  const recognized: string[] = [];
  const wish: Wish = { ...current.wish, exclude: [...current.wish.exclude] };
  const query: EngineQuery = {
    ...current.query,
    includeColors: [...current.query.includeColors],
    excludeColors: [...current.query.excludeColors],
    requiredSpeciesGroups: current.query.requiredSpeciesGroups.map((g) => [...g]),
    excludedSpeciesIds: [...current.query.excludedSpeciesIds],
  };
  let budget = current.budget;

  const size = choice(answers, 'size', SIZES) as Size | null;
  if (size) {
    wish.size = size;
    query.size = size;
    recognized.push(`размер ${size}`);
  }

  const mood = choice(answers, 'mood', MOODS);
  if (mood) {
    query.mood = mood;
    recognized.push(`настроение ${mood}`);
  }

  // Явная сумма важнее направления: её разбирает тот же каскад корзин, что и первое пожелание
  const direction = choice(answers, 'budget_direction', BUDGET_DIRECTIONS) as 'more' | 'less' | null;
  if (options.budget.kind !== 'none') {
    budget = options.budget;
    wish.budgetMaxKop = budget.budgetMaxKop;
    recognized.push(`бюджет ${budgetLabel(wish, budget)}`);
  } else if (direction) {
    const step = (direction === 'more' ? 1 : -1) * options.stepKop;
    const next = Math.max(0, current.wish.budgetMaxKop + step);
    budget = { kind: 'max', budgetMaxKop: next, fromRub: Math.round(next / 100) };
    wish.budgetMaxKop = next;
    recognized.push(`${direction === 'more' ? 'дороже' : 'дешевле'}: бюджет ${formatRub(next)}`);
  }

  // Виды: точечные изменения по каждому названному виду, unrelated остаются как были
  const actions = new Map<string, SpeciesAction>();
  for (const group of ctx.species) {
    const action = choice(answers, `species_set_${group.key}`, SPECIES_ACTIONS) as SpeciesAction | null;
    if (action) actions.set(group.speciesId, action);
  }
  const sameGroup = (group: string[], lotIds: string[]) =>
    group.length === lotIds.length && [...group].sort().join(',') === [...lotIds].sort().join(',');
  let required = query.requiredSpeciesGroups;
  const excluded = new Set(query.excludedSpeciesIds);
  for (const group of ctx.species) {
    const action = actions.get(group.speciesId);
    if (!action || action === 'only') continue;
    const isRequired = () => required.some((g) => sameGroup(g, group.lotIds));
    if (action === 'want') {
      excluded.delete(group.speciesId);
      if (!isRequired()) required = [...required, [...group.lotIds]];
      recognized.push(`обязательно: ${group.label}`);
    } else if (action === 'avoid') {
      excluded.add(group.speciesId);
      required = required.filter((g) => !sameGroup(g, group.lotIds));
      recognized.push(`без: ${group.label}`);
    } else {
      excluded.delete(group.speciesId);
      required = required.filter((g) => !sameGroup(g, group.lotIds));
      recognized.push(`снял ограничение по: ${group.label}`);
    }
  }

  // «Только розы» — это не только требование роз: остальные виды из букета уходят
  const onlyIds = [...actions].filter(([, action]) => action === 'only').map(([speciesId]) => speciesId);
  if (onlyIds.length) {
    required = ctx.species.filter((g) => onlyIds.includes(g.speciesId)).map((g) => [...g.lotIds]);
    excluded.clear();
    for (const group of ctx.species) if (!onlyIds.includes(group.speciesId)) excluded.add(group.speciesId);
    recognized.push(`только: ${ctx.species.filter((g) => onlyIds.includes(g.speciesId)).map((g) => g.label).join(', ')}`);
  }
  query.requiredSpeciesGroups = required;
  query.excludedSpeciesIds = [...excluded];

  // Цвета: «добавь красный» / «без жёлтого» / «жёлтый можно»
  ctx.colors.forEach((color, i) => {
    const action = choice(answers, `color_set_${i}`, COLOR_ACTIONS) as ColorAction | null;
    if (!action) return;
    query.includeColors = query.includeColors.filter((c) => c !== color);
    query.excludeColors = query.excludeColors.filter((c) => c !== color);
    if (action === 'want') {
      query.includeColors.push(color);
      recognized.push(`цвет: ${color}`);
    } else if (action === 'avoid') {
      query.excludeColors.push(color);
      recognized.push(`без цвета: ${color}`);
    } else {
      recognized.push(`снял ограничение по цвету: ${color}`);
    }
  });

  // Wish.exclude проверяет validateProposal названием вида и цветом: держим его согласованным
  wish.exclude = [...ctx.species.filter((g) => excluded.has(g.speciesId)).map((g) => g.label), ...query.excludeColors];

  return { wish, query, budget, recognized };
}
