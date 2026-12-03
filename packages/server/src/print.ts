import type { Answer, TaiyiEvent } from '@taiyi/protocol';

/*
 * Terminal rendering of the event stream. S-line messages show their direction
 * (阴 ═══▶ 阳 / 阴 ◀═══ 阳); the two gates show as [嘴] (assess) and [手] (verify).
 */

const tty = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code: string) => (s: string) => (tty ? `\x1b[${code}m${s}\x1b[0m` : s);
const dim = paint('2');
const bold = paint('1');
const red = paint('31');
const green = paint('32');
const yellow = paint('33');
const cyan = paint('36');
const magenta = paint('35');

const DOWN = `${bold('阴')} ${cyan('═══▶')} ${bold('阳')}`;
const UP = `${bold('阴')} ${magenta('◀═══')} ${bold('阳')}`;

const mark = (s: string) => (s === 'pass' || s === 'verified' ? green('✅') : s === 'unverifiable' || s === 'unverified' ? dim('⚪') : red('❌'));

function short(v: unknown, n = 80): string {
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  // Only fold line breaks: spaces inside values (e.g. test inputs) must stay visible.
  const one = (s ?? '').replace(/\r?\n+/g, ' ⏎ ');
  return one.length > n ? `${one.slice(0, n)}…` : one;
}

export function formatAnswer(a: Answer): string {
  const lines = [bold('回答 / Answer'), a.text, ''];
  for (const c of a.claims) lines.push(`  ${mark(c.status)} ${c.text}${c.evidence.length ? dim(`  [证据 ${c.evidence.map((s) => `#${s}`).join(' ')}]`) : ''}`);
  return lines.join('\n');
}

export function formatEvent(e: TaiyiEvent): string | null {
  const n = dim(`#${String(e.seq).padStart(3)}`);
  switch (e.kind) {
    case 'run.started':
      return `${n} ${bold('☯ 太一 Taiyi')} ${dim(e.runId)}\n     ${dim('prompt:')} ${e.payload.prompt}`;
    case 'seat.invoked':
      return `${n} ${dim(`· ${e.payload.purpose} → ${e.payload.model} (${e.payload.instanceId})`)}`;
    case 'seat.disposed':
    case 'yang.tool.call':
      return null;
    case 'seat.output_invalid':
      return `${n} ${red(`! ${e.payload.purpose} gave invalid output ${e.payload.attempts}x: ${short(e.payload.error, 120)}`)}`;
    case 's.task.dispatch': {
      const p = e.payload;
      const crit = p.criteria.map((c) => `       ${dim(c.id)} ${c.check.kind} ${dim(c.description)}`).join('\n');
      return `${n} ${DOWN}  任务下达 ${bold(`${p.taskId}#${p.attempt}`)}: ${p.goal}${p.lesson ? `\n       ${yellow('教训:')} ${p.lesson}` : ''}\n${crit}`;
    }
    case 'gate.assess': {
      const v = e.payload.verdict;
      return `${n}        ${yellow('[嘴]')} assess: ${v.verdict}${v.verdict !== 'accept' ? ` — ${v.reason}` : ''}`;
    }
    case 's.dissent':
      return `${n} ${UP}  ${e.payload.kind === 'clarify' ? '澄清' : '异议'} r${e.payload.round}: ${e.payload.reason}`;
    case 's.ruling':
      return `${n} ${DOWN}  裁决 r${e.payload.round}: ${e.payload.text}`;
    case 'yang.tool.result':
      return `${n}          ${dim(`阳 ⚙ ${e.payload.tool} ${e.payload.ok ? 'ok' : 'error'} (${e.payload.output.length} chars) → 证据 #${e.seq}`)}`;
    case 's.task.delivery':
      return `${n} ${UP}  交付: ${e.payload.summary} ${dim('(声称，未验证)')}`;
    case 's.tripwire':
      return `${n} ${UP}  ${yellow('触线')} ${e.payload.tripwireId}: ${e.payload.observation}`;
    case 'yang.exhausted':
      return `${n}          ${yellow(`阳 预算耗尽 (${e.payload.reason})`)}`;
    case 'gate.verify': {
      const r = e.payload;
      const rows = r.results.map((x) => `         ${mark(x.status)} ${x.criterionId} ${dim(short(x.message, 110))}`).join('\n');
      return `${n}        ${green('[手]')} verify ${r.taskId}#${r.attempt}: ${r.passed ? green('PASSED') : red('NOT PASSED')}\n${rows}`;
    }
    case 'yin.decision': {
      const d = e.payload.decision;
      const extra = d.action === 'redispatch' ? ` ${d.taskId} — ${d.lesson}` : d.action === 'abandon' ? ` — ${d.reason}` : d.action === 'dispatch' ? ` — ${d.task.goal}` : '';
      return `${n}   ${bold('阴')} 决策: ${bold(d.action)}${extra}`;
    }
    case 's.abort':
      return `${n} ${red(`■ 中止: ${e.payload.reason}`)}`;
    case 'dojo.violation':
      return `${n} ${red(`✗ 违反协议: ${e.payload.message}`)}`;
    case 'run.answer':
      return `${n}\n${formatAnswer(e.payload)}`;
    case 'run.finished':
      return `${n} ${green('● finished')}`;
    case 'run.failed':
      return `${n} ${red(`● failed: ${e.payload.reason}`)}`;
    case 'run.aborted':
      return `${n} ${red(`● aborted: ${e.payload.reason}`)}`;
  }
}
