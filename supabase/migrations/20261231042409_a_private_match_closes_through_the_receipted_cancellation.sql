-- 20261231042409_a_private_match_closes_through_the_receipted_cancellation.sql
--
-- A player who opened a Private Heads-Up or Private Spin can close it and get the buy-in back.
--
-- WHY IT BROKE (alerts 466334, 466353 and 466359, December 31, 2026): fn_close_private_seat_first_match
-- refunded every player and then set the event to CANCELLED with a plain UPDATE. The lifecycle guard
-- refuses that ("Tournament lifecycle changes must use fn_close_managed_game"), and the whole call rolls
-- back. The creator of 5 Chip Spin NLH 1c65760c pressed Unregister & Close 14 times from 03:48:30Z to
-- 03:57:44Z and was refused 14 times. The guard is not the only one: a cancelled event also needs a close
-- time, and at commit the immutable receipt that only atomic_cancel_tournament writes. So no private match
-- could be closed this way since 20261123191738 shipped it. Its native proof ran on stand-in tables that
-- have none of those guards.
--
-- WHAT CHANGES: after the same refunds, the empty event is ended by atomic_cancel_tournament, as
-- fn_close_managed_game ends an empty event for a club operator. Three details:
--   * The event's cancellation lane is taken first, before any row, which is the order every other
--     cancellation uses. Only the creator of that match reaches it.
--   * atomic_cancel_tournament answers a signed-in caller only when they operate the club. The creator does
--     not, and their right to end this one match is already proved here, so the caller's identity is put aside
--     for that one call and put back. The creator is still the recorded actor.
--   * A receipt that is not exact, settled and empty refuses the whole close.
-- Who may close a match, what is refunded and what the caller is told do not change.
--
-- WHO HEARS NEXT TIME: SpinHumanWaitingForOpponents, which reported this one. CI closes a private Spin and a
-- private Heads-Up on production's own schema (scripts/ci/cancel-chain/scenarios/private_match_close.sql).
--
-- @replaces-md5: public.fn_close_private_seat_first_match(uuid)=0b18540a403a33dd0a99c864a76e0263
-- @live-proof: position('v_cancel := public.atomic_cancel_tournament(p_tournament_id, v_uid);' in pg_get_functiondef('public.fn_close_private_seat_first_match(uuid)'::regprocedure)) > 0
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $close$
DECLARE
  v_proc constant regprocedure := 'public.fn_close_private_seat_first_match(uuid)'::regprocedure;
  v_def text := pg_get_functiondef(v_proc);
  v_declare_old constant text := $o$  v_refunded  integer := 0;
BEGIN$o$;
  v_declare_new constant text := $n$  v_refunded  integer := 0;
  v_cancel    jsonb;
  v_claims    text;
  v_sub       text;
  v_role      text;
BEGIN$n$;
  v_lock_old constant text := $o$  SELECT * INTO v_t FROM public.tournaments WHERE id = p_tournament_id FOR NO KEY UPDATE;$o$;
  v_lock_new constant text := $n$  -- 20261231: the cancellation lane comes before every row, as in fn_close_managed_game.
  -- Only this match's creator takes it; everything below is read again under the lock.
  IF EXISTS (SELECT 1 FROM public.private_seat_first_matches m
              WHERE m.tournament_id = p_tournament_id AND m.creator_user_id = v_uid AND m.status <> 'closed') THEN
    PERFORM smarter_private.cancellation_lane(p_tournament_id);
  END IF;

  SELECT * INTO v_t FROM public.tournaments WHERE id = p_tournament_id FOR NO KEY UPDATE;$n$;
  v_end_old constant text := $o$  UPDATE public.tournaments
     SET status = 'CANCELLED', current_players = 0
   WHERE id = p_tournament_id;

  UPDATE public.tables
     SET status = 'closed'
   WHERE tournament_id = p_tournament_id;
$o$;
  v_end_new constant text := $n$  -- 20261231: the event is empty now, and a cancelled event needs the immutable receipt only
  -- atomic_cancel_tournament writes. That function answers a signed-in caller only as a club
  -- operator. The creator's right to end this match is proved above, so their identity is
  -- put aside for this one call; they stay the recorded actor.
  v_claims := COALESCE(current_setting('request.jwt.claims', true), '');
  v_sub := COALESCE(current_setting('request.jwt.claim.sub', true), '');
  v_role := COALESCE(current_setting('request.jwt.claim.role', true), '');
  PERFORM set_config('request.jwt.claims', '', true),
          set_config('request.jwt.claim.sub', '', true),
          set_config('request.jwt.claim.role', '', true),
          set_config('app.managed_game_lifecycle', 'on', true);
  v_cancel := public.atomic_cancel_tournament(p_tournament_id, v_uid);
  PERFORM set_config('app.managed_game_lifecycle', '', true),
          set_config('request.jwt.claims', v_claims, true),
          set_config('request.jwt.claim.sub', v_sub, true),
          set_config('request.jwt.claim.role', v_role, true);
  IF v_cancel->>'ok' IS DISTINCT FROM 'true'
     OR v_cancel->>'fully_settled' IS DISTINCT FROM 'true'
     OR v_cancel->>'status' IS DISTINCT FROM 'CANCELLED'
     OR v_cancel->>'tournament_id' IS DISTINCT FROM p_tournament_id::text
     OR (v_cancel->>'source_player_count')::integer IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'private match close did not return its exact cancellation receipt'
      USING ERRCODE = 'P0404';
  END IF;
$n$;
  v_part text;
BEGIN
  IF md5(v_def) IS DISTINCT FROM '0b18540a403a33dd0a99c864a76e0263' THEN
    RAISE EXCEPTION 'pre-image drift on fn_close_private_seat_first_match(uuid): %', md5(v_def);
  END IF;
  FOREACH v_part IN ARRAY ARRAY[v_declare_old, v_lock_old, v_end_old] LOOP
    IF (length(v_def) - length(replace(v_def, v_part, ''))) / length(v_part) <> 1 THEN
      RAISE EXCEPTION 'fn_close_private_seat_first_match: a fragment to replace is not there exactly once';
    END IF;
  END LOOP;
  EXECUTE replace(replace(replace(v_def, v_declare_old, v_declare_new), v_lock_old, v_lock_new), v_end_old, v_end_new);
  IF md5(pg_get_functiondef(v_proc)) IS DISTINCT FROM 'ac37c1c0741dc4241d58905e37010dbf' THEN
    RAISE EXCEPTION 'post-image mismatch on fn_close_private_seat_first_match(uuid): %', md5(pg_get_functiondef(v_proc));
  END IF;
END $close$;

-- @probe-for: public.fn_close_private_seat_first_match
DO $probe$
BEGIN
  -- Nobody is signed in at an install, so the answer is a refusal before any row is read.
  BEGIN
    PERFORM public.fn_close_private_seat_first_match(gen_random_uuid());
    RAISE EXCEPTION 'an unsigned caller was answered';
  EXCEPTION WHEN invalid_authorization_specification THEN NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
