/**
 * LAW: A HAND DELAY IS CRITICAL ONLY WHEN ENOUGH HANDS WERE SLOW (2026-12-31, alert 466578).
 *
 * The owner was paged at 6:19 AM on 7 slow hands of 116 (p95 254 ms, budget 250 ms). The fault was
 * real and small, so it belongs to the agents: a warning. The 250 ms budget, the three windows and
 * every proven incident of December stay as they were, which
 * scripts/ci/test-hand-delay-needs-enough-slow-hands.py replays on PostgreSQL. A single hand held for
 * 8 seconds is critical however few were slow, and a warning waits for an agent after the delay ends,
 * which scripts/ci/test-a-resolved-hand-delay-warning-stays-open.py proves on production's triggers.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ENGINE_BETWEEN_HANDS_BUDGET_MS } from '../server/src/config/handCompletionSpec';

const ROOT = join(__dirname, '..');
const DIR = join(ROOT, 'supabase/migrations');
const FILE = readdirSync(DIR).find((f) =>
  f.endsWith('_a_hand_delay_pages_on_enough_slow_hands.sql')
)!;
const sql = readFileSync(join(DIR, FILE), 'utf8');
const proof = readFileSync(
  join(ROOT, 'scripts/ci/test-hand-delay-needs-enough-slow-hands.py'),
  'utf8'
);

/** The migration's own bound, as TypeScript, from the numbers it is written with. */
const needed = (hands: number): number => {
  const [, share, z] = /v_hands_15m \* (0\.05) \+ (1\.2816) \* sqrt/.exec(sql)!.map(Number);
  const floor = Number(/c_min_slow constant int := (\d+);/.exec(sql)![1]);
  return Math.max(floor, Math.ceil(hands * share + z * Math.sqrt(hands * share * (1 - share))));
};

describe('a hand delay is critical only when enough hands were slow', () => {
  it.each([
    ['the 6:19 AM page', 116, 7, false],
    ['three slow hands of 55', 55, 3, false],
    ['December 15 09:35Z', 50, 5, true],
    ['December 12, 37 second gaps', 36, 5, true],
    ['December 29 prime time', 1618, 116, true],
  ])('%s: %i hands, %i slow, critical %s', (_name, hands, slow, critical) => {
    expect(slow >= needed(hands)).toBe(critical);
  });

  it('keeps the 250 ms budget and never drops the breach: below the bound it is a warning', () => {
    expect(ENGINE_BETWEEN_HANDS_BUDGET_MS).toBe(250);
    expect(sql).toContain(
      "v_severity := CASE WHEN v_slow_15m >= v_slow_needed OR v_slowest_ms >= c_stall_ms THEN 'critical' ELSE 'warning' END;"
    );
    expect(sql).toContain('c_stall_ms constant int := 8000;');
    expect(sql).not.toMatch(/budget_ms\s*:=|c_min_n\s+constant|c_windows\s+constant/);
  });

  it('a resolved warning stays unread for the agents, and a later rewrite of that rule keeps it', () => {
    const mark = 'HAND_DELAY_WARNING_STAYS_OPEN_20261231';
    const stays = readdirSync(DIR).find((f) =>
      f.endsWith('_a_resolved_hand_delay_warning_stays_open.sql')
    )!;
    expect(readFileSync(join(DIR, stays), 'utf8')).toContain(mark);
    // The one warning that may close by itself is named by the words the watch writes.
    expect(readFileSync(join(DIR, stays), 'utf8')).toContain(
      "LIKE 'replaced by a critical alert:%'"
    );
    expect(sql).toContain("resolution = 'replaced by a critical alert: '");
    for (const f of readdirSync(DIR).filter((x) => x > stays && x.endsWith('.sql'))) {
      const s = readFileSync(join(DIR, f), 'utf8');
      if (
        /CREATE OR REPLACE FUNCTION public\.fn_operational_alert_resolved_twin_closes_firing\(/.test(
          s
        )
      )
        expect(s, f).toContain(mark);
    }
  });

  it('a warning the runbook classified as an intended wait is known by the words it writes', () => {
    const files = readdirSync(DIR);
    const read = (end: string) =>
      readFileSync(join(DIR, files.find((f) => f.endsWith(end))!), 'utf8');
    const words = 'reliability runbook hand_gap_classification: every slow hand ';
    expect(read('_an_intended_wait_is_not_left_unread.sql')).toContain(
      `LIKE '${words}%was an intended wait%'`
    );
    const runbook = files
      .filter((f) => f.endsWith('.sql'))
      .sort()
      .map((f) => readFileSync(join(DIR, f), 'utf8'))
      .filter((s) =>
        /FUNCTION smarter_private\.reliability_runbook_hand_gap_classification\(/.test(s)
      )
      .filter((s) => s.includes('resolution = format('))
      .at(-1)!;
    expect(runbook).toContain(words);
    expect(runbook).toContain('was an intended wait');
  });

  it('a later rewrite of the watch keeps the rule', () => {
    const later = readdirSync(DIR)
      .filter((f) => f > FILE && f.endsWith('.sql'))
      .map((f) => readFileSync(join(DIR, f), 'utf8'))
      .filter((s) => /CREATE OR REPLACE FUNCTION public\.fn_ca_hand_gap_watch\(/.test(s));
    for (const s of later) {
      expect(s).toContain('ENOUGH_SLOW_HANDS_20261231');
      expect(s).toContain('VALUES (v_severity, c_source,');
    }
  });

  it('is proved on PostgreSQL by a workflow, on every incident of the month', () => {
    const wf = readFileSync(join(ROOT, '.github/workflows/hand-gap-watch-proof.yml'), 'utf8');
    expect(wf).toContain('python3 -B scripts/ci/test-hand-delay-needs-enough-slow-hands.py');
    expect(wf).toContain(`supabase/migrations/${FILE}`);
    expect(wf).toContain('python3 -B scripts/ci/test-a-resolved-hand-delay-warning-stays-open.py');
    expect(proof).toContain('NEW: every incident with a proven delay is still critical');
    const fixture = readFileSync(
      join(ROOT, 'scripts/ci/fixtures/hand-delay-replay-202612.txt'),
      'utf8'
    );
    const rows = fixture.split('\n').filter((l) => l && !l.startsWith('#'));
    expect(new Set(rows.map((l) => l.split(' ')[0])).size).toBe(35);
  });
});
