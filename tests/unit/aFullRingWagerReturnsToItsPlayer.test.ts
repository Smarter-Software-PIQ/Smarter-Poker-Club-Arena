/** @vitest-environment happy-dom */
/**
 * 2026-12-30: with ten desktop players all in, some layouts ended with a bet
 * drawn at another player ("Grouper's ALL IN reads as Bonito's", "Wahoo's bet
 * covers the board"). The last pass looked for a clear spot only around
 * wherever the row had left the bet, and treated a marker that was still to be
 * moved as a wall. These are the measured boxes of those layouts.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { settleTable } from '../../src/components/table/wagerSettlement';
import { misreadWagers } from '../e2e/support/wagerOwnership';

type Rect = [left: number, top: number, width: number, height: number];
type Point = [left: number, top: number];
type Bets = { puck: Point; chips: Point };

const ring: Array<{ name: string; img: Rect; plate: Rect } & Bets> = [
  {
    name: 'Fixture',
    img: [597.19, 590.5, 85.86, 85.86],
    plate: [606.97, 672.13, 66.3, 42.28],
    puck: [586.49, 556.91],
    chips: [617.91, 560.41],
  },
  {
    name: 'KingFish',
    img: [460.85, 501.63, 85.86, 85.86],
    plate: [470.06, 584.32, 67.46, 41.34],
    puck: [493.25, 520.59],
    chips: [524.67, 524.09],
  },
  {
    name: 'Marlin',
    img: [460.85, 387.21, 85.86, 85.86],
    plate: [470.06, 469.9, 67.46, 42.28],
    puck: [488.03, 440.12],
    chips: [523.34, 446.61],
  },
  {
    name: 'Barracuda',
    img: [460.85, 235.62, 85.86, 85.86],
    plate: [470.06, 318.31, 67.46, 38.45],
    puck: [539.51, 336.01],
    chips: [570.93, 339.52],
  },
  {
    name: 'Snapper',
    img: [526.01, 158.89, 62.17, 62.17],
    plate: [523.38, 205.96, 67.46, 41.7],
    puck: [475.87, 205.23],
    chips: [518.08, 249],
  },
  {
    name: 'Grouper',
    img: [609.03, 158.6, 62.17, 62.17],
    plate: [606.4, 205.67, 67.46, 42.28],
    puck: [665.8, 175.01],
    chips: [589.75, 262.33],
  },
  {
    name: 'Wahoo',
    img: [692.04, 158.6, 62.17, 62.17],
    plate: [689.41, 205.67, 67.46, 42.28],
    puck: [763.37, 203.41],
    chips: [662.52, 254.43],
  },
  {
    name: 'Tarpon',
    img: [733.52, 233.71, 85.86, 85.86],
    plate: [742.73, 316.4, 67.46, 42.28],
    puck: [711.51, 304.8],
    chips: [664.89, 339.52],
  },
  {
    name: 'Bonito',
    img: [733.52, 387.21, 85.86, 85.86],
    plate: [742.73, 469.9, 67.46, 42.28],
    puck: [757.62, 438.37],
    chips: [681.05, 446.61],
  },
  {
    name: 'Mahi',
    img: [733.52, 501.16, 85.86, 85.86],
    plate: [742.73, 583.85, 67.46, 42.28],
    puck: [757.57, 520.59],
    chips: [679.73, 524.09],
  },
];

/** Draw the table. A bet's box follows the offsets its placement gives it. */
function draw(moved: Record<string, Partial<Bets>>) {
  const add = (parent: Element, className: string, rect?: number[]) => {
    const element = document.createElement('div');
    element.className = className;
    if (rect) element.dataset.rect = rect.join();
    parent.append(element);
    return element;
  };
  const page = add(document.body, 'table-page table-page--desktop-ui');
  page.dataset.seats = '10';
  const scaler = add(page, 'table-scaler', [480, 130, 320, 580]);
  scaler.style.width = '320px';
  add(scaler, 'community-area', [560, 372, 160, 56]);
  for (const seat of ring) {
    const at = { ...seat, ...moved[seat.name] };
    const body = add(add(scaler, 'seat-wrapper'), 'seat');
    add(body, 'seat__avatar-img', at.img);
    add(add(body, 'seat__info', at.plate), 'seat__name').textContent = at.name;
    add(body, 'seat__bet-chips', [...at.puck, 29.43, 29.43]).dataset.wagerKind = 'all-in';
    add(body, 'seat__bet-chips', [...at.chips, 70.55, 22.43]).dataset.wagerKind = 'chips';
  }
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const { dataset, style } = this as HTMLElement;
    const [left, top, width, height] = (dataset.rect ?? '0,0,0,0').split(',').map(Number);
    const x = left + (parseFloat(style.getPropertyValue('--bet-offset-x')) || 0);
    const y = top + (parseFloat(style.getPropertyValue('--bet-offset-y')) || 0);
    return {
      left: x,
      top: y,
      x,
      y,
      width,
      height,
      right: x + width,
      bottom: y + height,
    } as DOMRect;
  });
  return scaler;
}

const placed = () =>
  [...document.querySelectorAll('.seat__bet-chips')].map((bet) => bet.getAttribute('style'));

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe('a full desktop ring, every player all in', () => {
  it('moves nothing that is already right', () => {
    const scaler = draw({});
    expect(misreadWagers()).toEqual([]);
    const rest = placed();
    settleTable(scaler);
    expect(placed()).toEqual(rest);
  });

  it.each<[string, Record<string, Partial<Bets>>]>([
    [
      'a stack over the board, its lane held by markers still to be moved',
      {
        Grouper: { puck: [666.06, 256.45], chips: [590.43, 255.84] },
        Wahoo: { puck: [701.31, 252.55], chips: [710.85, 376.12] },
      },
    ],
    ['a marker left across the felt', { Grouper: { puck: [640, 600] } }],
  ])('%s returns to its player', (_, moved) => {
    const scaler = draw(moved);
    expect(misreadWagers()).not.toEqual([]);
    settleTable(scaler);
    expect(misreadWagers()).toEqual([]);
    const rest = placed();
    settleTable(scaler);
    expect(placed(), 'the next pass').toEqual(rest);
  });
});
