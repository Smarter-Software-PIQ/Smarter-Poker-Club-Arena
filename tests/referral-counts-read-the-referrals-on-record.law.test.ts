/**
 * LAW: REFERRAL COUNTS READ THE REFERRALS ON RECORD (2026-12-22).
 *
 * public.referrals is where every referral is recorded. Two screens and the
 * milestone claim counted referral_redemptions instead, which never held a row:
 * everybody saw 0, and eight players past a promised milestone could not be
 * paid. The claim itself is executed on real PostgreSQL by
 * scripts/ci/test-referral-milestones.py.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { referralService } from '../src/services/ReferralService';

const root = process.cwd();
const read = (p: string) => readFileSync(resolve(root, p), 'utf8');
const noSqlComments = (s: string) => s.replace(/--[^\n]*/g, '');
const NAME = 'fn_claim_referral_milestone';

const dir = resolve(root, 'supabase/migrations');
const newest = readdirSync(dir)
  .filter((f) => /^\d{14}_.*\.sql$/.test(f))
  .sort()
  .map((f) => ({ f, sql: noSqlComments(readFileSync(resolve(dir, f), 'utf8')) }))
  .filter((m) => m.sql.includes(`FUNCTION public.${NAME}(p_milestone`))
  .pop()!;
const body = newest.sql.split(`FUNCTION public.${NAME}(p_milestone`)[1].split('$function$')[1];

describe('the milestone claim', () => {
  it('counts completed referrals on record, in whichever migration defines it last', () => {
    expect(body, newest.f).toMatch(
      /FROM public\.referrals r\s+WHERE r\.referrer_id = v_caller\s+AND r\.status = 'completed'\s+AND EXISTS \(SELECT 1 FROM auth\.users u\s+WHERE u\.id = r\.referee_id AND u\.email_confirmed_at IS NOT NULL\)/
    );
    expect(body, newest.f).not.toContain('referral_redemptions');
  });

  it('pays exactly what the panel promises', () => {
    const pays = [...body.matchAll(/WHEN (\d+)\s+THEN (\d+)/g)].map((m) => [+m[1], +m[2]]);
    expect(pays).toEqual(referralService.getMilestones(0).map((m) => [m.count, m.reward]));
  });

  it('is executed on real PostgreSQL in CI', () => {
    expect(read('scripts/ci/test-referral-milestones.py')).toContain(
      '_referral_milestones_count_recorded_referrals.sql'
    );
    expect(read('scripts/ci/test-recorded-referral-placement.py')).toMatch(
      /subprocess\.run\(\[sys\.executable[^\n]*test-referral-milestones\.py[^\n]*check=True\)/
    );
    expect(read('.github/workflows/ci.yml')).toContain(
      'run: python3 -B scripts/ci/test-recorded-referral-placement.py'
    );
  });
});

describe('the app', () => {
  it('never counts referrals from the table nothing writes', () => {
    const readers = readdirSync(resolve(root, 'src'), { recursive: true })
      .map(String)
      .filter((f) => /\.tsx?$/.test(f))
      .filter((f) => /from\(\s*['"]referral_redemptions['"]/.test(read(join('src', f))));
    expect(readers).toEqual([]);
  });
});
