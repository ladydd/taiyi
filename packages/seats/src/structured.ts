import { z } from 'zod';
import { addUsage, ZERO_USAGE, type ChatMessage, type ChatModel, type ToolCall, type ToolDef, type Usage } from '@taiyi/llm';

/*
 * Structured output: the only tool offered is `respond`, whose parameters are the wire schema.
 * The reply is validated with zod; on failure the error is fed back and the model retries.
 */

export function toolParameters(schema: z.ZodType): Record<string, unknown> {
  return z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any', target: 'draft-7' }) as Record<string, unknown>;
}

/**
 * Function-calling APIs require the arguments schema to be an object at the root. A union
 * (e.g. AssessVerdict, YinDecision) compiles to a root anyOf, which providers reject (Gemini: 400).
 * Such schemas are wrapped as { value: <schema> } and unwrapped when the reply is parsed.
 */
export function respondParameters(schema: z.ZodType): { parameters: Record<string, unknown>; wrapped: boolean } {
  const s = toolParameters(schema);
  if (s.type === 'object') return { parameters: s, wrapped: false };
  const { $schema: _drop, ...inner } = s;
  return { parameters: { type: 'object', properties: { value: inner }, required: ['value'] }, wrapped: true };
}

export class StructuredOutputError extends Error {
  constructor(
    message: string,
    readonly attempts: number,
    readonly usage: Usage,
  ) {
    super(message);
    this.name = 'StructuredOutputError';
  }
}

export function describeError(e: unknown): string {
  if (e instanceof z.ZodError) {
    return e.issues.map((i) => `${i.path.map(String).join('.') || '(root)'}: ${i.message}`).join('; ');
  }
  return e instanceof Error ? e.message : String(e);
}

/** Pull a JSON object out of free text (```json fences or the outermost braces). */
export function extractJson(text: string): unknown {
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const candidate = fence ? fence[1]! : text;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end <= start) throw new Error('no JSON object found in the reply');
  return JSON.parse(candidate.slice(start, end + 1));
}

export interface StructuredRequest<W, T> {
  model: ChatModel;
  tag: string;
  system: string;
  user: string;
  wire: z.ZodType<W>;
  /** Convert + validate. May throw (ZodError or Error); the message is fed back to the model. */
  finalize: (wire: W) => T;
  /** Applied to the raw reply before validation (e.g. accept an equivalent legacy shape). */
  prepare?: (raw: unknown) => unknown;
  description?: string;
  temperature?: number;
  signal?: AbortSignal;
  maxRetries?: number;
}

export interface StructuredResult<T> {
  value: T;
  usage: Usage;
  attempts: number;
}

export async function respondStructured<W, T>(req: StructuredRequest<W, T>): Promise<StructuredResult<T>> {
  const { parameters, wrapped } = respondParameters(req.wire);
  const tool: ToolDef = {
    name: 'respond',
    description:
      req.description ??
      (wrapped
        ? 'Submit your answer. Call this exactly once; put your answer object in "value".'
        : 'Submit your answer. Call this exactly once with arguments matching the schema.'),
    parameters,
  };
  const unwrap = (raw: unknown): unknown =>
    wrapped && raw && typeof raw === 'object' && 'value' in (raw as Record<string, unknown>) ? (raw as Record<string, unknown>).value : raw;
  const messages: ChatMessage[] = [
    { role: 'system', content: req.system },
    { role: 'user', content: req.user },
  ];
  const maxRetries = req.maxRetries ?? 2;
  let usage = ZERO_USAGE;
  let lastError = 'no reply';

  for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
    const res = await req.model.complete({
      messages,
      tools: [tool],
      toolChoice: 'required',
      tag: req.tag,
      ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
      ...(req.signal ? { signal: req.signal } : {}),
    });
    usage = addUsage(usage, res.usage);
    messages.push(res.message);

    const respondCall: ToolCall | undefined = res.toolCalls.find((t) => t.name === 'respond');
    try {
      const raw = unwrap(respondCall ? JSON.parse(respondCall.arguments) : extractJson(res.message.content ?? ''));
      const parsed = req.wire.parse(req.prepare ? req.prepare(raw) : raw);
      return { value: req.finalize(parsed), usage, attempts: attempt };
    } catch (e) {
      lastError = describeError(e);
    }

    const feedback = `Your answer was invalid: ${lastError}. Call the respond tool again with corrected arguments.`;
    if (res.toolCalls.length) {
      for (const tc of res.toolCalls) {
        messages.push({ role: 'tool', toolCallId: tc.id, content: tc.name === 'respond' ? feedback : `Unknown tool "${tc.name}". Only "respond" is available.` });
      }
    } else {
      messages.push({ role: 'user', content: feedback });
    }
  }
  throw new StructuredOutputError(lastError, maxRetries + 1, usage);
}
