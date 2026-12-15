import { describe, expect, it } from 'vitest';
import { evaluateHealthGate, HEALTH_SQL } from '../../scripts/ops/db-perf-health-check.mjs';

describe('Wave 6 audit hardening (db-perf-health-check gate & SQL)', () => {
  it('sets search_path including extensions and computes unbounded severe_bloat_count', () => {
    expect(HEALTH_SQL).toContain('SET search_path = public, extensions;');
    expect(HEALTH_SQL).toContain("'severe_bloat_count'");
    expect(HEALTH_SQL).toContain(
      '(100.0 * n_dead_tup / nullif(n_live_tup + n_dead_tup, 0) > 50) DESC NULLS LAST'
    );
  });

  it('fails the gate when severe_bloat_count > 0 even if bloated_tables display list is truncated', () => {
    const failures = evaluateHealthGate({
      cache: { heap_hit_pct: 99.4, idx_hit_pct: 99.8 },
      severe_bloat_count: 1,
      bloated_tables: [{ table_name: 'public.append_only_archive', dead_pct: 0.0 }],
      idle_in_tx_over_60s: [],
    });
    expect(failures).toEqual(['bloated tables >50% dead: 1']);
  });

  it('fails the gate on low heap_hit_pct or idle_in_transaction > 60s and passes when healthy', () => {
    expect(
      evaluateHealthGate({
        cache: { heap_hit_pct: 99.1 },
        severe_bloat_count: 0,
        bloated_tables: [],
        idle_in_tx_over_60s: [],
      })
    ).toEqual([]);

    const bad = evaluateHealthGate({
      cache: { heap_hit_pct: 92.2 },
      severe_bloat_count: 2,
      bloated_tables: [{ table_name: 'public.data_audit_log', dead_pct: 87.8 }],
      idle_in_tx_over_60s: [{ pid: 123, age_s: 95 }],
    });
    expect(bad).toHaveLength(3);
  });
});
