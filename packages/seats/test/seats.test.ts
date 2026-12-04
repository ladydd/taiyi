import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { z } from 'zod';
import { scripted } from '@taiyi/llm';
import type { TaskDispatch } from '@taiyi/protocol';
import {
  SandboxError,
  StructuredOutputError,
  TaskBodyWire,
  finalizeAmendment,
  finalizeDecision,
  finalizeTaskBody,
  normalizeWire,
  toolParameters,
  renderBoardForYin,
  yangExecutePrompt,
  resolveInSandbox,
  respondStructured,
  runYangTool,
  type BoardView,
  type ToolRecorder,
  type YangToolContext,
} from '../src/index';

const dirs: string[] = [];
function tempRoot(): string {
  const d = mkdtempSync(join(tmpdir(), 'taiyi-seats-'));
  dirs.push(d);
  return d;
}
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe('resolveInSandbox (P3)', () => {
  it('any path either resolves inside the root or is rejected', () => {
    const root = tempRoot();
    const ws = join(root, 'ws');
    mkdirSync(join(ws, 'sub'), { recursive: true });
    const segment = fc.oneof(fc.constantFrom('..', '.', 'sub', 'a.ts', 'x', '', 'C:', '\\', '/'), fc.string({ maxLength: 4 }));
    fc.assert(
      fc.property(fc.array(segment, { minLength: 1, maxLength: 6 }), fc.constantFrom('/', '\\'), (segs, sep) => {
        const p = segs.join(sep);
        let resolved: string | undefined;
        try {
          resolved = resolveInSandbox(ws, p);
        } catch (e) {
          expect(e).toBeInstanceOf(SandboxError);
          return;
        }
        const real = resolveInSandbox(ws, '.');
        const a = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
        const b = process.platform === 'win32' ? real.toLowerCase() : real;
        expect(a === b || a.startsWith(b + (process.platform === 'win32' ? '\\' : '/'))).toBe(true);
      }),
      { numRuns: 500 },
    );
  });

  it('rejects the classic escapes', () => {
    const ws = tempRoot();
    for (const p of ['../x', 'a/../../x', '/etc/passwd', 'C:\\Windows', '\\\\server\\share', 'D:x', 'a\0b', '']) {
      expect(() => resolveInSandbox(ws, p), p).toThrow(SandboxError);
    }
  });

  it('rejects a symlink that points outside', () => {
    const root = tempRoot();
    const ws = join(root, 'ws');
    const outside = join(root, 'outside');
    mkdirSync(ws);
    mkdirSync(outside);
    writeFileSync(join(outside, 'secret.txt'), 'nope');
    try {
      symlinkSync(outside, join(ws, 'link'), 'junction');
    } catch {
      return; // symlinks not permitted on this machine; the property test still covers '..'
    }
    expect(() => resolveInSandbox(ws, 'link/secret.txt')).toThrow(SandboxError);
  });
});

function toolCtx(root: string, over: Partial<YangToolContext> = {}): YangToolContext & { log: { tool: string; ok: boolean; output: string }[] } {
  const log: { tool: string; ok: boolean; output: string }[] = [];
  let seq = 100;
  const recorder: ToolRecorder = {
    call: () => {},
    result: (_id, tool, ok, output) => {
      log.push({ tool, ok, output });
      return ++seq;
    },
  };
  return {
    root,
    tmpDir: join(root, '..', 'tmp'),
    commands: ['node'],
    runProcess: async () => ({ exitCode: 0, stdout: 'ran', stderr: '', timedOut: false, aborted: false }),
    maxChars: 50,
    commandTimeoutMs: 1000,
    taskId: 'T1',
    attempt: 1,
    tripwires: [{ id: 'w1', when: 'a dependency is needed' }],
    recorder,
    log,
    ...over,
  };
}

describe('yang tools', () => {
  it('run_command asks for node to be confined to the workspace and tmp', async () => {
    const ws = tempRoot();
    let seen: unknown;
    const ctx = toolCtx(ws, {
      runProcess: async (req) => {
        seen = req.confine;
        return { exitCode: 0, stdout: '', stderr: '', timedOut: false, aborted: false };
      },
    });
    await runYangTool('run_command', JSON.stringify({ command: 'node', args: ['a.js'] }), 'c1', ctx);
    const real = resolveInSandbox(ws, '.');
    expect(seen).toEqual({ read: [real, ctx.tmpDir], write: [real, ctx.tmpDir] });
  });

  it('write then read, with evidence pointer and truncation', async () => {
    const ws = tempRoot();
    const ctx = toolCtx(ws);
    const w = await runYangTool('write_file', JSON.stringify({ path: 'src/a.ts', content: 'x'.repeat(120) }), 'c1', ctx);
    expect(w).toMatchObject({ kind: 'continue' });
    expect(readFileSync(join(ws, 'src/a.ts'), 'utf8')).toHaveLength(120);
    const r = await runYangTool('read_file', JSON.stringify({ path: 'src/a.ts' }), 'c2', ctx);
    expect(r.kind === 'continue' && r.content).toMatch(/truncated \(70 more chars\)\. Full output: \[evidence #102\]/);
    expect(ctx.log[1]!.output).toHaveLength(120); // the full content is what gets recorded
  });

  it('answers errors in a way a model can act on', async () => {
    const ws = tempRoot();
    writeFileSync(join(ws, 'hello.txt'), 'hi');
    const ctx = toolCtx(ws);
    const missing = await runYangTool('read_file', JSON.stringify({ path: 'nope.txt' }), 'c1', ctx);
    expect(missing.kind === 'continue' && missing.content).toMatch(/does not exist[\s\S]*hello\.txt/);
    const escape = await runYangTool('read_file', JSON.stringify({ path: '../x' }), 'c2', ctx);
    expect(escape.kind === 'continue' && escape.content).toMatch(/Invalid arguments|outside the workspace/);
    const badCmd = await runYangTool('run_command', JSON.stringify({ command: 'powershell', args: [] }), 'c3', ctx);
    expect(badCmd.kind === 'continue' && badCmd.content).toMatch(/not allowed\. Allowed commands: node/);
    const unknown = await runYangTool('rm_rf', '{}', 'c4', ctx);
    expect(unknown.kind === 'continue' && unknown.content).toMatch(/Unknown tool/);
    const loosen = await runYangTool('run_command', JSON.stringify({ command: 'node', args: ['--allow-fs-read=*', 'x.js'] }), 'c5', ctx);
    expect(loosen.kind === 'continue' && loosen.content).toMatch(/node options are not allowed/);
  });

  it('deliver fills missing notes with null; tripwire must be a known id', async () => {
    const ws = tempRoot();
    const ctx = toolCtx(ws);
    const d = await runYangTool('deliver', JSON.stringify({ summary: 'done', notes: { observation: 'saw x' } }), 'c1', ctx);
    expect(d).toMatchObject({ kind: 'deliver', delivery: { notes: { observation: 'saw x', inference: null, suggestion: null } } });
    const badTw = await runYangTool('report_tripwire', JSON.stringify({ tripwireId: 'nope', observation: 'x' }), 'c2', ctx);
    expect(badTw.kind).toBe('continue');
    const tw = await runYangTool('report_tripwire', JSON.stringify({ tripwireId: 'w1', observation: 'need lodash' }), 'c3', ctx);
    expect(tw).toMatchObject({ kind: 'tripwire', report: { tripwireId: 'w1' } });
  });
});

describe('read_file line numbers', () => {
  it('are off by default and 1-based positions in the file when asked for, offset included', async () => {
    const ws = tempRoot();
    writeFileSync(join(ws, 't.txt'), 'alpha\nbeta\ngamma\ndelta');
    const ctx = toolCtx(ws, { maxChars: 1000 });
    const plain = await runYangTool('read_file', JSON.stringify({ path: 't.txt' }), 'c1', ctx);
    expect(plain.kind === 'continue' && plain.content).toMatch(/^alpha\nbeta/);
    await runYangTool('read_file', JSON.stringify({ path: 't.txt', lineNumbers: true }), 'c2', ctx);
    expect(ctx.log[1]!.output).toBe('1: alpha\n2: beta\n3: gamma\n4: delta');
    await runYangTool('read_file', JSON.stringify({ path: 't.txt', lineNumbers: true, offset: 2, limit: 1 }), 'c3', ctx);
    expect(ctx.log[2]!.output).toBe('3: gamma');
  });
});

describe('what the executor is told', () => {
  const task: TaskDispatch = {
    taskId: 'T1',
    attempt: 2,
    executor: 'yang',
    goal: 'parse',
    constraints: [],
    criteria: [
      { id: 'c1', description: 'cases', check: { kind: 'function_cases', module: 'p.ts', export: 'parse', timeoutMs: 30_000, cases: [{ args: ['1'], expected: 1 }, { args: ['x'], expected: null, throws: true }] } },
      { id: 'c2', description: 'shape', check: { kind: 'json_schema', path: 'out.json', schema: { type: 'object', required: ['issues'], properties: { issues: { type: 'array' } } } } },
    ],
    fixtures: [],
    advisories: [],
    tripwires: [],
    budget: { maxToolSteps: 5, timeoutMs: 1000 },
    lesson: null,
  };

  it('a throws case reads "throws an error", not "→ null"', () => {
    const text = yangExecutePrompt({ task, rulings: [] }).user;
    expect(text).toContain('parse("x") → throws an error');
    expect(text).not.toContain('parse("x") → null');
  });

  it('an open json_schema check shows the schema itself', () => {
    expect(yangExecutePrompt({ task, rulings: [] }).user).toContain('Schema for c2 (out.json must conform):\n{"type":"object","required":["issues"]');
  });

  it('rulings from an earlier attempt and another lane are shown and say where they come from', () => {
    const text = yangExecutePrompt({
      task,
      rulings: [
        { taskId: 'T1', attempt: 1, round: 1, text: 'empty input returns []' },
        { taskId: 'T1-yang', attempt: 1, round: 1, text: 'trim first' },
        { taskId: 'T1', attempt: 2, round: 1, text: 'now' },
      ],
    }).user;
    expect(text).toContain('- attempt 1, round 1: empty input returns []');
    expect(text).toContain('- T1-yang attempt 1, round 1: trim first');
    expect(text).toContain('- round 1: now');
  });

  it('the application context goes into the background block, apart from the request', () => {
    const p = yangExecutePrompt({ task, rulings: [], context: 'Repository: a TypeScript monorepo.' });
    expect(p.user.startsWith('Background for this run (from the application):\nRepository: a TypeScript monorepo.')).toBe(true);
    expect(yangExecutePrompt({ task, rulings: [] }).user).not.toContain('Background for this run');
  });
});

describe('respondStructured', () => {
  const Wire = z.object({ n: z.number() });

  it('retries with the validation error fed back, then succeeds', async () => {
    const m = scripted({
      t: [{ toolCalls: [{ name: 'respond', arguments: { n: 'one' } }] }, { toolCalls: [{ name: 'respond', arguments: { n: 1 } }] }],
    });
    const r = await respondStructured({ model: m, tag: 't', system: 's', user: 'u', wire: Wire, finalize: (w) => w.n });
    expect(r).toMatchObject({ value: 1, attempts: 2 });
    const second = m.requests[1]!.messages;
    const feedback = second[second.length - 1]!;
    expect(feedback.role).toBe('tool');
    expect((feedback as { content: string }).content).toMatch(/invalid: n:/);
  });

  it('wraps a union schema so the tool parameters are an object at the root (Gemini rejects root anyOf)', async () => {
    const Union = z.discriminatedUnion('verdict', [z.object({ verdict: z.literal('accept') }), z.object({ verdict: z.literal('clarify'), reason: z.string() })]);
    const m = scripted({
      t: [{ toolCalls: [{ name: 'respond', arguments: { value: { verdict: 'clarify', reason: 'why' } } }] }, { toolCalls: [{ name: 'respond', arguments: { verdict: 'accept' } }] }],
    });
    const a = await respondStructured({ model: m, tag: 't', system: 's', user: 'u', wire: Union, finalize: (w) => w });
    expect(a.value).toEqual({ verdict: 'clarify', reason: 'why' });
    const params = m.requests[0]!.tools![0]!.parameters;
    expect(params.type).toBe('object');
    expect(params.required).toEqual(['value']);
    // tolerant: an unwrapped reply is accepted too
    const b = await respondStructured({ model: m, tag: 't', system: 's', user: 'u', wire: Union, finalize: (w) => w });
    expect(b.value).toEqual({ verdict: 'accept' });
  });

  it('accepts JSON in plain text when the model ignores the tool', async () => {
    const m = scripted({ t: [{ content: 'Sure:\n```json\n{"n": 7}\n```' }] });
    const r = await respondStructured({ model: m, tag: 't', system: 's', user: 'u', wire: Wire, finalize: (w) => w.n });
    expect(r.value).toBe(7);
  });

  it('gives up after 3 attempts with a StructuredOutputError', async () => {
    const bad = { toolCalls: [{ name: 'respond', arguments: { n: 'x' } }] };
    const m = scripted({ t: [bad, bad, bad] });
    await expect(respondStructured({ model: m, tag: 't', system: 's', user: 'u', wire: Wire, finalize: (w) => w })).rejects.toBeInstanceOf(StructuredOutputError);
  });
});

describe('function_cases on the wire', () => {
  const body = (cases: unknown) => ({
    goal: 'g',
    criteria: [{ id: 'c1', description: 'd', check: { kind: 'function_cases', module: 'a.js', export: 'f', cases } }],
  });
  it('parses argsJson / expectedJson into real values (no stringified arrays)', () => {
    const wire = TaskBodyWire.parse(normalizeWire(body([{ argsJson: '["a,b"]', expectedJson: '["a","b"]' }])));
    const t = finalizeTaskBody(wire);
    const check = t.criteria[0]!.check;
    expect(check.kind === 'function_cases' && check.cases[0]).toEqual({ args: ['a,b'], expected: ['a', 'b'] });
  });
  it('accepts the plain { args, expected } shape through normalisation', () => {
    const t = finalizeTaskBody(TaskBodyWire.parse(normalizeWire(body([{ args: [1, 2], expected: { ok: true } }]))));
    const check = t.criteria[0]!.check;
    expect(check.kind === 'function_cases' && check.cases[0]).toEqual({ args: [1, 2], expected: { ok: true } });
  });
  it('supports "must throw" cases and requires an expectation otherwise', () => {
    const t = finalizeTaskBody(TaskBodyWire.parse(body([{ argsJson: '["\\"abc"]', throws: true }])));
    const check = t.criteria[0]!.check;
    expect(check.kind === 'function_cases' && check.cases[0]).toEqual({ args: ['"abc'], expected: null, throws: true });
    expect(() => finalizeTaskBody(TaskBodyWire.parse(body([{ argsJson: '[]' }])))).toThrow(/expectedJson, or set throws/);
  });

  it('rejects invalid JSON and non-array arguments with a path', () => {
    expect(() => finalizeTaskBody(TaskBodyWire.parse(body([{ argsJson: '[a, b]', expectedJson: '1' }])))).toThrow(/argsJson.*not valid JSON|not valid JSON/);
    expect(() => finalizeTaskBody(TaskBodyWire.parse(body([{ argsJson: '"x"', expectedJson: '1' }])))).toThrow(/JSON array/);
  });
  it('the tool schema asks for strings, so nothing is left as an untyped {}', () => {
    expect(JSON.stringify(toolParameters(TaskBodyWire))).toContain('argsJson');
  });
});

describe('finalizeAmendment', () => {
  const original = { id: 'c2', description: 'cases', check: { kind: 'function_cases' as const, module: 'a.ts', export: 'f', cases: [{ args: [1], expected: 1 }], timeoutMs: 1000 } };
  it('a correction keeps the id and the check kind', () => {
    const ok = finalizeAmendment({ upheld: true, reason: 'r', criterion: { ...original, check: { ...original.check, cases: [{ args: [1], expected: 2 }] } } }, original);
    expect(ok.criterion!.check.kind === 'function_cases' && ok.criterion!.check.cases[0]!.expected).toBe(2);
    expect(() => finalizeAmendment({ upheld: true, reason: 'r', criterion: { ...original, id: 'c9' } }, original)).toThrow(/must keep id/);
    expect(() => finalizeAmendment({ upheld: true, reason: 'r', criterion: { id: 'c2', description: 'x', check: { kind: 'file_exists', path: 'a.ts' } } }, original)).toThrow(/must keep check kind/);
    expect(() => finalizeAmendment({ upheld: true, reason: 'r' }, original)).toThrow(/needs the corrected criterion/);
    expect(finalizeAmendment({ upheld: false, reason: 'no' }, original)).toEqual({ upheld: false, reason: 'no' });
  });
});

describe('finalizeDecision', () => {
  it('refuses actions that the budget no longer allows', () => {
    expect(() => finalizeDecision({ action: 'redispatch', taskId: 'T1', lesson: 'x' }, ['finish', 'abandon'])).toThrow(/not allowed now/);
    expect(finalizeDecision({ action: 'finish' }, ['finish'])).toEqual({ action: 'finish' });
  });
});

describe('renderBoardForYin', () => {
  it('labels claims as unverified and grades field notes', () => {
    const board: BoardView = {
      prompt: 'p',
      tasks: [
        {
          taskId: 'T1',
          goal: 'g',
          criteria: [{ id: 'c1', description: 'exists', check: { kind: 'file_exists', path: 'a.ts' } }],
          attempts: [
            {
              attempt: 1,
              lesson: null,
              outcome: 'delivered',
              dissents: [],
              claim: 'all good',
              observation: 'saw x',
              inference: 'maybe y',
              suggestion: 'do z',
              evidence: [7],
              verify: { taskId: 'T1', attempt: 1, passed: false, durationMs: 1, results: [{ criterionId: 'c1', status: 'fail', message: 'missing', expected: 'file', actual: 'none' }] },
              verifySeq: 9,
            },
          ],
        },
      ],
    };
    const text = renderBoardForYin(board);
    expect(text).toContain("yang's claim (UNVERIFIED): all good");
    expect(text).toContain('observation (fact reported by yang): saw x');
    expect(text).toContain("inference (yang's guess, treat with doubt): maybe y");
    expect(text).toContain('suggestion (advice only, you decide): do z');
    expect(text).toContain('❌ c1 fail: missing');
    expect(text).toContain('[evidence #9]');
  });
});

describe('sealed exam on the wire', () => {
  const fcCheck = (args: string, expected: string) => ({ kind: 'function_cases', module: 'a.ts', export: 'f', cases: [{ argsJson: args, expectedJson: expected }] });
  it('per-item sealed flags split into the open exam and the sealed part', () => {
    const body = finalizeTaskBody(
      TaskBodyWire.parse({
        goal: 'g',
        criteria: [
          { id: 'c1', description: 'open', check: fcCheck('["x"]', '"x"') },
          { id: 's1', description: 'sealed', check: fcCheck('["y"]', '"y"'), sealed: true },
        ],
        fixtures: [{ path: 'open.txt', content: 'o' }, { path: 'exam/s.mjs', content: 's', sealed: true }],
      }),
    );
    expect(body.criteria.map((c) => c.id)).toEqual(['c1']);
    expect(body.sealed.criteria.map((c) => c.id)).toEqual(['s1']);
    expect(body.fixtures.map((f) => f.path)).toEqual(['open.txt']);
    expect(body.sealed.fixtures.map((f) => f.path)).toEqual(['exam/s.mjs']);
  });

  it('the protocol shape { sealed: { criteria, fixtures } } is accepted too', () => {
    const raw = normalizeWire({
      goal: 'g',
      criteria: [{ id: 'c1', description: 'open', check: { kind: 'function_cases', module: 'a.ts', export: 'f', cases: [{ args: ['x'], expected: 'x' }] } }],
      sealed: { criteria: [{ id: 's1', description: 'sealed', check: { kind: 'function_cases', module: 'a.ts', export: 'f', cases: [{ args: ['y'], expected: 'y' }] } }], fixtures: [] },
    });
    const body = finalizeTaskBody(TaskBodyWire.parse(raw));
    expect(body.sealed.criteria[0]!.check).toMatchObject({ kind: 'function_cases', cases: [{ args: ['y'], expected: 'y' }] });
  });

  it('an exam with nothing open is refused: the executor must know what is expected', () => {
    expect(() =>
      finalizeTaskBody(TaskBodyWire.parse({ goal: 'g', criteria: [{ id: 's1', description: 'sealed', check: fcCheck('["y"]', '"y"'), sealed: true }] })),
    ).toThrow(/at least one criterion open/);
  });

  it('ids are shared: an open and a sealed criterion cannot both be c1', () => {
    expect(() =>
      finalizeTaskBody(
        TaskBodyWire.parse({
          goal: 'g',
          criteria: [
            { id: 'c1', description: 'open', check: fcCheck('["x"]', '"x"') },
            { id: 'c1', description: 'sealed', check: fcCheck('["y"]', '"y"'), sealed: true },
          ],
        }),
      ),
    ).toThrow(/duplicate criterion id/);
  });
});
