import { useEffect, useState } from 'react';
import { Header } from './components/Header';
import { TaijiStage } from './components/TaijiStage';
import { YinPanel } from './components/YinPanel';
import { YangPanel } from './components/YangPanel';
import { Timeline } from './components/Timeline';
import { AnswerCard } from './components/AnswerCard';
import { loadIndex, startLiveRun, useRun, type Recording, type Source } from './lib/useRun';

export function App() {
  const [recordings, setRecordings] = useState<Recording[]>([]);
  const [source, setSource] = useState<Source | null>(null);
  const [yinView, setYinView] = useState(false);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [focus, setFocus] = useState<number | null>(null);
  const run = useRun(source);

  // deep links: ?rec=<id>&at=<n|end>&view=yin
  useEffect(() => {
    const q = new URLSearchParams(location.search);
    if (q.get('view') === 'yin') setYinView(true);
    loadIndex().then((list) => {
      setRecordings(list);
      const wanted = list.find((r) => r.id === q.get('rec')) ?? list[0];
      const at = q.get('at');
      if (wanted) setSource({ kind: 'recording', recording: wanted, ...(at ? { startAt: at === 'end' ? 'end' : Number(at) } : {}) });
    });
  }, []);

  // keep the address bar shareable
  useEffect(() => {
    if (source?.kind !== 'recording') return;
    const q = new URLSearchParams({ rec: source.recording.id, ...(yinView ? { view: 'yin' } : {}) });
    history.replaceState(null, '', `?${q}`);
  }, [source, yinView]);

  const selected = source?.kind === 'recording' ? source.recording.id : null;
  const blurb = source?.kind === 'recording' ? source.recording : null;

  return (
    <div className="app">
      <Header
        recordings={recordings}
        selected={selected}
        onRecording={(r) => {
          setFocus(null);
          setSource({ kind: 'recording', recording: r });
        }}
        onLive={async (base, prompt, mode) => {
          setLiveError(null);
          try {
            const runId = await startLiveRun(base, prompt, mode);
            setSource({ kind: 'live', base, runId });
          } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            // A network-level failure (not an HTTP error from the server): server not running, or the
            // browser blocked a public page from reaching this machine (Local Network Access).
            const network = e instanceof TypeError;
            setLiveError(
              network
                ? `${msg}: is \`pnpm taiyi serve --demo\` running at ${base}?${location.protocol === 'https:' ? ' If your browser asked about local network access, allow it and try again.' : ''}`
                : msg,
            );
          }
        }}
        liveError={liveError}
      />
      {blurb && (
        <div className="blurb">
          {blurb.blurb} <em>{blurb.blurb_en}</em>
        </div>
      )}
      {run.error && <div className="error banner">{run.error}</div>}
      <main className="grid">
        <YinPanel board={run.board} visible={run.visible} yinView={yinView} onToggleView={() => setYinView(!yinView)} />
        <div className="center">
          <TaijiStage visible={run.visible} />
          <AnswerCard
            board={run.board}
            onEvidence={(seq) => {
              run.pause();
              run.setCursor(seq);
              setFocus(seq);
              setTimeout(() => document.getElementById(`ev-${seq}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 50);
            }}
          />
        </div>
        <YangPanel board={run.board} visible={run.visible} focus={focus} />
      </main>
      <Timeline
        events={run.events}
        cursor={run.cursor}
        playing={run.playing}
        speed={run.speed}
        live={run.live}
        onSeek={(n) => {
          run.pause();
          run.setCursor(n);
        }}
        onPlay={run.play}
        onPause={run.pause}
        onSpeed={run.setSpeed}
      />
    </div>
  );
}
