-- 20261211040738_the_owner_page_route_hears_only_money
--
-- Reserved by scripts/reserve-migration-version.sh on 2026-12-11 04:07:38 UTC.
--
-- THE OWNER PAGE ROUTE HEARS ONLY MONEY (owner decision, Dan, 2026-12-10
-- 01:25 Chicago: "NARROW", recorded in 20261210073140_the_owner_hears_only_money).
--
-- WHAT WAS WRONG. 20261210073140 narrowed the Reliability Controller's outbox
-- to critical money-integrity incidents, but a SECOND door to the owner's
-- phone was left open: the AFTER INSERT trigger zz_a_real_alert_reaches_the_owner
-- on public.operational_alert_events, function
-- public.fn_ca_a_real_alert_reaches_the_owner(). It calls
-- public.fn_raise_notification(<senior platform recipient>, 'system', ...)
-- for EIGHT kinds from public.fn_ca_owner_page_kind (dealing, restarts,
-- releases, daily_window, migrations, cutover_readiness, hand_delay, money).
-- fn_raise_notification writes the owner's personal inbox and a web push.
-- Measured 2026-12-11T04:05Z: after the 2026-12-10 install of 20261210073140
-- the owner still received "Merged Migration Not Installed" (kind migrations,
-- notifications row 2026-12-10 17:20:00 UTC, push_outbox event 'system',
-- status sent) and it was NOT captured in operational_notification_destinations.
-- That is an operational alert on the owner's phone, contrary to the owner's
-- decision that he hears only money.
--
-- WHAT THIS CHANGES. One line of policy in the trigger function: after the
-- kind is classified, any kind other than 'money' is recorded as held
-- (ca_owner_page_state.last_firing_at, held_since_page + 1) and returns
-- without raising a notification. The operational_alert_events row itself is
-- untouched (this is an AFTER trigger; the store keeps every alert, and the
-- Production Alerts fleet works it from there). 'money' pages exactly as
-- before, with its existing episode / reminder / anti-flap rules.
-- fn_ca_owner_page_kind is NOT changed, so classification, state rows and
-- every test that reads the kinds are unchanged.
--
-- HOW. Same patch shape as 20261121163606: the live body is pinned by md5,
-- the single anchor must occur exactly once, and the new body is EXECUTEd.
-- One transaction, short lock_timeout, no hot table lock (a function
-- replacement only). No money, seat or player row is written.
--
-- Law test: tests/the-owner-page-route-hears-only-money.law.test.ts
-- @live-proof: (SELECT strpos(p.prosrc, 'v_kind IS DISTINCT FROM ''money''') > 0 FROM pg_proc p WHERE p.oid = 'public.fn_ca_a_real_alert_reaches_the_owner()'::regprocedure)

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

DO $patch$
DECLARE
  c_want_md5 CONSTANT text := '31a18e6e47117c5dabaa59a04a40f13e';
  c_anchor CONSTANT text :=
       E'  IF v_kind IS NULL THEN RETURN NULL; END IF;\n';
  c_gate CONSTANT text :=
       E'  IF v_kind IS NULL THEN RETURN NULL; END IF;\n'
    || E'\n'
    || E'  -- Owner decision 2026-12-10 ("NARROW"): the owner hears only money.\n'
    || E'  -- Every other kind stays in operational_alert_events and is held here.\n'
    || E'  IF v_kind IS DISTINCT FROM ''money'' THEN\n'
    || E'    UPDATE public.ca_owner_page_state\n'
    || E'       SET last_firing_at = v_now, held_since_page = held_since_page + 1\n'
    || E'     WHERE kind = v_kind;\n'
    || E'    RETURN NULL;\n'
    || E'  END IF;\n';
  v_src text;
  v_def text;
BEGIN
  SELECT p.prosrc, pg_get_functiondef(p.oid)
    INTO v_src, v_def
    FROM pg_proc p
   WHERE p.oid = to_regprocedure('public.fn_ca_a_real_alert_reaches_the_owner()');

  IF v_src IS NULL THEN
    RAISE EXCEPTION 'OWNER_PAGE_MONEY_ONLY_MISSING: fn_ca_a_real_alert_reaches_the_owner() does not exist';
  END IF;
  IF md5(v_src) IS DISTINCT FROM c_want_md5 THEN
    RAISE EXCEPTION 'OWNER_PAGE_MONEY_ONLY_PREIMAGE_CHANGED: live body md5 % is not %; re-derive from the live body',
      md5(v_src), c_want_md5;
  END IF;
  IF (length(v_def) - length(replace(v_def, c_anchor, ''))) / length(c_anchor) <> 1 THEN
    RAISE EXCEPTION 'OWNER_PAGE_MONEY_ONLY_ANCHOR: the kind-classification line is not present exactly once';
  END IF;

  EXECUTE replace(v_def, c_anchor, c_gate);

  SELECT p.prosrc INTO v_src
    FROM pg_proc p
   WHERE p.oid = 'public.fn_ca_a_real_alert_reaches_the_owner()'::regprocedure;
  IF strpos(v_src, 'v_kind IS DISTINCT FROM ''money''') = 0 THEN
    RAISE EXCEPTION 'OWNER_PAGE_MONEY_ONLY_RESULT: the money gate is not in the installed body';
  END IF;
END
$patch$;

-- @probe-exempt: public.fn_ca_a_real_alert_reaches_the_owner trigger function invoked only by zz_a_real_alert_reaches_the_owner on operational_alert_events

COMMIT;
