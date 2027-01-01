-- =============================================================================
-- WEEKLY ACCOUNTING OWNER SUMMARY: HORSE RAKEBACK & AGENT COMMISSION TOTALS
-- =============================================================================
-- Extends public.fn_weekly_accounting_owner_summary so Monday's 4:30 AM CST
-- automated owner receipt includes the week's Horse rakeback total and agent
-- commission total alongside union close status, promo offsets, zero-leak
-- verification, and Kings Club weekly/referral promo totals.
--
-- @replaces-md5: public.fn_weekly_accounting_owner_summary(uuid, timestamptz) = a76804dd5f48c2a2eb630b93d976a07d
-- @probe-exempt: public.fn_weekly_accounting_owner_summary Executed and verified in scripts/ci/test-union-promo-carryover-and-accounting-ops.py; operational read-only digest stays out of install transaction.
-- @live-proof: SELECT pg_get_functiondef('public.fn_weekly_accounting_owner_summary(uuid,timestamptz)'::regprocedure) LIKE '%horse_rakeback_total%' AND pg_get_functiondef('public.fn_weekly_accounting_owner_summary(uuid,timestamptz)'::regprocedure) LIKE '%agent_commission_total%'
-- =============================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.fn_weekly_accounting_owner_summary(
  p_union_id uuid,
  p_period_end timestamptz DEFAULT public.fn_union_week_start(now())
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  v_period_start timestamptz := p_period_end - interval '7 days';
  v_run_status text;
  v_open_alerts integer := 0;
  v_leak_check jsonb;
  v_invoices jsonb;
  v_promo_offset_total numeric := 0;
  v_carried_total numeric := 0;
  v_net_union_receivable numeric := 0;
  v_kings_weekly_count integer := 0;
  v_kings_weekly_total numeric := 0;
  v_kings_referral_count integer := 0;
  v_kings_referral_total numeric := 0;
  v_horse_rakeback_total numeric := 0;
  v_agent_commission_total numeric := 0;
  v_all_clear boolean := false;
BEGIN
  SELECT r.status
    INTO v_run_status
    FROM public.union_accounting_runs r
   WHERE r.union_id = p_union_id
     AND r.period_end = p_period_end
   LIMIT 1;

  SELECT count(*)::integer
    INTO v_open_alerts
    FROM public.financial_alerts a
   WHERE a.source = 'union_accounting_scheduler'
     AND NOT COALESCE(a.resolved, false)
     AND a.context ->> 'union_id' = p_union_id::text;

  v_leak_check := public.fn_ca_promo_untracked_leak_check(p_period_end - interval '1 hour');

  SELECT
    COALESCE(jsonb_agg(jsonb_build_object(
      'club_name', c.name,
      'invoice_number', i.invoice_number,
      'direction', i.breakdown ->> 'direction',
      'net_amount', i.net_amount,
      'promo_credit', COALESCE((i.breakdown #>> '{weekly_collection,union_promo_credit}')::numeric, 0),
      'promo_carried', COALESCE((i.breakdown #>> '{weekly_collection,promo_credit_carried}')::numeric, 0),
      'status', i.status
    ) ORDER BY i.invoice_number), '[]'::jsonb),
    COALESCE(sum(COALESCE((i.breakdown #>> '{weekly_collection,union_promo_credit}')::numeric, 0)), 0),
    COALESCE(sum(COALESCE((i.breakdown #>> '{weekly_collection,promo_credit_carried}')::numeric, 0)), 0),
    COALESCE(sum(CASE WHEN i.from_entity_type = 'union' THEN -i.net_amount ELSE i.net_amount END), 0)
    INTO v_invoices, v_promo_offset_total, v_carried_total, v_net_union_receivable
    FROM public.settlement_invoices i
    JOIN public.clubs c ON c.id = i.club_id
   WHERE i.invoice_type = 'union_weekly_squareup'
     AND i.breakdown ->> 'union_id' = p_union_id::text
     AND (i.breakdown ->> 'period_end')::timestamptz = p_period_end;

  SELECT
    count(*) FILTER (WHERE g.source_ref LIKE 'weekly_rakeback:%')::integer,
    COALESCE(sum(g.amount) FILTER (WHERE g.source_ref LIKE 'weekly_rakeback:%'), 0),
    count(*) FILTER (WHERE g.source_ref LIKE 'referral_rakeback:%')::integer,
    COALESCE(sum(g.amount) FILTER (WHERE g.source_ref LIKE 'referral_rakeback:%'), 0)
    INTO v_kings_weekly_count, v_kings_weekly_total, v_kings_referral_count, v_kings_referral_total
    FROM public.ca_promo_play_through_grants g
   WHERE g.granted_at >= p_period_end
     AND g.granted_at < p_period_end + interval '24 hours'
     AND (g.source_ref LIKE 'weekly_rakeback:%' OR g.source_ref LIKE 'referral_rakeback:%');

  SELECT COALESCE(sum(c.rakeback_amount), 0)
    INTO v_horse_rakeback_total
    FROM (
      SELECT DISTINCT ON (arc.period_id) arc.player_id, arc.rakeback_amount
        FROM public.accounting_rakeback_period_calculations arc
       WHERE arc.coordinator_union_id = p_union_id
         AND arc.period_start = (v_period_start AT TIME ZONE 'America/Los_Angeles')::date
         AND arc.period_end = ((p_period_end - interval '1 second') AT TIME ZONE 'America/Los_Angeles')::date
       ORDER BY arc.period_id, arc.id DESC
    ) c
    JOIN public.profiles p ON p.id = c.player_id
   WHERE p.is_horse = true;

  SELECT COALESCE(sum(s.amount), 0)
    INTO v_agent_commission_total
    FROM public.agent_commission_settlements s
   WHERE s.union_id = p_union_id
     AND s.period_start = v_period_start;

  v_all_clear := (
    v_run_status = 'complete'
    AND v_open_alerts = 0
    AND COALESCE((v_leak_check ->> 'ok')::boolean, false)
    AND jsonb_array_length(v_invoices) > 0
  );

  RETURN jsonb_build_object(
    'union_id', p_union_id,
    'period_end', p_period_end,
    'all_clear', v_all_clear,
    'union_run_status', COALESCE(v_run_status, 'missing'),
    'open_scheduler_alerts', v_open_alerts,
    'promo_leak_count', COALESCE((v_leak_check ->> 'leak_count')::integer, -1),
    'promo_offset_total', round(v_promo_offset_total, 2),
    'promo_carried_total', round(v_carried_total, 2),
    'net_union_receivable', round(v_net_union_receivable, 2),
    'horse_rakeback_total', round(v_horse_rakeback_total, 2),
    'agent_commission_total', round(v_agent_commission_total, 2),
    'kings_club_weekly_promo', jsonb_build_object('count', v_kings_weekly_count, 'amount', round(v_kings_weekly_total, 2)),
    'kings_club_referral_promo', jsonb_build_object('count', v_kings_referral_count, 'amount', round(v_kings_referral_total, 2)),
    'active_invoices', v_invoices
  );
END $function$;

REVOKE ALL ON FUNCTION public.fn_weekly_accounting_owner_summary(uuid, timestamptz) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_weekly_accounting_owner_summary(uuid, timestamptz) TO service_role;

COMMIT;
