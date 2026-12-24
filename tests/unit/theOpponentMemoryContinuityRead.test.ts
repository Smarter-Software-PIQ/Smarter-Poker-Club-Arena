/**
 * LAW: the live read of a Horse's opponent memory (scripts/ops/horse-opponent-memory-continuity.mjs) fails when a
 * stored count is above what the Horse's own seating explains, when a count falls inside one view, and when one
 * Horse reads more than one view in one hand (PLO lead-24 worker membug25, 2026-12-22).
 *
 * Why: Dec 20-22 the decision record's opponent counts fell inside one boot on 45% of decisions and 710 decisions
 * stored the worker's process mind (up to 231,000 hands of a Horse) in place of the Horse's view, and nothing read
 * the table for it (docs/horse-root-causes.d/a-horses-opponent-count-falls-inside-a-boot.md). Pinned:
 *   A  the verdicts and exit codes, zero tolerance (owner order 2026-12-22): one count above what the seating
 *      explains, one fall inside one view or one second view in one hand is ACT (11); any fall of a count below the
 *      Horse's previous read is WATCH (10) until the one-memory fix is live and ACT with --zero-falls after; a build
 *      that stores no view says so (12); too few reads 14;
 *   B  the production counts of Dec 21 7:05-10:00 PM Central (26,257 hands, 918,237 reads, 168 implausible, no view
 *      stored) read ACT;
 *   C  the SQL is one read-only SELECT that returns one row of counts (no hand id, seat or player leaves the
 *      database), bounded by the worker's own history window read from its source;
 *   D  (2026-12-23, PLO lead-25 worker memory27) a fall between two hands that overlap in time is counted apart and
 *      is not a fall inside one view: in a Lightning pool a player is dealt his next hand while the one he left is
 *      still played, the record holds no instant per decision, and C2 read ACT on every cash boot of Dec 23 with no
 *      memory lost (PLO4 cash 4:00-5:00 PM Central: 90 of 14,934, all 90 between overlapping hands). A fall between
 *      two hands that do not overlap stays ACT
 *      (docs/horse-root-causes.d/the-memory-read-called-two-overlapping-hands-a-lost-memory.md).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '../..');
// a plain .mjs ops script with no type declarations: loaded through a path the type checker does not follow
const SCRIPT: string = '../../scripts/ops/horse-opponent-memory-continuity.mjs';
type Judged = { verdict: string; exit: number; checks: Array<{ id: string; state: string }> };
const { buildSql, judge, runCli, formatText, OWN_HISTORY_WINDOW_HANDS, IMPLAUSIBLE_SLACK_HANDS } =
  (await import(SCRIPT)) as {
    buildSql: (sinceMs: number, untilMs: number) => string;
    formatText: unknown;
    judge: (counts: unknown, o?: { min?: number; zeroFalls?: boolean }) => Judged;
    runCli: (
      argv: string[],
      deps?: { stdout?: (s: string) => void; stderr?: (s: string) => void; now?: () => number }
    ) => Promise<number>;
    OWN_HISTORY_WINDOW_HANDS: number;
    IMPLAUSIBLE_SLACK_HANDS: number;
  };

const clean = {
  hands: 5000,
  decisions: 40000,
  with_om: 40000,
  reads: 150000,
  implausible: 0,
  implausible_decisions: 0,
  max_count: 180,
  same_view_reads: 120000,
  falls_in_view: 0,
  falls_in_view_under_half: 0,
  horse_hands: 25000,
  many_views: 0,
  falls_all: 0,
  falls_at_dealt_change: 0,
  falls_same_class: 0,
  falls_at_new_view: 0,
  by_disposition: { p: 39800, cu: 150, cr: 50 },
};
const state = (j: Judged, id: string) => j.checks.find((k) => k.id === id)!.state;

describe('the live read of a Horse`s opponent memory', () => {
  it('A: passes a clean boot and fails each defect with its own exit code', () => {
    expect(judge(clean)).toMatchObject({ verdict: 'PASS', exit: 0 });
    const c1 = judge({ ...clean, implausible: 1, implausible_decisions: 1, max_count: 163549 });
    expect(c1).toMatchObject({ verdict: 'ACT', exit: 11 });
    expect(state(c1, 'C1')).toBe('ACT');
    const fall = judge({ ...clean, falls_in_view: 1 });
    expect(fall).toMatchObject({ verdict: 'ACT', exit: 11 });
    expect(state(fall, 'C2')).toBe('ACT');
    const views = judge({ ...clean, many_views: 1 });
    expect(views).toMatchObject({ verdict: 'ACT', exit: 11 });
    expect(state(views, 'C3')).toBe('ACT');
    // a fall with a new view: the measured defect until the one-memory fix is live (WATCH), then forbidden
    const fell = { ...clean, falls_all: 9000, falls_at_dealt_change: 8500, falls_same_class: 7000 };
    expect(judge(fell)).toMatchObject({ verdict: 'WATCH', exit: 10 });
    expect(judge(fell, { zeroFalls: true })).toMatchObject({ verdict: 'ACT', exit: 11 });
    // with the one memory on, only a mirrored hand still on its way to another worker is forgiven
    const lag = { ...clean, falls_all: 4, falls_beyond_lag: 0 };
    expect(judge(lag, { zeroFalls: true })).toMatchObject({ verdict: 'PASS', exit: 0 });
    expect(judge({ ...lag, falls_beyond_lag: 1 }, { zeroFalls: true })).toMatchObject({
      verdict: 'ACT',
      exit: 11,
    });
    const empty = judge({ ...clean, by_disposition: { p: 38000, cu: 2000 } });
    expect(empty).toMatchObject({ verdict: 'WATCH', exit: 10 });
    expect(state(empty, 'C4')).toBe('WATCH');
    expect(judge({ ...clean, reads: 100 })).toMatchObject({ verdict: 'TOO FEW', exit: 14 });
    const noView = judge({ ...clean, with_om: 0, same_view_reads: 0, horse_hands: 0 });
    expect(noView).toMatchObject({ verdict: 'VIEW NOT STORED', exit: 12 });
    expect(judge({ ...noView, falls_all: 5 })).toMatchObject({ verdict: 'WATCH', exit: 10 });
    expect(state(noView, 'C2')).toBe('NOT READ');
  });

  it('B: reads ACT on the production counts of Dec 21 7:05-10:00 PM Central', () => {
    const measured = {
      hands: 26257,
      reads: 918237,
      with_om: 0,
      decisions: 263314,
      falls_all: 88669,
      max_count: 231000,
      many_views: 0,
      horse_hands: 0,
      implausible: 168,
      falls_in_view: 0,
      by_disposition: { none: 263314 },
      same_view_reads: 0,
      falls_at_new_view: 0,
      falls_at_dealt_change: 76658,
      implausible_decisions: 129,
      falls_in_view_under_half: 0,
    };
    expect(judge(measured)).toMatchObject({ verdict: 'ACT', exit: 11 });
  });

  it('C: one read-only SELECT of counts, bounded by the worker`s own history window', async () => {
    const sql = buildSql(Date.parse('2026-12-22T01:05:00Z'), Date.parse('2026-12-22T04:00:00Z'));
    expect(sql.trimStart().startsWith('WITH ')).toBe(true);
    expect(sql).not.toMatch(/\b(insert|update|delete|alter|create|drop|grant|truncate)\b/i);
    expect(sql.split(';').filter((s) => s.trim() !== '')).toHaveLength(1);
    // hand_history is read by key only: with nested loops off, a plain join walks the whole table and times out
    expect(sql).toMatch(/FROM public\.hand_history WHERE id = ANY \(ARRAY\(/);
    expect(sql).not.toMatch(/JOIN public\.hand_history/);
    // the one row it returns is built from counts only
    const returned = sql.slice(sql.lastIndexOf('SELECT jsonb_build_object'));
    expect(returned).not.toMatch(/hand_id|uid|hid|oid|\bseat\b|players/);
    const window = /const MAX_HANDS = (\d+);/.exec(
      readFileSync(resolve(ROOT, 'server/src/engine/horseDecision/ownPublicHistory.ts'), 'utf8')
    );
    expect(window).not.toBeNull();
    expect(OWN_HISTORY_WINDOW_HANDS).toBe(Number(window![1]));
    expect(sql).toContain(
      `rd.n > ${OWN_HISTORY_WINDOW_HANDS + IMPLAUSIBLE_SLACK_HANDS} + coalesce(co.c, 0)`
    );
    const out: string[] = [];
    expect(await runCli(['--since', 'yesterday'], { stderr: () => {} })).toBe(64);
    expect(
      await runCli(['--since', '2026-12-22T01:05:00Z', '--sql'], {
        stdout: (s) => out.push(s),
        now: () => Date.parse('2026-12-23T00:00:00Z'),
      })
    ).toBe(0);
    // never more than six hours from the boot
    expect(out[0]).toContain("played_at < '2026-12-22T07:05:00.000Z'");
  });

  it('D: a fall between two hands that overlap in time is counted apart, any other fall in a view is ACT', () => {
    // the production counts of Dec 23 4:00-5:00 PM Central, PLO4 cash, read with the overlap rule
    const lightning = {
      hands: 779,
      reads: 16625,
      with_om: 6710,
      decisions: 6710,
      falls_all: 2266,
      max_count: 135,
      many_views: 0,
      horse_hands: 3882,
      implausible: 0,
      falls_in_view: 0,
      by_disposition: { p: 6710 },
      same_view_reads: 14934,
      falls_beyond_lag: 2266,
      falls_same_class: 243,
      falls_at_new_view: 2179,
      max_fall_in_flight: 20,
      falls_at_dealt_change: 2179,
      implausible_decisions: 0,
      falls_in_view_in_flight: 90,
      falls_in_view_under_half: 0,
    };
    const j = judge(lightning) as Judged & { fallsInViewInFlight: number; maxFallInFlight: number };
    expect(state(j, 'C2')).toBe('PASS');
    expect(j).toMatchObject({ verdict: 'WATCH', exit: 10 }); // C5, the measured defect, still reads
    expect(j.fallsInViewInFlight).toBe(90);
    expect(j.maxFallInFlight).toBe(20);
    // one fall between hands that do not overlap is still the zero-tolerance defect
    expect(judge({ ...lightning, falls_in_view: 1 })).toMatchObject({ verdict: 'ACT', exit: 11 });
    const sql = buildSql(Date.parse('2026-12-23T22:00:30Z'), Date.parse('2026-12-23T23:00:30Z'));
    // the hand's own start and end arrive with the keyed hand read, and the rule is the overlap of the two hands
    expect(sql).toMatch(
      /SELECT id, players, started_at, ended_at FROM public\.hand_history WHERE id = ANY/
    );
    expect(sql).toContain('lag(ended_at) OVER wv pe');
    expect(sql).toContain('started_at < pe');
    const c2 = sql.slice(sql.indexOf('c2 AS ('), sql.indexOf('hv AS ('));
    // a fall is one or the other, never both and never neither
    expect(c2).toMatch(/n < pn AND NOT \(ph IS DISTINCT FROM hand_id AND pe IS NOT NULL/);
    expect(c2).toMatch(/n < pn AND \(ph IS DISTINCT FROM hand_id AND pe IS NOT NULL/);
    // a hand with no stored start or end is never forgiven
    expect(c2).toContain('pe IS NOT NULL AND started_at IS NOT NULL');
    const text = (formatText as (j: unknown, w: { sinceMs: number; untilMs: number }) => string)(
      j,
      {
        sinceMs: Date.parse('2026-12-23T22:00:30Z'),
        untilMs: Date.parse('2026-12-23T23:00:30Z'),
      }
    );
    expect(text).toContain('overlapped in time');
    expect(text).toContain(': 90, the largest by 20 hands.');
  });
});
