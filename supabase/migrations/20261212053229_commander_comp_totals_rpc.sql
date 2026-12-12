-- @live-proof: EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname='public' AND p.proname='fn_commander_comp_totals' AND pg_get_function_identity_arguments(p.oid)='p_venue_id integer' AND NOT p.prosecdef AND has_function_privilege('service_role', p.oid, 'EXECUTE') AND NOT has_function_privilege('anon', p.oid, 'EXECUTE') AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE'))
-- 20261212053229_commander_comp_totals_rpc
--
-- Reserved by scripts/reserve-migration-version.sh on 2026-12-12 05:32:29 UTC.
--
-- Why:
--   Commander's pages/api/comps/balances.js previously computed venue-level
--   comp totals by paginating across commander_member_comp_log from the API
--   tier (up to 200 sequential HTTP round trips per request on large venues),
--   inflating latency and API load.
--
-- What this changes:
--   1. Adds public.fn_commander_comp_totals(p_venue_id integer) RETURNS jsonb,
--      a read-only STABLE SECURITY INVOKER PL/pgSQL RPC (search_path =
--      pg_catalog, public) that computes a venue's comp totals directly in
--      PostgreSQL matching pages/api/comps/balances.js exact keys and VOID-REF
--      exclusion semantics (all_time_awarded, all_time_redeemed,
--      all_time_expired, tx_count, active_balance_sum), plus supplemental
--      table diagnostics across commander_comp_transactions, commander_members,
--      and commander_comp_balances.
--   2. Enforces Law 10.5 least privilege by revoking EXECUTE from PUBLIC,
--      anon, and authenticated, and granting EXECUTE solely to service_role.
--   3. Proves the compiled body, SECURITY INVOKER header, consumer contract
--      keys, and privilege boundary before COMMIT using the standard
--      probe-unwind subtransaction against synthetic venue -1.

BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION public.fn_commander_comp_totals(p_venue_id integer)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  v_all_time_awarded numeric := 0;
  v_all_time_redeemed numeric := 0;
  v_all_time_expired numeric := 0;
  v_award_count bigint := 0;
  v_total_voided numeric := 0;
  v_log_count bigint := 0;

  v_tx_awarded numeric := 0;
  v_tx_redeemed numeric := 0;
  v_tx_expired numeric := 0;
  v_tx_adjusted numeric := 0;
  v_tx_table_count bigint := 0;

  v_active_balance_sum numeric := 0;
  v_members_with_balance bigint := 0;
  v_member_lifetime_earned_sum numeric := 0;
  v_member_lifetime_redeemed_sum numeric := 0;

  v_balance_table_sum numeric := 0;
  v_lifetime_earned_sum numeric := 0;
  v_lifetime_redeemed_sum numeric := 0;
  v_lifetime_expired_sum numeric := 0;
  v_lifetime_adjusted_sum numeric := 0;
BEGIN
  WITH voided_ids AS (
    SELECT DISTINCT substring(v.notes FROM '^VOID-REF:([^[:space:]|]+)') AS voided_id
    FROM public.commander_member_comp_log v
    WHERE v.venue_id = p_venue_id
      AND v.type = 'void'
      AND v.notes IS NOT NULL
      AND v.notes LIKE 'VOID-REF:%'
  )
  SELECT
    COALESCE(SUM(CASE
      WHEN l.type IS DISTINCT FROM 'void'
        AND vi.voided_id IS NULL
        AND l.type IS DISTINCT FROM 'redeem'
        AND l.type IS DISTINCT FROM 'expired'
      THEN ABS(COALESCE(l.amount, 0))
      ELSE 0
    END), 0),
    COALESCE(SUM(CASE
      WHEN l.type = 'redeem' AND vi.voided_id IS NULL
      THEN ABS(COALESCE(l.amount, 0))
      ELSE 0
    END), 0),
    COALESCE(SUM(CASE
      WHEN l.type = 'expired' AND vi.voided_id IS NULL
      THEN ABS(COALESCE(l.amount, 0))
      ELSE 0
    END), 0),
    COUNT(*) FILTER (
      WHERE l.type IS DISTINCT FROM 'void'
        AND vi.voided_id IS NULL
        AND l.type IS DISTINCT FROM 'redeem'
        AND l.type IS DISTINCT FROM 'expired'
    )::bigint,
    COALESCE(SUM(CASE WHEN l.type = 'void' THEN ABS(COALESCE(l.amount, 0)) ELSE 0 END), 0),
    COUNT(*)::bigint
  INTO
    v_all_time_awarded,
    v_all_time_redeemed,
    v_all_time_expired,
    v_award_count,
    v_total_voided,
    v_log_count
  FROM public.commander_member_comp_log l
  LEFT JOIN voided_ids vi
    ON vi.voided_id = l.id::text
  WHERE l.venue_id = p_venue_id;

  SELECT
    COALESCE(SUM(CASE WHEN t.transaction_type IN ('earn', 'bonus', 'award', 'manual', 'manual_award') AND t.amount > 0 THEN t.amount ELSE 0 END), 0),
    COALESCE(SUM(CASE WHEN t.transaction_type IN ('redeem', 'redemption', 'deduct') THEN ABS(t.amount) ELSE 0 END), 0),
    COALESCE(SUM(CASE WHEN t.transaction_type IN ('expire', 'expired') THEN ABS(t.amount) ELSE 0 END), 0),
    COALESCE(SUM(CASE WHEN t.transaction_type IN ('adjust', 'adjustment') THEN t.amount ELSE 0 END), 0),
    COUNT(*)::bigint
  INTO
    v_tx_awarded,
    v_tx_redeemed,
    v_tx_expired,
    v_tx_adjusted,
    v_tx_table_count
  FROM public.commander_comp_transactions t
  WHERE t.venue_id = p_venue_id;

  SELECT
    COALESCE(SUM(GREATEST(COALESCE(m.comp_balance, 0), 0)), 0),
    COUNT(*) FILTER (WHERE COALESCE(m.comp_balance, 0) > 0)::bigint,
    COALESCE(SUM(COALESCE(m.comp_lifetime_earned, 0)), 0),
    COALESCE(SUM(COALESCE(m.comp_lifetime_redeemed, 0)), 0)
  INTO
    v_active_balance_sum,
    v_members_with_balance,
    v_member_lifetime_earned_sum,
    v_member_lifetime_redeemed_sum
  FROM public.commander_members m
  WHERE m.venue_id = p_venue_id;

  SELECT
    COALESCE(SUM(GREATEST(COALESCE(b.current_balance, 0), 0)), 0),
    COALESCE(SUM(COALESCE(b.lifetime_earned, 0)), 0),
    COALESCE(SUM(COALESCE(b.lifetime_redeemed, 0)), 0),
    COALESCE(SUM(COALESCE(b.lifetime_expired, 0)), 0),
    COALESCE(SUM(COALESCE(b.lifetime_adjusted, 0)), 0)
  INTO
    v_balance_table_sum,
    v_lifetime_earned_sum,
    v_lifetime_redeemed_sum,
    v_lifetime_expired_sum,
    v_lifetime_adjusted_sum
  FROM public.commander_comp_balances b
  WHERE b.venue_id = p_venue_id;

  RETURN jsonb_build_object(
    'venue_id', p_venue_id,
    'all_time_awarded', v_all_time_awarded,
    'all_time_redeemed', v_all_time_redeemed,
    'all_time_expired', v_all_time_expired,
    'tx_count', v_award_count,
    'active_balance_sum', v_active_balance_sum,
    'total_awarded', v_all_time_awarded,
    'total_redeemed', v_all_time_redeemed,
    'total_expired', v_all_time_expired,
    'total_voided', v_total_voided,
    'log_count', v_log_count,
    'tx_awarded', v_tx_awarded,
    'tx_redeemed', v_tx_redeemed,
    'tx_expired', v_tx_expired,
    'tx_adjusted', v_tx_adjusted,
    'tx_table_count', v_tx_table_count,
    'active_member_balance_sum', v_active_balance_sum,
    'members_with_balance', v_members_with_balance,
    'member_lifetime_earned_sum', v_member_lifetime_earned_sum,
    'member_lifetime_redeemed_sum', v_member_lifetime_redeemed_sum,
    'balance_table_sum', v_balance_table_sum,
    'lifetime_earned_sum', v_lifetime_earned_sum,
    'lifetime_redeemed_sum', v_lifetime_redeemed_sum,
    'lifetime_expired_sum', v_lifetime_expired_sum,
    'lifetime_adjusted_sum', v_lifetime_adjusted_sum
  );
END $fn$;

REVOKE ALL ON FUNCTION public.fn_commander_comp_totals(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_commander_comp_totals(integer) TO service_role;

COMMENT ON FUNCTION public.fn_commander_comp_totals(integer) IS
  'Law-10.5 service-role-only STABLE SECURITY INVOKER aggregate RPC returning single-pass comp totals (with VOID-REF exclusion matching pages/api/comps/balances.js) across commander_member_comp_log, commander_comp_transactions, commander_members, and commander_comp_balances for a venue.';

-- @probe-for: public.fn_commander_comp_totals
DO $probe$
DECLARE
  v_res jsonb;
  v_is_definer boolean;
BEGIN
  SELECT p.prosecdef
  INTO v_is_definer
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname = 'fn_commander_comp_totals'
    AND pg_get_function_identity_arguments(p.oid) = 'p_venue_id integer';

  IF v_is_definer IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'fn_commander_comp_totals must be SECURITY INVOKER';
  END IF;

  v_res := public.fn_commander_comp_totals(-1);
  IF v_res IS NULL
     OR jsonb_typeof(v_res) <> 'object'
     OR NOT (v_res ? 'all_time_awarded')
     OR NOT (v_res ? 'all_time_redeemed')
     OR NOT (v_res ? 'all_time_expired')
     OR NOT (v_res ? 'tx_count')
     OR NOT (v_res ? 'active_balance_sum')
     OR NOT (v_res ? 'balance_table_sum') THEN
    RAISE EXCEPTION 'fn_commander_comp_totals probe returned unexpected payload: %', v_res;
  END IF;
  IF has_function_privilege('anon', 'public.fn_commander_comp_totals(integer)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.fn_commander_comp_totals(integer)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.fn_commander_comp_totals(integer)', 'EXECUTE') THEN
    RAISE EXCEPTION 'fn_commander_comp_totals Law 10.5 privilege check failed';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN
    RAISE;
  END IF;
END $probe$;

COMMIT;
