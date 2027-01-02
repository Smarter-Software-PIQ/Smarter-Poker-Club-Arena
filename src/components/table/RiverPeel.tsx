import React from 'react';
import { ALL_IN_SQUEEZE_CEILING_MS } from '../../config/handCompletionSpec';
import { CardImage, CardBack, RiverPeelFace, type CardImageProps } from './CardImage';
import './RiverPeel.css';

interface RiverPeelProps extends Pick<CardImageProps, 'card' | 'deckStyle'> {
  cardBack?: string;
  state: 'drag' | 'released';
  durationMs: number;
  simple?: boolean;
}

// Sample a half-cylinder once. Each strip joins the next at its chord endpoint.
// Keep the strips' layout widths fixed while pulling and reversing. Scale the
// chord and its offset together so the edge stays joined at every radius.
const strips = 12;
const fold = Array.from({ length: strips }, (_, index) => {
  const angle = (Math.PI * index) / strips;
  const normal = angle + Math.PI / (2 * strips);
  const light = Math.max(0, Math.cos(normal - Math.PI * 0.63));
  const tone = Math.round(132 + light * 123);
  return (
    <i
      key={index}
      style={{
        width: `calc(${12 * Math.sin(Math.PI / (2 * strips))}cqw + 0.75px)`,
        transform: `translate3d(calc(var(--radius) * ${-Math.sin(angle)}), 0, calc(var(--radius) * ${1 - Math.cos(angle)})) rotateY(${Math.PI + normal}rad) scaleX(var(--curve))`,
        backgroundColor: index < strips / 2 ? '#173451' : `rgb(${tone - 12}, ${tone - 4}, ${tone})`,
      }}
    />
  );
});

// The side of a royal card (Dan 2027-01-01: "a true sweat for a face card should
// be showing the side of the Royalty card, not a pip"). Both long edges carry the
// robe, in the deck's own inks with one sash in the suit's colour, so the first
// sliver of a peel is paint. It is one drawing for Jack, Queen and King: never
// reference the true portrait, rank or deck URL until release, even at full drag.
const pleats = [14, 28, 41, 53, 64, 76, 87, 99, 112, 126];
const robe = (
  <g stroke="#0b0b0b" strokeWidth="0.9" strokeLinejoin="round">
    <path d="M13 9H36V131H13Z" fill="#b20000" />
    {pleats.map((y) => (
      <path key={y} d={`M13 70 30 ${y}`} />
    ))}
    <path
      d="M29 9 24 20 30 31 24 43 30 55 25 70 30 85 24 97 30 109 24 120 29 131H36V9Z"
      fill="#23478a"
    />
    <path d="M36 9H45V131H36Z" fill="#e8921c" />
    {Array.from({ length: 13 }, (_, i) => (
      <path key={i} d={`M36 ${13 + i * 9} 40.5 ${18 + i * 9} 45 ${13 + i * 9}`} fill="none" />
    ))}
    <path d="M13 63.5A6.5 6.5 0 0 1 13 76.5Z" fill="#e8921c" />
    <path d="M13 67A3 3 0 0 1 13 73Z" fill="#23478a" />
    <path d="M8 9H13V131H8Z" fill="currentColor" />
  </g>
);
const courtSide = (
  <svg className="river-peel__court" viewBox="0 0 100 140" focusable="false">
    {robe}
    <g transform="rotate(180 50 70)">{robe}</g>
  </svg>
);

// A visual countdown only. The table's hold deadline owns the reveal even if
// this portal is suspended or unmounted. A rerender must not restart the dial.
function Deadline({ durationMs }: { durationMs: number }) {
  const seconds = Math.ceil(durationMs / 1000);
  return (
    <>
      <svg className="river-peel__clock" viewBox="0 0 100 140" fill="none">
        <rect x="-2" y="-2" width="104" height="144" rx="8" pathLength="1" />
      </svg>
      <div className="river-peel__caption">
        Peel The River
        {/* The global reduced-motion rule shortens CSS time to 0.01ms.
            Keep the discrete digit changes on time, without interpolation. */}
        <span className="river-peel__seconds" data-motion="keep">
          <span
            style={{
              animationTimingFunction: `steps(${seconds}, end)`,
              animationDuration: `${seconds}s`,
              animationDelay: `${durationMs - seconds * 1000}ms`,
            }}
          >
            {Array.from({ length: seconds }, (_, i) => (
              <b key={i}>{seconds - i}s</b>
            ))}
          </span>
        </span>
      </div>
    </>
  );
}

export const RiverPeel = React.forwardRef<HTMLDivElement, RiverPeelProps>(function RiverPeel(
  { card, deckStyle, cardBack, state, durationMs, simple },
  ref
) {
  // A late snapshot can shorten the visual clock. A stale or malformed value
  // must never allocate arbitrary digits or advertise more time than the hand.
  const [windowMs] = React.useState(() =>
    Number.isFinite(durationMs)
      ? Math.max(1, Math.min(ALL_IN_SQUEEZE_CEILING_MS, durationMs))
      : ALL_IN_SQUEEZE_CEILING_MS
  );
  return (
    <div
      ref={ref}
      className="river-peel"
      aria-hidden="true"
      data-state={state}
      data-simple={simple || undefined}
      style={{ '--peel-window': windowMs + 'ms' } as React.CSSProperties}
    >
      <div className="river-peel__backdrop" aria-hidden="true" />
      <div className="river-peel__paper">
        {state === 'released' ? (
          <CardImage card={card} deckStyle={deckStyle} size="lg" loading="eager" />
        ) : (
          <>
            <RiverPeelFace card={card} deckStyle={deckStyle}>
              {courtSide}
            </RiverPeelFace>
          </>
        )}
        <div className="river-peel__cover">
          <CardBack size="lg" style={cardBack} />
        </div>
        <div className="river-peel__curl">{!simple && fold}</div>
        {state === 'released' && <div className="river-peel__bloom" aria-hidden="true" />}
      </div>
      <Deadline durationMs={windowMs} />
      <div className="river-peel__action">
        <span>Peel Right → Or Tap</span>
        <span>← Peel Left Or Tap</span>
        <span>← → Peel · Enter To Open</span>
      </div>
    </div>
  );
});
