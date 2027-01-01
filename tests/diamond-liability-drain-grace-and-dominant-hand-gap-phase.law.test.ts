/**
 * LAW: DIAMOND LIABILITY, PROPORTIONAL MIDNIGHT DRAIN GRACE, CAP FIT, AND DOMINANT HAND-GAP PHASE (2027-01-01).
 *
 * Guards four permanent database invariants:
 * 1. `fn_ca_diamond_economy()` subtracts `smarter_private.diamond_challenge_parts.paid`
 *    from `unclaimed_challenges` liability so partial installments are never double-counted.
 * 2. `fn_ca_diamond_health()` scales post-midnight DR7 cap-reset grace proportionally to
 *    reset-due deferrals (capped at 30m) only while `ca-horse-claim-due-minute` is alive,
 *    and checks `'challenge cap fit'` so every active challenge fits within 3 standard
 *    daily caps (>= 4 days before 7-day expiry).
 * 3. `fn_ca_hand_gap_watch()` computes and records the modal (`dominant_phase`) slow phase
 *    across `worst_hands` alongside the single slowest outlier (`top_phase`).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = resolve(__dirname, '..');
const MIGRATION = '20270101045500_diamond_liability_drain_grace_and_dominant_hand_gap_phase.sql';
const sql = readFileSync(resolve(ROOT, 'supabase/migrations', MIGRATION), 'utf8');
const code = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ');
const between = (s: string, tag: string) => {
  const parts = s.split(`$${tag}$`);
  expect(parts.length, `exactly one $${tag}$ block`).toBe(3);
  return parts[1];
};

describe('diamond liability, proportional drain grace, cap fit, and dominant hand-gap phase', () => {
  it('pins exact preimage and postimage MD5s for all three functions', () => {
    expect(sql).toContain(
      '-- @replaces-md5: public.fn_ca_diamond_economy(integer)=b400e8a70d91a7c09dfe9760c6264ddd'
    );
    expect(sql).toContain(
      '-- @replaces-md5: public.fn_ca_diamond_health()=81ea174963701dbc7e2212e67b35eab6'
    );
    expect(sql).toContain(
      '-- @replaces-md5: public.fn_ca_hand_gap_watch(timestamp with time zone)=6429cb394a34c93aa2536426f8c0d99b'
    );
    expect(sql).toContain("IF md5(after_econ) <> 'd791e54af16633de8bce0790850679db'");
    expect(sql).toContain("IF md5(after_hlth) <> '058c6f22103544a7ed6a390df00e11f2'");
    expect(sql).toContain("IF md5(after_watch) <> '2a12d24edd75c871f9ce783ea8e9c24b'");
    expect(sql).toMatch(/^BEGIN;$/m);
    expect(sql).toMatch(/^COMMIT;$/m);
  });

  it('subtracts paid partial installments from fn_ca_diamond_economy unclaimed_challenges liability', () => {
    const econNew = code(between(sql, 'e_new'));
    expect(econNew).toContain(
      'LEFT JOIN smarter_private.diamond_challenge_parts dcp ON dcp.challenge_row_id = u.id'
    );
    expect(econNew).toContain('GREATEST(u.diamond_reward_snapshot - COALESCE(dcp.paid, 0), 0)');
  });

  it('scales midnight drain grace only while ca-horse-claim-due-minute is alive and checks challenge cap fit', () => {
    const hlthNew = code(between(sql, 'h_new'));
    expect(hlthNew).toContain("j.jobname = 'ca-horse-claim-due-minute' AND j.active");
    expect(hlthNew).toContain('GREATEST(5, LEAST(30, ceil(reset_due / 200.0)::int * 2 + 3))');
    expect(hlthNew).toContain("ELSE interval '5 minutes'");
    expect(hlthNew).toContain("u.completed_at >= now() - interval '5 days'");

    const hlthArea = code(between(sql, 'h_area'));
    expect(hlthArea).toContain("'challenge cap fit'");
    expect(hlthArea).toContain('c.diamond_reward > t.daily_limit * 3');
  });

  it('computes modal dominant_phase across worst_hands in fn_ca_hand_gap_watch', () => {
    const wBody = code(between(sql, 'wb_new'));
    expect(wBody).toContain('jsonb_array_elements(v_worst_hands)');
    expect(wBody).toContain('INTO v_dom_phase, v_dom_phase_n, v_dom_phase_total');
    const wSuf = code(between(sql, 'ws_new'));
    expect(wSuf).toContain("format('Dominant phase: %s (%s/%s worst).'");
    const wCtx = code(between(sql, 'wc_new'));
    expect(wCtx).toContain("'dominant_phase', v_dom_phase");
    expect(wCtx).toContain("'dominant_phase_count', v_dom_phase_n");
    expect(wCtx).toContain("'dominant_phase_sample', v_dom_phase_total");
  });

  it('passes migration-function-probes and is classified as a non-engine migration', async () => {
    const probes = await import(
      /* @vite-ignore */ pathToFileURL(resolve(ROOT, 'scripts/ci/migration-function-probes.mjs'))
        .href
    );
    expect(probes.missingProbes(sql)).toEqual([]);

    const classifier = await import(
      /* @vite-ignore */ pathToFileURL(resolve(ROOT, 'scripts/ci/non-engine-migration.mjs')).href
    );
    expect(classifier.isNonEngineMigration(sql)).toBe(true);
  });
});
