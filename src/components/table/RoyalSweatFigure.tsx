import React from 'react';
import { useDeckStyle } from '../../hooks/useDeckStyle';
import { decodedCardImageUrl } from '../../utils/deckWarmer';
import { getCardImagePath, type DeckStyle } from './CardImage';

/**
 * The royal of the river sweat: the standard figure's robe, turned over so its
 * full right side stands at the peeled edge (Dan 2027-01-01). Jack, Queen and
 * King all show this one picture, so it never takes the card. The head, letter
 * and suit are cut away and the robe's own suit marks are covered: nothing here
 * says which royal it is, and nothing can be read as a pip.
 */
export function RoyalSweatFigure({ deckStyle }: { deckStyle?: DeckStyle }) {
  const preferred = useDeckStyle();
  const clip = React.useId();
  const [failed, setFailed] = React.useState(false);
  const path = getCardImagePath({ rank: 'K', suit: 's' }, deckStyle ?? preferred) ?? '';
  return (
    <svg className="river-peel__court" viewBox="0 0 100 140" focusable="false">
      <clipPath id={clip}>
        <path d="M0 79 36 77 38 75.6Q61 83.5 83.6 74.6L100 84V140H0Z" />
      </clipPath>
      <g transform="translate(147 -66.3) scale(-1.5 1.5)" clipPath={`url(#${clip})`}>
        <image
          href={failed ? path.replace(/\.webp$/, '.png') : decodedCardImageUrl(path)}
          width="100"
          height="140"
          preserveAspectRatio="none"
          onError={() => setFailed(true)}
        />
        <path d="M82.5 76.6 91.5 80.8V132H82.5Z" fill="#23478a" />
        {/* A braid covers the band's suit marks; studs there read as pips. */}
        <g stroke="#0b0b0b" strokeWidth="0.7" strokeLinejoin="round">
          <path d="M84.4 77.4 89.6 80V132.6H84.4Z" fill="#e8921c" />
          <path d="M87 78.7V132.6" fill="none" />
          {Array.from({ length: 9 }, (_, i) => (
            <path
              key={i}
              d={`M84.4 ${82 + i * 5.8} 87 ${86 + i * 5.8} 89.6 ${82 + i * 5.8}`}
              fill="none"
            />
          ))}
          <path d="M38 75.6Q61 83.5 83.6 74.6L82.2 81.8Q61 92 42.6 82.6Z" fill="#23478a" />
        </g>
        <path d="M40.6 79.4Q61 88 82.9 78.4" fill="none" stroke="white" strokeWidth="1" />
      </g>
    </svg>
  );
}
