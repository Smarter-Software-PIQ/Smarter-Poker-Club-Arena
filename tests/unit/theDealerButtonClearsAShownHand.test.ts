/**
 * The Rake, 2027-01-02, on a desktop: the player to his right was all in, and
 * through the runout the dealer button stood on that player's hole cards. The
 * button had found its spot before the cards turned over, and a shown card was
 * not a reason to give a spot up. The painted table is checked in the real app
 * by tests/live-turn/phone-table-layout.pw.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearDealerButton,
  dealerSettledBox,
} from '../../src/components/table/dealerButtonClearance';

type Box = { left: number; top: number; width: number; height: number };
const meets = (a: Box, b: Box) =>
  a.left < b.left + b.width &&
  a.left + a.width > b.left &&
  a.top < b.top + b.height &&
  a.top + a.height > b.top;
const BET = { left: 285, top: 230, width: 50, height: 30 };

let scaler: HTMLElement;
let button: HTMLElement;
const add = (parent: HTMLElement, className: string, box?: Box) => {
  const node = document.createElement('div');
  node.className = className;
  if (box) node.dataset.box = [box.left, box.top, box.width, box.height].join();
  parent.append(node);
  return node;
};
const settled = () => dealerSettledBox(scaler, button)!;

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1000);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement
  ) {
    const [x = 0, y = 0, w = 0, h = 0] = (this.dataset.box ?? '').split(',').map(Number);
    return new DOMRect(x, y, w, h);
  });
  scaler = add(document.body, 'table-scaler', { left: 0, top: 0, width: 1000, height: 600 });
  button = add(scaler, 'dealer-button');
  button.style.cssText = 'left: 30%; top: 40%; width: 34px';
  add(scaler, 'seat__bet-chips', BET);
});
afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe.each([
  ['a tabled hand', 'seat__cards seat__cards--opponent seat__cards--revealed'],
  ["the hero's hand", 'seat__cards seat__cards--hero'],
])('the dealer button and %s', (_, row) => {
  it.each([
    ['desktop', false],
    ['narrow', true],
  ])('leaves a spot the cards turn over on: %s', (_layout, narrow) => {
    clearDealerButton(scaler, narrow);
    const before = settled();
    expect(meets(before, BET)).toBe(false);
    const hand = [0, 20].map((x) => ({
      left: before.left - 8 + x,
      top: before.top - 12,
      width: 40,
      height: 56,
    }));
    const cards = add(scaler, row);
    hand.forEach((box) => add(cards, 'seat__card', box));
    clearDealerButton(scaler, narrow);
    for (const box of [BET, ...hand]) expect(meets(settled(), box)).toBe(false);
  });
});

it('stays where it is when the cards turn over somewhere else', () => {
  clearDealerButton(scaler);
  const before = settled();
  const cards = add(scaler, 'seat__cards seat__cards--revealed');
  add(cards, 'seat__card', { left: 700, top: 400, width: 40, height: 56 });
  clearDealerButton(scaler);
  expect(settled()).toEqual(before);
});
