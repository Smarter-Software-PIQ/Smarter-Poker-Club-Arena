-- 20261223121933_the_free_first_week_is_turned_on.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- WHAT THIS CHANGES, AND WHY:
--
-- Turns the free first week on: SELECT public.fn_vip_trial_open(). From this
-- moment a player's first seat of any kind starts seven days of VIP features,
-- once a person, never for anyone who has held VIP (20261223065216). A seat
-- taken before it starts nothing. It cannot be back-dated and does not move.
--
-- IT REFUSES, AND TURNS NOTHING ON, UNLESS THE DATABASE CAN SEE THAT:
--   1. the entitlement answer and the daily double (20261223120116) are installed;
--   2. an engine is running (engine_leader heartbeat inside two minutes) and
--      service_role has asked fn_vip_entitlement through the API, which only the
--      engine of agent/cw-vip/entitlement-engine does;
--   3. signed-in players have asked fn_my_vip_entitlement through the API, which
--      only the client of agent/cw-vip/entitlement-client does.
-- 2 and 3 are read from pg_stat_statements, which keeps the role and the text
-- of every statement PostgREST sends. An evicted or unreadable row refuses.
-- WHAT IT CANNOT SEE: that an engine or client which asked was rolled back
-- since. The counts are printed; look at the release before merging this.
--
-- TWO INDEXES FIRST. Once the week is on, every entitlement read for a player
-- without VIP looks up their paid invoices and the other accounts on their
-- phone. Both reads were scans of a whole table (15 and 167 rows on 2026-12-23,
-- so harmless then, and both tables only grow). Every other read of
-- fn_vip_trial_window has an index on production already. They are built before
-- the transaction and are harmless if the check then refuses.
--
-- LOCKS: none on a hot table. MONEY: none is read or written.
-- ROLLBACK: a migration setting vip_trial_program.opened_at to NULL stops new
--   weeks; a week already recorded runs to its end.
--
-- @rehearsal-schema-only-exempt: it refuses unless a running engine and client have asked the entitlement answer, which only production's own statement statistics can show
-- @live-proof: (SELECT opened_at <= now() FROM public.vip_trial_program)
-- @live-proof: (SELECT count(*) = 2 FROM pg_index i WHERE i.indexrelid IN (to_regclass('public.vip_paid_invoice_terms_user_idx'), to_regclass('public.ca_signup_promo_verified_phones_phone_idx')) AND i.indisvalid AND i.indisready)

CREATE INDEX CONCURRENTLY IF NOT EXISTS vip_paid_invoice_terms_user_idx
  ON public.vip_paid_invoice_terms (user_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS ca_signup_promo_verified_phones_phone_idx
  ON public.ca_signup_promo_verified_phones (phone_hash);

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $ready$
DECLARE
  v_engine bigint;
  v_client bigint;
  v_release text;
BEGIN
  IF to_regprocedure('public.fn_vip_entitlement(uuid,timestamptz)') IS NULL
     OR to_regprocedure('public.fn_my_vip_entitlement()') IS NULL
     OR to_regprocedure('public.fn_vip_trial_open()') IS NULL THEN
    RAISE EXCEPTION 'free-week-switch: refused, the entitlement answer (20261223065216) is not installed';
  END IF;
  IF COALESCE(strpos(pg_get_functiondef(to_regprocedure('smarter_private.daily_v1_is_vip(uuid)')), 'double_daily_diamonds'), 0) = 0 THEN
    RAISE EXCEPTION 'free-week-switch: refused, the daily double (20261223120116) is not installed';
  END IF;

  IF (SELECT count(*) FROM pg_index i WHERE i.indisvalid AND i.indisready AND i.indexrelid IN (
        to_regclass('public.vip_paid_invoice_terms_user_idx'), to_regclass('public.ca_signup_promo_verified_phones_phone_idx'))) <> 2 THEN
    RAISE EXCEPTION 'free-week-switch: refused, vip_paid_invoice_terms_user_idx or ca_signup_promo_verified_phones_phone_idx is missing or invalid';
  END IF;

  SELECT l.engine_version INTO v_release FROM public.engine_leader l
   WHERE l.heartbeat_at > now() - interval '2 minutes';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'free-week-switch: refused, no engine is running';
  END IF;

  IF to_regclass('extensions.pg_stat_statements') IS NULL THEN
    RAISE EXCEPTION 'free-week-switch: refused, statement statistics cannot be read, so nobody can say what is live';
  END IF;
  SELECT COALESCE(sum(s.calls) FILTER (WHERE s.userid = to_regrole('service_role')
                    AND strpos(s.query, '"public"."fn_vip_entitlement"(') > 0), 0),
         COALESCE(sum(s.calls) FILTER (WHERE s.userid = to_regrole('authenticated')
                    AND strpos(s.query, '"public"."fn_my_vip_entitlement"(') > 0), 0)
    INTO v_engine, v_client
    FROM extensions.pg_stat_statements s;
  IF v_engine < 20 THEN
    RAISE EXCEPTION 'free-week-switch: refused, the running engine (%) has asked fn_vip_entitlement % times, so it is not the one that reads it', v_release, v_engine;
  END IF;
  IF v_client < 20 THEN
    RAISE EXCEPTION 'free-week-switch: refused, players have asked fn_my_vip_entitlement % times, so the client that reads it is not live', v_client;
  END IF;
  RAISE NOTICE 'free-week-switch: engine % has asked % times, clients % times', v_release, v_engine, v_client;
END $ready$;

SELECT public.fn_vip_trial_open();

COMMIT;
