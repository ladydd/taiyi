import type { TaiyiEvent } from '@taiyi/protocol';
import { currentPhase, isSLine, kindInfo } from '../lib/events';

/*
 * The taiji. Black (yin) = left half + lower head; white (yang) = right half + upper head.
 * The S-line between them is the protocol. The white dot inside yin is the hand (verify);
 * the black dot inside yang is the mouth (assess / review). Messages travel along the S-line.
 */

const C = 200;
const R = 170;
const r = R / 2;
const S_LINE = `M ${C} ${C - R} A ${r} ${r} 0 0 0 ${C} ${C} A ${r} ${r} 0 0 1 ${C} ${C + R}`;
const YIN = `M ${C} ${C - R} A ${R} ${R} 0 0 0 ${C} ${C + R} A ${r} ${r} 0 0 0 ${C} ${C} A ${r} ${r} 0 0 1 ${C} ${C - R} Z`;
const HAND = { x: C, y: C + r }; // white dot in yin's head
const MOUTH = { x: C, y: C - r }; // black dot in yang's head

function recentGate(visible: readonly TaiyiEvent[]): { mouth?: boolean; hand?: 'ok' | 'bad' | 'neutral' } {
  const last = visible[visible.length - 1];
  if (!last) return {};
  if (last.kind === 'gate.assess' || last.kind === 'gate.review') return { mouth: true };
  if (last.kind === 'gate.verify') return { hand: last.payload.passed ? 'ok' : 'bad' };
  if (last.kind === 'gate.compare' || last.kind === 'gate.lint') return { hand: 'neutral' };
  return {};
}

export function TaijiStage({ visible }: { visible: readonly TaiyiEvent[] }) {
  const last = visible[visible.length - 1];
  const phase = currentPhase(visible);
  const gate = recentGate(visible);
  const moving = last && isSLine(last.kind) ? last : undefined;
  const info = moving ? kindInfo(moving.kind) : undefined;
  const down = info?.dir === 'down';

  return (
    <div className="stage">
      <svg viewBox="-16 -16 432 432" className="taiji" role="img" aria-label="taiji: yin, yang and the S-line protocol">
        <defs>
          <radialGradient id="yinGlow" cx="35%" cy="65%" r="70%">
            <stop offset="0%" stopColor="#2a1f45" />
            <stop offset="100%" stopColor="#07060d" />
          </radialGradient>
          <radialGradient id="yangGlow" cx="65%" cy="35%" r="70%">
            <stop offset="0%" stopColor="#fffaf0" />
            <stop offset="100%" stopColor="#e4dccb" />
          </radialGradient>
          <filter id="soft" x="-50%" y="-50%" width="200%" height="200%">
            <feGaussianBlur stdDeviation="6" />
          </filter>
        </defs>

        <circle cx={C} cy={C} r={R + 10} className={`halo ${phase.seat ?? ''}`} filter="url(#soft)" />
        <circle cx={C} cy={C} r={R} fill="url(#yangGlow)" className={phase.seat === 'yang' ? 'half active' : 'half'} />
        <path d={YIN} fill="url(#yinGlow)" className={phase.seat === 'yin' ? 'half active' : 'half'} />
        <path id="sline" d={S_LINE} className="sline" />

        {/* the two gates */}
        <circle cx={MOUTH.x} cy={MOUTH.y} r={22} className={`eye mouth ${gate.mouth ? 'lit' : ''}`} />
        <circle cx={HAND.x} cy={HAND.y} r={22} className={`eye hand ${gate.hand ? `lit ${gate.hand}` : ''}`} />
        <text x={MOUTH.x} y={MOUTH.y + 5} className="eye-label on-dark">嘴</text>
        <text x={HAND.x} y={HAND.y + 5} className="eye-label on-light">手</text>

        <text x={C - 98} y={C + 6} className="half-label yin">阴</text>
        <text x={C + 98} y={C + 6} className="half-label yang">阳</text>

        {/* a message on the S-line, restarted for every new S-line event */}
        {moving && (
          <g key={moving.seq}>
            <circle r={9} className={`spark ${down ? 'down' : 'up'}`}>
              <animateMotion dur="1.1s" fill="freeze" keyPoints={down ? '0;1' : '1;0'} keyTimes="0;1" calcMode="linear">
                <mpath href="#sline" />
              </animateMotion>
            </circle>
          </g>
        )}
      </svg>

      <div className="stage-caption">
        {moving && info ? (
          <div className={`msg ${down ? 'down' : 'up'}`} key={moving.seq}>
            <span className="msg-arrow">{down ? '阴 ═══▶ 阳' : '阴 ◀═══ 阳'}</span>
            <span className="msg-name">
              {info.zh} <em>{info.en}</em>
            </span>
          </div>
        ) : (
          <div className="msg idle">
            <span className="msg-name">
              {phase.zh} <em>{phase.en}</em>
            </span>
          </div>
        )}
        {/* the second line only adds something when a seat is at work: which one, on which model */}
        <div className="phase">{phase.seat ? `${phase.zh} · ${phase.model ?? ''}` : ''}</div>
      </div>
    </div>
  );
}
