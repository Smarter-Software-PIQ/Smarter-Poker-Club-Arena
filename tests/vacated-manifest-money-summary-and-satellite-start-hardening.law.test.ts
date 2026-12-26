/**
 * LAW: VACATED PRE-DEAL MANIFEST SEATS, TRUTHFUL OWNER MONEY SUMMARIES,
 *      DEFERRED SATELLITE STARTS & EARLY CLOSES, MTT SATELLITE OVERLAY RISK,
 *      AND OWNER ALERT PUNCTUATION & ATTRIBUTION (2026-12-25).
 *
 * Registry: docs/laws.d/tests-vacated-manifest-money-summary-and-satellite-start-hardening.md
 */
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
const MIG_DIR = resolve(ROOT, 'supabase/migrations');
const VERSION = '20261225223727';
const files = readdirSync(MIG_DIR)
  .filter((f) => /^\d{14}_.+\.sql$/.test(f))
  .sort();
const migFile = files.find((f) => f.startsWith(`${VERSION}_`));
const migSql = migFile ? readFileSync(resolve(MIG_DIR, migFile), 'utf8') : '';
const laterFiles = files
  .filter((f) => f.slice(0, 14) > VERSION)
  .map((f) => [f, readFileSync(resolve(MIG_DIR, f), 'utf8')] as const);

describe('vacated manifest seat, truthful money summary, and satellite start/close hardening law', () => {
  it('ships as one bounded transaction with exact pre-images, post-images, probes, live-proof, and zero typographic dashes', () => {
    expect(migFile).toBeDefined();
    expect(migSql.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(migSql.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(migSql.trim().endsWith('COMMIT;')).toBe(true);
    expect(migSql).not.toMatch(/[\u2013\u2014]/);
    expect(migSql).toMatch(
      /^-- @live-proof: \(SELECT smarter_private\.original_inventory_proof_sources_match\(\) IS TRUE/m
    );
    for (const probed of [
      'public.fn_cash_capture_hand_manifest',
      'smarter_private.reliability_owner_money_summary',
      'public.fn_ca_fund_satellite_seats_at_close_locked',
      'public.fn_apply_prize_guarantee',
      'public.fn_settle_satellite_tournament',
    ]) {
      expect(migSql).toContain(`-- @probe-for: ${probed}`);
    }
  });

  it('fn_cash_capture_hand_manifest distinguishes vacated seats from stack changes and moves original_inventory_proof_sources_match atomically', () => {
    expect(migSql).toContain('v_seat_found:=FOUND;');
    expect(migSql).toContain(
      'v_vacated_occupancies:=array_append(v_vacated_occupancies,v_occupancy);'
    );
    expect(migSql).toContain("'seat_vacated',true");
    expect(migSql).toContain("'seat_vacated',false,'stack_changed',true");
    expect(migSql).toContain("'vacated_occupancies',to_jsonb(v_vacated_occupancies)");
    expect(migSql).toContain('FROM jsonb_array_elements(v_chairs) AS chairs(chair)');
    expect(migSql).toContain(
      'CREATE OR REPLACE FUNCTION smarter_private.original_inventory_proof_sources_match()'
    );
    expect(migSql).toContain(
      'IF smarter_private.original_inventory_proof_sources_match() IS DISTINCT FROM true THEN'
    );
  });

  it('reliability_owner_money_summary omits duplicate alertnames, ends bullets with periods, and computes truthful live claim counts', () => {
    expect(migSql).toContain(
      "position(lower(btrim(coalesce(i.alertname, ''))) in lower(coalesce(i.title, ''))) > 0"
    );
    expect(migSql).toContain("'- %s%s, first seen %s, %s.'");
    expect(migSql).toContain('FROM smarter_private.reliability_incident_claims c');
    expect(migSql).toContain(
      "'Every listed incident has already recovered; root-cause handoffs await an agent claim.'"
    );
    expect(migSql).toContain("'Agents hold every active handoff and are working them.'");
    expect(migSql).not.toContain("'Agents hold every handoff and are working them.'");
  });

  it('trg_capture_satellite_economics_on_start shares the 5-clause post-start deferral rule and keeps immediate-close refusal', () => {
    expect(migSql).toContain(
      'v_defers_seat_funding := COALESCE(NEW.late_reg_levels, NEW.rebuy_levels, 0) > 0'
    );
    expect(migSql).toContain('OR COALESCE(NEW.late_reg_mins, 0) > 0');
    expect(migSql).toContain('OR COALESCE(NEW.is_rebuy, false)');
    expect(migSql).toContain('OR COALESCE(NEW.is_reentry, false)');
    expect(migSql).toContain('OR COALESCE(NEW.add_on_available, false);');
    expect(migSql).toContain(
      'IF round(COALESCE(NEW.prize_pool,0),2)<v_required AND NOT v_defers_seat_funding THEN'
    );
    expect(migSql).toContain(
      'WHEN round(COALESCE(NEW.prize_pool,0),2)>=v_required THEN round(COALESCE(NEW.prize_pool,0),2)'
    );
  });

  it('early-decided satellites close, fund, and settle atomically and MTT seat promises are covered by fn_overlay_at_risk', () => {
    expect(migSql).toContain("'engine.fn_settle_satellite_tournament'");
    expect(migSql).toContain(
      "IF COALESCE(current_setting('ca.guarantee_entry_period_ended', true), '') IS DISTINCT FROM p_tournament_id::text THEN"
    );
    expect(migSql).toContain(
      'PERFORM public.fn_ca_lock_settlement_lane_for_satellite_finish(p_tournament_id);'
    );
    expect(migSql).toContain(
      "public.fn_finalize_tournament_entry_pool_locked(\n            p_tournament_id, 'engine.fn_settle_satellite_tournament', 'immediate')"
    );
    expect(migSql).toContain("AND t.format_contract IN ('mtt-v1', 'mtt-v2')");
    expect(migSql).toContain(
      'GREATEST(COALESCE(t.guaranteed_prize, 0), COALESCE(sat.seat_promise, 0))'
    );
  });

  it('fn_ca_a_real_alert_reaches_the_owner punctuates held-repeat suffixes and attributes single overdue MTTs', () => {
    expect(migSql).toContain("right(v_summary, 1) NOT IN ('.', '!', '?') THEN '.'");
    expect(migSql).toContain(
      "IF v_tournament_id IS NULL AND NEW.alertname = 'TournamentNeverStarted' THEN"
    );
    expect(migSql).toContain('OWNER_PAGE_REACHES_MESSENGER_20261225');
  });

  it('no later migration silently drops these hard-coded SQL guards', () => {
    for (const [name, sql] of laterFiles) {
      if (
        /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+public\.fn_cash_capture_hand_manifest\s*\(/i.test(
          sql
        )
      ) {
        expect(
          sql,
          `${name} dropped vacated_occupancies from fn_cash_capture_hand_manifest`
        ).toContain('vacated_occupancies');
      }
      if (
        /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+smarter_private\.reliability_owner_money_summary\s*\(/i.test(
          sql
        )
      ) {
        expect(sql, `${name} restored hardcoded false claim footer`).not.toContain(
          "'Agents hold every handoff and are working them.'"
        );
        expect(sql, `${name} dropped reliability_incident_claims check`).toContain(
          'reliability_incident_claims'
        );
      }
      if (
        /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+public\.trg_capture_satellite_economics_on_start\s*\(/i.test(
          sql
        )
      ) {
        expect(sql, `${name} dropped deferred seat funding on satellite start`).toContain(
          'v_defers_seat_funding'
        );
      }
      if (
        /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+public\.fn_apply_prize_guarantee\s*\(/i.test(sql)
      ) {
        expect(
          sql,
          `${name} dropped satellite settlement source from fn_apply_prize_guarantee`
        ).toContain('engine.fn_settle_satellite_tournament');
      }
      if (/CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+public\.fn_overlay_at_risk\s*\(/i.test(sql)) {
        expect(sql, `${name} dropped satellite seat_promise from fn_overlay_at_risk`).toContain(
          'seat_promise'
        );
      }
      if (
        /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+public\.fn_ca_a_real_alert_reaches_the_owner\s*\(/i.test(
          sql
        )
      ) {
        expect(sql, `${name} dropped held-repeat sentence separator`).toContain('v_held_suffix');
      }
    }
  });
});
