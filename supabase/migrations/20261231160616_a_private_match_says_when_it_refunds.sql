-- 20261231160616_a_private_match_says_when_it_refunds.sql
--
-- A player waiting in a Private Spin or Private Heads-Up can read when the server gives the buy-in back.
--
-- WHY: the waiting screen had no refund time to show. The one time the client was given,
-- fn_private_game_hold_state.hold_expires_at, is "now plus 15 minutes" on every read for a player-created
-- private match, so it never arrives and is no refund. The real timeout lives in spin_fill_policy and
-- daily_window_policy, which a player cannot read, and copying 160 minutes into the client would keep
-- promising it after an operator changed the row.
--
-- WHAT: one new read-only function. It changes no row and replaces no function. It answers from the same
-- rows and the same tests as the two sweeps that refund an unfilled private match:
--   * fn_spin_expire_unfilled: a Spin whose longest-seated player has waited unfilled_timeout_minutes. The
--     engine asks every 10 minutes, so the refund follows the time within about that long.
--   * fn_daily_window_close_seat_first_lobbies: every unfilled Spin and Heads-Up from spin_sng_stop
--     (3:00 AM Chicago). The engine asks every minute.
-- A Heads-Up has no waiting timeout, so its answer is the nightly close and never 160 minutes. A full,
-- drawn or started match answers no time at all, because neither sweep would refund it.
-- Only the creator and the friends admitted to that match are answered.
--
-- It also tells the ending apart: closed by the creator, or cancelled and refunded by a sweep.
--
-- @live-proof: has_function_privilege('authenticated','public.fn_private_match_refund_promise(uuid)','EXECUTE') AND NOT has_function_privilege('anon','public.fn_private_match_refund_promise(uuid)','EXECUTE')
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION public.fn_private_match_refund_promise(p_tournament_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid        uuid := auth.uid();
  v_now        timestamptz := clock_timestamp();
  v_match      public.private_seat_first_matches%ROWTYPE;
  v_t          public.tournaments%ROWTYPE;
  v_window     smarter_private.daily_window_policy%ROWTYPE;
  v_max        integer;
  v_seated     integer := 0;
  v_first      timestamptz;
  v_minutes    integer;
  v_drawn      boolean := false;
  v_state      text;
  v_local      timestamp;
  v_timeout_at timestamptz;
  v_nightly_at timestamptz;
  v_due        timestamptz;
  v_basis      text;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'fn_private_match_refund_promise requires an authenticated caller'
      USING ERRCODE = '28000';
  END IF;

  SELECT * INTO v_match FROM public.private_seat_first_matches WHERE tournament_id = p_tournament_id;
  -- One answer for "no such match" and "not yours", so a stranger learns nothing.
  IF NOT FOUND OR (v_match.creator_user_id IS DISTINCT FROM v_uid AND NOT EXISTS (
       SELECT 1 FROM public.private_game_admissions a
        WHERE a.tournament_id = p_tournament_id AND a.user_id = v_uid)) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_in_this_match');
  END IF;
  SELECT * INTO v_t FROM public.tournaments WHERE id = p_tournament_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_in_this_match');
  END IF;

  v_max := COALESCE(v_t.max_players, CASE WHEN v_match.format = 'spin' THEN 3 ELSE 2 END);
  SELECT count(*)::integer, min(s.joined_at) INTO v_seated, v_first
    FROM public.table_seats s
    JOIN public.tables tb ON tb.id = s.table_id
   WHERE tb.tournament_id = p_tournament_id AND s.left_at IS NULL;
  v_drawn := COALESCE(v_t.spin_multiplier, 0) > 0
    OR EXISTS (SELECT 1 FROM public.spin_reserve_ledger l
                WHERE l.tournament_id = p_tournament_id AND l.kind = 'jackpot_draw')
    OR EXISTS (SELECT 1 FROM public.spin_draw_receipts r WHERE r.tournament_id = p_tournament_id);

  v_state := CASE
    WHEN v_match.status = 'closed' THEN 'closed_by_creator'
    WHEN upper(COALESCE(v_t.status::text, '')) = 'CANCELLED' THEN 'refunded'
    WHEN upper(COALESCE(v_t.status::text, '')) NOT IN ('ANNOUNCED', 'REGISTERING')
      OR v_t.started_at IS NOT NULL THEN 'started'
    WHEN v_drawn OR v_seated >= v_max THEN 'starting'
    ELSE 'waiting'
  END;

  IF v_state = 'waiting' AND v_seated > 0 THEN
    -- The sweep's own reading of the policy: no row is 30 minutes, 0 is switched off.
    v_minutes := COALESCE((SELECT unfilled_timeout_minutes FROM public.spin_fill_policy LIMIT 1), 30);
    IF v_t.variant = 'spin' AND v_minutes > 0 THEN
      v_timeout_at := v_first + make_interval(mins => v_minutes);
    END IF;

    IF public.fn_daily_window_seat_first_kind(v_t.tournament_type::text, v_t.max_players) THEN
      SELECT * INTO v_window FROM smarter_private.daily_window_policy WHERE singleton;
      IF FOUND THEN
        v_local := v_now AT TIME ZONE v_window.time_zone;
        v_nightly_at := ((v_local::date + CASE WHEN v_local::time >= v_window.window_end THEN 1 ELSE 0 END)
                         + v_window.spin_sng_stop) AT TIME ZONE v_window.time_zone;
      END IF;
    END IF;

    v_due := LEAST(v_timeout_at, v_nightly_at);
    v_basis := CASE WHEN v_due IS NULL THEN NULL
                    WHEN v_due = v_timeout_at THEN 'unfilled_timeout'
                    ELSE 'nightly_close' END;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'tournament_id', p_tournament_id,
    'format', v_match.format,
    'is_creator', v_match.creator_user_id = v_uid,
    'state', v_state,
    'seated', v_seated,
    'seats', v_max,
    'refund_due_at', v_due,
    'refund_basis', v_basis,
    'refund_checked_every_seconds', CASE v_basis WHEN 'unfilled_timeout' THEN 600 WHEN 'nightly_close' THEN 60 END,
    'platform_frozen', public.fn_platform_frozen() IS DISTINCT FROM false,
    'server_now', v_now);
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_private_match_refund_promise(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_private_match_refund_promise(uuid) TO authenticated, service_role;

-- @probe-for: public.fn_private_match_refund_promise
DO $probe$
BEGIN
  -- Nobody is signed in at an install, so the answer is a refusal before any row is read.
  BEGIN
    PERFORM public.fn_private_match_refund_promise(gen_random_uuid());
    RAISE EXCEPTION 'an unsigned caller was answered';
  EXCEPTION WHEN invalid_authorization_specification THEN NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
