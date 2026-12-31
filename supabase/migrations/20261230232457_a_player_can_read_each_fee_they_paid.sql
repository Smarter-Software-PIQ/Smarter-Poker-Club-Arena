-- 20261230232457_a_player_can_read_each_fee_they_paid.sql
-- A PLAYER CAN READ EACH FEE THEY PAID (2026-12-30).
-- The Rake tab gives one total. This lists the fee records behind it, newest
-- first: one per raked cash hand and one per tournament charge, read from the
-- same accounting sources the weekly rakeback pays on. It reads only the
-- caller's own rows and changes nothing.
-- @live-proof: to_regprocedure('public.ca_my_fee_receipts(text,uuid,timestamptz,uuid,integer)') IS NOT NULL AND NOT has_function_privilege('anon', 'public.ca_my_fee_receipts(text,uuid,timestamptz,uuid,integer)', 'EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE FUNCTION public.ca_my_fee_receipts(
  p_asset text DEFAULT 'chips', p_club_id uuid DEFAULT NULL,
  p_before timestamptz DEFAULT NULL, p_before_id uuid DEFAULT NULL, p_limit integer DEFAULT 20)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
 SET plan_cache_mode TO 'force_custom_plan'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 20), 1), 50);
  v_rows jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'sign in to read fee receipts' USING ERRCODE = '42501';
  END IF;
  IF p_asset IS NULL OR p_asset NOT IN ('chips', 'diamonds') THEN
    RAISE EXCEPTION 'unknown stats asset: %', p_asset USING ERRCODE = '22023';
  END IF;
  IF (p_before IS NULL) <> (p_before_id IS NULL) THEN
    RAISE EXCEPTION 'a page needs both its time and its id' USING ERRCODE = '22023';
  END IF;
  IF p_club_id IS NOT NULL THEN
    PERFORM public.ca_assert_player_stats_club(v_uid, p_club_id, p_asset);
  END IF;

  -- One index range per club the caller belongs to, never a scan of a player's
  -- whole history.
  WITH mine AS (
    SELECT DISTINCT c.id, c.name
      FROM public.club_members m JOIN public.clubs c ON c.id = m.club_id
     WHERE m.user_id = v_uid AND COALESCE(c.asset, 'chips') = p_asset
       AND (p_club_id IS NULL OR c.id = p_club_id)
  ), page AS (
    SELECT x.*, mine.name AS club_name
      FROM mine CROSS JOIN LATERAL (
        (SELECT a.id, 'cash' AS kind, a.earned_at AS at, a.rake_credit AS amount, a.rake_record_id,
                NULL::uuid AS tournament_id, 'collected' AS status
           FROM public.accounting_cash_rake_sources a
          WHERE a.club_id = mine.id AND a.player_id = v_uid AND a.rake_credit > 0
            AND (p_before IS NULL OR (a.earned_at <= p_before AND (a.earned_at, a.id) < (p_before, p_before_id)))
          ORDER BY a.earned_at DESC, a.id DESC LIMIT v_limit + 1)
        UNION ALL
        (SELECT t.id, 'tournament', t.charged_at, t.rake_credit, t.rake_record_id, t.tournament_id,
                CASE r.disposition WHEN 'earned' THEN 'collected' WHEN 'refunded' THEN 'refunded' ELSE 'held' END
           FROM public.accounting_tournament_fee_sources t
           LEFT JOIN public.accounting_tournament_recognized_sources r ON r.source_id = t.id
          WHERE t.club_id = mine.id AND t.player_id = v_uid AND t.rake_credit > 0
            AND (p_before IS NULL OR (t.charged_at <= p_before AND (t.charged_at, t.id) < (p_before, p_before_id)))
          ORDER BY t.charged_at DESC, t.id DESC LIMIT v_limit + 1)
      ) x
     ORDER BY x.at DESC, x.id DESC LIMIT v_limit + 1
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'id', p.id, 'kind', p.kind, 'at', p.at, 'amount', round(p.amount, 2), 'status', p.status,
           'club_name', p.club_name,
           'game_name', COALESCE(tr.name, tb.name),
           'hand_number', CASE WHEN p.kind = 'cash' THEN rr.global_hand_id::text END,
           'pot', CASE WHEN p.kind = 'cash' THEN rr.pot_size END)
           ORDER BY p.at DESC, p.id DESC), '[]'::jsonb)
    INTO v_rows
    FROM page p
    LEFT JOIN public.rake_records rr ON rr.id = p.rake_record_id
    LEFT JOIN public.tables tb ON tb.id = rr.table_id AND p.kind = 'cash'
    LEFT JOIN public.tournaments tr ON tr.id = p.tournament_id;

  RETURN jsonb_build_object(
    'receipts', CASE WHEN jsonb_array_length(v_rows) > v_limit THEN v_rows - v_limit ELSE v_rows END,
    'more', jsonb_array_length(v_rows) > v_limit);
END;
$function$;
ALTER FUNCTION public.ca_my_fee_receipts(text, uuid, timestamptz, uuid, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.ca_my_fee_receipts(text, uuid, timestamptz, uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ca_my_fee_receipts(text, uuid, timestamptz, uuid, integer) TO authenticated, service_role;

-- @probe-for: public.ca_my_fee_receipts
DO $probe$
DECLARE v_member uuid;
BEGIN
  SELECT m.user_id INTO v_member FROM public.club_members m WHERE m.status = 'active' LIMIT 1;
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('sub', COALESCE(v_member, gen_random_uuid()), 'role', 'authenticated')::text, true);
  PERFORM public.ca_my_fee_receipts();
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
