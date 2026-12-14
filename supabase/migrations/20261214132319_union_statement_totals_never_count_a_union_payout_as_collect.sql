-- 20261214132319_union_statement_totals_never_count_a_union_payout_as_collect.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- WHAT THIS CHANGES, AND WHY:
--
-- Week ending 2026-12-14: The Felt Society's players won, so Midway Union owed
-- The Felt Society 5,140.57 (MIDWAY-2026-000064, direction 'union owes club').
-- The invoice and its Messenger statement said so correctly. The union
-- statement board did not: settlement_invoices.net_amount is stored unsigned
-- with the direction in breakdown->>'direction', and ca_union_statement_board
-- summed it raw. So its totals read Clubs Owe 25,426.32 / Union Owes 0 /
-- Collected 25,426.32, counting the union's payout to The Felt Society as money
-- the union collected, and the weekly history total did the same.
--
-- Root fix in the reader: every board amount is signed by its stored direction
-- (union owes club is negative), 'collected' counts only payments on invoices
-- where a club owed the union, a new 'paid_out' counts payments the union made,
-- and the history total is signed the same way. No invoice, payment or chip
-- moves. The function body is the live production body with exactly these
-- three edits. Client: src/utils/unionStatementBoard.ts reads both shapes.

BEGIN;
SET LOCAL lock_timeout = '1s';

CREATE OR REPLACE FUNCTION public.ca_union_statement_board(p_union_id uuid, p_period_end date DEFAULT NULL::date, p_history integer DEFAULT 8)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_hist int := GREATEST(LEAST(COALESCE(p_history, 8), 52), 1);
  v_end  date;
  v_out  jsonb;
BEGIN
  IF NOT ca_can_oversee_union(p_union_id) THEN
    RAISE EXCEPTION 'not authorized for this union' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(p_period_end, MAX((s.breakdown->>'period_end')::date))
    INTO v_end
    FROM settlement_invoices s
   WHERE s.invoice_type = 'union_weekly_squareup'
     AND s.breakdown->>'union_id' = p_union_id::text;

  WITH invoice_eco AS NOT MATERIALIZED (
    -- Project the immutable issued invoice. Never rerun today's ECO terms or
    -- invent aggregate record IDs/rates for separately recorded activities.
    SELECT s.*, COALESCE(s.breakdown->'eco_version'='2'::jsonb
             AND e.parts=2 AND e.record_ids=2 AND e.cash_parts=1 AND e.tournament_parts=1 AND e.valid_parts
             AND jsonb_typeof(s.breakdown->'eco_amount')='number'
             AND CASE WHEN jsonb_typeof(s.breakdown->'eco_amount')='number'
                  THEN (s.breakdown->>'eco_amount')::numeric=e.component_amount END,false) AS recorded_eco_complete,
           e.cash_amount AS recorded_cash_eco_amount,
           e.tournament_amount AS recorded_tournament_eco_amount
      FROM settlement_invoices s
      CROSS JOIN LATERAL (
        SELECT count(*) AS parts, count(DISTINCT c.value->>'record_id') AS record_ids,
          count(*) FILTER(WHERE c.value->>'activity'='cash') AS cash_parts,
          count(*) FILTER(WHERE c.value->>'activity'='tournament') AS tournament_parts,
          bool_and(COALESCE(jsonb_typeof(c.value)='object'
            AND c.value->>'activity' IN('cash','tournament')
            AND jsonb_typeof(c.value->'enabled')='boolean'
            AND c.value->>'base_mode'='club_profit'
            AND jsonb_typeof(c.value->'base')='number'
            AND jsonb_typeof(c.value->'rate')='number'
            AND jsonb_typeof(c.value->'amount')='number'
            AND CASE WHEN jsonb_typeof(c.value->'amount')='number'
                 THEN (c.value->>'amount')::numeric=round((c.value->>'amount')::numeric,2) END
            AND CASE WHEN jsonb_typeof(c.value->'base')='number'
                 AND jsonb_typeof(c.value->'rate')='number' AND jsonb_typeof(c.value->'amount')='number'
                 AND jsonb_typeof(c.value->'enabled')='boolean'
                 THEN (c.value->>'rate')::numeric BETWEEN 0 AND 1
                  AND (c.value->>'amount')::numeric=CASE WHEN (c.value->>'enabled')::boolean
                   THEN round(-(c.value->>'base')::numeric*(c.value->>'rate')::numeric,2) ELSE 0 END END
            AND jsonb_typeof(c.value->'terms_id')='string'
            AND pg_input_is_valid(c.value->>'terms_id','uuid')
            AND jsonb_typeof(c.value->'record_id')='string'
            AND pg_input_is_valid(c.value->>'record_id','uuid')
            AND c.value->>'status'='recorded',false)) AS valid_parts,
          sum(CASE WHEN jsonb_typeof(c.value->'amount')='number' THEN (c.value->>'amount')::numeric END) AS component_amount,
          max(CASE WHEN c.value->>'activity'='cash' AND jsonb_typeof(c.value->'amount')='number' THEN (c.value->>'amount')::numeric END) AS cash_amount,
          max(CASE WHEN c.value->>'activity'='tournament' AND jsonb_typeof(c.value->'amount')='number' THEN (c.value->>'amount')::numeric END) AS tournament_amount
        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(s.breakdown->'eco_components')='array'
          THEN s.breakdown->'eco_components' ELSE '[]'::jsonb END)c(value)
      )e
     WHERE s.invoice_type='union_weekly_squareup' AND s.breakdown->>'union_id'=p_union_id::text
  ),
  clubs_in_union AS (
    -- Current members must show missing invoices. Former members keep their
    -- historical invoice under the union that issued it, after membership moves.
    SELECT c.id AS club_id, c.name AS club_name, c.code AS club_code, c.slug AS club_slug
      FROM clubs c
     WHERE EXISTS (SELECT 1 FROM union_clubs uc WHERE uc.club_id=c.id AND uc.union_id=p_union_id)
        OR EXISTS (SELECT 1 FROM settlement_invoices s WHERE s.club_id=c.id
          AND s.invoice_type='union_weekly_squareup'
          AND s.breakdown->>'union_id'=p_union_id::text
          AND (v_end IS NULL OR (s.breakdown->>'period_end')::date=v_end))
  ),
  period_invoices AS (
    SELECT DISTINCT ON (s.club_id) s.*
      FROM invoice_eco s
      JOIN clubs_in_union cu ON cu.club_id = s.club_id
     WHERE s.invoice_type = 'union_weekly_squareup'
       AND s.breakdown->>'union_id' = p_union_id::text
       AND (v_end IS NULL OR (s.breakdown->>'period_end')::date = v_end)
     ORDER BY s.club_id, s.created_at DESC
  ),
  board AS (
    SELECT cu.club_id, cu.club_name, cu.club_code, cu.club_slug,
           (i.id IS NULL OR i.status <> 'paid' OR coalesce(i.net_amount,0)=0 OR i.breakdown->>'paid_total' IS NOT NULL OR EXISTS(SELECT FROM public.accounting_received_payments r WHERE r.invoice_id=i.id)) AS payment_details_available,
           i.id                            AS invoice_id,
           (i.net_amount IS NOT NULL
             AND i.breakdown->>'rake_generated' IS NOT NULL
             AND i.breakdown->>'rakeback_due' IS NOT NULL
             AND i.breakdown->>'union_fee_kept' IS NOT NULL) AS snapshot_complete,
           COALESCE(i.status, 'missing')   AS status,
           i.created_at                    AS issued_at,
           i.due_at,
           -- The stored net_amount is unsigned; direction is in the breakdown. Sign it
           -- here so a union payout can never add to what the clubs owe.
           CASE i.breakdown->>'direction'
             WHEN 'union owes club' THEN -abs(COALESCE(i.net_amount, 0))
             WHEN 'club owes union' THEN abs(COALESCE(i.net_amount, 0))
             ELSE COALESCE(i.net_amount, 0) END AS amount,
           i.breakdown->>'direction'       AS direction,
           i.breakdown->'weekly_player_results' AS weekly_player_results,
           i.breakdown->'weekly_collection' AS weekly_collection,
           i.invoice_number,
           CASE WHEN pg_input_is_valid(i.breakdown->>'period_start', 'timestamptz')
                THEN (i.breakdown->>'period_start')::timestamptz END AS period_start_at,
           CASE WHEN pg_input_is_valid(i.breakdown->>'period_end', 'timestamptz')
                THEN (i.breakdown->>'period_end')::timestamptz END AS period_end_at,
           i.from_entity_type AS payer_type,
           CASE i.from_entity_type
             WHEN 'union' THEN (SELECT u.name FROM unions u WHERE u.id = CASE WHEN pg_input_is_valid(i.from_entity_id, 'uuid') THEN i.from_entity_id::uuid END)
             WHEN 'club' THEN (SELECT pc.name FROM clubs pc WHERE pc.id = CASE WHEN pg_input_is_valid(i.from_entity_id, 'uuid') THEN i.from_entity_id::uuid END)
           END AS payer_name,
           i.to_entity_type AS payee_type,
           CASE i.to_entity_type
             WHEN 'union' THEN (SELECT u.name FROM unions u WHERE u.id = CASE WHEN pg_input_is_valid(i.to_entity_id, 'uuid') THEN i.to_entity_id::uuid END)
             WHEN 'club' THEN (SELECT pc.name FROM clubs pc WHERE pc.id = CASE WHEN pg_input_is_valid(i.to_entity_id, 'uuid') THEN i.to_entity_id::uuid END)
           END AS payee_name,
           (cu.club_id = p_union_id) AS union_house,
           CASE WHEN jsonb_typeof(i.breakdown->'settled_in_chips') = 'number'
                THEN (i.breakdown->>'settled_in_chips')::numeric END AS settled_in_chips,
           CASE WHEN jsonb_typeof(i.breakdown->'player_pnl_net') = 'number'
                THEN (i.breakdown->>'player_pnl_net')::numeric END AS player_pnl_net,
           CASE WHEN jsonb_typeof(i.breakdown->'outstanding') = 'number'
                THEN (i.breakdown->>'outstanding')::numeric END AS stored_outstanding,
           (SELECT jsonb_agg(jsonb_build_object('invoice_number', cn.invoice_number,
                                                'amount', round(cn.net_amount, 2))
                             ORDER BY cn.created_at, cn.invoice_number)
              FROM settlement_invoices cn
             WHERE cn.adjusts_invoice_id = i.id
               AND cn.invoice_type = 'union_weekly_credit_note' AND ((i.breakdown->'weekly_collection'->>'version'='1') IS NOT TRUE OR cn.status IS DISTINCT FROM 'cancelled')) AS credit_notes,
           CASE WHEN i.breakdown->'weekly_collection'->>'version'='1' THEN greatest(round(abs(i.net_amount)-coalesce((SELECT sum(c.net_amount) FROM public.settlement_invoices c WHERE c.adjusts_invoice_id=i.id AND c.invoice_type='union_weekly_credit_note' AND c.status IS DISTINCT FROM 'cancelled'),0),2),0) WHEN i.id IS NOT NULL THEN public.fn_union_invoice_outstanding(i.id) END AS remaining_after_credits,
           EXISTS (SELECT 1 FROM accounting_invoice_deliveries d WHERE d.invoice_id = i.id) AS message_sent,
           (COALESCE((i.breakdown->>'paid_total')::numeric, 0) + (SELECT coalesce(sum(r.amount),0) FROM public.accounting_received_payments r WHERE r.invoice_id=i.id))     AS paid_total,
           COALESCE((i.breakdown->>'rake_generated')::numeric, 0) AS rake_generated,
           COALESCE((i.breakdown->>'rakeback_due')::numeric, 0)   AS rakeback_due,
           COALESCE((i.breakdown->>'union_fee_kept')::numeric, 0) AS union_fee_kept,
           COALESCE((i.breakdown->>'players_won')::numeric, 0)    AS players_won,
           COALESCE((i.breakdown->>'eco_amount')::numeric, 0)     AS eco_amount,
           COALESCE((i.breakdown->>'presettled')::numeric, 0)     AS presettled,
           CASE WHEN i.id IS NOT NULL THEN COALESCE(i.breakdown->'eco_version','1'::jsonb) END AS eco_version,
           CASE WHEN i.breakdown->'eco_version'='2'::jsonb THEN i.breakdown->'eco_components' END AS eco_components,
           COALESCE(i.recorded_eco_complete,false) AS eco_components_complete,
           CASE WHEN i.recorded_eco_complete THEN i.recorded_cash_eco_amount END AS cash_eco_amount,
           CASE WHEN i.recorded_eco_complete THEN i.recorded_tournament_eco_amount END AS tournament_eco_amount
      FROM clubs_in_union cu
      LEFT JOIN period_invoices i ON i.club_id = cu.club_id
  ),
  history AS (
    SELECT (s.breakdown->>'period_end')::date AS period_end,
           MIN((s.breakdown->>'period_start')::date) AS period_start,
           MIN(CASE WHEN pg_input_is_valid(s.breakdown->>'period_start', 'timestamptz')
                    THEN (s.breakdown->>'period_start')::timestamptz END) AS period_start_at,
           MAX(CASE WHEN pg_input_is_valid(s.breakdown->>'period_end', 'timestamptz')
                    THEN (s.breakdown->>'period_end')::timestamptz END) AS period_end_at,
           count(*)                                  AS clubs,
           round(SUM(CASE s.breakdown->>'direction' WHEN 'union owes club' THEN -abs(s.net_amount)
                          WHEN 'club owes union' THEN abs(s.net_amount) ELSE s.net_amount END), 2) AS total_amount,
           round(SUM(COALESCE((s.breakdown->>'rake_generated')::numeric, 0)), 2) AS rake_generated,
           round(SUM(COALESCE((s.breakdown->>'eco_amount')::numeric, 0)), 2)     AS eco_amount,
           bool_and(s.recorded_eco_complete) AS eco_components_complete,
           CASE WHEN bool_and(s.recorded_eco_complete) THEN round(SUM(s.recorded_cash_eco_amount),2) END AS cash_eco_amount,
           CASE WHEN bool_and(s.recorded_eco_complete) THEN round(SUM(s.recorded_tournament_eco_amount),2) END AS tournament_eco_amount,
           count(*) FILTER (WHERE s.status = 'paid')                             AS paid,
           count(*) FILTER (WHERE EXISTS (SELECT 1 FROM accounting_invoice_deliveries d WHERE d.invoice_id = s.id)) AS delivered
      FROM invoice_eco s
     WHERE s.invoice_type = 'union_weekly_squareup'
       AND s.breakdown->>'union_id' = p_union_id::text
       AND s.breakdown ? 'period_end'
     GROUP BY 1
     ORDER BY 1 DESC
     LIMIT v_hist
  )
  SELECT jsonb_build_object(
    'union_id', p_union_id,
    'union_name', (SELECT u.name FROM unions u WHERE u.id = p_union_id),
    'period_end', v_end,
    'period_start', (SELECT MIN((i.breakdown->>'period_start')::date) FROM period_invoices i),
    'period_start_at', (SELECT MIN(b.period_start_at) FROM board b),
    'period_end_at', (SELECT MAX(b.period_end_at) FROM board b),
    'totals', (SELECT jsonb_build_object(
                 'clubs',      count(*),
                 'issued',     count(*) FILTER (WHERE b.status <> 'missing'),
                 'missing',    count(*) FILTER (WHERE b.status = 'missing'),
                 'delivered',  count(*) FILTER (WHERE b.message_sent),
                 'paid',       count(*) FILTER (WHERE b.status = 'paid'),
                 'clubs_owe',  round(COALESCE(SUM(b.amount) FILTER (WHERE b.amount > 0), 0), 2),
                 'union_owes', round(COALESCE(SUM(-b.amount) FILTER (WHERE b.amount < 0), 0), 2),
                 'net',        round(COALESCE(SUM(b.amount), 0), 2),
                 'payment_details_available', coalesce(bool_and(b.payment_details_available),true), -- collected is what clubs paid the union; paid_out is what the union paid
                 -- clubs. A payout is never counted as collected (2026-12-14).
                 'collected', CASE WHEN coalesce(bool_and(b.payment_details_available),true) THEN round(COALESCE(SUM(b.paid_total) FILTER (WHERE b.amount > 0), 0), 2) END,
                 'paid_out', CASE WHEN coalesce(bool_and(b.payment_details_available),true) THEN round(COALESCE(SUM(b.paid_total) FILTER (WHERE b.amount < 0), 0), 2) END,
                 -- what is still out: the unpaid remainder, not the headline
                 'outstanding', CASE WHEN coalesce(bool_and(b.payment_details_available),true) THEN round(COALESCE(SUM(
                     GREATEST(COALESCE(b.remaining_after_credits, abs(b.amount)) - b.paid_total, 0))
                     FILTER (WHERE b.status NOT IN ('missing','cancelled')), 0), 2) END,
                 'rake_generated', round(COALESCE(SUM(b.rake_generated), 0), 2),
                 'eco_amount',     round(COALESCE(SUM(b.eco_amount), 0), 2),
                 'eco_components_complete',count(*)>0 AND bool_and(b.eco_components_complete),
                 'cash_eco_amount',CASE WHEN count(*)>0 AND bool_and(b.eco_components_complete) THEN round(SUM(b.cash_eco_amount),2) END,
                 'tournament_eco_amount',CASE WHEN count(*)>0 AND bool_and(b.eco_components_complete) THEN round(SUM(b.tournament_eco_amount),2) END)
                 FROM board b),
    'clubs', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'club_id', b.club_id, 'club_name', b.club_name,
               'club_code', b.club_code, 'club_slug', b.club_slug,
               'invoice_id', b.invoice_id, 'status', b.status, 'snapshot_complete', b.snapshot_complete,
               'issued_at', b.issued_at, 'due_at', b.due_at,
               'amount', round(b.amount, 2), 'direction', b.direction,
               'message_sent', b.message_sent,
               'payment_details_available', b.payment_details_available, 'paid_total', CASE WHEN b.payment_details_available THEN round(b.paid_total, 2) END,
               'outstanding', CASE WHEN b.payment_details_available THEN round(GREATEST(COALESCE(b.remaining_after_credits, abs(b.amount)) - b.paid_total, 0), 2) END,
               -- overdue is derived, never stored: a stored flag needs a job to
               -- maintain it, and a job that does not run leaves the row lying
               'overdue', (b.status NOT IN ('paid','missing','cancelled')
                           AND b.due_at IS NOT NULL AND b.due_at < now()),
               'rake_generated', round(b.rake_generated, 2),
               'rakeback_due', round(b.rakeback_due, 2),
               'union_fee_kept', round(b.union_fee_kept, 2),
               'players_won', round(b.players_won, 2),
               'weekly_player_results',b.weekly_player_results,
               'weekly_collection',b.weekly_collection,
               'invoice_number', b.invoice_number,
               'period_start_at', b.period_start_at, 'period_end_at', b.period_end_at,
               'payer_type', b.payer_type, 'payer_name', b.payer_name,
               'payee_type', b.payee_type, 'payee_name', b.payee_name,
               'union_house', b.union_house,
               'settled_in_chips', round(b.settled_in_chips, 2),
               'player_pnl_net', round(b.player_pnl_net, 2),
               'stored_outstanding', round(b.stored_outstanding, 2),
               'credit_notes', b.credit_notes,
               'remaining_after_credits', round(b.remaining_after_credits, 2),
               'eco_amount', round(b.eco_amount, 2),
               'eco_version',b.eco_version,'eco_components',b.eco_components,
               'eco_components_complete',b.eco_components_complete,
               'presettled', round(b.presettled, 2))
             ORDER BY (b.status = 'missing') DESC, b.amount DESC)
        FROM board b), '[]'::jsonb),
    'history', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'period_start', h.period_start, 'period_end', h.period_end,
               'period_start_at', h.period_start_at, 'period_end_at', h.period_end_at,
               'clubs', h.clubs, 'total_amount', h.total_amount,
               'rake_generated', h.rake_generated, 'eco_amount', h.eco_amount,
               'eco_components_complete',h.eco_components_complete,
               'cash_eco_amount',h.cash_eco_amount,'tournament_eco_amount',h.tournament_eco_amount,
               'paid', h.paid, 'delivered', h.delivered)
             ORDER BY h.period_end DESC)
        FROM history h), '[]'::jsonb),
    'generated_at', now()
  ) INTO v_out;

  RETURN v_out;
END;
$function$;

REVOKE ALL ON FUNCTION public.ca_union_statement_board(uuid,date,integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ca_union_statement_board(uuid,date,integer) TO authenticated, service_role;

-- @probe-for: public.ca_union_statement_board
-- Runs the new body as the Midway Union owner and checks that collected plus
-- paid out accounts for every recorded payment, then always unwinds.
DO $probe$
DECLARE v_union uuid := 'fade0000-0000-0000-0000-000000000001'; v_owner uuid; b jsonb;
BEGIN
  SELECT u.owner_id INTO v_owner FROM public.unions u WHERE u.id = v_union;
  IF v_owner IS NOT NULL THEN
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_owner::text, true);
    b := public.ca_union_statement_board(v_union, NULL, 2);
    IF (b->'totals'->>'payment_details_available')::boolean
       AND COALESCE((b#>>'{totals,collected}')::numeric, 0) + COALESCE((b#>>'{totals,paid_out}')::numeric, 0)
           <> (SELECT COALESCE(sum((c->>'paid_total')::numeric), 0) FROM jsonb_array_elements(b->'clubs') c) THEN
      RAISE EXCEPTION 'union board collected and paid out do not account for every payment' USING ERRCODE = 'P0002';
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(b->'clubs') c
                WHERE c->>'direction' = 'union owes club' AND (c->>'amount')::numeric > 0) THEN
      RAISE EXCEPTION 'union board shows a union payout as owed to the union' USING ERRCODE = 'P0002';
    END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
