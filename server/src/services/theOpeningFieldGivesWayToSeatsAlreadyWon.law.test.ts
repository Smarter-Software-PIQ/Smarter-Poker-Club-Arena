/**
 * LAW: THE OPENING FIELD GIVES WAY TO THE SEATS ALREADY WON (2026-12-27)
 *
 * Dan 2026-12-23, on the 40K Mystery Bounty: "just keep it under 55k in the
 * future". Horses buy in directly beside its satellite winners since December
 * 27; when the winners alone nearly fill it, the direct buy-ins stop. A winner
 * is never refused. The pools it leads to are replayed in
 * aBountyGuaranteeCountsEveryPaidEntry.law.test.ts.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openingDirectGoal } from './bountyFieldCountsEveryPaidEntry.js';
import { mttPrestartHorseTarget } from './TournamentRecurringService.js';

const ID = 'cf3131a9-ff5e-4f35-b384-0eedc4f7b5bc';
const MIN = 60_000;

describe('the opening field gives way to the seats already won', () => {
  const p = {
    normalGoal: 40,
    guarantee: 40000,
    entryAmount: 90,
    satelliteQualifiers: 400,
    addOnRate: 0.8,
  };
  it('leaves an event whose guarantee is smaller than an ordinary field alone', () => {
    expect(openingDirectGoal({ ...p, guarantee: 250, entryAmount: 9 })).toBe(40);
    expect(openingDirectGoal({ ...p, guarantee: 0 })).toBe(40);
    expect(openingDirectGoal({ ...p, entryAmount: 0 })).toBe(40);
  });

  it('reaches the real ramp: a packed field asks for no more direct buy-ins', () => {
    const ask = (winners: number, direct: number) =>
      mttPrestartHorseTarget({
        tournamentId: ID,
        msUntilStart: MIN,
        maxPlayers: null,
        format_contract: 'mtt-v2',
        variant: 'mystery_bounty',
        currentPlayers: winners + direct,
        satelliteQualifiers: winners,
        guaranteedPrize: 40000,
        buyInPrizeShare: 90,
        fieldGoal: (normalGoal) =>
          openingDirectGoal({ ...p, normalGoal, satelliteQualifiers: winners }),
      });
    expect(ask(181, 21)).toBeGreaterThan(0);
    expect(ask(181, 22)).toBe(0);
    expect(ask(140, 22)).toBeGreaterThan(0);
  });

  it('the engine hands the ramp this limit, with the winners it counted', () => {
    const engine = readFileSync(join(__dirname, '..', 'GameServer.ts'), 'utf8');
    const call = engine.slice(engine.indexOf('const rampTarget = mttPrestartHorseTarget({'));
    // The rule reads these three flags; the board read has to load them.
    const board = engine.slice(engine.indexOf('const registeringPage = await fetchAllRows'));
    expect(board.slice(0, board.indexOf(".eq('status', 'REGISTERING')"))).toMatch(
      /is_pinned, is_bounty, is_pko, is_mystery_bounty'/
    );
    const args = call.slice(0, call.indexOf('const redeemTickets'));
    expect(args).toMatch(/fieldGoal: isGuaranteedBountyMtt\(\{ \.\.\.tournament \}\)\s*\?/);
    expect(args).toMatch(
      /openingDirectGoal\(\{[\s\S]*rosterSatelliteCountsByTournament\?\.get\(tournament\.id\)[\s\S]*HORSE_ADDON_PARTICIPATION_RATE/
    );
  });
});
