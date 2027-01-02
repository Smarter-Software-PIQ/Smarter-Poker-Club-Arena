import React from 'react';
import { ALL_IN_SQUEEZE_CEILING_MS } from '../../config/handCompletionSpec';
import { useDeckStyle } from '../../hooks/useDeckStyle';
import { decodedCardImageUrl } from '../../utils/deckWarmer';
import {
  CardImage,
  CardBack,
  RiverPeelFace,
  getCardImagePath,
  type CardImageProps,
} from './CardImage';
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

// A royal card is sweated as the card itself: the deck's own Jack, Queen or King,
// one full figure, with its corner letter and suit left blank (Dan 2027-01-01).
// Past the release threshold the whole card snaps in and the corner appears.
function RoyalFigure({ card, deckStyle }: Pick<CardImageProps, 'card' | 'deckStyle'>) {
  const preferred = useDeckStyle();
  // The colour-blind deck has no portraits; it borrows the four-colour ones.
  const path = getCardImagePath(card, deckStyle ?? preferred) ?? '';
  const [failed, setFailed] = React.useState(false);
  return (
    <img
      className="river-peel__court"
      alt=""
      draggable={false}
      decoding="sync"
      src={failed ? path.replace(/\.webp$/, '.png') : decodedCardImageUrl(path)}
      onError={() => setFailed(true)}
    />
  );
}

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
              <RoyalFigure card={card} deckStyle={deckStyle} />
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
