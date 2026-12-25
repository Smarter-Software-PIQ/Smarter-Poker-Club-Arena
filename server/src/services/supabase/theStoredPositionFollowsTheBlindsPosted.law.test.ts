/**
 * LAW: THE STORED POSITION FOLLOWS THE BLINDS REALLY POSTED (2026-12-22, PLO lead-24 worker evfix25).
 *
 * In a tournament the small blind can be dead (TDA Rule 30): its player has left, nobody posts it, and the first dealt
 * seat after the button posts the big blind. The results table (ca_hand_facts.position) counted from the button, so
 * that seat was stored as SB, the first seat to act as BB and every later seat one off, and the steal and
 * blind-defence flags that read the position followed.
 *
 * The truth here is not a position function: it is the order the players really acted in, recorded with six
 * Horse-only hands (seat numbers only). Before the flop the first seat to act is the first after the big blind, the
 * big blind acts last, and with no small blind the button acts just before him.
 */
import { describe, expect, it } from 'vitest';
import { seatRing } from '../../engine/HorseSeatRoles.js';
import {
  deriveFlowFlags,
  derivePosition,
  postedBlindSeatsFromActions,
  type HandAction,
} from './handFacts.js';

/** Recorded Dec 21, 2026: the button, the dealt seats, the big blind (no small blind posted), the first-round order. */
const DEAD_SMALL_BLIND_HANDS = [
  { hand: 'eb4d8bc6', button: 3, dealt: [1, 2, 3, 5, 7], bb: 5, acted: [7, 1, 2, 3, 5] },
  { hand: '14a5842b', button: 8, dealt: [2, 3, 4, 5, 6, 7], bb: 2, acted: [3, 4, 5, 6, 7, 2] },
  { hand: 'e8aa4090', button: 6, dealt: [1, 2, 3, 4, 5, 6], bb: 1, acted: [2, 3, 4, 5, 6, 1] },
  {
    hand: '70f6ad1d',
    button: 1,
    dealt: [3, 4, 5, 6, 7, 8, 9],
    bb: 3,
    acted: [4, 5, 6, 7, 8, 9, 3],
  },
  {
    hand: 'c4fd5d0f',
    button: 2,
    dealt: [1, 2, 5, 6, 7, 8, 9],
    bb: 5,
    acted: [6, 7, 8, 9, 1, 2, 5],
  },
  {
    hand: 'e7efc7e7',
    button: 6,
    dealt: [1, 2, 3, 4, 5, 6, 8, 9],
    bb: 8,
    acted: [9, 1, 2, 3, 4, 5, 6, 8],
  },
];
const post = (seat: number, action: string, dead = false): HandAction => ({
  seat,
  userId: `u${seat}`,
  action,
  amount: action === 'bb' ? 100 : 50,
  stage: 'preflop',
  origin: 'forced',
  dead,
});

describe('LAW: the stored position follows the blinds really posted', () => {
  it('with a dead small blind every seat has the role the acting order gives it', () => {
    for (const h of DEAD_SMALL_BLIND_HANDS) {
      const posted = postedBlindSeatsFromActions([post(h.bb, 'bb'), post(h.bb, 'ante', true)]);
      expect(posted, h.hand).toEqual({ smallBlind: null, bigBlind: h.bb });
      const at = (seat: number) => derivePosition(seat, h.button, h.dealt, posted);
      const order = h.acted.map(at);
      expect(order.at(-1), h.hand).toBe('BB');
      expect(order[0], h.hand).toBe('UTG');
      const buttonDealt = h.dealt.includes(h.button);
      expect(order.at(-2), h.hand).toBe(buttonDealt ? 'BTN' : 'CO');
      if (buttonDealt) expect(order.at(-3), h.hand).toBe('CO');
      expect(order, h.hand).not.toContain('SB');
      expect(order.includes('BTN'), h.hand).toBe(buttonDealt);
      // what was stored before: the big blind as SB and the first seat to act as BB
      expect(derivePosition(h.bb, h.button, h.dealt), h.hand).toBe('SB');
      expect(derivePosition(h.acted[0]!, h.button, h.dealt), h.hand).toBe('BB');
    }
  });

  it('with both blinds posted, or no post known, nothing changes at any table size', () => {
    for (let mask = 3; mask < 1 << 9; mask++) {
      const dealt = [1, 2, 3, 4, 5, 6, 7, 8, 9].filter((s) => mask & (1 << (s - 1)));
      if (dealt.length < 2) continue;
      for (let button = 1; button <= 9; button++) {
        const [sb, bb] = seatRing(button, dealt);
        for (const seat of dealt) {
          const before = derivePosition(seat, button, dealt);
          expect(derivePosition(seat, button, dealt, { smallBlind: sb!, bigBlind: bb! })).toBe(
            before
          );
          if (dealt.length === 2)
            expect(derivePosition(seat, button, dealt, { smallBlind: null, bigBlind: bb! })).toBe(
              before
            );
        }
      }
    }
  });

  it('the posts are the live ones: a dead post is not a blind, and an unclear log says nothing', () => {
    expect(postedBlindSeatsFromActions([post(2, 'sb'), post(3, 'bb')])).toEqual({
      smallBlind: 2,
      bigBlind: 3,
    });
    expect(postedBlindSeatsFromActions([post(3, 'bb'), post(5, 'sb', true)])).toEqual({
      smallBlind: null,
      bigBlind: 3,
    });
    expect(postedBlindSeatsFromActions([])).toBeUndefined();
    expect(postedBlindSeatsFromActions([post(3, 'bb'), post(5, 'bb')])).toBeUndefined();
  });

  it('the big blind who calls a button open is recorded as defending his blind', () => {
    const h = DEAD_SMALL_BLIND_HANDS[0]!;
    const act = (seat: number, action: string, amount = 0): HandAction => ({
      seat,
      userId: `u${seat}`,
      action,
      amount,
      stage: 'preflop',
      origin: 'horse_policy',
    });
    const actions = [
      post(h.bb, 'bb'),
      act(7, 'fold'),
      act(1, 'fold'),
      act(2, 'fold'),
      act(3, 'raise', 250),
      act(5, 'call', 150),
    ];
    const posted = postedBlindSeatsFromActions(actions);
    const flags = (p: typeof posted) =>
      deriveFlowFlags(`u${h.bb}`, actions, {
        boardLength: 5,
        bigBlind: 100,
        returned: 0,
        nonFoldedCount: 2,
        position: derivePosition(h.bb, h.button, h.dealt, p),
        contextAvailable: true,
        buttonSeat: h.button,
        dealtSeats: h.dealt,
        posted: p,
      });
    expect(flags(posted).defended_blind).toBe(true);
    expect(flags(posted).blind_defense_opportunity).toBe(true);
  });
});
