-- Staff approved cashouts from a card that called chips cashable while the cashout
-- rules refused them (25 promo-only players, 391.71 chips). The card now carries
-- the rules themselves: what he really deposited, what he was already paid, when
-- his cashouts open and what is left of the 10x limit.
-- The December 25 Terms describe the new unlock rules. The database takes them
-- before the app asks for them: this morning it was the other way round and
-- nobody could get in from 4:15 to 8:17.
-- A revision this function does not list still raises current_terms_revision_required,
-- which the site words as "Terms have changed" and PlayersLockedOutByTerms counts.
-- @replaces-md5: public.fn_cashier_player_cashout_verification(uuid,uuid)=a1fcc24595fe6ad0a5475a10c40f7170
-- @replaces-md5: public.fn_ca_accept_terms_revision(uuid,text)=4344d4b2bbec7c64f419faa8b37afeda
-- @live-proof: position('WHAT_A_CASHOUT_MAY_PAY_20261224' in pg_get_functiondef('public.fn_cashier_player_cashout_verification(uuid,uuid)'::regprocedure)) > 0 AND position('2026-12-25-b78e4875a8dde5a0' in pg_get_functiondef('public.fn_ca_accept_terms_revision(uuid,text)'::regprocedure)) > 0
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION public.fn_cashier_player_cashout_verification(p_club_id uuid, p_player_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_summary jsonb;
  v_pending_rakeback numeric := 0;
  v_min_cashout numeric;
  v_cooldown_hours integer;
  v_is_promo_only boolean := false;
  v_lifetime_rake numeric := 0;
  v_promo_granted numeric := 0;
  v_cluster jsonb;
  v_deposits numeric := 0;
  v_paid_total numeric := 0;
  v_paid_count integer := 0;
  v_used numeric := 0;
  v_opens_at timestamptz;
  v_multiplier numeric;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_signed_in');
  END IF;
  IF p_club_id IS NULL OR p_player_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'incomplete');
  END IF;
  IF NOT (
    public.fn_ca_is_club_staff(p_club_id, v_uid)
    OR (
      COALESCE(public.fn_club_bank_role(p_club_id, v_uid), '') IN ('owner', 'co_owner', 'admin', 'super_agent', 'agent', 'sub_agent')
      AND public.fn_club_cashier_can_transact(p_club_id, v_uid, p_player_id) IS TRUE
    )
  ) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_authorized');
  END IF;

  v_summary := COALESCE(public.fn_ca_promo_play_through_summary(p_club_id, p_player_id), '{}'::jsonb);

  SELECT round(COALESCE(sum(rp.rakeback_amount), 0), 2)
    INTO v_pending_rakeback
    FROM public.rakeback_periods rp
   WHERE rp.club_id = p_club_id
     AND rp.user_id = p_player_id
     AND rp.status = 'pending';

  v_min_cashout := public.fn_club_effective_min_cashout(p_club_id);
  v_cooldown_hours := public.fn_club_effective_cashout_cooldown_hours(p_club_id);
  v_is_promo_only := public.fn_ca_is_promo_only_player(p_club_id, p_player_id);

  SELECT COALESCE(round(sum(u.rake_cents)::numeric / 100.0, 2), 0)
    INTO v_lifetime_rake
    FROM public.ca_club_rake_daily_user u
   WHERE u.club_id = p_club_id AND u.user_id = p_player_id;

  SELECT COALESCE(round(sum(g.amount), 2), 0)
    INTO v_promo_granted
    FROM public.ca_promo_play_through_grants g
   WHERE g.club_id = p_club_id AND g.user_id = p_player_id;

  -- WHAT_A_CASHOUT_MAY_PAY_20261224: the same rules the cashout itself is held to.
  v_deposits := public.fn_ca_net_deposits(p_club_id, p_player_id);
  SELECT COALESCE(sum(cr.amount) FILTER (WHERE cr.status IN ('approved', 'completed')), 0),
         count(*) FILTER (WHERE cr.status IN ('approved', 'completed')),
         COALESCE(sum(cr.amount) FILTER (WHERE cr.status IN ('approved', 'completed', 'pending')), 0)
    INTO v_paid_total, v_paid_count, v_used
    FROM public.cashout_requests cr
   WHERE cr.club_id = p_club_id AND cr.player_id = p_player_id;
  SELECT CASE WHEN v_promo_granted > 0 THEN pr.created_at + make_interval(days => COALESCE(s.promo_only_min_account_age_days, 14)) END,
         COALESCE(s.promo_only_max_cashout_multiplier, 10)
    INTO v_opens_at, v_multiplier
    FROM public.profiles pr LEFT JOIN public.ca_promo_only_policy s ON s.id
   WHERE pr.id = p_player_id;

  v_cluster := CASE WHEN v_is_promo_only
    THEN public.fn_ca_promo_cluster_matches(p_player_id)
    ELSE jsonb_build_object('matched', false, 'match_count', 0, 'signals', '[]'::jsonb)
  END;

  RETURN jsonb_build_object(
    'ok', true,
    'contract', 'cashier_player_cashout_verification.v1',
    'club_id', p_club_id,
    'player_id', p_player_id,
    'wallet', COALESCE((v_summary ->> 'wallet')::numeric, 0),
    'cashable', COALESCE((v_summary ->> 'cashable')::numeric, 0),
    'locked', COALESCE((v_summary ->> 'locked')::numeric, 0),
    'profit_locked', COALESCE((v_summary ->> 'profit_locked')::numeric, 0),
    'percent', COALESCE((v_summary ->> 'percent')::numeric, 100),
    'fee_remaining', COALESCE((v_summary ->> 'fee_remaining')::numeric, 0),
    'open_grants', COALESCE((v_summary ->> 'open_grants')::integer, 0),
    'integrity_held', COALESCE((v_summary ->> 'integrity_held')::numeric, 0),
    'pending_rakeback', COALESCE(v_pending_rakeback, 0),
    'effective_min_cashout', v_min_cashout,
    'cashout_cooldown_hours', v_cooldown_hours,
    'is_promo_only', v_is_promo_only,
    'lifetime_rake', v_lifetime_rake,
    'promo_granted_total', v_promo_granted,
    'payout_schedule', CASE WHEN v_is_promo_only THEN '15th_of_month' ELSE 'standard' END,
    'net_deposits', round(v_deposits, 2),
    'cashouts_paid_total', round(v_paid_total, 2),
    'cashouts_paid_count', v_paid_count,
    'cashout_opens_at', v_opens_at,
    'promo_cap_remaining', CASE WHEN v_is_promo_only THEN GREATEST(round(v_promo_granted * v_multiplier - v_used, 2), 0) END,
    'cluster_matched', COALESCE((v_cluster ->> 'matched')::boolean, false),
    'cluster_signals', COALESCE(v_cluster -> 'signals', '[]'::jsonb)
  );
END;
$function$;

-- The accepted Terms, oldest first. A player can take any of the last three, but
-- never one older than what he already accepted.
CREATE OR REPLACE FUNCTION public.fn_ca_accept_terms_revision(p_user_id uuid, p_terms_revision text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  c_accepted CONSTANT text[] := ARRAY['2026-12-23-18f2aacce0a36ac0', '2026-12-24-8dec828dc0465029', '2026-12-25-b78e4875a8dde5a0'];
  accepted_at timestamptz;
  revision text;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'terms_acceptance_service_role_required' USING ERRCODE = '42501';
  END IF;
  IF p_user_id IS NULL OR p_terms_revision IS NULL OR array_position(c_accepted, p_terms_revision) IS NULL THEN
    RAISE EXCEPTION 'current_terms_revision_required' USING ERRCODE = '22023';
  END IF;
  SELECT p.club_arena_tos_accepted_at, p.club_arena_tos_revision
    INTO accepted_at, revision
    FROM public.profiles p
   WHERE p.id = p_user_id
     FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'terms_acceptance_profile_missing' USING ERRCODE = 'P0002';
  END IF;
  IF array_position(c_accepted, revision) > array_position(c_accepted, p_terms_revision) THEN
    RAISE EXCEPTION 'current_terms_revision_required' USING ERRCODE = '22023';
  END IF;
  IF revision IS DISTINCT FROM p_terms_revision OR accepted_at IS NULL OR NOT isfinite(accepted_at) THEN
    UPDATE public.profiles
       SET club_arena_tos_accepted_at = clock_timestamp(),
           club_arena_tos_revision = p_terms_revision
     WHERE id = p_user_id
     RETURNING club_arena_tos_accepted_at, club_arena_tos_revision INTO accepted_at, revision;
  END IF;
  RETURN jsonb_build_object('termsRevision', revision, 'acceptedAt', accepted_at);
END
$function$;

REVOKE ALL ON FUNCTION public.fn_cashier_player_cashout_verification(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cashier_player_cashout_verification(uuid, uuid) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_ca_accept_terms_revision(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_accept_terms_revision(uuid, text) TO service_role;

-- @probe-for: public.fn_cashier_player_cashout_verification
DO $probe$
BEGIN
  PERFORM public.fn_cashier_player_cashout_verification('00000000-0000-0000-0000-000000000000'::uuid, '00000000-0000-0000-0000-000000000000'::uuid);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_accept_terms_revision
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  BEGIN
    PERFORM public.fn_ca_accept_terms_revision('00000000-0000-0000-0000-000000000000'::uuid, '2026-12-25-b78e4875a8dde5a0');
  EXCEPTION WHEN no_data_found THEN NULL; -- no such player: the body ran to its lookup
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
