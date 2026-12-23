/**
 * LAW: PRIME-TIME PHASE 6 DB BATCH DOORS, F06 FUSION, SET-BASED TRIGGERS & RULE-HOLD PARITY (2026-12-23)
 *
 * Registry: docs/laws.d/tests-primetime-phase6-db-batch-doors-and-triggers.md
 *
 * Permanently guards Phase 6 Prime-Time (19:30-22:30 America/Chicago) database
 * and additive engine-door hardening:
 *   - supabase/migrations/20261223151500_primetime_batch_doors_f06_fusion_triggers_and_rule_holds.sql
 *   - scripts/ci/schema-manifest.d/primetime-phase6.json
 *   - scripts/sql/hand-gap-unintended-delay.sql
 *   - src/config/handCompletionSpec.ts & server/src/config/handCompletionSpec.ts
 *   - server/src/engine/handCadenceSpec.ts
 *   - server/src/services/supabase/eventDatabaseBulkhead.ts
 *   - server/src/services/F06HandPermit.ts & server/src/services/supabase/handContinuation.ts
 *   - server/src/tournament/tournamentSeatMoveRpc.ts, TournamentManagerBase.ts, TournamentManager.ts
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { migrationCostRisks } from '../scripts/ci/migration-cost-shape.mjs';
import { missingProbes } from '../scripts/ci/migration-function-probes.mjs';
import { lintMigration } from '../scripts/ci/migration-security-lint.mjs';
import { findTournamentHotRowLockViolations } from '../scripts/ci/check-migration-hot-row-locks.mjs';
import { declaredProofs, proofIsRunnable } from '../scripts/ci/check-migrations-are-live.mjs';
import {
  RULE_HOLD_MAX_MS as CLIENT_RULE_HOLD_MAX_MS,
  owedBetweenHandsMs as clientOwedBetweenHandsMs,
} from '../src/config/handCompletionSpec';
import {
  RULE_HOLD_MAX_MS as SERVER_RULE_HOLD_MAX_MS,
  owedBetweenHandsMs as serverOwedBetweenHandsMs,
} from '../server/src/config/handCompletionSpec.js';
import {
  RULE_HOLD_MAX_MS,
  WATCH_GRADED_RULE_HOLD_KINDS,
} from '../server/src/engine/handCadenceSpec.js';
import {
  EVENT_DB_HIGH_PRIORITY_RPCS,
  EVENT_DB_LANE_PURCHASE_RPCS,
  EVENT_DB_SERIALIZED_REBUY_RPCS,
} from '../server/src/services/supabase/eventDatabaseBulkhead.js';
import { F06HandPermit, type F06HandIdentity } from '../server/src/services/F06HandPermit.js';
import {
  handContinuationWriteRefusal,
  retainFusedHandBeginAndSeq0,
} from '../server/src/services/supabase/handContinuation.js';
import { encodePrivateHandContinuation } from '../server/src/engine/PrivateHandContinuation.js';
import { moveTournamentPlayersBatchAtomically } from '../server/src/tournament/tournamentSeatMoveRpc.js';
import { supabase } from '../server/src/services/supabase.js';

const ROOT = resolve(__dirname, '..');
const MIG_NAME = '20261223151500_primetime_batch_doors_f06_fusion_triggers_and_rule_holds.sql';
const PROJ_MIG_NAME = '20261223151600_primetime_projection_after_post_commit_adjacency_skip.sql';
const MIG_PATH = join(ROOT, 'supabase/migrations', MIG_NAME);
const PROJ_MIG_PATH = join(ROOT, 'supabase/migrations', PROJ_MIG_NAME);
const MIG_SQL = readFileSync(MIG_PATH, 'utf8');
const PROJ_MIG_SQL = readFileSync(PROJ_MIG_PATH, 'utf8');
const MANIFEST = JSON.parse(
  readFileSync(join(ROOT, 'scripts/ci/schema-manifest.d/primetime-phase6.json'), 'utf8')
) as { functions: string[] };
const WATCH_SCRIPT_SQL = readFileSync(
  join(ROOT, 'scripts/sql/hand-gap-unintended-delay.sql'),
  'utf8'
);

function extractFunctionBlock(sql: string, signaturePrefix: string): string {
  const start = sql.indexOf(signaturePrefix);
  expect(start, `missing ${signaturePrefix}`).toBeGreaterThanOrEqual(0);
  const afterStart = sql.slice(start);
  const tagMatch = /AS\s+(\$[A-Za-z0-9_]*\$)/.exec(afterStart);
  expect(tagMatch, `missing dollar tag in ${signaturePrefix}`).not.toBeNull();
  const tag = tagMatch![1];
  const bodyStart = tagMatch!.index + tagMatch![0].length;
  const closePos = afterStart.indexOf(tag, bodyStart);
  expect(closePos, `unclosed ${tag} in ${signaturePrefix}`).toBeGreaterThan(bodyStart);
  const afterClose = closePos + tag.length;
  // Include trailing REVOKE/GRANT lines immediately following the function body.
  const tail = afterStart.slice(afterClose);
  const nextStmt = tail.search(
    /\n(?:CREATE\s+OR\s+REPLACE|DO\s+\$|--\s+={4,}|--\s+-{10,}|--\s+@probe-for:)/
  );
  const end = nextStmt >= 0 ? afterClose + nextStmt : afterStart.length;
  return afterStart.slice(0, end);
}

describe('Prime-Time Phase 6 ordinary migration hygiene & CI static gates', () => {
  it('stays 100% ordinary: single BEGIN..COMMIT, zero daily-maintenance DDL, zero em/en-dashes, zero trailing text', () => {
    expect(MIG_SQL).not.toContain('@install-window');
    expect(MIG_SQL).not.toContain('daily-maintenance');
    expect(MIG_SQL).not.toMatch(/[\u2013\u2014]/);
    expect(MIG_SQL).not.toMatch(/ALTER\s+TABLE\s+(?:ONLY\s+)?(?:public\.)?hand_history\b/i);
    expect(MIG_SQL).not.toMatch(
      /(?:CREATE|DROP)\s+TRIGGER\b[\s\S]{0,120}\bON\s+(?:public\.)?hand_history\b/i
    );
    expect(MIG_SQL).not.toMatch(/ALTER\s+PUBLICATION\s+supabase_realtime\s+SET\s+TABLE/i);
    expect(MIG_SQL).not.toMatch(/(?:DELETE\s+FROM|TRUNCATE)\s+smarter_private\.f06_hand_permits/i);
    expect(MIG_SQL).not.toContain("ERRCODE = '40001'");

    const trimmed = MIG_SQL.trimEnd();
    expect(trimmed.endsWith('COMMIT;')).toBe(true);
    expect(MIG_SQL).toContain("SET LOCAL lock_timeout = '2s';");
    expect(MIG_SQL).toContain("SET LOCAL statement_timeout = '8s';");

    const beginPos = MIG_SQL.indexOf('\nBEGIN;\n');
    expect(beginPos).toBeGreaterThan(0);
    const preamble = MIG_SQL.slice(0, beginPos);
    expect(preamble).toContain('-- @live-proof:');
    expect(preamble).toContain(
      '-- @replaces-md5: public.fn_f06_retain_hand_continuation(uuid,uuid,uuid,bigint,bigint,text,text)=64833fbf30f5e2011550f6f59f8a7fab'
    );
  });

  it('passes migration cost-shape, probe coverage, security lint, hot-row-lock, and runnable live-proof gates', () => {
    for (const [name, sql] of [
      [MIG_NAME, MIG_SQL],
      [PROJ_MIG_NAME, PROJ_MIG_SQL],
    ] as const) {
      expect(sql).not.toContain('@install-window');
      expect(sql).not.toContain('daily-maintenance');
      expect(sql).not.toMatch(/[\u2013\u2014]/);
      expect(sql.trimEnd().endsWith('COMMIT;')).toBe(true);
      expect(migrationCostRisks(sql)).toEqual([]);
      expect(missingProbes(sql)).toEqual([]);
      expect(lintMigration(sql, name)).toEqual([]);
      expect(findTournamentHotRowLockViolations(sql, name)).toEqual([]);
      const proofs = declaredProofs(sql);
      expect(proofs.length).toBeGreaterThanOrEqual(1);
      for (const proof of proofs) {
        expect(proofIsRunnable(proof), `non-runnable proof in ${name}: ${proof}`).toBe(true);
      }
    }
  });
});

describe('Prime-Time Phase 6 additive batch & fused F06 SQL doors and bulkhead routing', () => {
  const NEW_PUBLIC_RPCS = [
    'fn_process_tournament_horse_addons_batch',
    'fn_move_tournament_players_batch',
    'fn_ensure_late_registration_capacity_batch',
    'fn_f06_allocate_hand_numbers_batch',
    'fn_f06_begin_and_retain_hand',
  ] as const;

  it('declares all 5 new public RPCs in schema-manifest.d/primetime-phase6.json with engine-only service_role ACLs', () => {
    expect(MANIFEST.functions).toEqual([...NEW_PUBLIC_RPCS]);
    for (const rpc of NEW_PUBLIC_RPCS) {
      const block = extractFunctionBlock(MIG_SQL, `CREATE OR REPLACE FUNCTION public.${rpc}(`);
      expect(block).toContain('SECURITY DEFINER');
      expect(block).toContain('SET search_path TO');
      expect(block).toContain('IF NOT public.fn_caller_is_engine() THEN');
      expect(block).toContain("USING ERRCODE = '28000'");
      expect(block).toMatch(
        new RegExp(
          `REVOKE ALL ON FUNCTION public\\.${rpc}\\([^)]*\\)\\s+FROM PUBLIC, anon, authenticated;`
        )
      );
      expect(block).toMatch(
        new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${rpc}\\([^)]*\\)\\s+TO service_role;`)
      );
      expect(MIG_SQL).toContain(`-- @probe-for: public.${rpc}`);
    }
  });

  it('keeps tournament batch wrappers compliant with fn_ca_settlement_lane_doctrine and deadlock-free', () => {
    const addonsBlock = extractFunctionBlock(
      MIG_SQL,
      'CREATE OR REPLACE FUNCTION public.fn_process_tournament_horse_addons_batch('
    );
    const movesBlock = extractFunctionBlock(
      MIG_SQL,
      'CREATE OR REPLACE FUNCTION public.fn_move_tournament_players_batch('
    );
    for (const block of [addonsBlock, movesBlock]) {
      const bodyOnly = block.replace(/--[^\n]*/g, '');
      expect(bodyOnly).not.toContain('fn_ca_share_tournament_lane_for_rebuy');
      expect(bodyOnly).not.toContain('fn_ca_share_tournament_lane_for_tables');
      expect(bodyOnly).not.toContain('fn_ca_lock_tournament_rebuy_lane');
      expect(
        bodyOnly.match(/PERFORM set_config\('ca\.tournament_rebuy_lane', '', true\);/g)?.length ?? 0
      ).toBeGreaterThanOrEqual(2);
      expect(bodyOnly).toContain('WHEN query_canceled THEN');
    }
    expect(addonsBlock).toContain('AND pr.is_horse IS TRUE');
    expect(addonsBlock).toContain('32');
    expect(movesBlock).toContain('16');
    expect(movesBlock).toContain("'ca:tournament-rebuy-lane:v1:' || p_tournament_id::text");
    expect(movesBlock).toContain('ORDER BY tb.id ASC\n     FOR NO KEY UPDATE;');
  });

  it('rolls back fn_f06_begin_hand when seq 0 retention fails in fn_f06_begin_and_retain_hand and short-circuits seq >= 1 seat distinctness', () => {
    const fusedBlock = extractFunctionBlock(
      MIG_SQL,
      'CREATE OR REPLACE FUNCTION public.fn_f06_begin_and_retain_hand('
    );
    expect(fusedBlock).toContain('v_begin := public.fn_f06_begin_hand(');
    expect(fusedBlock).toContain('v_r0 := public.fn_f06_retain_hand_continuation(');
    expect(fusedBlock).toContain("RAISE EXCEPTION 'F06_FUSED_SEQ0_NOT_OK'");

    const retainBlock = extractFunctionBlock(
      MIG_SQL,
      'CREATE OR REPLACE FUNCTION public.fn_f06_retain_hand_continuation('
    );
    expect(retainBlock).toContain('AND c.payload_sha256 = p_sha256');
    expect(retainBlock).toContain("IF (c_json->'seats') IS DISTINCT FROM (v->'seats') THEN");
    const [updateBranch, insertBranch] = retainBlock.split('\n  ELSE\n');
    expect(updateBranch).not.toContain('count(DISTINCT');
    expect(insertBranch).toContain("count(DISTINCT x->>'user_id')");

    expect(MIG_SQL).toContain('MTT_ADMISSION_CONTRACT_MISSING_OR_UNKNOWN');
    expect(MIG_SQL).toContain('public.fn_f06_allocate_hand_numbers_batch(1000000, 2)');
    const tmbSrc = readFileSync(
      join(ROOT, 'server/src/tournament/TournamentManagerBase.ts'),
      'utf8'
    );
    expect(tmbSrc).toContain(
      'const minCandidate = floor + 1n < 1_000_000n ? 1_000_000n : floor + 1n;'
    );
  });

  it('registers the new batch/fused RPCs in the exact eventDatabaseBulkhead sets', () => {
    expect(EVENT_DB_SERIALIZED_REBUY_RPCS.has('fn_process_tournament_horse_addons_batch')).toBe(
      true
    );
    expect(EVENT_DB_SERIALIZED_REBUY_RPCS.has('fn_move_tournament_players_batch')).toBe(true);
    expect(EVENT_DB_SERIALIZED_REBUY_RPCS.has('fn_ensure_late_registration_capacity_batch')).toBe(
      false
    );
    expect(EVENT_DB_LANE_PURCHASE_RPCS.has('fn_process_tournament_horse_addons_batch')).toBe(true);
    expect(EVENT_DB_HIGH_PRIORITY_RPCS.has('fn_move_tournament_players_batch')).toBe(true);
    expect(EVENT_DB_HIGH_PRIORITY_RPCS.has('fn_f06_allocate_hand_numbers_batch')).toBe(true);
    expect(EVENT_DB_HIGH_PRIORITY_RPCS.has('fn_f06_begin_and_retain_hand')).toBe(true);
  });
});

describe('Prime-Time Phase 6 set-based triggers, fillfactor = 80, realtime drop & pruning windows', () => {
  it('rewrites fn_enqueue_hand_daily_missions and fn_horse_exploit_accept_hand as set-based without reading horse identity', () => {
    const dmBlock = extractFunctionBlock(
      MIG_SQL,
      'CREATE OR REPLACE FUNCTION public.fn_enqueue_hand_daily_missions()'
    );
    expect(dmBlock).not.toMatch(/is_horse/i);
    expect(dmBlock).toContain('user_daily_challenges');
    expect(dmBlock).toContain('completed = false');
    expect(dmBlock).toContain('v_inert');
    expect(dmBlock).toContain('IF v_inert THEN CONTINUE; END IF;');
    expect(dmBlock).toContain('u.user_id = ANY(v_uids)');

    const exploitBlock = extractFunctionBlock(
      MIG_SQL,
      'CREATE OR REPLACE FUNCTION public.fn_horse_exploit_accept_hand()'
    );
    expect(exploitBlock).toContain('INSERT INTO public.horse_exploit_profiles(');
    expect(exploitBlock).toContain('FROM jsonb_each(v_increments) AS actor(key, value)');
    expect(exploitBlock).toContain('ORDER BY actor.key');
    expect(exploitBlock).not.toMatch(/FOR\s+actor\s*,\s*inc\s+IN\s+SELECT/i);

    const projBlock = extractFunctionBlock(
      PROJ_MIG_SQL,
      'CREATE OR REPLACE FUNCTION public.fn_project_hand_side_effects_after_post_commit_20260908('
    );
    expect(projBlock).toContain('st.last_hand_number = v_h.hand_number - 1');
    expect(projBlock).toContain('st.last_hand_number < v_h.hand_number - 1');
    expect(projBlock).toContain('ORDER BY s.uid::uuid');
  });

  it('sets HOT fillfactor = 80 while preserving wave7c autovacuum options, drops zero-subscriber realtime tables guardedly, and tunes pre-peak/prime-time budgets', () => {
    expect(MIG_SQL).toContain(
      'ALTER TABLE smarter_private.f06_hand_permits SET (\n      fillfactor = 80,\n      autovacuum_vacuum_scale_factor = 0.0,'
    );
    expect(MIG_SQL).toContain('ALTER TABLE public.horse_exploit_profiles SET (fillfactor = 80);');
    expect(MIG_SQL).toContain(
      'ALTER TABLE public.horse_brain_activity_rollup SET (fillfactor = 80);'
    );

    expect(MIG_SQL).toContain('ALTER PUBLICATION supabase_realtime DROP TABLE public.audit_trail;');
    expect(MIG_SQL).toContain('ALTER PUBLICATION supabase_realtime DROP TABLE public.unions;');
    expect(MIG_SQL).not.toContain('DROP TABLE public.tournament_manager_wakes');
    expect(MIG_SQL).not.toContain('DROP TABLE public.tournament_bounty_obligations');

    const pruneBlock = extractFunctionBlock(
      MIG_SQL,
      'CREATE OR REPLACE FUNCTION public.sp_prune_hand_state_snapshots('
    );
    expect(pruneBlock).toContain('v_page_cap integer := 50;');
    expect(pruneBlock).toContain('v_page_cap := 20;');
    expect(pruneBlock).toContain('v_page := LEAST(v_page_cap, v_limit - v_seen);');
    expect(pruneBlock).toContain("BETWEEN time '19:35' AND time '19:48'");
    expect(pruneBlock).toContain("BETWEEN time '19:49' AND time '22:30'");
    expect(pruneBlock).toContain('DELETE FROM public.tournament_manager_wakes');
    expect(pruneBlock).toContain('LIMIT 2000');

    const promoBlock = extractFunctionBlock(
      MIG_SQL,
      'CREATE OR REPLACE PROCEDURE public.sp_ca_promo_profit_hourly_sweep('
    );
    expect(promoBlock).toContain("BETWEEN time '19:45' AND time '22:30'");
    expect(promoBlock).toContain('LEAST(v_budget, 6)');
    expect(promoBlock).toContain("COALESCE((to_jsonb(p)->>'is_horse')::boolean, false) ASC");
    expect(promoBlock).toContain('COMMIT;');
  });
});

describe('Prime-Time Phase 6 6-way rule_hold_ms parity & additive engine fallback behavior', () => {
  it('keeps src and server handCompletionSpec byte-identical and clamps tournament ruleHoldMs to 60000 ms across TS and SQL', () => {
    const clientSrc = readFileSync(join(ROOT, 'src/config/handCompletionSpec.ts'), 'utf8');
    const serverSrc = readFileSync(join(ROOT, 'server/src/config/handCompletionSpec.ts'), 'utf8');
    expect(clientSrc).toBe(serverSrc);
    expect(CLIENT_RULE_HOLD_MAX_MS).toBe(60000);
    expect(SERVER_RULE_HOLD_MAX_MS).toBe(60000);
    expect(RULE_HOLD_MAX_MS).toBe(60000);
    expect(WATCH_GRADED_RULE_HOLD_KINDS).toEqual([
      'addon_break',
      'scheduled_break',
      'hand_for_hand',
      'final_table_redraw',
    ]);

    const baseFold = clientOwedBetweenHandsMs({ wentToShowdown: false });
    expect(serverOwedBetweenHandsMs({ wentToShowdown: false, ruleHoldMs: 20000 })).toBe(
      baseFold + 20000
    );
    expect(serverOwedBetweenHandsMs({ wentToShowdown: false, ruleHoldMs: 90000 })).toBe(
      baseFold + 60000
    );
    expect(serverOwedBetweenHandsMs({ wentToShowdown: false, ruleHoldMs: -500 })).toBe(baseFold);

    for (const sqlText of [WATCH_SCRIPT_SQL, MIG_SQL]) {
      expect(sqlText).toContain('60000 AS rule_hold_max_ms');
      expect(sqlText).toContain(
        "('addon_break', 'scheduled_break', 'hand_for_hand', 'final_table_redraw')"
      );
    }
  });

  it('executes fused F06 begin+seq0 in 1 RTT, cancels pre-retention in 0 RTTs, and falls back on PGRST202', async () => {
    const binding: F06HandIdentity = {
      tournament_id: '11111111-1111-4111-8111-111111111111',
      lease_generation: '22222222-2222-4222-8222-222222222222',
      table_id: '33333333-3333-4333-8333-333333333333',
      lifecycle: '1',
      permit_id: '44444444-4444-4444-8444-444444444444',
      hand_number: '1000001',
      custody_id: '55555555-5555-4555-8555-555555555555',
    };
    const seats = [
      {
        user_id: '66666666-6666-4666-8666-666666666661',
        seat_id: '77777777-7777-4777-8777-777777777771',
        seat_joined_at: '2026-12-23T00:00:00.000Z',
        stack_before: 1500,
      },
      {
        user_id: '66666666-6666-4666-8666-666666666662',
        seat_id: '77777777-7777-4777-8777-777777777772',
        seat_joined_at: '2026-12-23T00:00:00.000Z',
        stack_before: 1500,
      },
    ] as const;
    const batch = {
      version: 1 as const,
      sequence: 0,
      controller: '{"handStarted":false,"state":{"players":[]}}',
      events: [],
      engine: {},
    };
    const encoded = encodePrivateHandContinuation({ version: 1, original: binding, seats, batch });

    // 1. Pre-retention cancellation in fused mode makes 0 RPC calls.
    const noRpcCalls: string[] = [];
    const cancelledBeforeSeq0 = new F06HandPermit(
      binding,
      async (name) => {
        noRpcCalls.push(name);
        return { data: null, error: null };
      },
      () => true
    ).enableFusedBeginAndRetain();
    await cancelledBeforeSeq0.reserve();
    expect(cancelledBeforeSeq0.hasPendingFusedBegin()).toBe(true);
    expect(noRpcCalls).toEqual([]);
    await cancelledBeforeSeq0.cancelPreparedHand();
    expect(noRpcCalls).toEqual([]);
    expect(cancelledBeforeSeq0.hasPreparedCancellation()).toBe(true);

    // 2. Happy-path fused begin + seq0 commits in 1 RPC call.
    const fusedCalls: string[] = [];
    const fusedPermit = new F06HandPermit(
      binding,
      async (name, input) => {
        fusedCalls.push(name);
        expect(input.p_seq0_sha256).toBe(encoded.sha256);
        return {
          data: {
            ok: true,
            begin: {
              ok: true,
              tournament_id: binding.tournament_id,
              generation: binding.lease_generation,
              custody_id: binding.custody_id,
              permit_id: binding.permit_id,
              table_id: binding.table_id,
              lifecycle: binding.lifecycle,
              hand_number: binding.hand_number,
              state: 'reserved',
            },
            seq0: {
              ok: true,
              table_id: binding.table_id,
              hand_number: binding.hand_number,
              sequence: '0',
              sha256: encoded.sha256,
              writer_generation: binding.lease_generation,
            },
            seq1: null,
          },
          error: null,
        };
      },
      () => true
    ).enableFusedBeginAndRetain();
    await fusedPermit.reserve();
    fusedPermit.attemptOriginalRetention();
    await retainFusedHandBeginAndSeq0(
      fusedPermit,
      binding,
      binding.lease_generation,
      seats,
      batch,
      () => true
    );
    expect(fusedCalls).toEqual(['fn_f06_begin_and_retain_hand']);
    expect(fusedPermit.hasPendingFusedBegin()).toBe(false);

    // 3. PGRST202 missing-function gracefully falls back to fn_f06_begin_hand + fn_f06_retain_hand_continuation.
    const fallbackCalls: string[] = [];
    let fallbackNotified = false;
    const fallbackPermit = new F06HandPermit(
      binding,
      async (name) => {
        fallbackCalls.push(name);
        if (name === 'fn_f06_begin_and_retain_hand') {
          return {
            data: null,
            error: {
              code: 'PGRST202',
              message: 'Could not find the function public.fn_f06_begin_and_retain_hand',
            },
          };
        }
        return {
          data: {
            ok: true,
            tournament_id: binding.tournament_id,
            generation: binding.lease_generation,
            custody_id: binding.custody_id,
            permit_id: binding.permit_id,
            table_id: binding.table_id,
            lifecycle: binding.lifecycle,
            hand_number: binding.hand_number,
            state: 'reserved',
          },
          error: null,
        };
      },
      () => true
    ).enableFusedBeginAndRetain(() => {
      fallbackNotified = true;
    });
    await fallbackPermit.reserve();
    fallbackPermit.attemptOriginalRetention();
    await retainFusedHandBeginAndSeq0(
      fallbackPermit,
      binding,
      binding.lease_generation,
      seats,
      batch,
      () => true,
      async (name) => {
        fallbackCalls.push(name);
        return {
          data: {
            ok: true,
            table_id: binding.table_id,
            hand_number: binding.hand_number,
            sequence: '0',
            sha256: encoded.sha256,
            writer_generation: binding.lease_generation,
          },
          error: null,
        };
      }
    );
    expect(fallbackNotified).toBe(true);
    expect(fallbackCalls).toEqual([
      'fn_f06_begin_and_retain_hand',
      'fn_f06_begin_hand',
      'fn_f06_retain_hand_continuation',
    ]);

    // 4. source_excluded pre-insert refusal rolls back cleanly and releases in 0 RTTs.
    const refusedCalls: string[] = [];
    const refusedPermit = new F06HandPermit(
      binding,
      async (name) => {
        refusedCalls.push(name);
        return {
          data: {
            ok: false,
            stage: 'begin_hand',
            reason: 'source_excluded',
            begin: { ok: false, reason: 'source_excluded' },
          },
          error: null,
        };
      },
      () => true
    ).enableFusedBeginAndRetain();
    await refusedPermit.reserve();
    refusedPermit.attemptOriginalRetention();
    let caughtError: unknown = null;
    try {
      await retainFusedHandBeginAndSeq0(
        refusedPermit,
        binding,
        binding.lease_generation,
        seats,
        batch,
        () => true
      );
    } catch (err) {
      caughtError = err;
    }
    expect(handContinuationWriteRefusal(caughtError)).toBe('transport_error sqlstate=55000');
    expect(refusedPermit.wasFusedPreInsertBeginRefusal()).toBe(true);
    await refusedPermit.cancelRetainedPreparedHand();
    expect(refusedCalls).toEqual(['fn_f06_begin_and_retain_hand']);
  });

  it('verifies moveTournamentPlayersBatchAtomically receipts, per-move refusals, and PGRST202 fallback', async () => {
    const tournamentId = '11111111-1111-4111-8111-111111111111';
    const inputs = [
      {
        requestId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1',
        tournamentId,
        userId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1',
        sourceTableId: 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1',
        destinationTableId: 'dddddddd-dddd-4ddd-8ddd-ddddddddddd1',
        destinationSeatNumber: 2,
        sourceMode: 'live_source' as const,
      },
      {
        requestId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2',
        tournamentId,
        userId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2',
        sourceTableId: 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1',
        destinationTableId: 'dddddddd-dddd-4ddd-8ddd-ddddddddddd2',
        destinationSeatNumber: 5,
        sourceMode: 'live_source' as const,
      },
    ];

    const spy = vi.spyOn(supabase, 'rpc');
    try {
      spy.mockResolvedValueOnce({
        data: null,
        error: { code: 'PGRST202', message: 'Could not find fn_move_tournament_players_batch' },
      } as never);
      const fallback = await moveTournamentPlayersBatchAtomically(tournamentId, inputs);
      expect(fallback.fallbackRequired).toBe(true);

      spy.mockResolvedValueOnce({
        data: {
          ok: true,
          moved_count: 1,
          failed_count: 1,
          results: [
            {
              request_id: inputs[0].requestId,
              player_id: inputs[0].userId,
              ok: true,
              result: {
                ok: true,
                request_id: inputs[0].requestId,
                replayed: false,
                tournament_id: tournamentId,
                user_id: inputs[0].userId,
                source_table_id: inputs[0].sourceTableId,
                source_seat_id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1',
                source_seat_number: 1,
                destination_table_id: inputs[0].destinationTableId,
                destination_seat_id: 'ffffffff-ffff-4fff-8fff-fffffffffff1',
                destination_seat_number: 2,
                stack: 5000,
                source_mode: 'live_source',
                moved_at: '2026-12-23T15:00:00.000Z',
              },
              sqlstate: null,
              error: null,
            },
            {
              request_id: inputs[1].requestId,
              player_id: inputs[1].userId,
              ok: false,
              result: null,
              sqlstate: '23505',
              error: 'destination seat occupied',
            },
          ],
        },
        error: null,
      } as never);
      const mixed = await moveTournamentPlayersBatchAtomically(tournamentId, inputs);
      expect(mixed.fallbackRequired).toBe(false);
      expect(mixed.outcomes.size).toBe(2);
      expect(mixed.outcomes.get(inputs[0].requestId)?.status).toBe('moved');
      expect(mixed.outcomes.get(inputs[1].requestId)?.status).toBe('refused');
    } finally {
      spy.mockRestore();
    }
  });
});
