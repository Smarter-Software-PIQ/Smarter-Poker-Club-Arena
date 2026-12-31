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
-- WHAT CHANGES: atomic_cancel_tournament now refunds the players and ends the event, exactly as the
-- unfilled-Spin sweep (fn_spin_expire_unfilled) already does for the same match after 160 minutes. The refund
-- cannot stay a separate step before it: both would release the seats at the same transaction time, and the
-- receipt refuses seats it did not release itself (found by the scenario named below).
--   * The event's cancellation lane is taken first, before any row, which is the order every other
--     cancellation uses. Only the creator of that match reaches it.
--   * atomic_cancel_tournament cancels an event with players only for the engine. The creator's right to end
--     this one match is proved here, so that one call runs as the engine and the caller's identity is put
--     back after it. The creator is the recorded actor.
--   * The freeze guard lets the engine through, so this function asks fn_platform_frozen itself: a close
--     during a maintenance break moves nothing, as before.
--   * A Spin whose three entries are already booked is about to deal. It was refused before (as an error)
--     and is refused now, as game_already_started.
--   * A receipt that is not exact and settled refuses the whole close.
-- Who may close a match and what comes back to each player do not change. The wallet line now reads
-- "Tournament cancellation refund", as for every other cancelled event.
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
  v_declare_old constant text := $o$  v_table_id  uuid;
  v_player    record;
  v_unreg     jsonb;
  v_refunded  integer := 0;
BEGIN$o$;
  v_declare_new constant text := $n$  v_cancel    jsonb;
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
  v_refund_old constant text := $o$  v_table_id := public.fn_tournament_primary_table(p_tournament_id);

  -- Refund every currently registered/seated entrant through the authoritative refund door.
  FOR v_player IN
    SELECT tp.user_id
      FROM public.tournament_players tp
     WHERE tp.tournament_id = p_tournament_id
       AND tp.status::text IN ('registered', 'playing')
     ORDER BY tp.id ASC
  LOOP
    v_unreg := public.fn_ca_unregister_tournament_player_exact(
      p_tournament_id,
      v_player.user_id,
      v_table_id,
      'Private game closed by creator'
    );
    IF COALESCE((v_unreg->>'ok')::boolean, false) IS NOT TRUE
       AND COALESCE((v_unreg->>'success')::boolean, false) IS NOT TRUE THEN
      RAISE EXCEPTION 'private match close refund failed for %: %', v_player.user_id, v_unreg;
    END IF;
    v_refunded := v_refunded + 1;
  END LOOP;
$o$;
  v_refund_new constant text := $n$  -- 20261231: the cancellation below runs as the engine, which the freeze guard lets through,
  -- so a maintenance break is refused here.
  IF public.fn_platform_frozen() IS DISTINCT FROM false THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'platform_frozen');
  END IF;
  -- A Spin with its entries booked is full and about to deal.
  IF EXISTS (SELECT 1 FROM public.spin_reserve_ledger r
              WHERE r.tournament_id = p_tournament_id AND r.kind IN ('contribution', 'jackpot_draw')) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'game_already_started');
  END IF;
$n$;
  v_end_old constant text := $o$  UPDATE public.tournaments
     SET status = 'CANCELLED', current_players = 0
   WHERE id = p_tournament_id;

  UPDATE public.tables
     SET status = 'closed'
   WHERE tournament_id = p_tournament_id;
$o$;
  v_end_new constant text := $n$  -- 20261231: atomic_cancel_tournament refunds every entry and writes the immutable receipt a
  -- cancelled event needs. It cancels an event with players only for the engine. The creator's
  -- right to end this match is proved above, so this one call runs as the engine, as the
  -- unfilled-Spin sweep does for the same match; the creator is the recorded actor.
  v_claims := COALESCE(current_setting('request.jwt.claims', true), '');
  v_sub := COALESCE(current_setting('request.jwt.claim.sub', true), '');
  v_role := COALESCE(current_setting('request.jwt.claim.role', true), '');
  PERFORM set_config('request.jwt.claim.sub', '', true),
          set_config('request.jwt.claim.role', 'service_role', true),
          set_config('request.jwt.claims', '{"role":"service_role"}', true);
  v_cancel := public.atomic_cancel_tournament(p_tournament_id, v_uid);
  PERFORM set_config('request.jwt.claims', v_claims, true),
          set_config('request.jwt.claim.sub', v_sub, true),
          set_config('request.jwt.claim.role', v_role, true);
  IF v_cancel->>'ok' IS DISTINCT FROM 'true'
     OR v_cancel->>'fully_settled' IS DISTINCT FROM 'true'
     OR v_cancel->>'status' IS DISTINCT FROM 'CANCELLED'
     OR v_cancel->>'tournament_id' IS DISTINCT FROM p_tournament_id::text
     OR v_cancel->>'actor_id' IS DISTINCT FROM v_uid::text THEN
    RAISE EXCEPTION 'private match close did not return its exact cancellation receipt'
      USING ERRCODE = 'P0404';
  END IF;
$n$;
  v_count_old constant text := $o$    'refunded_count', v_refunded,$o$;
  v_count_new constant text := $n$    'refunded_count', (v_cancel->>'source_player_count')::integer,$n$;
  v_part text;
BEGIN
  IF md5(v_def) IS DISTINCT FROM '0b18540a403a33dd0a99c864a76e0263' THEN
    RAISE EXCEPTION 'pre-image drift on fn_close_private_seat_first_match(uuid): %', md5(v_def);
  END IF;
  FOREACH v_part IN ARRAY ARRAY[v_declare_old, v_lock_old, v_refund_old, v_end_old, v_count_old] LOOP
    IF (length(v_def) - length(replace(v_def, v_part, ''))) / length(v_part) <> 1 THEN
      RAISE EXCEPTION 'fn_close_private_seat_first_match: a fragment to replace is not there exactly once';
    END IF;
  END LOOP;
  v_def := replace(replace(v_def, v_declare_old, v_declare_new), v_lock_old, v_lock_new);
  v_def := replace(replace(v_def, v_refund_old, v_refund_new), v_end_old, v_end_new);
  EXECUTE replace(v_def, v_count_old, v_count_new);
  IF md5(pg_get_functiondef(v_proc)) IS DISTINCT FROM 'c405d18d93336e8e7d029c96695f27ec' THEN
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
