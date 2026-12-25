/**
 * LAW - A MONITOR DOES NOT COUNT THE PLATFORM WORKING AS DESIGNED (2026-12-22).
 *
 * Three alerts fired, one of them critical and one every day for six days, on a
 * notification held for tomorrow's summary, on events nobody entered, and on
 * our own maintenance break. The behaviour is proved on PostgreSQL by
 * scripts/ci/test-three-monitors-postgres.py; this file refuses a later
 * migration that rewrites one of the three readings without the allowance, and
 * keeps the SQL's numbers equal to the engine's.
 */
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const DIR = join(ROOT, 'supabase', 'migrations');
const NAME = '20261223001325_three_monitors_stop_counting_what_is_not_a_fault.sql';
const SQL = readFileSync(join(DIR, NAME), 'utf8');
const later = readdirSync(DIR)
  .filter((f) => /^\d{14}_.+\.sql$/.test(f) && f > NAME)
  .map((f) => [f, readFileSync(join(DIR, f), 'utf8')] as const);

const READINGS: Array<[fn: string, keeps: string]> = [
  ['fn_reliability_controller_health', 'reliability_owner_money_summaries'],
  ['fn_tournament_launch_lateness_metrics', "interval '30 minutes'"],
  ['fn_cash_lightning_experience_rollup', 'fn_cash_lightning_stoppage_ms'],
];

describe('a monitor does not count the platform working as designed', () => {
  for (const [fn, keeps] of READINGS) {
    it(`${fn} is never written again without its allowance`, () => {
      expect(SQL).toContain(keeps);
      const define = new RegExp(
        `CREATE\\s+(?:OR\\s+REPLACE\\s+)?FUNCTION\\s+(?:public\\.)?${fn}\\b`,
        'i'
      );
      for (const [file, body] of later)
        if (define.test(body))
          expect(body, `${file} dropped the allowance in ${fn}`).toContain(keeps);
    });
  }

  it('an empty event is late only after the engine would have cancelled it', async () => {
    const { EMPTY_PAST_START_CANCEL_AFTER_MS } =
      await import('../server/src/tournament/emptyPastStartEvent');
    expect(EMPTY_PAST_START_CANCEL_AFTER_MS).toBe(30 * 60_000);
    expect(SQL).toContain("b.now_at - b.late - b.headroom - interval '30 minutes'");
  });

  it('only a scheduled break of at most twelve minutes is taken off a wait', () => {
    expect(SQL).toContain("l.break_ended_at <= l.break_started_at + interval '12 minutes'");
    expect(SQL).toContain("least(m.break_ends_at, m.break_started_at + interval '12 minutes')");
  });

  it("a person's own disconnect is taken off their Lightning wait, and stays off", () => {
    const name = '20261224222043_a_persons_own_disconnect_is_not_a_lightning_wait.sql';
    const sql = readFileSync(join(DIR, name), 'utf8');
    expect(sql).toContain('fn_cash_lightning_excused_ms(ph.game_id, ph.player_id,');
    expect(sql).toContain('fn_cash_lightning_excused_ms(ps.game_id, ps.player_id,');
    for (const [file, body] of later)
      if (
        file > name &&
        /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:public\.)?fn_cash_lightning_experience_rollup\b/i.test(
          body
        )
      )
        expect(body, `${file} counts a disconnect as a wait`).toContain(
          'fn_cash_lightning_excused_ms'
        );
  });

  it('each false alarm is gone and each real fault still counts, on PostgreSQL', () => {
    const res = spawnSync(
      'python3',
      ['-B', join(ROOT, 'scripts/ci/test-three-monitors-postgres.py')],
      { encoding: 'utf8', timeout: 110_000 }
    );
    expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
    expect(res.stdout).toMatch(/three monitors: 2[56] named checks passed/);
  }, 120_000);
});
