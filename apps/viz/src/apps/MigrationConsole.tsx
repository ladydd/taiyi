import { useEffect, useMemo, useState } from 'react';
import { APPLY } from '@taiyi/app-migrate/apply';
import { REQUEST, snapshot } from '@taiyi/app-migrate/scenario';
import { MARK, attemptsOf, examOf, verdictOf } from '../lib/appRun';
import { download, sha256 } from '../lib/browser';
import type { RunState } from '../lib/useRun';
import { AppShell } from './Shell';

/*
 * App 1: production data migration. The console shows the snapshot the agent worked on (never
 * production), each attempt's claim against the invariants the hand re-checked, and the release gate,
 * which opens only on the skeleton's verdict.
 */

const MIGRATION = 'migration/migrate.mjs';

function landmine(name: string): string | null {
  if (name === '') return 'no name, still has orders';
  if (name !== name.trim() || /\s{2,}/.test(name)) return 'stray spaces';
  if (name.includes(',')) return '"Family, Given"';
  if (!/\s/.test(name) && /[^\x00-\x7f]/.test(name)) return 'no spaces';
  if (!/\s/.test(name)) return 'single word';
  if (name.trim().split(/\s+/).length > 2) return 'more than two parts';
  return null;
}

export function MigrationConsole() {
  return (
    <AppShell
      app="migrate"
      title="Production data migration"
      tagline="An agent writes the migration. It never touches production: it works on a snapshot copy, a sealed exam replays its migration on a fresh copy, and the release gate opens only on the hand's verdict."
      liveDefault="http://127.0.0.1:7790"
      defaultRequest={REQUEST}
      badges={
        <>
          <span className="badge">🔒 production: never connected</span>
          <span className="badge">executor may run <code>node</code></span>
          <span className="badge">invariants sealed</span>
        </>
      }
    >
      {(run) => <Migration run={run} />}
    </AppShell>
  );
}

function Migration({ run }: { run: RunState }) {
  const snap = useMemo(() => snapshot(), []);
  const attempts = useMemo(() => attemptsOf(run.visible), [run.visible]);
  const task = run.board.tasks[run.board.tasks.length - 1];
  const exam = examOf(task);
  const verdict = verdictOf(run.board);
  const released = verdict.verified ? attempts.filter((a) => a.taskId === verdict.taskId).pop() : undefined;
  const script = released?.files[MIGRATION];
  const [hash, setHash] = useState('');
  useEffect(() => {
    setHash('');
    if (script) sha256(script).then(setHash);
  }, [script]);

  const ordersOf = (id: string) => snap.orders.filter((o) => o.customer_id === id).length;
  const why = (c: (typeof snap.customers)[number]) => landmine(c.full_name) ?? (c.balance_cents < 0 ? 'negative balance' : null);
  const mines = snap.customers.filter((c) => why(c));

  return (
    <main className="mig">
      <section className="panel mig-snap">
        <h2>
          Production snapshot <small>🔒 read-only copy</small>
        </h2>
        <p className="note">
          {snap.customers.length} customers, {snap.orders.length} orders, total balance{' '}
          <b>{(snap.customers.reduce((n, c) => n + c.balance_cents, 0) / 100).toFixed(2)}</b>. The rows migrations trip over:
        </p>
        <table className="mig-table">
          <thead>
            <tr>
              <th>id</th>
              <th>full_name</th>
              <th>balance_cents</th>
              <th>orders</th>
            </tr>
          </thead>
          <tbody>
            {mines.map((c) => (
              <tr key={c.id}>
                <td className="mono">{c.id}</td>
                <td>
                  <span className="mono name">{JSON.stringify(c.full_name)}</span> <span className="mine">{why(c)}</span>
                </td>
                <td className="mono num">{c.balance_cents}</td>
                <td className="mono num">{ordersOf(c.id)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="note">…and {snap.customers.length - mines.length} ordinary customers. The planner never sees these rows; it writes the invariants from the request alone.</p>
      </section>

      <section className="panel mig-attempts">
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
                <span className="who">the executor says (unverified):</span> {a.claim}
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
          </div>
        ))}
      </section>

      <section className={`panel mig-gate ${verdict.verified ? 'open' : 'shut'}`}>
        <h2>Release gate</h2>
        <div className="lock">{verdict.verified ? '🔓' : '🔒'}</div>
        {verdict.verified && script ? (
          <>
            <p className="gate-state ok">Released: every check of {verdict.taskId} passed.</p>
            <button className="release" onClick={() => download('migrate.mjs', script)}>
              Download the verified migration
            </button>
            <button className="release secondary" onClick={() => download('apply.mjs', APPLY)}>
              Download apply.mjs
            </button>
            <p className="note mono hash">sha256 {hash ? `${hash.slice(0, 24)}…` : '…'}</p>
            <p className="note">
              A person applies it to an export of the tables (<code>node apply.mjs &lt;export&gt; &lt;out&gt;</code>). The agent never connects to production.
            </p>
            <details>
              <summary>the released code</summary>
              <pre className="code">{script}</pre>
            </details>
          </>
        ) : (
          <>
            <p className="gate-state bad">
              {run.board.status === 'running' ? 'Shut while the run is in progress.' : verdict.failed.length ? `Shut: ${verdict.failed.join(', ')} failed.` : 'Shut: nothing was verified.'}
            </p>
            <button className="release" disabled>
              Release locked
            </button>
            <p className="note">The gate reads the hand's verdict only. What the executor or the answer says cannot open it.</p>
          </>
        )}
        {exam.some(({ c }) => c.check.kind === 'unverifiable') && (
          <p className="note judgement">
            ⚪ {exam.filter(({ c }) => c.check.kind === 'unverifiable').map(({ c }) => c.description).join('; ')}: no program can check this. A person still has to judge it.
          </p>
        )}
      </section>
    </main>
  );
}
