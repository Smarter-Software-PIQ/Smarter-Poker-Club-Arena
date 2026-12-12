/**
 * Permanent source-contract & regression laws for the 2026-12-12 owner fixes:
 *   1. Default Shadow Ninja avatar at DB birth (handle_new_user), active human
 *      backfill, and daily-maintenance column defaults + guard trigger on
 *      public.profiles.
 *   2. Promo-wallet ticket sending re-enabled for owner, co_owner, super_agent,
 *      agent, and sub_agent with Promo Play Through custody attached at both
 *      redemption (fn_redeem_tournament_ticket) and direct tournament entry
 *      (fn_ca_use_cashier_entry_ticket).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { canSendPromoTicket, PROMO_TICKET_SENDER_ROLES } from '../src/utils/cashierSendWallets';

const ROOT = resolve(__dirname, '..');
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8');

describe('Default Shadow Ninja avatar DB birth, backfill & guard trigger (2026-12-12)', () => {
  const birthMigration = read(
    'supabase/migrations/20261212181834_default_ninja_avatar_on_profile_birth_and_backfill.sql'
  );
  const schemaMigration = read(
    'supabase/migrations/20261212181941_profiles_arena_avatar_default_ninja_and_guard_trigger.sql'
  );

  it('sets Shadow Ninja in handle_new_user() for arena_avatar_url and empty avatar_url and backfills active humans', () => {
    expect(birthMigration).toContain("md5(body) <> 'c323fccaba3de7046bf7a2ddcd20b7b4'");
    expect(birthMigration).toContain("'4ae4af80a4798ce679bd81c01b36cfc1'");
    expect(birthMigration).toContain("'/avatars/table/free_ninja@2x.webp'");
    expect(birthMigration).toContain('arena_avatar_url');
    expect(birthMigration).toContain('COALESCE(is_horse, false) = false');
    expect(birthMigration).toContain("COALESCE(status, 'active') <> 'deleted'");
    expect(birthMigration).toContain('-- @bounded-backfill:');
  });

  it('schedules profiles column DEFAULTs and BEFORE INSERT/UPDATE guard trigger in the daily-maintenance window', () => {
    expect(schemaMigration).toContain('-- @install-window: daily-maintenance');
    expect(schemaMigration).toContain('-- @locks: public.profiles');
    expect(schemaMigration).toContain(
      "ALTER COLUMN arena_avatar_url SET DEFAULT '/avatars/table/free_ninja@2x.webp'"
    );
    expect(schemaMigration).toContain(
      "ALTER COLUMN avatar_url SET DEFAULT '/avatars/table/free_ninja@2x.webp'"
    );
    expect(schemaMigration).toContain('CREATE TRIGGER trg_profiles_default_ninja_avatar');
    expect(schemaMigration).toContain(
      "IF COALESCE(NEW.is_horse, false) OR COALESCE(NEW.status, 'active') = 'deleted' THEN"
    );
  });
});

describe('Promo-wallet ticket sending for the five authorized roles with Promo Play Through (2026-12-12)', () => {
  const promoTicketMigration = read(
    'supabase/migrations/20261212182041_enable_promo_wallet_tickets_with_play_through_at_redemption.sql'
  );

  it('authorizes strictly owner, co_owner, super_agent, agent, and sub_agent in client and SQL', () => {
    expect([...PROMO_TICKET_SENDER_ROLES]).toEqual([
      'owner',
      'co_owner',
      'super_agent',
      'agent',
      'sub_agent',
    ]);
    for (const allowed of ['owner', 'co_owner', 'super_agent', 'agent', 'sub_agent']) {
      expect(canSendPromoTicket(allowed), allowed).toBe(true);
    }
    for (const refused of ['admin', 'player', 'member', null, undefined, '']) {
      expect(canSendPromoTicket(refused), String(refused)).toBe(false);
    }
    expect(promoTicketMigration).toContain(
      "v_role not in ('owner', 'co_owner', 'super_agent', 'agent', 'sub_agent')"
    );
    expect(promoTicketMigration).toContain(
      'REVOKE ALL ON FUNCTION public.fn_cashier_promo_ticket_send(uuid, uuid, numeric, text)'
    );
  });

  it('attaches a promo_ticket_redeem play-through grant at both redemption and direct tournament entry', () => {
    expect(promoTicketMigration).toContain("'fd39c146de9bc82c946d14fdde29eb1e'");
    expect(promoTicketMigration).toContain("'84691b2a6337e28ebee9cbd3ad1ac5f4'");
    expect(promoTicketMigration).toContain("'c607430665b9d26b7cdf343723b8d3b5'");
    const sqlBody = promoTicketMigration.slice(promoTicketMigration.indexOf('BEGIN;'));
    expect(sqlBody.split('PERFORM public.fn_ca_promo_play_through_record_grant(').length - 1).toBe(
      2
    );
    expect(sqlBody.split("'promo_ticket_redeem'").length - 1).toBe(2);
    expect(promoTicketMigration).toContain('-- @probe-for: public.fn_cashier_promo_ticket_send');
    expect(promoTicketMigration).toContain('-- @probe-for: public.fn_redeem_tournament_ticket');
    expect(promoTicketMigration).toContain('-- @probe-for: public.fn_ca_use_cashier_entry_ticket');
  });
});
