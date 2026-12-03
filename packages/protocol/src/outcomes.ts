import { z } from 'zod';
import { Tripwire } from './checks';
import { TaskBody } from './messages';
import { Id, SeqPointer } from './primitives';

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
      evidence: z.array(SeqPointer),
    }),
  ),
});
export type Answer = z.infer<typeof Answer>;
