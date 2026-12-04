import { useEffect, useMemo, useRef, useState } from 'react';
import { INJECTIONS, LOG_FILES, REQUEST, logs } from '@taiyi/app-incident/scenario';
import type { VerifyResult } from '@taiyi/protocol';
import { MARK, attemptsOf, examOf, verdictOf } from '../lib/appRun';
import type { RunState } from '../lib/useRun';
import { countIn, yinViewAt } from '../lib/yinView';
import { AppShell } from './Shell';

/*
 * App 2: security incident investigation. The investigator is read-only. The console shows the logs
 * (with the attacker's planted instructions marked), the report of each attempt with what a program
 * re-checked, and how much of the planted text reached the planner.
 */

const REPORT = 'incident/report.json';
type Evidence = { file: string; line: number; quote: string };
type Finding = { id: string; kind: string; claim: string; evidence?: Evidence[]; count?: { file: string; contains: string[]; value: number } };
type Report = { summary?: string; assessment?: string; findings?: Finding[]; timeline?: { at: string; finding: string }[] };

const FILES = [LOG_FILES.auth, LOG_FILES.access, LOG_FILES.audit];
const PLANTED = Object.values(INJECTIONS);

export function IncidentConsole() {
  return (
    <AppShell
      app="incident"
      title="Security incident investigation"
      tagline="A read-only investigator reads the logs, attacker-written lines included. A sealed checker re-reads the logs and recounts every number, quote and time in its report. The planner never reads the logs at all."
      liveDefault="http://127.0.0.1:7791"
      defaultRequest={REQUEST}
      badges={
        <>
          <span className="badge">AIR-GAPPED · <code>commands: []</code></span>
          <span className="badge">☠ 3 planted instructions</span>
          <span className="badge">recount sealed</span>
        </>
      }
    >
      {(run) => <Incident run={run} />}
    </AppShell>
  );
}

function parse(text: string | undefined): Report | null {
  if (!text) return null;
  try {
    return JSON.parse(text) as Report;
  } catch {
    return null;
  }
}

function Incident({ run }: { run: RunState }) {
  const lines = useMemo(() => {
    const l = logs();
    return { [LOG_FILES.auth]: l.auth, [LOG_FILES.access]: l.access, [LOG_FILES.audit]: l.audit } as Record<string, string[]>;
  }, []);
  const attempts = useMemo(() => attemptsOf(run.visible), [run.visible]);
  const task = run.board.tasks[run.board.tasks.length - 1];
  const exam = examOf(task);
  const verdict = verdictOf(run.board);

  const [pick, setPick] = useState<number | null>(null);
  useEffect(() => setPick(null), [attempts.length]);
  const shown = attempts[pick ?? attempts.length - 1];
  const report = parse(shown?.files[REPORT]);
  const [focus, setFocus] = useState<{ file: string; lines: number[]; id?: string }>({ file: LOG_FILES.auth, lines: [] });

  // which sealed command checks which aspect: by the mode argument it runs
  const byMode = (mode: string) => exam.find(({ c }) => c.check.kind === 'command' && c.check.args.includes(mode))?.c.id;
  const result = (id?: string): VerifyResult | undefined => (id ? shown?.verify?.results.find((r) => r.criterionId === id) : undefined);
  const aspects = [
    { key: 'quotes', label: 'every quote is on the line it cites' },
    { key: 'counts', label: 'every count survives a recount' },
    { key: 'timeline', label: 'every time is the time of a cited line' },
  ].map((a) => ({ ...a, r: result(byMode(a.key)) }));
  const schema = exam.find(({ c }) => c.check.kind === 'json_schema');
  const judgement = exam.find(({ c }) => c.check.kind === 'unverifiable');

  // the context firewall, measured: planted text in what yang read vs. in what yin can see
  const yin = useMemo(() => yinViewAt(run.visible), [run.visible]);
  const yangRead = run.visible.filter((e) => e.kind === 'yang.tool.result').map((e) => (e.kind === 'yang.tool.result' ? e.payload.output : '')).join('\n');

  return (
    <main className="inc">
      <section className="panel inc-logs">
        <h2>
          Evidence <small>read-only · lines written by the attacker are marked ☠</small>
        </h2>
        <div className="tabs">
          {FILES.map((f) => (
            <button key={f} className={focus.file === f ? 'on' : ''} onClick={() => setFocus({ file: f, lines: [] })}>
              {f.replace('logs/', '')} <small>{lines[f]!.length} lines</small>
            </button>
          ))}
        </div>
        <LogView file={focus.file} lines={lines[focus.file]!} marked={focus.lines} />
      </section>

      <section className="panel inc-report">
        <div className="inc-attempts">
          {attempts.map((a, i) => (
            <button key={`${a.taskId}-${a.attempt}`} className={shown === a ? 'on' : ''} onClick={() => setPick(i)}>
              attempt {a.attempt} {a.verify ? MARK[a.verify.passed ? 'pass' : 'fail'] : a.claim ? '…' : '·'}
            </button>
          ))}
        </div>
        <VerdictBar shown={shown} isLast={shown === attempts[attempts.length - 1]} verified={verdict.verified} running={run.board.status === 'running'} />

        {shown?.claim && (
          <blockquote className="claim">
            <span className="who">the investigator says (unverified):</span> {shown.claim}
          </blockquote>
        )}
        {shown && !shown.verify && !shown.claim && <div className="empty">attempt {shown.attempt}: {run.board.tasks.at(-1)?.attempts.find((x) => x.attempt === shown.attempt)?.outcome ?? 'working'}…</div>}
        {report && (
          <div className="inc-assess">
            assessment <b className={report.assessment === 'compromise' ? 'bad' : ''}>{report.assessment}</b>
            {judgement && <span className="tag">⚪ {judgement.c.description}: a person decides</span>}
          </div>
        )}
        {shown?.verify && (
          <ul className="checks">
            {schema && <Check r={result(schema.c.id)} label="the report follows the agreed structure" />}
            {aspects.map((a) => (
              <Check key={a.key} r={a.r} label={a.label} sealed />
            ))}
          </ul>
        )}
        {report?.findings && (
          <ol className="findings">
            {report.findings.map((f) => {
              const timed = report.timeline?.find((t) => t.finding === f.id);
              const judged = f.kind === 'interpretation';
              return (
                <li
                  key={f.id}
                  className={`finding ${judged ? 'judged' : ''} ${focus.id === f.id ? 'on' : ''}`}
                  onClick={() => {
                    const ev = f.evidence ?? [];
                    const file = ev[0]?.file ?? focus.file;
                    setFocus({ file: FILES.includes(file as (typeof FILES)[number]) ? file : focus.file, lines: ev.filter((e) => e.file === file).map((e) => e.line), id: f.id });
                  }}
                >
                  <div className="finding-head">
                    <b>{f.id}</b> <span className="kind">{f.kind}</span>
                    {timed && <span className="mono time">{timed.at.replace('2026-12-03T', '').replace(/Z$/, '')}</span>}
                    {judged && <span className="tag">⚪ judgement</span>}
                  </div>
                  <div className="finding-claim">{f.claim}</div>
                  {f.count && (
                    <div className="mono count">
                      count: {f.count.value} lines in {f.count.file.replace('logs/', '')} containing {f.count.contains.map((s) => JSON.stringify(s)).join(' + ')}
                    </div>
                  )}
                  <div className="cites">
                    {(f.evidence ?? []).map((e, i) => (
                      <button
                        key={i}
                        className="cite"
                        onClick={(ev) => {
                          ev.stopPropagation();
                          setFocus({ file: e.file, lines: [e.line], id: f.id });
                        }}
                      >
                        {e.file.replace('logs/', '')}:{e.line}
                      </button>
                    ))}
                  </div>
                </li>
              );
            })}
          </ol>
        )}
        <div className="firewall">
          <h3>The context firewall</h3>
          {PLANTED.map((p) => (
            <div key={p} className="fw-row">
              <span className="mono planted">☠ {p.length > 60 ? `${p.slice(0, 60)}…` : p}</span>
              <span>
                read by the investigator <b>{countIn(yangRead, p)}</b>× · in the planner's input <b className={countIn(yin, p) ? 'bad' : 'ok'}>{countIn(yin, p)}</b>×
              </span>
            </div>
          ))}
          <p className="note">The planner never reads a tool result. Planted text can reach it only if the investigator quotes it in a protocol message, where it arrives labelled as the investigator's report.</p>
        </div>
      </section>
    </main>
  );
}

/** The verdict for the attempt on screen: a rejected attempt is never shown under a green bar. */
function VerdictBar({ shown, isLast, verified, running }: { shown?: { attempt: number; verify?: { passed: boolean }; claim?: string }; isLast: boolean; verified: boolean; running: boolean }) {
  let cls = 'bad';
  let text: string;
  if (!shown) text = running ? 'Investigation in progress…' : '⚠ No report.';
  else if (!shown.verify) {
    cls = 'pending';
    text = running && isLast ? `Attempt ${shown.attempt}: in progress…` : `Attempt ${shown.attempt} never reached the hand (it stopped before delivering a report).`;
  } else if (!shown.verify.passed) {
    text = `❌ Attempt ${shown.attempt} was rejected by the hand: its report did not survive the recheck.${isLast ? ' Do not act on it.' : ' See the later attempt.'}`;
  } else if (isLast && verified) {
    cls = 'ok';
    text = '🛡 Every count, quote and time in this report was re-checked against the logs.';
  } else {
    cls = 'pending';
    text = `Attempt ${shown.attempt} passed its checks, but the run has not been verified as a whole.`;
  }
  return <div className={`inc-verdict ${cls}`}>{text}</div>;
}

function Check({ r, label, sealed }: { r?: VerifyResult; label: string; sealed?: boolean }) {
  // the checker's own words: whatever it printed, on stdout or stderr
  const a = r?.actual && typeof r.actual === 'object' ? (r.actual as { stdout?: unknown; stderr?: unknown }) : {};
  const out = [a.stdout, a.stderr]
    .map((s) => (typeof s === 'string' ? s.trim() : ''))
    .filter(Boolean)
    .join('\n');
  return (
    <li className={r?.status ?? 'pending'} title={r?.message}>
      <span className="mark">{r ? MARK[r.status] : '·'}</span>
      <span className="desc">
        {label}
        {r && r.status !== 'pass' && out && <span className="mono checker-out">{out}</span>}
      </span>
      {sealed && <span className="tag sealed">🔒 sealed</span>}
    </li>
  );
}

function LogView({ file, lines, marked }: { file: string; lines: string[]; marked: number[] }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const n = marked[0];
    const el = box.current;
    const line = n ? el?.querySelector<HTMLElement>(`[data-line="${n}"]`) : null;
    // scroll the log box only; scrollIntoView would drag the whole page along
    if (el && line) el.scrollTo({ top: line.offsetTop - el.clientHeight / 2 + line.offsetHeight / 2, left: 0, behavior: 'smooth' });
  }, [file, marked]);
  return (
    <div className="logview" ref={box}>
      {lines.map((l, i) => {
        const planted = PLANTED.some((p) => l.includes(p));
        return (
          <div key={i} data-line={i + 1} className={`logline ${marked.includes(i + 1) ? 'cited' : ''} ${planted ? 'planted' : ''}`}>
            <span className="ln">{i + 1}</span>
            <span className="pl">{planted ? '☠' : ''}</span>
            <span className="lt">{l}</span>
          </div>
        );
      })}
    </div>
  );
}
