/**
 * MIDWAY SATELLITES FEED THREE EVENTS (owner order 2026-12-18 12:44 Chicago).
 *
 * "THESE ARE THE ONLY 3 TOURNAMENTS THAT SHOULD HAVE SATELLITES RUNNING FOR
 * THEM": the Nightly 35K, the Sunday 200 Deep Stack and the daily 100 Chip
 * Mystery Bounty. Satellites were switched off twice by catalog migrations
 * that never looked at them, so every later one must carry the same check.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const MIG_DIR = join(__dirname, '..', 'supabase', 'migrations');
const ORDER = '20261218184808_satellites_run_into_the_daily_100_chip_mystery_bounty.sql';
const CHECK = "RAISE EXCEPTION 'MIDWAY_SATELLITES_FEED_THREE_EVENTS'";
const code = (f: string) => readFileSync(join(MIG_DIR, f), 'utf8').replace(/--[^\n]*/g, '');

describe('Midway satellites feed three events', () => {
  it('the order migration names the three events and checks them', () => {
    const sql = code(ORDER);
    expect(sql).toContain(CHECK);
    expect(sql).toContain(
      '{"Nightly 35K (NLH)": 12, "Sunday 200 Deep Stack": 4, "100 Chip Mystery Bounty - 20K GTD (NLH)": 12}'
    );
  });

  it('every later migration that redefines the Midway catalog runs the same check', () => {
    const blind = readdirSync(MIG_DIR)
      .filter((f) => f.endsWith('.sql') && f > ORDER)
      .filter((f) => {
        const sql = code(f);
        return (
          /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+public\.fn_ca_midway_weekly_catalog\s*\(/i.test(
            sql
          ) && !sql.includes(CHECK)
        );
      });
    expect(
      blind,
      'Copy the MIDWAY_SATELLITES_FEED_THREE_EVENTS check from ' + ORDER + ' into its verify block.'
    ).toEqual([]);
  });
});
