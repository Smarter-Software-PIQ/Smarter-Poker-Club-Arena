/**
 * LAW: A HORSE'S HAND COUNT ON AN OPPONENT NEVER FALLS INSIDE ONE MEMORY VIEW, AND THE RECORD SAYS WHICH VIEW IT READ
 * (2026-12-22, PLO lead-24 worker membug25).
 *
 * WHY. Dec 20 7 PM - Dec 22 9:46 AM Central, every game: 1,291,809 recorded Horse decisions. On 582,388 (45.1%) the
 * recorded count of some opponent (`or`) was below what the same Horse had recorded on him earlier in the same engine
 * boot, on 427,414 (33.1%) under half of it, on 81,350 (6.3%) zero. Of the 508,573 falls between consecutive reads,
 * 353,042 came at a change of dealt count inside one table-size class, 77,952 at a change across classes, 24,544 at a
 * change of game and 53,035 inside one game, format and dealt count. The count was right every time: a Horse does not
 * hold one memory of an opponent. Its decision runs in an observer VIEW keyed by the Horse, the game, the format, the
 * EXACT number of players dealt and the public memory domain (HorseObserverReadContext.ts horseObserverReadContextKey,
 * observerReads.ts entry()), so a six-handed table that deals five-handed for one hand reads another, emptier view.
 * The stored record could not say so: it carried the count and nothing about the view.
 * Record: docs/horse-root-causes.d/a-horses-opponent-count-falls-inside-a-boot.md.
 *
 * WHAT IS PINNED.
 *  1. Inside one view the count of an opponent never falls, across decisions and completed hands.
 *  2. Every decision's view note (the record's `om`) names the view: every decision of one Horse in one hand reads
 *     one view; a change of dealt count is another view, said so by another serial and the dealt count.
 *  3. A view that is emptied (over capacity) or unavailable (a completion learned after the snapshot's cutoff) says so:
 *     a new serial with `capacity_reset`, or serial 0 with `cutoff_unavailable`. A fall in `or` with the same serial
 *     is therefore always a defect, which is what scripts/ops/horse-opponent-memory-continuity.mjs fails on.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { HorseMind } from '../HorseMind.js';
import { captureHorseHandJournalContext } from '../HorseDecisionHandBinding.js';
import { HorseObserverReads } from './observerReads.js';
import { opponentRecordSizesBySeat } from './opponentRecordSizes.js';
import type { FastHorseDecisionRequest, ObserveCompletedHandRequest } from './protocol.js';

const table = '10000000-0000-4000-8000-000000000001';
const horse = '20000000-0000-4000-8000-000000000001';
const lease = '50000000-0000-4000-8000-000000000001';
const seats = [1, 2, 3, 4, 5, 6].map((seat) => ({
  seat,
  user_id: seat === 1 ? horse : `30000000-0000-4000-8000-00000000000${seat}`,
}));
const opponent = seats[1].user_id;

function request(hand: number, dealt = 6, at = 1000 + hand): FastHorseDecisionRequest {
  const players = seats.slice(0, dealt);
  return {
    type: 'DECIDE_FAST',
    requestId: hand,
    generation: 7,
    fence: `${table}:${hand}:1:${lease}:7`,
    decisionKey: '',
    decisionTimeMs: at,
    handJournalContext: captureHorseHandJournalContext([]),
    player: { user_id: horse, seat: 1 },
    gameState: {
      gameVariant: 'plo5',
      format: 'cash',
      gameMode: 'cash',
      dealtSeatIds: players.map((p) => p.seat),
      players,
    },
  } as never;
}
function completion(hand: number): ObserveCompletedHandRequest {
  return {
    type: 'OBSERVE_COMPLETED_HAND',
    requestId: 100000 + hand,
    generation: hand,
    fence: `${table}:${hand}:${lease}:observe`,
    handKey: `${table}:${hand}`,
    committedHandId: `40000000-0000-4000-8000-${String(hand).padStart(12, '0')}`,
    actions: [],
    bigBlind: 2,
    results: [{ user_id: opponent, net: 20 }],
  };
}
/** One more hand of the opponent in the memory the call runs in (the observer view inside run / complete). */
function learn(_hand: number): void {
  HorseMind.importStats([
    { user_id: opponent, hands: (HorseMind.getStats(opponent)?.hands ?? 0) + 1 },
  ]);
}
const held = () => HorseMind.getStats(opponent)?.hands ?? 0;

afterEach(() => HorseMind.reset());

describe("a Horse's hand count on an opponent never falls inside one memory view", () => {
  it('rises by one a hand and never falls across decisions and completed hands of one view', () => {
    let at = 0;
    const bank = new HorseObserverReads(64, 64, () => at);
    const counts: number[] = [];
    const serials = new Set<number>();
    for (let hand = 1; hand <= 40; hand++) {
      at = 1000 * hand;
      // two decisions of the Horse in the hand, then the hand completes and is learned
      for (const step of [1, 2]) {
        const r = request(hand, 6, at + step);
        bank.run(r, () => counts.push(held()));
        serials.add(bank.viewNote(r)!.v);
      }
      at += 10;
      expect(bank.complete(completion(hand), () => learn(hand))).toBe(1);
    }
    for (let i = 1; i < counts.length; i++) expect(counts[i]).toBeGreaterThanOrEqual(counts[i - 1]);
    expect(counts.at(-1)).toBe(39);
    expect(serials.size).toBe(1);
    expect([...serials][0]).toBeGreaterThan(0);
  });

  it('says which view each decision read: one view per Horse per hand, another view at another dealt count', () => {
    let at = 0;
    const bank = new HorseObserverReads(64, 64, () => at);
    for (let hand = 1; hand <= 12; hand++) {
      at = 1000 * hand;
      bank.run(request(hand, 6, at + 1), () => undefined);
      at += 10;
      bank.complete(completion(hand), () => learn(hand));
    }
    at = 20_000;
    const six = request(13, 6, at);
    let sixHeld = -1;
    bank.run(six, () => (sixHeld = held()));
    expect(sixHeld).toBe(12);
    const sixNote = bank.viewNote(six)!;
    expect(sixNote).toMatchObject({ d: 'independent', n: 6, h: -1 });
    // THE MEASURED CAUSE: the next hand is dealt five-handed and the same Horse reads ANOTHER, empty view.
    const five = request(14, 5, at + 1000);
    let fiveHeld = -1;
    bank.run(five, () => (fiveHeld = held()));
    expect(fiveHeld).toBe(0);
    const fiveNote = bank.viewNote(five)!;
    expect(fiveNote.n).toBe(5);
    expect(fiveNote.v).not.toBe(sixNote.v);
    // back to six-handed: the first view, with everything it held
    const again = request(15, 6, at + 2000);
    bank.run(again, () => expect(held()).toBe(12));
    expect(bank.viewNote(again)!.v).toBe(sixNote.v);
  });

  it('an emptied or unavailable view is named, so a fall under one serial is always a defect', () => {
    let at = 5000;
    const bank = new HorseObserverReads(64, 64, () => at);
    const first = request(1, 6, 5000);
    bank.run(first, () => learn(1));
    const serial = bank.viewNote(first)!.v;
    // a completion the worker learned after the next snapshot was stamped: the decision runs on an empty view
    at = 9000;
    bank.complete(completion(1), () => learn(2));
    const stale = request(2, 6, 6000);
    bank.run(stale, () => expect(held()).toBe(0));
    expect(bank.viewNote(stale)).toMatchObject({ v: 0, d: 'cutoff_unavailable', n: 0 });
    // over capacity: the whole view is emptied and becomes a new view
    const fill = request(3, 6, 10_000);
    bank.run(fill, () =>
      HorseMind.importStats(
        Array.from({ length: 513 }, (_, i) => ({ user_id: `opponent-${i}`, hands: 1 }))
      )
    );
    expect(bank.viewNote(fill)!.v).toBe(serial);
    const reset = request(4, 6, 11_000);
    bank.run(reset, () => expect(held()).toBe(0));
    expect(bank.viewNote(reset)!.d).toBe('capacity_reset');
    expect(bank.viewNote(reset)!.v).toBeGreaterThan(serial);
  });
});

describe('the runtime invariant of a Horse`s opponent memory (opponentMemoryContinuity.ts)', () => {
  const gameState = { players: seats };
  const req = { player: { user_id: horse }, gameState };
  const note = (v: number, d = 'independent' as const) => ({ v, d, n: 6, h: -1 });

  it('counts a fall in another view, and in a strict test throws on a fall inside one view', async () => {
    const { OpponentMemoryContinuity, OpponentMemoryContinuityError } =
      await import('./opponentMemoryContinuity.js');
    const counted = new OpponentMemoryContinuity();
    expect(counted.check(req, [[2, 110]], note(7), horse)).toEqual([]);
    expect(counted.check(req, [[2, 111]], note(7), horse)).toEqual([]);
    // the measured defect: the next hand is dealt five-handed, another view, 0 hands of the same opponent
    expect(counted.check(req, [[2, 0]], { ...note(9), n: 5 }, horse)).toEqual([
      'observer_memory_fell_new_view',
    ]);
    // an empty view (cutoff) after the count had recovered
    expect(counted.check(req, [[2, 111]], note(7), horse)).toEqual([]);
    expect(
      counted.check(req, [[2, 0]], { v: 0, d: 'cutoff_unavailable', n: 0, h: -1 }, null)
    ).toEqual(['observer_memory_fell_new_view']);
    // never: a fall inside the same view, or another player's view
    expect(counted.check(req, [[2, 50]], note(7), horse)).toEqual([]);
    expect(counted.check(req, [[2, 49]], note(7), horse)).toEqual(['observer_memory_fell_in_view']);
    expect(counted.check(req, [[2, 60]], note(7), opponent)).toEqual([
      'observer_memory_not_own_view',
    ]);
    const strict = new OpponentMemoryContinuity(true);
    strict.check(req, [[2, 50]], note(7), horse);
    expect(() => strict.check(req, [[2, 49]], note(7), horse)).toThrow(
      OpponentMemoryContinuityError
    );
    expect(() => strict.check(req, [[2, 60]], note(7), opponent)).toThrow(
      OpponentMemoryContinuityError
    );
    // a decision with no view note (a test that replaces the read view) is not judged
    expect(strict.check(req, [[2, 0]], null, null)).toEqual([]);
  });

  it('through the observer views: a table dealt five-handed for one hand is counted, the same view never is', () => {
    let at = 0;
    const bank = new HorseObserverReads(64, 64, () => at);
    const findings: string[] = [];
    // strict: a fall inside one view would throw here
    return import('./opponentMemoryContinuity.js').then(({ OpponentMemoryContinuity }) => {
      const invariant = new OpponentMemoryContinuity(true);
      const decide = (hand: number, dealt: number) => {
        const r = request(hand, dealt, at + 1);
        // the counts as the worker reads them: every dealt opponent who has not folded (the invariant asks for each)
        let counts: Array<[number, number]> = [];
        bank.run(r, () => (counts = opponentRecordSizesBySeat(r)));
        findings.push(
          ...invariant.check(
            r,
            counts,
            bank.viewNote(r),
            bank.receipt(r)?.context?.observerId ?? null
          )
        );
      };
      for (let hand = 1; hand <= 30; hand++) {
        at = 1000 * hand;
        decide(hand, hand === 20 ? 5 : 6);
        at += 10;
        bank.complete(completion(hand), () => learn(hand));
      }
      expect(findings).toEqual(['observer_memory_fell_new_view']);
    });
  });
});
