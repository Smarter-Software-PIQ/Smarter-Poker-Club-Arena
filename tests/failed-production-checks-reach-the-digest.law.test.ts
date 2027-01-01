/**
 * LAW: every failed production verification check of a Chicago day reaches the owner's daily digest.
 *
 * 2026-12-16: 26 jobs of post-deploy-e2e.yml failed and the 7:00 AM digest named none of them; their outcome lived
 * only in GitHub Actions, which the digest (Supabase service role) cannot read. Pinned here:
 *   1. post-deploy-e2e.yml ends with one recorder job that waits for every other verification job, runs unless the
 *      run was cancelled, and records through scripts/ci/record-production-check-outcomes.mjs with no retry.
 *   2. The recorder writes only through fn_ca_record_production_check_outcomes, which nobody but its owner executes.
 *   3. fn_sp_digest_attention gains exactly one line, before its RETURN, that PREPENDS the item, so the failed checks
 *      are the first item of Needs Your Attention (the email then shows the Daily Update card, whose first row is
 *      Real Player Signups, World Hub src/lib/dailyDigest/render.mjs dailyUpdateRows).
 *   4. The item's rule name is the one scripts/ops/digest-failed-production-checks.mjs (the GitHub reader) uses.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { RULE } from '../scripts/ops/digest-failed-production-checks.mjs';
import { jobsToRecord, pickRevision } from '../scripts/ci/record-production-check-outcomes.mjs';

const wf = parse(readFileSync('.github/workflows/post-deploy-e2e.yml', 'utf8')) as {
  jobs: Record<
    string,
    { needs?: string[]; if?: string; steps?: Array<{ run?: string; env?: Record<string, string> }> }
  >;
};
const file = readdirSync('supabase/migrations').filter((f) =>
  f.endsWith('_production_check_outcomes_reach_the_daily_digest.sql')
);
const sql = readFileSync(`supabase/migrations/${file[0]}`, 'utf8');
const recorderSrc = readFileSync('scripts/ci/record-production-check-outcomes.mjs', 'utf8');

describe('failed production checks reach the daily digest', () => {
  const rec = wf.jobs['record-production-check-outcomes'];

  it('the recorder waits for every other verification job and runs unless cancelled', () => {
    expect(rec).toBeDefined();
    // The two jobs that verify nothing run after it: one ends this run, one ends waiting ones.
    const after = ['retire-replaced-checks', 'stood-down-is-not-green'];
    for (const name of after)
      expect(wf.jobs[name].needs).toContain('record-production-check-outcomes');
    const others = Object.keys(wf.jobs).filter(
      (n) => n !== 'record-production-check-outcomes' && !after.includes(n)
    );
    expect(new Set(rec.needs)).toEqual(new Set(others));
    expect(String(rec.if)).toMatch(/^!cancelled\(\) &&/);
    expect(String(rec.if)).not.toContain('always()');
    const step = rec.steps?.find((s) => s.run?.includes('record-production-check-outcomes.mjs'));
    expect(step?.env?.DATABASE_URL).toBe('${{ secrets.DATABASE_URL }}');
    expect(step?.env?.SELF_JOB_NAME).toBe((rec as { name?: string }).name);
    expect(step?.run).not.toMatch(/\bfor\b|\bwhile\b|\buntil\b|retry/);
  });

  it('records one call, no retry loop, and fails out loud', () => {
    expect(recorderSrc).toContain('public.fn_ca_record_production_check_outcomes(');
    expect(recorderSrc.match(/fn_ca_record_production_check_outcomes\(\$1/g)?.length).toBe(1);
    expect(recorderSrc).not.toMatch(/setTimeout|sleep\(|attempt\s*<|while\s*\(/);
    expect(recorderSrc).toContain('process.exitCode = 1');
  });

  it('records the exact client revision first, skipped jobs and itself never', () => {
    const sha = (c: string) => c.repeat(40);
    expect(
      pickRevision({ CLIENT_SHA: sha('a'), ENGINE_SHA: sha('b'), WORKFLOW_SHA: sha('c') })
    ).toEqual({
      revision: sha('a'),
      source: 'client',
    });
    expect(pickRevision({ CLIENT_SHA: '', ENGINE_SHA: sha('b') })?.source).toBe('engine');
    expect(pickRevision({ CLIENT_SHA: 'abc' })).toBeNull();
    const jobs = jobsToRecord(
      [
        {
          id: 1,
          name: 'A',
          status: 'completed',
          conclusion: 'failure',
          html_url: 'u',
          completed_at: 't',
        },
        { id: 2, name: 'B', status: 'completed', conclusion: 'skipped' },
        { id: 3, name: 'Self', status: 'in_progress', conclusion: null },
        { id: 4, name: 'Self', status: 'completed', conclusion: 'success' },
      ],
      'Self'
    );
    expect(jobs.map((j) => j.id)).toEqual([1]);
  });

  it('only the owner writes, and the digest prepends one item from the ledger only', () => {
    expect(sql).toContain(
      'REVOKE ALL ON FUNCTION public.fn_ca_record_production_check_outcomes(bigint, integer, text, text, text, jsonb)\n  FROM PUBLIC, anon, authenticated, service_role;'
    );
    expect(sql).not.toMatch(
      /GRANT EXECUTE ON FUNCTION public\.fn_ca_record_production_check_outcomes/
    );
    expect(sql).toContain("md5(v_src) <> 'ec58f4cd087f4f8eea5fe3b015dfd9df'");
    expect(sql).toContain(
      'a := public.fn_sp_digest_failed_production_checks(p_day) || a;\\n\\n  RETURN a;'
    );
    const reader = sql.slice(
      sql.indexOf('CREATE FUNCTION public.fn_sp_digest_failed_production_checks'),
      sql.indexOf('REVOKE ALL ON FUNCTION public.fn_sp_digest_failed_production_checks')
    );
    expect(reader.match(/FROM public\.[a-z_]+/g)).toEqual([
      'FROM public.ca_production_check_outcomes',
    ]);
    expect(reader).toContain(`'rule', '${RULE}'`);
    expect(reader).toContain("'dispatch', false");
    expect(sql).not.toContain('\u2014');
  });
});
