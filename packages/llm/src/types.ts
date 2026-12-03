/*
 * The model layer. It only knows how to talk to a model. It knows nothing about seats,
 * phases or the S-line, and it depends on no other @taiyi package.
 */

export interface ToolCall {
  id: string;
  name: string;
  /** Raw JSON string, exactly as the model produced it. */
  arguments: string;
  /** Provider-private fields on the tool call (e.g. Gemini thought signatures). Echoed back verbatim. */
  providerFields?: Record<string, unknown>;
}

export type ChatMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string }
  | {
      role: 'assistant';
      content: string | null;
      toolCalls?: ToolCall[];
      /** Provider-private fields on the message (e.g. DeepSeek reasoning_content). Echoed back verbatim. */
      providerFields?: Record<string, unknown>;
    }
  | { role: 'tool'; toolCallId: string; content: string };

export interface ToolDef {
  name: string;
  description: string;
  /** JSON Schema (minimal subset) for the arguments object. */
  parameters: Record<string, unknown>;
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
}

export interface CompletionRequest {
  messages: ChatMessage[];
  tools?: ToolDef[];
  /** 'required' forces a tool call (used for structured output). */
  toolChoice?: 'auto' | 'required';
  temperature?: number;
  signal?: AbortSignal;
  /** Opaque routing label, e.g. "yin:yin.plan". Used by the scripted model and for logs. */
  tag?: string;
}

export interface CompletionResponse {
  message: Extract<ChatMessage, { role: 'assistant' }>;
  toolCalls: ToolCall[];
  usage: Usage;
}

export interface ChatModel {
  /** Human-readable model id, e.g. "deepseek-v4-pro" or "scripted". */
  readonly id: string;
  complete(req: CompletionRequest): Promise<CompletionResponse>;
}

export function addUsage(a: Usage, b: Usage): Usage {
  return { inputTokens: a.inputTokens + b.inputTokens, outputTokens: a.outputTokens + b.outputTokens };
}

export const ZERO_USAGE: Usage = { inputTokens: 0, outputTokens: 0 };
