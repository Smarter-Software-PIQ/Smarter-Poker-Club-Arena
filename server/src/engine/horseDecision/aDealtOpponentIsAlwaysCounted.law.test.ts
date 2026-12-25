/**
 * LAW: EVERY DEALT OPPONENT WHO HAS NOT FOLDED IS IN A DECISION'S OPPONENT COUNTS, IN EVERY GAME, A SAT-OUT ONE INCLUDED
 * (2026-12-25, PLO lead-26 worker memfix34).
 *
 * WHY. Boot of Dec 24 10:00:37 PM to Dec 25 4:00:37 AM Central: the daily by-game read
 * (scripts/ops/horse-opponent-memory-by-game.mjs) said ACT for PLO5 cash, 14 of 885 decisions with no opponent count
 * (`or`) at all. All 14 were one Horse in four hands of one heads-up table against a seat that had been blinded off
 * (sat out, still dealt in, checked and folded by the engine). The two readers of the count left out every seat
 * flagged `is_sitting_out`, so heads-up the list was empty and the record stored nothing; at a fuller table the seat
 * was missing and nothing said so: 736 of the boot's 137,081 decisions with a platform count (`kh`) lacked a live seat
 * in `or` (710 in Hold'em tournaments, where an away player is dealt in every hand). The defect is as old as the field
 * (Dec 20). The only guard, G3 of the by-game read, needs the WHOLE list to be missing in over 1% of a game's
 * decisions, and it was added Dec 24.
 * Record: docs/horse-root-causes.d/a-dealt-opponent-who-sat-out-was-left-out-of-the-count.md.
 *
 * WHAT IS PINNED, for each game and each format SEPARATELY (PLO6 has its own cases, never a stand-in for it):
 *  1. heads-up against a dealt, sat-out seat the count names him with the hands the Horse's own view holds, and the
 *     decision record stores `or`;
 *  2. at a fuller table the sat-out dealt seat is in the list beside the others, a folded seat and a seat that was not
 *     dealt are not;
 *  3. the one-memory reader (horseHoldsOneMemoryOfAnOpponent, off) counts the same seats;
 *  4. the runtime invariant throws in a strict test when any dealt, unfolded opponent is missing from the counts,
 *     and is judged from the census itself;
 *  5. no reader of the count decides who is counted on its own: both go through countedOpponentSeats.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { HorseMind } from '../HorseMind.js';
import { buildHorseDecisionRecordCore } from '../HorseDecisionRecord.js';
import { captureHorseHandJournalContext } from '../HorseDecisionHandBinding.js';
import type { HorseDecision } from '../../types.js';
import { HorseObserverReads } from './observerReads.js';
import { countedOpponentSeats } from './countedOpponentSeats.js';
import { opponentRecordSizesBySeat } from './opponentRecordSizes.js';
import {
  OpponentMemoryContinuity,
  OpponentMemoryContinuityError,
} from './opponentMemoryContinuity.js';
import type { FastHorseDecisionRequest } from './protocol.js';

/** Every game a Horse is dealt, each judged on its own. */
const GAMES = ['nlh', 'plo4', 'plo5', 'plo6', 'flo8', 'short_deck'] as const;
const FORMATS = [
  { format: 'cash', gameMode: 'cash' },
  { format: 'mtt', gameMode: 'tournament' },
] as const;

const table = '10000000-0000-4000-8000-000000000001';
const horse = '20000000-0000-4000-8000-000000000001';
const lease = '50000000-0000-4000-8000-000000000001';
const id = (seat: number) => (seat === 1 ? horse : `30000000-0000-4000-8000-00000000000${seat}`);

interface Seat {
  seat: number;
  user_id: string;
  is_folded?: boolean;
  is_sitting_out?: boolean;
}
function request(
  game: string,
  fmt: (typeof FORMATS)[number],
  players: Seat[],
  dealtSeatIds: number[],
  hand = 1
): FastHorseDecisionRequest {
  return {
    type: 'DECIDE_FAST',
    requestId: hand,
    generation: 7,
    fence: `${table}:${hand}:1:${lease}:7`,
    decisionKey: '',
    decisionTimeMs: 1000 + hand,
    handJournalContext: captureHorseHandJournalContext([]),
    player: { user_id: horse, seat: 1 },
    gameState: { gameVariant: game, ...fmt, dealtSeatIds, players },
  } as never;
}
const decision = { action: 'check', amount: 0, thinkTime: 1000 } as unknown as HorseDecision;

afterEach(() => HorseMind.reset());

describe('every dealt opponent who has not folded is in the opponent counts', () => {
  for (const game of GAMES)
    for (const fmt of FORMATS) {
      const name = `${game} ${fmt.format}`;

      it(`${name}: heads-up against a dealt seat that sat out, the record still stores the count`, () => {
        const away = { seat: 6, user_id: id(6), is_sitting_out: true };
        const req = request(game, fmt, [{ seat: 1, user_id: horse }, away], [1, 6]);
        const bank = new HorseObserverReads(64, 64, () => 1000);
        let counts: Array<[number, number]> = [];
        bank.run(req, () => {
          // the Horse's own view holds 37 hands of him
          HorseMind.importStats([{ user_id: away.user_id, hands: 37 }]);
          counts = bank.heldRecords(req) ?? opponentRecordSizesBySeat(req);
        });
        expect(counts).toEqual([[6, 37]]);
        const record = buildHorseDecisionRecordCore(decision, {
          opponentRecords: counts,
          observerView: bank.viewNote(req),
        });
        expect(record.or).toEqual([[6, 37]]);
        // the invariant agrees, and it is strict here
        expect(
          new OpponentMemoryContinuity(true).check(req, counts, bank.viewNote(req), horse)
        ).toEqual([]);
      });

      it(`${name}: at a fuller table the sat-out dealt seat is counted; a folded or undealt seat is not`, () => {
        const players: Seat[] = [
          { seat: 1, user_id: horse },
          { seat: 2, user_id: id(2) },
          { seat: 3, user_id: id(3), is_sitting_out: true }, // dealt in, away
          { seat: 4, user_id: id(4), is_folded: true },
          { seat: 5, user_id: id(5), is_sitting_out: true, is_folded: true }, // away and already folded
          { seat: 6, user_id: id(6), is_sitting_out: true }, // seated, NOT dealt
        ];
        const req = request(game, fmt, players, [1, 2, 3, 4, 5]);
        HorseMind.importStats([
          { user_id: id(2), hands: 11 },
          { user_id: id(3), hands: 22 },
          { user_id: id(6), hands: 33 },
        ]);
        const counts = opponentRecordSizesBySeat(req);
        expect(counts).toEqual([
          [2, 11],
          [3, 22],
        ]);
        expect(new OpponentMemoryContinuity(true).check(req, counts, null, null)).toEqual([]);
      });

      it(`${name}: the runtime invariant fails when a dealt, unfolded opponent is missing from the counts`, () => {
        const req = request(
          game,
          fmt,
          [
            { seat: 1, user_id: horse },
            { seat: 2, user_id: id(2) },
            { seat: 6, user_id: id(6), is_sitting_out: true },
          ],
          [1, 2, 6]
        );
        // what the old readers returned: the sat-out seat left out, and heads-up nothing at all
        expect(new OpponentMemoryContinuity().check(req, [[2, 5]], null, null)).toEqual([
          'observer_memory_no_count',
        ]);
        expect(new OpponentMemoryContinuity().check(req, [], null, null)).toEqual([
          'observer_memory_no_count',
        ]);
        expect(() => new OpponentMemoryContinuity(true).check(req, [[2, 5]], null, null)).toThrow(
          OpponentMemoryContinuityError
        );
      });
    }

  it('a state with no dealt census keeps the old reading and is not judged', () => {
    const players = [
      { seat: 1, user_id: horse },
      { seat: 2, user_id: id(2) },
      { seat: 3, user_id: id(3), is_sitting_out: true },
    ];
    expect(countedOpponentSeats(players, horse, undefined).map((p) => p.seat)).toEqual([2]);
    expect(countedOpponentSeats(players, horse, []).map((p) => p.seat)).toEqual([2]);
    expect(countedOpponentSeats('x', horse, [1, 2])).toEqual([]);
    const req = { player: { user_id: horse }, gameState: { gameVariant: 'plo5', players } };
    expect(new OpponentMemoryContinuity(true).check(req, [[2, 1]], null, null)).toEqual([]);
  });

  it('no reader of the count decides on its own who is counted', () => {
    const dir = resolve(__dirname);
    const sizes = readFileSync(join(dir, 'opponentRecordSizes.ts'), 'utf8');
    expect(sizes).toContain('countedOpponentSeats(');
    expect(sizes).not.toContain('is_sitting_out');
    const reads = readFileSync(join(dir, 'observerReads.ts'), 'utf8');
    const from = reads.indexOf('  heldRecords(request: FastHorseDecisionRequest)');
    const to = reads.indexOf('  viewNote(request: FastHorseDecisionRequest)');
    expect(from).toBeGreaterThan(0);
    expect(to).toBeGreaterThan(from);
    const held = reads.slice(from, to);
    expect(held).toContain('countedOpponentSeats(');
    expect(held).not.toContain('is_sitting_out');
    // the worker counts the finding of every fast decision
    const runtime = readFileSync(join(dir, 'workerRuntime.ts'), 'utf8');
    expect(runtime).toContain("this.deps.noteFeature('observer_memory_no_count')");
  });
});
