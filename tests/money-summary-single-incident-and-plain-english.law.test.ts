/**
 * LAW: MONEY INTEGRITY DAILY SUMMARY - SINGLE INCIDENT PER RECORD, EXACT
 * ENTITY SCOPE, LOCKSTEP BBJ INVARIANTS, AND PLAIN-ENGLISH LINES (2026-12-29).
 *
 * Permanently hardens all four root-cause families behind the Dec 29, 2026
 * Money Integrity Daily Summary regression:
 *   1. Reconcile-to-incident entity dimension extraction & Midway scope guard
 *      (public.fn_rake_law_check, public.fn_ca_reconcile_log_to_incident,
 *      public.fn_ca_escalate_reconcile_criticals).
 *   2. BBJ drop-law lockstep in public.fn_rake_bbj_invariants
 *      (I4_eligible_flop_no_drop honors cash_rake_policy->>'bbj_rake_enabled'
 *      and excludes bbj = 0 on retired clubs).
 *   3. Mirror record unification across drift-incidents, financial-alerts
 *      drift_incident:*, and owner-operational-* financial_incident:* in
 *      smarter_private.reliability_ingest_alert + defense-in-depth problem_key
 *      deduplication in smarter_private.reliability_owner_money_summary.
 *   4. Multi-store enrichment and plain-English translation in
 *      smarter_private.ca_owner_money_incident_line (zero raw
 *      ledger_reconcile_log:*, zero "<n> chip drift: <enum>", zero raw
 *      fn_ca_ledger_replay / ledger_invariant.* / WeeklyPayout* codes, and
 *      rounded Prometheus decimal rates).
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { engineObjectsChanged, isNonEngineMigration } from '../scripts/ci/non-engine-migration.mjs';
import { migrationCostRisks } from '../scripts/ci/migration-cost-shape.mjs';
import { missingProbes } from '../scripts/ci/migration-function-probes.mjs';
import { migrationCorpus } from './helpers/migrationCorpus';

const ROOT = resolve(__dirname, '..');
const MIG_FILE = '20261229171800_money_summary_single_incident_scope_and_plain_english.sql';
const MIG_PATH = join(ROOT, 'supabase', 'migrations', MIG_FILE);

function newestFunctionDef(qualifiedName: string): { name: string; body: string } {
  const escaped = qualifiedName.replace(/\./g, '\\.');
  const pattern = new RegExp(`create\\s+(?:or\\s+replace\\s+)?function\\s+${escaped}\\s*\\(`, 'i');
  const last = migrationCorpus()
    .filter(({ sql }) => pattern.test(sql))
    .pop();
  expect(last, `no migration declares ${qualifiedName}`).toBeDefined();
  const sql = last!.sql;
  const start = sql.search(pattern);
  const open = sql.indexOf('$function$', start);
  const close = sql.indexOf('$function$', open + '$function$'.length);
  expect(open, `${qualifiedName} uses $function$`).toBeGreaterThan(start);
  expect(close, `${qualifiedName} closes $function$`).toBeGreaterThan(open);
  return { name: last!.name, body: sql.slice(start, close + '$function$'.length) + ';' };
}

describe('Dec 29 Money Integrity Daily Summary root-cause hardening laws', () => {
  it('migration is a single non-engine transaction with exact pre/post MD5 pins, probes, and zero budget risks', () => {
    const sql = readFileSync(MIG_PATH, 'utf8');
    expect(sql.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(sql.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(sql).not.toMatch(/[–—]/);
    expect(sql).toMatch(/^-- @live-proof: \(SELECT /m);
    expect(engineObjectsChanged(sql)).toEqual([]);
    expect(isNonEngineMigration(sql)).toBe(true);
    expect(migrationCostRisks(MIG_FILE, sql)).toEqual([]);
    expect(missingProbes(MIG_FILE, sql)).toEqual([]);

    for (const sig of [
      'public.fn_rake_law_check(interval)',
      'public.fn_ca_reconcile_log_to_incident()',
      'public.fn_ca_escalate_reconcile_criticals(interval)',
      'public.fn_rake_bbj_invariants(integer)',
      'smarter_private.reliability_ingest_alert(bigint,text,text,text,text,text,jsonb,timestamp with time zone,timestamp with time zone,bigint,text,text)',
      'smarter_private.reliability_owner_money_summary(timestamp with time zone)',
      'smarter_private.ca_owner_money_incident_line(uuid)',
    ]) {
      expect(sql).toContain(`-- @replaces-md5: ${sig}=`);
    }
  });

  it('fn_rake_law_check, fn_ca_reconcile_log_to_incident, and fn_ca_escalate_reconcile_criticals stamp and hydrate all entity dimensions', () => {
    const rakeCheck = newestFunctionDef('public.fn_rake_law_check').body;
    expect(rakeCheck).toContain("'table_id', v.table_id");
    expect(rakeCheck).toContain("'club_id', t.club_id");
    expect(rakeCheck).toContain('LEFT JOIN public.tables t ON t.id = v.table_id');

    const lastTrigMig = migrationCorpus()
      .filter(({ sql }) => sql.includes('fn_ca_reconcile_log_to_incident'))
      .pop()!;
    expect(lastTrigMig.name >= MIG_FILE, lastTrigMig.name).toBe(true);
    const trig = lastTrigMig.sql.slice(
      lastTrigMig.sql.indexOf('$new_trig$'),
      lastTrigMig.sql.lastIndexOf('$new_trig$')
    );
    const esc = newestFunctionDef('public.fn_ca_escalate_reconcile_criticals').body;
    for (const body of [trig, esc]) {
      expect(body).toContain("'rake_law'");
      expect(body).toContain("'chip_circulation'");
      expect(body).toContain("'insurance_bank'");
      expect(body).toContain('FROM public.tables');
      expect(body).toContain('FROM public.clubs');
      expect(body).toContain('FROM public.union_clubs');
      expect(body).toContain("'incorrect_rake'");
      expect(body).toContain("'reporting_mismatch'");
    }
    expect(trig).toContain('p_club_id => v_club');
    expect(trig).toContain('p_union_id => v_union');
    expect(trig).toContain('p_table_id => v_table');
    expect(trig).toContain('p_tournament_id => v_tourn');
    expect(trig).toContain('p_hand_id => v_hand');
  });

  it('fn_rake_bbj_invariants I4_eligible_flop_no_drop stays in lockstep with bbj-drop-law', () => {
    const inv = newestFunctionDef('public.fn_rake_bbj_invariants').body;
    expect(inv).toContain('hh.cash_rake_policy');
    const i4Start = inv.indexOf("'I4_eligible_flop_no_drop'");
    const i5Start = inv.indexOf("'I5_drop_not_banked_to_pool'");
    expect(i4Start).toBeGreaterThan(-1);
    expect(i5Start).toBeGreaterThan(i4Start);
    const i4 = inv.slice(i4Start, i5Start);
    expect(i4).toContain("s.cash_rake_policy ? 'bbj_rake_enabled'");
    expect(i4).toContain("rc.lifecycle_status = 'retired'");
  });

  it('reliability_ingest_alert unifies all three mirror channels onto one member and preserves resolvability', () => {
    const ingest = newestFunctionDef('smarter_private.reliability_ingest_alert').body;
    expect(ingest).toContain("v_raw_name LIKE 'drift_incident:%'");
    expect(ingest).toContain("'owner-operational-notifications', 'owner-operational-push'");
    expect(ingest).toContain("v_raw_name LIKE 'financial_incident:%'");
    expect(ingest).toContain("to_regclass('public.ca_drift_incidents')");
    expect(ingest).toContain('WHEN v_drift_member IS NOT NULL THEN v_drift_member');
    expect(ingest).toContain('(v_record IS NOT NULL OR v_drift_member IS NOT NULL)');
  });

  it('reliability_owner_money_summary deduplicates by canonical problem_key and ca_owner_money_incident_line translates all raw codes', () => {
    const summary = newestFunctionDef('smarter_private.reliability_owner_money_summary').body;
    expect(summary).toContain('DISTINCT ON (x0.problem_key)');
    expect(summary).toContain("'fa:' ||");
    expect(summary).toContain("'di:' ||");
    expect(summary).toContain("to_regclass('public.messenger_send_requests')");
    expect(summary).toContain('FROM public.messenger_send_requests r');

    const line = newestFunctionDef('smarter_private.ca_owner_money_incident_line').body;
    expect(line).toContain("to_regclass('public.ca_drift_incidents')");
    expect(line).toContain("to_regclass('public.operational_alert_events')");
    expect(line).toContain("to_regclass('public.hand_history')");
    for (const detector of [
      'ledger_reconcile_log:bbj_over_spec',
      'ledger_reconcile_log:bbj_under_spec',
      'ledger_reconcile_log:over_spec',
      'ledger_reconcile_log:club_treasury',
      'fn_ca_ledger_replay',
      'ledger_invariant.refused',
      'WeeklyPayoutNotReadyHalfHourBefore',
    ]) {
      expect(line).toContain(`'${detector}'`);
    }
    expect(line).toContain('chip drift:');
    expect(line).toContain('([0-9]+\\.[0-9]{2})[0-9]{3,}');
  });
});
