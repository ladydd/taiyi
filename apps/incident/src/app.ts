import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runVerdict, type RunVerdict } from '@taiyi/modes';
import type { Seat } from '@taiyi/protocol';
import { RunManager, type StartOptions, type StartedRun, type TaiyiConfig } from '@taiyi/server';
import { CONTEXT, EXAM_GUIDANCE, logInputs } from './scenario';

/*
 * The application layer. What makes this "an incident investigation" lives here: the evidence
 * handed in, the background both seats get, the planner's guidance, a read-only investigator, and
 * the view that says which parts of the report a program re-checked. The skeleton is used as is.
 */

export function investigationOptions(): StartOptions {
  return {
    // the investigator cannot run anything; the verifier runs only its own sealed checker
    commands: [],
    verifyCommands: ['node'],
    context: CONTEXT,
    inputs: logInputs(),
    // about a thousand lines to read in pages: more steps and more time per invocation than a coding task
    budgets: { maxToolSteps: 32, seatTimeoutMs: 360_000 },
  };
}

export const planRequest = (request: string) => `${request.trim()}\n\n${EXAM_GUIDANCE}`;

/** A RunManager whose every run is an investigation. Logs are read in large pages, so tool output may be longer. */
export class IncidentManager extends RunManager {
  constructor(cfg: TaiyiConfig, makeModels?: ConstructorParameters<typeof RunManager>[1]) {
    super({ ...cfg, yang: { ...cfg.yang, toolOutputMaxChars: Math.max(cfg.yang.toolOutputMaxChars, 40_000) } }, makeModels);
  }
  override start(prompt: string, opts: StartOptions = {}): StartedRun {
    const base = investigationOptions();
    return super.start(planRequest(prompt), { ...base, ...opts, budgets: { ...base.budgets, ...opts.budgets } });
  }
}

export const REPORT_FILE = 'incident/report.json';

type Mark = 'verified' | 'failed' | 'unverified';
export interface CheckedFinding {
  id: string;
  kind: string;
  claim: string;
  evidence: { file: string; line: number; quote: string }[];
  count?: { file: string; contains: string[]; value: number };
  /** what a program re-checked about this finding, and how it came out */
  checks: { quotes: Mark; count?: Mark; time?: Mark };
  /** interpretation: no program can check it */
  judgement: boolean;
}

export interface Investigation {
  verdict: RunVerdict;
  /** the report may be acted on: every check passed */
  trusted: boolean;
  reason: string;
  report?: { summary: string; assessment: string; timeline: { at: string; finding: string }[] };
  findings: CheckedFinding[];
}

/**
 * Which parts of the report were re-checked against the logs. Statuses come from the verification of
 * the attempt that produced the report, by criterion: the quotes check, the counts check, the timeline
 * check. An interpretation finding is never more than ⚪, whatever the checks say.
 */
export function investigation(board: Awaited<StartedRun['done']>, workspaceFor: (seat: Seat) => string): Investigation {
  const verdict = runVerdict(board);
  // the task the verdict names (in dual-execute: the winning lane), else the latest one
  const task = board.tasks.find((t) => t.taskId === verdict.winningTaskId) ?? board.tasks[board.tasks.length - 1];
  const attempt = task?.attempts[task.attempts.length - 1];
  const path = task ? join(workspaceFor(task.executor), REPORT_FILE) : '';
  if (!task || !attempt || !existsSync(path)) return { verdict, trusted: false, reason: 'no report', findings: [] };

  let raw: { summary?: unknown; assessment?: unknown; findings?: unknown; timeline?: unknown };
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return { verdict, trusted: false, reason: 'the report is not valid JSON', findings: [] };
  }
  // map each sealed criterion to what it checks, by the mode its command runs
  const byMode = new Map<string, string>();
  for (const c of [...task.criteria, ...task.sealed]) {
    if (c.check.kind === 'command') {
      const mode = c.check.args.find((a) => a === 'quotes' || a === 'counts' || a === 'timeline');
      if (mode) byMode.set(mode, c.id);
    }
  }
  const mark = (mode: string): Mark => {
    const id = byMode.get(mode);
    const r = id ? attempt.verify?.results.find((x) => x.criterionId === id) : undefined;
    return r?.status === 'pass' ? 'verified' : r && (r.status === 'fail' || r.status === 'error') ? 'failed' : 'unverified';
  };
  const timeline = Array.isArray(raw.timeline) ? (raw.timeline as { at: string; finding: string }[]) : [];
  const findings = (Array.isArray(raw.findings) ? raw.findings : []) as Omit<CheckedFinding, 'checks' | 'judgement'>[];
  return {
    verdict,
    trusted: verdict.verified,
    reason: verdict.verified ? 'every quote, count and time in the report was re-checked against the logs' : `not verified: ${verdict.failedCriteria.join(', ') || board.status}. Do not act on this report.`,
    report: { summary: String(raw.summary ?? ''), assessment: String(raw.assessment ?? ''), timeline },
    findings: findings.map((f) => ({
      ...f,
      evidence: Array.isArray(f.evidence) ? f.evidence : [],
      judgement: f.kind === 'interpretation',
      checks: {
        quotes: mark('quotes'),
        ...(f.kind === 'count' ? { count: mark('counts') } : {}),
        ...(timeline.some((t) => t.finding === f.id) ? { time: mark('timeline') } : {}),
      },
    })),
  };
}
