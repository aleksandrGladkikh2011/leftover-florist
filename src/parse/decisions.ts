/**
 * Клиент Decisions и Extractions API OpenRouter.
 * Модель принятия решений отвечает на типизированные вопросы, а не текстом,
 * поэтому здесь нет ни `chat/completions`, ни вытаскивания JSON из ответа.
 *
 * Ключ приходит из окружения (положить его туда — дело вызывающего кода),
 * в сообщения об ошибках и логи он не попадает.
 */

const DEFAULT_BASE_URL = 'https://openrouter.ai';
const DEFAULT_TIMEOUT_MS = 30_000;

/** Вопрос формы TypeSafe: выбор варианта, да/нет, оценка по шкале. */
export type DecisionQuestion =
  | { type: 'noul'; instructions: string; criteria?: Record<string, string> }
  | { type: 'choice'; instructions?: string; criteria: Record<string, string> }
  | { type: 'score'; instructions?: string; criteria: string[] };

export interface DecisionsRequest {
  state: string;
  questions: Record<string, DecisionQuestion>;
}

export interface DecisionsResponse {
  /** Модель, которая реально ответила: у alias это версия, например typesafe/jev-1.14-20261014 */
  model: string;
  answers: Record<string, unknown>;
}

export interface ExtractionField {
  type: 'number';
  unit?: string;
  instructions?: string;
}

export interface ExtractionsRequest {
  state: string;
  fields: Record<string, ExtractionField>;
}

export interface ExtractionsResponse {
  model: string;
  answers: Record<string, unknown>;
}

/** Интерфейс, от которого зависит разбор: в тестах его подменяет тестовый двойник. */
export interface DecisionClient {
  ask(request: DecisionsRequest): Promise<DecisionsResponse>;
  extract(request: ExtractionsRequest): Promise<ExtractionsResponse>;
}

export class DecisionApiError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'DecisionApiError';
  }
}

export interface OpenRouterOptions {
  apiKey: string;
  decisionModel: string;
  extractionModel: string;
  baseUrl?: string;
  timeoutMs?: number;
}

export class OpenRouterDecisions implements DecisionClient {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;

  constructor(private readonly options: OpenRouterOptions) {
    this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/$/, '');
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  ask(request: DecisionsRequest): Promise<DecisionsResponse> {
    return this.post<DecisionsResponse>('/api/alpha/decisions', {
      model: this.options.decisionModel,
      state: request.state,
      questions: request.questions,
    });
  }

  extract(request: ExtractionsRequest): Promise<ExtractionsResponse> {
    return this.post<ExtractionsResponse>('/api/alpha/extractions', {
      model: this.options.extractionModel,
      state: request.state,
      fields: request.fields,
    });
  }

  private async post<T>(path: string, body: unknown): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}${path}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.options.apiKey}`,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (e) {
      // В тексте ошибки только адрес и причина: ключ сюда не попадает
      throw new DecisionApiError(`${path}: ${(e as Error).message}`);
    }
    const text = await res.text();
    if (!res.ok) throw new DecisionApiError(`${path}: HTTP ${res.status}: ${text.slice(0, 300)}`, res.status);
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new DecisionApiError(`${path}: ответ не JSON`, res.status);
    }
  }
}
