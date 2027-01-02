import React from 'react';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { getCardImagePath } from '../../src/components/table/CardImage';
import { placeRiver } from '../../src/components/table/riverLayout';
import { RiverPeel } from '../../src/components/table/RiverPeel';
import { cardWords, FACE_DOWN_WORDS } from '../../src/utils/cardWords';

afterEach(cleanup);

const groups = [
  { ranks: ['A', '2', '3'], count: 0, court: false },
  { ranks: ['4', '5'], count: 2, court: false },
  { ranks: ['6', '7', '8'], count: 3, court: false },
  { ranks: ['9', 'T'], count: 4, court: false },
  { ranks: ['J'], count: 0, court: true },
  { ranks: ['Q'], count: 0, court: true },
  { ranks: ['K'], count: 0, court: true },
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
        for (const { ranks, count, court } of groups) {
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
            // A royal card is swept as the deck's own single figure, unnamed (Dan 2027-01-01).
            const figures = container.querySelectorAll('.river-peel__court');
            expect(figures).toHaveLength(court ? 1 : 0);
            if (court) {
              expect(figures[0].getAttribute('alt')).toBe('');
              expect(figures[0].getAttribute('src')).toBe(
                getCardImagePath(card, deckStyle === 'colorblind' ? '4color' : deckStyle)
              );
            }
            expect(face.textContent).toBe(symbol.repeat(count * 2));
            const paper = container.querySelector('.river-peel__paper')!;
            firstHint ??= paper.outerHTML;
            expect(paper.outerHTML).toBe(firstHint);
            expect(
              container.querySelector(
                'img:not(.river-peel__court),canvas,[data-rank],[title],[alt]:not([alt=""])'
              )
            ).toBeNull();
            expect(container.querySelector('.river-peel')?.getAttribute('aria-hidden')).toBe(
              'true'
            );
            expect(
              Array.from(container.querySelectorAll('[aria-label]'), (n) =>
                n.getAttribute('aria-label')
              )
            ).toEqual([FACE_DOWN_WORDS]);

            rerender(<RiverPeel {...props} state="released" />);
            expect(container.querySelector('.river-peel__face, .river-peel__court')).toBeNull();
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

it('falls back to the PNG figure when the WebP is missing', () => {
  const card = { suit: 'd', rank: 'K' } as const;
  const { container } = render(
    <RiverPeel card={card} deckStyle="4color" durationMs={3000} state="drag" />
  );
  const figure = container.querySelector('.river-peel__court')!;
  fireEvent.error(figure);
  expect(figure.getAttribute('src')).toMatch(/diamonds_k\.png$/);
});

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
    expect(popup.querySelector('.river-peel__bloom')).toBeNull();
    rerender(<RiverPeel card={card} durationMs={3000} state="drag" simple />);
    expect(popup.querySelector('.river-peel__seconds span')).toBe(dial);
    expect(popup.style.getPropertyValue('--peel-window')).toBe('1300ms');
    expect(popup.querySelector('.river-peel__curl i')).toBeNull();
    rerender(<RiverPeel card={card} durationMs={3000} state="released" />);
    expect(popup.querySelector('.river-peel__bloom')).not.toBeNull();
  });
});

describe('private pop-up geometry', () => {
  it('leaves chat reachable and follows the felt through the body portal', () => {
    const tile = document.createElement('div');
    tile.dataset.feltTheme = 'jade_city';
    tile.getBoundingClientRect = () => new DOMRect(0, 0, 320, 500);
    const input = document.createElement('div');
    input.className = 'table-chat__input-container';
    input.getBoundingClientRect = () => new DOMRect(0, 340, 320, 160);
    tile.append(input);
    const popup = document.createElement('div');
    const host = document.createElement('div');
    expect(placeRiver(host, popup, tile)).toBe(true);
    expect(popup.dataset.felt).toBe('jade_city');
    const popupBottom = parseFloat(popup.style.top) + parseFloat(popup.style.width) * 0.7 + 54;
    expect(popupBottom).toBeLessThanOrEqual(340);
    // The spotlight tracks the card's vertically shifted center rather than staying at 50%/48%.
    expect(parseFloat(popup.style.getPropertyValue('--peel-spot-x'))).toBeCloseTo(50, 0);
    expect(parseFloat(popup.style.getPropertyValue('--peel-spot-y'))).toBeCloseTo(
      (parseFloat(popup.style.top) / 500) * 100,
      1
    );
    // When the entire usable tile becomes an action target, fail open.
    input.className = 'action-btn';
    input.getBoundingClientRect = () => new DOMRect(0, 0, 320, 500);
    expect(placeRiver(host, popup, tile)).toBe(false);
  });

  it('centers horizontally on the table across mobile portrait, desktop, and multi-table tiles even with board and pot in the middle', () => {
    const cases = [
      { name: 'mobile portrait', rect: new DOMRect(0, 0, 390, 844) },
      { name: 'mobile landscape', rect: new DOMRect(0, 0, 844, 390) },
      { name: 'desktop', rect: new DOMRect(0, 0, 1440, 900) },
      { name: 'multi-table right tile', rect: new DOMRect(720, 0, 720, 600) },
    ];
    for (const { name, rect } of cases) {
      const tile = document.createElement('div');
      tile.dataset.feltTheme = 'final_table';
      tile.getBoundingClientRect = () => rect;
      // Place 4 community cards and a pot directly in the center of the table —
      // previously this shoved the river card off to the left edge.
      const boardCenterX = rect.left + rect.width / 2;
      const boardCenterY = rect.top + rect.height / 2;
      for (let i = 0; i < 4; i++) {
        const cardEl = document.createElement('div');
        cardEl.className = 'community-cards__card';
        cardEl.getBoundingClientRect = () =>
          new DOMRect(boardCenterX - 100 + i * 52, boardCenterY - 36, 48, 68);
        tile.append(cardEl);
      }
      const pot = document.createElement('div');
      pot.className = 'pot-area';
      pot.getBoundingClientRect = () => new DOMRect(boardCenterX - 60, boardCenterY - 72, 120, 28);
      tile.append(pot);

      const popup = document.createElement('div');
      const host = document.createElement('div');
      host.getBoundingClientRect = () => new DOMRect(boardCenterX + 108, boardCenterY - 36, 48, 68);

      expect(placeRiver(host, popup, tile), name).toBe(true);
      const placedX = parseFloat(popup.style.left);
      const visibleLeft = Math.max(0, rect.left);
      const visibleTop = Math.max(0, rect.top);
      const visibleW = Math.min(window.innerWidth, rect.right) - visibleLeft;
      const visibleH = Math.min(window.innerHeight, rect.bottom) - visibleTop;
      const visibleCenterX = visibleLeft + visibleW / 2;
      expect(
        Math.abs(placedX - visibleCenterX),
        `${name}: centered horizontally`
      ).toBeLessThanOrEqual(1);
      // Spotlight backdrop stays strictly scoped to this tile's visible bounds.
      expect(parseFloat(popup.style.getPropertyValue('--peel-stage-w')), name).toBeCloseTo(
        visibleW,
        1
      );
      expect(parseFloat(popup.style.getPropertyValue('--peel-stage-h')), name).toBeCloseTo(
        visibleH,
        1
      );
    }
  });
});
