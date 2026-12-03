import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import {
  ProtocolError,
  parseEvent,
  parsePayload,
  type EventDraft,
  type EventKind,
  type TaiyiEvent,
} from '@taiyi/protocol';

export type EventHandler = (event: TaiyiEvent) => void;
export type Unsubscribe = () => void;

/**
 * The dojo's event log. Append-only: there is no way to modify or delete an event.
 * Every append is validated against the protocol before it is stored.
 */
export interface EventLog {
  readonly runId: string;
  append<K extends EventKind>(draft: EventDraft<K>): TaiyiEvent<K>;
  read(from?: number): TaiyiEvent[];
  /** Replays events with seq >= from, then streams live events. No gaps, no duplicates. */
  subscribe(from: number, handler: EventHandler): Unsubscribe;
  readonly lastSeq: number;
}

export interface LogOptions {
  now?: () => string;
}

/** Time-sortable run id: base36 millis + random suffix. */
export function newRunId(now: number = Date.now()): string {
  return `${now.toString(36).padStart(9, '0')}-${randomBytes(4).toString('hex')}`;
}

export class MemoryEventLog implements EventLog {
  protected readonly events: TaiyiEvent[] = [];
  private readonly handlers = new Set<EventHandler>();
  private readonly now: () => string;

  constructor(
    readonly runId: string,
    options: LogOptions = {},
  ) {
    this.now = options.now ?? (() => new Date().toISOString());
  }

  get lastSeq(): number {
    return this.events.length;
  }

  append<K extends EventKind>(draft: EventDraft<K>): TaiyiEvent<K> {
    const payload = parsePayload(draft.kind, draft.payload);
    const event = {
      seq: this.events.length + 1,
      runId: this.runId,
      ts: this.now(),
      kind: draft.kind,
      actor: draft.actor,
      ...(draft.taskId !== undefined ? { taskId: draft.taskId } : {}),
      ...(draft.causedBy !== undefined ? { causedBy: draft.causedBy } : {}),
      payload,
    } as TaiyiEvent<K>;
    const stored = event as unknown as TaiyiEvent;
    this.persist(stored);
    this.events.push(stored);
    for (const h of [...this.handlers]) {
      try {
        h(stored);
      } catch {
        // A broken subscriber must never break the log.
      }
    }
    return event;
  }

  /** Hook for durable logs. Must throw if the event could not be stored. */
  protected persist(_event: TaiyiEvent): void {}

  read(from = 1): TaiyiEvent[] {
    return this.events.slice(Math.max(0, from - 1));
  }

  subscribe(from: number, handler: EventHandler): Unsubscribe {
    // append() is synchronous, so nothing can be appended between the replay and the registration.
    for (const e of this.read(from)) handler(e);
    // `from` may point past the current end; live events below it must not be delivered either.
    const live: EventHandler = (e) => {
      if (e.seq >= from) handler(e);
    };
    this.handlers.add(live);
    return () => {
      this.handlers.delete(live);
    };
  }
}

export const EVENTS_FILE = 'events.jsonl';

/** A log whose every event is written (and fsync'ed) to `<dir>/events.jsonl` before subscribers see it. */
export class JsonlEventLog extends MemoryEventLog {
  private readonly file: string;

  constructor(
    readonly dir: string,
    runId: string,
    options: LogOptions = {},
  ) {
    super(runId, options);
    mkdirSync(dir, { recursive: true });
    this.file = join(dir, EVENTS_FILE);
  }

  protected override persist(event: TaiyiEvent): void {
    const fd = openSync(this.file, 'a');
    try {
      writeSync(fd, JSON.stringify(event) + '\n');
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  }
}

export class LogLoadError extends Error {
  constructor(
    message: string,
    readonly line: number,
  ) {
    super(message);
    this.name = 'LogLoadError';
  }
}

/** Load and validate a run's events.jsonl. Rejects unparsable lines and non-contiguous seq numbers. */
export function loadRun(dir: string): { runId: string; events: TaiyiEvent[] } {
  const text = readFileSync(join(dir, EVENTS_FILE), 'utf8');
  const lines = text.split('\n');
  const events: TaiyiEvent[] = [];
  let runId = '';
  lines.forEach((line, i) => {
    const lineNo = i + 1;
    if (line.trim() === '') return;
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch {
      throw new LogLoadError(`line ${lineNo}: not valid JSON`, lineNo);
    }
    let ev: TaiyiEvent;
    try {
      ev = parseEvent(raw);
    } catch (e) {
      const msg = e instanceof ProtocolError ? e.message : String(e);
      throw new LogLoadError(`line ${lineNo}: ${msg}`, lineNo);
    }
    const expected = events.length + 1;
    if (ev.seq !== expected) {
      throw new LogLoadError(`line ${lineNo}: expected seq ${expected}, found ${ev.seq}`, lineNo);
    }
    if (runId === '') runId = ev.runId;
    else if (ev.runId !== runId) throw new LogLoadError(`line ${lineNo}: runId changed to ${ev.runId}`, lineNo);
    events.push(ev);
  });
  if (events.length === 0) throw new LogLoadError('log is empty', 1);
  return { runId, events };
}

/** A read-only log over loaded events (for replay and serving finished runs). */
export class FrozenEventLog extends MemoryEventLog {
  constructor(runId: string, events: TaiyiEvent[]) {
    super(runId);
    this.events.push(...events);
  }
  override append<K extends EventKind>(_draft: EventDraft<K>): TaiyiEvent<K> {
    throw new Error('this log is read-only (replay)');
  }
}
