/**
 * LAW: TOURNAMENT BOUNTY AND FREEROLL PROMO WINNINGS SEND ONE EXIT SUMMARY,
 * NEVER ONE NOTIFICATION PER BOUNTY OR FUNDING TRANSACTION (2026-12-27).
 *
 * Owner direction (2026-12-27):
 *   "USERS SHOULD NOT GET A NOTIFICATION FOR EVERY SINGLE BOUNTY OR PROMO CHIP
 *    THEY WIN IN A FREE ROLL EVENT, OR IN A REAL CHIP BOUNTY EVENT, GIVE THEM
 *    ONE SUMMARY AFTER THEY EXIT THE TOURNAMENT, NOT ONE FOR EVERY SINGLE
 *    TRANSACTION."
 *
 * Registry: docs/laws.d/tournament-bounty-and-freeroll-exit-summary.md
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const MIGRATIONS = join(__dirname, '..', 'supabase', 'migrations');
const migrationFile = readdirSync(MIGRATIONS)
  .filter((name) => name.endsWith('_tournament_bounty_and_freeroll_exit_summary_notices.sql'))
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
const FINISHERS_COMMIT = pickBody(
  'CREATE OR REPLACE FUNCTION public.trg_ca_pay_tournament_finishers_at_commit('
);

describe('tournament bounty and freeroll exit summary notices (2026-12-27)', () => {
  it('migration is one transaction with zero table locks and no em-dashes', () => {
    expect(migrationFile, 'migration not found').toBeTruthy();
    expect(SQL).toMatch(/^\s*BEGIN;/m);
    expect(SQL).toMatch(/COMMIT;\s*$/);
    expect(RAW).not.toContain(String.fromCharCode(0x2014));
    expect(SQL).not.toMatch(/\bCREATE\s+(?:CONSTRAINT\s+)?TRIGGER\b/i);
    expect(SQL).not.toMatch(/\bALTER\s+TABLE\b/i);
  });

  it('fn_ca_promo_grant_notice suppresses per-transaction free_buy_funding, freeroll_win, and bounty_prize received notices', () => {
    expect(GRANT_NOTICE.length).toBeGreaterThan(0);
    expect(GRANT_NOTICE).toContain("LIKE 'free_buy_funding:%'");
    expect(GRANT_NOTICE).toContain("LIKE 'freeroll_win:%'");
    expect(GRANT_NOTICE).toContain("= 'bounty_prize'");
    // Suppresses notification before fn_ca_promo_emit_notice('received') is ever called.
    expect(GRANT_NOTICE.indexOf("LIKE 'free_buy_funding:%'")).toBeLessThan(
      GRANT_NOTICE.indexOf("fn_ca_promo_emit_notice(NEW.id,'received'")
    );
    expect(RAW).toContain(
      'REVOKE ALL ON FUNCTION public.fn_ca_promo_grant_notice() FROM PUBLIC,anon,authenticated,service_role;'
    );
  });

  it('notify_tournament_exit_bounty_summary skips horses, skips cashing players, and emits one idempotent summary per exit', () => {
    expect(EXIT_SUMMARY.length).toBeGreaterThan(0);
    expect(EXIT_SUMMARY).toMatch(/is_horse/);
    expect(EXIT_SUMMARY).toContain("o.kind = 'place'");
    expect(EXIT_SUMMARY).toContain('fn_ca_promo_is_freeroll_tournament');
    expect(EXIT_SUMMARY).toContain('ca_promo_freeroll_payout_receipts');
    expect(EXIT_SUMMARY).toContain("notification_producer_id('tournament-exit-bounty'");
    expect(EXIT_SUMMARY).toContain('ON CONFLICT (id) DO NOTHING');
    expect(EXIT_SUMMARY).toContain('Free Chip');
    expect(EXIT_SUMMARY).toContain('In Bounties');
    expect(RAW).toContain(
      'REVOKE ALL ON FUNCTION smarter_private.notify_tournament_exit_bounty_summary(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;'
    );
  });

  it('trg_ca_notify_tournament_cash folds bounty winnings into the single place notification and uses Free Chips wording for freerolls', () => {
    expect(CASH_NOTICE.length).toBeGreaterThan(0);
    expect(CASH_NOTICE).toContain('fn_ca_promo_is_freeroll_tournament');
    expect(CASH_NOTICE).toContain('tp.bounty_winnings');
    expect(CASH_NOTICE).toContain('tp.bounties_collected');
    expect(CASH_NOTICE).toContain('In Bounties');
    expect(CASH_NOTICE).toContain('Free Chips');
    expect(CASH_NOTICE).toContain('It Is Already In Your Wallet.');
    expect(RAW).toContain(
      'REVOKE ALL ON FUNCTION public.trg_ca_notify_tournament_cash() FROM PUBLIC, anon, authenticated;'
    );
  });

  it('trg_ca_pay_tournament_finishers_at_commit notifies every eliminated player row outside the per-tournament payout flag and never retries deadlocks', () => {
    expect(FINISHERS_COMMIT.length).toBeGreaterThan(0);
    expect(FINISHERS_COMMIT).not.toMatch(/'40P01'/);
    expect(FINISHERS_COMMIT).toMatch(/v_state NOT IN \('55P03', '40001'\)/);
    expect(FINISHERS_COMMIT).toMatch(/v_attempt >= 4/);
    expect(FINISHERS_COMMIT).toContain('notify_tournament_exit_bounty_summary');
    expect(FINISHERS_COMMIT).toContain("IF TG_TABLE_NAME = 'tournament_players'");
    // The per-player exit summary runs AFTER the per-tournament payout flag block so
    // multi-way busts in one transaction each get their own exit summary.
    expect(FINISHERS_COMMIT.indexOf('notify_tournament_exit_bounty_summary')).toBeGreaterThan(
      FINISHERS_COMMIT.indexOf("'tournament.real_time_payout_refused'")
    );
    expect(RAW).toContain(
      'REVOKE ALL ON FUNCTION public.trg_ca_pay_tournament_finishers_at_commit() FROM PUBLIC, anon, authenticated;'
    );
  });
});
