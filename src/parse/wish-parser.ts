/**
 * Разбор пожелания покупателя целиком на модели принятия решений:
 * Decisions отвечает на закрытые вопросы — категории, бюджетные корзины, час
 * и четверть часа, — а код переводит ответы в параметры подборщика и в `Wish`.
 *
 * Здесь нет ни регулярок, ни запасного эвристического разбора: если модель недоступна
 * или ответ не прошёл проверку, наружу летит ошибка, и бот честно говорит об этом.
 * Отдельной модели извлечения чисел в этом пути нет: бюджет приходит из корзин Jev.
 */

import type { Rules, Wish } from '../domain/types.js';
import type { EngineQuery } from '../engine/compose.js';
import { speciesGroups } from '../engine/stock-catalog.js';
import type { StockView } from '../pricing/stock-view.js';
import { DecisionApiError, type DecisionClient } from './decisions.js';
import {
  DECISION_QUESTIONS,
  InvalidParseResponse,
  mapParseAnswers,
  resolveBudgetFromAnswers,
  type ParseContext,
  type ResolvedBudget,
} from './questions.js';
import {
  STEP_BUDGET_KOP,
  mapRefinementAnswers,
  refinementQuestions,
  type ActiveFilters,
  type RefinedWish,
} from './refine.js';

/** Бюджет, когда покупатель цену не назвал: политика магазина, а не разбор фразы. */
export const DEFAULT_BUDGET_KOP = 500_000;

export class WishParseError extends Error {
  constructor(
    message: string,
    readonly code: 'model-unavailable' | 'invalid-response' | 'budget',
    readonly cause?: unknown,
  ) {
    super(message);
    this.name = 'WishParseError';
  }
}

export interface ParsedWish {
  wish: Wish;
  query: EngineQuery;
  recognized: string[];
  /** Модель, которая ответила на вопросы (из ответа API, а не из конфига) */
  decisionModel: string;
  budget: ResolvedBudget;
}

export interface WishParser {
  parse(text: string, view: StockView, rules: Rules, now?: Date): Promise<ParsedWish>;
  /** Уточнение текущих фильтров текстом в диалоге: меняются только названные поля. */
  refine(text: string, current: ActiveFilters, view: StockView, rules: Rules): Promise<RefinedWish>;
}

/** Контекст вопросов: только то, что реально есть на складе и в правилах. */
export function parseContext(view: StockView, rules: Rules): ParseContext {
  const groups = speciesGroups(view.species, view.lots);
  return {
    species: groups.map((g) => ({ key: g.key, label: g.label, speciesId: g.speciesId, lotIds: g.lotIds })),
    colors: [...new Set([...view.lots.values()].map((l) => l.color))].sort((a, b) => a.localeCompare(b, 'ru')),
    palettes: Object.keys(rules.palettes),
  };
}

export class ModelWishParser implements WishParser {
  constructor(
    private readonly client: DecisionClient,
    private readonly options: { defaultBudgetKop?: number } = {},
  ) {}

  async parse(text: string, view: StockView, rules: Rules, now = new Date()): Promise<ParsedWish> {
    const ctx = parseContext(view, rules);
    const questions = DECISION_QUESTIONS(ctx);
    let answers: Record<string, unknown>;
    let decisionModel: string;

    try {
      const decisions = await this.client.ask({ state: text, questions });
      answers = decisions.answers ?? {};
      decisionModel = decisions.model;
    } catch (e) {
      if (e instanceof DecisionApiError) {
        throw new WishParseError(`Модель принятия решений недоступна: ${e.message}`, 'model-unavailable', e);
      }
      throw new WishParseError(`Сбой разбора: ${(e as Error).message}`, 'model-unavailable', e);
    }

    // Бюджет собирается только из ответов модели: явный ноль, отсутствие суммы
    // и несогласованный ответ — разные исходы. Подмены бюджетом по умолчанию нет.
    let budget: ResolvedBudget;
    try {
      budget = resolveBudgetFromAnswers(answers);
    } catch (e) {
      if (e instanceof InvalidParseResponse) {
        throw new WishParseError(`Не удалось разобрать бюджет: ${e.message}`, 'budget', e);
      }
      throw e;
    }

    let mapped;
    try {
      mapped = mapParseAnswers(answers, ctx, rules, {
        now,
        budget,
        defaultBudgetKop: this.options.defaultBudgetKop ?? DEFAULT_BUDGET_KOP,
      });
    } catch (e) {
      if (e instanceof InvalidParseResponse) {
        throw new WishParseError(`Модель ответила не по схеме: ${e.message}`, 'invalid-response', e);
      }
      throw e;
    }

    return {
      wish: { ...mapped.wish, text },
      query: mapped.query,
      recognized: mapped.recognized,
      decisionModel,
      budget: mapped.budget,
    };
  }

  /**
   * Уточнение фильтров в диалоге. Недоступная модель или ответ вне схемы — ошибка наружу:
   * молчаливой подстановки «как было» вместо разбора здесь нет.
   */
  async refine(text: string, current: ActiveFilters, view: StockView, rules: Rules): Promise<RefinedWish> {
    const ctx = parseContext(view, rules);
    const questions = refinementQuestions(ctx);
    let answers: Record<string, unknown>;

    try {
      const decisions = await this.client.ask({ state: text, questions });
      answers = decisions.answers ?? {};
    } catch (e) {
      if (e instanceof DecisionApiError) {
        throw new WishParseError(`Модель принятия решений недоступна: ${e.message}`, 'model-unavailable', e);
      }
      throw new WishParseError(`Сбой разбора: ${(e as Error).message}`, 'model-unavailable', e);
    }

    // Сумма, если она названа, приходит тем же каскадом корзин; kind none — суммы нет
    let budget: ResolvedBudget;
    try {
      budget = resolveBudgetFromAnswers(answers);
    } catch (e) {
      if (e instanceof InvalidParseResponse) {
        throw new WishParseError(`Не удалось разобрать бюджет: ${e.message}`, 'budget', e);
      }
      throw e;
    }

    try {
      return mapRefinementAnswers(answers, ctx, current, { budget, stepKop: STEP_BUDGET_KOP });
    } catch (e) {
      if (e instanceof InvalidParseResponse) {
        throw new WishParseError(`Модель ответила не по схеме: ${e.message}`, 'invalid-response', e);
      }
      throw e;
    }
  }
}
