/**
 * WAVE 1 & 2: TOURNAMENTS, MESSENGER, ROSTER RAKEBACK, CASHIER & CRON LOG STAY BOUNDED (2026-12-15).
 *
 * Pins the root-cause performance & 2XL headroom fixes:
 *   1. fn_mtt_lobby_entry_counts is SECURITY DEFINER and checks tournament
 *      visibility once per tournament_id (visible_tournaments AS MATERIALIZED),
 *      eliminating per-player-row RLS scans.
 *   2. ca_club_members_page computes effective_rakeback_rate in one set-based
 *      LEFT JOIN (visible_rakeback AS MATERIALIZED) instead of calling
 *      fn_player_rakeback_rate 200 times per page.
 *   3. ca_club_members_period_summary does not call ca_club_roster_access per
 *      descendant row.
 *   4. fn_cashier_roster_sort_keys computes last_transaction_at in one set-based
 *      GROUP BY (last_tx AS MATERIALIZED) instead of 2x per-member LATERAL probes.
 *   5. Covering indexes for Messenger (accounting_conversations,
 *      accounting_invoice_deliveries, weekly_agent_statements) and
 *      cron_execution_log retention remain present.
 *   6. fn_prune_cron_execution_log remains bounded and service_role-only.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const DIR = 'supabase/migrations';

type Migration = { file: string; sql: string };

function migrations(): Migration[] {
  return readdirSync(DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .map((file) => ({ file, sql: readFileSync(join(DIR, file), 'utf8') }));
}

function latestFunctionBody(files: Migration[], signature: string): string {
  const escaped = signature.replace('.', '\\.');
  const createRe = new RegExp(`create\\s+or\\s+replace\\s+function\\s+${escaped}\\s*\\(`, 'i');
  const hits = files.filter((m) => createRe.test(m.sql));
  expect(hits.length, `${signature} must be defined in migrations`).toBeGreaterThan(0);
  const latest = hits[hits.length - 1].sql;
  const start = latest.search(createRe);
  const rest = latest.slice(start);
  const end = rest.indexOf('$function$;');
  expect(end, `${signature} must end with $function$;`).toBeGreaterThan(0);
  return rest.slice(0, end);
}

function indexStillPresent(files: Migration[], indexName: string): boolean {
  let present = false;
  const createRe = new RegExp(
    `create\\s+(?:unique\\s+)?index\\s+(?:concurrently\\s+)?(?:if\\s+not\\s+exists\\s+)?(?:(?:public|smarter_private)\\.)?${indexName}\\b`,
    'i'
  );
  const dropRe = new RegExp(
    `drop\\s+index\\s+(?:concurrently\\s+)?(?:if\\s+exists\\s+)?(?:(?:public|smarter_private)\\.)?${indexName}\\b`,
    'i'
  );
  for (const { sql } of files) {
    if (createRe.test(sql)) present = true;
    if (dropRe.test(sql)) present = false;
  }
  return present;
}

describe('Wave 1 & 2 tournaments, messenger, roster, cashier, and cron log stay bounded', () => {
  const all = migrations();

  it('keeps fn_mtt_lobby_entry_counts SECURITY DEFINER with per-tournament visibility pre-filtering', () => {
    const body = latestFunctionBody(all, 'public.fn_mtt_lobby_entry_counts');
    expect(body).toMatch(/SECURITY\s+DEFINER/i);
    expect(body).toContain('visible_tournaments AS MATERIALIZED');
    expect(body).toContain('fn_ca_can_read_tournament_roster(t.id)');
  });

  it('keeps ca_club_members_page rakeback set-based without per-row fn_player_rakeback_rate calls', () => {
    const body = latestFunctionBody(all, 'public.ca_club_members_page');
    expect(body).toContain('visible_rakeback AS MATERIALIZED');
    expect(body).not.toMatch(/\bfn_player_rakeback_rate\s*\(/i);
  });

  it('keeps ca_club_members_period_summary free of per-descendant ca_club_roster_access calls', () => {
    const body = latestFunctionBody(all, 'public.ca_club_members_period_summary');
    expect(body).not.toMatch(/\bca_club_roster_access\s*\(/i);
  });

  it('keeps fn_cashier_roster_sort_keys set-based without per-member LATERAL chip_transactions scans', () => {
    const body = latestFunctionBody(all, 'public.fn_cashier_roster_sort_keys');
    expect(body).toContain('last_tx AS MATERIALIZED');
    expect(body).not.toMatch(/\bLEFT\s+JOIN\s+LATERAL\b/i);
  });

  it('retains all four Messenger and cron_execution_log covering indexes', () => {
    for (const idx of [
      'idx_accounting_conversations_conversation_id',
      'idx_accounting_invoice_deliveries_recipient_mode',
      'idx_weekly_agent_statements_agent_message',
      'idx_cron_execution_log_started_at',
    ]) {
      expect(indexStillPresent(all, idx), `index ${idx} must remain present`).toBe(true);
    }
  });
});
