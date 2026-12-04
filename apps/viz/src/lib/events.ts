import { isSLine, parseEvent, type Purpose, type TaiyiEvent } from '@taiyi/protocol';

/** Parse a recording (events.jsonl). Every line goes through the protocol's own validation. */
export function parseRecording(text: string): TaiyiEvent[] {
  const out: TaiyiEvent[] = [];
  text.split('\n').forEach((line, i) => {
    if (!line.trim()) return;
    try {
      out.push(parseEvent(JSON.parse(line)));
    } catch (e) {
      throw new Error(`recording line ${i + 1}: ${e instanceof Error ? e.message : String(e)}`);
    }
  });
  out.forEach((e, i) => {
    if (e.seq !== i + 1) throw new Error(`recording: expected seq ${i + 1}, found ${e.seq}`);
  });
  return out;
}

export type Direction = 'down' | 'up';

export interface KindInfo {
  zh: string;
  en: string;
  /** S-line messages: down = 阴 → 阳, up = 阳 → 阴 */
  dir?: Direction;
  tone: 'yin' | 'yang' | 'gate' | 'dojo' | 'ok' | 'bad' | 'muted';
}

const INFO: Record<string, KindInfo> = {
  'run.started': { zh: '开始', en: 'run started', tone: 'dojo' },
  'seat.invoked': { zh: '组装', en: 'seat assembled', tone: 'muted' },
  'seat.disposed': { zh: '销毁', en: 'seat disposed', tone: 'muted' },
  'seat.output_invalid': { zh: '输出不合法', en: 'invalid output', tone: 'bad' },
  'exam.sealed': { zh: '封存暗卷', en: 'exam sealed', tone: 'yin' },
  's.task.dispatch': { zh: '任务下达', en: 'dispatch', dir: 'down', tone: 'yin' },
  's.ruling': { zh: '裁决', en: 'ruling', dir: 'down', tone: 'yin' },
  's.amend': { zh: '考卷裁定', en: 'exam ruling', dir: 'down', tone: 'yin' },
  's.abort': { zh: '中止', en: 'abort', dir: 'down', tone: 'bad' },
  's.dissent': { zh: '异议', en: 'dissent', dir: 'up', tone: 'yang' },
  's.task.delivery': { zh: '交付', en: 'delivery', dir: 'up', tone: 'yang' },
  's.tripwire': { zh: '触线', en: 'tripwire', dir: 'up', tone: 'bad' },
  's.challenge': { zh: '质疑考卷', en: 'exam challenge', dir: 'up', tone: 'yang' },
  'gate.assess': { zh: '嘴 · 评估', en: 'mouth · assess', tone: 'gate' },
  'gate.review': { zh: '嘴 · 复核', en: 'mouth · review', tone: 'gate' },
  'gate.verify': { zh: '手 · 验证', en: 'hand · verify', tone: 'gate' },
  'gate.lint': { zh: '考卷体检', en: 'exam lint', tone: 'gate' },
  'gate.compare': { zh: '手 · 对比', en: 'hand · compare', tone: 'gate' },
  'yang.tool.call': { zh: '工具调用', en: 'tool call', tone: 'muted' },
  'yang.tool.result': { zh: '工具结果', en: 'tool result', tone: 'muted' },
  'yang.exhausted': { zh: '预算耗尽', en: 'budget exhausted', tone: 'bad' },
  'yin.decision': { zh: '阴的决策', en: 'yin decides', tone: 'yin' },
  'dojo.violation': { zh: '违反协议', en: 'violation', tone: 'bad' },
  'run.answer': { zh: '回答', en: 'answer', tone: 'ok' },
  'run.finished': { zh: '结束', en: 'finished', tone: 'ok' },
  'run.failed': { zh: '失败', en: 'failed', tone: 'bad' },
  'run.aborted': { zh: '已中止', en: 'aborted', tone: 'bad' },
};

export function kindInfo(kind: string): KindInfo {
  return INFO[kind] ?? { zh: kind, en: kind, tone: 'muted' };
}

export { isSLine };

const PURPOSE: Record<Purpose, { zh: string; en: string }> = {
  'yin.plan': { zh: '阴 · 出题', en: 'yin plans the exam' },
  'yin.rule': { zh: '阴 · 裁决', en: 'yin rules' },
  'yin.replan': { zh: '阴 · 重新规划', en: 'yin replans' },
  'yin.answer': { zh: '阴 · 作答', en: 'yin writes the answer' },
  'yin.adjudicate': { zh: '阴 · 裁定考卷', en: 'yin adjudicates' },
  'yin.assess': { zh: '阴(执行) · 评估', en: 'yin (executor) assesses' },
  'yin.execute': { zh: '阴(执行) · 干活', en: 'yin (executor) works' },
  'yang.assess': { zh: '阳 · 评估', en: 'yang assesses' },
  'yang.execute': { zh: '阳 · 干活', en: 'yang works' },
  'yang.review': { zh: '阳 · 复核失败', en: 'yang reviews the failure' },
};

/** What is happening at this point: the open seat invocation, if any. */
export function currentPhase(events: readonly TaiyiEvent[]): { seat: 'yin' | 'yang' | null; zh: string; en: string; model?: string } {
  const open = new Map<string, TaiyiEvent<'seat.invoked'>>();
  for (const e of events) {
    if (e.kind === 'seat.invoked') open.set(e.payload.instanceId, e);
    else if (e.kind === 'seat.disposed') open.delete(e.payload.instanceId);
  }
  const last = [...open.values()].pop();
  if (last) {
    const p = PURPOSE[last.payload.purpose];
    return { seat: last.payload.seat, zh: p.zh, en: p.en, model: last.payload.model };
  }
  const tail = events[events.length - 1];
  if (!tail) return { seat: null, zh: '等待', en: 'waiting' };
  if (tail.kind === 'gate.verify' || tail.kind === 'gate.compare') return { seat: null, zh: '手 · 验证', en: 'the hand verifies' };
  const k = kindInfo(tail.kind);
  return { seat: null, zh: k.zh, en: k.en };
}

/** One-line description of an event, for the timeline and lists. */
export function describe(e: TaiyiEvent): string {
  switch (e.kind) {
    case 'run.started':
      return e.payload.prompt;
    case 'exam.sealed':
      return `${e.payload.taskId}: ${e.payload.criteria.length} sealed checks, ${e.payload.fixtures.length} files`;
    case 's.task.dispatch':
      return `${e.payload.taskId}#${e.payload.attempt} ${e.payload.goal}`;
    case 's.task.delivery':
      return e.payload.summary;
    case 's.dissent':
      return e.payload.reason;
    case 's.ruling':
      return e.payload.text;
    case 's.challenge':
      return `${e.payload.criterionId}: ${e.payload.reason}`;
    case 's.amend':
      return `${e.payload.criterionId} ${e.payload.upheld ? '成立 upheld' : '驳回 rejected'}: ${e.payload.reason}`;
    case 's.tripwire':
      return `${e.payload.tripwireId}: ${e.payload.observation}`;
    case 's.abort':
      return e.payload.reason;
    case 'gate.assess':
      return e.payload.verdict.verdict === 'accept' ? 'accept' : `${e.payload.verdict.verdict}: ${e.payload.verdict.reason}`;
    case 'gate.review':
      return e.payload.verdict.verdict === 'accept' ? 'accept the failure' : `challenge ${e.payload.verdict.criterionId}`;
    case 'gate.verify': {
      const r = e.payload.results;
      return `${e.payload.taskId}#${e.payload.attempt} ${e.payload.passed ? 'PASSED' : 'NOT PASSED'} · ${r.filter((x) => x.status === 'pass').length}/${r.filter((x) => x.status !== 'unverifiable').length}`;
    }
    case 'gate.compare':
      return e.payload.winner ? `winner ${e.payload.winner} — ${e.payload.reason}` : e.payload.reason;
    case 'gate.lint':
      return e.payload.warnings.join('; ');
    case 'yin.decision': {
      const d = e.payload.decision;
      return d.action === 'redispatch' ? `redispatch ${d.taskId}: ${d.lesson}` : d.action === 'abandon' ? `abandon: ${d.reason}` : d.action === 'dispatch' ? `dispatch: ${d.task.goal}` : 'finish';
    }
    case 'yang.tool.call':
      return `${e.payload.tool} ${JSON.stringify(e.payload.args).slice(0, 80)}`;
    case 'yang.tool.result':
      return `${e.payload.tool} ${e.payload.ok ? 'ok' : 'error'} · ${e.payload.output.length} chars`;
    case 'yang.exhausted':
      return e.payload.reason;
    case 'seat.invoked':
      return `${e.payload.purpose} → ${e.payload.model}`;
    case 'seat.disposed':
      return `${e.payload.purpose} · ${(e.payload.durationMs / 1000).toFixed(1)}s`;
    case 'seat.output_invalid':
      return e.payload.error;
    case 'run.answer':
      return e.payload.text;
    case 'run.failed':
    case 'run.aborted':
      return e.payload.reason;
    default:
      return '';
  }
}

/** Playback pacing: high-frequency bookkeeping goes fast, S-line and gates get time to be seen. */
export function dwellMs(e: TaiyiEvent | undefined): number {
  if (!e) return 400;
  if (e.kind === 'seat.invoked' || e.kind === 'seat.disposed' || e.kind === 'yang.tool.call') return 120;
  if (e.kind === 'yang.tool.result') return 380;
  if (isSLine(e.kind)) return 1300;
  if (e.kind.startsWith('gate.')) return 1200;
  if (e.kind === 'run.answer') return 1800;
  return 600;
}
