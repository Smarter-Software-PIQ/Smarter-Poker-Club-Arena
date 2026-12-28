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

  /** What the ramp asks for one minute before the start, repeated until it asks no more. */
  const openWith = (id: string, winners: number, over: Record<string, unknown> = {}) => {
    let current = winners;
    for (let tick = 0; tick < 200; tick++) {
      const target = mttPrestartHorseTarget({
        tournamentId: id,
        msUntilStart: MIN,
        maxPlayers: null,
        format_contract: 'mtt-v2',
        variant: 'mystery_bounty',
        currentPlayers: current,
        satelliteQualifiers: winners,
        guaranteedPrize: 40000,
        buyInPrizeShare: 90,
        guaranteedBounty: true,
        ...over,
      });
      if (target <= current) return current;
      current = target;
    }
    throw new Error('the ramp never settled');
  };
  const EVENTS = Array.from({ length: 40 }, (_, i) => `${ID}:${i}`);

  it('never opens past what the ceiling allows, whatever else raises the goal', () => {
    // 45 to 60% of the planned field and a floor beside the winners (#14806)
    // ask for up to 180 direct buy-ins; 203 is what a heavy night can carry.
    let unlimited = 0;
    for (const id of EVENTS)
      for (const winners of [0, 54, 130, 140, 181, 200]) {
        expect(openWith(id, winners), `${id}/${winners}`).toBeLessThanOrEqual(
          Math.max(203, winners + 1)
        );
        unlimited = Math.max(unlimited, openWith(id, winners, { guaranteedBounty: false }));
      }
    expect(unlimited).toBeGreaterThan(300); // what it did without the ceiling
  });

  it('still opens with direct buy-ins beside the winners on an ordinary night', () => {
    for (const id of EVENTS) expect(openWith(id, 140)).toBeGreaterThan(140 + 40);
  });

  it('a demand rule that lowers the goal still lowers it, and none can raise it back', () => {
    expect(openWith(ID, 140, { fieldGoal: () => 5 })).toBe(145);
    expect(openWith(ID, 190, { fieldGoal: (n: number) => n })).toBeLessThanOrEqual(203);
  });

  it('every engine path that sizes an opening field reads the flags and passes them', () => {
    const read = (f: string) => readFileSync(join(__dirname, f), 'utf8');
    const engine = read('../GameServer.ts');
    const service = read('TournamentRecurringService.ts');
    for (const [source, call, flagsOf] of [
      [engine, 'const rampTarget = mttPrestartHorseTarget({', 'tournament'],
      [service, 'const target = mttPrestartHorseTarget({', 'entryEvent'],
    ] as const) {
      const from = source.slice(source.indexOf(call));
      const args = from.slice(0, from.search(/\n\s*\}\);/));
      expect(source.split('= mttPrestartHorseTarget({')).toHaveLength(2);
      expect(args).toContain(`guaranteedBounty: isGuaranteedBountyMtt({ ...${flagsOf} })`);
    }
    // isGuaranteedBountyMtt answers false when the columns were never loaded.
    const board = engine.slice(engine.indexOf('const registeringPage = await fetchAllRows'));
    expect(board.slice(0, board.indexOf(".eq('status', 'REGISTERING')"))).toMatch(
      /is_pinned, is_bounty, is_pko, is_mystery_bounty'/
    );
    const entry = service.slice(service.indexOf('data: entryEvent, error: entryEventError'));
    expect(entry.slice(0, entry.indexOf('.maybeSingle()'))).toMatch(
      /is_pinned, is_bounty, is_pko, is_mystery_bounty'/
    );
  });
});
