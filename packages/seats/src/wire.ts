import { z } from 'zod';
import {
  CommandCheck,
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

const CriterionWire = z.object({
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

export function finalizeTaskBody(w: TaskBodyWire): TaskBody {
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

export function finalizeDecision(w: YinDecisionWire, allowed: readonly DecisionAction[], redispatchable?: readonly string[]): YinDecision {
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
  const d = w.action === 'dispatch' ? { action: 'dispatch' as const, task: finalizeTaskBody(w.task) } : w;
  return YinDecision.parse(d);
}
