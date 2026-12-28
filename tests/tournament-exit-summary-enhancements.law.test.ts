/**
 * LAW: TOURNAMENT EXIT SUMMARIES V2, PROMO TICKET REDEEM SUPPRESSION,
 * RE-ENTRY DEFERRAL, MYSTERY BOUNTY HIGHLIGHT, CANARY, AND HISTORICAL CLEANUP (2026-12-28).
 *
 * Registry: docs/laws.d/tournament-exit-summary-enhancements.md
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const MIGRATIONS = join(__dirname, '..', 'supabase', 'migrations');
const migrationFile = readdirSync(MIGRATIONS)
  .filter((name) => name.endsWith('_tournament_exit_summary_enhancements_and_spam_cleanup.sql'))
  .sort()
  .at(-1);

const RAW = migrationFile ? readFileSync(join(MIGRATIONS, migrationFile), 'utf8') : '';
const SQL = RAW.replace(/^\s*--.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');

const pickBody = (signaturePrefix: string): string => {
  const start = SQL.indexOf(signaturePrefix);
  if (start < 0) return '';
  const end = SQL.indexOf('$function$;', start);
  return end > start ? SQL.slice(start, end) : '';
};

const GRANT_NOTICE = pickBody('CREATE OR REPLACE FUNCTION public.fn_ca_promo_grant_notice(');
const EXIT_SUMMARY = pickBody(
  'CREATE OR REPLACE FUNCTION smarter_private.notify_tournament_exit_bounty_summary('
);
const CASH_NOTICE = pickBody('CREATE OR REPLACE FUNCTION public.trg_ca_notify_tournament_cash(');
const CANARY = pickBody(
  'CREATE OR REPLACE FUNCTION smarter_private.fn_ca_tournament_notif_spam_canary('
);

describe('tournament exit summary enhancements and spam cleanup (2026-12-28)', () => {
  it('migration is one zero-lock transaction with no em-dashes', () => {
    expect(migrationFile, 'migration not found').toBeTruthy();
    expect(SQL).toMatch(/^\s*BEGIN;/m);
    expect(SQL).toMatch(/COMMIT;\s*$/);
    expect(RAW).not.toContain(String.fromCharCode(0x2014));
    expect(SQL).not.toMatch(/\bCREATE\s+(?:CONSTRAINT\s+)?TRIGGER\b/i);
    expect(SQL).not.toMatch(/\bALTER\s+TABLE\b/i);
  });

  it('fn_ca_promo_grant_notice also suppresses promo_ticket_redeem and union_promo_ticket_redeem', () => {
    expect(GRANT_NOTICE).toContain("LIKE 'promo_ticket_redeem:%'");
    expect(GRANT_NOTICE).toContain("LIKE 'union_promo_ticket_redeem:%'");
    expect(GRANT_NOTICE).toContain("'promo_ticket_redeem'");
    expect(RAW).toContain(
      'REVOKE ALL ON FUNCTION public.fn_ca_promo_grant_notice() FROM PUBLIC,anon,authenticated,service_role;'
    );
  });

  it('notify_tournament_exit_bounty_summary defers re-entries, highlights Mystery Bounty, and deep-links to ?tab=results', () => {
    expect(EXIT_SUMMARY).toContain("tp2.status IN ('registered', 'playing')");
    expect(EXIT_SUMMARY).toContain('tp2.mystery_bounty_value');
    expect(EXIT_SUMMARY).toContain('Mystery Bounty');
    expect(EXIT_SUMMARY).toContain('?tab=results');
    expect(RAW).toContain(
      'REVOKE ALL ON FUNCTION smarter_private.notify_tournament_exit_bounty_summary(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;'
    );
  });

  it('trg_ca_notify_tournament_cash leads with total won, aggregates re-entries, highlights Mystery Bounty, and deep-links to ?tab=results', () => {
    expect(CASH_NOTICE).toContain('sum(COALESCE(tp.bounty_winnings, 0))');
    expect(CASH_NOTICE).toContain('max(COALESCE(tp.mystery_bounty_value, 0))');
    expect(CASH_NOTICE).toContain('Top Mystery Bounty:');
    expect(CASH_NOTICE).toContain('?tab=results');
    expect(CASH_NOTICE).toContain('It Is Already In Your Wallet.');
    expect(RAW).toContain(
      'REVOKE ALL ON FUNCTION public.trg_ca_notify_tournament_cash() FROM PUBLIC, anon, authenticated;'
    );
  });

  it('installs the read-only spam canary and marks historical unread spam read without touching balances', () => {
    expect(CANARY).toContain('leaked_per_tx_promo_count');
    expect(CANARY).toContain('duplicate_tournament_summary_count');
    expect(RAW).toContain(
      'REVOKE ALL ON FUNCTION smarter_private.fn_ca_tournament_notif_spam_canary(interval, uuid) FROM PUBLIC, anon, authenticated;'
    );
    expect(SQL).toContain('UPDATE public.notifications n');
    expect(SQL).toContain("n.created_at < '2026-12-28 10:22:00+00'::timestamptz");
  });
});
