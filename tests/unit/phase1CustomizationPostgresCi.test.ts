import { accountingHarnessReadsManifest } from '../../scripts/ci/classify-ci-changes.mjs';
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { classifyChangedPaths } from '../../scripts/ci/classify-ci-changes.mjs';

const ci = parse(readFileSync('.github/workflows/ci.yml', 'utf8'));

describe('Phase 1 customization PostgreSQL qualification is protected CI input', () => {
  it.each([
    'scripts/ci/test-phase1-customization-postgres.py',
    'scripts/ci/test-account-settings-contract.mjs',
    'tests/fixtures/account-settings-contract/bootstrap.sql',
    'tests/fixtures/account-settings-contract/preimage.sql',
    'src/lib/settingsBridge.ts',
    'supabase/migrations/20261210190356_account_settings_accept_color_blind_deck.sql',
    'scripts/ci/final-table-cleanup-batches.mjs',
    'scripts/ci/final-table-cleanup-batches.test.mjs',
    'scripts/ci/fixtures/phase1-customization/bootstrap.sql',
    'scripts/ci/fixtures/phase1-customization/post-apply-invariants.sql',
    'scripts/ci/schema-manifest.d/phase-one-customization.json',
    'scripts/ci/schema-manifest.d/final-table-cleanup.json',
    'supabase/migrations/20261005230204_the_final_table_cleanup_advances_in_bounded_transactions.sql',
    'supabase/migrations/20261005230230_the_final_table_cleanup_seals_its_completed_transition.sql',
    'scripts/ci/phase1-customization-cutover-v1.json',
    'scripts/ci/seal-phase1-customization-cutover.mjs',
    'supabase/migrations/20261005111453_phase_one_customization_ownership_face_decks_and_avatar_styl.sql',
    'supabase/migrations/20261005111523_short_formats_never_reach_final_table.sql',
  ])('routes %s through accounting and source tests', (changedPath) => {
    expect(classifyChangedPaths([changedPath])).toMatchObject({ server: true, tests: true });
  });

  it('runs the native harness once on PostgreSQL 17 shard 1', () => {
    const step = ci.jobs.accounting_postgres.steps.find(
      (candidate: { name?: string }) =>
        candidate.name === 'Phase 1 customization ownership and cutover remain atomic'
    );
    expect(step).toMatchObject({
      if: 'matrix.shard == 1',
      env: {
        PG_BIN: '/usr/lib/postgresql/17/bin',
        PHASE1_PG_WORK_ROOT: '${{ runner.temp }}',
      },
      run: 'node --test scripts/ci/final-table-cleanup-batches.test.mjs\npython3 scripts/ci/test-phase1-customization-postgres.py\n',
    });
    expect(step?.['continue-on-error']).toBeUndefined();
  });

  it('executes the current client contract proof inside the existing native harness', () => {
    const harness = readFileSync('scripts/ci/test-phase1-customization-postgres.py', 'utf8');
    expect(harness).toContain('ROOT / "scripts/ci/test-account-settings-contract.mjs"');
    expect(harness).toContain('require(settings_result.returncode == 0');
    expect(harness).toContain('settings_evidence.get("passed") is True');
    expect(harness).toContain('"current-client-settings-and-rpc-authority-agree"');
    expect(harness).toContain('CREATE DATABASE account_settings_contract;');
    expect(harness).toContain('PORT, str(socket), str(data)');
  });

  it('retains the maintained client interface in the native input census', () => {
    const census = accountingHarnessReadsManifest(process.cwd());
    expect(census.files.has('src/lib/settingsBridge.ts')).toBe(true);
    expect(census.files.has('scripts/ci/test-account-settings-contract.mjs')).toBe(true);
  });
});
