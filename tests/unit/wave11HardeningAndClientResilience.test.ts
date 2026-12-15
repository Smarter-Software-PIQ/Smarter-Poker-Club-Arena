import { describe, expect, it } from 'vitest';
import { HEALTH_SQL, evaluateHealthGate } from '../../scripts/ops/db-perf-health-check.mjs';
import {
  CRITICAL_EMBED_PROBES,
  evaluateEmbedProbeResponse,
} from '../../scripts/ops/postgrest-embed-smoke.mjs';

describe('Wave 11: full-stack health gate and PostgREST embed smoke probe', () => {
  it('db-perf-health-check.mjs includes recent_client_errors_15m and gates on pgrst200_count_15m', () => {
    expect(HEALTH_SQL).toContain('pgrst200_count_15m');
    expect(HEALTH_SQL).toContain('recent_client_errors_15m');
    expect(HEALTH_SQL).toContain('public.client_error_events');

    const ok = evaluateHealthGate({
      cache: { heap_hit_pct: 99.5 },
      severe_bloat_count: 0,
      bloated_tables: [],
      idle_in_tx_over_60s: [],
      stranded_retained_hands: [],
      frozen_seated_tables: [],
      pgrst200_count_15m: 0,
    });
    expect(ok).toEqual([]);

    const bad = evaluateHealthGate({
      cache: { heap_hit_pct: 99.5 },
      severe_bloat_count: 0,
      bloated_tables: [],
      idle_in_tx_over_60s: [],
      stranded_retained_hands: [],
      frozen_seated_tables: [],
      pgrst200_count_15m: 4,
    });
    expect(bad).toHaveLength(1);
    expect(bad[0]).toContain('pgrst200_count_15m: 4');
  });

  it('postgrest-embed-smoke.mjs probes tournament_players_public -> profiles!user_id and fails on PGRST200', () => {
    expect(CRITICAL_EMBED_PROBES.some((p) => p.path.includes('tournament_players_public'))).toBe(
      true
    );
    expect(
      evaluateEmbedProbeResponse(200, '[{"id":"1","profile":{"player_number":"42"}}]').ok
    ).toBe(true);
    expect(evaluateEmbedProbeResponse(401, '{"message":"JWT expired"}').ok).toBe(true);

    const pgrst200 = evaluateEmbedProbeResponse(
      400,
      '{"code":"PGRST200","message":"Could not find a relationship between \'tournament_players_public\' and \'profiles\' in the schema cache"}'
    );
    expect(pgrst200.ok).toBe(false);
    expect(pgrst200.reason).toContain('PostgREST relationship missing');
  });
});
