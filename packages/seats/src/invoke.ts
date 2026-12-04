import { z } from 'zod';
import {
  AnswerDraft,
  AssessVerdict,
  ReviewVerdict,
  type Criterion,
  type DecisionAction,
  type Dissent,
  type ExamChallenge,
  type Purpose,
  type Ruling,
  type Seat,
  type TaskBody,
  type TaskDelivery,
  type TaskDispatch,
  type TripwireReport,
  type VerifyReport,
  type YinDecision,
} from '@taiyi/protocol';
import { addUsage, ZERO_USAGE, type ChatMessage, type ChatModel, type Usage } from '@taiyi/llm';
import {
  reviewPrompt,
  yangAssessPrompt,
  yangExecutePrompt,
  yinAdjudicatePrompt,
  yinAnswerPrompt,
  yinPlanPrompt,
  yinReplanPrompt,
  yinRulePrompt,
  type BoardView,
  type Prompt,
} from './prompts';
import { respondStructured, StructuredOutputError } from './structured';
import { runYangTool, yangToolDefs, type ProcessRunner, type ToolRecorder } from './tools';
import {
  AmendmentWire,
  finalizeAmendment,
  finalizeDecision,
  finalizeTaskBodyChecked,
  normalizeWire,
  TaskBodyWire,
  YinDecisionWire,
  type AmendCheck,
  type ExamCheck,
} from './wire';

/*
 * Seat invocation. The assembly table: (seat × purpose) -> (prompt, tools, output schema).
 * The model comes from the seat's configuration. Every call is a fresh instance with a fresh
 * message history; nothing carries over between calls.
 */

export interface SeatLifecycle {
  invoked(e: { seat: Seat; purpose: Purpose; model: string; instanceId: string }): void;
  disposed(e: { seat: Seat; purpose: Purpose; instanceId: string; usage: Usage; durationMs: number }): void;
  outputInvalid(e: { seat: Seat; purpose: Purpose; instanceId: string; error: string; attempts: number }): void;
}

export interface SeatEnv {
  models: Record<Seat, ChatModel>;
  temperature?: Partial<Record<Seat, number>>;
  lifecycle: SeatLifecycle;
  newId: () => string;
  /** Run-level abort signal. */
  signal: AbortSignal;
  timeoutMs: number;
}

/*
 * (purpose) -> (seat, toolset). "executor" is the toolset for doing the work; only execute purposes
 * get it. yin.execute / yin.assess exist for modes in which the yin seat also works (dual-execute):
 * the seat is configuration; the instance is assembled fresh for the purpose.
 */
export const ASSEMBLY = {
  'yin.plan': { seat: 'yin', tools: 'none' },
  'yin.rule': { seat: 'yin', tools: 'none' },
  'yin.replan': { seat: 'yin', tools: 'none' },
  'yin.answer': { seat: 'yin', tools: 'none' },
  'yin.adjudicate': { seat: 'yin', tools: 'none' },
  'yin.assess': { seat: 'yin', tools: 'none' },
  'yin.execute': { seat: 'yin', tools: 'executor' },
  'yang.assess': { seat: 'yang', tools: 'none' },
  'yang.execute': { seat: 'yang', tools: 'executor' },
  'yang.review': { seat: 'yang', tools: 'none' },
} as const satisfies Record<Purpose, { seat: Seat; tools: 'none' | 'executor' }>;

const assessPurpose = (s: Seat): Purpose => (s === 'yang' ? 'yang.assess' : 'yin.assess');
const executePurpose = (s: Seat): Purpose => (s === 'yang' ? 'yang.execute' : 'yin.execute');

export class SeatTimeoutError extends Error {
  constructor(purpose: Purpose, ms: number) {
    super(`${purpose} timed out after ${ms} ms`);
    this.name = 'SeatTimeoutError';
  }
}

async function withInstance<T>(
  env: SeatEnv,
  purpose: Purpose,
  fn: (ctx: { instanceId: string; model: ChatModel; seat: Seat; signal: AbortSignal; timeout: AbortSignal; addUsage: (u: Usage) => void }) => Promise<T>,
): Promise<T> {
  const seat = ASSEMBLY[purpose].seat;
  const model = env.models[seat];
  const instanceId = env.newId();
  const started = Date.now();
  let usage = ZERO_USAGE;
  const timeout = AbortSignal.timeout(env.timeoutMs);
  const signal = AbortSignal.any([env.signal, timeout]);
  env.lifecycle.invoked({ seat, purpose, model: model.id, instanceId });
  try {
    return await fn({ instanceId, model, seat, signal, timeout, addUsage: (u) => (usage = addUsage(usage, u)) });
  } catch (e) {
    if (e instanceof StructuredOutputError) {
      usage = addUsage(usage, e.usage);
      env.lifecycle.outputInvalid({ seat, purpose, instanceId, error: e.message, attempts: e.attempts });
    }
    if (timeout.aborted && !env.signal.aborted) throw new SeatTimeoutError(purpose, env.timeoutMs);
    throw e;
  } finally {
    env.lifecycle.disposed({ seat, purpose, instanceId, usage, durationMs: Date.now() - started });
  }
}

async function structured<W, T>(env: SeatEnv, purpose: Purpose, prompt: Prompt, wire: z.ZodType<W>, finalize: (w: W) => T): Promise<T> {
  return withInstance(env, purpose, async ({ model, seat, signal, addUsage }) => {
    const temperature = env.temperature?.[seat];
    const r = await respondStructured({
      model,
      tag: `${seat}:${purpose}`,
      system: prompt.system,
      user: prompt.user,
      wire,
      finalize,
      prepare: normalizeWire,
      signal,
      ...(temperature !== undefined ? { temperature } : {}),
    });
    addUsage(r.usage);
    return r.value;
  });
}

/* ------------------------------- yin ------------------------------- */

export function yinPlan(
  env: SeatEnv,
  input: { prompt: string; board: BoardView; commands: readonly string[]; examCheck?: ExamCheck; context?: string },
): Promise<TaskBody> {
  return structured(env, 'yin.plan', yinPlanPrompt(input), TaskBodyWire, (w) => finalizeTaskBodyChecked(w, input.examCheck));
}

export function yinAdjudicate(
  env: SeatEnv,
  input: { prompt: string; board: BoardView; task: TaskDispatch; challenge: ExamChallenge; criterion: Criterion; amendCheck?: AmendCheck; context?: string },
): Promise<{ upheld: boolean; reason: string; criterion?: Criterion }> {
  return structured(env, 'yin.adjudicate', yinAdjudicatePrompt(input), AmendmentWire, (w) => finalizeAmendment(w, input.criterion, input.amendCheck));
}

const RulingWire = z.object({ text: z.string().min(1).describe('Your final ruling') });
export function yinRule(env: SeatEnv, input: { prompt: string; board: BoardView; task: TaskDispatch; dissent: Dissent; context?: string }): Promise<{ text: string }> {
  return structured(env, 'yin.rule', yinRulePrompt(input), RulingWire, (w) => w);
}

export function yinReplan(
  env: SeatEnv,
  input: { prompt: string; board: BoardView; allowed: readonly DecisionAction[]; redispatchable: readonly string[]; examCheck?: ExamCheck; context?: string },
): Promise<YinDecision> {
  return structured(env, 'yin.replan', yinReplanPrompt(input), YinDecisionWire, (w) =>
    finalizeDecision(w, input.allowed, input.redispatchable, input.examCheck),
  );
}

export function yinAnswer(env: SeatEnv, input: { prompt: string; board: BoardView; context?: string }): Promise<AnswerDraft> {
  // AnswerDraft strips unknown keys: a "status" yin tries to set is dropped here.
  return structured(env, 'yin.answer', yinAnswerPrompt(input), AnswerDraft, (w) => AnswerDraft.parse(w));
}

/* ------------------------------- yang ------------------------------ */

/** The mouth: whoever executes the task assesses it first. */
export function assessTask(env: SeatEnv, input: { task: TaskDispatch; rulings: readonly Ruling[]; context?: string }): Promise<AssessVerdict> {
  return structured(env, assessPurpose(input.task.executor), yangAssessPrompt(input), AssessVerdict, (w) => w);
}

/** After a failed verification: accept the failure, or challenge one failing criterion of the exam. */
export function reviewFailure(
  env: SeatEnv,
  input: { task: TaskDispatch; rulings: readonly Ruling[]; report: VerifyReport; disclosed?: readonly string[]; context?: string },
): Promise<ReviewVerdict> {
  const failing = new Set(input.report.results.filter((r) => r.status === 'fail').map((r) => r.criterionId));
  return structured(env, 'yang.review', reviewPrompt(input), ReviewVerdict, (w) => {
    if (w.verdict === 'challenge' && !failing.has(w.criterionId)) {
      throw new z.ZodError([
        { code: 'custom', path: ['criterionId'], message: `only a failing criterion can be challenged: ${[...failing].join(', ') || 'none'}`, input: w.criterionId },
      ]);
    }
    return w;
  });
}

export type ExecuteOutcome =
  | { kind: 'delivered'; delivery: TaskDelivery }
  | { kind: 'tripwire'; report: TripwireReport }
  | { kind: 'exhausted'; reason: 'steps' | 'timeout' };

export interface ExecuteInput {
  task: TaskDispatch;
  rulings: readonly Ruling[];
  workspace: string;
  tmpDir: string;
  commands: readonly string[];
  runProcess: ProcessRunner;
  maxChars: number;
  commandTimeoutMs: number;
  /** Background the application supplies for the run. */
  context?: string;
  /** Records tool calls/results as dojo events; `result` returns the evidence seq. */
  recorder: (instanceId: string) => ToolRecorder;
}

export function executeTask(env: SeatEnv, input: ExecuteInput): Promise<ExecuteOutcome> {
  const purpose = executePurpose(input.task.executor);
  return withInstance(env, purpose, async ({ instanceId, model, seat, signal, timeout, addUsage }) => {
    const prompt = yangExecutePrompt(input);
    const tools = yangToolDefs({ commands: input.commands, tripwires: input.task.tripwires });
    const recorded = new Set<number>();
    const base = input.recorder(instanceId);
    const recorder: ToolRecorder = {
      call: (id, tool, args) => base.call(id, tool, args),
      result: (id, tool, ok, output) => {
        const seq = base.result(id, tool, ok, output);
        recorded.add(seq);
        return seq;
      },
    };
    const messages: ChatMessage[] = [
      { role: 'system', content: prompt.system },
      { role: 'user', content: prompt.user },
    ];
    const temperature = env.temperature?.[seat];
    const maxSteps = input.task.budget.maxToolSteps;

    try {
      for (let step = 0; step < maxSteps; step++) {
        const res = await model.complete({
          messages,
          tools,
          toolChoice: 'auto',
          tag: `${seat}:${purpose}`,
          signal,
          ...(temperature !== undefined ? { temperature } : {}),
        });
        addUsage(res.usage);
        messages.push(res.message);
        if (res.toolCalls.length === 0) {
          messages.push({ role: 'user', content: 'Use the tools to continue. When the task is done, call deliver; if a tripwire happened, call report_tripwire.' });
          continue;
        }
        for (const tc of res.toolCalls) {
          const out = await runYangTool(tc.name, tc.arguments, tc.id, {
            root: input.workspace,
            tmpDir: input.tmpDir,
            commands: input.commands,
            runProcess: input.runProcess,
            maxChars: input.maxChars,
            commandTimeoutMs: input.commandTimeoutMs,
            taskId: input.task.taskId,
            attempt: input.task.attempt,
            tripwires: input.task.tripwires,
            recorder,
            signal,
          });
          if (out.kind === 'deliver') {
            // Evidence may only point at tool results recorded during this very execution.
            return { kind: 'delivered', delivery: { ...out.delivery, evidence: out.delivery.evidence.filter((s) => recorded.has(s)) } };
          }
          if (out.kind === 'tripwire') return { kind: 'tripwire', report: out.report };
          messages.push({ role: 'tool', toolCallId: tc.id, content: out.content });
        }
      }
      return { kind: 'exhausted', reason: 'steps' };
    } catch (e) {
      if (timeout.aborted && !env.signal.aborted) return { kind: 'exhausted', reason: 'timeout' };
      throw e;
    }
  });
}
