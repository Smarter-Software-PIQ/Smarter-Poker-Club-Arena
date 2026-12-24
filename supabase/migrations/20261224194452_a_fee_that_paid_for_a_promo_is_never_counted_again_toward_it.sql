-- With two or more promos, the same fees paid off the promos and then the
-- winnings. 100 + 50 promo with 50 of locked winnings owes 700 (4x 150, then
-- 2x 50); everything unlocked at 600. A paid-off promo with no winnings of its
-- own left the pool, so its 4x left the bill while the fees that paid it stayed.
-- In production since 20261224141921 (19:12 UTC today). Read before this file:
-- no gate still holding winnings has unlocked since, so nobody was paid early.
-- @replaces-md5: public.fn_ca_promo_fee_state_signature(uuid,uuid)=37a3a9db52613eccf5aa4d303b66f3c4
-- @replaces-md5: public.fn_ca_promo_shared_fee_state_live(uuid,uuid)=efd3756e451959158afee6788446d57b
-- @live-proof: position('FEES_COUNTED_ONCE_20261224' in pg_get_functiondef('public.fn_ca_promo_shared_fee_state_live(uuid,uuid)'::regprocedure)) > 0 AND position('v3_fees_counted_once' in pg_get_functiondef('public.fn_ca_promo_fee_state_signature(uuid,uuid)'::regprocedure)) > 0
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

-- A new signature drops every cached fee state worked out the old way.
CREATE OR REPLACE FUNCTION public.fn_ca_promo_fee_state_signature(p_club uuid, p_user uuid)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT md5(
   'v3_fees_counted_once|' ||
   COALESCE(
     (SELECT sum(c.amount)::text
        FROM public.ca_promo_profit_custody c
        JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id
       WHERE c.club_id = p_club
         AND c.user_id = p_user
         AND c.amount > 0
         AND w.unlocked_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id)),
     '0'
   ) || '|' ||
   COALESCE(string_agg(jsonb_build_array(
     g.id, g.amount, g.fee_target, g.closed_at, g.close_reason, g.expires_at,
     w.unlocked_at, o.overridden_at, p.id, p.source_kind, p.activated_at, p.closed_at,
     CASE WHEN g.expires_at <= clock_timestamp()
          THEN EXISTS(SELECT 1 FROM public.ca_promo_profit_custody c WHERE c.grant_id = g.id AND c.amount > 0)
     END)::text,
     ';' ORDER BY p.activated_at, p.id), '')
 )
 FROM public.ca_promo_profit_fee_phases p
 JOIN public.ca_promo_play_through_grants g ON g.id = p.grant_id
 JOIN public.ca_promo_profit_gates w ON w.grant_id = g.id
 LEFT JOIN public.ca_promo_profit_overrides o ON o.grant_id = g.id
 WHERE g.club_id = p_club AND g.user_id = p_user;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_shared_fee_state_live(p_club uuid, p_user uuid)
 RETURNS TABLE(
   grant_id uuid,
   fee_start numeric,
   fees numeric,
   principal_target numeric,
   profit_target numeric,
   principal_state text,
   profit_state text,
   consumed_prefix numeric,
   phase_id uuid,
   phase_kind text,
   profit_earned numeric
 )
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  r record;
  observed jsonb;
  total numeric := 0;
  now_at timestamptz := clock_timestamp();
  from_at timestamptz;
  v_pool_start_at timestamptz;
  v_pool_start_fees numeric := 0;
  v_pool_fees numeric := 0;
  v_all_principal_target numeric := 0;
  v_total_profit_held numeric := 0;
  v_total_profit_target numeric := 0;
  v_excess_fees numeric := 0;
  v_principal_state text;
  v_profit_state text;
  v_is_active boolean;
  rows jsonb := '[]';
BEGIN
  SELECT min(p.activated_at) INTO from_at
    FROM public.ca_promo_profit_fee_phases p
    JOIN public.ca_promo_play_through_grants g ON g.id = p.grant_id
   WHERE g.club_id = p_club AND g.user_id = p_user;
  IF from_at IS NULL THEN
    RETURN;
  END IF;

  -- Sum all locked promo profit currently held by this player in this club.
  SELECT COALESCE(sum(c.amount), 0) INTO v_total_profit_held
    FROM public.ca_promo_profit_custody c
    JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id
   WHERE c.club_id = p_club
     AND c.user_id = p_user
     AND c.amount > 0
     AND w.unlocked_at IS NULL
     AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id);

  -- Compute active pool start time and combined 4x principal target across ALL
  -- open promo grants (or grants still carrying locked promo profit).
  SELECT min(p.activated_at),
         COALESCE(sum(g.fee_target) FILTER (WHERE p.source_kind = 'gift'), 0)
    INTO v_pool_start_at, v_all_principal_target
    FROM public.ca_promo_profit_fee_phases p
    JOIN public.ca_promo_play_through_grants g ON g.id = p.grant_id
    JOIN public.ca_promo_profit_gates w ON w.grant_id = g.id
    LEFT JOIN public.ca_promo_profit_overrides o ON o.grant_id = g.id
   WHERE g.club_id = p_club
     AND g.user_id = p_user
     AND (
       g.closed_at IS NULL
       OR (
         w.unlocked_at IS NULL
         AND o.overridden_at IS NULL
         AND EXISTS (SELECT 1 FROM public.ca_promo_profit_custody c WHERE c.grant_id = g.id AND c.amount > 0)
       )
     );

  -- FEES_COUNTED_ONCE_20261224: a promo that was paid off while this pool was still running already spent
  -- its 4x out of these same fees. Keep it (and its start) in the pool until the
  -- pool's winnings clear, so no fee is counted twice.
  IF v_pool_start_at IS NOT NULL THEN
    WITH RECURSIVE started(at) AS (
      SELECT v_pool_start_at
      UNION
      SELECT prior.granted_at
        FROM started s
        CROSS JOIN LATERAL (
          SELECT min(g.granted_at) AS granted_at
            FROM public.ca_promo_play_through_grants g
           WHERE g.club_id = p_club AND g.user_id = p_user
             AND g.close_reason = 'met' AND g.closed_at > s.at AND g.granted_at < s.at
        ) prior
       WHERE prior.granted_at IS NOT NULL
    )
    SELECT min(at) INTO v_pool_start_at FROM started;

    SELECT v_all_principal_target + COALESCE(sum(g.fee_target), 0)
      INTO v_all_principal_target
      FROM public.ca_promo_play_through_grants g
      JOIN public.ca_promo_profit_gates w ON w.grant_id = g.id
     WHERE g.club_id = p_club AND g.user_id = p_user
       AND g.close_reason = 'met' AND g.closed_at > v_pool_start_at
       AND NOT (w.unlocked_at IS NULL
                AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = g.id)
                AND EXISTS (SELECT 1 FROM public.ca_promo_profit_custody c WHERE c.grant_id = g.id AND c.amount > 0));
  END IF;

  WITH events AS MATERIALIZED (
    SELECT e.earned_at AS at, e.fee_credit AS credit
      FROM public.fn_ca_promo_fee_events(p_club, p_user, COALESCE(v_pool_start_at, from_at), now_at) e
  ), boundaries AS (
    SELECT now_at AS at, 'now'::text AS key
    UNION ALL
    SELECT COALESCE(v_pool_start_at, from_at), 'pool_start'::text
  ), observations AS (
    SELECT x.key, sum(x.credit) OVER (ORDER BY x.at, x.ordinal ROWS UNBOUNDED PRECEDING) AS value
      FROM (
        SELECT e.at, 1 AS ordinal, e.credit, NULL::text AS key FROM events e
        UNION ALL
        SELECT b.at, 0 AS ordinal, 0::numeric AS credit, b.key FROM boundaries b
      ) x
  )
  SELECT jsonb_object_agg(x.key, COALESCE(x.value, 0))
    INTO observed
    FROM observations x
   WHERE x.key IS NOT NULL;

  total := COALESCE((observed ->> 'now')::numeric, 0);
  v_pool_start_fees := COALESCE((observed ->> 'pool_start')::numeric, 0);
  v_pool_fees := GREATEST(total - v_pool_start_fees, 0);
  v_excess_fees := GREATEST(v_pool_fees - v_all_principal_target, 0);
  v_total_profit_target := round(v_total_profit_held * 2, 2);

  FOR r IN
    SELECT g.*,
           w.unlocked_at,
           o.overridden_at,
           p.id AS phase_id,
           p.source_kind AS phase_kind,
           p.activated_at,
           p.closed_at AS phase_closed_at,
           EXISTS (SELECT 1 FROM public.ca_promo_profit_custody c WHERE c.grant_id = g.id AND c.amount > 0) AS has_profit
      FROM public.ca_promo_profit_fee_phases p
      JOIN public.ca_promo_play_through_grants g ON g.id = p.grant_id
      JOIN public.ca_promo_profit_gates w ON w.grant_id = g.id
      LEFT JOIN public.ca_promo_profit_overrides o ON o.grant_id = g.id
     WHERE g.club_id = p_club AND g.user_id = p_user
     ORDER BY p.activated_at, p.id
  LOOP
    v_is_active := (
      r.closed_at IS NULL
      OR (r.unlocked_at IS NULL AND r.overridden_at IS NULL AND r.has_profit)
    );

    IF NOT v_is_active THEN
      v_principal_state := CASE WHEN r.close_reason = 'met' THEN 'met' ELSE 'closed' END;
      v_profit_state := CASE
        WHEN r.unlocked_at IS NOT NULL THEN 'met'
        WHEN r.overridden_at IS NOT NULL THEN 'override'
        ELSE 'lost'
      END;
      rows := rows || jsonb_build_array(jsonb_build_object(
        'grant_id', r.id,
        'fee_start', 0,
        'fees', 0,
        'principal_target', r.fee_target,
        'profit_target', 0,
        'principal_state', v_principal_state,
        'profit_state', v_profit_state,
        'consumed_prefix', 0,
        'phase_id', r.phase_id,
        'phase_kind', r.phase_kind,
        'profit_earned', 0
      ));
    ELSE
      IF r.phase_kind <> 'gift' THEN
        v_principal_state := 'closed';
      ELSIF r.closed_at IS NOT NULL THEN
        v_principal_state := CASE WHEN r.close_reason = 'met' THEN 'met' ELSE 'closed' END;
      ELSIF v_pool_fees >= v_all_principal_target THEN
        v_principal_state := 'met_pending';
      ELSIF r.expires_at <= now_at THEN
        v_principal_state := 'expired_pending';
      ELSE
        v_principal_state := 'locked';
      END IF;

      IF r.unlocked_at IS NOT NULL THEN
        v_profit_state := 'met';
      ELSIF r.overridden_at IS NOT NULL THEN
        v_profit_state := 'override';
      ELSIF v_pool_fees >= v_all_principal_target AND (v_total_profit_held <= 0 OR v_excess_fees >= v_total_profit_target) THEN
        v_profit_state := 'met_pending';
      ELSE
        v_profit_state := 'locked';
      END IF;

      rows := rows || jsonb_build_array(jsonb_build_object(
        'grant_id', r.id,
        'fee_start', v_pool_start_fees,
        'fees', v_pool_fees,
        'principal_target', r.fee_target,
        'profit_target', v_total_profit_target,
        'principal_state', v_principal_state,
        'profit_state', v_profit_state,
        'consumed_prefix', v_all_principal_target,
        'phase_id', r.phase_id,
        'phase_kind', r.phase_kind,
        'profit_earned', LEAST(v_excess_fees, v_total_profit_target)
      ));
    END IF;
  END LOOP;

  RETURN QUERY
  SELECT x.grant_id, x.fee_start, x.fees, x.principal_target, x.profit_target,
         x.principal_state, x.profit_state, x.consumed_prefix, x.phase_id, x.phase_kind, x.profit_earned
    FROM jsonb_to_recordset(rows) x(
      grant_id uuid, fee_start numeric, fees numeric, principal_target numeric, profit_target numeric,
      principal_state text, profit_state text, consumed_prefix numeric, phase_id uuid, phase_kind text, profit_earned numeric
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_fee_state_signature(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_fee_state_signature(uuid, uuid) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_shared_fee_state_live(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_shared_fee_state_live(uuid, uuid) TO service_role;

-- @probe-for: public.fn_ca_promo_fee_state_signature
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_fee_state_signature(
    '00000000-0000-0000-0000-000000000000'::uuid,
    '00000000-0000-0000-0000-000000000000'::uuid
  );
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_promo_shared_fee_state_live
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_shared_fee_state_live(
    '00000000-0000-0000-0000-000000000000'::uuid,
    '00000000-0000-0000-0000-000000000000'::uuid
  );
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
