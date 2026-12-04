import { useMemo, useState } from 'react';
import type { InvariantResult } from '@taiyi/app-migrate/invariants';
import type { Snapshot } from './hand';

/*
 * The snapshot, row by row, next to what a migration returned. "After" is never a recording: it is
 * the migration's code run in this browser on this snapshot.
 */

type Row = Record<string, unknown>;

/** Why a row is the kind migrations trip over. */
export function trouble(name: string, balance: number): string | null {
  if (name.trim() === '') return 'no name';
  if (name !== name.trim() || /\s{2,}/.test(name)) return 'stray spaces';
  if (name.includes(',')) return '"Family, Given"';
  if (!/\s/.test(name) && /[^\x00-\x7f]/.test(name)) return 'no spaces';
  if (!/\s/.test(name.trim())) return 'single word';
  if (name.trim().split(/\s+/).length > 2) return 'more than two parts';
  if (balance < 0) return 'negative balance';
  if (Math.abs(balance) < 100) return 'under one yuan';
  return null;
}

const yuan = (c: number) => `${c < 0 ? '-' : ''}${Math.floor(Math.abs(c) / 100)}.${String(Math.abs(c) % 100).padStart(2, '0')}`;

type Filter = 'trouble' | 'broken' | 'all';

export function Explorer({ snap, after, results, source }: { snap: Snapshot; after?: { customers: Row[]; orders: Row[] }; results?: InvariantResult[]; source: string | null }) {
  const [filter, setFilter] = useState<Filter>('trouble');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<string | null>(null);

  const ordersOf = useMemo(() => {
    const m = new Map<string, number>();
    for (const o of snap.orders) m.set(o.customer_id, (m.get(o.customer_id) ?? 0) + 1);
    return m;
  }, [snap]);
  const afterById = useMemo(() => new Map((after?.customers ?? []).map((c) => [String(c.id), c])), [after]);
  const lostOrders = useMemo(() => {
    if (!after) return new Map<string, number>();
    const kept = new Set(after.orders.map((o) => String(o.id)));
    const m = new Map<string, number>();
    for (const o of snap.orders) if (!kept.has(o.id)) m.set(o.customer_id, (m.get(o.customer_id) ?? 0) + 1);
    return m;
  }, [after, snap]);
  // which invariants each customer row breaks
  const broken = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const r of results ?? []) if (!r.ok) for (const id of r.offenders) if (id.startsWith('c')) m.set(id, [...(m.get(id) ?? []), r.id]);
    for (const [cid] of lostOrders) m.set(cid, [...new Set([...(m.get(cid) ?? []), 'orders lost'])]);
    return m;
  }, [results, lostOrders]);

  const rows = snap.customers.filter((c) => {
    if (q && !`${c.id} ${c.full_name} ${c.email}`.toLowerCase().includes(q.toLowerCase())) return false;
    if (filter === 'trouble') return !!trouble(c.full_name, c.balance_cents);
    if (filter === 'broken') return broken.has(c.id);
    return true;
  });
  const troubleCount = snap.customers.filter((c) => trouble(c.full_name, c.balance_cents)).length;
  const total = snap.customers.reduce((n, c) => n + c.balance_cents, 0);

  return (
    <section className="mx panel">
      <header className="mx-head">
        <div>
          <h2>
            Production snapshot <small>🔒 a copy; production is never connected</small>
          </h2>
          <p className="note">
            {snap.customers.length} customers · {snap.orders.length} orders · total balance <b className="mono">{yuan(total)}</b>
            {source ? (
              <>
                {' '}
                · <span className="mx-after">after = {source}, run in your browser on this snapshot</span>
              </>
            ) : (
              ' · deliver a migration to see what it does to every row'
            )}
          </p>
        </div>
        <div className="mx-tools">
          <div className="seg">
            <button className={filter === 'trouble' ? 'on' : ''} onClick={() => setFilter('trouble')}>
              tricky rows <small>{troubleCount}</small>
            </button>
            <button className={filter === 'broken' ? 'on' : ''} onClick={() => setFilter('broken')} disabled={!after}>
              broken by it <small>{after ? broken.size : '–'}</small>
            </button>
            <button className={filter === 'all' ? 'on' : ''} onClick={() => setFilter('all')}>
              all <small>{snap.customers.length}</small>
            </button>
          </div>
          <input className="mx-search" placeholder="search id, name, email" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
      </header>
      <div className="mx-table-wrap">
        <table className="mx-table">
          <thead>
            <tr>
              <th>id</th>
              <th>full_name (before)</th>
              <th>given_name · family_name (after)</th>
              <th className="num">balance_cents → balance</th>
              <th className="num">orders</th>
              <th>verdict</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((c) => {
              const a = afterById.get(c.id);
              const why = trouble(c.full_name, c.balance_cents);
              const bad = broken.get(c.id);
              const lost = after && !a;
              return (
                <tr key={c.id} className={`${bad ? 'bad' : after ? 'ok' : ''} ${open === c.id ? 'open' : ''}`} onClick={() => setOpen(open === c.id ? null : c.id)}>
                  <td className="mono">{c.id}</td>
                  <td>
                    <span className="mono name">{JSON.stringify(c.full_name)}</span>
                    {why && <span className="mine">{why}</span>}
                  </td>
                  <td className="mono">
                    {!after ? <span className="dim">—</span> : lost ? <span className="lost">row missing</span> : (
                      <>
                        <span className="given">{JSON.stringify(a!.given_name)}</span> · <span className="family">{JSON.stringify(a!.family_name)}</span>
                      </>
                    )}
                  </td>
                  <td className="mono num">
                    {c.balance_cents}
                    {after && !lost && <> → <span className={bad?.includes('money') ? 'lost' : ''}>{JSON.stringify(a!.balance)}</span></>}
                  </td>
                  <td className="mono num">
                    {ordersOf.get(c.id) ?? 0}
                    {lostOrders.get(c.id) ? <span className="lost"> −{lostOrders.get(c.id)}</span> : null}
                  </td>
                  <td>{!after ? <span className="dim">not migrated yet</span> : bad ? <span className="verdict-bad">❌ {bad.join(', ')}</span> : <span className="verdict-ok">✅ kept</span>}</td>
                </tr>
              );
            })}
            {rows.length === 0 && (
              <tr>
                <td colSpan={6} className="dim">
                  no rows
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
