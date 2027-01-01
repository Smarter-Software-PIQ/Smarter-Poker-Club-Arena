/**
 * A PROVIDER ACCOUNT CHANGE REACHES PRODUCTION ALERTS (2026-12-11, security
 * swarm item 2). Migration 20261212000543; native proof
 * tests/sql/provider-account-watch-2026-12-11/run.sh; the reader is World Hub
 * pages/api/internal/provider-account-watch.js (Open Claw, daily).
 *
 * Pins: both functions are service-role only, the baseline tables reach no
 * browser role, the first run of a kind only baselines, and CI runs the proof.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const FILE = '20261212000543_a_provider_account_change_reaches_production_alerts.sql';
const read = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8');
const sql = read(`supabase/migrations/${FILE}`);

describe('a provider account change reaches Production Alerts', () => {
  it('both functions are service-role only', () => {
    for (const sig of [
      'fn_provider_account_observe(text, jsonb, jsonb, jsonb)',
      'fn_provider_account_database_roles()',
    ]) {
      expect(sql).toContain(
        `REVOKE ALL ON FUNCTION public.${sig} FROM PUBLIC, anon, authenticated;`
      );
      expect(sql).toContain(`GRANT EXECUTE ON FUNCTION public.${sig} TO service_role;`);
    }
    expect(sql).not.toMatch(/GRANT[^;]*TO[^;]*\b(anon|authenticated)\b/i);
    expect(sql).toMatch(
      /REVOKE ALL ON smarter_private\.%I FROM PUBLIC, anon, authenticated, service_role/
    );
  });

  it('the first complete listing of a kind is the baseline and alerts nothing', () => {
    expect(sql).toMatch(/First complete listing of this kind: it becomes the baseline, silently\./);
    expect(sql).toMatch(/IF v_wm IS NULL THEN[\s\S]{0,400}CONTINUE;/);
  });

  it('the native proof installs this file and CI runs it', () => {
    expect(read('tests/sql/provider-account-watch-2026-12-11/run.sh')).toContain(FILE);
    expect(read('.github/workflows/migration-pg17-proofs.yml')).toContain(
      'bash tests/sql/provider-account-watch-2026-12-11/run.sh'
    );
  });

  it('only a stricter rule made by our own account is recorded instead of told', () => {
    const ours = read(
      'supabase/migrations/20270101194500_a_rule_our_own_account_made_stricter_is_recorded.sql'
    );
    // One account, and only for a ruleset that changed. Widening either is a decision about what he is not told.
    expect(ours.match(/'(User|Bot|Integration|Organization):\d+'/g)).toEqual(["'User:254329056'"]);
    expect(ours).toContain("v_kind = 'ruleset' AND r.change = 'changed'");
    expect(ours).toContain("THEN 'warning' ELSE r.severity END");
    expect(ours).not.toContain('ProviderAccountEvent');
    expect(read('tests/sql/provider-account-watch-2026-12-11/run.sh')).toContain(
      'our-own-ruleset.sql'
    );
  });
});
