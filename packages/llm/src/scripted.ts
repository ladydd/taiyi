import type { ChatModel, CompletionRequest, CompletionResponse } from './types';

/**
 * A deterministic model for tests and offline demos. Responses are keyed by request tag
 * (e.g. "yin:yin.plan") and consumed in order. Asking for more responses than scripted throws,
 * so a test notices any unexpected extra call.
 */

export interface ScriptedStep {
  content?: string | null;
  toolCalls?: { name: string; arguments: unknown }[];
  providerFields?: Record<string, unknown>;
}

export type ScriptedResponse = ScriptedStep | ((req: CompletionRequest) => ScriptedStep);

export type Script = Record<string, ScriptedResponse[]>;

export class ScriptExhaustedError extends Error {
  constructor(tag: string, index: number) {
    super(`scripted model has no response #${index + 1} for tag "${tag}"`);
    this.name = 'ScriptExhaustedError';
  }
}

export interface ScriptedModel extends ChatModel {
  /** Every request received, in order. Tests use this to check what a seat was allowed to see. */
  readonly requests: CompletionRequest[];
  remaining(): Record<string, number>;
}

export function scripted(script: Script, id = 'scripted'): ScriptedModel {
  const cursor = new Map<string, number>();
  const requests: CompletionRequest[] = [];
  let callNo = 0;
  return {
    id,
    requests,
    remaining() {
      return Object.fromEntries(Object.entries(script).map(([k, v]) => [k, v.length - (cursor.get(k) ?? 0)]));
    },
    async complete(req): Promise<CompletionResponse> {
      if (req.signal?.aborted) throw req.signal.reason ?? new DOMException('aborted', 'AbortError');
      requests.push(structuredClone({ ...req, signal: undefined }));
      const tag = req.tag ?? '';
      const list = script[tag] ?? [];
      const i = cursor.get(tag) ?? 0;
      const entry = list[i];
      if (entry === undefined) throw new ScriptExhaustedError(tag, i);
      cursor.set(tag, i + 1);
      const step = typeof entry === 'function' ? entry(req) : entry;
      const toolCalls = (step.toolCalls ?? []).map((tc, j) => ({
        id: `call_${++callNo}_${j}`,
        name: tc.name,
        arguments: typeof tc.arguments === 'string' ? tc.arguments : JSON.stringify(tc.arguments),
      }));
      return {
        message: {
          role: 'assistant',
          content: step.content ?? null,
          ...(toolCalls.length ? { toolCalls } : {}),
          ...(step.providerFields ? { providerFields: step.providerFields } : {}),
        },
        toolCalls,
        usage: { inputTokens: 0, outputTokens: 0 },
      };
    },
  };
}
