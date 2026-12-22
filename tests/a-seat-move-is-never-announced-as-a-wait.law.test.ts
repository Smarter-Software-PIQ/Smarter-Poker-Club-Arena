/**
 * A SEAT MOVE IS NEVER ANNOUNCED AS A WAIT (owner ruling 2026-12-22).
 *
 * Dan, with a screenshot of Nightly 35K table 84 (hand 63117503) showing a
 * "Balancing Tables / Next Hand Starts Momentarily" pill over a breaking
 * table: "Users should never get a 'Balancing Tables' 'Next Hand Starts
 * Momentarilly' notification, tables should auto break in real time and
 * directly move the players when they are needed / ready... players should
 * never be 'waiting' in an online MTT."
 *
 * The pill was added on 2026-11-21 (#11654) and keyed on the engine's
 * `tournament_move` pause owner, which is raised the moment a table is chosen
 * to give up a player or to break. It therefore showed through the ordinary
 * showdown hold of every balance move and table break (about 1,800 a day),
 * including moves that landed before the table's normal next deal, and on a
 * breaking table its promise of a next hand was false. A second form with the
 * same title was shown to the last player left on a breaking table.
 *
 * The law: no pause-owner combination that is only a seat move selects a
 * banner, no banner carries those words, and the table page has no
 * lone-player "waiting to be moved" banner. The banners that describe a real
 * tournament state (hand-for-hand, chests opening, final-table deal, terminal
 * closeout) are unchanged. The wait itself is fixed in the engine:
 * server/src/tournament/aBreakingTableIsMovedAtItsOwnBoundary.law.test.ts.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { selectBoundaryHoldBanner } from '../src/utils/boundaryHoldBanner';

const read = (path: string) => readFileSync(resolve(__dirname, '..', path), 'utf8');

const OWNERS = [
  'tournament_move',
  'hand_for_hand',
  'mystery_bounty_hold',
  'final_table_deal',
  'terminal_closeout',
  'maintenance',
  'deal_hold',
  'weekly_payout',
];

describe('a seat move is never announced as a wait', () => {
  it('selects no banner when the only hold is a seat move', () => {
    for (const handForHand of [undefined, false]) {
      for (const breakActive of [undefined, false, true]) {
        expect(
          selectBoundaryHoldBanner({
            isTournament: true,
            isHandInProgress: false,
            handForHand,
            pauseOwners: ['tournament_move'],
            breakActive,
          })
        ).toBeNull();
      }
    }
  });

  it('never returns a seat-move banner or its words for any combination of owners', () => {
    for (let mask = 0; mask < 1 << OWNERS.length; mask++) {
      const pauseOwners = OWNERS.filter((_, i) => mask & (1 << i));
      for (const handForHand of [undefined, true, false]) {
        const banner = selectBoundaryHoldBanner({
          isTournament: true,
          isHandInProgress: false,
          handForHand,
          pauseOwners,
        });
        if (!banner) continue;
        expect(banner.kind).not.toBe('tournament_move');
        expect(banner.kind).not.toBe('awaiting_balance');
        expect(`${banner.title} ${banner.detail}`).not.toMatch(/balanc|momentar|move you/i);
      }
    }
  });

  it('adding a seat move to another hold changes nothing on the felt', () => {
    for (const other of OWNERS.filter((owner) => owner !== 'tournament_move')) {
      const without = selectBoundaryHoldBanner({
        isTournament: true,
        isHandInProgress: false,
        pauseOwners: [other],
      });
      const withMove = selectBoundaryHoldBanner({
        isTournament: true,
        isHandInProgress: false,
        pauseOwners: [other, 'tournament_move'],
      });
      expect(withMove).toEqual(without);
    }
  });

  it('keeps the words and the lone-player banner out of the client source', () => {
    const selector = read('src/utils/boundaryHoldBanner.ts');
    const code = selector.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    expect(code).not.toMatch(/Balancing Tables/);
    expect(code).not.toMatch(/Next Hand Starts Momentarily/);
    expect(code).not.toMatch(/Waiting To Move You/);
    expect(code).not.toMatch(/awaiting_balance|awaitingBalance/);
    expect(code).not.toMatch(/kind: 'tournament_move'/);

    const page = read('src/pages/TablePage.tsx');
    expect(page).not.toMatch(/Balancing Tables/);
    expect(page).not.toMatch(/Next Hand Starts Momentarily/);
    expect(page).not.toMatch(/isAwaitingTournamentBalance|awaitingBalance/);
  });
});
