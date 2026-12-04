import { useEffect, useState, type ReactNode } from 'react';
import { loadIndex, startLiveRun, useRun, type Recording, type RunState, type Source } from '../lib/useRun';

/*
 * The frame both application consoles share: which app, which recording (or a live run against the
 * app's own server), and playback. The console itself renders from the run state.
 */

export type AppId = 'migrate' | 'incident';
export type AppRecording = Recording & { app?: AppId | 'core' };

export function AppNav({ current }: { current: AppId | 'core' }) {
  const link = (id: AppId | 'core', label: string, sub: string) => (
    <a className={`appnav-link ${current === id ? 'on' : ''}`} href={id === 'core' ? '?' : `?app=${id}`}>
      {label}
      <small>{sub}</small>
    </a>
  );
  return (
    <nav className="appnav" aria-label="applications">
      <span className="appnav-brand">
        <span className="glyph">☯</span> 太一 Taiyi <small>agents that don't grade their own homework</small>
      </span>
      {link('migrate', 'Data migration', 'app 1 · acts')}
      {link('incident', 'Incident investigation', 'app 2 · judges')}
      {link('core', 'Skeleton replay', 'every run, raw')}
    </nav>
  );
}

export function AppShell({
  app,
  title,
  tagline,
  liveDefault,
  defaultRequest,
  badges,
  children,
}: {
  app: AppId;
  title: string;
  tagline: string;
  liveDefault: string;
  defaultRequest: string;
  badges: ReactNode;
  children: (run: RunState, rec: AppRecording | null) => ReactNode;
}) {
  const [recordings, setRecordings] = useState<AppRecording[]>([]);
  const [source, setSource] = useState<Source | null>(null);
  const [showLive, setShowLive] = useState(false);
  const [base, setBase] = useState(liveDefault);
  const [request, setRequest] = useState(defaultRequest);
  const [liveError, setLiveError] = useState<string | null>(null);
  const run = useRun(source);

  useEffect(() => {
    const q = new URLSearchParams(location.search);
    loadIndex().then((all) => {
      const mine = (all as AppRecording[]).filter((r) => r.app === app);
      setRecordings(mine);
      const wanted = mine.find((r) => r.id === q.get('rec')) ?? mine[0];
      if (wanted) setSource({ kind: 'recording', recording: wanted, startAt: 'end' });
    });
  }, [app]);

  useEffect(() => {
    if (source?.kind === 'recording') history.replaceState(null, '', `?app=${app}&rec=${source.recording.id}`);
  }, [source, app]);

  const rec = source?.kind === 'recording' ? (source.recording as AppRecording) : null;
  return (
    <div className="appc">
      <AppNav current={app} />
      <header className="appc-head">
        <div>
          <h1>{title}</h1>
          <p>{tagline}</p>
        </div>
        <div className="appc-badges">{badges}</div>
      </header>
      <div className="appc-bar">
        <div className="appc-recs">
          {recordings.map((r) => (
            <button key={r.id} className={`rec ${rec?.id === r.id ? 'on' : ''}`} onClick={() => setSource({ kind: 'recording', recording: r, startAt: 'end' })} title={r.blurb_en}>
              {r.real ? <span className="real">real Gemini</span> : <span className="real scripted">offline</span>}
              {r.title_en}
            </button>
          ))}
          <button className={`rec live ${showLive ? 'on' : ''}`} onClick={() => setShowLive(!showLive)}>
            ● live
          </button>
        </div>
        <div className="appc-play">
          <button onClick={() => run.setCursor(1)} title="first event">⏮</button>
          <button onClick={() => run.setCursor(run.cursor - 1)} title="back one event">◀</button>
          {run.playing ? (
            <button onClick={run.pause} title="pause">⏸</button>
          ) : (
            <button onClick={run.play} title="replay the run">▶ replay</button>
          )}
          <button onClick={() => run.setCursor(run.cursor + 1)} title="forward one event">▶|</button>
          <button onClick={() => run.setCursor(run.events.length)} title="end of the run">⏭</button>
          <span className="appc-pos">
            event {run.cursor}/{run.events.length}
          </span>
          {rec && (
            <a className="appc-proof" href={`?rec=${rec.id}`}>
              ☯ inspect the S-line replay →
            </a>
          )}
        </div>
      </div>
      {showLive && (
        <form
          className="appc-live"
          onSubmit={async (e) => {
            e.preventDefault();
            setLiveError(null);
            try {
              const b = base.replace(/\/+$/, '');
              setSource({ kind: 'live', base: b, runId: await startLiveRun(b, request, 'dispatch-execute') });
            } catch (err) {
              setLiveError(`${err instanceof Error ? err.message : String(err)}: is \`pnpm ${app} serve --demo\` (or \`pnpm ${app} serve\` with your keys) running at ${base}?`);
            }
          }}
        >
          <input value={base} onChange={(e) => setBase(e.target.value)} aria-label="app server URL" />
          <textarea value={request} onChange={(e) => setRequest(e.target.value)} aria-label="request" rows={3} />
          <button type="submit">run</button>
          {liveError && <span className="error">{liveError}</span>}
        </form>
      )}
      {rec && <p className="appc-blurb">{rec.blurb_en}</p>}
      {run.error && <div className="error banner">{run.error}</div>}
      {children(run, rec)}
    </div>
  );
}
