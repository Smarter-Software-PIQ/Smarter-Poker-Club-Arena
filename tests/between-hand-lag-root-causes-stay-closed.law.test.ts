/**
 * BETWEEN-HAND LAG ROOT CAUSES STAY CLOSED (2026-12-14).
 *
 * Registry: docs/laws.d/between-hand-lag-root-causes-stay-closed.md
 *
 * Pins the permanent database and engine root-cause fixes for the 2026-12-14
 * Prime Time between-hand lag cascade (tournament fold p95 4.5-41.5 s, cash
 * horse_top_ups 11-38.6 s, three 69-145 s full-tournament successor drains,
 * Postgres 2XL 95-98% CPU / 4,581 IOPS saturation).
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { migrationFiles, readMigration } from './helpers/migrations';

const ROOT = resolve(__dirname, '..');
const MIGRATION = '20261215034900_eliminate_between_hand_db_lag_root_causes.sql';
const readRepo = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
const stripComments = (sql: string) => sql.replace(/--[^\n]*/g, '');

describe('between-hand lag database root causes stay closed (20261215034900)', () => {
  const sql = readMigration(MIGRATION);
  const code = stripComments(sql);

  it('indexes accounting_conversations(conversation_id) CONCURRENTLY with validity verification', () => {
    expect(sql).toMatch(
      /CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_accounting_conversations_conversation_id\s+ON public\.accounting_conversations \(conversation_id\);/
    );
    expect(code).toContain("'idx_accounting_conversations_conversation_id'");
    expect(code).toContain('i.indisvalid');
    expect(code).toContain('i.indisready');
    expect(code).toContain('i.indislive');
  });

  it('evaluates fn_ca_can_read_tournament_roster once per tournament via disjoint UNION ALL while preserving closed-player scrubbing', () => {
    expect(code).toMatch(
      /CREATE OR REPLACE VIEW public\.tournament_players_public\s+WITH \(security_invoker = false\) AS/
    );
    expect(code).toContain('UNION ALL');
    expect(code).toContain('JOIN public.tournaments auth_t');
    expect(code).toContain('AND public.fn_ca_can_read_tournament_roster(auth_t.id)');
    expect(code).toContain(
      'LEFT JOIN public.ca_closed_player_labels closed ON closed.id = tp.user_id'
    );
    expect(code).toContain(
      'GRANT SELECT ON public.tournament_players_public TO anon, authenticated, service_role;'
    );

    // No later migration may regress tournament_players_public back to per-row filtering.
    for (const file of migrationFiles().filter((f) => f > '20261215034900')) {
      const later = stripComments(readMigration(file));
      if (!/CREATE\s+OR\s+REPLACE\s+VIEW\s+public\.tournament_players_public\b/i.test(later))
        continue;
      expect(later, `${file} must keep per-tournament roster auth join`).toMatch(
        /fn_ca_can_read_tournament_roster\(auth_t\.id\)|JOIN\s+public\.tournaments/i
      );
      expect(later, `${file} must keep ca_closed_player_labels`).toContain(
        'ca_closed_player_labels'
      );
    }
  });

  it('removes unconditional public.clubs FOR UPDATE from fn_horse_fund_from_treasury while keeping rebuy_already_pending and exact pre/post MD5s', () => {
    expect(sql).toContain(
      '-- @replaces-md5: public.fn_horse_fund_from_treasury(uuid,uuid,numeric,uuid)=da0d2dd434d845892698ac84c16e7daf'
    );
    expect(code).toContain("IF md5(v_def) IS DISTINCT FROM 'da0d2dd434d845892698ac84c16e7daf'");
    expect(code).toContain("IF v_got IS DISTINCT FROM '264ca327f5b9a1fced003dfa3cd51d00'");
    const newBlock = code.slice(code.indexOf('$new$'), code.lastIndexOf('$new$'));
    expect(newBlock).not.toContain('FROM public.clubs');
    expect(newBlock).toContain('fn_horse_fund_from_treasury_before_maintenance_gate');
    expect(newBlock).toContain("v_response->>'error' = 'pending_addon_in_flight'");
    expect(newBlock).toContain("'rebuy_already_pending'");
    expect(newBlock).toContain('fn_release_entry_purchase_claim');
  });
});

describe('between-hand lag engine root causes stay closed (2026-12-14)', () => {
  it('GameServer gates stalled-elimination successor drains on actual step/bust progress', () => {
    const gameServer = readRepo('server/src/GameServer.ts');
    expect(gameServer).toContain('STALLED_ELIMINATION_SWEEP_MAX_IN_FLIGHT_MS');
    expect(gameServer).toContain(
      'const msInCurrentStep = stalled.step !== null ? stalled.msInStep : stalled.msInFlight;'
    );
    expect(gameServer).toContain('msInCurrentStep < GameServer.STALLED_ELIMINATION_SWEEP_MS');
  });

  it('HorseOwnPublicHistoryCache reclaims acknowledged payload buffers without wiping acknowledged state', () => {
    const history = readRepo('server/src/engine/horseDecision/ownPublicHistory.ts');
    const budget = readRepo('server/src/engine/horseDecision/ownPublicHistoryBudget.ts');
    expect(budget).toContain('setPreferEvict(');
    expect(history).toContain('acknowledgedDigest?: string;');
    expect(history).toContain('if (entry.acknowledged) {');
    expect(history).toContain('this.retentionBudget.setPreferEvict(entry, true);');
    expect(history).toContain("if (entry?.acknowledged) return 'available';");
  });

  it('EventDatabaseBulkhead bounds serialized process_tournament_rebuy concurrency per event and globally', () => {
    const bulkhead = readRepo('server/src/services/supabase/eventDatabaseBulkhead.ts');
    const client = readRepo('server/src/services/supabase/client.ts');
    expect(bulkhead).toContain('EVENT_DB_REBUY_MAX_IN_FLIGHT');
    expect(bulkhead).toContain('ALL_EVENTS_DB_REBUY_MAX_IN_FLIGHT');
    expect(bulkhead).toContain("'process_tournament_rebuy'");
    expect(bulkhead).toContain('classifyEventDbConcurrencyLane');
    expect(client).toContain('classifyEventDbConcurrencyLane(attemptInput)');
  });
});
