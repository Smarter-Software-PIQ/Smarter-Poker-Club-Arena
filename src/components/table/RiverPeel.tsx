import React from 'react';
import { CardImage, CardBack, RiverPeelFace, type CardImageProps } from './CardImage';
import './RiverPeel.css';

interface RiverPeelProps extends Pick<CardImageProps, 'card' | 'deckStyle'> {
  cardBack?: string;
  state: 'drag' | 'released';
  durationMs: number;
  simple?: boolean;
}

// Sample a half-cylinder once. Each strip joins the next at its chord endpoint.
// Only the radius and the direction of the crease change while the finger moves.
// The first half turns away from the viewer, the second exposes the paper lining.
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
        width: `calc(var(--radius) * ${2 * Math.sin(Math.PI / (2 * strips))} + 0.75px)`,
        transform: `translate3d(calc(var(--radius) * ${-Math.sin(angle)}), 0, calc(var(--radius) * ${1 - Math.cos(angle)})) rotateY(${Math.PI + normal}rad)`,
        backgroundColor: index < strips / 2 ? '#173451' : `rgb(${tone - 12}, ${tone - 4}, ${tone})`,
      }}
    />
  );
});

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
  const [windowMs] = React.useState(() => Math.max(1, durationMs));
  return (
    <div
      ref={ref}
      className="river-peel"
      aria-hidden="true"
      data-state={state}
      data-simple={simple || undefined}
      style={{ '--peel-window': windowMs + 'ms' } as React.CSSProperties}
    >
      <div className="river-peel__paper">
        {state === 'released' ? (
          <CardImage card={card} deckStyle={deckStyle} size="lg" loading="eager" />
        ) : (
          <RiverPeelFace card={card} deckStyle={deckStyle} />
        )}
        <div className="river-peel__cover">
          <CardBack size="lg" style={cardBack} />
        </div>
        <div className="river-peel__curl">{!simple && fold}</div>
      </div>
      <Deadline durationMs={windowMs} />
      <div className="river-peel__action">
        <span>Peel Right → Or Tap</span>
        <span>← Peel Left Or Tap</span>
      </div>
    </div>
  );
});
