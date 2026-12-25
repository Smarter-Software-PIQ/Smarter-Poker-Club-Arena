import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
const read = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');
const migration = read(
  'supabase/migrations/20261210154729_digest_excludes_explicit_synthetic_drills.sql'
);
const native = read('scripts/ci/test-digest-synthetic-drills.mjs');

describe('an explicit synthetic drill is neither a production outage nor a verified repair', () => {
  it('changes the three owning functions atomically without rewriting historical rows', () => {
    for (const name of [
      'fn_sp_daily_metrics_compute',
      'fn_sp_digest_attention',
      'fn_sp_original_alert_proof',
    ]) {
      expect(migration).toContain(`SYNTHETIC_DRILL_PREIMAGE_CHANGED: ${name}`);
      expect(migration).toContain(`SYNTHETIC_DRILL_POSTIMAGE_MISMATCH: ${name}`);
    }
    expect(migration.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(migration.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(migration).toContain("SET LOCAL lock_timeout = '2s'");
    expect(migration).toContain("SET LOCAL statement_timeout = '8s'");
    expect(migration).not.toMatch(
      /\b(?:UPDATE|DELETE\s+FROM|INSERT\s+INTO)\s+(?:public\.)?(?:operational_alert_events|sp_daily_metrics|financial_alerts)\b/i
    );
  });
  it('requires typed provenance and a current substantive review; recovery never verifies the drill', () => {
    expect(migration).toContain("COALESCE(payload->'drill'='true'::jsonb,false)");
    expect(migration).toContain("COALESCE(investigation_status='test',false)");
    expect(migration).toContain("'kind','synthetic_drill','synthetic',true");
    expect(migration).toContain("'reviewed',reviewed,'verified',false");
    expect(migration).toContain("'recovered',false,'recovered_at',NULL,'recovery',NULL");
    expect(migration).toContain('original.investigation_touched_at>=v_last_firing_at');
    expect(migration).toContain('BETWEEN v_last_firing_at AND now()');
    expect(migration).toContain('failure_observation AND production_observation');
    expect(migration).toContain('jsonb_agg(id ORDER BY id)');
  });
  it('enforces a real PostgreSQL17 before/after proof through the existing required accounting shard', () => {
    expect(read('scripts/ci/test-digest-original-alerts.py')).toContain(
      "root/'scripts/ci/test-digest-synthetic-drills.mjs'"
    );
    expect(read('.github/workflows/ci.yml')).toContain(
      'run: python3 -B scripts/ci/test-digest-original-alerts.py'
    );
    expect(native).toContain('await q(migration)');
    expect(native).toContain('reproduce two drills inflating three production failures');
    expect(native).toContain('concurrentDriftAtomicRollback: true');
    expect(native).toContain('malformedStaleAndFutureReviewRefused: true');
    expect(native).toContain('sourceRowsAndStoredMetricsUnchanged: true');
    expect(native).not.toMatch(/describe\.skip|process\.exit\(0\)/);
  });
});
