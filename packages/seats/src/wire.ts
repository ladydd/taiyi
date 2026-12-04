import { z } from 'zod';
import {
  CommandCheck,
  type Criterion,
  FileExistsCheck,
  FileMatchesCheck,
  Fixture,
  FunctionCasesCheck,
  Id,
  RelPath,
  TaskBody,
  Tripwire,
  UnverifiableCheck,
  YinDecision,
  type DecisionAction,
} from '@taiyi/protocol';

/*
 * Wire shapes: what we ask the model to produce. They differ from protocol shapes in one place:
 * a json_schema check carries its schema as a JSON *string* (schemaJson), so the model never has to
 * emit an arbitrary nested schema object inside a tool call. finalize* converts wire -> protocol and
 * runs the full protocol validation.
 */

const JsonSchemaWire = z.object({
  kind: z.literal('json_schema'),
  path: RelPath,
  schemaJson: z.string().min(2).describe('A JSON Schema, serialized as a JSON string'),
});

/*
 * function_cases: arguments and expected values are arbitrary JSON. In a tool schema that is "{}",
 * and models then tend to stringify them (seen with Gemini: expected "[a, b, c]" instead of
 * ["a","b","c"]). So the model writes them as JSON text, which is unambiguous, and we parse it.
 */
const CaseWire = z.object({
  argsJson: z.string().min(2).describe('The arguments as a JSON array, e.g. ["a,b", 2]'),
  expectedJson: z.string().min(1).optional().describe('The expected return value as JSON, e.g. ["a","b"] or "x" or 42. Omit when throws is true.'),
  throws: z.boolean().optional().describe('true if the call must throw an error'),
});
const FunctionCasesWire = z.object({
  kind: z.literal('function_cases'),
  module: RelPath,
  export: z.string().min(1),
  cases: z.array(CaseWire).min(1),
  timeoutMs: z.number().int().positive().optional(),
});

export const CriterionWire = z.object({
  id: Id,
  description: z.string().min(1),
  check: z.discriminatedUnion('kind', [FileExistsCheck, FileMatchesCheck, JsonSchemaWire, CommandCheck, FunctionCasesWire, UnverifiableCheck]),
  sealed: z.boolean().optional().describe('true: a sealed check. The executor never sees it; only the verifier runs it.'),
});

/* A flag per criterion and per fixture rather than a nested "sealed" object: it keeps the tool schema small. */
const FixtureWire = Fixture.extend({
  sealed: z.boolean().optional().describe('true: a sealed exam file, written only into the verifier\'s copy, never into the executor\'s workspace'),
});

/**
 * Accept the plain protocol shape too ({ args, expected } / { schema }), as scripts and tests use it,
 * by converting it to the wire shape before validation.
 */
export function normalizeWire(raw: unknown): unknown {
  if (Array.isArray(raw)) return raw.map(normalizeWire);
  if (!raw || typeof raw !== 'object') return raw;
  const o = raw as Record<string, unknown>;
  // protocol shape of a task body: { ..., sealed: { criteria, fixtures } } -> per-item sealed flags
  if (o.sealed && typeof o.sealed === 'object' && !Array.isArray(o.sealed) && Array.isArray(o.criteria)) {
    const { sealed, ...rest } = o;
    const s = sealed as { criteria?: unknown[]; fixtures?: unknown[] };
    const flag = (xs: unknown[] | undefined) => (xs ?? []).map((x) => ({ ...(x as object), sealed: true }));
    return normalizeWire({
      ...rest,
      criteria: [...(o.criteria as unknown[]), ...flag(s.criteria)],
      fixtures: [...((o.fixtures as unknown[] | undefined) ?? []), ...flag(s.fixtures)],
    });
  }
  if (o.kind === 'function_cases' && Array.isArray(o.cases)) {
    return {
      ...o,
      cases: o.cases.map((c) => {
        const x = (c ?? {}) as Record<string, unknown>;
        const throws = x.throws === true;
        return {
          argsJson: typeof x.argsJson === 'string' ? x.argsJson : JSON.stringify(x.args ?? []),
          ...(throws ? { throws } : { expectedJson: typeof x.expectedJson === 'string' ? x.expectedJson : JSON.stringify(x.expected ?? null) }),
        };
      }),
    };
  }
  if (o.kind === 'json_schema' && o.schemaJson === undefined && o.schema !== undefined) {
    const { schema, ...rest } = o;
    return { ...rest, schemaJson: JSON.stringify(schema) };
  }
  return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, normalizeWire(v)]));
}

function parseJsonField(text: string, path: (string | number)[]): unknown {
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new z.ZodError([{ code: 'custom', path, message: `not valid JSON: ${(e as Error).message}`, input: text }]);
  }
}

export const TaskBodyWire = z.object({
  goal: z.string().min(1).describe('What yang must achieve, in one or two sentences'),
  constraints: z.array(z.string()).default([]),
  criteria: z.array(CriterionWire).min(1).describe('The exam. Each criterion uses a check from the menu. Mark the deciding checks sealed: true; keep at least one open.'),
  fixtures: z.array(FixtureWire).default([]).describe('Exam files the verifier writes before checking (yang cannot change them). Files used only by sealed checks must be sealed too.'),
  advisories: z.array(z.string()).default([]),
  tripwires: z.array(Tripwire).default([]),
});
export type TaskBodyWire = z.infer<typeof TaskBodyWire>;

export function finalizeTaskBody(w: z.input<typeof TaskBodyWire> | TaskBodyWire): TaskBody {
  const all = w.criteria.map((c, i) => ({ sealed: c.sealed === true, criterion: finalizeCriterion(c, i) }));
  const files = (w.fixtures ?? []).map(({ sealed, ...f }) => ({ sealed: sealed === true, fixture: f }));
  const open = all.filter((x) => !x.sealed).map((x) => x.criterion);
  if (open.length === 0) {
    throw new z.ZodError([{ code: 'custom', path: ['criteria'], message: 'keep at least one criterion open (not sealed) so the executor knows what is expected', input: undefined }]);
  }
  return TaskBody.parse({
    ...w,
    criteria: open,
    fixtures: files.filter((x) => !x.sealed).map((x) => x.fixture),
    sealed: { criteria: all.filter((x) => x.sealed).map((x) => x.criterion), fixtures: files.filter((x) => x.sealed).map((x) => x.fixture) },
  });
}

/** Wire criterion -> protocol-shaped criterion (still unvalidated; TaskBody.parse validates it). */
function finalizeCriterion(wc: z.input<typeof CriterionWire>, i: number): unknown {
  const { sealed: _sealed, ...c } = wc;
  const at = ['criteria', i, 'check'];
  if (c.check.kind === 'json_schema') {
    return { ...c, check: { kind: 'json_schema' as const, path: c.check.path, schema: parseJsonField(c.check.schemaJson, [...at, 'schemaJson']) } };
  }
  if (c.check.kind === 'function_cases') {
    const { cases, ...rest } = c.check;
    return {
      ...c,
      check: {
        ...rest,
        cases: cases.map((x, j) => {
          const args = parseJsonField(x.argsJson, [...at, 'cases', j, 'argsJson']);
          if (!Array.isArray(args)) throw new z.ZodError([{ code: 'custom', path: [...at, 'cases', j, 'argsJson'], message: 'must be a JSON array of arguments', input: x.argsJson }]);
          if (x.throws) return { args, expected: null, throws: true };
          if (x.expectedJson === undefined) {
            throw new z.ZodError([{ code: 'custom', path: [...at, 'cases', j, 'expectedJson'], message: 'give expectedJson, or set throws: true', input: undefined }]);
          }
          return { args, expected: parseJsonField(x.expectedJson, [...at, 'cases', j, 'expectedJson']) };
        }),
      },
    };
  }
  return c;
}

export const YinDecisionWire = z.discriminatedUnion('action', [
  z.object({ action: z.literal('finish') }),
  z.object({
    action: z.literal('redispatch'),
    taskId: Id,
    lesson: z.string().min(1).describe('What went wrong and what to do differently'),
    advisories: z.array(z.string()).optional(),
    tripwires: z.array(Tripwire).optional(),
  }),
  z.object({ action: z.literal('dispatch'), task: TaskBodyWire }),
  z.object({ action: z.literal('abandon'), reason: z.string().min(1) }),
]);
export type YinDecisionWire = z.infer<typeof YinDecisionWire>;

/** A deterministic exam check injected by the caller (the runner passes the gates' lint). Returns errors. */
export type ExamCheck = (body: TaskBody) => string[];

function zodErrors(messages: string[], path: (string | number)[]): z.ZodError {
  return new z.ZodError(messages.map((message) => ({ code: 'custom' as const, path, message, input: undefined })));
}

/** Convert, validate, then run the exam check; any error goes back to yin. */
export function finalizeTaskBodyChecked(w: TaskBodyWire, examCheck?: ExamCheck, path: (string | number)[] = []): TaskBody {
  const body = finalizeTaskBody(w);
  const errors = examCheck?.(body) ?? [];
  if (errors.length) throw zodErrors(errors.map((e) => `exam rejected: ${e}`), path);
  return body;
}

export const AmendmentWire = z.object({
  upheld: z.boolean().describe('true if the challenge is right and the criterion must be corrected'),
  reason: z.string().min(1),
  criterion: CriterionWire.optional().describe('Required when upheld: the corrected criterion, same id and same check kind'),
});
export type AmendmentWire = z.infer<typeof AmendmentWire>;

/** Accepts the wire shape or the plain protocol shape of the corrected criterion. */
/** A deterministic check of a corrected criterion, injected by the caller (the runner passes the gates' rules). Returns errors. */
export type AmendCheck = (corrected: Criterion) => string[];

export function finalizeAmendment(
  w: { upheld: boolean; reason: string; criterion?: unknown },
  original: Criterion,
  amendCheck?: AmendCheck,
): { upheld: boolean; reason: string; criterion?: Criterion } {
  if (!w.upheld) return { upheld: false, reason: w.reason };
  if (!w.criterion) throw zodErrors(['an upheld challenge needs the corrected criterion'], ['criterion']);
  const wc = CriterionWire.parse(normalizeWire(w.criterion));
  if (wc.id !== original.id) throw zodErrors([`the corrected criterion must keep id "${original.id}"`], ['criterion', 'id']);
  if (wc.check.kind !== original.check.kind) {
    throw zodErrors([`the corrected criterion must keep check kind "${original.check.kind}"`], ['criterion', 'check', 'kind']);
  }
  // whether the criterion is sealed is decided by where it already sits, not by the correction
  const { criteria } = finalizeTaskBody({ goal: 'x', constraints: [], criteria: [{ ...wc, sealed: false }], fixtures: [], advisories: [], tripwires: [] });
  if (criteria[0]!.check.kind !== original.check.kind) {
    throw zodErrors([`the corrected criterion must keep check kind "${original.check.kind}"`], ['criterion', 'check', 'kind']);
  }
  const errors = amendCheck?.(criteria[0]!) ?? [];
  if (errors.length) throw zodErrors(errors.map((e) => `correction rejected: ${e}`), ['criterion']);
  return { upheld: true, reason: w.reason, criterion: criteria[0]! };
}

export function finalizeDecision(
  w: YinDecisionWire,
  allowed: readonly DecisionAction[],
  redispatchable?: readonly string[],
  examCheck?: ExamCheck,
): YinDecision {
  if (!allowed.includes(w.action)) {
    throw new z.ZodError([
      { code: 'custom', path: ['action'], message: `"${w.action}" is not allowed now; choose one of: ${allowed.join(', ')}`, input: w.action },
    ]);
  }
  if (w.action === 'redispatch' && redispatchable && !redispatchable.includes(w.taskId)) {
    throw new z.ZodError([
      { code: 'custom', path: ['taskId'], message: `task "${w.taskId}" cannot be redispatched; redispatchable tasks: ${redispatchable.join(', ') || 'none'}`, input: w.taskId },
    ]);
  }
  const d = w.action === 'dispatch' ? { action: 'dispatch' as const, task: finalizeTaskBodyChecked(w.task, examCheck, ['task']) } : w;
  return YinDecision.parse(d);
}
