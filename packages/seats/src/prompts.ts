import type { Criterion, DecisionAction, Dissent, Ruling, TaskDispatch, VerifyReport } from '@taiyi/protocol';

/*
 * Prompt templates: pure functions, one per purpose. They carry roles and rules only, no domain
 * knowledge. Yin's inputs are rendered only from the prompt, the battle board, the check menu and
 * protocol messages. Nothing here ever sees a yang tool result.
 */

/** The parts of the dojo's Board that yin may see. (Structural, so seats does not depend on dojo.) */
export interface BoardView {
  prompt: string;
  tasks: {
    taskId: string;
    goal: string;
    criteria: Criterion[];
    attempts: {
      attempt: number;
      lesson: string | null;
      outcome: string;
      dissents: { round: number; kind: string; reason: string; ruling?: string }[];
      claim?: string;
      observation?: string | null;
      inference?: string | null;
      suggestion?: string | null;
      tripwire?: { id: string; observation: string };
      exhausted?: string;
      verify?: VerifyReport;
      verifySeq?: number;
      evidence: number[];
    }[];
  }[];
}

export interface Prompt {
  system: string;
  user: string;
}

const LANGUAGE = 'Write all free text in the same language as the user prompt.';

export const CHECK_MENU = `Check menu (the ONLY ways a criterion can be verified):
- file_exists { path }: the file exists in the workspace.
- file_matches { path, pattern, flags? }: the file content matches a JavaScript regular expression (flags from i, m, s, u).
- json_schema { path, schemaJson }: the file is JSON that conforms to the JSON Schema given as a JSON string.
- command { command, args, expectExitCode? (default 0), timeoutMs? }: run an allow-listed program in the workspace root and compare its exit code. Allowed programs: {COMMANDS}.
- function_cases { module, export, cases: [{ args, expected }], timeoutMs? }: import the module (.ts or .js) from the workspace, call the exported function with each args array and deep-compare the return value with expected.
- unverifiable { reason }: this criterion cannot be checked by a program. Say so honestly; it will be reported as unverified.
Paths are relative to the workspace root. Fixtures are exam files (for example a test script) that the verifier writes into the workspace right before checking, so yang cannot change them.`;

export function checkMenu(commands: readonly string[]): string {
  return CHECK_MENU.replace('{COMMANDS}', commands.length ? commands.join(', ') : 'none');
}

function fmt(v: unknown): string {
  const s = typeof v === 'string' ? JSON.stringify(v) : JSON.stringify(v);
  return s === undefined ? 'undefined' : s.length > 300 ? `${s.slice(0, 300)}…` : s;
}

function criterionLine(c: Criterion): string {
  const k = c.check;
  const detail =
    k.kind === 'file_exists' ? k.path
    : k.kind === 'file_matches' ? `${k.path} ~ /${k.pattern}/${k.flags ?? ''}`
    : k.kind === 'json_schema' ? k.path
    : k.kind === 'command' ? `${k.command} ${k.args.join(' ')} → exit ${k.expectExitCode}`
    : k.kind === 'function_cases' ? `${k.module}#${k.export}, ${k.cases.length} cases`
    : `unverifiable: ${k.reason}`;
  return `${c.id} [${k.kind}] ${c.description} (${detail})`;
}

function verifyLines(r: VerifyReport, seq?: number): string[] {
  const mark = (s: string) => (s === 'pass' ? '✅' : s === 'unverifiable' ? '⚪' : '❌');
  return [
    `      verification: ${r.passed ? 'PASSED' : 'NOT PASSED'}${seq ? ` [evidence #${seq}]` : ''}`,
    ...r.results.map(
      (x) =>
        `        ${mark(x.status)} ${x.criterionId} ${x.status}: ${x.message}` +
        (x.status === 'fail' && x.expected !== undefined ? ` (expected ${fmt(x.expected)}, actual ${fmt(x.actual)})` : ''),
    ),
  ];
}

/** The board as yin sees it: conclusions and pointers, never raw tool output. */
export function renderBoardForYin(board: BoardView): string {
  if (board.tasks.length === 0) return '(no tasks yet)';
  const out: string[] = [];
  for (const t of board.tasks) {
    out.push(`Task ${t.taskId}: ${t.goal}`);
    out.push(`  criteria:`);
    for (const c of t.criteria) out.push(`    - ${criterionLine(c)}`);
    for (const a of t.attempts) {
      out.push(`  attempt ${a.attempt}: ${a.outcome}${a.lesson ? ` (lesson given: ${a.lesson})` : ''}`);
      for (const d of a.dissents) out.push(`      ${d.kind} round ${d.round}: ${d.reason}${d.ruling ? ` → ruling: ${d.ruling}` : ''}`);
      if (a.claim !== undefined) out.push(`      yang's claim (UNVERIFIED): ${a.claim}`);
      if (a.tripwire) out.push(`      tripwire ${a.tripwire.id} hit: ${a.tripwire.observation}`);
      if (a.exhausted) out.push(`      yang ran out of budget (${a.exhausted})`);
      if (a.observation) out.push(`      observation (fact reported by yang): ${a.observation}`);
      if (a.inference) out.push(`      inference (yang's guess, treat with doubt): ${a.inference}`);
      if (a.suggestion) out.push(`      suggestion (advice only, you decide): ${a.suggestion}`);
      if (a.verify) out.push(...verifyLines(a.verify, a.verifySeq));
      if (a.evidence.length) out.push(`      evidence recorded: ${a.evidence.map((s) => `#${s}`).join(' ')}`);
    }
  }
  return out.join('\n');
}

function taskText(t: TaskDispatch): string {
  const lines = [
    `Task ${t.taskId}, attempt ${t.attempt}`,
    `Goal: ${t.goal}`,
    t.constraints.length ? `Constraints:\n${t.constraints.map((c) => `- ${c}`).join('\n')}` : 'Constraints: none',
    `Completion criteria (checked by a program after you deliver):\n${t.criteria.map((c) => `- ${criterionLine(c)}`).join('\n')}`,
  ];
  for (const c of t.criteria) {
    if (c.check.kind === 'function_cases') {
      lines.push(`Cases for ${c.id}:\n${c.check.cases.map((x) => `- ${c.check.kind === 'function_cases' ? c.check.export : ''}(${x.args.map((a) => fmt(a)).join(', ')}) → ${fmt(x.expected)}`).join('\n')}`);
    }
  }
  if (t.fixtures.length) lines.push(`Exam files already in the workspace (do not rely on editing them; the verifier restores them): ${t.fixtures.map((f) => f.path).join(', ')}`);
  if (t.advisories.length) lines.push(`Advisories from the planner:\n${t.advisories.map((a) => `- ${a}`).join('\n')}`);
  if (t.tripwires.length) lines.push(`Tripwires (if one happens, call report_tripwire and stop):\n${t.tripwires.map((w) => `- ${w.id}: ${w.when}`).join('\n')}`);
  if (t.lesson) lines.push(`Lesson from the previous attempt: ${t.lesson}`);
  lines.push(`Budget: at most ${t.budget.maxToolSteps} tool steps.`);
  return lines.join('\n\n');
}

function rulingsText(rulings: readonly Ruling[]): string {
  return rulings.length ? `Rulings on your earlier questions (final):\n${rulings.map((r) => `- round ${r.round}: ${r.text}`).join('\n')}` : '';
}

export function yinPlanPrompt(input: { prompt: string; board: BoardView; commands: readonly string[] }): Prompt {
  return {
    system: [
      'You are YIN, the planner in a two-seat agent. You set the exam; you never do the work yourself.',
      'Turn the user request into ONE task for YANG, the executor, who works in an empty sandbox workspace with file tools.',
      'Rules:',
      '- Every completion criterion must use a check from the menu. If something cannot be checked by a program, mark it unverifiable instead of pretending.',
      '- Prefer criteria a program can decide: concrete files, concrete function cases, concrete exit codes.',
      '- Size the task so that if it fails it can simply be thrown away and redone.',
      '- Give yang what it needs to start without asking questions, and no more.',
      '- Tripwires are conditions under which yang must stop and report instead of continuing.',
      LANGUAGE,
      '',
      checkMenu(input.commands),
    ].join('\n'),
    user: `User request:\n${input.prompt}\n\nBattle board:\n${renderBoardForYin(input.board)}\n\nCall respond with the task.`,
  };
}

export function yinRulePrompt(input: { prompt: string; board: BoardView; task: TaskDispatch; dissent: Dissent }): Prompt {
  return {
    system: [
      'You are YIN, the planner. YANG raised a question or an objection about HOW to do a task.',
      'Give a short, final ruling. You may clarify; you may not change the goal or the completion criteria.',
      LANGUAGE,
    ].join('\n'),
    user: `User request:\n${input.prompt}\n\nThe task as dispatched:\n${taskText(input.task)}\n\nYang's ${input.dissent.kind} (round ${input.dissent.round}):\n${input.dissent.reason}\n\nCall respond with your ruling.`,
  };
}

export function yinReplanPrompt(input: { prompt: string; board: BoardView; allowed: readonly DecisionAction[]; redispatchable?: readonly string[] }): Prompt {
  return {
    system: [
      "You are YIN, the planner. Decide the next step from the battle board. The verification results are the truth; yang's claims are not.",
      'Actions:',
      '- finish: the user request is answered (even if some parts failed or are unverified; the answer will say so honestly).',
      '- redispatch: retry the same task with a fresh yang and a lesson. The criteria stay exactly the same.',
      '- dispatch: set a new, different task with its own criteria.',
      '- abandon: stop, with a reason.',
      `Allowed right now: ${input.allowed.join(', ')}.`,
      ...(input.redispatchable && input.allowed.includes('redispatch') ? [`Tasks that may be redispatched: ${input.redispatchable.join(', ')}.`] : []),
      LANGUAGE,
    ].join('\n'),
    user: `User request:\n${input.prompt}\n\nBattle board:\n${renderBoardForYin(input.board)}\n\nCall respond with your decision.`,
  };
}

export function yinAnswerPrompt(input: { prompt: string; board: BoardView }): Prompt {
  return {
    system: [
      'You are YIN, the planner. Write the final answer to the user from the battle board.',
      'Split it into claims. For each claim list the criterion ids it rests on (empty if none).',
      'Do NOT state whether a claim is verified; the system computes that from the verification results.',
      'Be honest about failures and about things that were never checked.',
      LANGUAGE,
    ].join('\n'),
    user: `User request:\n${input.prompt}\n\nBattle board:\n${renderBoardForYin(input.board)}\n\nCall respond with the answer.`,
  };
}

export function yangAssessPrompt(input: { task: TaskDispatch; rulings: readonly Ruling[] }): Prompt {
  return {
    system: [
      'You are YANG, the executor in a two-seat agent. Before starting, assess the task.',
      '- accept: you can do it as written.',
      '- clarify: something about HOW to do it is ambiguous; ask one precise question.',
      '- dissent: the task as written cannot be done well; explain why, about HOW only.',
      'You may not change the goal or the completion criteria. If in doubt, accept.',
      LANGUAGE,
    ].join('\n'),
    user: `${taskText(input.task)}\n\n${rulingsText(input.rulings)}\n\nCall respond with your assessment.`.trim(),
  };
}

export function yangExecutePrompt(input: { task: TaskDispatch; rulings: readonly Ruling[] }): Prompt {
  return {
    system: [
      'You are YANG, the executor. You work alone in a sandbox workspace using the tools provided.',
      '- Work step by step with the tools. There is no shell; use run_command for allow-listed programs only.',
      '- When the task is done, call deliver. Cite evidence numbers from tool results that show your work.',
      '- Your summary is only a claim: a program will check the completion criteria against the real workspace.',
      '- Field notes are optional; null means nothing worth reporting.',
      '- If a tripwire condition happens, call report_tripwire and stop.',
      LANGUAGE,
    ].join('\n'),
    user: `${taskText(input.task)}\n\n${rulingsText(input.rulings)}`.trim(),
  };
}
