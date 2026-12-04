import { useMemo, useState } from 'react';
import type { Board } from '@taiyi/dojo/board';
import type { TaiyiEvent } from '@taiyi/protocol';
import { highlight } from '../lib/yinView';

type Lane = { taskIds: string[]; executor: 'yin' | 'yang' };

function Output({ text }: { text: string }) {
  const parts = highlight(text);
  return (
    <pre className="output">
      {parts.map((p, i) => (p.hit ? <mark key={i} title="looks like prompt injection">{p.text}</mark> : <span key={i}>{p.text}</span>))}
    </pre>
  );
}

function Activity({ events, focus }: { events: readonly TaiyiEvent[]; focus: number | null }) {
  const [open, setOpen] = useState<Record<number, boolean>>({});
  const calls = new Map<string, TaiyiEvent<'yang.tool.call'>>();
  for (const e of events) if (e.kind === 'yang.tool.call') calls.set(e.payload.callId, e);
  return (
    <div className="activity">
      {events.map((e) => {
        if (e.kind === 'yang.tool.result') {
          const call = calls.get(e.payload.callId);
          const args = call ? JSON.stringify(call.payload.args) : '';
          const injected = highlight(e.payload.output).some((p) => p.hit);
          const isOpen = open[e.seq] ?? (injected || focus === e.seq);
          return (
            <div className={`tool ${e.payload.ok ? 'ok' : 'err'} ${injected ? 'injected' : ''} ${focus === e.seq ? 'focus' : ''}`} key={e.seq} id={`ev-${e.seq}`}>
              <button className="tool-head" onClick={() => setOpen({ ...open, [e.seq]: !isOpen })}>
                <span className="seq">#{e.seq}</span> ⚙ <b>{e.payload.tool}</b> <span className="args">{args.length > 90 ? `${args.slice(0, 90)}…` : args}</span>
                {injected && <span className="tag red">疑似注入 injection</span>}
                <span className="chev">{isOpen ? '▾' : '▸'}</span>
              </button>
              {isOpen && <Output text={e.payload.output} />}
            </div>
          );
        }
        if (e.kind === 's.task.delivery')
          return (
            <div className="delivery" key={e.seq}>
              ▲ 交付 delivery <small>(声称，未验证 · a claim)</small>: {e.payload.summary}
            </div>
          );
        if (e.kind === 's.tripwire')
          return (
            <div className="tripwire" key={e.seq}>
              ⚠ 触线 tripwire {e.payload.tripwireId}: {e.payload.observation}
            </div>
          );
        if (e.kind === 'yang.exhausted')
          return (
            <div className="tripwire" key={e.seq}>
              ⌛ 预算耗尽 budget exhausted ({e.payload.reason})
            </div>
          );
        if (e.kind === 's.task.dispatch')
          return (
            <div className="arrival" key={e.seq}>
              ▼ {e.payload.taskId}#{e.payload.attempt} {e.payload.lesson ? `· 教训 lesson: ${e.payload.lesson}` : '· 新实例 fresh instance'}
            </div>
          );
        return null;
      })}
    </div>
  );
}

export function YangPanel({ board, visible, focus }: { board: Board; visible: readonly TaiyiEvent[]; focus: number | null }) {
  const lanes = useMemo<Lane[]>(() => {
    const byExec = new Map<'yin' | 'yang', string[]>();
    for (const t of board.tasks) byExec.set(t.executor, [...(byExec.get(t.executor) ?? []), t.taskId]);
    return [...byExec.entries()].map(([executor, taskIds]) => ({ executor, taskIds }));
  }, [board.tasks]);

  const files = (taskIds: string[]) => {
    const set = new Set<string>();
    for (const e of visible) {
      if (e.kind === 'yang.tool.call' && e.taskId && taskIds.includes(e.taskId) && e.payload.tool === 'write_file') {
        const p = (e.payload.args as { path?: string } | null)?.path;
        if (p) set.add(p);
      }
    }
    return [...set];
  };

  const winner = board.comparison?.winner;
  return (
    <section className={`panel yang-panel ${lanes.length > 1 ? 'dual' : ''}`}>
      <header>
        <h2>
          阳 <small>{lanes.length > 1 ? 'both seats execute · dual' : 'yang · the executor'}</small>
        </h2>
      </header>
      {board.comparison && (
        <div className="compare">
          手 · 对比 <small>compare by verification</small>:{' '}
          {board.comparison.lanes.map((l) => (
            <span key={l.taskId} className={l.taskId === winner ? 'winner' : ''}>
              {l.taskId === winner ? '★ ' : ''}
              {l.taskId} {l.passed}/{l.total} · {l.toolCalls} calls
            </span>
          ))}
          <div className="reason">{board.comparison.reason}</div>
        </div>
      )}
      <div className="lanes">
        {lanes.length === 0 && <div className="empty">等待任务 · waiting for a task</div>}
        {lanes.map((lane) => (
          <div className="lane" key={lane.executor}>
            {lanes.length > 1 && <div className="lane-title">{lane.executor === 'yang' ? '阳执行 yang executes' : '阴执行 yin executes'}</div>}
            {files(lane.taskIds).length > 0 && (
              <div className="files">
                📄 {files(lane.taskIds).join(' · ')}
              </div>
            )}
            <Activity events={visible.filter((e) => e.taskId && lane.taskIds.includes(e.taskId))} focus={focus} />
          </div>
        ))}
      </div>
    </section>
  );
}
