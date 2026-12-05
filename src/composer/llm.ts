import Anthropic from '@anthropic-ai/sdk';

export interface ToolCall {
  system: string;
  user: string;
  name: string;
  description: string;
  schema: Record<string, unknown>;
  maxTokens?: number;
}

export interface Llm {
  tool<T>(call: ToolCall): Promise<T>;
}

// Модель за своим интерфейсом: структурированный ответ через принудительный вызов инструмента
export class AnthropicLlm implements Llm {
  private client: Anthropic;

  constructor(apiKey: string, private model: string, private timeoutMs = 45_000) {
    this.client = new Anthropic({ apiKey, timeout: timeoutMs, maxRetries: 1 });
  }

  async tool<T>(call: ToolCall): Promise<T> {
    const res = await this.client.messages.create({
      model: this.model,
      max_tokens: call.maxTokens ?? 2000,
      system: call.system,
      tools: [{ name: call.name, description: call.description, input_schema: call.schema as Anthropic.Tool.InputSchema }],
      tool_choice: { type: 'tool', name: call.name },
      messages: [{ role: 'user', content: call.user }],
    });
    const block = res.content.find((b) => b.type === 'tool_use');
    if (!block || block.type !== 'tool_use') throw new Error('Модель не вернула структуру');
    return block.input as T;
  }
}

// Любой OpenAI-совместимый API: GigaChat на cloud.ru, YandexGPT и др.
export class OpenAiCompatibleLlm implements Llm {
  constructor(
    private baseUrl: string,
    private apiKey: string,
    private model: string,
    private timeoutMs = 60_000,
  ) {}

  private async post(body: Record<string, unknown>): Promise<{ choices?: { message?: { content?: string; tool_calls?: { function?: { arguments?: string } }[] } }[] }> {
    const res = await fetch(`${this.baseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.apiKey}` },
      body: JSON.stringify({ model: this.model, temperature: 0.4, ...body }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) throw new Error(`LLM ${res.status}: ${(await res.text()).slice(0, 300)}`);
    return res.json() as never;
  }

  async tool<T>(call: ToolCall): Promise<T> {
    const messages = [
      { role: 'system', content: call.system },
      { role: 'user', content: call.user },
    ];
    try {
      const r = await this.post({
        messages,
        max_tokens: call.maxTokens ?? 2000,
        tools: [{ type: 'function', function: { name: call.name, description: call.description, parameters: call.schema } }],
        tool_choice: { type: 'function', function: { name: call.name } },
      });
      const msg = r.choices?.[0]?.message;
      const args = msg?.tool_calls?.[0]?.function?.arguments;
      if (args) return JSON.parse(args) as T;
      if (msg?.content) return extractJson<T>(msg.content);
    } catch (e) {
      if (!/LLM 4\d\d/.test((e as Error).message)) throw e;
    }
    // модель без вызова инструментов: просим чистый JSON по схеме
    const r = await this.post({
      messages: [
        { role: 'system', content: `${call.system}\nОтветь только JSON-объектом без пояснений, строго по схеме:\n${JSON.stringify(call.schema)}` },
        { role: 'user', content: call.user },
      ],
      max_tokens: call.maxTokens ?? 2000,
    });
    return extractJson<T>(r.choices?.[0]?.message?.content ?? '');
  }
}

function extractJson<T>(text: string): T {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('Модель не вернула JSON');
  return JSON.parse(text.slice(start, end + 1)) as T;
}
