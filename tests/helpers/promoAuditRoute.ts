import { migration, type OwnerAlertRoute } from './ownerAlertRoute';
import {
  installHandWatch,
  installMoneyChecks,
  installResolvers,
  startAlertWriters,
} from './alertWriters';
import { functionNow } from './newestFunctionText';

/** The scheduled promo audit as 20270101185000 leaves it, on the owner alert route, with a list of leaks the test writes. */
export const PROMO_DOOR = '20270101185500';
export const AUDIT = 'public.fn_ca_promo_run_scheduled_leak_audit(integer)';
export function startPromoAudit(name: string, door = true): OwnerAlertRoute {
  const db = startAlertWriters(name);
  try {
    installResolvers(db);
    installHandWatch(db);
    installMoneyChecks(db);
    db.sql(migration('_an_alert_never_holds_up_the_write_that_raised_it.sql'));
    db.sql(migration('_a_resolve_never_waits_and_a_slow_hand_is_limited_per_game.sql'));
    if (door) db.sql(migration('_a_money_alert_proves_itself_before_it_reaches_the_owner.sql'));
    installPromoAudit(db);
    db.sql(
      `CREATE TRIGGER trg_ca_resolution_needs_a_cause BEFORE UPDATE ON public.ca_drift_incidents FOR EACH ROW EXECUTE FUNCTION public.fn_ca_resolution_needs_a_cause();`
    );
    return db;
  } catch (error) {
    db.stop();
    throw error;
  }
}

/** The audit itself and what it reads, on a route that has the money checks. */
export function installPromoAudit(db: OwnerAlertRoute) {
  db.sql(`CREATE SCHEMA IF NOT EXISTS auth;
      CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULL::uuid $$;
      CREATE OR REPLACE FUNCTION public.fn_caller_is_engine() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT true $$;
      CREATE FUNCTION public.fn_ca_promo_recount_unlocks(integer) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{}'::jsonb $$;
      CREATE TABLE public.promo_steps_failed (step text, message text);
      CREATE FUNCTION public.fn_ca_promo_step_failed(p_step text, text, p_message text) RETURNS void LANGUAGE sql AS $$ INSERT INTO public.promo_steps_failed VALUES (p_step, p_message) $$;
      CREATE TABLE public.ca_promo_leak_audit_runs (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), checked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        window_since timestamptz, leak_count integer, total_leak_amount numeric, status text, sample jsonb);
      CREATE TABLE public.leaks (ledger_id uuid PRIMARY KEY, created_at timestamptz, club_id uuid, user_id uuid, amount numeric(18,2), category text);
      CREATE FUNCTION public.fn_ca_promo_untracked_leak_check(p_since timestamptz) RETURNS jsonb LANGUAGE sql STABLE AS $$
        SELECT jsonb_build_object('leak_count', count(*), 'leaks', COALESCE(jsonb_agg(to_jsonb(l)), '[]'::jsonb))
          FROM (SELECT * FROM public.leaks x WHERE x.created_at >= p_since ORDER BY x.created_at DESC, x.ledger_id DESC LIMIT 50) l $$;
      ALTER TABLE public.ca_drift_incidents ADD COLUMN acknowledged_by uuid, ADD COLUMN acknowledged_at timestamptz, ADD COLUMN assigned_to uuid;`);
  for (const fn of ['fn_ca_incident_action', 'fn_ca_resolution_needs_a_cause'])
    db.sql(`${functionNow(fn).text};`);
  db.sql(`${functionNow('fn_ca_promo_run_scheduled_leak_audit', PROMO_DOOR).text};`);
}

/** The migration that taught the check that a prize from bought Diamonds is not a leak. */
export const RULE_FIXED = '20261231171047';
const CHECK = 'fn_ca_promo_untracked_leak_check';
/**
 * The check production runs, on a ledger, in place of the list of leaks. `before` gives the
 * check as it was before that migration: on December 31 the wrong one ran until 1:35 PM.
 */
export function installLeakRule(db: OwnerAlertRoute, before?: string) {
  db.sql(`CREATE TABLE IF NOT EXISTS public.chip_ledger (id uuid PRIMARY KEY, created_at timestamptz, club_id uuid, from_type text, from_entity_id uuid, from_label text,
      to_type text, to_entity_id uuid, tournament_id uuid, amount numeric, category text, status text DEFAULT 'posted', idempotency_key text, metadata jsonb DEFAULT '{}');
    CREATE TABLE IF NOT EXISTS public.chip_transactions (transaction_type text, to_user_id uuid, created_at timestamptz, metadata jsonb DEFAULT '{}');
    CREATE TABLE IF NOT EXISTS public.wheel_spins (id uuid PRIMARY KEY, user_id uuid, payout_unrestricted boolean);
    CREATE TABLE IF NOT EXISTS public.wheel_bonus_awards (id uuid PRIMARY KEY, spin_id uuid);
    CREATE TABLE IF NOT EXISTS public.agents (club_id uuid, user_id uuid, status text);
    CREATE TABLE IF NOT EXISTS public.ca_promo_play_through_grants (source_ledger_id uuid);
    CREATE TABLE IF NOT EXISTS public.ca_promo_daily_prizes (ledger_id uuid);
    CREATE TABLE IF NOT EXISTS public.ca_promo_freeroll_payout_receipts (ledger_id uuid);
    CREATE TABLE IF NOT EXISTS public.ca_promo_event_realization_receipts (ledger_id uuid, principal numeric);
    CREATE TABLE IF NOT EXISTS public.ca_promo_profit_event_winnings_receipts (ledger_id uuid, returned numeric);
    CREATE TABLE IF NOT EXISTS public.ca_promo_integrity_event_receipts (ledger_id uuid, principal numeric);
    CREATE TABLE IF NOT EXISTS public.ca_promo_profit_event_integrity_overlap_returns (ledger_id uuid, amount numeric);
    ALTER TABLE public.club_members ADD COLUMN IF NOT EXISTS role text;
    CREATE OR REPLACE FUNCTION public.fn_ca_promo_is_freeroll_tournament(uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;`);
  const replaced = (text: string) =>
    `${text.replace(/^CREATE FUNCTION/, 'CREATE OR REPLACE FUNCTION')};`;
  db.sql(replaced(functionNow('fn_ca_promo_prize_was_bought').text));
  db.sql(`DROP FUNCTION public.${CHECK}(timestamptz);`);
  db.sql(replaced((before ? functionNow(CHECK, before) : functionNow(CHECK)).text));
}
