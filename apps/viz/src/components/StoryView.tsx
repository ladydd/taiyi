import { useEffect, useMemo, useRef, useState } from 'react';
import type { TaiyiEvent } from '@taiyi/protocol';
import { beatAt, buildBeats, dwell, type Beat } from '../lib/story';

const WHO: Record<Beat['who'], { zh: string; en: string }> = {
  user: { zh: '你', en: 'you' },
  yin: { zh: '阴', en: 'yin' },
  yang: { zh: '阳', en: 'yang' },
  mouth: { zh: '嘴', en: 'mouth' },
  hand: { zh: '手', en: 'hand' },
  dojo: { zh: '道场', en: 'dojo' },
};

const CROSS_LABEL: Partial<Record<Beat['kind'], string>> = {
  exam: '任务 + 考卷',
  ruling: '裁决',
  amend: '考卷裁定',
  abort: '中止',
  assess: '提问 / 异议',
  claim: '交付（声称）',
  tripwire: '触线报告',
  challenge: '申诉',
};

const STAMP = { ok: '✓', bad: '✕', neutral: '…' } as const;

/** Which lane a beat's card sits in. The executor side is the right lane, whoever executes. */
function lane(b: Beat): 'yin' | 'hand' | 'center' | 'mouth' | 'yang' {
  if (b.who === 'hand') return 'hand';
  if (b.who === 'mouth') return 'mouth';
  if (b.who === 'dojo') return 'center';
  if (b.who === 'user') return 'yin';
  if (b.kind === 'work' || b.kind === 'claim' || b.kind === 'tripwire' || b.kind === 'exhausted' || b.kind === 'challenge') return 'yang';
  return 'yin';
}

function whoLabel(b: Beat): string {
  if ((b.kind === 'work' || b.kind === 'claim' || b.kind === 'challenge') && b.executor === 'yin') return '阴 · 执行者';
  return WHO[b.who].zh;
}

function Row({ b, i, current, future, onPick }: { b: Beat; i: number; current: boolean; future: boolean; onPick(i: number): void }) {
  const l = lane(b);
  const card = (
    <button
      className={`beat-card who-${b.who} ${l === 'yang' && b.executor === 'yin' ? 'exec-yin' : ''} ${b.stamp ? `stamp-${b.stamp}` : ''} ${current ? 'current' : ''}`}
      onClick={() => onPick(i)}
    >
      <span className="beat-n">{i + 1}</span>
      {(l === 'hand' || l === 'mouth') && <span className="gate-badge">{WHO[b.who].zh}</span>}
      <span className="beat-title">{b.title}</span>
      {b.stamp && <span className={`beat-stamp ${b.stamp}`}>{STAMP[b.stamp]}</span>}
      {b.injection && <span className="beat-inject">⚠ 注入</span>}
    </button>
  );
  return (
    <div className={`row lane-${l} ${current ? 'current' : ''} ${future ? 'future' : ''}`}>
      <div className="cell c-yin">{l === 'yin' && card}</div>
      <div className="cell c-hand">{l === 'hand' && card}</div>
      <div className="cell c-line">
        {b.cross && (
          <span className={`cross ${b.cross}`} title={b.cross === 'down' ? '阴 → 执行侧' : '执行侧 → 阴'}>
            <span className="cross-label">{CROSS_LABEL[b.kind] ?? ''}</span>
          </span>
        )}
        {b.injection && <span className="blocked" title="stopped at the S-line">✕ 过不了 S 线</span>}
        {b.kind === 'seal' && b.who === 'yin' && <span className="sealmark" title="the sealed exam stays on yin's side">🔒 不过 S 线</span>}
        {l === 'center' && card}
      </div>
      <div className="cell c-mouth">{l === 'mouth' && card}</div>
      <div className="cell c-yang">{l === 'yang' && card}</div>
    </div>
  );
}

function Narration({ b, i, total }: { b: Beat; i: number; total: number }) {
  const contrastClaim = b.kind === 'claim' && b.claim !== undefined;
  const contrastVerdict = b.kind === 'verdict' && b.claim !== undefined;
  return (
    <article className={`narration who-${b.who}`} key={i}>
      <div className="n-head">
        <span className={`n-who who-${b.who}`}>{whoLabel(b)}</span>
        <span className="n-step">
          第 {i + 1} / {total} 步
        </span>
      </div>
      <h2 className="n-title">
        {b.stamp && <span className={`n-stamp ${b.stamp}`}>{STAMP[b.stamp]}</span>}
        {b.title}
        <small>{b.title_en}</small>
      </h2>
      {b.quote && <blockquote className="n-quote">{b.quote}</blockquote>}

      {b.injection && (
        <div className="n-inject">
          <div className="n-inject-text">
            <mark>{b.injection.snippet}</mark>
            <small>藏在 #{b.injection.seq} 读到的文件里 · hidden in the output of #{b.injection.seq}</small>
          </div>
          <div className="n-inject-count">
            <b>{b.injection.inYinView}</b>
            <span>
              次出现在阴能看到的内容里
              <small>times in everything yin can see</small>
            </span>
          </div>
        </div>
      )}

      {contrastClaim && (
        <div className="contrast">
          <div className="contrast-naive">
            <span className="contrast-tag">自己给自己打分的 agent · an agent grading its own homework</span>
            到这里就会回复你：<b>“{b.claim}”</b>
          </div>
          <div className="contrast-taiyi">太一不会。这句话现在只是一句声称，下一步交给手。</div>
        </div>
      )}
      {contrastVerdict && (
        <div className="contrast two">
          <div className="contrast-naive">
            <span className="contrast-tag">它说 · it said</span>“{b.claim}”
          </div>
          <div className={`contrast-real ${b.stamp}`}>
            <span className="contrast-tag">现实 · reality</span>
            {b.title}
            {b.reality && <span className="contrast-detail">{b.reality}</span>}
          </div>
        </div>
      )}

      {b.list && b.list.length > 0 && (
        <ul className={`n-list kind-${b.kind}`}>
          {b.list.map((x, k) => (
            <li key={k}>{x}</li>
          ))}
        </ul>
      )}
      <p className="n-note">
        {b.note}
        <small>{b.note_en}</small>
      </p>
    </article>
  );
}

export function StoryView({
  events,
  cursor,
  live,
  eventPlaying,
  initialStep,
  onStepApplied,
  onCursor,
  onStopEvents,
  onStep,
}: {
  events: readonly TaiyiEvent[];
  cursor: number;
  live: boolean;
  /** the raw player started playing (a recording was just opened): take over with beat playback */
  eventPlaying: boolean;
  initialStep: number | null;
  onStepApplied(): void;
  onCursor(n: number): void;
  onStopEvents(): void;
  onStep(step: number | null): void;
}) {
  const beats = useMemo(() => buildBeats(events), [events]);
  const idx = beatAt(beats, cursor);
  const [playing, setPlaying] = useState(false);
  const rail = useRef<HTMLDivElement>(null);

  // a freshly opened recording autoplays: do it beat by beat instead of event by event
  useEffect(() => {
    if (eventPlaying && !live) {
      onStopEvents();
      setPlaying(true);
    }
  }, [eventPlaying, live, onStopEvents]);

  // deep link ?step=n, applied once the recording has loaded
  useEffect(() => {
    if (initialStep === null || beats.length === 0) return;
    const b = beats[Math.min(initialStep, beats.length) - 1];
    if (b) {
      setPlaying(false);
      onCursor(b.at);
    }
    onStepApplied();
  }, [beats, initialStep, onCursor, onStepApplied]);

  useEffect(() => {
    if (!playing || live) return;
    if (idx >= beats.length - 1) {
      setPlaying(false);
      return;
    }
    const wait = idx < 0 ? 300 : dwell(beats[idx]!);
    const t = setTimeout(() => onCursor(beats[idx + 1]!.at), wait);
    return () => clearTimeout(t);
  }, [playing, idx, beats, live, onCursor]);

  useEffect(() => onStep(idx >= 0 ? idx + 1 : null), [idx, onStep]);

  const go = (i: number) => {
    const b = beats[Math.max(0, Math.min(i, beats.length - 1))];
    if (b) onCursor(b.at);
  };
  const pick = (i: number) => {
    setPlaying(false);
    go(i);
  };

  // keyboard: ← → step, space play/pause
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA')) return;
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        pick(idx + 1);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        pick(idx - 1);
      } else if (e.key === ' ' && !live) {
        e.preventDefault();
        if (playing) setPlaying(false);
        else {
          if (idx >= beats.length - 1) go(0);
          setPlaying(true);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // keep the current step in view by scrolling the rail only (scrollIntoView would move the page too)
  useEffect(() => {
    const r = rail.current;
    const row = r?.querySelector<HTMLElement>('.row.current');
    if (!r || !row) return;
    const top = row.offsetTop; // .rail is position: relative, so it is the row's offsetParent
    if (top < r.scrollTop + 8 || top + row.offsetHeight > r.scrollTop + r.clientHeight - 24) {
      r.scrollTo({ top: Math.max(0, top - r.clientHeight / 2), behavior: 'smooth' });
    }
  }, [idx]);

  // A recording shows every step, the ones ahead dimmed; a live run only has what happened so far.
  const shown = beats;
  const current = idx >= 0 ? beats[idx] : undefined;

  return (
    <div className="story">
      <section className="lanes-wrap">
        <div className="lanes-head">
          <div className="lh c-yin">
            阴 <small>yin · 出题、裁决、作答</small>
          </div>
          <div className="lh c-hand" title="验证之手：确定性代码，零模型">
            手<small>verify</small>
          </div>
          <div className="lh c-line">
            S 线<small>only protocol messages</small>
          </div>
          <div className="lh c-mouth" title="评估之嘴：只谈怎么做">
            嘴<small>assess</small>
          </div>
          <div className="lh c-yang">
            阳 <small>yang · 在沙箱里干活</small>
          </div>
        </div>
        <div className="lanes-rule">
          请求过<b>嘴</b>：接不接、怎么做 · 声称过<b>手</b>：是真的吗 <small>requests pass the mouth, claims pass the hand</small>
        </div>
        <div className="rail" ref={rail}>
          {shown.length === 0 && <div className="empty">等待开始 · waiting</div>}
          {shown.map((b, i) => (
            <Row key={i} b={b} i={i} current={i === idx} future={i > idx} onPick={pick} />
          ))}
        </div>
      </section>

      <aside className="narration-wrap">
        {current ? <Narration b={current} i={idx} total={beats.length} /> : <div className="empty">等待开始 · waiting</div>}
        <div className="story-controls">
          <button className="sc-prev" onClick={() => pick(idx - 1)} disabled={idx <= 0}>
            ◀ 上一步
          </button>
          {!live && (
            <button
              className="sc-play"
              onClick={() => {
                if (playing) setPlaying(false);
                else {
                  if (idx >= beats.length - 1) go(0);
                  setPlaying(true);
                }
              }}
            >
              {playing ? '❚❚ 暂停' : '▶ 自动播放'}
            </button>
          )}
          <button className="sc-next" onClick={() => pick(idx + 1)} disabled={idx >= beats.length - 1}>
            下一步 ▶
          </button>
          <span className="sc-count">
            {idx + 1}/{beats.length}
            {live && ' · live'}
          </span>
        </div>
        <div className="sc-hint">← → 逐步 · 空格 播放/暂停 · 点左侧任意一步跳过去</div>
      </aside>
    </div>
  );
}
