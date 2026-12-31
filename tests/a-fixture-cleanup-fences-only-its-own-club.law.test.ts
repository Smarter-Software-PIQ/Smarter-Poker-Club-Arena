import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/*
 * smarter_private.cancellation_lane reads its argument as an event. A club id is no plain
 * event, so it took the platform lane: a test club's cleanup held every hand on every table
 * for 2.1 s, nine times in the day to 2026-12-31 03:10Z. The lock itself is proved on real
 * PostgreSQL in tests/unit/playedHeadsUpClubRetirement.pg.test.ts.
 */
const DIR = 'supabase/migrations';
const FIX = '20261231031328_a_fixture_cleanup_fences_only_its_own_club.sql';
const FIRST = '20261114200423_retire_played_heads_up_certification_clubs.sql';
const CLUB_IN_EVENT_LANE =
  /(?:PERFORM|SELECT|:=)\s+smarter_private\.cancellation_lane\s*\(\s*[a-z_.]*club/i;
const code = (sql: string) => sql.replace(/^\s*--[^\n]*$/gm, '');

describe('a fixture cleanup fences only its own club', () => {
  it('no migration but the one this repairs hands a club to the cancellation lane', () => {
    const offenders = readdirSync(DIR)
      .filter((file) => file.endsWith('.sql') && file !== FIX)
      .filter((file) => CLUB_IN_EVENT_LANE.test(code(readFileSync(`${DIR}/${file}`, 'utf8'))));
    expect(offenders).toEqual([FIRST]);
  });

  it('the live catalog is asked the same question by the lane doctrine', () => {
    const sql = readFileSync(`${DIR}/${FIX}`, 'utf8');
    expect(sql).toContain("'rule', 'a_club_never_takes_the_cancellation_lane'");
    const check = readFileSync('scripts/ci/check-settlement-lane-doctrine.mjs', 'utf8');
    expect(check).toContain('fn_ca_settlement_lane_doctrine');
  });
});
