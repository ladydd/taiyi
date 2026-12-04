import type { TaiyiEvent } from '@taiyi/protocol';
import { describe, kindInfo } from '../lib/events';

export function Timeline({
  events,
  cursor,
  playing,
  speed,
  live,
  onSeek,
  onPlay,
  onPause,
  onSpeed,
}: {
  events: readonly TaiyiEvent[];
  cursor: number;
  playing: boolean;
  speed: number;
  live: boolean;
  onSeek(n: number): void;
  onPlay(): void;
  onPause(): void;
  onSpeed(s: number): void;
}) {
  const current = events[cursor - 1];
  const info = current ? kindInfo(current.kind) : undefined;
  return (
    <footer className="timeline">
      <div className="controls">
        {!live && (
          <button className="play" onClick={playing ? onPause : onPlay}>
            {playing ? '❚❚' : '▶'}
          </button>
        )}
        <button onClick={() => onSeek(cursor - 1)} disabled={cursor <= 1}>
          ◀
        </button>
        <button onClick={() => onSeek(cursor + 1)} disabled={cursor >= events.length}>
          ▶|
        </button>
        {!live && (
          <select value={speed} onChange={(e) => onSpeed(Number(e.target.value))}>
            {[0.5, 1, 2, 4].map((s) => (
              <option key={s} value={s}>
                {s}×
              </option>
            ))}
          </select>
        )}
        <span className="now">
          {current && info ? (
            <>
              <span className="seq">#{current.seq}</span> <b className={`tone-${info.tone}`}>{info.zh}</b> <em>{info.en}</em> <span className="desc">{describe(current)}</span>
            </>
          ) : (
            '—'
          )}
        </span>
        <span className="count">
          {cursor}/{events.length}
          {live && ' · live'}
        </span>
      </div>
      <div className="ticks" onClick={(e) => {
        const rect = (e.currentTarget as HTMLDivElement).getBoundingClientRect();
        onSeek(Math.round(((e.clientX - rect.left) / rect.width) * events.length));
      }}>
        {events.map((e, i) => (
          <span key={e.seq} className={`tick tone-${kindInfo(e.kind).tone} ${i < cursor ? 'past' : ''} ${e.kind.startsWith('s.') ? 'sline' : ''}`} title={`#${e.seq} ${e.kind} ${describe(e)}`} />
        ))}
        <span className="cursor" style={{ left: `${events.length ? (cursor / events.length) * 100 : 0}%` }} />
      </div>
    </footer>
  );
}
