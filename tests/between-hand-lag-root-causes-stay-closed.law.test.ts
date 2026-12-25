/**
 * BETWEEN-HAND LAG DATABASE ROOT CAUSES STAY CLOSED (2026-12-14).
 *
 * Registry: docs/laws.d/between-hand-lag-root-causes-stay-closed.md
 *
 * Pins the permanent database root-cause fixes for the 2026-12-14 Prime Time
 * between-hand lag cascade and Postgres 2XL saturation (tournament_players_public
 * per-row SECURITY DEFINER evaluation, unconditional public.clubs FOR UPDATE in
 * fn_horse_fund_from_treasury, and missing accounting_conversations(conversation_id)
 * index).
 */
import { describe, expect, it } from 'vitest';
import { migrationFiles, readMigration } from './helpers/migrations';

const MIGRATION = '20261215034900_eliminate_between_hand_db_lag_root_causes.sql';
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

  it('evaluates fn_ca_can_read_tournament_roster once per tournament via disjoint UNION ALL while preserving closed-player scrubbing and explicit grants', () => {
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
      'REVOKE ALL ON public.tournament_players_public FROM PUBLIC, anon, authenticated, service_role;'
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

  it('removes unconditional public.clubs FOR UPDATE from fn_horse_fund_from_treasury while keeping rebuy_already_pending (including low-treasury race) and exact pre/post MD5s', () => {
    expect(sql).toContain(
      '-- @replaces-md5: public.fn_horse_fund_from_treasury(uuid,uuid,numeric,uuid)=da0d2dd434d845892698ac84c16e7daf'
    );
    expect(code).toContain("IF md5(v_def) IS DISTINCT FROM 'da0d2dd434d845892698ac84c16e7daf'");
    expect(code).toContain("IF v_got IS DISTINCT FROM 'e1a7be4df8e73826123c2f6ba7750067'");
    const newBlock = code.slice(code.indexOf('$new$'), code.lastIndexOf('$new$'));
    expect(newBlock).not.toContain('FROM public.clubs');
    expect(newBlock).toContain('fn_horse_fund_from_treasury_before_maintenance_gate');
    expect(newBlock).toContain(
      "v_response->>'error' IN ('pending_addon_in_flight', 'insufficient club treasury')"
    );
    expect(newBlock).toContain("'rebuy_already_pending'");
    expect(newBlock).toContain('fn_release_entry_purchase_claim');
  });
});
