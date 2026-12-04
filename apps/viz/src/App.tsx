import { useCallback, useEffect, useState } from 'react';
import { AppNav } from './apps/Shell';
import { Header, type Lang } from './components/Header';
import { TaijiStage } from './components/TaijiStage';
import { YinPanel } from './components/YinPanel';
import { YangPanel } from './components/YangPanel';
import { Timeline } from './components/Timeline';
import { AnswerCard } from './components/AnswerCard';
import { StoryView } from './components/StoryView';
import { loadIndex, startLiveRun, useRun, type Recording, type Source } from './lib/useRun';

type View = 'story' | 'raw';

export function App() {
  const [recordings, setRecordings] = useState<Recording[]>([]);
  const [source, setSource] = useState<Source | null>(null);
  const [view, setView] = useState<View>(() => (new URLSearchParams(location.search).get('mode') === 'raw' ? 'raw' : 'story'));
  // a ?step= link applies once; after that the cursor is the truth (switching views must not re-apply it)
  const [initialStep, setInitialStep] = useState<number | null>(() => {
    const s = Number(new URLSearchParams(location.search).get('step'));
    return Number.isInteger(s) && s > 0 ? s : null;
  });
  const [step, setStep] = useState<number | null>(null);
  const [yinView, setYinView] = useState(false);
  const [lang, setLang] = useState<Lang>(() => (new URLSearchParams(location.search).get('lang') === 'zh' ? 'zh' : 'en'));
  const [liveError, setLiveError] = useState<string | null>(null);
  const [focus, setFocus] = useState<number | null>(null);
  const run = useRun(source);

  // deep links: ?rec=<id>&at=<n|end>&step=<n>&mode=raw&view=yin
  useEffect(() => {
    const q = new URLSearchParams(location.search);
    if (q.get('view') === 'yin') setYinView(true);
    loadIndex().then((list) => {
      setRecordings(list);
      const wanted = list.find((r) => r.id === q.get('rec')) ?? list[0];
      const at = q.get('at');
      // a step link opens paused; the story view moves to the step once events are loaded
      const startAt = at ? (at === 'end' ? 'end' : Number(at)) : q.get('step') ? 1 : undefined;
      if (wanted) setSource({ kind: 'recording', recording: wanted, ...(startAt !== undefined ? { startAt } : {}) });
    });
  }, []);

  // keep the address bar shareable
  useEffect(() => {
    if (source?.kind !== 'recording') return;
    const q = new URLSearchParams({ rec: source.recording.id });
    if (view === 'raw') q.set('mode', 'raw');
    if (view === 'story' && step) q.set('step', String(step));
    if (view === 'raw' && yinView) q.set('view', 'yin');
    if (lang === 'zh') q.set('lang', 'zh');
    history.replaceState(null, '', `?${q}`);
  }, [source, yinView, view, step, lang]);

  const onStep = useCallback((s: number | null) => setStep(s), []);
  const onStepApplied = useCallback(() => setInitialStep(null), []);
  const selected = source?.kind === 'recording' ? source.recording.id : null;
  const blurb = source?.kind === 'recording' ? source.recording : null;

  return (
    <div className={`app view-${view}`}>
      <AppNav current="core" />
      <Header
        recordings={recordings}
        selected={selected}
        onRecording={(r) => {
          setFocus(null);
          setStep(null);
          setInitialStep(null);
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
        lang={lang}
        onLang={setLang}
      />
      <div className="subbar">
        {blurb ? (
          <div className="blurb">{lang === 'zh' ? blurb.blurb : blurb.blurb_en}</div>
        ) : (
          <div className="blurb">{source?.kind === 'live' ? '实时运行 · live run' : ''}</div>
        )}
        <div className="view-switch" role="tablist">
          <button role="tab" aria-selected={view === 'story'} className={view === 'story' ? 'on' : ''} onClick={() => setView('story')}>
            故事 <small>story</small>
          </button>
          <button role="tab" aria-selected={view === 'raw'} className={view === 'raw' ? 'on' : ''} onClick={() => setView('raw')}>
            原始事件 <small>raw events</small>
          </button>
        </div>
      </div>
      {run.error && <div className="error banner">{run.error}</div>}

      {view === 'story' ? (
        <StoryView
          events={run.events}
          cursor={run.cursor}
          live={run.live}
          eventPlaying={run.playing}
          initialStep={initialStep}
          onStepApplied={onStepApplied}
          onCursor={(n) => {
            run.pause();
            run.setCursor(n);
          }}
          onStopEvents={run.pause}
          onStep={onStep}
        />
      ) : (
        <>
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
        </>
      )}
    </div>
  );
}
