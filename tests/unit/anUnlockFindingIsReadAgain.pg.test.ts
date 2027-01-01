import { afterAll, beforeAll, expect, it } from 'vitest';
import { migration, type OwnerAlertRoute } from '../helpers/ownerAlertRoute';
import { installNewest } from '../helpers/newestFunctionText';
import { startMondayClose } from '../helpers/mondayClose';

/**
 * A PROMO UNLOCK FINDING IS READ AGAIN BEFORE THE OWNER HEARS OF IT, installed whole on real isolated
 * PostgreSQL. What the second reading answers about real fees is in tests/promo-unlock-rules.law.test.ts.
 */
const VERSION = '20270101214947';
let db: OwnerAlertRoute;
beforeAll(() => {
  db = startMondayClose('unlock-again');
  db.sql(migration('_the_monday_close_is_judged_when_it_is_finished.sql'));
  // What the recount reads.
  db.sql(`CREATE TABLE IF NOT EXISTS public.rake_attributions (hand_id uuid, player_id uuid, club_id uuid, rake_amount numeric, created_at timestamptz);
    CREATE TABLE IF NOT EXISTS public.accounting_tournament_fee_sources (club_id uuid, player_id uuid, tournament_id uuid, charged_at timestamptz, source_charge_ledger_id uuid, rake_credit numeric);
    CREATE TABLE IF NOT EXISTS public.ca_promo_event_fee_consumption_receipts (club_id uuid, player_id uuid, charge_ledger_id uuid, entitlement_id uuid, earned_at timestamptz, gross_fee numeric);
    CREATE TABLE IF NOT EXISTS public.tournament_refund_entitlements (id uuid, tournament_id uuid);
    CREATE TABLE IF NOT EXISTS public.ca_promo_cash_hand_clocks (hand_id uuid, accepted_at timestamptz);
    CREATE TABLE IF NOT EXISTS public.hand_atomic_commits (hand_id uuid, committed_at timestamptz);
    ALTER TABLE public.tournaments ADD COLUMN IF NOT EXISTS started_at timestamptz;
    CREATE OR REPLACE FUNCTION public.fn_ca_promo_fee_events(uuid, uuid, timestamptz, timestamptz) RETURNS TABLE (earned_at timestamptz, fee_credit numeric) LANGUAGE sql STABLE AS $$ SELECT now(), 0::numeric WHERE false $$;`);
  db.sql(installNewest('fn_ca_promo_recount_unlocks', VERSION));
}, 60_000);
afterAll(() => db?.stop());

const wait = (metadata: string) =>
  db.one(
    `SELECT COALESCE(smarter_private.ca_money_second_look_after('promo_job:unlock_recount', '${metadata}')::text, 'none')`
  );
const FINDING =
  '{"user_id":1,"player_club":1,"pool_from":1,"last_unlock":1,"fees_claimed":1,"fees_spent":1}';

it('BEFORE: nothing read it again, so it was sent on one reading', () => {
  expect(wait(FINDING)).toBe('none');
});

it('installs after the Monday close and waits for a second reading', () => {
  db.sql(migration('_an_unlock_finding_is_read_again.sql'));
  expect(wait(FINDING)).toBe('00:00:30');
  // A finding that does not say whose fees and which days cannot be read again: it is sent.
  expect(wait('{"user_id":1}')).toBe('none');
  // The other kinds keep theirs.
  expect(
    db.one(
      `SELECT smarter_private.ca_money_second_look_after('promo_job:untracked_leak', '{"window_since":1,"rows":[]}')::text || ' ' || smarter_private.ca_money_second_look_after('weekly-close:payouts', '{"union_id":1,"period_end":1,"part":1}')::text`
    )
  ).toBe('00:00:30 00:00:30');
});
