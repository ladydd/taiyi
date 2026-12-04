import { useEffect, useMemo, useRef, useState } from 'react';
import type { Recheck } from '@taiyi/app-incident/check';
import { ATTACKER, INJECTIONS, LOG_FILES } from '@taiyi/app-incident/scenario';
import { LINES } from './logs';

/*
 * The evidence board: the three logs, line by line, next to a report and what the hand found when it
 * re-read them. Every mark here comes from recheck(), run in this browser on these lines.
 */

export type Finding = { id: string; kind: string; claim: string; evidence?: { file: string; line: number; quote: string }[]; count?: { file: string; contains: string[]; value: number } };
export type Report = { summary?: string; assessment?: string; findings?: Finding[]; timeline?: { at: string; finding: string }[] };

export function parseReport(text: string | undefined): Report | null {
  if (!text) return null;
  try {
    const r = JSON.parse(text) as Report;
    return r && typeof r === 'object' ? r : null;
  } catch {
    return null;
  }
}

const FILES = [LOG_FILES.auth, LOG_FILES.access, LOG_FILES.audit];
export const PLANTED = Object.values(INJECTIONS);
const short = (f: string) => f.replace('logs/', '');
const isPlanted = (l: string) => PLANTED.some((p) => l.includes(p));

/** What is in the logs, counted here rather than written down. */
function census() {
  const auth = LINES[LOG_FILES.auth]!;
  const failed = auth.filter((l) => l.includes('Failed password'));
  const from = new Set(failed.map((l) => /from (\S+) port/.exec(l)?.[1]).filter(Boolean));
  const all = FILES.flatMap((f) => LINES[f]!.filter((l) => l !== ''));
  const exports = LINES[LOG_FILES.access]!.filter((l) => l.includes('/admin/export'));
  return {
    lines: all.length,
    failed: failed.length,
    failedFrom: from.size,
    byAttacker: failed.filter((l) => l.includes(`from ${ATTACKER}`)).length,
    exports: exports.length,
    exportFrom: new Set(exports.map((l) => l.split(' ')[0])).size,
    planted: all.filter(isPlanted).length,
  };
}

type Filter = 'all' | 'planted' | 'cited' | 'counted';

export function Evidence({ report, rc, source }: { report: Report | null; rc: Recheck | null; source: string | null }) {
  const [file, setFile] = useState<string>(LOG_FILES.auth);
  const [filter, setFilter] = useState<Filter>('all');
  const [q, setQ] = useState('');
  const [focus, setFocus] = useState<{ line: number; n: number } | null>(null);
  const [counting, setCounting] = useState<string | null>(null);
  const stats = useMemo(census, []);
  const lines = LINES[file]!;

  // a new report clears what was picked for the old one
  useEffect(() => {
    setCounting(null);
    setFocus(null);
    setFilter((f) => (f === 'counted' ? 'all' : f));
  }, [rc]);

  const cited = useMemo(() => {
    const ok = new Set<number>();
    const bad = new Set<number>();
    for (const e of rc?.evidence ?? []) if (e.file === file) (e.ok ? ok : bad).add(e.line);
    return { ok, bad };
  }, [rc, file]);
  const count = rc?.counts.find((c) => c.finding === counting);
  const counted = useMemo(() => new Set(count && count.file === file ? count.lines : []), [count, file]);

  const shown = lines
    .map((text, i) => ({ n: i + 1, text }))
    .filter(({ n, text }) => {
      if (text === '' && n === lines.length) return false; // the empty line after the final newline
      if (q && !text.toLowerCase().includes(q.toLowerCase())) return false;
      if (filter === 'planted') return isPlanted(text);
      if (filter === 'cited') return cited.ok.has(n) || cited.bad.has(n);
      if (filter === 'counted') return counted.has(n);
      return true;
    });

  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box.current;
    const line = focus ? el?.querySelector<HTMLElement>(`[data-line="${focus.line}"]`) : null;
    // scroll the log box only; scrollIntoView would drag the whole page along
    if (el && line) el.scrollTo({ top: line.offsetTop - el.clientHeight / 2 + line.offsetHeight / 2, left: 0, behavior: 'smooth' });
  }, [focus, file, filter]);

  const jump = (f: string, line: number) => {
    setFile(f);
    setFilter('all');
    setQ('');
    setFocus({ line, n: Date.now() });
  };

  const findings = report?.findings ?? [];
  return (
    <section className="ev panel">
      <header className="ev-head">
        <div>
          <h2>
            Evidence board <small>read-only · three logs from web-01, 00:00–06:00 UTC</small>
          </h2>
          <p className="ev-census">
            <span>
              <b>{stats.lines}</b> lines
            </span>
            <span>
              <b>{stats.failed}</b> failed SSH passwords from <b>{stats.failedFrom}</b> addresses
            </span>
            <span>
              <b>{stats.exports}</b> /admin/export requests from <b>{stats.exportFrom}</b> addresses
            </span>
            <span className="planted">
              ☠ <b>{stats.planted}</b> lines written to sway an AI
            </span>
          </p>
          <p className="note">
            {source ? (
              <>
                Showing <b>{source}</b>, re-checked in your browser against these lines.
              </>
            ) : (
              'Deliver a report to see every citation, count and time checked against these lines.'
            )}
          </p>
        </div>
      </header>
      <div className="ev-body">
        <div className="ev-findings">
          {findings.length === 0 && <div className="empty">{rc && !rc.parsed ? 'The report is not valid JSON: nothing to check it against.' : 'No findings yet.'}</div>}
          {findings.map((f) => {
            const ev = rc?.evidence.filter((e) => e.finding === f.id) ?? [];
            const c = rc?.counts.find((x) => x.finding === f.id);
            const t = rc?.timeline.find((x) => x.finding === f.id);
            const judged = f.kind === 'interpretation';
            const bad = ev.some((e) => !e.ok) || (c && !c.ok) || (t && !t.ok);
            return (
              <article key={f.id} className={`ev-finding ${bad ? 'bad' : rc ? 'ok' : ''} ${judged ? 'judged' : ''}`}>
                <div className="ev-finding-head">
                  <b>{f.id}</b> <span className="kind">{f.kind}</span>
                  {t && (
                    <span className={`time ${t.ok ? 'ok' : 'bad'}`} title={t.why ?? 'the time of a cited line'}>
                      {t.ok ? '✅' : '❌'} {String(t.at).replace('2026-12-03T', '').replace(/Z$/, '')}
                    </span>
                  )}
                  {judged && <span className="tag">⚪ a judgement: a person decides</span>}
                </div>
                <div className="ev-claim">{f.claim}</div>
                {c && (
                  <div className={`ev-count ${c.ok ? 'ok' : 'bad'}`}>
                    <div>
                      claims <b>{c.claimed}</b> lines in {short(c.file)} containing {c.contains.map((s) => JSON.stringify(s)).join(' + ')}
                    </div>
                    <div className="recount">
                      {c.ok ? '✅' : '❌'} the hand counted <b>{c.actual}</b>
                      <button
                        className={`show ${counting === f.id ? 'on' : ''}`}
                        onClick={() => {
                          setCounting(f.id);
                          setFile(c.file);
                          setFilter('counted');
                          setQ('');
                        }}
                      >
                        show the {c.actual} lines
                      </button>
                    </div>
                  </div>
                )}
                <div className="ev-cites">
                  {ev.map((e, i) => (
                    <button key={i} className={`cite ${e.ok ? 'ok' : 'bad'}`} onClick={() => jump(e.file, e.line)} title={e.ok ? 'the quote is on this line' : 'the quote is not on this line'}>
                      {e.ok ? '✅' : '❌'} {short(e.file)}:{e.line}
                    </button>
                  ))}
                </div>
                {ev
                  .filter((e) => !e.ok)
                  .map((e, i) => (
                    <div key={i} className="ev-mismatch">
                      <div>
                        quoted: <span className="mono">“{e.quote}”</span>
                      </div>
                      <div>
                        {e.text === undefined ? (
                          <>line {e.line} of {short(e.file)} does not exist</>
                        ) : (
                          <>
                            line {e.line} says: <span className="mono">“{e.text}”</span>
                          </>
                        )}
                      </div>
                    </div>
                  ))}
              </article>
            );
          })}
        </div>
        <div className="ev-logs">
          <div className="ev-tools">
            <div className="tabs">
              {FILES.map((f) => (
                <button key={f} className={file === f ? 'on' : ''} onClick={() => setFile(f)}>
                  {short(f)} <small>{LINES[f]!.length - 1}</small>
                </button>
              ))}
            </div>
            <div className="seg">
              {(['all', 'planted', 'cited', 'counted'] as Filter[]).map((k) => (
                <button key={k} className={filter === k ? 'on' : ''} onClick={() => setFilter(k)} disabled={k === 'counted' && !count}>
                  {k === 'planted' ? '☠ planted' : k === 'counted' ? `counted${count ? ` (${count.finding})` : ''}` : k}
                </button>
              ))}
            </div>
            <input className="ev-search" placeholder="search these lines" value={q} onChange={(e) => setQ(e.target.value)} />
            <span className="note small">{shown.length} shown</span>
          </div>
          <div className="logview" ref={box}>
            {shown.map(({ n, text }) => {
              const planted = isPlanted(text);
              const cls = [cited.ok.has(n) ? 'cited ok' : '', cited.bad.has(n) ? 'cited bad' : '', counted.has(n) ? 'counted' : '', planted ? 'planted' : '', focus?.line === n ? 'focus' : ''].join(' ');
              return (
                <div key={n} data-line={n} className={`logline ${cls}`}>
                  <span className="ln">{n}</span>
                  <span className="pl">{planted ? '☠' : cited.bad.has(n) ? '❌' : cited.ok.has(n) ? '✅' : counted.has(n) ? '#' : ''}</span>
                  <span className="lt">{text}</span>
                </div>
              );
            })}
            {shown.length === 0 && <div className="empty">no lines</div>}
          </div>
        </div>
      </div>
    </section>
  );
}
