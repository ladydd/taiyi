import { z } from 'zod';
import {
  Abort,
  Dissent,
  ExamAmendment,
  ExamChallenge,
  Ruling,
  TaskDelivery,
  TaskDispatch,
  TripwireReport,
} from './messages';
import { Answer, AssessVerdict, Comparison, ReviewVerdict, VerifyReport, YinDecision } from './outcomes';
import { Criterion, Fixture } from './checks';
import { Actor, Id, Purpose, RelPath, Seat } from './primitives';

const Usage = z.object({
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
});

/**
 * Every event kind and its payload schema. This table is the event catalog.
 * Kinds that start with "s." are S-line messages.
 */
export const PAYLOADS = {
  'run.started': z.object({
    prompt: z.string().min(1).max(50_000),
    modeId: z.string().min(1),
    config: z.record(z.string(), z.unknown()),
    /** user-provided input files placed in the executor's workspace: names and sizes only, never content */
    inputs: z.array(z.object({ path: RelPath, bytes: z.number().int().nonnegative() })).default([]),
    /** background the application supplied for the run; kept apart from the user's prompt */
    context: z.string().max(50_000).optional(),
  }),
  'seat.invoked': z.object({ seat: Seat, purpose: Purpose, model: z.string(), instanceId: z.string() }),
  'seat.disposed': z.object({
    seat: Seat,
    purpose: Purpose,
    instanceId: z.string(),
    usage: Usage,
    durationMs: z.number().int().nonnegative(),
  }),
  'seat.output_invalid': z.object({
    seat: Seat,
    purpose: Purpose,
    instanceId: z.string(),
    error: z.string(),
    attempts: z.number().int().positive(),
  }),
  /** The sealed part of a task's exam, recorded before the dispatch. Not an S-line message: it never reaches the executor. */
  'exam.sealed': z.object({ taskId: Id, criteria: z.array(Criterion), fixtures: z.array(Fixture) }),
  's.task.dispatch': TaskDispatch,
  'gate.assess': z.object({
    taskId: Id,
    attempt: z.number().int().positive(),
    round: z.number().int().nonnegative(),
    verdict: AssessVerdict,
  }),
  's.dissent': Dissent,
  's.ruling': Ruling,
  'yang.tool.call': z.object({ instanceId: z.string(), callId: z.string(), tool: z.string(), args: z.unknown() }),
  'yang.tool.result': z.object({
    instanceId: z.string(),
    callId: z.string(),
    tool: z.string(),
    ok: z.boolean(),
    output: z.string(),
  }),
  's.tripwire': TripwireReport,
  's.task.delivery': TaskDelivery,
  'yang.exhausted': z.object({
    taskId: Id,
    attempt: z.number().int().positive(),
    reason: z.enum(['steps', 'timeout']),
  }),
  'gate.verify': VerifyReport,
  'gate.review': z.object({ taskId: Id, attempt: z.number().int().positive(), verdict: ReviewVerdict }),
  's.challenge': ExamChallenge,
  's.amend': ExamAmendment,
  'gate.lint': z.object({ taskId: Id, warnings: z.array(z.string()) }),
  'gate.compare': Comparison,
  'yin.decision': z.object({ decision: YinDecision }),
  's.abort': Abort,
  'dojo.violation': z.object({ state: z.string(), kind: z.string(), message: z.string() }),
  'run.answer': Answer,
  'run.finished': z.object({}),
  'run.failed': z.object({ reason: z.string() }),
  'run.aborted': z.object({ reason: z.string() }),
} as const;

export type EventKind = keyof typeof PAYLOADS;
export type PayloadOf<K extends EventKind> = z.infer<(typeof PAYLOADS)[K]>;

export const EVENT_KINDS = Object.keys(PAYLOADS) as EventKind[];

export const SLINE_KINDS = [
  's.task.dispatch',
  's.task.delivery',
  's.tripwire',
  's.dissent',
  's.ruling',
  's.challenge',
  's.amend',
  's.abort',
] as const satisfies readonly EventKind[];
export type SLineKind = (typeof SLINE_KINDS)[number];

export function isSLine(kind: string): kind is SLineKind {
  return (SLINE_KINDS as readonly string[]).includes(kind);
}

export const TERMINAL_KINDS = ['run.finished', 'run.failed', 'run.aborted'] as const satisfies readonly EventKind[];
export type TerminalKind = (typeof TERMINAL_KINDS)[number];

export function isTerminal(kind: string): kind is TerminalKind {
  return (TERMINAL_KINDS as readonly string[]).includes(kind);
}

const Envelope = z.object({
  seq: z.number().int().positive(),
  runId: z.string().min(1),
  ts: z.string().min(1),
  kind: z.string(),
  actor: Actor,
  taskId: Id.optional(),
  causedBy: z.number().int().positive().optional(),
  payload: z.unknown(),
});

type EnvelopeFields = {
  seq: number;
  runId: string;
  ts: string;
  actor: Actor;
  taskId?: string;
  causedBy?: number;
};

export type TaiyiEvent<K extends EventKind = EventKind> = {
  [P in K]: EnvelopeFields & { kind: P; payload: PayloadOf<P> };
}[K];

/** What a payload may look like before validation: defaults not yet applied. */
export type PayloadInput<K extends EventKind> = z.input<(typeof PAYLOADS)[K]>;

/** An event before the dojo stamps it with seq, runId and ts. Its payload is parsed on append. */
export type EventDraft<K extends EventKind = EventKind> = {
  [P in K]: { kind: P; actor: Actor; taskId?: string; causedBy?: number; payload: PayloadInput<P> };
}[K];

export class ProtocolError extends Error {
  constructor(
    message: string,
    readonly issues: { path: string; message: string }[] = [],
  ) {
    super(message);
    this.name = 'ProtocolError';
  }
}

export function formatIssues(error: z.ZodError): { path: string; message: string }[] {
  return error.issues.map((i) => ({ path: i.path.map(String).join('.') || '(root)', message: i.message }));
}

/** Validate a payload for `kind`. Returns the parsed payload (defaults applied, unknown keys stripped). */
export function parsePayload<K extends EventKind>(kind: K, payload: unknown): PayloadOf<K> {
  const schema = PAYLOADS[kind];
  if (!schema) throw new ProtocolError(`unknown event kind "${String(kind)}"`);
  const r = schema.safeParse(payload);
  if (!r.success) {
    const issues = formatIssues(r.error);
    throw new ProtocolError(
      `invalid payload for "${kind}": ${issues.map((i) => `${i.path}: ${i.message}`).join('; ')}`,
      issues,
    );
  }
  return r.data as PayloadOf<K>;
}

/** Validate a full event (envelope + payload), e.g. a line loaded from events.jsonl. */
export function parseEvent(raw: unknown): TaiyiEvent {
  const env = Envelope.safeParse(raw);
  if (!env.success) {
    const issues = formatIssues(env.error);
    throw new ProtocolError(`invalid event envelope: ${issues.map((i) => `${i.path}: ${i.message}`).join('; ')}`, issues);
  }
  const kind = env.data.kind;
  if (!(kind in PAYLOADS)) throw new ProtocolError(`unknown event kind "${kind}"`);
  const payload = parsePayload(kind as EventKind, env.data.payload);
  const { taskId, causedBy, ...rest } = env.data;
  return {
    ...rest,
    ...(taskId !== undefined ? { taskId } : {}),
    ...(causedBy !== undefined ? { causedBy } : {}),
    kind,
    payload,
  } as TaiyiEvent;
}
