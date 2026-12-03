import { z } from 'zod';
import {
  AnswerDraft,
  AssessVerdict,
  type DecisionAction,
  type Dissent,
  type Purpose,
  type Ruling,
  type Seat,
  type TaskBody,
  type TaskDelivery,
  type TaskDispatch,
  type TripwireReport,
  type YinDecision,
} from '@taiyi/protocol';
import { addUsage, ZERO_USAGE, type ChatMessage, type ChatModel, type Usage } from '@taiyi/llm';
import {
  yangAssessPrompt,
  yangExecutePrompt,
  yinAnswerPrompt,
  yinPlanPrompt,
  yinReplanPrompt,
  yinRulePrompt,
  type BoardView,
  type Prompt,
} from './prompts';
import { respondStructured, StructuredOutputError } from './structured';
import { runYangTool, yangToolDefs, type ProcessRunner, type ToolRecorder } from './tools';
import { finalizeDecision, finalizeTaskBody, TaskBodyWire, YinDecisionWire } from './wire';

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

export const ASSEMBLY = {
  'yin.plan': { seat: 'yin', tools: 'none' },
  'yin.rule': { seat: 'yin', tools: 'none' },
  'yin.replan': { seat: 'yin', tools: 'none' },
  'yin.answer': { seat: 'yin', tools: 'none' },
  'yang.assess': { seat: 'yang', tools: 'none' },
  'yang.execute': { seat: 'yang', tools: 'yang' },
} as const satisfies Record<Purpose, { seat: Seat; tools: 'none' | 'yang' }>;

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
      signal,
      ...(temperature !== undefined ? { temperature } : {}),
    });
    addUsage(r.usage);
    return r.value;
  });
}

/* ------------------------------- yin ------------------------------- */

export function yinPlan(env: SeatEnv, input: { prompt: string; board: BoardView; commands: readonly string[] }): Promise<TaskBody> {
  return structured(env, 'yin.plan', yinPlanPrompt(input), TaskBodyWire, finalizeTaskBody);
}

const RulingWire = z.object({ text: z.string().min(1).describe('Your final ruling') });
export function yinRule(env: SeatEnv, input: { prompt: string; board: BoardView; task: TaskDispatch; dissent: Dissent }): Promise<{ text: string }> {
  return structured(env, 'yin.rule', yinRulePrompt(input), RulingWire, (w) => w);
}

export function yinReplan(
  env: SeatEnv,
  input: { prompt: string; board: BoardView; allowed: readonly DecisionAction[]; redispatchable: readonly string[] },
): Promise<YinDecision> {
  return structured(env, 'yin.replan', yinReplanPrompt(input), YinDecisionWire, (w) => finalizeDecision(w, input.allowed, input.redispatchable));
}

export function yinAnswer(env: SeatEnv, input: { prompt: string; board: BoardView }): Promise<AnswerDraft> {
  // AnswerDraft strips unknown keys: a "status" yin tries to set is dropped here.
  return structured(env, 'yin.answer', yinAnswerPrompt(input), AnswerDraft, (w) => AnswerDraft.parse(w));
}

/* ------------------------------- yang ------------------------------ */

export function yangAssess(env: SeatEnv, input: { task: TaskDispatch; rulings: readonly Ruling[] }): Promise<AssessVerdict> {
  return structured(env, 'yang.assess', yangAssessPrompt(input), AssessVerdict, (w) => w);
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
  /** Records tool calls/results as dojo events; `result` returns the evidence seq. */
  recorder: (instanceId: string) => ToolRecorder;
}

export function yangExecute(env: SeatEnv, input: ExecuteInput): Promise<ExecuteOutcome> {
  return withInstance(env, 'yang.execute', async ({ instanceId, model, seat, signal, timeout, addUsage }) => {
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
          tag: `${seat}:yang.execute`,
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
