/**
 * LAW: the check that says "every bet is in its place" can see one that is not.
 *
 * 2026-12-25: ZoeA's all-in stood at bluffsh4rk's plate and every test, the
 * live check included, called it hers, because each had copied the table's own
 * mistake. A check that cannot fail is worse than none. misreadWagers is the
 * one eye behind the real-app tests, the replay tests and both live checks, so
 * it is shown each defect it exists for, and a table that is right.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { misreadWagers } from './e2e/support/wagerOwnership';

type Box = [left: number, top: number, width: number, height: number];
const put = (html: string) => {
  document.body.innerHTML = `<div class="table-scaler">${html}</div>`;
  for (const el of document.querySelectorAll<HTMLElement>('[data-box]')) {
    const [left, top, width, height] = el.dataset.box!.split(',').map(Number) as Box;
    el.getBoundingClientRect = () =>
      ({ left, top, width, height, right: left + width, bottom: top + height }) as DOMRect;
  }
};
const box = (b: Box) => `data-box="${b.join(',')}"`;
const seat = (name: string, at: [number, number], art: Box, plate: Box, bets = '') =>
  `<div class="seat-wrapper" style="left:${at[0]}%;top:${at[1]}%"><div class="seat" ${box(art)}>
    <div class="seat__avatar"><img class="seat__avatar-img" ${box(art)}></div>
    <div class="seat__info" ${box(plate)}><span class="seat__name">${name}</span></div>${bets}</div></div>`;
const chips = (b: Box, amount: Box = b) =>
  `<div class="seat__bet-chips" data-wager-kind="chips" ${box(b)}><span class="cp-amount" ${box(amount)}>6.8 BB</span></div>`;
const puck = (b: Box) => `<div class="seat__bet-chips" data-wager-kind="all-in" ${box(b)}></div>`;
const button = (b: Box, at: [number, number]) =>
  `<div class="dealer-button" data-owner-x="${at[0]}" data-owner-y="${at[1]}" ${box(b)}></div>`;
const pot = (b: Box) => `<div class="pot-display" ${box(b)}></div>`;

// One column on a squeezed phone: a portrait 84 high, its plate 52 under it.
const above = (bets = '') =>
  seat('bluffsh4rk', [90, 40], [500, 200, 84, 84], [492, 284, 100, 52], bets);
const zoe = (bets = '') => seat('ZoeA', [90, 60], [500, 340, 84, 84], [492, 424, 100, 52], bets);

afterEach(() => {
  document.body.innerHTML = '';
});

describe('the checker of bets', () => {
  it("sees ZoeA's all-in at bluffsh4rk's plate, chips and puck", () => {
    put(above() + zoe(chips([430, 312, 50, 20]) + puck([396, 308, 28, 28])));
    const found = misreadWagers();
    expect(found).toContain("ZoeA's bet reads as bluffsh4rk's");
    expect(found).toContain("ZoeA's ALL IN reads as bluffsh4rk's");
  });

  it('is silent when the same bet stands in front of her', () => {
    put(
      above(chips([430, 260, 50, 20])) + zoe(chips([430, 400, 50, 20]) + puck([396, 396, 28, 28]))
    );
    expect(misreadWagers()).toEqual([]);
  });

  it('sees the button over a bet, over a name, and with another player', () => {
    put(above() + zoe(chips([430, 400, 50, 20])) + button([440, 396, 24, 24], [90, 60]));
    expect(misreadWagers()).toContain("ZoeA's bet touches the dealer button");
    put(above() + zoe() + button([500, 440, 24, 24], [90, 60]));
    expect(misreadWagers()).toContain('the dealer button covers ZoeA');
    put(above() + zoe() + button([460, 250, 24, 24], [90, 60]));
    expect(misreadWagers()).toContain("ZoeA's dealer button reads as bluffsh4rk's");
  });

  it("sees a figure under the pot, and lets a pile's foot stand behind its rim", () => {
    put(above() + zoe(chips([400, 390, 80, 20], [430, 392, 50, 16])) + pot([420, 380, 90, 40]));
    expect(misreadWagers()).toContain("ZoeA's bet is under the pot");
    put(above() + zoe(chips([430, 380, 50, 40], [440, 380, 40, 14])) + pot([420, 392, 90, 40]));
    expect(misreadWagers()).toEqual([]);
  });

  it('sees two bets on each other and a bet on a name', () => {
    put(
      above(chips([430, 260, 50, 20])) + zoe(chips([430, 400, 50, 20]) + puck([440, 404, 28, 28]))
    );
    expect(misreadWagers()).toContain("ZoeA's bet touches ZoeA's ALL IN");
    put(above() + zoe(chips([480, 430, 50, 20])));
    expect(misreadWagers()).toContain("ZoeA's bet covers ZoeA");
  });

  it('says so when there is no table to look at, instead of passing', () => {
    document.body.innerHTML = '';
    expect(misreadWagers()).toEqual(['No Table']);
  });
});
