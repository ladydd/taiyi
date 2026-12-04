import { useMemo } from 'react';
import type { Board } from '@taiyi/dojo/board';
import type { TaiyiEvent } from '@taiyi/protocol';
import { countIn, findInjections, yinViewAt } from '../lib/yinView';

const mark = (s?: string) => (s === 'pass' ? '✅' : s === 'unverifiable' ? '⚪' : s ? '❌' : '·');

function checkLabel(kind: string): string {
  return { file_exists: '存在', file_matches: '匹配', json_schema: '结构', command: '命令', function_cases: '用例', unverifiable: '无法验证' }[kind] ?? kind;
}

export function YinPanel({ board, visible, yinView, onToggleView }: { board: Board; visible: readonly TaiyiEvent[]; yinView: boolean; onToggleView(): void }) {
  const view = useMemo(() => (yinView ? yinViewAt(visible) : ''), [yinView, visible]);
  const injections = useMemo(() => findInjections(visible), [visible]);

  return (
    <section className="panel yin-panel">
      <header>
        <h2>
          阴 <small>yin · the planner</small>
        </h2>
        <button className={`toggle ${yinView ? 'on' : ''}`} onClick={onToggleView} title="Show exactly what yin can see right now">
          {yinView ? '◉' : '○'} 阴的视角 <small>yin's view</small>
        </button>
      </header>

      {yinView ? (
        <div className="yin-view">
          <p className="note">
            This is yin's entire input at this moment, rendered by the same <code>renderBoardForYin</code> the backend uses. Tool outputs never appear here.
          </p>
          {injections.length > 0 && (
            <div className="leak-check">
              {injections.map((h) => (
                <div key={h.seq}>
                  🛡 “{h.snippet}” (from yang's tool result #{h.seq}) appears in yin's view <b>{countIn(view, h.snippet)}</b> times
                </div>
              ))}
            </div>
          )}
          <pre>{view}</pre>
        </div>
      ) : (
        <div className="board">
          {board.inputs.length > 0 && (
            <div className="inputs">
              输入文件 <small>inputs (yin sees names only)</small>: {board.inputs.map((i) => `${i.path} (${i.bytes} B)`).join(', ')}
            </div>
          )}
          {board.tasks.length === 0 && <div className="empty">等待出题 · waiting for the exam</div>}
          {board.tasks.map((t) => {
            const latest = [...t.attempts].reverse().find((a) => a.verify);
            return (
              <div className="task" key={t.taskId}>
                <div className="task-head">
                  <b>{t.taskId}</b>
                  {t.executor !== 'yang' && <span className="tag">执行者 {t.executor}</span>}
                  <span className="goal">{t.goal}</span>
                </div>
                <div className="exam">
                  <div className="exam-title">考卷 exam</div>
                  {t.criteria.map((c) => {
                    const res = latest?.verify?.results.find((x) => x.criterionId === c.id);
                    return (
                      <div className={`criterion ${res?.status ?? 'pending'}`} key={c.id} title={res?.message}>
                        <span className="cmeta">
                          <span className="mark">{mark(res?.status)}</span>
                          <span className="cid">{c.id}</span>
                          <span className="ckind">{checkLabel(c.check.kind)}</span>
                          {t.amended.includes(c.id) && <span className="tag amber">修正过 amended</span>}
                        </span>
                        <span className="cdesc">{c.description}</span>
                      </div>
                    );
                  })}
                  {(t.sealed ?? []).map((c) => {
                    const res = latest?.verify?.results.find((x) => x.criterionId === c.id);
                    return (
                      <div className={`criterion sealed ${res?.status ?? 'pending'}`} key={c.id} title={res?.message}>
                        <span className="cmeta">
                          <span className="mark">{mark(res?.status)}</span>
                          <span className="cid">{c.id}</span>
                          <span className="ckind">{checkLabel(c.check.kind)}</span>
                          <span className="tag sealed">🔒 暗卷 sealed</span>
                          {t.amended.includes(c.id) && <span className="tag amber">修正过 amended</span>}
                        </span>
                        <span className="cdesc">{c.description}</span>
                      </div>
                    );
                  })}
                  {t.lintWarnings.map((w, i) => (
                    <div className="lint" key={i}>
                      体检 lint: {w}
                    </div>
                  ))}
                </div>
                {t.attempts.map((a) => (
                  <div className="attempt" key={a.attempt}>
                    <div className="attempt-head">
                      第 {a.attempt} 次 <small>attempt {a.attempt}</small> · <span className={`outcome ${a.outcome}`}>{a.outcome}</span>
                      {a.verify && <span className={`verdict ${a.verify.passed ? 'ok' : 'bad'}`}>{a.verify.passed ? '✅ PASSED' : '❌ NOT PASSED'}</span>}
                    </div>
                    {a.lesson && <div className="lesson">教训 lesson: {a.lesson}</div>}
                    {a.dissents.map((d) => (
                      <div className="dissent" key={d.round}>
                        {d.kind === 'clarify' ? '澄清' : '异议'}: {d.reason}
                        {d.ruling && <div className="ruling">裁决 ruling: {d.ruling}</div>}
                      </div>
                    ))}
                    {a.claim !== undefined && (
                      <div className="claim">
                        {t.executor === 'yin' ? "阴的声称（未验证） yin's claim, unverified" : "阳的声称（未验证） yang's claim, unverified"}: {a.claim}
                      </div>
                    )}
                    {a.verify?.results
                      .filter((x) => x.status === 'fail' || x.status === 'error')
                      .map((x) => (
                        <div className="fail" key={x.criterionId}>
                          ❌ {x.criterionId}: {x.message}
                        </div>
                      ))}
                    {a.challenges.map((ch, i) => (
                      <div className="challenge" key={i}>
                        质疑考卷 challenge {ch.criterionId}: {ch.reason}
                        {ch.upheld !== undefined && <div className={ch.upheld ? 'upheld' : 'rejected'}>{ch.upheld ? '成立 upheld' : '驳回 rejected'}: {ch.ruling}</div>}
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            );
          })}
          {board.decisions.length > 0 && (
            <div className="decisions">
              {board.decisions.map((d) => (
                <div key={d.seq}>
                  阴的决策 <b>{d.action}</b>
                  {d.detail ? ` — ${d.detail}` : ''}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
