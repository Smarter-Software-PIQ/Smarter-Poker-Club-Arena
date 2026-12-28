import React from 'react';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { getCardImagePath } from '../../src/components/table/CardImage';
import { RiverPeel } from '../../src/components/table/RiverPeel';

afterEach(cleanup);
describe('the private peel and the public river', () => {
  for (const suit of ['s', 'd', 'c', 'h'] as const) {
    it('shows only matching side hints until release for ' + suit, () => {
      const view = render(<></>);
      for (const rank of [
        'A',
        '2',
        '3',
        '4',
        '5',
        '6',
        '7',
        '8',
        '9',
        'T',
        'J',
        'Q',
        'K',
      ] as const) {
        const card = { suit, rank };
        const props = { card, deckStyle: '4color' as const, durationMs: 3000 };
        view.rerender(<RiverPeel {...props} state="drag" />);
        const face = view.container.querySelector('.river-peel__face')!;
        const symbol = { s: '♠', d: '♦', c: '♣', h: '♥' }[suit];
        const count = '45'.includes(rank)
          ? 2
          : '678'.includes(rank)
            ? 3
            : '9T'.includes(rank)
              ? 4
              : 0;
        const indices = 'JQK'.includes(rank) ? 2 : 0;
        for (const side of ['left', 'right']) {
          expect(face.querySelectorAll(`[data-side="${side}"] .river-peel__pip`)).toHaveLength(
            count
          );
        }
        expect(face.querySelectorAll('.river-peel__index')).toHaveLength(indices);
        expect(face.textContent).toBe(symbol.repeat(count * 2 + indices));
        expect(face.querySelector('img')).toBeNull();
        view.rerender(<RiverPeel {...props} state="released" />);
        expect(view.container.querySelector('.river-peel__face')).toBeNull();
        expect(
          view.container
            .querySelector('.card-image:not(.card-image--back) img')
            ?.getAttribute('src')
        ).toBe(getCardImagePath(card, '4color'));
      }
    });
  }
});
