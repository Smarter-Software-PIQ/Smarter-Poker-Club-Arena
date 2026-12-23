/**
 * LAW: the hourly decision-latency read (scripts/ops/horse-decision-latency-by-hour.mjs) judges each worker and each
 * format (cash, tournament) on its own, first hour after boot against the last full hour, by a declared rule, and reads
 * counts only (slow24, 2026-12-20).
 *
 * Why: on Dec 20 the evening's tournament decisions over 50 ms went 3.5% -> 48.6% after the 7 PM boot and were read as
 * "the process slows with age". Pooled numbers hid what was moving: one 818-entrant event growing more expensive as
 * its field shrank, while cash and small events did not move and the same events stayed slow on a fresh process after
 * the 10 PM restart (root cause: docs/horse-root-causes.d/horse-decisions-looked-slower-with-uptime-it-was-big-field-stage.md).
 * This law keeps the read from pooling the populations again or drifting its rule:
 *   A  the rule is the declared one (2x and 1 point, 300+ decisions in both hours), per worker AND format;
 *   B  verdicts and exits: SLOWER 10, CLEAN 0, TOO FEW 14 (no full hour after the first, or nothing judgeable);
 *   C  the SQL is one read-only statement over the record and latency tables that returns aggregates only.
 */
import { describe, expect, it } from 'vitest';

type Cell = { h: number; w: string; f: string; n: number; sk: number; cs: number };
type Judged = { verdict: string; exit: number; flags: { w: string; f: string }[]; last: number };
// a plain .mjs ops script with no type declarations: loaded through a path the type checker does not follow
const SCRIPT: string = '../../../scripts/ops/horse-decision-latency-by-hour.mjs';
const mod = (await import(SCRIPT)) as {
  buildSql: (sinceMs: number, untilMs: number) => string;
  judge: (read: { cells: Cell[] }, w: { sinceMs: number; untilMs: number }) => Judged;
  SLOWDOWN_FACTOR: number;
  SLOWDOWN_FLOOR_PTS: number;
  MIN_PER_HOUR: number;
};

const since = Date.parse('2026-12-21T01:00:40Z');
const hours = (n: number) => ({ sinceMs: since, untilMs: since + n * 3_600_000 });
const cell = (h: number, w: string, f: string, n: number, sk: number): Cell => ({
  h,
  w,
  f,
  n,
  sk,
  cs: 0,
});

describe('the hourly latency read keeps uptime and stage apart', () => {
  it('A: the declared rule', () => {
    expect([mod.SLOWDOWN_FACTOR, mod.SLOWDOWN_FLOOR_PTS, mod.MIN_PER_HOUR]).toEqual([2, 1, 300]);
  });

  it('A: each worker and format is judged alone (a slow tournament hour on one worker does not hide a calm cash one)', () => {
    const j = mod.judge(
      {
        cells: [
          cell(0, '0', 'tournament', 7583, 281),
          cell(2, '0', 'tournament', 18159, 5466),
          cell(0, '0', 'cash', 6950, 21),
          cell(2, '0', 'cash', 7025, 28),
        ],
      },
      hours(3)
    );
    expect(j.verdict).toBe('SLOWER');
    expect(j.exit).toBe(10);
    expect(j.flags.map((x) => `${x.w}/${x.f}`)).toEqual(['0/tournament']);
  });

  it('B: twice as slow but under one point is CLEAN; under 300 decisions is not judged', () => {
    const calm = mod.judge(
      { cells: [cell(0, '1', 'cash', 8000, 8), cell(2, '1', 'cash', 8000, 40)] },
      hours(3)
    );
    expect([calm.verdict, calm.exit]).toEqual(['CLEAN', 0]);
    const thin = mod.judge(
      { cells: [cell(0, '1', 'cash', 299, 1), cell(2, '1', 'cash', 5000, 500)] },
      hours(3)
    );
    expect([thin.verdict, thin.exit]).toEqual(['TOO FEW', 14]);
  });

  it('B: no full hour after the first is TOO FEW (the 10 PM build at 11:15 PM)', () => {
    const j = mod.judge(
      { cells: [cell(0, '0', 'tournament', 5105, 1940), cell(1, '0', 'tournament', 145, 37)] },
      { sinceMs: since, untilMs: since + 74 * 60_000 }
    );
    expect([j.verdict, j.exit, j.last]).toEqual(['TOO FEW', 14, 0]);
  });

  it('C: one read-only statement, aggregates only', () => {
    const sql = mod.buildSql(since, since + 3 * 3_600_000);
    expect(sql).not.toContain(';');
    expect(sql).toMatch(/^WITH /);
    expect(sql).not.toMatch(/\b(insert|update|delete|alter|drop|create|grant|truncate|copy)\b/i);
    expect(sql).toContain('public.ca_horse_decision_records');
    expect(sql).toContain('public.horse_decision_latency');
    // nothing that identifies a hand or a player is selected out
    expect(sql).not.toMatch(/hand_id|user_id|hole|cards/);
  });
});
