/**
 * LAW: A BORROWED HORSE IS KNOWN BY ITS LOAN, NEVER BY BEING A HORSE (2027-01-01).
 *
 * Four reads ask who is in a club and whose its chips are: where new clubs stall, a new
 * club's first steps, what is left before a union, and who is owed the empty club notice. A Horse the club's own bank lent
 * is not a player who joined, and the chips it holds are the club's. Every other Horse is a
 * player like anybody else (CLAUDE.md 10.5), so the only thing that may tell them apart is
 * the lending record. Behaviour: tests/unit/aBorrowedHorseIsNotAPlayerWhoJoined.pg.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { newestFunction } from './helpers/promoRulesToday';

const code = (name: string) =>
  newestFunction(name.includes('.') ? name : `public.${name}`).replace(/--[^\n]*/g, '');

describe('the reads that count who is in a club', () => {
  it.each([
    ['fn_ca_new_club_progress', 2, 0],
    ['fn_club_first_steps', 1, 0],
    // A Horse who owns a club has no bell to read.
    ['smarter_private.empty_clubs_due', 1, 1],
    // Its six older questions leave every Horse's own chips alone (Dan, August 26, 2026).
    ['fn_club_union_join_blockers', 1, 6],
  ])('%s asks the lending record, and asks no more than it did about Horses', (name, asks, old) => {
    const body = code(name);
    expect(body.match(/smarter_private\.club_horse_visits/g)).toHaveLength(asks);
    expect(body.match(/is_horse/g) ?? []).toHaveLength(old);
  });

  it('leaves a game played with borrowed Horses a first game', () => {
    const played = code('fn_club_first_steps').split('v_played :=')[1];
    expect(played).not.toContain('club_horse_visits');
  });
});
