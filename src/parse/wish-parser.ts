/**
 * Разбор пожелания покупателя целиком на модели принятия решений:
 * Decisions отвечает на закрытые вопросы, Extractions достаёт точную сумму бюджета,
 * код переводит ответы в параметры подборщика и в `Wish`.
 *
 * Здесь нет ни регулярок, ни запасного эвристического разбора: если модель недоступна
 * или ответ не прошёл проверку, наружу летит ошибка, и бот честно говорит об этом.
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
  pickBudgetKind,
  resolveBudget,
  type ParseContext,
  type ResolvedBudget,
} from './questions.js';

/** Бюджет, когда покупатель цену не назвал: политика магазина, а не разбор фразы. */
export const DEFAULT_BUDGET_KOP = 500_000;

export class WishParseError extends Error {
  constructor(
    message: string,
    readonly code: 'model-unavailable' | 'invalid-response' | 'budget-extraction',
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
  /** Модель, извлекшая сумму, и что именно она вернула */
  budget: ResolvedBudget;
}

export interface WishParser {
  parse(text: string, view: StockView, rules: Rules, now?: Date): Promise<ParsedWish>;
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

interface ExtractionOutcome {
  valueRub?: number;
  model: string;
  invalidReason?: string;
}

function readExtraction(response: { model?: string; answers?: Record<string, unknown> }): ExtractionOutcome {
  const model = String(response.model ?? '');
  const answer = response.answers?.budget_rub as { type?: string; value?: unknown; p_null?: unknown } | undefined;
  if (!answer) return { model, invalidReason: 'в ответе нет поля budget_rub' };
  if (answer.type !== 'number') return { model, invalidReason: `тип ответа ${String(answer.type)}` };
  const pNull = typeof answer.p_null === 'number' ? answer.p_null : 0;
  // value: null — модель нашла место суммы, но не смогла назвать число («тыщу», «косаря»):
  // это не ноль, а отсутствие числа
  if (answer.value === null || answer.value === undefined) return { model, invalidReason: 'модель не назвала число' };
  const value = Number(answer.value);
  if (!Number.isFinite(value) || value < 0) return { model, invalidReason: 'значение не неотрицательное число' };
  if (pNull >= 0.5) return { model, invalidReason: `вероятность отсутствия суммы ${pNull}` };
  return { model, valueRub: value };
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
    let extracted: ExtractionOutcome;

    try {
      // Оба вопроса независимы: категории спрашивает Decisions, сумму — Extractions
      const [decisions, extraction] = await Promise.all([
        this.client.ask({ state: text, questions }),
        this.client.extract({
          state: text,
          fields: {
            budget_rub: {
              type: 'number',
              unit: 'RUB',
              instructions: 'Сумма в рублях, которую покупатель готов заплатить за букет. Слова «до», «от», «около» само число не меняют.',
            },
          },
        }),
      ]);
      answers = decisions.answers ?? {};
      decisionModel = decisions.model;
      extracted = readExtraction(extraction);
    } catch (e) {
      if (e instanceof DecisionApiError) {
        throw new WishParseError(`Модель принятия решений недоступна: ${e.message}`, 'model-unavailable', e);
      }
      throw new WishParseError(`Сбой разбора: ${(e as Error).message}`, 'model-unavailable', e);
    }

    // Бюджет согласуется в обе стороны: названный вид ограничения и извлечённая сумма
    // должны подтверждать друг друга. Молча заменять сумму бюджетом по умолчанию нельзя.
    let budget: ResolvedBudget;
    try {
      const kind = pickBudgetKind(answers);
      if (kind === 'none') {
        if (extracted.valueRub !== undefined) {
          throw new InvalidParseResponse(
            `Сумма ${extracted.valueRub} ₽ извлечена, но модель не назвала вид ограничения`,
            'budget',
          );
        }
        budget = { kind: 'none', budgetMaxKop: 0, extractionModel: extracted.model };
      } else {
        budget = resolveBudget(kind, extracted.valueRub, extracted.model);
      }
    } catch (e) {
      if (e instanceof InvalidParseResponse) {
        throw new WishParseError(
          `Не удалось согласовать бюджет (${extracted.invalidReason ?? e.message})`,
          'budget-extraction',
          e,
        );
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
}
