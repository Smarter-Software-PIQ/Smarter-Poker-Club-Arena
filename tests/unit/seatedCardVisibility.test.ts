/**
 * Is a seated card on screen (2026-12-31): the quarter-minute clock runs only
 * while one is, in a visible tab.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  fastRefreshWanted,
  observeSeatedCard,
  resetSeatedCardVisibilityForTests,
  watchSeatedCardsOnScreen,
} from '../../src/lib/seatedCardVisibility';

afterEach(() => {
  resetSeatedCardVisibilityForTests();
  vi.unstubAllGlobals();
});

describe('fastRefreshWanted', () => {
  it('needs a visible card and a visible tab', () => {
    expect(fastRefreshWanted(1, true)).toBe(true);
    expect(fastRefreshWanted(0, true)).toBe(false);
    expect(fastRefreshWanted(3, false)).toBe(false);
  });
});

describe('observeSeatedCard', () => {
  it('without IntersectionObserver nothing is ever on screen', () => {
    vi.stubGlobal('IntersectionObserver', undefined);
    const heard = vi.fn();
    watchSeatedCardsOnScreen(heard);
    observeSeatedCard(document.createElement('button'))();
    expect(heard.mock.calls).toEqual([[false]]);
  });

  it('says when the first card comes on screen and when the last one leaves', () => {
    let fire!: (entries: { target: Element; isIntersecting: boolean }[]) => void;
    const unobserve = vi.fn();
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(callback: typeof fire) {
          fire = callback;
        }
        observe() {}
        unobserve = unobserve;
        disconnect() {}
      }
    );
    const heard = vi.fn();
    watchSeatedCardsOnScreen(heard);
    const one = document.createElement('button');
    const two = document.createElement('button');
    const offOne = observeSeatedCard(one);
    const offTwo = observeSeatedCard(two);
    fire([
      { target: one, isIntersecting: true },
      { target: two, isIntersecting: true },
    ]);
    fire([{ target: one, isIntersecting: false }]);
    // A card that unmounts while on screen stops counting.
    offTwo();
    offOne();
    expect(heard.mock.calls).toEqual([[false], [true], [false]]);
    expect(unobserve).toHaveBeenCalledTimes(2);
  });
});
