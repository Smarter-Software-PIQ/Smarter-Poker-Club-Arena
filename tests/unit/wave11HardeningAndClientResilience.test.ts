import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HEALTH_SQL, evaluateHealthGate } from '../../scripts/ops/db-perf-health-check.mjs';
import {
  CRITICAL_EMBED_PROBES,
  evaluateEmbedProbeResponse,
} from '../../scripts/ops/postgrest-embed-smoke.mjs';

describe('Wave 11 & Wave 14A: full-stack health gate, PostgREST embed smoke, and TournamentDetails resilience', () => {
  it('db-perf-health-check.mjs scopes hand_submission_disposals by PK, excludes soft-deleted/young/sitting-out tables, and gates on pgrst200_count_15m', () => {
    expect(HEALTH_SQL).toContain('pgrst200_count_15m');
    expect(HEALTH_SQL).toContain('recent_client_errors_15m');
    expect(HEALTH_SQL).toContain('public.client_error_events');
    // PK-scoped lookup on 47 GB hand_submission_disposals (never seq-scan by submission_id alone).
    expect(HEALTH_SQL).toContain('d.table_id = hs.table_id');
    expect(HEALTH_SQL).toContain('d.hand_number = hs.hand_number');
    // Soft-deleted tables, newly created/filled tables (<15m), and sitting-out seats must not false-positive.
    expect(HEALTH_SQL).toContain('COALESCE(t.is_deleted, false) = false');
    expect(HEALTH_SQL).toContain(
      "COALESCE(t.updated_at, t.created_at) < now() - interval '15 minutes'"
    );
    expect(HEALTH_SQL).toContain('COALESCE(s.is_sitting_out, false) = false');
    expect(HEALTH_SQL).toContain('s.stack > 0');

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

  it('postgrest-embed-smoke.mjs probes tournament_players_public -> profiles!user_id, rejects 401 false-greens, enforces timeout, and fails on PGRST200', () => {
    expect(CRITICAL_EMBED_PROBES.some((p) => p.path.includes('tournament_players_public'))).toBe(
      true
    );
    expect(
      evaluateEmbedProbeResponse(200, '[{"id":"1","profile":{"player_number":"42"}}]').ok
    ).toBe(true);
    expect(evaluateEmbedProbeResponse(403, '{"message":"permission denied"}').ok).toBe(true);
    // 401 (invalid/expired JWT) fails before embed resolution and must never pass.
    expect(evaluateEmbedProbeResponse(401, '{"message":"JWT expired"}').ok).toBe(false);

    const pgrst200 = evaluateEmbedProbeResponse(
      400,
      '{"code":"PGRST200","message":"Could not find a relationship between \'tournament_players_public\' and \'profiles\' in the schema cache"}'
    );
    expect(pgrst200.ok).toBe(false);
    expect(pgrst200.reason).toContain('PostgREST relationship missing');

    const smokeSrc = readFileSync(
      resolve(import.meta.dirname, '../../scripts/ops/postgrest-embed-smoke.mjs'),
      'utf8'
    );
    expect(smokeSrc).toContain('AbortSignal.timeout(');
  });

  it('TournamentDetails.tsx passes owner abort signal to the tables read and only resets detailsOutage on complete snapshots', () => {
    const src = readFileSync(
      resolve(import.meta.dirname, '../../src/pages/tournament/TournamentDetails.tsx'),
      'utf8'
    );
    const parallelIdx = src.indexOf('const [standingsRes, tablesRes] = await Promise.all([');
    expect(parallelIdx).toBeGreaterThan(-1);
    const tablesErrIdx = src.indexOf('if (tablesErr)', parallelIdx);
    expect(tablesErrIdx).toBeGreaterThan(parallelIdx);
    const tablesReadSlice = src.slice(parallelIdx, tablesErrIdx);
    expect(tablesReadSlice).toContain('{ signal: owner.controller.signal }');
    expect(tablesReadSlice).toContain('.limit(200)');

    const completeIdx = src.indexOf('if (complete) {\n          detailsOutage.succeed();');
    expect(completeIdx).toBeGreaterThan(-1);
  });
});
