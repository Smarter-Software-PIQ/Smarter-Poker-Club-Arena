-- 20261231043500_a_launch_resumed_late_is_stamped_when_it_resumes.sql
--
-- A LAUNCH RESUMED LATE STARTS WHEN IT RESUMES (2026-12-31)
--
-- QUICKSHOP POKER 2027 claimed its launch at 4:05 PM Chicago on 2026-12-30 and
-- was refused at completion, by a chip count since corrected, on every attempt
-- until 6:34 PM. Every attempt adopted the first receipt, so the event began
-- with started_at more than three hours old. Late registration
-- (fn_tournament_late_registration_open), rebuys (fn_ca_tournament_rebuy_window)
-- and the lobby all count their minutes from started_at, so an event without an
-- add-on dealt its first hand with entry already closed.
--
-- fn_begin_tournament_launch_before_lease_generation now moves that start to the
-- moment a NEW attempt adopts the receipt, when all of these hold: the launch is
-- incomplete, no hand has been dealt, the event is a scheduled one (mtt-v1/v2),
-- and the start is more than five minutes old. Five minutes is the engine's own
-- LATE_LAUNCH_STARTS_FRESH_AFTER_MS. The same attempt asking again never moves
-- it, because the engine checks the start it was given. The receipt guard allows
-- exactly that one forward move, under a transaction-local marker only this
-- function sets, and nothing else in the same write.
--
-- The running engine needs no change: it already takes the start of a receipt it
-- adopts. No existing row is written by this file, and no lock is taken on
-- tournaments.
--
-- Regression: tests/unit/aLaunchResumedLate.pg.test.ts on real PostgreSQL.
--
-- @replaces-md5: public.fn_begin_tournament_launch_before_lease_generation(uuid,uuid,timestamptz)=fbe4a455fd21de373cf5c75b262ea9bf
-- @replaces-md5: public.trg_tournament_launch_receipt_is_immutable()=dadcb8f8d8bf9036ed2a0a88b9f88100
-- @live-proof: md5(pg_get_functiondef('public.fn_begin_tournament_launch_before_lease_generation(uuid,uuid,timestamptz)'::regprocedure)) = '66b839211fc210b07b9502777f52a8db' AND md5(pg_get_functiondef('public.trg_tournament_launch_receipt_is_immutable()'::regprocedure)) = '241bee9683f4ac4ce8861ea3c5921877'

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.fn_begin_tournament_launch_before_lease_generation(uuid,uuid,timestamptz)'::regprocedure)) <> 'fbe4a455fd21de373cf5c75b262ea9bf' THEN
    RAISE EXCEPTION 'public.fn_begin_tournament_launch_before_lease_generation is not the pinned text';
  END IF;
  IF md5(pg_get_functiondef('public.trg_tournament_launch_receipt_is_immutable()'::regprocedure)) <> 'dadcb8f8d8bf9036ed2a0a88b9f88100' THEN
    RAISE EXCEPTION 'public.trg_tournament_launch_receipt_is_immutable is not the pinned text';
  END IF;
END $pre$;

CREATE OR REPLACE FUNCTION public.trg_tournament_launch_receipt_is_immutable()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_restarted boolean := false;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'tournament launch receipts cannot be deleted'
      USING ERRCODE = '55000';
  END IF;

  /* The begin authority may move the start of a launch that never dealt a hand
     forward, and nothing else in the same write (20261231043500). */
  v_restarted := NEW.started_at > OLD.started_at
    AND OLD.completed_at IS NULL AND NEW.completed_at IS NULL
    AND NEW.lease_generation IS NOT DISTINCT FROM OLD.lease_generation
    AND NEW.supply_version IS NOT DISTINCT FROM OLD.supply_version
    AND current_setting('app.atomic_tournament_launch_restart', true)
        IS NOT DISTINCT FROM OLD.tournament_id::text || ':' || OLD.launch_id::text;

  IF NEW.tournament_id IS DISTINCT FROM OLD.tournament_id
     OR NEW.launch_id IS DISTINCT FROM OLD.launch_id
     OR (NEW.started_at IS DISTINCT FROM OLD.started_at AND NOT v_restarted)
     OR NEW.claimed_at IS DISTINCT FROM OLD.claimed_at
     OR NEW.launch_player_ids IS DISTINCT FROM OLD.launch_player_ids THEN
    RAISE EXCEPTION 'tournament launch receipt identity is immutable'
      USING ERRCODE = '55000';
  END IF;

  IF OLD.completed_at IS NOT NULL THEN
    RAISE EXCEPTION 'completed tournament launch receipts are immutable'
      USING ERRCODE = '55000';
  END IF;

  IF v_restarted THEN
    RETURN NEW;
  END IF;

  /* Completion may set completed_at once, but cannot change its authority. */
  IF NEW.completed_at IS NOT NULL THEN
    IF NEW.lease_generation IS DISTINCT FROM OLD.lease_generation THEN
      RAISE EXCEPTION 'a tournament launch receipt generation cannot rotate during completion'
        USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
  END IF;

  /* Takeover adoption may rotate only the generation of an incomplete
     receipt, under the exact transaction-local marker set by begin. */
  IF NEW.lease_generation IS DISTINCT FROM OLD.lease_generation
     AND current_setting('app.atomic_tournament_launch_lease_adoption', true)
         = OLD.tournament_id::text || ':' || OLD.lease_generation::text || ':' || NEW.lease_generation::text THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'an incomplete tournament launch receipt may only rotate its lease generation during adoption'
    USING ERRCODE = '55000';
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_begin_tournament_launch_before_lease_generation(p_tournament_id uuid, p_launch_id uuid, p_started_at timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET statement_timeout TO '30s'
AS $function$
DECLARE
  v_existing public.tournament_launch_receipts%ROWTYPE;
  v_status text;
  v_tournament_started_at timestamptz;
  v_requested_started_at timestamptz := COALESCE(p_started_at, transaction_timestamp());
  v_cohort uuid[];
  v_free_buy_pause jsonb;
BEGIN
  /* FREE BUY START PAUSE (Dan, 2026-11-17 21:30 CT; 20261118163436): while the
     owner switch is ON a REGISTERING Free Buy is deferred, not launched. The
     answer is the quiet platform_frozen stand-down the engine already handles. */
  v_free_buy_pause := public.fn_ca_free_buy_start_pause_defers(p_tournament_id);
  IF v_free_buy_pause IS NOT NULL THEN
    RETURN v_free_buy_pause;
  END IF;
  IF public.fn_ca_launch_tournament_start_refused(p_tournament_id) THEN
    RETURN jsonb_build_object('ok',false,'reason','operator_floor_parked');
  END IF;
  PERFORM pg_advisory_xact_lock_shared(530090, 1);

  IF p_tournament_id IS NULL OR p_launch_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_launch_request');
  END IF;

  SELECT * INTO v_existing
    FROM public.tournament_launch_receipts r
   WHERE r.tournament_id = p_tournament_id
   FOR UPDATE; -- @lifecycle-exclusive-lock: one launch claims an event; entry and refund wait for it, as before
  IF FOUND THEN
    IF p_started_at IS NOT NULL
       AND v_existing.launch_id = p_launch_id
       AND v_existing.started_at IS DISTINCT FROM p_started_at THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'launch_request_mismatch');
    END IF;
    SELECT t.status, t.started_at INTO v_status, v_tournament_started_at
      FROM public.tournaments t
     WHERE t.id = p_tournament_id
     FOR UPDATE; -- @lifecycle-exclusive-lock: one launch claims an event; entry and refund wait for it, as before
    IF NOT FOUND
       OR (v_existing.completed_at IS NULL AND v_status <> 'REGISTERING')
       OR (v_existing.completed_at IS NOT NULL
           AND (v_status <> 'RUNNING'
                OR v_tournament_started_at IS DISTINCT FROM v_existing.started_at)) THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'launch_receipt_state_mismatch');
    END IF;
    /* A LAUNCH RESUMED LATE STARTS WHEN IT RESUMES (2026-12-31). A new attempt
       adopting an incomplete scheduled launch that has not dealt a hand, more
       than five minutes after the start it was given, moves that start to now:
       late registration and rebuys are counted from started_at, and none of
       that time was played. The same attempt asking again never moves it. */
    IF v_existing.completed_at IS NULL
       AND v_existing.launch_id IS DISTINCT FROM p_launch_id
       AND v_tournament_started_at IS NULL
       AND v_existing.started_at < transaction_timestamp() - interval '5 minutes'
       AND public.fn_ca_tournament_recorded_format(p_tournament_id) IN ('mtt-v1','mtt-v2')
       AND NOT EXISTS (SELECT 1 FROM public.hand_history h WHERE h.tournament_id = p_tournament_id) THEN
      PERFORM set_config('app.atomic_tournament_launch_restart',
        p_tournament_id::text || ':' || v_existing.launch_id::text, true);
      UPDATE public.tournament_launch_receipts r
         SET started_at = transaction_timestamp()
       WHERE r.tournament_id = p_tournament_id AND r.completed_at IS NULL
       RETURNING r.started_at INTO STRICT v_existing.started_at;
      PERFORM set_config('app.atomic_tournament_launch_restart', '', true);
    END IF;
    RETURN jsonb_build_object(
      'ok', true,
      'claimed', true,
      'launch_id', v_existing.launch_id,
      'replay', true,
      'started_at', v_existing.started_at,
      'completed', v_existing.completed_at IS NOT NULL,
      'status', v_status,
      'launch_player_ids', to_jsonb(v_existing.launch_player_ids)
    );
  END IF;

  IF public.fn_entry_purchases_frozen() THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'platform_frozen');
  END IF;

  SELECT t.status, t.started_at INTO v_status, v_tournament_started_at
    FROM public.tournaments t
   WHERE t.id = p_tournament_id
   FOR UPDATE; -- @lifecycle-exclusive-lock: one launch claims an event; entry and refund wait for it, as before
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'tournament_not_found');
  END IF;
  IF v_status <> 'REGISTERING' THEN
    RETURN jsonb_build_object(
      'ok', false,
      'reason', 'launch_status_changed',
      'status', v_status
    );
  END IF;
  IF v_tournament_started_at IS NOT NULL
     AND v_tournament_started_at IS DISTINCT FROM v_requested_started_at THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'launch_started_at_mismatch');
  END IF;

  INSERT INTO public.tournament_launch_receipts (
    tournament_id, launch_id, started_at, launch_player_ids
  ) VALUES (
    p_tournament_id, p_launch_id, v_requested_started_at,
    CASE WHEN public.fn_ca_tournament_recorded_format(p_tournament_id) IN ('mtt-v1','mtt-v2')
      THEN ARRAY(SELECT p.id FROM public.tournament_players p
        WHERE p.tournament_id=p_tournament_id AND p.status IN ('registered','playing')
        ORDER BY p.id)
      ELSE NULL END
  ) RETURNING launch_player_ids INTO v_cohort;

  RETURN jsonb_build_object(
    'ok', true,
    'claimed', true,
    'launch_id', p_launch_id,
    'replay', false,
    'started_at', v_requested_started_at,
    'completed', false,
    'launch_player_ids', to_jsonb(v_cohort)
  );
END;
$function$;

-- As production has it: only the launch doors that call it, as the owner.
REVOKE ALL ON FUNCTION public.fn_begin_tournament_launch_before_lease_generation(uuid, uuid, timestamptz)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.trg_tournament_launch_receipt_is_immutable()
  FROM PUBLIC, anon, authenticated;

-- Asked for an event that does not exist: it runs to its own refusal.
-- A schema-only copy holds none of the owner's start controls, and the body
-- refuses there with 58000 before it answers; production holds them all.
-- @probe-for: public.fn_begin_tournament_launch_before_lease_generation
DO $probe$
BEGIN
  IF (public.fn_begin_tournament_launch_before_lease_generation(
        gen_random_uuid(), gen_random_uuid(), '1970-01-01'::timestamptz)->>'ok')::boolean IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'a launch of nothing was accepted';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION
  WHEN raise_exception THEN
    IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
  WHEN SQLSTATE '58000' THEN
    IF EXISTS (SELECT 1 FROM public.ca_free_buy_start_pause)
       AND EXISTS (SELECT 1 FROM public.ca_tournament_start_hold) THEN RAISE; END IF;
END $probe$;

DO $post$
BEGIN
  IF md5(pg_get_functiondef('public.fn_begin_tournament_launch_before_lease_generation(uuid,uuid,timestamptz)'::regprocedure)) <> '66b839211fc210b07b9502777f52a8db' THEN
    RAISE EXCEPTION 'public.fn_begin_tournament_launch_before_lease_generation was not installed as reviewed';
  END IF;
  IF md5(pg_get_functiondef('public.trg_tournament_launch_receipt_is_immutable()'::regprocedure)) <> '241bee9683f4ac4ce8861ea3c5921877' THEN
    RAISE EXCEPTION 'public.trg_tournament_launch_receipt_is_immutable was not installed as reviewed';
  END IF;
END $post$;

COMMIT;
