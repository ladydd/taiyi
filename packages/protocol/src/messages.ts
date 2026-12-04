import { z } from 'zod';
import { Criterion, Fixture, Tripwire } from './checks';
import { Id, RelPath, Seat, SeqPointer } from './primitives';

/*
 * The S-line. Only these messages cross between yin and yang.
 */

/**
 * The sealed part of an exam: checks and their files that the executor never sees. It is recorded by
 * the dojo before the task is dispatched (so it is fixed before any work starts), never crosses the
 * S-line, and is laid out only in the verifier's copy.
 */
export const SealedExam = z.object({
  criteria: z.array(Criterion).max(20).default([]),
  fixtures: z.array(Fixture).max(20).default([]),
});
export type SealedExam = z.infer<typeof SealedExam>;

/** What yin writes when it sets a task. The dojo adds taskId, attempt, budget and lesson. */
export const TaskBody = z
  .object({
    goal: z.string().min(1).max(4000),
    constraints: z.array(z.string().min(1).max(2000)).max(30).default([]),
    criteria: z.array(Criterion).min(1).max(20),
    fixtures: z.array(Fixture).max(20).default([]),
    advisories: z.array(z.string().min(1).max(2000)).max(20).default([]),
    tripwires: z.array(Tripwire).max(10).default([]),
    sealed: SealedExam.default({ criteria: [], fixtures: [] }),
  })
  .superRefine((body, ctx) => {
    const seen = new Set<string>();
    body.criteria.forEach((c, i) => {
      if (seen.has(c.id)) {
        ctx.addIssue({ code: 'custom', path: ['criteria', i, 'id'], message: `duplicate criterion id "${c.id}"` });
      }
      seen.add(c.id);
    });
    body.sealed.criteria.forEach((c, i) => {
      if (seen.has(c.id)) {
        ctx.addIssue({ code: 'custom', path: ['sealed', 'criteria', i, 'id'], message: `duplicate criterion id "${c.id}" (ids are shared by open and sealed criteria)` });
      }
      seen.add(c.id);
    });
    const files = new Set(body.fixtures.map((f) => f.path));
    const sealedFiles = new Set<string>();
    body.sealed.fixtures.forEach((f, i) => {
      if (files.has(f.path)) ctx.addIssue({ code: 'custom', path: ['sealed', 'fixtures', i, 'path'], message: `fixture path "${f.path}" is used by both an open and a sealed fixture` });
      else if (sealedFiles.has(f.path)) ctx.addIssue({ code: 'custom', path: ['sealed', 'fixtures', i, 'path'], message: `duplicate sealed fixture path "${f.path}"` });
      sealedFiles.add(f.path);
    });
    const tw = new Set<string>();
    body.tripwires.forEach((t, i) => {
      if (tw.has(t.id)) {
        ctx.addIssue({ code: 'custom', path: ['tripwires', i, 'id'], message: `duplicate tripwire id "${t.id}"` });
      }
      tw.add(t.id);
    });
    const fx = new Set<string>();
    body.fixtures.forEach((f, i) => {
      if (fx.has(f.path)) {
        ctx.addIssue({ code: 'custom', path: ['fixtures', i, 'path'], message: `duplicate fixture path "${f.path}"` });
      }
      fx.add(f.path);
    });
  });
export type TaskBody = z.infer<typeof TaskBody>;

export const TaskBudget = z.object({
  maxToolSteps: z.number().int().positive(),
  timeoutMs: z.number().int().positive(),
});
export type TaskBudget = z.infer<typeof TaskBudget>;

export const TaskDispatch = z.object({
  taskId: Id,
  attempt: z.number().int().positive(),
  /** Which seat executes this task. Mode 1: always yang. dual-execute: one task per seat. */
  executor: Seat.default('yang'),
  goal: z.string().min(1),
  constraints: z.array(z.string()),
  criteria: z.array(Criterion).min(1),
  fixtures: z.array(Fixture),
  advisories: z.array(z.string()),
  tripwires: z.array(Tripwire),
  budget: TaskBudget,
  lesson: z.string().nullable(),
});
export type TaskDispatch = z.infer<typeof TaskDispatch>;

/** Field notes: every field must be present, any field may be null. "Nothing to report" is a valid note. */
export const FieldNotes = z.object({
  observation: z.string().max(4000).nullable(),
  inference: z.string().max(4000).nullable(),
  suggestion: z.string().max(4000).nullable(),
});
export type FieldNotes = z.infer<typeof FieldNotes>;

export const TaskDelivery = z.object({
  taskId: Id,
  attempt: z.number().int().positive(),
  summary: z.string().max(8000),
  artifacts: z.array(RelPath).max(100),
  evidence: z.array(SeqPointer).max(200),
  notes: FieldNotes,
});
export type TaskDelivery = z.infer<typeof TaskDelivery>;

export const TripwireReport = z.object({
  taskId: Id,
  attempt: z.number().int().positive(),
  tripwireId: Id,
  observation: z.string().min(1).max(4000),
});
export type TripwireReport = z.infer<typeof TripwireReport>;

export const Dissent = z.object({
  taskId: Id,
  attempt: z.number().int().positive(),
  round: z.number().int().positive(),
  kind: z.enum(['dissent', 'clarify']),
  reason: z.string().min(1).max(4000),
});
export type Dissent = z.infer<typeof Dissent>;

export const Ruling = z.object({
  taskId: Id,
  attempt: z.number().int().positive(),
  round: z.number().int().positive(),
  text: z.string().min(1).max(4000),
});
export type Ruling = z.infer<typeof Ruling>;

/** A file the user hands in with the prompt. It goes to the executor's workspace, not to yin. */
export const InputFile = z.object({
  path: RelPath,
  content: z.string().max(1_000_000),
});
export type InputFile = z.infer<typeof InputFile>;

export const Abort = z.object({
  reason: z.string().min(1).max(2000),
});
export type Abort = z.infer<typeof Abort>;

/** Yang argues that a criterion itself is wrong (it contradicts the goal or a ruling). Yin decides. */
export const ExamChallenge = z.object({
  taskId: Id,
  attempt: z.number().int().positive(),
  criterionId: Id,
  reason: z.string().min(1).max(4000),
  /** For function_cases: the 1-based case the challenge is about. */
  caseIndex: z.number().int().positive().optional(),
  proposedExpected: z.unknown().optional(),
});
export type ExamChallenge = z.infer<typeof ExamChallenge>;

/** Yin's verdict on a challenge: keep the exam, or replace that one criterion (same id, same check kind). */
export const ExamAmendment = z
  .object({
    taskId: Id,
    attempt: z.number().int().positive(),
    criterionId: Id,
    upheld: z.boolean(),
    reason: z.string().min(1).max(4000),
    criterion: Criterion.optional(),
  })
  .refine((a) => !a.upheld || (a.criterion !== undefined && a.criterion.id === a.criterionId), {
    message: 'an upheld challenge must carry the corrected criterion with the same id',
    path: ['criterion'],
  });
export type ExamAmendment = z.infer<typeof ExamAmendment>;
