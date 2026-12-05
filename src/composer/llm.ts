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
