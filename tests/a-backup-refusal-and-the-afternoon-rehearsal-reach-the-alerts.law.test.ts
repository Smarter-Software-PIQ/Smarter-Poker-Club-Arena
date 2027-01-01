/**
 * LAW - A BACKUP REFUSAL AND THE AFTERNOON REHEARSAL REACH THE ALERTS (2026-12-18).
 *
 * At 4:58 PM CST on 2026-12-18 Backup certification refused the candidate for
 * the 7:00 PM engine cycle (check_lightning_eviction_invariants). The refusal
 * was a commit status nobody read, and the Lightning prime-time rehearsal ran
 * only on pull requests, so nothing tested tonight's build before tonight. The
 * cycle was lost and the reason found afterwards. Now:
 *   - .github/workflows/backup-certification-refusal-reaches-the-alerts.yml
 *     reads backup-engine/certified after every Backup Engine run and raises each refusal newer than the newest certified
 *     candidate through fn_lightning_ops_notice, naming the reason;
 *   - lightning-afternoon-rehearsal.yml runs at 3:17 PM Chicago on main's
 *     head (tonight's database), charges the evening to the run, and its
 *     notice job tells the lightning alerts failed or passed.
 * docs/changelog/2026-12-18-a-lightning-evening-is-measured-by-its-people.md
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse as yamlParse } from 'yaml';
import { decide } from '../scripts/ci/backup-refusal-notice.mjs';
import { slot } from '../scripts/ci/afternoon-rehearsal-slot.mjs';

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);
const NOW = Date.parse('2026-12-26T17:41:38Z');
const st = (state: string, description = '', target_url = '', created_at?: string) => ({
  state,
  description,
  target_url,
  created_at,
});

describe('a Backup certification refusal is raised, and closed by a later certification', () => {
  it('raises every refusal newer than the newest certified candidate, with its reason', () => {
    const d = decide([
      {
        sha: A,
        status: st(
          'failure',
          'check_lightning_eviction_invariants: 16 stranded anchors',
          'https://x/run/1'
        ),
      },
      { sha: B, status: st('error', 'Backup Engine reached no verdict') },
      { sha: C, status: st('success') },
    ]);
    expect(d.pass).toBeNull();
    // C's certificate carries no time, so it is not known to be fresh: B is raised too.
    expect(d.raise.map((r: any) => r.sha)).toEqual([A, B]);
    expect(d.raise[0].detail).toBe(
      'failure: check_lightning_eviction_invariants: 16 stranded anchors (https://x/run/1)'
    );
  });
  it('closes the open refusals only when the newest decided candidate is certified', () => {
    expect(
      decide([
        { sha: A, status: null },
        { sha: B, status: st('pending') },
        { sha: C, status: st('success') },
      ])
    ).toEqual({
      raise: [],
      unsettled: [],
      pass: C,
    });
  });
  it('a run that tested nothing is not a refusal while a fresh certificate is ready (alert 464172)', () => {
    const rows = (certifiedAt: string) => [
      { sha: A, status: st('error', 'Backup Engine reached no verdict: it tested nothing.') },
      { sha: C, status: st('success', '', '', certifiedAt) },
    ];
    const ready = decide(rows('2026-12-26T17:18:09Z'), NOW);
    expect(ready.raise).toEqual([]);
    expect(ready.unsettled.map((u: any) => u.sha)).toEqual([A]);
    expect(ready.pass).toBe(C);
    // Nothing certified within one cycle: the next cutover is at risk, so it is raised.
    expect(decide(rows('2026-12-26T14:00:00Z'), NOW).raise.map((r: any) => r.sha)).toEqual([A]);
    expect(decide(rows('not a time'), NOW).raise).toHaveLength(1);
    expect(decide([rows('')[0]], NOW).raise).toHaveLength(1);
  });
  it('a real refusal is raised however fresh the last certificate is', () => {
    const d = decide(
      [
        { sha: A, status: st('failure', 'swap rehearsal failed') },
        { sha: B, status: st('error', 'no verdict') },
        { sha: C, status: st('success', '', '', '2026-12-26T17:18:09Z') },
      ],
      NOW
    );
    expect(d.raise.map((r: any) => r.sha)).toEqual([A]);
    expect(d.unsettled.map((u: any) => u.sha)).toEqual([B]);
    expect(d.pass).toBeNull();
  });
  it('never revisits a refusal older than a certified candidate (no churn)', () => {
    const d = decide([
      { sha: C, status: st('success') },
      { sha: A, status: st('failure', 'old') },
    ]);
    expect(d).toEqual({ raise: [], unsettled: [], pass: C });
  });
  it('keeps the detail to one line of 500 characters', () => {
    const d = decide([{ sha: A, status: st('failure', `x\ny${'z'.repeat(900)}`) }]);
    expect(d.raise[0].detail).not.toContain('\n');
    expect(d.raise[0].detail.length).toBeLessThanOrEqual(500);
  });
  it('the workflow runs after every Backup Engine run, from main, with the service role only there', () => {
    const wf = yamlParse(
      read('.github/workflows/backup-certification-refusal-reaches-the-alerts.yml')
    );
    const backup = read('.github/workflows/backup-engine.yml').split('\n')[0];
    expect(backup).toBe(`name: ${wf.on.workflow_run.workflows[0]}`);
    expect(wf.on.workflow_run.types).toEqual(['completed']);
    expect(wf.on.schedule).toBeUndefined(); // no timer of its own (CLAUDE.md 10.85)
    const job = wf.jobs.notice;
    expect(job.environment).toBe('ci-main');
    expect(job.steps[0].with.ref).toBe('${{ github.event.repository.default_branch }}');
    expect(job.steps[1].run).toBe('node scripts/ci/backup-refusal-notice.mjs');
    expect(read('scripts/ci/backup-refusal-notice.mjs')).toContain(
      '/rest/v1/rpc/fn_lightning_ops_notice'
    );
  });
});

describe("the afternoon rehearsal runs on tonight's build at 3 PM Chicago and reaches the alerts", () => {
  const wf = yamlParse(read('.github/workflows/lightning-afternoon-rehearsal.yml'));
  it('is scheduled for 3:17 PM in both seasons, with a backstop', () => {
    expect(wf.on.schedule.map((s: any) => s.cron)).toEqual([
      '17 21 * * *',
      '47 21 * * *',
      '17 20 * * *',
      '47 20 * * *',
    ]);
    expect(slot('17 21 * * *', new Date('2026-12-18T21:17:00Z')).run).toBe(true); // CST
    expect(slot('17 20 * * *', new Date('2026-12-18T20:17:00Z')).run).toBe(false); // 2 PM CST
    expect(slot('17 20 * * *', new Date('2026-07-18T20:17:00Z')).run).toBe(true); // CDT
    expect(slot('17 21 * * *', new Date('2026-07-18T21:17:00Z')).run).toBe(false); // 4 PM CDT
    expect(slot('17 21 * * *', new Date('2026-12-18T23:05:00Z')).run).toBe(false); // after 5 PM
    expect(slot('47 21 * * *', new Date('2026-12-18T21:47:00Z')).backstop).toBe(true);
    expect(slot('47 21 * * *', new Date('2026-12-18T21:47:00Z')).until_utc).toBe(
      '2026-12-18T22:00:00.000Z'
    );
  });
  it("a schedule is never cancelled by another and rehearses main's head with nothing on top", () => {
    expect(wf.concurrency['cancel-in-progress']).toBe(false);
    expect(wf.jobs.scope.if).toBe("github.ref == 'refs/heads/main'");
    const run = wf.jobs.scope.steps.find((s: any) => s.id === 'slot').run as string;
    expect(run).toContain('node scripts/ci/afternoon-rehearsal-slot.mjs "$SCHEDULE"');
    expect(run).toContain(': > changed.txt');
    expect(wf.jobs.scope.outputs.day).toBe('${{ steps.slot.outputs.day }}');
  });
  it("restores production, installs main's queue, and charges the evening to the run", () => {
    const runs = wf.jobs.ordinary.steps.map((s: any) => String(s.run ?? ''));
    expect(runs.some((r: string) => r.includes('restore-schema-for-rehearsal.sh'))).toBe(true);
    expect(runs.some((r: string) => r.includes('rehearse-ordinary-migrations.sh'))).toBe(true);
    const step = wf.jobs.ordinary.steps.find((s: any) =>
      String(s.run ?? '').includes('rehearse-lightning-prime-time-evening.sh')
    );
    expect(step.env.EVENING_ALWAYS_GATED).toBe('1');
    expect(read('scripts/ci/rehearse-lightning-prime-time-evening.sh')).toContain(
      'if [ "${EVENING_ALWAYS_GATED:-0}" = 1 ]; then'
    );
  });
  it('only capture and notice hold ci-main, and neither runs anything but main', () => {
    const withEnv = Object.entries(wf.jobs)
      .filter(([, j]: any) => j.environment)
      .map(([id]) => id)
      .sort();
    expect(withEnv).toEqual(['capture', 'notice']);
    expect(JSON.stringify(wf.jobs.ordinary)).not.toContain('secrets.');
    expect(JSON.stringify(wf.jobs.scope)).not.toContain('secrets.');
    const cap = wf.jobs.capture.steps.find((s: any) =>
      String(s.uses ?? '').startsWith('actions/checkout')
    );
    expect(cap.with.ref).toBe('${{ github.event.repository.default_branch }}');
  });
  it('tells the lightning alerts failed or passed', () => {
    const job = wf.jobs.notice;
    expect(job.needs).toEqual(['scope', 'capture', 'ordinary']);
    expect(job.if).toContain("always() && !((github.event_name == 'workflow_dispatch'");
    expect(job.if).toContain("needs.scope.outputs.rehearse == 'true'");
    expect(job.permissions).toEqual({});
    expect(JSON.stringify(job)).not.toContain('actions/checkout');
    expect(job.steps[0].run).toContain('/rest/v1/rpc/fn_lightning_ops_notice');
    expect(job.steps[0].run).toContain('p_kind: "evening_rehearsal"');
  });
  it('the pull-request workflow keeps its own shape (the afternoon is its own file)', () => {
    const pr = yamlParse(read('.github/workflows/window-migrations-install-before-merge.yml'));
    // workflow_run (2026-12-31): a queued merge group, answered by main's copy; still no schedule here.
    expect(Object.keys(pr.on)).toEqual([
      'pull_request_target',
      'workflow_dispatch',
      'workflow_run',
    ]);
  });
});
