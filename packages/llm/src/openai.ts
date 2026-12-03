import type { ChatMessage, ChatModel, CompletionRequest, CompletionResponse, ToolCall } from './types';

/**
 * OpenAI-compatible Chat Completions adapter, built on fetch. Works with any provider that speaks
 * the protocol (DeepSeek, Gemini's /v1beta/openai endpoint, ...).
 *
 * Two provider quirks are handled here:
 * - Thinking models attach private fields to assistant messages and tool calls (Gemini thought
 *   signatures, DeepSeek reasoning_content). They are kept in `providerFields` and sent back verbatim
 *   on the next turn (unless `echoProviderFields` is false).
 * - JSON Schema support varies; tool parameter schemas are reduced to a minimal subset.
 */

export interface OpenAICompatibleOptions {
  baseUrl: string;
  model: string;
  apiKey: string;
  /** Merged into every request body (e.g. { reasoning_effort: 'low' }). */
  extraBody?: Record<string, unknown>;
  echoProviderFields?: boolean;
  maxRetries?: number;
  /** Base delay for exponential backoff. */
  retryBaseMs?: number;
  fetch?: typeof fetch;
}

export class LlmHttpError extends Error {
  constructor(
    readonly status: number,
    readonly bodySnippet: string,
    readonly model: string,
  ) {
    super(`model "${model}" returned HTTP ${status}: ${bodySnippet}`);
    this.name = 'LlmHttpError';
  }
}

/*
 * Keywords removed before a schema is sent to a provider. Some layers reject them outright; Gemini
 * also rejects schemas whose constraints compile to "too many states" (length limits, numeric bounds,
 * regex patterns, especially when nested). The receiving side re-validates everything with zod, so
 * the model only needs the shape: types, properties, required, enums, descriptions.
 */
const UNSUPPORTED_SCHEMA_KEYS = new Set([
  '$schema', '$id', '$ref', '$defs', 'definitions', 'additionalProperties', '$comment',
  'minLength', 'maxLength', 'minItems', 'maxItems', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum',
  'multipleOf', 'pattern', 'format', 'default', 'examples', 'uniqueItems', 'minProperties', 'maxProperties', 'title',
]);

/** Reduce a JSON Schema to the structural subset every OpenAI-compatible layer accepts. */
export function minimalSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(minimalSchema);
  if (schema && typeof schema === 'object') {
    const out: Record<string, unknown> = {};
    for (const [rawKey, v] of Object.entries(schema as Record<string, unknown>)) {
      if (UNSUPPORTED_SCHEMA_KEYS.has(rawKey)) continue;
      // oneOf is not universally supported; anyOf is, and zod re-validates the exact branch.
      const k = rawKey === 'oneOf' ? 'anyOf' : rawKey;
      if (k === 'const') {
        out.enum = [v];
        continue;
      }
      // Keep user-named properties intact; only recurse into their schemas.
      out[k] = k === 'properties' && v && typeof v === 'object'
        ? Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([pk, pv]) => [pk, minimalSchema(pv)]))
        : minimalSchema(v);
    }
    return out;
  }
  return schema;
}

const KNOWN_MESSAGE_KEYS = new Set(['role', 'content', 'tool_calls', 'refusal', 'annotations', 'audio', 'function_call']);
const KNOWN_TOOLCALL_KEYS = new Set(['id', 'type', 'function', 'index']);

function pickUnknown(obj: Record<string, unknown>, known: Set<string>): Record<string, unknown> | undefined {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) if (!known.has(k) && v !== undefined && v !== null) out[k] = v;
  return Object.keys(out).length ? out : undefined;
}

function toWire(m: ChatMessage, echo: boolean): Record<string, unknown> {
  switch (m.role) {
    case 'system':
    case 'user':
      return { role: m.role, content: m.content };
    case 'tool':
      return { role: 'tool', tool_call_id: m.toolCallId, content: m.content };
    case 'assistant': {
      const wire: Record<string, unknown> = { role: 'assistant', content: m.content ?? '' };
      if (m.toolCalls?.length) {
        wire.tool_calls = m.toolCalls.map((tc) => ({
          id: tc.id,
          type: 'function',
          function: { name: tc.name, arguments: tc.arguments },
          ...(echo && tc.providerFields ? tc.providerFields : {}),
        }));
      }
      if (echo && m.providerFields) Object.assign(wire, m.providerFields);
      return wire;
    }
  }
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(t);
        reject(signal.reason);
      },
      { once: true },
    );
  });

export function openaiCompatible(opts: OpenAICompatibleOptions): ChatModel {
  const doFetch = opts.fetch ?? globalThis.fetch;
  const url = `${opts.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const echo = opts.echoProviderFields ?? true;
  const maxRetries = opts.maxRetries ?? 2;
  const baseMs = opts.retryBaseMs ?? 500;

  return {
    id: opts.model,
    async complete(req: CompletionRequest): Promise<CompletionResponse> {
      const body: Record<string, unknown> = {
        model: opts.model,
        messages: req.messages.map((m) => toWire(m, echo)),
        ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
        ...(opts.extraBody ?? {}),
      };
      if (req.tools?.length) {
        body.tools = req.tools.map((t) => ({
          type: 'function',
          function: { name: t.name, description: t.description, parameters: minimalSchema(t.parameters) },
        }));
        body.tool_choice = req.toolChoice ?? 'auto';
      }

      let lastErr: unknown;
      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        if (attempt > 0) await sleep(baseMs * 2 ** (attempt - 1), req.signal);
        let res: Response;
        try {
          res = await doFetch(url, {
            method: 'POST',
            headers: { 'content-type': 'application/json', authorization: `Bearer ${opts.apiKey}` },
            body: JSON.stringify(body),
            ...(req.signal ? { signal: req.signal } : {}),
          });
        } catch (e) {
          if (req.signal?.aborted) throw e;
          lastErr = e; // network error: retry
          continue;
        }
        if (res.status === 429 || res.status >= 500) {
          lastErr = new LlmHttpError(res.status, (await res.text()).slice(0, 500), opts.model);
          continue;
        }
        if (!res.ok) throw new LlmHttpError(res.status, (await res.text()).slice(0, 500), opts.model);

        const json = (await res.json()) as {
          choices?: { message?: Record<string, unknown> }[];
          usage?: { prompt_tokens?: number; completion_tokens?: number };
        };
        const raw = json.choices?.[0]?.message;
        if (!raw) throw new LlmHttpError(res.status, 'response has no choices[0].message', opts.model);

        const toolCalls: ToolCall[] = ((raw.tool_calls as Record<string, unknown>[] | undefined) ?? []).map((tc, i) => {
          const fn = (tc.function ?? {}) as { name?: string; arguments?: string };
          const extra = pickUnknown(tc, KNOWN_TOOLCALL_KEYS);
          return {
            id: typeof tc.id === 'string' && tc.id ? tc.id : `call_${i}`,
            name: fn.name ?? '',
            arguments: fn.arguments ?? '{}',
            ...(extra ? { providerFields: extra } : {}),
          };
        });
        const providerFields = pickUnknown(raw, KNOWN_MESSAGE_KEYS);
        return {
          message: {
            role: 'assistant',
            content: typeof raw.content === 'string' ? raw.content : null,
            ...(toolCalls.length ? { toolCalls } : {}),
            ...(providerFields ? { providerFields } : {}),
          },
          toolCalls,
          usage: {
            inputTokens: json.usage?.prompt_tokens ?? 0,
            outputTokens: json.usage?.completion_tokens ?? 0,
          },
        };
      }
      throw lastErr;
    },
  };
}
