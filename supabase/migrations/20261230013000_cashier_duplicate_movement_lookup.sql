-- 20261230013000_cashier_duplicate_movement_lookup.sql
--
-- Read-only helper RPC for the Cashier Duplicate Send / Claim-Back Fail-Safe.
-- Provides:
--   1. Cross-operator duplicate detection within the same club (e.g. an owner
--      and co-owner both fulfilling the same player request within 3 minutes),
--   2. Server-anchored `seconds_ago` computed from Postgres `now()`, immune to
--      wrong phone or laptop clocks,
--   3. Optional cross-club duplicate lookup for the caller's own recent sends
--      across multiple clubs, and
--   4. Reverse-direction duplicate detection for Claim Back movements.
--
-- Strictly read-only (STABLE) and role-scoped: non-operator accounts receive
-- an empty result set; agents never see unrelated club members outside their
-- own activity or direct downline.
-- @live-proof: pg_get_functiondef('public.fn_cashier_recent_duplicate_movements(uuid,text,uuid[],integer,boolean)'::regprocedure) IS NOT NULL AND has_function_privilege('authenticated', 'public.fn_cashier_recent_duplicate_movements(uuid,text,uuid[],integer,boolean)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_cashier_recent_duplicate_movements(uuid,text,uuid[],integer,boolean)', 'EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION public.fn_cashier_recent_duplicate_movements(
  p_club_id uuid,
  p_direction text,
  p_target_ids uuid[],
  p_window_seconds integer DEFAULT 180,
  p_include_other_clubs boolean DEFAULT false
)
RETURNS TABLE(
  club_id uuid,
  club_name text,
  actor_user_id uuid,
  actor_name text,
  is_self_actor boolean,
  target_user_id uuid,
  amount numeric,
  transaction_type text,
  destination_wallet text,
  source_wallet text,
  created_at timestamptz,
  seconds_ago integer
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
SET lock_timeout = '5s'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_role text;
  v_is_staff boolean := false;
  v_window_sec integer := LEAST(GREATEST(COALESCE(p_window_seconds, 180), 10), 600);
  v_cutoff timestamptz := now() - make_interval(secs => v_window_sec);
  v_dir text := lower(COALESCE(p_direction, 'send'));
BEGIN
  IF v_uid IS NULL OR p_club_id IS NULL OR p_target_ids IS NULL OR cardinality(p_target_ids) = 0 THEN
    RETURN;
  END IF;

  IF v_dir NOT IN ('send', 'claim') THEN
    RETURN;
  END IF;

  SELECT cm.role
    INTO v_role
    FROM public.club_members cm
   WHERE cm.club_id = p_club_id
     AND cm.user_id = v_uid
     AND COALESCE(cm.status, 'active') = 'active'
   LIMIT 1;

  IF v_role IS NULL THEN
    IF EXISTS (
      SELECT 1
        FROM public.clubs c
       WHERE c.id = p_club_id
         AND c.owner_id = v_uid
    ) THEN
      v_role := 'owner';
    END IF;
  END IF;

  IF v_role IS NULL OR v_role NOT IN ('owner', 'co_owner', 'admin', 'super_agent', 'agent', 'sub_agent') THEN
    RETURN;
  END IF;

  v_is_staff := v_role IN ('owner', 'co_owner', 'admin');

  IF v_dir = 'send' THEN
    RETURN QUERY
    SELECT
      ct.club_id,
      COALESCE(c.name, 'Club')::text AS club_name,
      ct.from_user_id AS actor_user_id,
      COALESCE(NULLIF(trim(p.username), ''), NULLIF(trim(p.display_name), ''), 'An Operator')::text AS actor_name,
      (ct.from_user_id = v_uid) AS is_self_actor,
      ct.to_user_id AS target_user_id,
      ct.amount,
      ct.transaction_type::text,
      COALESCE(ct.metadata->>'destination', '')::text AS destination_wallet,
      COALESCE(ct.metadata->>'source', '')::text AS source_wallet,
      ct.created_at,
      GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (now() - ct.created_at))))::integer AS seconds_ago
    FROM public.chip_transactions ct
    LEFT JOIN public.clubs c ON c.id = ct.club_id
    LEFT JOIN public.profiles p ON p.id = ct.from_user_id
    WHERE ct.to_user_id = ANY(p_target_ids)
      AND ct.created_at >= v_cutoff
      AND ct.transaction_type IN (
        'club_bank_send',
        'agent_wallet_send',
        'promo_wallet_send',
        'club_promo_send',
        'peer_transfer',
        'agent_wallet_self_stake'
      )
      AND (
        (
          ct.club_id = p_club_id
          AND (
            v_is_staff
            OR ct.from_user_id = v_uid
            OR EXISTS (
              SELECT 1
                FROM public.club_members cm_t
               WHERE cm_t.club_id = p_club_id
                 AND cm_t.user_id = ct.to_user_id
                 AND cm_t.agent_id = v_uid
            )
          )
        )
        OR (
          COALESCE(p_include_other_clubs, false)
          AND ct.club_id <> p_club_id
          AND ct.from_user_id = v_uid
        )
      )
    ORDER BY ct.created_at DESC
    LIMIT 60;
  ELSE
    RETURN QUERY
    SELECT
      ct.club_id,
      COALESCE(c.name, 'Club')::text AS club_name,
      ct.to_user_id AS actor_user_id,
      COALESCE(NULLIF(trim(p.username), ''), NULLIF(trim(p.display_name), ''), 'An Operator')::text AS actor_name,
      (ct.to_user_id = v_uid) AS is_self_actor,
      ct.from_user_id AS target_user_id,
      ct.amount,
      ct.transaction_type::text,
      COALESCE(ct.metadata->>'destination', '')::text AS destination_wallet,
      COALESCE(ct.metadata->>'source', '')::text AS source_wallet,
      ct.created_at,
      GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (now() - ct.created_at))))::integer AS seconds_ago
    FROM public.chip_transactions ct
    LEFT JOIN public.clubs c ON c.id = ct.club_id
    LEFT JOIN public.profiles p ON p.id = ct.to_user_id
    WHERE ct.club_id = p_club_id
      AND ct.from_user_id = ANY(p_target_ids)
      AND ct.created_at >= v_cutoff
      AND ct.transaction_type IN (
        'agent_wallet_claim_back',
        'club_bank_claim',
        'club_bank_reversal',
        'admin_removal'
      )
      AND (
        v_is_staff
        OR ct.to_user_id = v_uid
      )
    ORDER BY ct.created_at DESC
    LIMIT 60;
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_cashier_recent_duplicate_movements(uuid, text, uuid[], integer, boolean)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_cashier_recent_duplicate_movements(uuid, text, uuid[], integer, boolean)
  TO authenticated, service_role;

-- @probe-for: public.fn_cashier_recent_duplicate_movements
DO $probe$
BEGIN
  PERFORM public.fn_cashier_recent_duplicate_movements(
    gen_random_uuid(),
    'send',
    ARRAY[gen_random_uuid()],
    180,
    true
  );
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
