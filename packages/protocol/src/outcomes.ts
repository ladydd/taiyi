import { z } from 'zod';
import { Tripwire } from './checks';
import { TaskBody } from './messages';
import { Id, Seat, SeqPointer } from './primitives';

/* The mouth inside yang: assess(task) -> accept | dissent | clarify. */
export const AssessVerdict = z.discriminatedUnion('verdict', [
  z.object({ verdict: z.literal('accept') }),
  z.object({ verdict: z.literal('dissent'), reason: z.string().min(1).max(4000) }),
  z.object({ verdict: z.literal('clarify'), reason: z.string().min(1).max(4000) }),
]);
export type AssessVerdict = z.infer<typeof AssessVerdict>;

/* The hand inside yin: verify(evidence) -> report. */
export const CriterionStatus = z.enum(['pass', 'fail', 'unverifiable', 'error']);
export type CriterionStatus = z.infer<typeof CriterionStatus>;

export const VerifyResult = z.object({
  criterionId: Id,
  status: CriterionStatus,
  expected: z.unknown().optional(),
  actual: z.unknown().optional(),
  message: z.string(),
});
export type VerifyResult = z.infer<typeof VerifyResult>;

export const VerifyReport = z.object({
  taskId: Id,
  attempt: z.number().int().positive(),
  results: z.array(VerifyResult),
  passed: z.boolean(),
  durationMs: z.number().int().nonnegative(),
});
export type VerifyReport = z.infer<typeof VerifyReport>;

/* Yang's look at a failed verification: accept the failure, or challenge one criterion. */
export const ReviewVerdict = z.discriminatedUnion('verdict', [
  z.object({ verdict: z.literal('accept') }),
  z.object({
    verdict: z.literal('challenge'),
    criterionId: Id,
    reason: z.string().min(1).max(4000),
    caseIndex: z.number().int().positive().optional(),
    proposedExpected: z.unknown().optional(),
  }),
]);
export type ReviewVerdict = z.infer<typeof ReviewVerdict>;

/* How much a passed criterion actually proves. */
export const Strength = z.enum(['behavioral', 'structural', 'existence', 'none']);
export type Strength = z.infer<typeof Strength>;

/* dual-execute: the deterministic comparison of two lanes on the same exam. */
export const LaneScore = z.object({
  taskId: Id,
  executor: Seat,
  passed: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
  toolCalls: z.number().int().nonnegative(),
});
export const Comparison = z.object({
  lanes: z.array(LaneScore),
  winner: Id.nullable(),
  reason: z.string(),
});
export type Comparison = z.infer<typeof Comparison>;

/* Yin's decision after reading the board. */
export const YinDecision = z.discriminatedUnion('action', [
  z.object({ action: z.literal('finish') }),
  z.object({
    action: z.literal('redispatch'),
    taskId: Id,
    lesson: z.string().min(1).max(4000),
    advisories: z.array(z.string().min(1).max(2000)).max(20).optional(),
    tripwires: z.array(Tripwire).max(10).optional(),
  }),
  z.object({ action: z.literal('dispatch'), task: TaskBody }),
  z.object({ action: z.literal('abandon'), reason: z.string().min(1).max(4000) }),
]);
export type YinDecision = z.infer<typeof YinDecision>;
export type DecisionAction = YinDecision['action'];

/* The answer. Yin drafts the words; the dojo derives every status. */
export const AnswerDraft = z.object({
  text: z.string().min(1).max(20_000),
  claims: z
    .array(
      z.object({
        text: z.string().min(1).max(4000),
        criterionIds: z.array(z.string()).max(20).default([]),
      }),
    )
    .max(50)
    .default([]),
});
export type AnswerDraft = z.infer<typeof AnswerDraft>;

export const ClaimStatus = z.enum(['verified', 'failed', 'unverified']);
export type ClaimStatus = z.infer<typeof ClaimStatus>;

export const Answer = z.object({
  text: z.string(),
  claims: z.array(
    z.object({
      text: z.string(),
      criterionIds: z.array(z.string()),
      status: ClaimStatus,
      /** strongest passed criterion behind this claim */
      strength: Strength,
      /** true if a criterion behind this claim was corrected after a challenge */
      amended: z.boolean(),
      evidence: z.array(SeqPointer),
    }),
  ),
});
export type Answer = z.infer<typeof Answer>;
