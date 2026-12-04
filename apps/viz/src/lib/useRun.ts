import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { parseEvent, isTerminal, type TaiyiEvent } from '@taiyi/protocol';
import { projectBoard, type Board } from '@taiyi/dojo/board';
import { dwellMs, parseRecording } from './events';

export interface Recording {
  id: string;
  file: string;
  title: string;
  title_en: string;
  blurb: string;
  blurb_en: string;
  real: boolean;
}

export type Source =
  /** startAt: open paused at this event count ('end' = the whole run); omitted = autoplay from the start */
  | { kind: 'recording'; recording: Recording; startAt?: number | 'end' }
  | { kind: 'live'; base: string; runId: string };

export interface RunState {
  events: TaiyiEvent[];
  /** number of events currently shown (0..events.length) */
  cursor: number;
  board: Board;
  visible: TaiyiEvent[];
  playing: boolean;
  speed: number;
  loading: boolean;
  error: string | null;
  live: boolean;
  setCursor(n: number): void;
  play(): void;
  pause(): void;
  setSpeed(s: number): void;
}

export async function loadIndex(): Promise<Recording[]> {
  const res = await fetch('./recordings/index.json');
  if (!res.ok) return [];
  return (await res.json()) as Recording[];
}

export function useRun(source: Source | null): RunState {
  const [events, setEvents] = useState<TaiyiEvent[]>([]);
  const [cursor, setCursorRaw] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const following = useRef(true);

  // load / subscribe
  useEffect(() => {
    setEvents([]);
    setCursorRaw(0);
    setError(null);
    following.current = true;
    if (!source) return;
    if (source.kind === 'recording') {
      let cancelled = false;
      setLoading(true);
      fetch(`./recordings/${source.recording.file}`)
        .then((r) => (r.ok ? r.text() : Promise.reject(new Error(`HTTP ${r.status}`))))
        .then((text) => {
          if (cancelled) return;
          const evs = parseRecording(text);
          setEvents(evs);
          if (source.startAt === undefined) {
            setCursorRaw(1);
            setPlaying(true);
          } else {
            setCursorRaw(source.startAt === 'end' ? evs.length : Math.max(1, Math.min(source.startAt, evs.length)));
            setPlaying(false);
          }
        })
        .catch((e: unknown) => !cancelled && setError(`could not load recording: ${e instanceof Error ? e.message : String(e)}`))
        .finally(() => !cancelled && setLoading(false));
      return () => {
        cancelled = true;
      };
    }
    // live: EventSource reconnects by itself and sends Last-Event-ID, which the server honours
    const es = new EventSource(`${source.base}/runs/${source.runId}/events`);
    const onEvent = (msg: MessageEvent<string>) => {
      try {
        const e = parseEvent(JSON.parse(msg.data));
        setEvents((prev) => (prev.length && prev[prev.length - 1]!.seq >= e.seq ? prev : [...prev, e]));
        if (isTerminal(e.kind)) es.close();
      } catch (err) {
        setError(`bad event from server: ${err instanceof Error ? err.message : String(err)}`);
      }
    };
    es.onmessage = onEvent;
    // the server names each SSE event after its kind
    const kinds = ['run.started', 'seat.invoked', 'seat.disposed', 'seat.output_invalid', 'exam.sealed', 's.task.dispatch', 'gate.assess', 's.dissent', 's.ruling',
      'yang.tool.call', 'yang.tool.result', 's.tripwire', 's.task.delivery', 'yang.exhausted', 'gate.verify', 'gate.review', 's.challenge', 's.amend',
      'gate.lint', 'gate.compare', 'yin.decision', 's.abort', 'dojo.violation', 'run.answer', 'run.finished', 'run.failed', 'run.aborted'];
    for (const k of kinds) es.addEventListener(k, onEvent as EventListener);
    es.onerror = () => {
      if (es.readyState === EventSource.CLOSED) setError(null);
    };
    setPlaying(false);
    return () => es.close();
  }, [source]);

  // live mode: follow the tail unless the user scrubbed back
  useEffect(() => {
    if (source?.kind === 'live' && following.current) setCursorRaw(events.length);
  }, [events, source]);

  // recording playback
  useEffect(() => {
    if (!playing || source?.kind !== 'recording') return;
    if (cursor >= events.length) {
      setPlaying(false);
      return;
    }
    const t = setTimeout(() => setCursorRaw((c) => Math.min(c + 1, events.length)), dwellMs(events[cursor - 1]) / speed);
    return () => clearTimeout(t);
  }, [playing, cursor, events, speed, source]);

  const setCursor = useCallback(
    (n: number) => {
      const c = Math.max(0, Math.min(n, events.length));
      following.current = c >= events.length;
      setCursorRaw(c);
    },
    [events.length],
  );

  const visible = useMemo(() => events.slice(0, cursor), [events, cursor]);
  const board = useMemo(() => projectBoard(visible), [visible]);

  return {
    events,
    cursor,
    board,
    visible,
    playing,
    speed,
    loading,
    error,
    live: source?.kind === 'live',
    setCursor,
    play: () => {
      if (cursor >= events.length) setCursorRaw(1);
      setPlaying(true);
    },
    pause: () => setPlaying(false),
    setSpeed,
  };
}

export async function startLiveRun(base: string, prompt: string, mode: 'dispatch-execute' | 'dual-execute'): Promise<string> {
  const res = await fetch(`${base}/runs`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt, mode }) });
  const body = (await res.json()) as { runId?: string; error?: string };
  if (!res.ok || !body.runId) throw new Error(body.error ?? `HTTP ${res.status}`);
  return body.runId;
}
