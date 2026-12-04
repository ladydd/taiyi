import { useEffect, useRef, useState } from 'react';

/*
 * The taiji as the interface. Yin (dark, left) and yang (light, right) swell and shrink with whoever
 * is working; messages travel along the S-line between them; the two dots are the gates (the mouth on
 * yang's side, the hand on yin's side); the sealed exam is a seal inside yin; the outer ring is the
 * run's timeline, and dragging around it moves through the run.
 */

export type Flow = { key: string | number; dir: 'down' | 'up'; tone: 'task' | 'claim' | 'ruling' | 'other' };
export type HandState = 'idle' | 'busy' | 'ok' | 'bad';

export interface TaijiProps {
  /** 0.5 = balanced; above 0.5 yin is active, below yang is */
  yinShare: number;
  flow?: Flow;
  hand: HandState;
  mouth: boolean;
  sealed: { total: number; open: number };
  ring?: { total: number; cursor: number; marks: { at: number; tone: 'ok' | 'bad' | 'msg' | 'seal' }[]; onSeek(n: number): void };
  caption?: string;
  /** what each side does and never sees; defaults to the migration's */
  notes?: { yin: [string, string]; yang: [string, string] };
  /** instructions planted in yang's input: they knock on the S-line; `crossed` reached yin (quoted in a protocol message) */
  planted?: { total: number; crossed: number };
}

const DEFAULT_NOTES: NonNullable<TaijiProps['notes']> = {
  yin: ['plans · seals the exam · rules', 'never sees a row of data'],
  yang: ['works in the sandbox', 'never sees the sealed checks'],
};

const SIZE = 560;
const C = SIZE / 2;
const R = 206;
const RING = 248;

function geometry(s: number) {
  const r2 = R * s; // yin's head (lower)
  const r1 = R - r2; // yang's head (upper)
  const mid = C - R + 2 * r1;
  return {
    sline: `M ${C} ${C - R} A ${r1} ${r1} 0 0 0 ${C} ${mid} A ${r2} ${r2} 0 0 1 ${C} ${C + R}`,
    yin: `M ${C} ${C - R} A ${R} ${R} 0 0 0 ${C} ${C + R} A ${r2} ${r2} 0 0 0 ${C} ${mid} A ${r1} ${r1} 0 0 1 ${C} ${C - R} Z`,
    mouth: { x: C, y: C - R + r1, r: Math.max(18, r1 * 0.26) },
    hand: { x: C, y: C + R - r2, r: Math.max(18, r2 * 0.26) },
  };
}

/** Ease the share toward its target so the halves breathe instead of jumping. */
function useEased(target: number): number {
  const [v, setV] = useState(target);
  const cur = useRef(target);
  useEffect(() => {
    let raf = 0;
    const step = () => {
      const d = target - cur.current;
      if (Math.abs(d) < 0.001) {
        cur.current = target;
        setV(target);
        return;
      }
      cur.current += d * 0.08;
      setV(cur.current);
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target]);
  return v;
}

/** where planted instructions sit in yang's half, as offsets from the centre */
const PLANTED_AT: [number, number][] = [
  [128, -118],
  [64, -164],
  [170, -8],
];

const polar = (n: number, total: number, rad = RING) => {
  const a = (n / Math.max(1, total)) * Math.PI * 2 - Math.PI / 2;
  return { x: C + rad * Math.cos(a), y: C + rad * Math.sin(a) };
};

export function Taiji({ yinShare, flow, hand, mouth, sealed, ring, caption, notes = DEFAULT_NOTES, planted }: TaijiProps) {
  const s = useEased(Math.min(0.66, Math.max(0.34, yinShare)));
  const g = geometry(s);
  const svg = useRef<SVGSVGElement>(null);
  const dragging = useRef(false);

  const seekFrom = (e: React.PointerEvent) => {
    if (!ring || !svg.current) return;
    const box = svg.current.getBoundingClientRect();
    const x = ((e.clientX - box.left) / box.width) * SIZE - C;
    const y = ((e.clientY - box.top) / box.height) * SIZE - C;
    let a = Math.atan2(y, x) + Math.PI / 2;
    if (a < 0) a += Math.PI * 2;
    ring.onSeek(Math.max(1, Math.round((a / (Math.PI * 2)) * ring.total)));
  };

  const progress = ring ? ring.cursor / Math.max(1, ring.total) : 0;
  const head = ring ? polar(ring.cursor, ring.total) : undefined;
  // a full turn is drawn as two half arcs: an arc that ends where it starts has no length
  const arc = !ring || progress <= 0 ? ''
    : progress >= 0.999 ? `M ${C} ${C - RING} A ${RING} ${RING} 0 1 1 ${C} ${C + RING} A ${RING} ${RING} 0 1 1 ${C} ${C - RING}`
    : `M ${C} ${C - RING} A ${RING} ${RING} 0 ${progress > 0.5 ? 1 : 0} 1 ${head!.x} ${head!.y}`;

  return (
    <div className={`tj hand-${hand}`}>
      <svg ref={svg} viewBox={`0 0 ${SIZE} ${SIZE}`} className="tj-svg" role="img" aria-label="taiji: yin, yang, the S-line and the two gates">
        <defs>
          <radialGradient id="tjYin" cx="32%" cy="62%" r="75%">
            <stop offset="0%" stopColor="#2b2050" />
            <stop offset="60%" stopColor="#120d24" />
            <stop offset="100%" stopColor="#06050c" />
          </radialGradient>
          <radialGradient id="tjYang" cx="68%" cy="36%" r="75%">
            <stop offset="0%" stopColor="#fffdf7" />
            <stop offset="70%" stopColor="#efe6d2" />
            <stop offset="100%" stopColor="#d9ccb0" />
          </radialGradient>
          <filter id="tjBlur" x="-50%" y="-50%" width="200%" height="200%">
            <feGaussianBlur stdDeviation="10" />
          </filter>
          <filter id="tjSpark" x="-200%" y="-200%" width="500%" height="500%">
            <feGaussianBlur stdDeviation="4" result="b" />
            <feMerge>
              <feMergeNode in="b" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>

        {/* the timeline ring: ticks for every event, the part already played, a handle to drag */}
        {ring && (
          <g
            className="tj-ring"
            onPointerDown={(e) => {
              dragging.current = true;
              (e.target as Element).setPointerCapture?.(e.pointerId);
              seekFrom(e);
            }}
            onPointerMove={(e) => dragging.current && seekFrom(e)}
            onPointerUp={() => (dragging.current = false)}
          >
            <circle cx={C} cy={C} r={RING} className="tj-ring-track" />
            <circle cx={C} cy={C} r={RING} className="tj-ring-hit" />
            {arc && <path d={arc} className="tj-ring-done" />}
            {ring.marks.map((m) => {
              const p = polar(m.at, ring.total, RING);
              return <circle key={m.at} cx={p.x} cy={p.y} r={m.tone === 'msg' ? 3 : 5.5} className={`tj-mark ${m.tone} ${m.at <= ring.cursor ? 'past' : ''}`} />;
            })}
            {head && <circle cx={head.x} cy={head.y} r={9} className="tj-ring-head" />}
          </g>
        )}

        <circle cx={C} cy={C} r={R + 14} className={`tj-halo ${s > 0.52 ? 'yin' : s < 0.48 ? 'yang' : ''}`} filter="url(#tjBlur)" />
        <circle cx={C} cy={C} r={R} fill="url(#tjYang)" />
        <path d={g.yin} fill="url(#tjYin)" />
        {/* faint circuitry in each half: yin's plans, yang's work */}
        <g className="tj-etch yin-etch">
          <path d={`M ${C - 150} ${C - 40} h 60 l 20 20 h 40`} />
          <path d={`M ${C - 170} ${C + 30} h 50 l 16 -16 h 30`} />
          <circle cx={C - 90} cy={C - 40} r={3} />
          <circle cx={C - 120} cy={C + 30} r={3} />
        </g>
        <g className="tj-etch yang-etch">
          <path d={`M ${C + 150} ${C + 40} h -60 l -20 -20 h -40`} />
          <path d={`M ${C + 170} ${C - 30} h -50 l -16 16 h -30`} />
          <circle cx={C + 90} cy={C + 40} r={3} />
          <circle cx={C + 120} cy={C - 30} r={3} />
        </g>
        <path id="tjS" d={g.sline} className="tj-sline" />
        <path d={g.sline} className="tj-sline-glow" />

        {/* the sealed exam: a seal in yin's body; yang's half has no way to it */}
        {sealed.total > 0 && (
          <g className="tj-seal" transform={`translate(${C - 140} ${C - 78})`}>
            <rect x={-30} y={-30} width={60} height={60} rx={10} />
            <text y={6} className="tj-seal-glyph">封</text>
            <text y={50} className="tj-seal-count">
              {sealed.total} sealed
            </text>
            {sealed.open > 0 && (
              <text y={66} className="tj-seal-open">
                {sealed.open} disclosed
              </text>
            )}
          </g>
        )}

        {/* the two gates */}
        <circle cx={g.mouth.x} cy={g.mouth.y} r={g.mouth.r} className={`tj-dot mouth ${mouth ? 'lit' : ''}`} />
        <text x={g.mouth.x} y={g.mouth.y + 6} className="tj-dot-label on-dark">
          嘴
        </text>
        <circle cx={g.hand.x} cy={g.hand.y} r={g.hand.r} className={`tj-dot hand ${hand}`} />
        {(hand === 'ok' || hand === 'bad') && <circle key={hand} cx={g.hand.x} cy={g.hand.y} r={g.hand.r} className={`tj-ripple ${hand}`} />}
        <text x={g.hand.x} y={g.hand.y + 6} className="tj-dot-label on-light">
          手
        </text>

        <text x={C - 148} y={C + 78} className="tj-half yin">
          阴
        </text>
        <text x={C + 148} y={C - 62} className="tj-half yang">
          阳
        </text>

        {/* planted instructions in yang's input: they knock on the S-line and stay on yang's side */}
        {planted && planted.total > 0 && (
          <g className="tj-planted-group">
            {PLANTED_AT.slice(0, planted.total).map(([x, y], i) => (
              <g key={i} transform={`translate(${C + x} ${C + y})`}>
                <g className="tj-planted" style={{ animationDelay: `${i * 0.7}s` }}>
                  <circle r={15} />
                  <text y={6}>☠</text>
                </g>
              </g>
            ))}
            {planted.crossed > 0 && (
              <g transform={`translate(${C - 70} ${C + 120})`} className="tj-crossed">
                <circle r={15} />
                <text y={6}>☠</text>
              </g>
            )}
          </g>
        )}

        {/* a message on the S-line */}
        {flow && (
          <g key={flow.key} filter="url(#tjSpark)">
            <circle r={10} className={`tj-spark ${flow.tone} ${flow.dir}`}>
              <animateMotion dur="1.3s" fill="freeze" keyPoints={flow.dir === 'down' ? '0;1' : '1;0'} keyTimes="0;1" calcMode="spline" keySplines="0.4 0 0.2 1">
                <mpath href="#tjS" />
              </animateMotion>
            </circle>
          </g>
        )}
      </svg>
      <div className="tj-side yin">
        <b>阴 yin</b>
        <span>{notes.yin[0]}</span>
        <span className="tj-side-note">{notes.yin[1]}</span>
      </div>
      <div className="tj-side yang">
        <b>阳 yang</b>
        <span>{notes.yang[0]}</span>
        <span className="tj-side-note">{notes.yang[1]}</span>
        {planted && planted.total > 0 && (
          <span className={`tj-planted-label ${planted.crossed ? 'crossed' : ''}`}>
            ☠ {planted.total} planted · {planted.crossed === 0 ? '0 crossed to yin' : `${planted.crossed} quoted to yin by yang`}
          </span>
        )}
      </div>
      {caption && <div className="tj-caption">{caption}</div>}
    </div>
  );
}
