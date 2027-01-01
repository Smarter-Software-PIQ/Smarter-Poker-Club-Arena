import { migration, type OwnerAlertRoute } from './ownerAlertRoute';
import {
  installHandWatch,
  installMoneyChecks,
  installResolvers,
  startAlertWriters,
} from './alertWriters';
import { functionNow } from './newestFunctionText';

/** The scheduled promo audit as 20270101164500 leaves it, on the owner alert route, with a list of leaks the test writes. */
export const PROMO_DOOR = '20270101184500';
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
    db.sql(
      `CREATE TRIGGER trg_ca_resolution_needs_a_cause BEFORE UPDATE ON public.ca_drift_incidents FOR EACH ROW EXECUTE FUNCTION public.fn_ca_resolution_needs_a_cause();`
    );
    db.sql(`${functionNow('fn_ca_promo_run_scheduled_leak_audit', PROMO_DOOR).text};`);
    return db;
  } catch (error) {
    db.stop();
    throw error;
  }
}
