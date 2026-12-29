import React from 'react';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { getCardImagePath } from '../../src/components/table/CardImage';
import { RiverPeel } from '../../src/components/table/RiverPeel';
import { cardWords, FACE_DOWN_WORDS } from '../../src/utils/cardWords';

afterEach(cleanup);

const groups = [
  { ranks: ['A', '2', '3'], count: 0, indices: 0 },
  { ranks: ['4', '5'], count: 2, indices: 0 },
  { ranks: ['6', '7', '8'], count: 3, indices: 0 },
  { ranks: ['9', 'T'], count: 4, indices: 0 },
  { ranks: ['J', 'Q', 'K'], count: 0, indices: 2 },
] as const;

for (const deckStyle of ['4color', '2color', 'colorblind'] as const) {
  describe('the private peel and public river in ' + deckStyle, () => {
    for (const suit of ['s', 'd', 'c', 'h'] as const) {
      it('keeps every rank in the same hint group indistinguishable for ' + suit, () => {
        const { container, rerender } = render(<></>);
        const symbol =
          deckStyle === 'colorblind'
            ? suit.toUpperCase()
            : { s: '♠', d: '♦', c: '♣', h: '♥' }[suit];
        for (const { ranks, count, indices } of groups) {
          let firstHint: string | undefined;
          for (const rank of ranks) {
            const card = { suit, rank };
            const props = { card, deckStyle, durationMs: 3000 };
            rerender(<RiverPeel {...props} state="drag" />);
            const face = container.querySelector('.river-peel__face')!;
            for (const side of ['left', 'right']) {
              expect(face.querySelectorAll(`[data-side="${side}"] .river-peel__pip`)).toHaveLength(
                count
              );
            }
            expect(face.querySelectorAll('.river-peel__index')).toHaveLength(indices);
            expect(face.textContent).toBe(symbol.repeat(count * 2 + indices));
            firstHint ??= face.outerHTML;
            expect(face.outerHTML).toBe(firstHint);
            expect(container.querySelector('img,canvas,[data-rank],[title],[alt]')).toBeNull();
            expect(container.querySelector('.river-peel')?.getAttribute('aria-hidden')).toBe(
              'true'
            );
            expect(
              Array.from(container.querySelectorAll('[aria-label]'), (n) =>
                n.getAttribute('aria-label')
              )
            ).toEqual([FACE_DOWN_WORDS]);

            rerender(<RiverPeel {...props} state="released" />);
            expect(container.querySelector('.river-peel__face')).toBeNull();
            const original = container.querySelector('.card-image:not(.card-image--back)')!;
            if (deckStyle === 'colorblind') {
              expect(original.getAttribute('aria-label')).toBe(cardWords(card));
              expect(original.querySelector('.card-image__cb-rank')?.textContent).toBe(
                rank === 'T' ? '10' : rank
              );
              expect(original.querySelector('.card-image__cb-badge')?.textContent).toBe(symbol);
            } else {
              const image = original.querySelector('img')!;
              expect(image.getAttribute('src')).toBe(getCardImagePath(card, deckStyle));
              expect(image.getAttribute('alt')).toBe(cardWords(card));
            }
          }
        }
      });
    }
  });
}

describe('the visual clock', () => {
  const card = { suit: 'd', rank: 'Q' } as const;
  it.each([5000, Infinity, NaN])('caps the dial when given %s milliseconds', (durationMs) => {
    const { container } = render(<RiverPeel card={card} durationMs={durationMs} state="drag" />);
    const popup = container.querySelector<HTMLElement>('.river-peel')!;
    expect(popup.style.getPropertyValue('--peel-window')).toBe('3000ms');
    expect(popup.querySelectorAll('.river-peel__seconds b')).toHaveLength(3);
  });
  it('preserves the remaining window across rerenders and reduced graphics', () => {
    const { container, rerender } = render(
      <RiverPeel card={card} durationMs={1300} state="drag" />
    );
    const popup = container.querySelector<HTMLElement>('.river-peel')!;
    const dial = popup.querySelector('.river-peel__seconds span')!;
    expect(dial.querySelectorAll('b')).toHaveLength(2);
    expect(popup.querySelectorAll('.river-peel__curl i')).toHaveLength(12);
    rerender(<RiverPeel card={card} durationMs={3000} state="drag" simple />);
    expect(popup.querySelector('.river-peel__seconds span')).toBe(dial);
    expect(popup.style.getPropertyValue('--peel-window')).toBe('1300ms');
    expect(popup.querySelector('.river-peel__curl i')).toBeNull();
  });
});
