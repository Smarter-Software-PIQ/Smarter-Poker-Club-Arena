/**
 * The atomic create-plus-seal harness runs in the required CI accounting step
 * (shard 3, "Tournament creates retain their original request receipt") through
 * its parent harness, and carries the R6 badge cases against production's
 * captured guard and seal (20261217060744). This pins both, so the cases
 * cannot quietly fall out of CI or out of the harness.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..', '..');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');

describe('the staged create harness covers the multi-day badge in CI', () => {
  it('CI runs the parent harness on PostgreSQL 17 and the parent requires every staged case', () => {
    const ci = read('.github/workflows/ci.yml');
    expect(ci).toMatch(
      /- name: Tournament creates retain their original request receipt\n\s+if: matrix\.shard == 3\n\s+env:\n\s+PG_BIN: \/usr\/lib\/postgresql\/17\/bin\n\s+run: python3 -B scripts\/ci\/test-tournament-create-request\.py/
    );
    const parent = read('scripts/ci/test-tournament-create-request.py');
    expect(parent).toContain("scripts/ci/test-tournament-staged-create-request.py");
    expect(parent).toMatch(/all\(case\.get\('passed'\) is True for case in stage_report\['cases'\]\)/);
  });

  it('the staged harness installs the captured production badge authority and runs the R6 cases', () => {
    const harness = read('scripts/ci/test-tournament-staged-create-request.py');
    for (const name of [
      'badge-authority-is-production',
      'badge-written-with-the-plan',
      'badge-creator-payload-refused',
      'badge-is-permanent',
      'badge-restart-series-refused',
      'badge-add-on-window-refused',
      'badge-withdrawn-refused',
    ]) {
      expect(harness).toContain("'" + name + "'");
    }
    const capture = JSON.parse(read('scripts/ci/fixtures/tournament-create-request/current-badge-authority.json'));
    const signatures = capture.functions.map((f: { signature: string }) => f.signature).sort();
    expect(signatures).toEqual([
      'fn_seal_tournament_stage_plan(uuid,jsonb)',
      'fn_tournament_record_acceptance()',
      'fn_tournaments_refuse_unbuilt_multi_day()',
    ]);
    const guard = capture.functions.find((f: { signature: string }) => f.signature.startsWith('fn_tournaments_refuse'));
    expect(guard.prosrc_md5).toBe('ecd1f31f6276d2a974886465245f9f72');
  });
});
