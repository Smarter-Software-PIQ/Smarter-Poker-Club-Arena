/**
 * LAW: VACATED PRE-DEAL CASH MANIFEST SEATS & TOURNAMENT-NEVER-STARTED CUTOVER PERSISTENCE (2026-12-26).
 *
 * Registry: docs/laws.d/tests-vacated-manifest-seat-and-cold-collector-hardening.md
 */
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
const MIG_DIR = resolve(ROOT, 'supabase/migrations');
const VERSION = '20261226150948';
const files = readdirSync(MIG_DIR)
  .filter((f) => /^\d{14}_.+\.sql$/.test(f))
  .sort();
const migFile = files.find((f) => f.startsWith(`${VERSION}_`));
const migSql = migFile ? readFileSync(resolve(MIG_DIR, migFile), 'utf8') : '';
const laterFiles = files
  .filter((f) => f.slice(0, 14) > VERSION)
  .map((f) => [f, readFileSync(resolve(MIG_DIR, f), 'utf8')] as const);

describe('vacated pre-deal cash manifest seat refusal and cold cutover persistence law', () => {
  it('ships as one bounded transaction with exact pre-images, post-images, probe, live-proof, FOR KEY SHARE locks, and zero typographic dashes', () => {
    expect(migFile).toBeDefined();
    expect(migSql.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(migSql.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(migSql.trim().endsWith('COMMIT;')).toBe(true);
    expect(migSql).not.toMatch(/[\u2013\u2014]/);
    expect(migSql).toMatch(
      /^-- @live-proof: \(SELECT smarter_private\.original_inventory_proof_sources_match\(\) IS TRUE/m
    );
    expect(migSql).toContain('-- @probe-for: public.fn_cash_capture_hand_manifest');
    expect(migSql).toContain('FROM public.tables WHERE id=p_table_id FOR KEY SHARE;');
    expect(migSql).toContain('AND left_at IS NULL FOR KEY SHARE;');
    expect(migSql).not.toMatch(/\bFOR\s+SHARE\b(?!\s+OF)/);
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

  it('TournamentNeverStarted carries keep_firing_for: 10m across 3-hourly engine container cutovers', () => {
    const tournamentRules = readFileSync(
      resolve(ROOT, 'infra/monitoring/tournament-rules.yml'),
      'utf8'
    );
    expect(tournamentRules).toMatch(
      /- alert: TournamentNeverStarted\s+expr: \|\s+\(poker_tournaments_overdue_start > 0\)\s+and on\(instance\) \(poker_tournament_metrics_stale_seconds < 600\)\s+for: 5m\s+keep_firing_for: 10m/
    );
  });

  it('no later migration silently drops vacated_occupancies from fn_cash_capture_hand_manifest', () => {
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
    }
  });
});
