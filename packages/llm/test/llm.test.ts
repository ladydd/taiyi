import { describe, expect, it } from 'vitest';
import { LlmHttpError, ScriptExhaustedError, minimalSchema, openaiCompatible, scripted } from '../src/index';

type Call = { url: string; body: Record<string, unknown>; headers: Record<string, string> };

function mockFetch(responses: (() => Response)[]): { fetch: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  let i = 0;
  const f = (async (url: string | URL, init?: RequestInit) => {
    if (init?.signal?.aborted) throw init.signal.reason;
    calls.push({ url: String(url), body: JSON.parse(String(init?.body)), headers: init?.headers as Record<string, string> });
    const r = responses[i++];
    if (!r) throw new Error('no more mock responses');
    return r();
  }) as unknown as typeof fetch;
  return { fetch: f, calls };
}

const json = (status: number, body: unknown) => () =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('openaiCompatible', () => {
  it('sends a Chat Completions request and parses tool calls and usage', async () => {
    const { fetch, calls } = mockFetch([
      json(200, {
        choices: [
          {
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [{ id: 'c1', type: 'function', function: { name: 'respond', arguments: '{"a":1}' } }],
            },
          },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 3 },
      }),
    ]);
    const m = openaiCompatible({ baseUrl: 'https://api.example.com/v1/', model: 'm1', apiKey: 'k', fetch, extraBody: { reasoning_effort: 'low' } });
    const r = await m.complete({
      messages: [{ role: 'user', content: 'hi' }],
      tools: [{ name: 'respond', description: 'd', parameters: { type: 'object', $schema: 'x', additionalProperties: false, properties: { a: { type: 'number' } } } }],
      toolChoice: 'required',
    });
    expect(calls[0]!.url).toBe('https://api.example.com/v1/chat/completions');
    expect(calls[0]!.headers.authorization).toBe('Bearer k');
    expect(calls[0]!.body.reasoning_effort).toBe('low');
    expect(calls[0]!.body.tool_choice).toBe('required');
    const params = (calls[0]!.body.tools as { function: { parameters: Record<string, unknown> } }[])[0]!.function.parameters;
    expect(params).toEqual({ type: 'object', properties: { a: { type: 'number' } } });
    expect(r.toolCalls).toEqual([{ id: 'c1', name: 'respond', arguments: '{"a":1}' }]);
    expect(r.usage).toEqual({ inputTokens: 10, outputTokens: 3 });
  });

  it('round-trips provider-private fields (thought signatures, reasoning_content)', async () => {
    const { fetch, calls } = mockFetch([
      json(200, {
        choices: [
          {
            message: {
              role: 'assistant',
              content: '',
              reasoning_content: 'thinking...',
              tool_calls: [
                { id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{}' }, extra_content: { google: { thought_signature: 'SIG' } } },
              ],
            },
          },
        ],
      }),
      json(200, { choices: [{ message: { role: 'assistant', content: 'ok' } }] }),
    ]);
    const m = openaiCompatible({ baseUrl: 'https://x', model: 'm', apiKey: 'k', fetch });
    const first = await m.complete({ messages: [{ role: 'user', content: 'go' }] });
    expect(first.message.providerFields).toEqual({ reasoning_content: 'thinking...' });
    expect(first.toolCalls[0]!.providerFields).toEqual({ extra_content: { google: { thought_signature: 'SIG' } } });

    await m.complete({ messages: [{ role: 'user', content: 'go' }, first.message, { role: 'tool', toolCallId: 'c1', content: 'data' }] });
    const sent = (calls[1]!.body.messages as Record<string, unknown>[])[1]!;
    expect(sent.reasoning_content).toBe('thinking...');
    expect((sent.tool_calls as Record<string, unknown>[])[0]!.extra_content).toEqual({ google: { thought_signature: 'SIG' } });
  });

  it('retries 429/5xx with backoff, then succeeds', async () => {
    const { fetch, calls } = mockFetch([
      json(429, { error: 'slow down' }),
      json(503, { error: 'busy' }),
      json(200, { choices: [{ message: { role: 'assistant', content: 'ok' } }] }),
    ]);
    const m = openaiCompatible({ baseUrl: 'https://x', model: 'm', apiKey: 'k', fetch, retryBaseMs: 1 });
    const r = await m.complete({ messages: [{ role: 'user', content: 'hi' }] });
    expect(r.message.content).toBe('ok');
    expect(calls).toHaveLength(3);
  });

  it('does not retry 4xx and never leaks the api key in errors', async () => {
    const { fetch, calls } = mockFetch([json(400, { error: 'bad request' })]);
    const m = openaiCompatible({ baseUrl: 'https://x', model: 'm', apiKey: 'SECRET-KEY', fetch, retryBaseMs: 1 });
    const err = await m.complete({ messages: [{ role: 'user', content: 'hi' }] }).catch((e) => e);
    expect(err).toBeInstanceOf(LlmHttpError);
    expect(String(err.message)).not.toContain('SECRET-KEY');
    expect(calls).toHaveLength(1);
  });

  it('honours an abort signal', async () => {
    const { fetch } = mockFetch([json(200, {})]);
    const m = openaiCompatible({ baseUrl: 'https://x', model: 'm', apiKey: 'k', fetch });
    const ac = new AbortController();
    ac.abort(new Error('stop'));
    await expect(m.complete({ messages: [{ role: 'user', content: 'hi' }], signal: ac.signal })).rejects.toThrow('stop');
  });
});

describe('minimalSchema', () => {
  it('drops unsupported keywords but keeps property names that look like keywords', () => {
    const s = { $schema: 'x', type: 'object', properties: { $ref: { type: 'string', additionalProperties: false } } };
    expect(minimalSchema(s)).toEqual({ type: 'object', properties: { $ref: { type: 'string' } } });
  });

  it('removes constraints that blow up constrained decoding, keeping structure', () => {
    const s = {
      type: 'object',
      required: ['kind', 'pattern'],
      properties: {
        kind: { const: 'file_matches' },
        pattern: { type: 'string', minLength: 1, maxLength: 2000, pattern: '^x' },
        n: { type: 'integer', minimum: 0, maximum: 9, default: 1 },
        list: { type: 'array', items: { type: 'string', format: 'date-time' }, maxItems: 20 },
        either: { oneOf: [{ type: 'string' }, { type: 'number' }] },
      },
    };
    expect(minimalSchema(s)).toEqual({
      type: 'object',
      required: ['kind', 'pattern'],
      properties: {
        kind: { enum: ['file_matches'] },
        pattern: { type: 'string' },
        n: { type: 'integer' },
        list: { type: 'array', items: { type: 'string' } },
        either: { anyOf: [{ type: 'string' }, { type: 'number' }] },
      },
    });
  });
});

describe('scripted', () => {
  it('returns responses per tag in order and records requests', async () => {
    const m = scripted({ 'yin:yin.plan': [{ content: 'a' }, { toolCalls: [{ name: 'respond', arguments: { x: 1 } }] }] });
    const r1 = await m.complete({ tag: 'yin:yin.plan', messages: [{ role: 'user', content: 'q1' }] });
    const r2 = await m.complete({ tag: 'yin:yin.plan', messages: [{ role: 'user', content: 'q2' }] });
    expect(r1.message.content).toBe('a');
    expect(JSON.parse(r2.toolCalls[0]!.arguments)).toEqual({ x: 1 });
    expect(m.requests.map((r) => (r.messages[0] as { content: string }).content)).toEqual(['q1', 'q2']);
    expect(m.remaining()).toEqual({ 'yin:yin.plan': 0 });
  });

  it('throws when the script runs out, so extra calls are visible', async () => {
    const m = scripted({ t: [] });
    await expect(m.complete({ tag: 't', messages: [] })).rejects.toBeInstanceOf(ScriptExhaustedError);
  });

  it('supports dynamic responses computed from the request', async () => {
    const m = scripted({ t: [(req) => ({ content: `echo:${req.messages.length}` })] });
    const r = await m.complete({ tag: 't', messages: [{ role: 'user', content: 'x' }] });
    expect(r.message.content).toBe('echo:1');
  });
});
