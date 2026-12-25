/**
 * LAW: a moved tournament player is given a chair the next deal takes
 * (2026-12-22, Nightly 35K 18f7c294).
 *
 * Dan's ruling (2026-11-11) stands: an arrival is dealt in at once without
 * posting, except in the one chair the button is about to land on. The engine
 * finds that chair with the dead-button rule. The balancer found it by walking
 * the button over occupied seats, which is a different answer whenever a blind
 * has busted or an empty chair lies between the blinds. 48 of 862 moved
 * players were put exactly there and sat a hand out.
 *
 * One function now answers for both, and this file asks the engine itself.
 */
import { describe, expect, it, vi } from 'vitest';
vi.mock('../services/supabase/client.js', () => ({
  supabase: { rpc: vi.fn() },
  maintenanceSupabase: { rpc: vi.fn() },
}));
vi.mock('../services/errorReporter.js', () => ({ reportError: vi.fn() }));
import { ServerTableEngine } from './ServerTableEngine.js';
import {
  TableBalancer,
  arrivalWaitsForButton,
  chooseOpenSeat,
  type BalancerTable,
} from './TableBalancer.js';

const MAX = 9;
const NEWCOMER = 'newcomer';

function table(
  tableId: string,
  seats: number[],
  extra: Partial<BalancerTable> = {}
): BalancerTable {
  return {
    tableId,
    playerCount: seats.length,
    maxSeats: MAX,
    players: seats.map((seat) => ({ userId: `${tableId}-${seat}`, seat, stack: 1000 + seat })),
    ...extra,
  };
}

/** Would the engine's own admission sit this arrival out of the next hand? */
function engineHolds(
  seats: number[],
  blinds: { smallBlind: number; bigBlind: number },
  at: number
) {
  const engine = Object.create(ServerTableEngine.prototype) as any;
  engine.isTournamentTable = () => true;
  engine.waitingForButton = new Map();
  engine.lastSmallBlindSeat = blinds.smallBlind;
  engine.lastBigBlindSeat = blinds.bigBlind;
  engine.lastButtonSeat = blinds.smallBlind;
  engine.previousHandOccupants = new Map(seats.map((s) => [s, `p${s}`]));
  engine.dealtInUserIds = new Set(seats.map((s) => `p${s}`));
  const roster = [...seats.map((s) => ({ user_id: `p${s}`, seat_number: s })), 0]
    .map((p) => (p === 0 ? { user_id: NEWCOMER, seat_number: at } : p) as any)
    .sort((a, b) => a.seat_number - b.seat_number);
  return !engine.admitMovedSeats(roster).some((p: any) => p.user_id === NEWCOMER);
}

describe('the balancer and the deal agree on every chair', () => {
  it('gives the same answer as the engine for every occupancy, blind pair and free chair', () => {
    let compared = 0;
    let held = 0;
    const wrong: string[] = [];
    for (let mask = 0; mask < 1 << MAX; mask++) {
      const seats = Array.from({ length: MAX }, (_, i) => i + 1).filter(
        (s) => mask & (1 << (s - 1))
      );
      if (seats.length < 2 || seats.length === MAX) continue;
      for (let sb = 1; sb <= MAX; sb++) {
        for (let bb = 1; bb <= MAX; bb++) {
          if (sb === bb) continue;
          const board = table('t', seats, { blindAnchors: { smallBlind: sb, bigBlind: bb } });
          for (let seat = 1; seat <= MAX; seat++) {
            if (seats.includes(seat)) continue;
            const engineSays = engineHolds(seats, { smallBlind: sb, bigBlind: bb }, seat);
            if (arrivalWaitsForButton(board, seat) !== engineSays)
              wrong.push(`${seats.join(',')} sb${sb} bb${bb} at ${seat}: engine ${engineSays}`);
            compared++;
            if (engineSays) held++;
          }
        }
      }
    }
    expect(wrong.slice(0, 5)).toEqual([]);
    expect(compared).toBeGreaterThan(100_000);
    expect(held).toBeGreaterThan(0);
  });

  it('never picks a held chair while another chair is free', () => {
    // Blinds 2 and 6 with 3, 4 and 5 empty: 3-5 lie where the button lands.
    const board = table('t', [1, 2, 6, 8], {
      blindAnchors: { smallBlind: 2, bigBlind: 6 },
      buttonSeat: 1,
    });
    const heldSeats = [3, 4, 5, 7, 9].filter((s) => arrivalWaitsForButton(board, s));
    expect(heldSeats).toEqual([3, 4, 5]);
    const choice = chooseOpenSeat(board);
    expect([7, 9]).toContain(choice.seat);
    expect(choice.waits).toBeUndefined();
  });

  it('still seats the player, and says so, when every free chair would wait', () => {
    const board = table('t', [1, 2, 4, 5, 6, 7, 8, 9], {
      blindAnchors: { smallBlind: 2, bigBlind: 4 },
    });
    expect(chooseOpenSeat(board)).toMatchObject({ seat: 3, waits: true });
  });
});

describe('a broken table is sent where the next hand comes first', () => {
  // Not a short table: those fill the fullest table first on purpose.
  const source = table('source', [1, 2, 3, 4, 5, 6]);
  it('prefers, among equally full tables, the one whose deal comes soonest', () => {
    const moves = new TableBalancer().breakTable(source, [
      table('a-just-dealt', [1, 2, 3, 4], { handAgeMs: 1_000 }),
      table('b-late-in-hand', [1, 2, 3, 4], { handAgeMs: 50_000 }),
      table('c-between-hands', [1, 2, 3, 4], { handAgeMs: null }),
    ]);
    // Round by round, so the tables stay level, soonest deal first.
    expect(moves.slice(0, 3).map((m) => m.toTableId)).toEqual([
      'c-between-hands',
      'b-late-in-hand',
      'a-just-dealt',
    ]);
  });
  it('never trades an even field for a sooner hand', () => {
    const moves = new TableBalancer().breakTable(source, [
      table('a-shorter', [1, 2, 3], { handAgeMs: 1_000 }),
      table('b-fuller', [1, 2, 3, 4, 5, 6], { handAgeMs: null }),
    ]);
    expect(moves.slice(0, 3).map((m) => m.toTableId)).toEqual(Array(3).fill('a-shorter'));
  });
  it('uses an equally full table that deals at once over one whose only chair waits', () => {
    const moves = new TableBalancer().breakTable(table('source', [5]), [
      table('a-waits', [1, 2, 4, 5, 6, 7, 8, 9], {
        blindAnchors: { smallBlind: 2, bigBlind: 4 },
        handAgeMs: null,
      }),
      table('b-deals', [1, 2, 4, 5, 6, 7, 8, 9], {
        blindAnchors: { smallBlind: 7, bigBlind: 8 },
        handAgeMs: 1_000,
      }),
    ]);
    expect(moves.map((m) => m.toTableId)).toEqual(['b-deals']);
  });
  it('gives every player of the table a distinct chair', () => {
    const moves = new TableBalancer().breakTable(source, [
      table('a', [1, 2, 6, 8], { blindAnchors: { smallBlind: 2, bigBlind: 6 } }),
      table('b', [1, 2, 6, 8], { blindAnchors: { smallBlind: 2, bigBlind: 6 } }),
    ]);
    expect(moves).toHaveLength(6);
    expect(new Set(moves.map((m) => `${m.toTableId}:${m.toSeat}`)).size).toBe(6);
  });
});

describe('a player who has just been moved is not moved again first', () => {
  it('moves somebody who has played here while one can go', () => {
    const big = table('big', [1, 2, 3, 4, 5, 6, 7, 8]);
    // The smallest stack would go first; it only just arrived.
    big.players[0].notDealtYet = true;
    const moves = new TableBalancer().calculateMoves([big, table('small', [1, 2, 3, 4])]);
    expect(moves.length).toBeGreaterThan(0);
    expect(moves.map((m) => m.playerId)).not.toContain('big-1');
  });
  it('still moves them when nobody else can keep the field level', () => {
    const big = table('big', [1, 2, 3, 4, 5, 6, 7, 8]);
    for (const p of big.players) p.notDealtYet = true;
    const moves = new TableBalancer().calculateMoves([big, table('small', [1, 2, 3, 4])]);
    expect(moves.length).toBeGreaterThan(0);
  });
});
