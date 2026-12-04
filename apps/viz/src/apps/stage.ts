import type { TaiyiEvent } from '@taiyi/protocol';
import type { Flow } from './migrate/Taiji';

/*
 * What the taiji stage reads from an event stream, shared by both applications: which way a message
 * travels along the S-line, and the marks on the timeline ring.
 */

export function flowOf(e: TaiyiEvent | undefined): Flow | undefined {
  if (!e) return undefined;
  switch (e.kind) {
    case 's.task.dispatch':
      return { key: e.seq, dir: 'down', tone: 'task' };
    case 's.ruling':
    case 's.amend':
      return { key: e.seq, dir: 'down', tone: 'ruling' };
    case 's.task.delivery':
      return { key: e.seq, dir: 'up', tone: 'claim' };
    case 's.dissent':
    case 's.tripwire':
    case 's.challenge':
      return { key: e.seq, dir: 'up', tone: 'other' };
    default:
      return undefined;
  }
}

export function ringMarks(events: readonly TaiyiEvent[]): { at: number; tone: 'ok' | 'bad' | 'msg' | 'seal' }[] {
  return events
    .map((e, i) => ({ at: i + 1, e }))
    .filter(({ e }) => e.kind === 'gate.verify' || e.kind === 'exam.sealed' || e.kind.startsWith('s.'))
    .map(({ at, e }) => ({ at, tone: e.kind === 'gate.verify' ? (e.payload.passed ? ('ok' as const) : ('bad' as const)) : e.kind === 'exam.sealed' ? ('seal' as const) : ('msg' as const) }));
}

/** The seat that is working at the end of these events, if any. */
export function workingSeat(events: readonly TaiyiEvent[]): 'yin' | 'yang' | undefined {
  const last = [...events].reverse().find((e): e is TaiyiEvent<'seat.invoked'> => e.kind === 'seat.invoked');
  return last && !events.slice(events.indexOf(last)).some((e) => e.kind === 'seat.disposed') ? last.payload.seat : undefined;
}
