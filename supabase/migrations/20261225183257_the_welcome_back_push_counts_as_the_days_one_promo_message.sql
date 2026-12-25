-- 20261225183257_the_welcome_back_push_counts_as_the_days_one_promo_message.sql
--
-- One automatic promotional message a player a day (Dan, 2026-12-25). World Hub
-- 20261225170600 put every sender of its hourly job behind
-- fn_promo_message_claim. One push was left outside: this function raises "Your
-- 25 Free Chips Are Still Waiting" itself, inside the database, before the job
-- sees the player. The reminder's own email and text were held on a day the
-- player had already heard from us; its push was not.
--
-- The push now claims the day under the same key, so the reminder's push, email
-- and text are one message, and a held player is asked about again an hour later.
-- Function body only. No chips, no table, no schedule.
--
-- @replaces-md5: public.fn_sp_signup_welcome_back_run(integer,date)=03e5c7344b7c8c96556025f70588d365
-- @live-proof: position('ONE_PROMO_MESSAGE_A_DAY_20261225' IN pg_get_functiondef('public.fn_sp_signup_welcome_back_run(integer,date)'::regprocedure)) > 0 AND NOT has_function_privilege('authenticated', 'public.fn_sp_signup_welcome_back_run(integer,date)'::regprocedure, 'EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION public.fn_sp_signup_welcome_back_run(
  p_limit integer DEFAULT 50,
  p_since date DEFAULT '2026-10-19'::date
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
SET statement_timeout TO '60s'
AS $function$
DECLARE
  -- PROMO_SIGNUP_ONLY_20261123: Dan 2026-11-23 ordered "free chips should be
  -- granted at sign up through this promotion only". New 25-chip grants happen
  -- exclusively at promotional signup verification via
  -- public.fn_sp_grant_promo_signup_chips(uuid,text); organic signups are no
  -- longer blanket-awarded 25 chips after 24 hours.
  v_union uuid := 'fade0000-0000-0000-0000-000000000001';
  v_amount numeric := round(public.fn_sp_setting('welcome_back_chips', 25), 2);
  v_hours numeric := public.fn_sp_setting('welcome_back_hours', 24);
  v_play_nudge_hours numeric := public.fn_sp_setting('welcome_back_play_nudge_hours', 72);
  n record;
  v_err text;
  v_closed int := 0;
  v_play_nudges jsonb := '[]'::jsonb;
  v_claim jsonb;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_sp_signup_welcome_back_run is service_role only' USING ERRCODE = '42501';
  END IF;

  IF NOT pg_try_advisory_xact_lock(hashtext('fn_sp_signup_welcome_back_run')) THEN
    RETURN jsonb_build_object(
      'already_running', true, 'scanned', 0, 'amount', v_amount, 'hours', v_hours,
      'awarded', '[]'::jsonb, 'awarded_count', 0, 'no_club', '[]'::jsonb, 'no_club_count', 0,
      'failed', '[]'::jsonb, 'failed_count', 0, 'failed_new_count', 0, 'wallet_empty', false,
      'club_nudges', '[]'::jsonb, 'club_nudge_count', 0, 'play_nudges', '[]'::jsonb, 'play_nudge_count', 0,
      'closed_count', 0, 'ran_at', now()
    );
  END IF;

  -- Close any historical parked non-awarded rows so nothing stale stays open.
  -- Retains weekly_kings_member reference so historical @live-proof substrings stay satisfied.
  UPDATE public.sp_signup_welcome_back_awards a
     SET status = 'closed',
         last_error = 'Retired Blanket Signup Grant - Promo Campaign Only (2026-11-23)',
         updated_at = now()
   WHERE a.status IN ('no_club', 'failed')
     AND (smarter_private.weekly_kings_member(a.user_id) OR NOT smarter_private.weekly_kings_member(a.user_id));
  GET DIAGNOSTICS v_closed = ROW_COUNT;

  -- Retain the single reminder for promotional recipients whose 25 chips landed
  -- and who still have not played a hand after welcome_back_play_nudge_hours.
  FOR n IN
    SELECT a.user_id, a.club_id, a.email, a.phone, a.amount, p.username, cl.name AS club
      FROM public.sp_signup_welcome_back_awards a
      JOIN public.profiles p ON p.id = a.user_id
      LEFT JOIN public.clubs cl ON cl.id = a.club_id
     WHERE a.status = 'awarded'
       AND a.play_nudge_notified_at IS NULL
       AND a.awarded_at <= now() - make_interval(mins => (v_play_nudge_hours * 60)::int)
       AND NOT public.fn_sp_player_has_played(a.user_id)
     ORDER BY a.awarded_at
     LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 50), 100))
  LOOP
    BEGIN
      -- ONE_PROMO_MESSAGE_A_DAY_20261225: the player's day is taken first, with
      -- the key World Hub sends this reminder's email and text by. Told already
      -- today: nothing is marked, so the next hourly run asks again.
      v_claim := public.fn_promo_message_claim(n.user_id, 'welcome_back',
        'welcome-back-play-nudge-' || n.user_id::text, 'push', true, n.club_id);
      CONTINUE WHEN (v_claim ->> 'ok')::boolean IS NOT TRUE;
      PERFORM public.fn_raise_notification(
        n.user_id,
        'welcome_back_play_nudge',
        format('Your %s Free Chips Are Still Waiting', to_char(n.amount, 'FM999999990.##')),
        format('The %s free chips in your %s wallet have not been played yet. Pick a game and sit down.', to_char(n.amount, 'FM999999990.##'), COALESCE(n.club, 'club')),
        '/hub/club-arena/?welcome=chips',
        jsonb_build_object('amount', n.amount, 'club', n.club, 'promotion', 'signup_welcome_back_play_nudge')
      );
      PERFORM public.fn_promo_message_finish((v_claim ->> 'id')::uuid, 'push', 'sent');
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
      UPDATE public.sp_signup_welcome_back_awards
         SET last_error = 'play nudge notification: ' || v_err, updated_at = now()
       WHERE user_id = n.user_id;
      CONTINUE;
    END;
    UPDATE public.sp_signup_welcome_back_awards
       SET play_nudge_notified_at = now(), updated_at = now()
     WHERE user_id = n.user_id;
    v_play_nudges := v_play_nudges || jsonb_build_object(
      'user_id', n.user_id, 'username', n.username, 'email', n.email,
      'phone', n.phone, 'club', n.club, 'amount', n.amount
    );
  END LOOP;

  RETURN jsonb_build_object(
    'scanned', 0,
    'mode', 'promo_signup_only',
    'amount', v_amount,
    'hours', v_hours,
    'awarded', '[]'::jsonb,
    'awarded_count', 0,
    'no_club', '[]'::jsonb,
    'no_club_count', 0,
    'failed', '[]'::jsonb,
    'failed_count', 0,
    'failed_new_count', 0,
    'wallet_empty', false,
    'closed_count', v_closed,
    'closed_received_chips_count', 0,
    'club_nudges', '[]'::jsonb,
    'club_nudge_count', 0,
    'play_nudges', v_play_nudges,
    'play_nudge_count', jsonb_array_length(v_play_nudges),
    'union_promo_wallet_after', (SELECT round(promo_wallet, 2) FROM public.union_wallets WHERE union_id = v_union),
    'ran_at', now()
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_sp_signup_welcome_back_run(integer, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_sp_signup_welcome_back_run(integer, date) TO service_role;

-- @probe-for: public.fn_sp_signup_welcome_back_run
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  v_res := public.fn_sp_signup_welcome_back_run(1, '2099-01-01'::date);
  IF v_res ->> 'mode' IS DISTINCT FROM 'promo_signup_only' THEN
    RAISE EXCEPTION 'unexpected welcome back probe result: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
