import { describe, expect, it } from 'vitest';
import {
  HEALTH_SQL,
  SLOW_HOT_RPC_MIN_CALLS,
  SLOW_HOT_RPC_WARN_MEAN_MS,
  evaluateHealthGate,
  evaluateHealthWarnings,
} from '../scripts/ops/db-perf-health-check.mjs';

describe('db-perf-health-check slow_hot_rpcs canary', () => {
  it('queries pg_stat_statements for slow high-frequency RPCs in HEALTH_SQL', () => {
    expect(HEALTH_SQL).toContain("'slow_hot_rpcs'");
    expect(HEALTH_SQL).toContain('FROM pg_stat_statements');
    expect(HEALTH_SQL).toContain('mean_exec_time >= 50');
    expect(HEALTH_SQL).toContain('calls >= 20');
  });

  it('surfaces advisory warnings for slow_hot_rpcs without breaking hard gate behavior', () => {
    const report = {
      cache: { heap_hit_pct: 99.8 },
      severe_bloat_count: 0,
      bloated_tables: [],
      idle_in_tx_over_60s: [],
      stranded_retained_hands: [],
      frozen_seated_tables: [],
      pgrst200_count_15m: 0,
      slow_hot_rpcs: [
        {
          calls: SLOW_HOT_RPC_MIN_CALLS + 10,
          mean_ms: SLOW_HOT_RPC_WARN_MEAN_MS + 25,
          total_ms: 2250,
          snippet: 'SELECT * FROM fn_promo_fee_calc($1)',
        },
      ],
    };

    expect(evaluateHealthGate(report)).toEqual([]);
    const warnings = evaluateHealthWarnings(report);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('75ms x 30');
    expect(warnings[0]).toContain('fn_promo_fee_calc');
  });

  it('emits no warnings when slow_hot_rpcs is empty or below thresholds', () => {
    expect(evaluateHealthWarnings({ slow_hot_rpcs: [] })).toEqual([]);
    expect(
      evaluateHealthWarnings({
        slow_hot_rpcs: [{ calls: 5, mean_ms: 120, snippet: 'one-off' }],
      })
    ).toEqual([]);
  });
});
