/**
 * LAW: A NO-LIMIT HOLD'EM CASH HORSE DOES NOT FOLD A CLOSING CALL THAT COSTS A FIFTIETH OF THE POT OR LESS, AGAINST ONE
 * OPPONENT (2026-12-28, PLO lane worker hetiny3, lead-28's ruling on #14827; no new option).
 *
 * It stands on the owner's order of Dec 27 and on arithmetic with a capped loss, not on a measured gain: on exact cards
 * 11 such river calls won 0 and lost 4.2 big blinds in all. Do not quote this law as proof that the calls win.
 * Root cause: docs/horse-root-causes.d/a-holdem-cash-fold-for-a-sliver-of-the-pot.md.
 *
 * The states are RECORDED public nodes (seats and chips as recorded, the deciding Horse's own cards; no person's cards,
 * names or ids), decided by HorseLogic.decide through replayAt with opponent memory ON (an empty record). With memory
 * off the estimate is taken against random hands and the same nodes are calls already, so a law with it off proves nothing.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import type { Card } from '../types.js';
import {
  COMPLAINT_SEEDS,
  replayAt,
  replayProfiles,
  stateAt,
  type ComplaintFixture,
} from './HorseComplaintReplay.js';
import {
  HOLDEM_CASH_SLIVER_PRICE,
  holdemCashSliverSpot,
  holdemHandCanWinOrTie,
  type SliverCallInput,
} from './HorseHoldemCashSliverCall.js';
import { HorseMind } from './HorseMind.js';

type Recorded = ComplaintFixture & { node: number };
const FIXTURES = JSON.parse(
  readFileSync(new URL('./aHoldemCashSliverCallIsNotFolded.fixture.json', import.meta.url), 'utf8')
) as Record<string, Recorded>;
const HANDS = Object.keys(FIXTURES);
const OFF = { tokenCallPrice: false };

type Node = { seats: number[][]; pot: number; toCall: number; mode: string; bombPot?: boolean };
function kinds(
  hand: string,
  opts: Record<string, unknown>,
  mutate?: (pn: Node, seat: number) => void
) {
  const fx = JSON.parse(JSON.stringify(FIXTURES[hand])) as Recorded;
  const node = fx.actions.find((a) => a.ord === fx.node)!;
  mutate?.(node.publicNode as unknown as Node, node.seat);
  const st = stateAt(fx, node);
  const live = replayProfiles(st.pn.mode).find((p) => p.live)!;
  return replayAt(st, live, COMPLAINT_SEEDS, { mind: true, ...opts }).decisions.map(
    (d) => d.kind as string
  );
}

const card = (s: string): Card =>
  ({
    rank: s[0],
    suit: { s: 'spades', h: 'hearts', d: 'diamonds', c: 'clubs' }[s[1]],
  }) as Card;
const cards = (s: string): Card[] => (s.match(/../g) ?? []).map(card);

describe("a Hold'em cash call for a sliver of the pot is not folded", () => {
  afterEach(() => HorseMind.reset());

  it('law 1: every recorded node is a call on every seed; with the rule off it is a fold on every seed', () => {
    expect(HANDS.length).toBe(4);
    for (const hand of HANDS) {
      expect([hand, new Set(kinds(hand, {}))]).toEqual([hand, new Set(['call'])]);
      expect([hand, new Set(kinds(hand, OFF))]).toEqual([hand, new Set(['fold'])]);
    }
  }, 600_000);

  it('law 2: per seed it turns a fold into a call and changes nothing else', () => {
    for (const hand of HANDS) {
      const on = kinds(hand, {});
      const off = kinds(hand, OFF);
      expect([hand, on]).toEqual([hand, off.map((k) => (k === 'fold' ? 'call' : k))]);
    }
  }, 600_000);

  it('law 3: out of its scope the decision is the one made before: a bomb pot, a second opponent, a dearer call', () => {
    const others: Array<[string, (pn: Node, seat: number) => void]> = [
      ['bomb pot', (pn) => void (pn.bombPot = true)],
      [
        'a second opponent still in',
        (pn, seat) => {
          const folded = pn.seats.find((s) => s[0] !== seat && (s[6] & 1) === 1)!;
          folded[6] &= ~1;
        },
      ],
      ['a pot of thirty calls', (pn) => void (pn.pot = pn.toCall * 30)],
    ];
    for (const hand of HANDS)
      for (const [name, mutate] of others)
        expect([hand, name, kinds(hand, {}, mutate)]).toEqual([
          hand,
          name,
          kinds(hand, OFF, mutate),
        ]);
  }, 600_000);

  it('law 4: the spot: one opponent, a closing call, the true price after side pots and rake', () => {
    const base: SliverCallInput = {
      hero: { seat: 1, user_id: 'p1', stack: 100, bet: 50, cards: cards('9dJd') },
      players: [
        { seat: 1, user_id: 'p1', stack: 100, bet: 50, is_folded: false, is_all_in: false },
        { seat: 2, user_id: 'p2', stack: 0, bet: 51, is_folded: false, is_all_in: true },
        { seat: 3, user_id: 'p3', stack: 80, bet: 0, is_folded: true, is_all_in: false },
      ],
      board: cards('2s7h8cKdQs'),
      toCall: 1,
      pot: 99,
      rakeOfPot: () => 0,
    };
    expect(holdemCashSliverSpot(base)).toEqual({ call: 1, price: 0.01 });
    expect(holdemCashSliverSpot({ ...base, pot: 49 })?.price).toBe(HOLDEM_CASH_SLIVER_PRICE);
    expect(holdemCashSliverSpot({ ...base, pot: 48 })).toBeNull();
    // the rake is part of the price: at exactly a fiftieth any rake puts it over the line
    expect(holdemCashSliverSpot({ ...base, pot: 49, rakeOfPot: () => 0.01 })).toBeNull();
    expect(holdemCashSliverSpot({ ...base, rakeOfPot: () => Number.NaN })).toBeNull();
    // a bet the Horse cannot cover: it pays its last chip, and the pot it can win has no unmatched chips
    const short: SliverCallInput = {
      ...base,
      hero: { ...base.hero, stack: 1, bet: 0 },
      players: base.players.map((p) => (p.seat === 2 ? { ...p, bet: 60 } : p)),
      toCall: 60,
      pot: 100,
    };
    expect(holdemCashSliverSpot(short)).toBeNull(); // 1 to win 41, not 1 to win 100
    // two opponents, or none
    const both = base.players.map((p) => ({ ...p, is_folded: false }));
    expect(holdemCashSliverSpot({ ...base, players: both })).toBeNull();
    // the river closes the betting; before it somebody must be all in
    const deep = base.players.map((p) =>
      p.seat === 2 ? { ...p, stack: 40, is_all_in: false } : p
    );
    expect(holdemCashSliverSpot({ ...base, players: deep })).not.toBeNull();
    expect(
      holdemCashSliverSpot({ ...base, players: deep, board: base.board.slice(0, 4) })
    ).toBeNull();
    expect(holdemCashSliverSpot({ ...base, board: base.board.slice(0, 4) })).not.toBeNull();
    expect(holdemCashSliverSpot({ ...base, board: [] })).toBeNull(); // before the flop: not built
  });

  it('law 5: the fold may stand only where no opposing hand loses or ties, and a tie is enough to call', () => {
    // the board plays for everybody: a royal flush on it is a tie with every hand
    expect(holdemHandCanWinOrTie(cards('2c3d'), cards('AsKsQsJsTs'))).toBe(true);
    // the lowest cards under a paired board: the same ranks in other suits tie
    expect(holdemHandCanWinOrTie(cards('2c3d'), cards('AsAhKdKcQs'))).toBe(true);
    expect(holdemHandCanWinOrTie(cards('2c3d'), cards('AsAhKdKc'))).toBe(true);
    expect(holdemHandCanWinOrTie(cards('2c3d'), cards('4s5h7d'))).toBe(true);
    // cards that are not a real deal are never the reason to fold
    expect(holdemHandCanWinOrTie(cards('2c2c'), cards('AsKsQsJsTs'))).toBe(true);
  });
});
