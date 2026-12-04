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

export const CriterionWire = z.object({
  id: Id,
  description: z.string().min(1),
  check: z.discriminatedUnion('kind', [FileExistsCheck, FileMatchesCheck, JsonSchemaWire, CommandCheck, FunctionCasesCheck, UnverifiableCheck]),
});

export const TaskBodyWire = z.object({
  goal: z.string().min(1).describe('What yang must achieve, in one or two sentences'),
  constraints: z.array(z.string()).default([]),
  criteria: z.array(CriterionWire).min(1).describe('The exam. Each criterion uses a check from the menu.'),
  fixtures: z.array(Fixture).default([]).describe('Exam files the verifier writes before checking (yang cannot change them)'),
  advisories: z.array(z.string()).default([]),
  tripwires: z.array(Tripwire).default([]),
});
export type TaskBodyWire = z.infer<typeof TaskBodyWire>;

export function finalizeTaskBody(w: z.input<typeof TaskBodyWire> | TaskBodyWire): TaskBody {
  const criteria = w.criteria.map((c, i) => {
    if (c.check.kind !== 'json_schema') return c;
    let schema: unknown;
    try {
      schema = JSON.parse(c.check.schemaJson);
    } catch (e) {
      throw new z.ZodError([
        { code: 'custom', path: ['criteria', i, 'check', 'schemaJson'], message: `not valid JSON: ${(e as Error).message}`, input: c.check.schemaJson },
      ]);
    }
    return { ...c, check: { kind: 'json_schema' as const, path: c.check.path, schema } };
  });
  return TaskBody.parse({ ...w, criteria });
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

export function finalizeAmendment(w: AmendmentWire, original: Criterion): { upheld: boolean; reason: string; criterion?: Criterion } {
  if (!w.upheld) return { upheld: false, reason: w.reason };
  if (!w.criterion) throw zodErrors(['an upheld challenge needs the corrected criterion'], ['criterion']);
  if (w.criterion.id !== original.id) throw zodErrors([`the corrected criterion must keep id "${original.id}"`], ['criterion', 'id']);
  if (w.criterion.check.kind !== original.check.kind) {
    throw zodErrors([`the corrected criterion must keep check kind "${original.check.kind}"`], ['criterion', 'check', 'kind']);
  }
  const { criteria } = finalizeTaskBody({ goal: 'x', constraints: [], criteria: [w.criterion], fixtures: [], advisories: [], tripwires: [] });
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
