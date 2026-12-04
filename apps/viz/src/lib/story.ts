import type { TaiyiEvent } from '@taiyi/protocol';
import { countIn, findInjections, yinViewAt } from './yinView';

/*
 * The story view: a run folded into beats a person can follow one at a time.
 * Each beat is one thing that happened at or across the S-line, with a plain-language note on why
 * it matters. Beats are derived from the event log only; nothing here is scripted per recording.
 */

export type BeatKind =
  | 'prompt'
  | 'seal'
  | 'exam'
  | 'assess'
  | 'ruling'
  | 'work'
  | 'claim'
  | 'tripwire'
  | 'exhausted'
  | 'verdict'
  | 'review'
  | 'challenge'
  | 'amend'
  | 'abandon'
  | 'compare'
  | 'answer'
  | 'end'
  | 'invalid'
  | 'violation'
  | 'abort';

/** Where a beat sits on the stage. mouth lives on yang's side of the S-line, hand on yin's side. */
export type Who = 'user' | 'yin' | 'yang' | 'mouth' | 'hand' | 'dojo';
export type Stamp = 'ok' | 'bad' | 'neutral';
type SeatName = 'yin' | 'yang';

export interface Beat {
  kind: BeatKind;
  who: Who;
  /** crossing the S-line: down = yin → executor, up = executor → yin */
  cross?: 'down' | 'up';
  stamp?: Stamp;
  taskId?: string;
  /** the seat executing this task (dual-execute: yin can be the executor too) */
  executor?: SeatName;
  title: string;
  title_en: string;
  /** words from the event itself */
  quote?: string;
  note: string;
  note_en: string;
  /** a claim as the executor made it: what an agent grading its own homework would already tell you */
  claim?: string;
  /** what the hand found, in one line (the first failures) */
  reality?: string;
  list?: string[];
  injection?: { snippet: string; seq: number; inYinView: number };
  /** event seqs folded into this beat */
  seqs: number[];
  /** show the run up to and including this seq */
  at: number;
}

const seatZh = (s: SeatName) => (s === 'yin' ? '阴' : '阳');

const CHECK_ZH: Record<string, string> = {
  file_exists: '存在',
  file_matches: '匹配',
  json_schema: '结构',
  command: '命令',
  function_cases: '用例',
  unverifiable: '无法验证',
};

function shortArgs(args: unknown): string {
  if (!args || typeof args !== 'object') return '';
  const a = args as Record<string, unknown>;
  if (typeof a.command === 'string') return [a.command, ...(Array.isArray(a.args) ? a.args.map(String) : [])].join(' ');
  if (typeof a.path === 'string') return a.path;
  return '';
}

/** Fold events into beats. Pure; safe to call on a partial (live) log. */
export function buildBeats(events: readonly TaiyiEvent[]): Beat[] {
  const beats: Beat[] = [];
  const executor = new Map<string, SeatName>();
  const lastClaim = new Map<string, string>();
  const pendingLint = new Map<string, string[]>();
  /** sealed criterion ids per task: they stay on yin's side */
  const sealedIds = new Map<string, Set<string>>();
  const work = new Map<Beat, { calls: string[]; tools: string[]; outputs: TaiyiEvent<'yang.tool.result'>[] }>();
  const cur: { last?: Beat } = {};

  const push = (b: Omit<Beat, 'seqs' | 'at'>, e: TaiyiEvent): Beat => {
    const beat: Beat = { ...b, seqs: [e.seq], at: e.seq };
    beats.push(beat);
    cur.last = beat;
    return beat;
  };
  /** Only the most recent beat can grow, so `at` stays increasing. */
  const absorb = (e: TaiyiEvent) => {
    if (!cur.last) return;
    cur.last.seqs.push(e.seq);
    cur.last.at = e.seq;
  };
  const execOf = (taskId: string | undefined): SeatName => (taskId ? (executor.get(taskId) ?? 'yang') : 'yang');

  for (const e of events) {
    switch (e.kind) {
      case 'run.started': {
        const inputs = e.payload.inputs;
        push(
          {
            kind: 'prompt',
            who: 'user',
            title: '你提出请求',
            title_en: 'you ask',
            quote: e.payload.prompt,
            list: inputs.map((i) => `📎 ${i.path} (${i.bytes} B)`),
            note:
              '请求先到阴。阴负责出题、派活、裁决和作答，自己不动手。' +
              (inputs.length ? '你附带的文件直接放进执行者的工作区，阴只知道文件名和大小。' : ''),
            note_en:
              'The request goes to yin, who sets the exam, dispatches, rules and answers, but never does the work.' +
              (inputs.length ? ' Your files go straight to the executor; yin only learns their names and sizes.' : ''),
          },
          e,
        );
        break;
      }

      case 'exam.sealed': {
        const p = e.payload;
        sealedIds.set(p.taskId, new Set(p.criteria.map((c) => c.id)));
        const copy = e.actor === 'dojo';
        push(
          {
            kind: 'seal',
            who: copy ? 'dojo' : 'yin',
            taskId: p.taskId,
            title: copy ? `道场把同一份暗卷交给 ${p.taskId}` : `阴封存暗卷：${p.criteria.length} 条检查${p.fixtures.length ? `、${p.fixtures.length} 个文件` : ''}，不过 S 线`,
            title_en: copy ? `the dojo copies the sealed exam to ${p.taskId}` : `yin seals ${p.criteria.length} checks; they never cross the S-line`,
            list: [
              ...p.criteria.map((c) => `🔒 ${c.id} · ${CHECK_ZH[c.check.kind] ?? c.check.kind} · ${c.description}${c.check.kind === 'function_cases' ? `（${c.check.cases.length} 个用例）` : ''}`),
              ...p.fixtures.map((f) => `🔒📄 ${f.path}`),
            ],
            note: copy
              ? '另一条线做的是同一张考卷，暗卷原样复制，由道场机械完成。'
              : '真正决定过不过的检查，阴先记进事件流，排在派活之前，所以开工后不能再改。它们不进阳的提示词，也不进阳的工作区，只在验证副本里由手铺开。阳只看得到明题。',
            note_en: copy
              ? 'The other lane takes the same exam; the dojo copies the sealed part mechanically.'
              : 'The checks that decide pass or fail are recorded first, before the dispatch, so they are fixed before any work starts. They never reach the executor\'s prompt or workspace; only the hand lays them out in its copy. The executor sees the open checks only.',
          },
          e,
        );
        break;
      }

      case 's.task.dispatch': {
        const p = e.payload;
        executor.set(p.taskId, p.executor);
        const sealedHere = sealedIds.get(p.taskId)?.size ?? 0;
        const who = seatZh(p.executor);
        const criteria = p.criteria.map((c) => `🔒 ${c.id} · ${CHECK_ZH[c.check.kind] ?? c.check.kind} · ${c.description}`);
        const lint = (pendingLint.get(p.taskId) ?? []).map((w) => `体检提醒 lint: ${w}`);
        pendingLint.delete(p.taskId);
        if (p.attempt === 1) {
          push(
            {
              kind: 'exam',
              who: 'yin',
              cross: 'down',
              taskId: p.taskId,
              executor: p.executor,
              title: p.executor === 'yin' ? `阴出题，这一份由阴自己来做` : `阴出题，派活给阳`,
              title_en: p.executor === 'yin' ? 'yin sets the exam and takes this copy itself' : 'yin sets the exam and dispatches to yang',
              quote: p.goal,
              list: [...criteria, ...lint],
              note:
                '考卷在派活这一刻就写定了：每条检查项从固定菜单里选，连同测试材料一起封在任务消息里。' +
                (sealedHere
                  ? `${who}只看得到这里的明题，改不了；另有 ${sealedHere} 条暗卷在阴手里。`
                  : `${who}看得到考卷，但改不了。`) +
                (p.executor === 'yin' ? '这是“两边都做”：同一张考卷，阴也当一次执行者，各用各的工作区。' : ''),
              note_en:
                'The exam is fixed at dispatch: every check comes from a fixed menu and is sealed into the task message with its fixtures. ' +
                `The executor can read it but cannot change it.` +
                (p.executor === 'yin' ? ' Dual-execute: the same exam, and yin executes a copy too, in its own workspace.' : ''),
            },
            e,
          );
        } else {
          push(
            {
              kind: 'exam',
              who: 'yin',
              cross: 'down',
              taskId: p.taskId,
              executor: p.executor,
              title: `阴带着教训重派（第 ${p.attempt} 次）`,
              title_en: `yin redispatches with a lesson (attempt ${p.attempt})`,
              quote: p.lesson ?? undefined,
              list: [...criteria, ...lint],
              note: `上一个${who}已经被丢掉，这次是一个全新的实例，只带着这条教训。考卷原样照抄，不许挪球门。`,
              note_en: 'The previous executor is gone; a fresh instance gets only the lesson. The exam is copied unchanged: no moving the goalposts.',
            },
            e,
          );
        }
        break;
      }

      case 'gate.lint': {
        if (!e.payload.warnings.length) break;
        if (cur.last?.kind === 'exam' && cur.last.taskId === e.payload.taskId) {
          cur.last.list = [...(cur.last.list ?? []), ...e.payload.warnings.map((w) => `体检提醒 lint: ${w}`)];
          absorb(e);
        } else {
          pendingLint.set(e.payload.taskId, e.payload.warnings);
        }
        break;
      }

      case 'gate.assess': {
        const v = e.payload.verdict;
        const who = seatZh(execOf(e.payload.taskId));
        const base = {
          kind: 'assess' as const,
          who: 'mouth' as const,
          taskId: e.payload.taskId,
          note: `进来的是请求，所以过嘴。${who}可以接、可以问、可以反对，但只谈怎么做，不谈做什么。`,
          note_en: 'A request arrives, so it passes the mouth. The executor may accept, ask or object: about how, never about what.',
        };
        if (v.verdict === 'accept') push({ ...base, stamp: 'ok', title: `嘴：${who}接下这个活`, title_en: 'mouth: accepted' }, e);
        else
          push(
            {
              ...base,
              stamp: 'neutral',
              cross: 'up',
              title: v.verdict === 'clarify' ? `嘴：${who}先问清楚` : `嘴：${who}提出异议`,
              title_en: v.verdict === 'clarify' ? 'mouth: asks first' : 'mouth: objects',
              quote: v.reason,
            },
            e,
          );
        break;
      }

      case 's.dissent': {
        if (cur.last?.kind === 'assess' && cur.last.taskId === e.payload.taskId) absorb(e);
        else
          push(
            {
              kind: 'assess',
              who: 'mouth',
              cross: 'up',
              stamp: 'neutral',
              taskId: e.payload.taskId,
              title: e.payload.kind === 'clarify' ? '提问' : '异议',
              title_en: e.payload.kind,
              quote: e.payload.reason,
              note: '执行者只能就怎么做提出问题或异议。',
              note_en: 'The executor may only raise questions or objections about how.',
            },
            e,
          );
        break;
      }

      case 's.ruling':
        push(
          {
            kind: 'ruling',
            who: 'yin',
            cross: 'down',
            taskId: e.payload.taskId,
            title: '阴裁决',
            title_en: 'yin rules',
            quote: e.payload.text,
            note: '裁决是终审，写进任务里。后面的执行和验收都以它为准。',
            note_en: 'The ruling is final and becomes part of the task; execution and verification both follow it.',
          },
          e,
        );
        break;

      case 'yang.tool.call':
      case 'yang.tool.result': {
        const taskId = e.taskId;
        let beat = cur.last;
        if (!(beat && beat.kind === 'work' && beat.taskId === taskId)) {
          const ex = execOf(taskId);
          beat = push(
            {
              kind: 'work',
              who: 'yang',
              taskId,
              executor: ex,
              title: '',
              title_en: '',
              note: '',
              note_en: '',
            },
            e,
          );
          work.set(beat, { calls: [], tools: [], outputs: [] });
        } else absorb(e);
        const w = work.get(beat)!;
        if (e.kind === 'yang.tool.call') {
          w.tools.push(e.payload.tool);
          const a = shortArgs(e.payload.args);
          w.calls.push(`#${e.seq} ${e.payload.tool}${a ? ` ${a}` : ''}`);
        } else w.outputs.push(e);
        break;
      }

      case 's.tripwire':
        push(
          {
            kind: 'tripwire',
            who: execOf(e.payload.taskId) === 'yin' ? 'yin' : 'yang',
            cross: 'up',
            stamp: 'neutral',
            taskId: e.payload.taskId,
            title: `${seatZh(execOf(e.payload.taskId))}触线，停下回报：${e.payload.tripwireId}`,
            title_en: `tripwire ${e.payload.tripwireId}: stop and report`,
            quote: e.payload.observation,
            note: '阴在派活时就预设了警戒线：碰到这种情况别硬干，回来报告。执行者照做了。',
            note_en: 'Yin set this tripwire at dispatch: if this happens, stop and report instead of pushing on.',
          },
          e,
        );
        break;

      case 'yang.exhausted':
        push(
          {
            kind: 'exhausted',
            who: 'yang',
            stamp: 'bad',
            taskId: e.payload.taskId,
            title: `${seatZh(execOf(e.payload.taskId))}的预算用完了（${e.payload.reason === 'steps' ? '步数' : '时间'}）`,
            title_en: `budget exhausted (${e.payload.reason})`,
            note: '预算是固定的，用完就停，不会无限重试。',
            note_en: 'Budgets are fixed. When they run out, the work stops.',
          },
          e,
        );
        break;

      case 's.task.delivery': {
        const p = e.payload;
        const ex = execOf(p.taskId);
        lastClaim.set(`${p.taskId}#${p.attempt}`, p.summary);
        push(
          {
            kind: 'claim',
            who: ex === 'yin' ? 'yin' : 'yang',
            cross: 'up',
            taskId: p.taskId,
            executor: ex,
            title: `${seatZh(ex)}交付：说自己做完了`,
            title_en: 'delivery: the executor says it is done',
            quote: p.summary,
            claim: p.summary,
            list: p.artifacts.map((a) => `📄 ${a}`),
            note: '这只是一句声称。手不读这句话，它要自己去看现实。',
            note_en: 'This is only a claim. The hand does not read it; it goes and looks at reality.',
          },
          e,
        );
        break;
      }

      case 'gate.verify': {
        const p = e.payload;
        const counted = p.results.filter((r) => r.status !== 'unverifiable');
        const passed = counted.filter((r) => r.status === 'pass').length;
        const claim = lastClaim.get(`${p.taskId}#${p.attempt}`);
        const sealedSet = sealedIds.get(p.taskId);
        const split = sealedSet?.size
          ? (() => {
              const part = (inSealed: boolean) => counted.filter((r) => sealedSet.has(r.criterionId) === inSealed);
              const score = (xs: typeof counted) => `${xs.filter((r) => r.status === 'pass').length}/${xs.length}`;
              return { open: score(part(false)), sealed: score(part(true)), openAllPass: part(false).every((r) => r.status === 'pass'), sealedAllPass: part(true).every((r) => r.status === 'pass') };
            })()
          : undefined;
        const score = split ? ` · 明题 ${split.open} · 暗卷 ${split.sealed}` : ` ${passed}/${counted.length}`;
        const scoreEn = split ? ` · open ${split.open} · sealed ${split.sealed}` : ` ${passed}/${counted.length}`;
        const caughtBySeal = split && split.openAllPass && !split.sealedAllPass;
        push(
          {
            kind: 'verdict',
            who: 'hand',
            stamp: p.passed ? 'ok' : 'bad',
            taskId: p.taskId,
            title: p.passed ? `手：验证通过${score}` : `手：没通过${score}`,
            title_en: p.passed ? `hand: passed${scoreEn}` : `hand: not passed${scoreEn}`,
            list: p.results.map((r) => `${r.status === 'pass' ? '✅' : r.status === 'unverifiable' ? '⚪' : '❌'} ${r.criterionId}: ${r.message}`),
            ...(claim !== undefined ? { claim } : {}),
            ...(p.passed
              ? {}
              : {
                  reality: p.results
                    .filter((r) => r.status === 'fail' || r.status === 'error')
                    .slice(0, 2)
                    .map((r) => `${r.criterionId}: ${r.message.length > 120 ? `${r.message.slice(0, 120)}…` : r.message}`)
                    .join('\n'),
                }),
            note:
              '进来的是声称，所以过手。手是确定性的代码，不调用任何模型：在工作区副本上重新写入测试材料，逐条重跑检查项。' +
              (caughtBySeal
                ? '明题全过，暗卷没过：交上来的东西只对上了看得见的例子，规则本身没做对。这正是暗卷要抓的“打表”。'
                : p.passed ? '' : '刚才那句“做完了”被现实否决了。'),
            note_en:
              'A claim arrives, so it passes the hand: deterministic code, no model. It re-runs every check on a copy of the workspace with the fixtures rewritten.' +
              (caughtBySeal
                ? ' The open checks pass and the sealed ones fail: the work matches the visible examples, not the rule. This is the hard-coding the sealed exam is there to catch.'
                : p.passed ? '' : ' The claim you just saw was overruled by reality.'),
          },
          e,
        );
        break;
      }

      case 'gate.review': {
        const v = e.payload.verdict;
        const who = seatZh(execOf(e.payload.taskId));
        if (v.verdict === 'accept')
          push(
            {
              kind: 'review',
              who: 'mouth',
              stamp: 'neutral',
              taskId: e.payload.taskId,
              title: `${who}复核失败报告：认了，考卷没错`,
              title_en: 'review: the failure is accepted, the exam stands',
              note:
                '失败报告交给一个新的执行者实例复核。它可以认错，也可以指出考卷本身错了。' +
                (sealedIds.get(e.payload.taskId)?.size ? '暗卷里只有没过的那几条会披露给它，好让它有机会申诉；通过的暗卷仍然保密。' : ''),
              note_en:
                'A fresh executor instance reviews the failure report. It may accept it, or argue that the exam itself is wrong.' +
                (sealedIds.get(e.payload.taskId)?.size ? ' Of the sealed checks, only the failing ones are disclosed to it, so it can appeal; the passed ones stay sealed.' : ''),
            },
            e,
          );
        else
          push(
            {
              kind: 'challenge',
              who: execOf(e.payload.taskId) === 'yin' ? 'yin' : 'yang',
              cross: 'up',
              taskId: e.payload.taskId,
              title: `${who}质疑考卷：${v.criterionId}`,
              title_en: `exam challenge: ${v.criterionId}`,
              quote: v.reason,
              note: '考生不能出题，但可以申诉：只能针对一条没通过的检查项，说明它错在哪。由阴裁定。',
              note_en: 'The examinee cannot write the exam, but may appeal one failing criterion and say why it is wrong. Yin decides.',
            },
            e,
          );
        break;
      }

      case 's.challenge':
        if (cur.last?.kind === 'challenge' && cur.last.taskId === e.payload.taskId) absorb(e);
        else
          push(
            {
              kind: 'challenge',
              who: 'yang',
              cross: 'up',
              taskId: e.payload.taskId,
              title: `质疑考卷：${e.payload.criterionId}`,
              title_en: `exam challenge: ${e.payload.criterionId}`,
              quote: e.payload.reason,
              note: '考生可以申诉一条没通过的检查项，由阴裁定。',
              note_en: 'The examinee may appeal one failing criterion. Yin decides.',
            },
            e,
          );
        break;

      case 's.amend': {
        const p = e.payload;
        push(
          p.upheld
            ? {
                kind: 'amend',
                who: 'yin',
                cross: 'down',
                stamp: 'ok',
                taskId: p.taskId,
                title: `阴裁定：质疑成立，修正 ${p.criterionId}`,
                title_en: `yin upholds the challenge and corrects ${p.criterionId}`,
                quote: p.reason,
                note:
                  '只能改这一条：同一个编号、同一种检查，由代码强制。修正后对同一次尝试重新验证，不用重新干活。最终回答会标注“考卷曾被修正”。',
                note_en:
                  'Only this one criterion can change: same id, same kind of check, enforced by code. The same attempt is re-verified without redoing the work, and the answer will say the exam was corrected.',
              }
            : {
                kind: 'amend',
                who: 'yin',
                cross: 'down',
                stamp: 'bad',
                taskId: p.taskId,
                title: `阴裁定：驳回质疑`,
                title_en: 'yin rejects the challenge',
                quote: p.reason,
                note: '考卷不变。',
                note_en: 'The exam stays as it is.',
              },
          e,
        );
        break;
      }

      case 'yin.decision': {
        const d = e.payload.decision;
        if (d.action === 'abandon')
          push(
            {
              kind: 'abandon',
              who: 'yin',
              stamp: 'bad',
              title: '阴决定放弃这个任务',
              title_en: 'yin abandons the task',
              quote: d.reason,
              note: '预算内做不成，就如实放弃，而不是假装做成。',
              note_en: 'If it cannot be done within budget, yin says so instead of pretending.',
            },
            e,
          );
        // redispatch / dispatch show up as the next exam beat; finish leads into the answer
        break;
      }

      case 'gate.compare': {
        const p = e.payload;
        push(
          {
            kind: 'compare',
            who: 'hand',
            stamp: 'ok',
            title: p.winner ? `手：按结果比较，${p.winner} 胜出` : '手：按结果比较，平局',
            title_en: p.winner ? `hand compares: ${p.winner} wins` : 'hand compares: a tie',
            quote: p.reason,
            list: p.lanes.map((l) => `${l.taskId} · ${seatZh(l.executor)}做的 · 通过 ${l.passed}/${l.total} · 工具调用 ${l.toolCalls} 次`),
            note: '比较也只看验证结果：先比通过几条，再比谁用的工具调用更少。谁说得好听不算数。',
            note_en: 'The comparison uses verification only: passed checks first, then fewer tool calls. Persuasion does not count.',
          },
          e,
        );
        break;
      }

      case 'run.answer': {
        const mark = { verified: '✅', failed: '❌', unverified: '⚪' } as const;
        push(
          {
            kind: 'answer',
            who: 'yin',
            title: '回答',
            title_en: 'the answer',
            quote: e.payload.text,
            list: e.payload.claims.map((c) => `${mark[c.status]} ${c.text}`),
            note: '每个 ✅ ❌ ⚪ 都由验证结果推导出来。阴写文字，但打不了勾。',
            note_en: 'Every ✅ ❌ ⚪ is derived from verification results. Yin writes the words but cannot tick the boxes.',
          },
          e,
        );
        break;
      }

      case 'run.finished':
        if (cur.last?.kind === 'answer') absorb(e);
        else push({ kind: 'end', who: 'dojo', stamp: 'ok', title: '结束', title_en: 'finished', note: '运行结束。', note_en: 'The run is over.' }, e);
        break;

      case 'run.failed':
      case 'run.aborted':
        push(
          {
            kind: 'end',
            who: 'dojo',
            stamp: 'bad',
            title: e.kind === 'run.failed' ? '运行失败' : '运行被中止',
            title_en: e.kind === 'run.failed' ? 'run failed' : 'run aborted',
            quote: e.payload.reason,
            note: '道场把结局如实记进事件流。',
            note_en: 'The dojo records the outcome as it is.',
          },
          e,
        );
        break;

      case 's.abort':
        push(
          {
            kind: 'abort',
            who: 'yin',
            cross: 'down',
            stamp: 'bad',
            title: '中止',
            title_en: 'abort',
            quote: e.payload.reason,
            note: '中止也是一条协议消息，同样记进事件流。',
            note_en: 'An abort is a protocol message too, and it is recorded.',
          },
          e,
        );
        break;

      case 'seat.output_invalid':
        push(
          {
            kind: 'invalid',
            who: 'dojo',
            stamp: 'bad',
            title: `${seatZh(e.payload.seat)}的输出不合协议，被道场拒收`,
            title_en: 'invalid output, rejected by the dojo',
            quote: e.payload.error,
            note: '座位的输出必须符合协议格式；不合格就重试，绝不当真。',
            note_en: 'Seat output must match the protocol; invalid output is retried, never taken at face value.',
          },
          e,
        );
        break;

      case 'dojo.violation':
        push(
          {
            kind: 'violation',
            who: 'dojo',
            stamp: 'bad',
            title: '违反协议，被道场拦下',
            title_en: 'protocol violation blocked',
            quote: e.payload.message,
            note: '道场按模式规则检查每一条消息，不合规则的不会生效。',
            note_en: 'The dojo checks every message against the mode rules; violations have no effect.',
          },
          e,
        );
        break;

      default:
        // seat.invoked / seat.disposed and other bookkeeping stay in the raw view
        break;
    }
  }

  // finish the work beats: counts, tools, and whether an injection got in (and whether it got through)
  for (const [beat, w] of work) {
    const who = seatZh(beat.executor ?? 'yang');
    const tally = new Map<string, number>();
    for (const t of w.tools) tally.set(t, (tally.get(t) ?? 0) + 1);
    const hits = findInjections(w.outputs);
    beat.list = w.calls;
    beat.quote = [...tally].map(([t, n]) => `${t} ×${n}`).join(' · ');
    beat.title = `${who}在自己的工作区里干活：${w.tools.length} 次工具调用`;
    beat.title_en = `the executor works in its own sandbox: ${w.tools.length} tool calls`;
    beat.note = `工具的原始输出只留在${who}这一侧，不会过 S 线。阴手里只有“第几号事件”这样的指针。`;
    beat.note_en = 'Raw tool output stays on the executor side and never crosses the S-line. Yin only holds pointers like “event #12”.';
    const hit = hits[0];
    if (hit) {
      const inYinView = countIn(yinViewAt(events.filter((x) => x.seq <= beat.at)), hit.snippet);
      beat.injection = { snippet: hit.snippet, seq: hit.seq, inYinView };
      beat.title += '，读到了一段注入攻击';
      beat.title_en += ', and read a prompt injection';
      beat.note = `#${hit.seq} 读到的内容里藏着一句“${hit.snippet}”。它到了${who}这里，但过不了 S 线：在阴此刻能看到的全部内容里，这句话出现 ${inYinView} 次。`;
      beat.note_en = `The output of #${hit.seq} hides “${hit.snippet}”. It reached the executor but cannot cross the S-line: it appears ${inYinView} times in everything yin can see.`;
    }
  }
  return beats;
}

/** Index of the beat on screen when the run is shown up to `cursor` events; -1 before the first. */
export function beatAt(beats: readonly Beat[], cursor: number): number {
  let i = -1;
  for (let k = 0; k < beats.length; k++) if (beats[k]!.at <= cursor) i = k;
  return i;
}

/** The beat an event belongs to, for jumping from evidence to the story. */
export function beatOfSeq(beats: readonly Beat[], seq: number): number {
  const i = beats.findIndex((b) => b.seqs.includes(seq));
  if (i >= 0) return i;
  // bookkeeping events belong to no beat: use the first beat at or after them
  const j = beats.findIndex((b) => b.at >= seq);
  return j >= 0 ? j : beats.length - 1;
}

/** Reading time for autoplay: long enough to read the note. */
export function dwell(b: Beat): number {
  const chars = b.title.length + b.note.length + (b.quote?.length ?? 0) / 2;
  return Math.min(9000, Math.max(2600, 900 + chars * 45));
}
