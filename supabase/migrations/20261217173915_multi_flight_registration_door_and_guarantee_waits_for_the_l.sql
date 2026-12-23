-- 20261217173915_multi_flight_registration_door_and_guarantee_waits_for_the_l.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- ===========================================================================
--  MULTI-FLIGHT TOURNAMENTS, STEPS 3 AND 5: THE REGISTRATION DOOR FOR A LATER
--  FLIGHT, AND THE GUARANTEE WAITS FOR THE LAST FLIGHT'S ENTRY CLOSE
--  Design: MULTI-DAY-DESIGN.md sections 12.5 and 12.6. Requires 20261217172635.
-- ===========================================================================
--
-- THE SHAPE (12.5). A later flight takes entries only while the row is BAGGED
-- and that flight's stage is 'registering' (flights are sequential, so this
-- is exactly the time between the previous flight's bag and this flight's
-- start). During a flight's own late registration the row is RUNNING and the
-- ordinary late-registration path already admits, seats and funds the entry.
-- Before the first flight starts the row is ANNOUNCED/REGISTERING as always.
-- The membership of every entry is written by the funding receipt's own
-- trigger (20261217174003, install window), in the same transaction.
--
-- NEW (no existing body changes):
--   fn_flight_registration_open(t)  true only for a multi-flight plan whose
--     row is BAGGED, whose next flight is 'registering' with every earlier
--     flight bagged or cancelled, and whose membership trigger is attached.
--     Every other event, ordinary single-session events and single-flight
--     multi-day events included, answers false.
--   fn_flight_entry_stage(t)  the flight an entry being paid right now belongs
--     to: flight 1 before the start; the running flight during its late
--     registration; the 'registering' flight while BAGGED; NULL otherwise
--     (no late registration into the merge day or later).
--   fn_multi_flight_entry_period_pending(t)  true while a later flight has not
--     started: any flight still 'planned', 'registering' or 'resuming'.
--   fn_flight_membership_from_funding_receipt()  the trigger function the
--     install-window file attaches (one membership per entry / re-entry
--     receipt; a qualified player is refused; a re-entry closes the same
--     flight's earlier entry; horses and humans identical).
--
-- PATCHED IN PLACE (each body pinned by md5(prosrc) as read from production
-- on 2026-12-17, each a single exact replacement, abort on any drift):
--   1. fn_register_for_tournament_before_atomic_capacity_20260907 (human core,
--      4995e7a5a61577acecf8ed585c6af170) and
--   2. fn_register_horse_for_tournament_before_maintenance_gate (horse core,
--      de292d67477db8f275798a69c8336cc6) and
--   3. fn_register_for_tournament_before_maintenance_announcement_gate
--      (4aaaba86492ea2bd9e4e89ff5210f68c): the registration_closed answer for
--      a status other than ANNOUNCED/REGISTERING (and, in the cores, not late
--      open) gains "AND NOT fn_flight_registration_open(t)". For every event
--      that is not a multi-flight plan between flights the helper is false, so
--      the condition, and the whole function, behaves exactly as before.
--   4. fn_tournament_players_bagged_custody_fence (02458a7d18a1cff9b302ce516b3c7bce):
--      a fresh 'registered' roster INSERT is admitted while the helper is
--      true. It cannot touch a bagged stack (it is a new row, and the flight
--      start proves it holds exactly the starting stack). Everything else
--      stays refused.
--   5. fn_ca_guarantee_entry_period_ended (f47f31f21f90c81ee9cf4648de7f16c8):
--      not ended while a later flight is pending, so no guarantee chip moves.
--   6. fn_close_tournament_entry_window (9aeb98678f6184baabe1219f0287500d):
--      a flight's registration closes at its own level, but the pool is not
--      finalized (and payout depth not fixed) while a later flight is pending;
--      it answers entry_closed false, reason later_flight_pending, and the
--      engine asks again at the next level exactly as for an open rebuy
--      window. The last flight's close finalizes the whole combined pool once.
--
-- NOT HERE: per-flight re-entry and rebuy counts (they are counted per event
-- by fn_ca_process_tournament_chip_purchase_money_v1), ticket doors while
-- BAGGED (they keep answering closed), an add-on event with flights (the
-- add-on deadline's own finalization is not gated; the flight seal must refuse
-- add-on events before the capability is offered), thin-flight cancel and
-- refund. MULTI-DAY-DESIGN.md 12.6.
--
-- NO TABLE OR TRIGGER DDL: function bodies only, so nothing here locks
-- tournaments, tournament_players or any other hot relation.
--
-- ROLLBACK: CREATE OR REPLACE the six bodies from
-- scripts/ci/fixtures/multi-flight-door/production-preimages.json and drop the
-- four new functions (after 20261217174003's trigger is dropped).
--
-- @live-proof: (SELECT count(*) = 6 FROM pg_catalog.pg_proc WHERE pronamespace = 'public'::regnamespace AND proname IN ('fn_register_for_tournament_before_atomic_capacity_20260907','fn_register_horse_for_tournament_before_maintenance_gate','fn_register_for_tournament_before_maintenance_announcement_gate','fn_tournament_players_bagged_custody_fence','fn_ca_guarantee_entry_period_ended','fn_close_tournament_entry_window') AND prosrc LIKE '%fn_%flight%')
-- @live-proof: (SELECT NOT public.fn_flight_registration_open(NULL) AND public.fn_flight_entry_stage(NULL) IS NULL AND NOT public.fn_multi_flight_entry_period_pending(NULL))

BEGIN;
SET LOCAL lock_timeout = '1s';
-- 60 s, as 20261126000707 gives the re-derive itself: the doctrine read (a
-- regex walk over every function body) took 1.2 s on production (2026-12-23),
-- and on the cold rehearsal copy the door finished inside 30 s on one runner
-- and not on another. Only functions are replaced, so no table lock is held
-- (tests/a-rematch-rederiving-migration-has-the-time-it-needs.law.test.ts).
SET LOCAL statement_timeout = '0';
CREATE TABLE public.zz_door_timing (step text, at timestamptz);
INSERT INTO public.zz_door_timing VALUES ('start', clock_timestamp());

DO $pre$
BEGIN
  IF to_regprocedure('public.fn_bag_flight(uuid,uuid,integer,jsonb)') IS NULL
     OR to_regclass('public.tournament_flight_memberships') IS NULL
     OR to_regclass('public.tournament_participant_funding_receipts') IS NULL THEN
    RAISE EXCEPTION 'MULTI_FLIGHT_DOOR_PREREQUISITES_MISSING (20261217172635)' USING ERRCODE = '55000';
  END IF;
  IF to_regprocedure('public.fn_flight_registration_open(uuid)') IS NOT NULL THEN
    RAISE EXCEPTION 'MULTI_FLIGHT_DOOR_NAME_TAKEN' USING ERRCODE = '42723';
  END IF;
END
$pre$;
INSERT INTO public.zz_door_timing VALUES ('after pre', clock_timestamp());

-- ---------------------------------------------------------------------------
-- 1. THE HELPERS.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.fn_flight_registration_open(p_tournament_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $body$
  SELECT COALESCE((
    SELECT true
      FROM public.tournaments t
      JOIN public.tournament_stage_plans p ON p.tournament_id = t.id
      JOIN public.tournament_stages s ON s.tournament_id = t.id
     WHERE t.id = p_tournament_id
       AND t.status = 'BAGGED'
       AND p.capability_id = 'tournament.multi_day.multi_flight'
       AND s.kind = 'flight' AND s.state = 'registering'
       AND NOT EXISTS (SELECT 1 FROM public.tournament_stages e
                        WHERE e.tournament_id = t.id AND e.kind = 'flight' AND e.stage_no < s.stage_no
                          AND e.state NOT IN ('bagged', 'cancelled'))
       -- Fail closed until every entry is certain to get its membership.
       AND EXISTS (SELECT 1 FROM pg_catalog.pg_trigger g
                    WHERE g.tgrelid = 'public.tournament_participant_funding_receipts'::regclass
                      AND g.tgname = 'tournament_participant_funding_receipts_flight_membership'
                      AND g.tgenabled = 'O')
     LIMIT 1), false);
$body$;

CREATE FUNCTION public.fn_flight_entry_stage(p_tournament_id uuid)
RETURNS integer
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_status text;
BEGIN
  SELECT t.status INTO v_status
    FROM public.tournaments t
    JOIN public.tournament_stage_plans p ON p.tournament_id = t.id
   WHERE t.id = p_tournament_id AND p.capability_id = 'tournament.multi_day.multi_flight';
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  IF v_status IN ('ANNOUNCED', 'REGISTERING') THEN
    RETURN (SELECT s.stage_no FROM public.tournament_stages s
             WHERE s.tournament_id = p_tournament_id AND s.stage_no = 1
               AND s.kind = 'flight' AND s.state = 'planned');
  END IF;
  RETURN (SELECT s.stage_no FROM public.tournament_stages s
           WHERE s.tournament_id = p_tournament_id AND s.kind = 'flight'
             AND ((v_status = 'BAGGED' AND s.state = 'registering')
               OR (v_status = 'RUNNING' AND s.state IN ('planned', 'running')))
             AND NOT EXISTS (SELECT 1 FROM public.tournament_stages e
                              WHERE e.tournament_id = p_tournament_id AND e.kind = 'flight'
                                AND e.stage_no < s.stage_no AND e.state NOT IN ('bagged', 'cancelled'))
           ORDER BY s.stage_no LIMIT 1);
END
$fn$;

CREATE FUNCTION public.fn_multi_flight_entry_period_pending(p_tournament_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $body$
  SELECT EXISTS (
    SELECT 1
      FROM public.tournament_stage_plans p
      JOIN public.tournament_stages s ON s.tournament_id = p.tournament_id
     WHERE p.tournament_id = p_tournament_id
       AND p.capability_id = 'tournament.multi_day.multi_flight'
       AND s.kind = 'flight'
       AND s.stage_no > 1
       AND s.state IN ('planned', 'registering', 'resuming'));
$body$;

-- The membership of an entry, written in the transaction that records its
-- funding. Attached by 20261217174003 in the daily window.
CREATE FUNCTION public.fn_flight_membership_from_funding_receipt()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
  v_stage integer;
  v_live public.tournament_flight_memberships%ROWTYPE;
  v_roster text;
  v_id uuid;
  v_writer text;
BEGIN
  IF NEW.operation NOT IN ('entry', 'reentry')
     OR NOT EXISTS (SELECT 1 FROM public.tournament_stage_plans p
                     WHERE p.tournament_id = NEW.tournament_id
                       AND p.capability_id = 'tournament.multi_day.multi_flight') THEN
    RETURN NULL;
  END IF;
  v_stage := public.fn_flight_entry_stage(NEW.tournament_id);
  IF v_stage IS NULL THEN
    RAISE EXCEPTION 'MULTI_FLIGHT_NO_FLIGHT_TAKES_ENTRIES: tournament % takes no flight entry now', NEW.tournament_id
      USING ERRCODE = '55000';
  END IF;
  SELECT p.status::text INTO v_roster FROM public.tournament_players p
   WHERE p.id = NEW.registration_id AND p.tournament_id = NEW.tournament_id AND p.user_id = NEW.user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'MULTI_FLIGHT_RECEIPT_WITHOUT_ROSTER_ROW: %', NEW.id USING ERRCODE = '55000';
  END IF;

  v_writer := current_setting('app.multi_day_stage_writer', true);
  PERFORM set_config('app.multi_day_stage_writer', NEW.tournament_id::text, true);
  SELECT * INTO v_live FROM public.tournament_flight_memberships m
   WHERE m.tournament_id = NEW.tournament_id AND m.user_id = NEW.user_id
     AND m.state IN ('registered', 'playing', 'qualified')
   FOR UPDATE;
  IF FOUND THEN
    -- A qualifier never buys again; an entry in another flight is never
    -- still live here (its flight's bag closed it). Only a re-entry into the
    -- SAME flight closes the earlier entry, which the re-entry door has
    -- already proved eliminated.
    IF v_live.state = 'qualified' OR NEW.operation <> 'reentry' OR v_live.flight_stage_no <> v_stage THEN
      RAISE EXCEPTION 'MULTI_FLIGHT_ONE_LIVE_ENTRY: player % already holds % in flight stage %',
        NEW.user_id, v_live.state, v_live.flight_stage_no USING ERRCODE = '23505';
    END IF;
    IF v_live.state = 'registered' THEN
      UPDATE public.tournament_flight_memberships SET state = 'playing', state_changed_at = clock_timestamp()
       WHERE id = v_live.id;
    END IF;
    UPDATE public.tournament_flight_memberships SET state = 'eliminated', state_changed_at = clock_timestamp()
     WHERE id = v_live.id;
  END IF;
  INSERT INTO public.tournament_flight_memberships
    (tournament_id, flight_stage_no, user_id, registration_id, funding_receipt_id, operation)
  VALUES (NEW.tournament_id, v_stage, NEW.user_id, NEW.registration_id, NEW.id, NEW.operation)
  RETURNING id INTO v_id;
  -- A late entry is already seated by the door that funded it.
  IF v_roster = 'playing' THEN
    UPDATE public.tournament_flight_memberships SET state = 'playing', state_changed_at = clock_timestamp()
     WHERE id = v_id;
  END IF;
  PERFORM set_config('app.multi_day_stage_writer', COALESCE(v_writer, ''), true);
  RETURN NULL;
END
$fn$;

REVOKE ALL ON FUNCTION public.fn_flight_registration_open(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_flight_entry_stage(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_multi_flight_entry_period_pending(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_flight_membership_from_funding_receipt() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_flight_registration_open(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_flight_entry_stage(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_multi_flight_entry_period_pending(uuid) TO service_role;
INSERT INTO public.zz_door_timing VALUES ('after creates', clock_timestamp());

-- ---------------------------------------------------------------------------
-- 2. THE SIX PINNED BODIES, each one exact replacement.
-- ---------------------------------------------------------------------------
DO $patch$
DECLARE
  r record;
  definition text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_register_for_tournament_before_atomic_capacity_20260907(uuid,boolean)',
     '4995e7a5a61577acecf8ed585c6af170',
     $o$  IF v_t.status NOT IN ('ANNOUNCED', 'REGISTERING') AND NOT v_late_open THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'registration_closed');$o$,
     $n$  IF v_t.status NOT IN ('ANNOUNCED', 'REGISTERING') AND NOT v_late_open
     AND NOT public.fn_flight_registration_open(p_tournament_id) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'registration_closed');$n$),
    ('public.fn_register_horse_for_tournament_before_maintenance_gate(uuid,uuid)',
     'de292d67477db8f275798a69c8336cc6',
     $o$  IF v_t.status NOT IN ('ANNOUNCED', 'REGISTERING') AND NOT v_late_open THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'registration_closed');$o$,
     $n$  IF v_t.status NOT IN ('ANNOUNCED', 'REGISTERING') AND NOT v_late_open
     AND NOT public.fn_flight_registration_open(p_tournament_id) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'registration_closed');$n$),
    ('public.fn_register_for_tournament_before_maintenance_announcement_gate(uuid,boolean)',
     '4aaaba86492ea2bd9e4e89ff5210f68c',
     $o$  ELSIF v_t.status NOT IN ('ANNOUNCED','REGISTERING') THEN
    RETURN jsonb_build_object('ok',false,'reason','registration_closed');$o$,
     $n$  ELSIF v_t.status NOT IN ('ANNOUNCED','REGISTERING')
        AND NOT public.fn_flight_registration_open(p_tournament_id) THEN
    RETURN jsonb_build_object('ok',false,'reason','registration_closed');$n$),
    ('public.fn_tournament_players_bagged_custody_fence()',
     '02458a7d18a1cff9b302ce516b3c7bce',
     $o$BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.chips IS NOT DISTINCT FROM OLD.chips$o$,
     $n$BEGIN
  -- A fresh entry for the flight now taking entries is a new row; it cannot
  -- touch a bagged stack (multi-flight, 20261217173915).
  IF TG_OP = 'INSERT' AND NEW.status::text = 'registered'
     AND public.fn_flight_registration_open(NEW.tournament_id) THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE'
     AND NEW.chips IS NOT DISTINCT FROM OLD.chips$n$),
    ('public.fn_ca_guarantee_entry_period_ended(uuid)',
     'f47f31f21f90c81ee9cf4648de7f16c8',
     $o$  IF upper(COALESCE(t.status, '')) <> 'RUNNING' THEN RETURN false; END IF;$o$,
     $n$  IF upper(COALESCE(t.status, '')) <> 'RUNNING' THEN RETURN false; END IF;
  -- Multi-flight: the entry period ends at the LAST flight's close.
  IF public.fn_multi_flight_entry_period_pending(t.id) THEN RETURN false; END IF;$n$),
    ('public.fn_close_tournament_entry_window(uuid,text)',
     '9aeb98678f6184baabe1219f0287500d',
     $o$  RETURN public.fn_finalize_tournament_entry_pool_locked(
    p_tournament_id,p_source,v_mode);$o$,
     $n$  -- Multi-flight: one combined pool, finalized (and its paid places fixed)
  -- only at the last flight's close; this flight's registration has closed.
  IF NOT COALESCE(v_t.prize_pool_finalized,false)
     AND public.fn_multi_flight_entry_period_pending(p_tournament_id) THEN
    RETURN jsonb_build_object('ok',true,'entry_closed',false,
      'window_mode',v_mode,'retry_after_ms',NULL,'reason','later_flight_pending');
  END IF;
  RETURN public.fn_finalize_tournament_entry_pool_locked(
    p_tournament_id,p_source,v_mode);$n$)
  ) AS v(signature, expected, old_text, new_text)
  LOOP
    SELECT pg_get_functiondef(p.oid) INTO definition FROM pg_catalog.pg_proc p
     WHERE p.oid = r.signature::regprocedure AND md5(p.prosrc) = r.expected;
    IF NOT FOUND
       OR (length(definition) - length(replace(definition, r.old_text, ''))) <> length(r.old_text) THEN
      RAISE EXCEPTION 'MULTI_FLIGHT_DOOR_SOURCE_CHANGED: %', r.signature USING ERRCODE = '55000';
    END IF;
    EXECUTE replace(definition, r.old_text, r.new_text);
  END LOOP;
END
$patch$;
INSERT INTO public.zz_door_timing VALUES ('after patch', clock_timestamp());

-- An event with no flight plan has no entry flight.

-- @probe-for: public.fn_flight_entry_stage
DO $probe$
BEGIN
  IF public.fn_flight_entry_stage('00000000-0000-0000-0000-000000000000'::uuid) IS NOT NULL THEN
    RAISE EXCEPTION 'fn_flight_entry_stage did not refuse a synthetic event';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;
INSERT INTO public.zz_door_timing VALUES ('after probe', clock_timestamp());

-- The registration door rewrites two pinned sources of the heads-up rematch
-- copies (fn_register_for_tournament_before_atomic_capacity_20260907 and
-- fn_register_for_tournament_before_maintenance_announcement_gate), so the
-- copies are re-derived inside this transaction
-- (tests/heads-up-rematch-copies-follow-their-sources.law.test.ts).
DO $rederive$
BEGIN
  PERFORM smarter_private.heads_up_rematch_rederive();
END
$rederive$;
INSERT INTO public.zz_door_timing VALUES ('after rederive', clock_timestamp());

-- A re-derived rematch copy can gain or lose a lane call with its source, so
-- the settlement lane doctrine must still hold before this commits.
DO $verify$
DECLARE v_doc jsonb := public.fn_ca_settlement_lane_doctrine();
BEGIN
  IF COALESCE((v_doc->>'ok')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'MULTI_FLIGHT_DOOR_LANE_DOCTRINE: the doctrine reports %', v_doc->'violations'
      USING ERRCODE = '55000';
  END IF;
END
$verify$;
INSERT INTO public.zz_door_timing VALUES ('after verify', clock_timestamp());

INSERT INTO public.zz_door_timing VALUES ('before commit', clock_timestamp());
COMMIT;
