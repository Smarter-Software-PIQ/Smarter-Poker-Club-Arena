/**
 * The drift check of the first call's players-behind table (server/scripts/holdem-tournament-cold-call-behind-fit/fit.ts
 * --check; PLO lead-24 worker coldcall24, 2026-12-22): the option stands on a 25% margin, so the check must say REFIT when the
 * players behind come in less often than that, and must not when they do what the table says. Offline: no database.
 */
import { describe, expect, it } from 'vitest';
import {
  REFIT_BELOW,
  driftOf,
  fit,
  readsOf,
  type ColdCallRow,
} from '../../server/scripts/holdem-tournament-cold-call-behind-fit/fit';
import { COLD_CALL_BEHIND_RATE_MARGIN } from '../../server/src/engine/HorseLogic';
import { coldCallAnswer } from '../../server/src/engine/HorseHoldemTournamentColdCallBehind';

/** Seat 1 is all in for 5 bb, seat 2 calls, seat 3 (30 bb, `inn`) and the blinds answer; stage: a normal event. */
const hand = (
  i: number,
  inn: boolean,
  stage: string | null = 'mtt',
  satellite = false
): ColdCallRow => ({
  bb: 100,
  sbs: 4,
  bbs: 5,
  st: [true, true, false, false, satellite, 90, 12, stage],
  seats: [
    [1, 500, 0, 0],
    [2, 4000, 0, 0],
    [3, 3000, 0, 0],
    [4, 50, 50, 50],
    [5, 0, 100, 100],
  ],
  acts: [
    [1, 'all_in', 500],
    [2, 'call', 500],
    [3, inn ? 'call' : 'fold', inn ? 500 : 0],
    [4, 'fold', 0],
  ],
  who: [1, 2, 3, 4, 5].map((s) => [s, `p${s}-${i % 40}`, 1, s === 3 ? 'A9o' : 'KJo', 0, 0]),
});
const rows = (rate: number, n = 400) =>
  Array.from({ length: n }, (_, i) => hand(i, (i * 0.618) % 1 < rate));

describe('the drift check of the players behind', () => {
  it('reads the answers after a call only, and never a satellite or a hand without its stage', () => {
    const r = readsOf(hand(0, true));
    expect(r.jam).toMatchObject({ behind: 3, size: 5 });
    expect(r.answers.map((a) => [a.role, a.nc, a.act])).toEqual([
      ['open', 1, 'call'],
      ['sb', 2, 'fold'],
    ]);
    expect(readsOf(hand(0, true, null)).answers).toEqual([]);
    expect(readsOf(hand(0, true, 'mtt', true)).answers).toEqual([]);
  });
  it('says REFIT where they come in under three quarters as often as the table, and not where they do as it says', () => {
    expect(REFIT_BELOW).toBe(COLD_CALL_BEHIND_RATE_MARGIN);
    const t = coldCallAnswer(1, 'open', 5, 30);
    const asSaid = t.call + t.shove;
    expect(driftOf(rows(0)).verdict).toBe('refit');
    // the small blind's last half blind goes in about nine times in ten: here always
    const calls = (r: ColdCallRow): ColdCallRow => ({
      ...r,
      acts: [...r.acts.slice(0, 3), [4, 'call', 50]],
    });
    expect(driftOf(rows(asSaid, 4000).map(calls)).verdict).not.toBe('refit');
    expect(driftOf(rows(asSaid, 4000)).verdict).toBe('refit');
  });
  it('a cell needs 30 players, each counted once', () => {
    const f = fit(rows(0.5));
    expect(f.answers['1|open|4']?.players).toBe(40);
    expect(f.answers['1|open|4']?.events).toBe(400);
    expect(fit(rows(0.5).slice(0, 20)).answers['1|open|4']).toBeUndefined();
  });
});
