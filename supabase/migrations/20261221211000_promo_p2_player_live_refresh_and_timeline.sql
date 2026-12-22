-- 20261221211000_promo_p2_player_live_refresh_and_timeline.sql
--
-- Phase 2 Track C: Player UX - Rate-Limited Live Promo Play-Through Refresh
-- and Player Cash-Out Status Timeline & Live Eligibility Snapshot.
--
-- Ordinary migration ONLY:
--   - Zero ALTER TABLE on existing live tables.
--   - Zero cross-table REFERENCES FKs onto existing live tables.
--   - Zero new tables; reads existing ca_promo_fee_state_cache,
--     ca_promo_play_through_grants, cashout_requests, clubs, unions,
--     and club_members.
--   - Every SECURITY DEFINER function pins SET search_path TO 'public', 'pg_temp',
--     checks auth.uid(), public.fn_caller_session_is_live(), and active
--     club_members membership, revokes PUBLIC/anon, and grants authenticated.
--
-- @live-proof: (to_regprocedure('public.fn_ca_my_promo_play_through_refresh(uuid)') IS NOT NULL AND to_regprocedure('public.fn_ca_my_cashout_timeline(uuid,integer)') IS NOT NULL)
BEGIN;

SET LOCAL lock_timeout = '2s';

-- ---------------------------------------------------------------------------
-- A. Rate-limited live play-through refresh RPC for the signed-in player.
--    Refreshes public.ca_promo_fee_state_cache at most once every 30 seconds
--    per (club_id, user_id), safely absorbing transient lock contention, and
--    returns expiring_soon_48h alongside the authoritative promo summary.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_ca_my_promo_play_through_refresh(p_club_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_me uuid := auth.uid();
  v_now timestamptz;
  v_computed_at timestamptz;
  v_did_refresh boolean := false;
  v_exp_count integer := 0;
  v_exp_amount numeric := 0;
  v_exp_earliest timestamptz := NULL;
  v_hours_remaining numeric := NULL;
  v_expiring_48h jsonb;
BEGIN
  IF v_me IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Not Authenticated');
  END IF;

  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;

  IF p_club_id IS NULL OR NOT EXISTS (
       SELECT 1
         FROM public.club_members m
        WHERE m.club_id = p_club_id
          AND m.user_id = v_me
          AND COALESCE(m.status, 'active') IN ('active', 'approved')
     ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Not A Member Of This Club');
  END IF;

  -- Only explicit player UI doors set this per-request header; passive or
  -- stale clients must never trigger live promo fee scans.
  IF COALESCE(NULLIF(current_setting('request.headers', true), '')::jsonb
              ->> 'x-ca-promo-request', '') <> 'explicit' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Refresh Club Arena To Check Promo Progress');
  END IF;

  SELECT k.computed_at
    INTO v_computed_at
    FROM public.ca_promo_fee_state_cache k
   WHERE k.club_id = p_club_id
     AND k.user_id = v_me;

  v_now := clock_timestamp();

  IF (v_computed_at IS NULL OR v_computed_at < v_now - interval '30 seconds')
     AND NOT COALESCE(public.fn_platform_frozen(), false) THEN
    BEGIN
      v_did_refresh := COALESCE(public.fn_ca_promo_fee_state_refresh(p_club_id, v_me), false);
    EXCEPTION WHEN OTHERS THEN
      v_did_refresh := false;
    END;

    SELECT k.computed_at
      INTO v_computed_at
      FROM public.ca_promo_fee_state_cache k
     WHERE k.club_id = p_club_id
       AND k.user_id = v_me;
  END IF;

  v_now := clock_timestamp();

  SELECT
    count(*)::integer,
    COALESCE(round(sum(g.remaining), 2), 0),
    min(g.expires_at)
    INTO v_exp_count, v_exp_amount, v_exp_earliest
    FROM public.ca_promo_play_through_grants g
   WHERE g.club_id = p_club_id
     AND g.user_id = v_me
     AND g.closed_at IS NULL
     AND g.remaining > 0
     AND g.expires_at IS NOT NULL
     AND g.expires_at > v_now
     AND g.expires_at <= v_now + interval '48 hours';

  IF v_exp_earliest IS NOT NULL THEN
    v_hours_remaining := round(
      GREATEST(0, EXTRACT(EPOCH FROM (v_exp_earliest - v_now)) / 3600.0)::numeric,
      1
    );
  END IF;

  v_expiring_48h := jsonb_build_object(
    'has_expiring', (v_exp_count > 0 AND v_exp_amount > 0),
    'amount', v_exp_amount,
    'earliest_expires_at', v_exp_earliest,
    'hours_remaining', v_hours_remaining,
    'grant_count', v_exp_count
  );

  RETURN jsonb_build_object(
    'success', true,
    'refreshed_live', v_did_refresh,
    'computed_at', v_computed_at,
    'expiring_soon_48h', v_expiring_48h
  ) || public.fn_ca_promo_play_through_summary(p_club_id, v_me);
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_my_promo_play_through_refresh(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_my_promo_play_through_refresh(uuid) TO authenticated;

-- @probe-for: public.fn_ca_my_promo_play_through_refresh
DO $probe$
BEGIN
  PERFORM public.fn_ca_my_promo_play_through_refresh(gen_random_uuid());
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- ---------------------------------------------------------------------------
-- B. Player cash-out status timeline & live eligibility snapshot RPC.
--    Reads effective minimum cashout, cooldown hours, optional per-request
--    and daily caps directly from clubs.settings / unions.settings JSONB
--    (zero migration-order dependency on other tracks), trailing 24h usage,
--    active pending count, cooldown next-eligible timestamp, and recent
--    cashout_requests rows scoped strictly to (p_club_id, auth.uid()).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_ca_my_cashout_timeline(
  p_club_id uuid,
  p_limit integer DEFAULT 10
)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_me uuid := auth.uid();
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 10), 1), 25);
  v_now timestamptz := clock_timestamp();
  v_min_cashout numeric := 50.00;
  v_cooldown_hours integer := 0;
  v_club_settings jsonb;
  v_union_id uuid;
  v_union_settings jsonb;
  v_max_per_request numeric := NULL;
  v_max_daily numeric := NULL;
  v_raw text;
  v_val numeric;
  v_used_24h numeric := 0;
  v_pending_count integer := 0;
  v_last_approved_at timestamptz := NULL;
  v_cooldown_next_eligible_at timestamptz := NULL;
  v_items jsonb := '[]'::jsonb;
BEGIN
  IF v_me IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Not Authenticated');
  END IF;

  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;

  IF p_club_id IS NULL OR NOT EXISTS (
       SELECT 1
         FROM public.club_members m
        WHERE m.club_id = p_club_id
          AND m.user_id = v_me
          AND COALESCE(m.status, 'active') IN ('active', 'approved')
     ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Not A Member Of This Club');
  END IF;

  v_min_cashout := public.fn_club_effective_min_cashout(p_club_id);
  v_cooldown_hours := public.fn_club_effective_cashout_cooldown_hours(p_club_id);

  SELECT c.settings, c.union_id
    INTO v_club_settings, v_union_id
    FROM public.clubs c
   WHERE c.id = p_club_id;

  IF v_union_id IS NULL THEN
    SELECT uc.union_id
      INTO v_union_id
      FROM public.union_clubs uc
     WHERE uc.club_id = p_club_id
     ORDER BY uc.joined_at ASC
     LIMIT 1;
  END IF;

  IF v_union_id IS NOT NULL THEN
    SELECT u.settings
      INTO v_union_settings
      FROM public.unions u
     WHERE u.id = v_union_id;
  END IF;

  -- Safely read optional max_cashout_per_request (club override > union default).
  IF v_union_settings IS NOT NULL
     AND v_union_settings ? 'max_cashout_per_request'
     AND jsonb_typeof(v_union_settings -> 'max_cashout_per_request') = 'number' THEN
    v_raw := v_union_settings ->> 'max_cashout_per_request';
    BEGIN
      v_val := v_raw::numeric;
      IF v_val IS NOT NULL
         AND v_val::text NOT IN ('NaN', 'Infinity', '-Infinity')
         AND v_val > 0
         AND v_val <= 1000000000 THEN
        v_max_per_request := round(v_val, 2);
      END IF;
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;
  END IF;

  IF v_club_settings IS NOT NULL
     AND v_club_settings ? 'max_cashout_per_request'
     AND jsonb_typeof(v_club_settings -> 'max_cashout_per_request') = 'number' THEN
    v_raw := v_club_settings ->> 'max_cashout_per_request';
    BEGIN
      v_val := v_raw::numeric;
      IF v_val IS NOT NULL
         AND v_val::text NOT IN ('NaN', 'Infinity', '-Infinity')
         AND v_val > 0
         AND v_val <= 1000000000 THEN
        v_max_per_request := round(v_val, 2);
      ELSIF v_val = 0 THEN
        v_max_per_request := NULL;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;
  END IF;

  -- Safely read optional max_daily_cashout (club override > union default).
  IF v_union_settings IS NOT NULL
     AND v_union_settings ? 'max_daily_cashout'
     AND jsonb_typeof(v_union_settings -> 'max_daily_cashout') = 'number' THEN
    v_raw := v_union_settings ->> 'max_daily_cashout';
    BEGIN
      v_val := v_raw::numeric;
      IF v_val IS NOT NULL
         AND v_val::text NOT IN ('NaN', 'Infinity', '-Infinity')
         AND v_val > 0
         AND v_val <= 1000000000 THEN
        v_max_daily := round(v_val, 2);
      END IF;
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;
  END IF;

  IF v_club_settings IS NOT NULL
     AND v_club_settings ? 'max_daily_cashout'
     AND jsonb_typeof(v_club_settings -> 'max_daily_cashout') = 'number' THEN
    v_raw := v_club_settings ->> 'max_daily_cashout';
    BEGIN
      v_val := v_raw::numeric;
      IF v_val IS NOT NULL
         AND v_val::text NOT IN ('NaN', 'Infinity', '-Infinity')
         AND v_val > 0
         AND v_val <= 1000000000 THEN
        v_max_daily := round(v_val, 2);
      ELSIF v_val = 0 THEN
        v_max_daily := NULL;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;
  END IF;

  -- Trailing 24h approved + pending cashout total for this player in this club.
  SELECT COALESCE(round(sum(cr.amount), 2), 0)
    INTO v_used_24h
    FROM public.cashout_requests cr
   WHERE cr.club_id = p_club_id
     AND cr.player_id = v_me
     AND cr.status IN ('approved', 'pending', 'completed')
     AND COALESCE(cr.completed_at, cr.created_at) >= v_now - interval '24 hours';

  -- Active pending request count.
  SELECT count(*)::integer
    INTO v_pending_count
    FROM public.cashout_requests cr
   WHERE cr.club_id = p_club_id
     AND cr.player_id = v_me
     AND cr.status = 'pending';

  -- Active cooldown calculation matching fn_cashier_cashout_transition exactly.
  IF v_cooldown_hours > 0 THEN
    SELECT max(COALESCE(cr.completed_at, cr.updated_at, cr.created_at))
      INTO v_last_approved_at
      FROM public.cashout_requests cr
     WHERE cr.club_id = p_club_id
       AND cr.player_id = v_me
       AND cr.status = 'approved'
       AND COALESCE(cr.completed_at, cr.updated_at, cr.created_at) > v_now - make_interval(hours => v_cooldown_hours);

    IF v_last_approved_at IS NOT NULL THEN
      v_cooldown_next_eligible_at := v_last_approved_at + make_interval(hours => v_cooldown_hours);
    END IF;
  END IF;

  -- Recent player cashout requests in this club.
  SELECT COALESCE(jsonb_agg(item_obj ORDER BY created_at DESC, id DESC), '[]'::jsonb)
    INTO v_items
    FROM (
      SELECT
        cr.id,
        cr.created_at,
        jsonb_build_object(
          'id', cr.id,
          'amount', round(cr.amount, 2),
          'status', cr.status,
          'player_note', cr.player_note,
          'agent_note', cr.agent_note,
          'created_at', cr.created_at,
          'acknowledged_at', cr.acknowledged_at,
          'completed_at', cr.completed_at,
          'cancelled_at', cr.cancelled_at,
          'updated_at', cr.updated_at
        ) AS item_obj
        FROM public.cashout_requests cr
       WHERE cr.club_id = p_club_id
         AND cr.player_id = v_me
       ORDER BY cr.created_at DESC, cr.id DESC
       LIMIT v_limit
    ) sub;

  RETURN jsonb_build_object(
    'success', true,
    'club_id', p_club_id,
    'min_cashout', v_min_cashout,
    'cooldown_hours', v_cooldown_hours,
    'cooldown_next_eligible_at', v_cooldown_next_eligible_at,
    'last_approved_at', v_last_approved_at,
    'max_cashout_per_request', v_max_per_request,
    'max_daily_cashout', v_max_daily,
    'used_24h', v_used_24h,
    'pending_count', v_pending_count,
    'has_pending_request', (v_pending_count > 0),
    'items', v_items
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_my_cashout_timeline(uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_my_cashout_timeline(uuid, integer) TO authenticated;

-- @probe-for: public.fn_ca_my_cashout_timeline
DO $probe$
BEGIN
  PERFORM public.fn_ca_my_cashout_timeline(gen_random_uuid(), 5);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
