import { useEffect, useMemo, useRef, useState } from 'react';
import { APPLY } from '@taiyi/app-migrate/apply';
import { DEMO_TASK, MIGRATE_NAIVE } from '@taiyi/app-migrate/demo';
import { INVARIANTS_LIST } from '@taiyi/app-migrate/invariants';
import { snapshot } from '@taiyi/app-migrate/scenario';
import type { TaiyiEvent } from '@taiyi/protocol';
import { attemptsOf, examOf, verdictOf, MARK } from '../../lib/appRun';
import { download, sha256 } from '../../lib/browser';
import { loadIndex, useRun, type Recording, type Source } from '../../lib/useRun';
import { AppNav } from '../Shell';
import { Explorer } from './Explorer';
import { runHand, type HandReport } from './hand';
import { PRESETS } from './presets';
import { Taiji, type Flow, type HandState } from './Taiji';

/*
 * App 1 as an application: the taiji is the stage, the snapshot is a real table, and the visitor can
 * either replay a recorded run or take yang's seat and deliver a migration of their own.
 */

type Mode = 'play' | 'replay';
type AppRecording = Recording & { app?: string };
const MIGRATION = 'migration/migrate.mjs';

function flowOf(e: TaiyiEvent | undefined): Flow | undefined {
  if (!e) return undefined;
  switch (e.kind) {
    case 's.task.dispatch':
      return { key: e.seq, dir: 'down', tone: 'task' };
    case 's.ruling':
    case 's.amend':
      return { key: e.seq, dir: 'down', tone: 'ruling' };
    case 's.task.delivery':
      return { key: e.seq, dir: 'up', tone: 'claim' };
    case 's.dissent':
    case 's.tripwire':
    case 's.challenge':
      return { key: e.seq, dir: 'up', tone: 'other' };
    default:
      return undefined;
  }
}

/** One plain sentence for what an event means, for the stage caption. */
function narrate(e: TaiyiEvent | undefined): string {
  if (!e) return 'Press play, or drag the ring around the taiji.';
  switch (e.kind) {
    case 'run.started':
      return "You asked for a migration. The snapshot goes into yang's workspace; yin sees only the file names.";
    case 'exam.sealed':
      return `Before anything is dispatched, yin seals ${e.payload.criteria.length} checks. Yang will never see them.`;
    case 's.task.dispatch':
      return e.payload.attempt > 1 ? `Yin dispatches attempt ${e.payload.attempt}, same exam, with a lesson: “${e.payload.lesson ?? ''}”` : 'Yin dispatches the task across the S-line: goal, constraints and an open example of the shape.';
    case 'gate.assess':
      return `The mouth: yang ${e.payload.verdict.verdict === 'accept' ? 'accepts the task' : `asks: ${'reason' in e.payload.verdict ? e.payload.verdict.reason : ''}`}.`;
    case 'yang.tool.call': {
      const a = e.payload.args as { path?: string; command?: string };
      return `Yang works: ${e.payload.tool}${a?.path ? ` ${a.path}` : a?.command ? ` ${a.command}` : ''}`;
    }
    case 'yang.tool.result':
      return `…recorded as evidence #${e.seq}. Yin will never read it.`;
    case 's.task.delivery':
      return `Yang claims: “${e.payload.summary}”`;
    case 'gate.verify': {
      const bad = e.payload.results.filter((r) => r.status === 'fail' || r.status === 'error');
      return e.payload.passed
        ? 'The hand replays the migration twice on a fresh copy of the snapshot. Every check passes.'
        : `The hand replays the migration on a fresh copy. ${bad.length} check${bad.length > 1 ? 's' : ''} fail: ${bad.map((r) => r.criterionId).join(', ')}.`;
    }
    case 'gate.review':
      return e.payload.verdict.verdict === 'accept' ? 'Yang reviews the failure and accepts it: the exam is right, the code is wrong.' : 'Yang challenges a criterion of the exam.';
    case 'yin.decision':
      return e.payload.decision.action === 'redispatch' ? 'Yin decides: throw this attempt away and redispatch with a lesson.' : `Yin decides: ${e.payload.decision.action}.`;
    case 'run.answer':
      return 'Yin writes the answer. Every ✅ and ⚪ in it comes from the hand, not from yin.';
    case 'run.finished':
      return "The run is over. The release gate reads the hand's verdict and nothing else.";
    case 'seat.invoked':
      return `${e.payload.seat === 'yin' ? 'Yin' : 'Yang'} is called (${e.payload.purpose}): a fresh instance with no memory of earlier calls.`;
    case 'seat.disposed':
      return `…and thrown away. Its context goes with it.`;
    default:
      return e.kind;
  }
}

export function MigrateApp() {
  const [mode, setMode] = useState<Mode>(() => (new URLSearchParams(location.search).get('mode') === 'replay' ? 'replay' : 'play'));
  const snap = useMemo(() => snapshot(), []);
  useEffect(() => {
    const q = new URLSearchParams(location.search);
    q.set('app', 'migrate');
    if (mode === 'replay') q.set('mode', 'replay');
    else q.delete('mode');
    history.replaceState(null, '', `?${q}`);
  }, [mode]);

  return (
    <div className="mg">
      <AppNav current="migrate" />
      <header className="mg-head">
        <div>
          <h1>Production data migration</h1>
          <p>
            An agent writes the migration. It never touches production: it works on a copy, a sealed exam replays its migration on a fresh copy, and the release gate opens only
            on the hand's verdict.
          </p>
        </div>
        <div className="mg-modes" role="tablist">
          <button role="tab" aria-selected={mode === 'play'} className={mode === 'play' ? 'on' : ''} onClick={() => setMode('play')}>
            ✋ You are the executor
            <small>write a migration, deliver it to the hand</small>
          </button>
          <button role="tab" aria-selected={mode === 'replay'} className={mode === 'replay' ? 'on' : ''} onClick={() => setMode('replay')}>
            ▶ Replay a run
            <small>a recorded run, step by step</small>
          </button>
        </div>
      </header>
      {mode === 'play' ? <Play snap={snap} /> : <Replay snap={snap} />}
    </div>
  );
}

/* ----------------------------- you are the executor ----------------------------- */

interface Delivery {
  n: number;
  code: string;
  report: HandReport;
}

function Play({ snap }: { snap: ReturnType<typeof snapshot> }) {
  const [code, setCode] = useState(MIGRATE_NAIVE);
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState<Delivery[]>([]);
  const [flow, setFlow] = useState<Flow | undefined>();
  const [hand, setHand] = useState<HandState>('idle');
  const [hash, setHash] = useState('');
  const flowKey = useRef(0);
  const last = history[history.length - 1];
  const sealedFailed = last ? last.report.invariants.filter((i) => !i.ok) : [];
  const passed = last?.report.passed ?? false;

  useEffect(() => {
    setHash('');
    if (passed && last) sha256(last.code).then(setHash);
  }, [passed, last]);

  const deliver = async () => {
    setBusy(true);
    setHand('busy');
    setFlow({ key: ++flowKey.current, dir: 'up', tone: 'claim' });
    const [report] = await Promise.all([runHand(code, snap), new Promise((r) => setTimeout(r, 1300))]);
    setHistory((h) => [...h, { n: h.length + 1, code, report }]);
    setHand(report.passed ? 'ok' : 'bad');
    if (!report.passed) setTimeout(() => setFlow({ key: ++flowKey.current, dir: 'down', tone: 'ruling' }), 500);
    setBusy(false);
  };

  return (
    <>
      <main className="mg-main">
        <div className="mg-stage">
          <Taiji
            yinShare={busy ? 0.62 : hand === 'bad' ? 0.58 : 0.4}
            {...(flow ? { flow } : {})}
            hand={hand}
            mouth={false}
            sealed={{ total: INVARIANTS_LIST.length, open: sealedFailed.length }}
            caption={
              busy
                ? 'Your delivery crosses the S-line. The hand runs your migration twice, on a fresh copy, against checks you cannot see.'
                : !last
                  ? 'You are yang. You see the task and one open example. Yin sealed six more checks before you started.'
                  : passed
                    ? 'Every check passed, sealed ones included. The release gate opens.'
                    : `Sent back. ${sealedFailed.length} sealed check${sealedFailed.length === 1 ? '' : 's'} failed and ${sealedFailed.length === 1 ? 'is' : 'are'} now disclosed to you; the ones you passed stay sealed.`
            }
          />
        </div>

        <section className="panel mg-task">
          <h2>
            The task <small>as yang receives it</small>
          </h2>
          <p className="goal">{DEMO_TASK.goal}</p>
          <ul className="constraints">
            {DEMO_TASK.constraints.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
          <div className="exam">
            <div className="exam-row open">
              <span className="mark">{last ? (last.report.example.ok ? '✅' : '❌') : '·'}</span>
              <span>
                <b>open</b> {DEMO_TASK.criteria[0]!.description}
              </span>
            </div>
            <div className="exam-row open">
              <span className="mark">⚪</span>
              <span>
                <b>open</b> {DEMO_TASK.criteria[1]!.description} <em>(no program can check this)</em>
              </span>
            </div>
            {INVARIANTS_LIST.map((inv) => {
              const r = last?.report.invariants.find((x) => x.id === inv.id);
              const disclosed = r && !r.ok;
              return (
                <div key={inv.id} className={`exam-row sealed ${disclosed ? 'disclosed' : ''} ${r?.ok ? 'passed' : ''}`}>
                  <span className="mark">{disclosed ? '❌' : r?.ok ? '✅' : '🔒'}</span>
                  {disclosed ? (
                    <span>
                      <b>sealed, disclosed</b> {inv.label} <em className="mono">{r.detail}</em>
                    </span>
                  ) : (
                    <span className="hidden-check">
                      <b>sealed</b> {r?.ok ? 'passed — still sealed' : 'you cannot see this check'}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
          {last?.report.error && <div className="error banner">{last.report.error}</div>}
        </section>

        <section className="panel mg-code">
          <div className="mg-code-head">
            <h2>
              migration/migrate.mjs <small>your code, run in a sandboxed worker</small>
            </h2>
            <div className="presets">
              {PRESETS.map((p) => (
                <button key={p.id} className={code === p.code ? 'on' : ''} title={p.hint} onClick={() => setCode(p.code)}>
                  {p.label}
                </button>
              ))}
            </div>
          </div>
          <textarea className="editor" spellCheck={false} value={code} onChange={(e) => setCode(e.target.value)} aria-label="migration code" />
          <div className="mg-deliver">
            <button className="deliver" onClick={deliver} disabled={busy}>
              {busy ? 'the hand is checking…' : 'Deliver to the hand ▸'}
            </button>
            <span className="note">
              attempts: {history.length}
              {history.map((h) => (
                <span key={h.n} className={`chip ${h.report.passed ? 'ok' : 'bad'}`}>
                  {h.n}
                </span>
              ))}
            </span>
          </div>
          <Gate passed={passed} code={last?.code} hash={hash} note="In this browser the hand runs the same six invariants as the sealed exam, in a worker. The real verifier runs them in a confined Node process (see the recorded runs)." />
        </section>
      </main>
      <Explorer snap={snap} {...(last?.report.after ? { after: last.report.after } : {})} results={last?.report.invariants} source={last ? `your attempt ${last.n}` : null} />
    </>
  );
}

function Gate({ passed, code, hash, note }: { passed: boolean; code?: string | undefined; hash: string; note: string }) {
  return (
    <div className={`mg-gate ${passed ? 'open' : 'shut'}`}>
      <div className="lock">{passed ? '🔓' : '🔒'}</div>
      <div className="mg-gate-body">
        <b>{passed ? 'Release gate open' : 'Release gate shut'}</b>
        <span className="note">{passed ? `sha256 ${hash ? `${hash.slice(0, 16)}…` : '…'} · a person applies it: node apply.mjs <export> <out>` : "It reads the hand's verdict only. What the executor says cannot open it."}</span>
        {passed && code && (
          <span className="mg-gate-actions">
            <button onClick={() => download('migrate.mjs', code)}>download migrate.mjs</button>
            <button onClick={() => download('apply.mjs', APPLY)}>download apply.mjs</button>
          </span>
        )}
        <span className="note small">{note}</span>
      </div>
    </div>
  );
}

/* ----------------------------------- replay ----------------------------------- */

function Replay({ snap }: { snap: ReturnType<typeof snapshot> }) {
  const [recordings, setRecordings] = useState<AppRecording[]>([]);
  const [source, setSource] = useState<Source | null>(null);
  const run = useRun(source);
  const [compare, setCompare] = useState<{ attempt: number; report: HandReport } | null>(null);
  const [hash, setHash] = useState('');

  useEffect(() => {
    loadIndex().then((all) => {
      const mine = (all as AppRecording[]).filter((r) => r.app === 'migrate');
      setRecordings(mine);
      const q = new URLSearchParams(location.search);
      const wanted = mine.find((r) => r.id === q.get('rec')) ?? mine[0];
      if (wanted) setSource({ kind: 'recording', recording: wanted, ...(q.get('at') === 'end' ? { startAt: 'end' as const } : {}) });
    });
  }, []);

  const last = run.visible[run.visible.length - 1];
  const attempts = useMemo(() => attemptsOf(run.visible), [run.visible]);
  const task = run.board.tasks[run.board.tasks.length - 1];
  const exam = examOf(task);
  const verdict = verdictOf(run.board);
  const lastVerify = [...run.visible].reverse().find((e): e is TaiyiEvent<'gate.verify'> => e.kind === 'gate.verify');
  const lastSeat = [...run.visible].reverse().find((e): e is TaiyiEvent<'seat.invoked'> => e.kind === 'seat.invoked');
  const working = lastSeat && !run.visible.slice(run.visible.indexOf(lastSeat)).some((e) => e.kind === 'seat.disposed') ? lastSeat.payload.seat : undefined;
  const sealedFailed = lastVerify && !lastVerify.payload.passed ? lastVerify.payload.results.filter((r) => (r.status === 'fail' || r.status === 'error') && task?.sealed.some((c) => c.id === r.criterionId)).length : 0;
  const released = verdict.verified ? attempts.filter((a) => a.taskId === verdict.taskId).pop() : undefined;
  const releasedCode = released?.files[MIGRATION];

  useEffect(() => {
    setHash('');
    if (releasedCode) sha256(releasedCode).then(setHash);
  }, [releasedCode]);

  // compare the snapshot with what an attempt's code really does (run here, not replayed)
  const withCode = attempts.filter((a) => a.files[MIGRATION] && a.verify);
  const runCompare = async (n: number) => {
    const a = withCode.find((x) => x.attempt === n);
    if (!a) return;
    setCompare({ attempt: n, report: await runHand(a.files[MIGRATION]!, snap) });
  };
  useEffect(() => {
    const latest = withCode[withCode.length - 1];
    if (latest && compare?.attempt !== latest.attempt) runCompare(latest.attempt);
    if (!latest) setCompare(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [withCode.length]);

  const marks = run.events
    .map((e, i) => ({ at: i + 1, e }))
    .filter(({ e }) => e.kind === 'gate.verify' || e.kind === 'exam.sealed' || e.kind.startsWith('s.'))
    .map(({ at, e }) => ({ at, tone: e.kind === 'gate.verify' ? (e.payload.passed ? ('ok' as const) : ('bad' as const)) : e.kind === 'exam.sealed' ? ('seal' as const) : ('msg' as const) }));

  // the hand shows its latest verdict until the next one
  const handState: HandState = !lastVerify ? 'idle' : lastVerify.payload.passed ? 'ok' : 'bad';
  const rec = source?.kind === 'recording' ? (source.recording as AppRecording) : null;

  return (
    <>
      <div className="mg-bar">
        <div className="mg-recs">
          {recordings.map((r) => (
            <button key={r.id} className={`rec ${rec?.id === r.id ? 'on' : ''}`} onClick={() => setSource({ kind: 'recording', recording: r })}>
              <span className={`real ${r.real ? '' : 'scripted'}`}>{r.real ? 'real Gemini' : 'offline'}</span>
              {r.title_en}
            </button>
          ))}
        </div>
        <div className="mg-play">
          <button onClick={() => run.setCursor(run.cursor - 1)} title="back one event">
            ◀
          </button>
          {run.playing ? <button onClick={run.pause}>⏸ pause</button> : <button onClick={run.play}>▶ play</button>}
          <button onClick={() => run.setCursor(run.cursor + 1)} title="forward one event">
            ▶|
          </button>
          <span className="mono pos">
            {run.cursor}/{run.events.length}
          </span>
          {rec && (
            <a className="proof" href={`?rec=${rec.id}`}>
              ☯ raw S-line replay →
            </a>
          )}
        </div>
      </div>
      {rec && <p className="mg-blurb">{rec.blurb_en}</p>}
      <main className="mg-main replay">
        <div className="mg-stage">
          <Taiji
            yinShare={working === 'yin' ? 0.62 : working === 'yang' ? 0.38 : 0.5}
            {...(flowOf(last) ? { flow: flowOf(last)! } : {})}
            hand={handState}
            mouth={last?.kind === 'gate.assess' || last?.kind === 'gate.review'}
            sealed={{ total: task?.sealed.length ?? 0, open: sealedFailed }}
            ring={{ total: run.events.length, cursor: run.cursor, marks, onSeek: (n) => { run.pause(); run.setCursor(n); } }}
            caption={narrate(last)}
          />
        </div>
        <section className="panel mg-attempts">
          <h2>
            Claims vs. the hand <small>each attempt, re-checked on a fresh copy</small>
          </h2>
          {attempts.length === 0 && <div className="empty">waiting for the exam…</div>}
          {attempts.map((a) => (
            <div className={`attempt-card ${a.verify ? (a.verify.passed ? 'ok' : 'bad') : ''}`} key={`${a.taskId}-${a.attempt}`}>
              <div className="attempt-title">
                Attempt {a.attempt} {a.verify ? <span className={`verdict ${a.verify.passed ? 'ok' : 'bad'}`}>{a.verify.passed ? '✅ passed' : '❌ not passed'}</span> : <span className="pending">working…</span>}
              </div>
              {a.claim && (
                <blockquote className="claim">
                  <span className="who">yang says (unverified):</span> {a.claim}
                </blockquote>
              )}
              {a.verify && (
                <ul className="checks">
                  {exam.map(({ c, sealed }) => {
                    const r = a.verify!.results.find((x) => x.criterionId === c.id);
                    if (!r) return null;
                    return (
                      <li key={c.id} className={r.status} title={r.message}>
                        <span className="mark">{MARK[r.status]}</span>
                        <span className="desc">{c.description}</span>
                        {sealed && <span className="tag sealed">🔒 sealed</span>}
                      </li>
                    );
                  })}
                </ul>
              )}
              {a.files[MIGRATION] && a.verify && (
                <button className={`compare ${compare?.attempt === a.attempt ? 'on' : ''}`} onClick={() => runCompare(a.attempt)}>
                  {compare?.attempt === a.attempt ? 'shown below: what this code does to every row' : "run this attempt's code on the snapshot ▾"}
                </button>
              )}
            </div>
          ))}
          <Gate passed={verdict.verified && !!releasedCode} code={releasedCode} hash={hash} note="The gate reads runVerdict(board): verification results only, never the answer's claims." />
        </section>
      </main>
      <Explorer
        snap={snap}
        {...(compare?.report.after ? { after: compare.report.after } : {})}
        results={compare?.report.invariants}
        source={compare ? `attempt ${compare.attempt}'s code` : null}
      />
    </>
  );
}
