/**
 * LAW - EVERY ACTIVE MIDWAY SERIES CAN BE POSTED BY THE ENGINE (2027-01-01)
 *
 * The owner asked for small events; the "5 Chip Bounty (NLH)" was added to the
 * schedule and never appeared. Its migration test ran the database half only.
 * The engine half (buildInsertRow) rounded the authored 2 chip bounty up to 5,
 * more than the 4.50 a 5 chip entry funds, and threw on every poll.
 *
 * This runs the real row builder over the live board (29 active series: read
 * from production on 2027-01-01, with the changes of 20270101165646, 20270102171755 and 20270102172737). A new small bounty goes in the fixture with
 * the migration that adds it.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ScheduledTournamentService } from './ScheduledTournamentService.js';

type Series = { name: string; config: Record<string, unknown> & { midwayWeeklyTerms: Terms } };
type Terms = { is_bounty: boolean; is_pko: boolean; is_mystery_bounty: boolean } & Record<
  string,
  unknown
>;
const BOARD = JSON.parse(
  readFileSync(
    resolve(
      dirname(fileURLToPath(import.meta.url)),
      '../../../tests/fixtures/midwayActiveBoard.2027-01-01.json'
    ),
    'utf8'
  )
) as Series[];
// A satellite's builder reads its target event from the database.
const DIRECT = BOARD.filter((s) => s.config.type !== 'satellite');

const build = async (s: Series) => {
  const service = new ScheduledTournamentService() as unknown as {
    buildInsertRow(s: Series, c: unknown, at: Date): Promise<Record<string, unknown> | null>;
  };
  return service.buildInsertRow(s, s.config, new Date('2027-01-05T17:30:00Z'));
};

describe('every active Midway series can be posted', () => {
  it('covers the whole board', () => {
    expect(BOARD).toHaveLength(29);
    expect(DIRECT.map((s) => s.name)).toContain('5 Chip Bounty (NLH)');
    expect(DIRECT.map((s) => s.name)).toContain('5 Chip Deep Stack (NLH)');
    expect(DIRECT.map((s) => s.name)).toContain('10 Chip Rebuy + Add-On (PLO5)');
  });

  it('posts the nightly mystery bounty at 25 chips with 10,000 guaranteed', async () => {
    const mystery = DIRECT.find((s) => s.name === '25 Chip Mystery Bounty (NLH)')!;
    const row = (await build(mystery))!;
    expect(Number(row.buy_in_amount) + Number(row.buy_in_fee)).toBe(25);
    expect(row.guaranteed_prize).toBe(10000);
  });

  it.each(DIRECT.map((s) => [s.name, s] as const))('%s builds a row', async (_name, s) => {
    expect(await build(s)).not.toBeNull();
  });

  it('a fixed bounty is posted at the amount the schedule names', async () => {
    const fixed = DIRECT.filter((s) => {
      const t = s.config.midwayWeeklyTerms;
      return t.is_bounty && !t.is_pko && !t.is_mystery_bounty;
    });
    expect(fixed.length).toBeGreaterThanOrEqual(4);
    for (const s of fixed) {
      expect((await build(s))?.bounty_amount, s.name).toBe(
        Number(s.config.midwayWeeklyTerms.bounty_amount)
      );
    }
  });
});
