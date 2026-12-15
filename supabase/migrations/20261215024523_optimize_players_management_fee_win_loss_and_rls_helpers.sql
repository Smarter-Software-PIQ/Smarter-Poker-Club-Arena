-- 20261215024523_optimize_players_management_fee_win_loss_and_rls_helpers.sql
--
-- Reserved by scripts/reserve-migration-version.sh on 2026-12-15 02:45:23 UTC.
--
-- ROOT-CAUSE PERFORMANCE FIX FOR PLAYERS MANAGEMENT & ROSTER-BACKED PAGES:
--   1. public.ca_club_member_fee_totals(uuid, date, date, uuid):
--      The standing rake-share CTE (`share`) previously scanned every lifetime
--      row in 4.4 GB / 21M-row public.rake_attributions for players in
--      smarter_private.player_rake_share_rules using non-covering
--      idx_rake_attributions_player_id (10,699 random disk reads -> 49.8s cold /
--      17.2s warm -> 8s PostgREST timeout on KINGS CLUB Player Management).
--      It also joined `bounds` after UNION ALL, preventing day >= from_day index
--      pushdown on ca_club_rake_daily_user, and evaluated `share` and
--      `tournament_share` twice without MATERIALIZED.
--      Fix: read whole UTC days strictly inside [effective_from, effective_until)
--      from public.ca_club_rake_daily_user (exact cent parity) and only boundary
--      partial UTC day(s) from public.rake_attributions; materialize `share` and
--      `tournament_share`; push day/user bounds into the daily rollup branches.
--   2. public.ca_club_members_win_loss(uuid, uuid[], text):
--      Previously invoked ca_club_roster_access, ca_club_member_jackpot_money,
--      and ca_club_member_tournament_money per user (up to 300+ queries per
--      100-player batch -> 1.35s-5.5s).
--      Fix: evaluate caller authorization, launch cutoff, jackpot totals (with
--      exact unknown-ownership/x-client-info semantics), and tournament chip_ledger
--      net in set-based queries once per call.
--   3. public.fn_can_read_club_member_data(uuid, uuid) &
--      public.fn_club_is_in_downline(uuid, uuid, uuid):
--      Evaluate fn_club_cashier_scope once via CASE instead of twice, and inline
--      the active-member predicate inside the recursive downline walk instead of
--      invoking nested SECURITY DEFINER fn_cashier_member_is_active on every hop.
--
-- @live-proof: (position('JOIN public.ca_club_rake_daily_user d' IN pg_get_functiondef('public.ca_club_member_fee_totals(uuid,date,date,uuid)'::regprocedure)) > 0 AND position('share AS MATERIALIZED' IN pg_get_functiondef('public.ca_club_member_fee_totals(uuid,date,date,uuid)'::regprocedure)) > 0 AND position('r.user_id = ANY(v_allowed_ids)' IN pg_get_functiondef('public.ca_club_members_win_loss(uuid,uuid[],text)'::regprocedure)) > 0 AND position('l.to_entity_id = ANY(v_allowed_ids)' IN pg_get_functiondef('public.ca_club_members_win_loss(uuid,uuid[],text)'::regprocedure)) > 0 AND position('CASE public.fn_club_cashier_scope(p_club_id)' IN pg_get_functiondef('public.fn_can_read_club_member_data(uuid,uuid)'::regprocedure)) > 0 AND position('fn_cashier_member_is_active' IN pg_get_functiondef('public.fn_club_is_in_downline(uuid,uuid,uuid)'::regprocedure)) = 0)

BEGIN;

SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

-- 1. Bounded, daily-rollup-backed ca_club_member_fee_totals
CREATE OR REPLACE FUNCTION public.ca_club_member_fee_totals(
  p_club_id uuid,
  p_from date DEFAULT NULL::date,
  p_to date DEFAULT NULL::date,
  p_user_id uuid DEFAULT NULL::uuid
)
 RETURNS TABLE(user_id uuid, cash_fees numeric, tournament_fees numeric, total_fees numeric)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH launch AS MATERIALIZED (
    SELECT public.fn_ca_launch_accounting_cutoff('club', p_club_id) AS cutoff
  ), bounds AS MATERIALIZED (
    SELECT greatest(coalesce(p_from, public.fn_ca_fee_counting_start()),
                    public.fn_ca_fee_counting_start()) AS from_day
  ), share AS MATERIALIZED (
    -- Whole UTC days strictly inside [effective_from, effective_until) already
    -- live in ca_club_rake_daily_user (same day key, same launch cutoff, same
    -- positive-rake filter), avoiding full-history scans of rake_attributions.
    SELECT r.club_id, r.from_user, r.to_user,
           d.day,
           round(d.rake_cents * r.share_bps / 10000.0)::bigint AS cents
      FROM smarter_private.player_rake_share_rules r
      CROSS JOIN bounds b
      JOIN public.ca_club_rake_daily_user d
        ON d.club_id = r.club_id
       AND d.user_id = r.from_user
       AND d.day >= greatest(
             b.from_day,
             CASE
               WHEN r.effective_from = (date_trunc('day', r.effective_from AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')
               THEN (r.effective_from AT TIME ZONE 'UTC')::date
               ELSE (r.effective_from AT TIME ZONE 'UTC')::date + 1
             END
           )
       AND (r.effective_until IS NULL OR d.day < (r.effective_until AT TIME ZONE 'UTC')::date)
       AND (p_to IS NULL OR d.day <= p_to)
     WHERE r.club_id = p_club_id
       AND (p_user_id IS NULL OR p_user_id IN (r.from_user, r.to_user))
       AND d.rake_cents > 0
    UNION ALL
    -- Leading partial UTC day when effective_from is not UTC midnight.
    SELECT r.club_id, r.from_user, r.to_user,
           (ra.created_at AT TIME ZONE 'UTC')::date AS day,
           round(sum(round(ra.rake_amount * 100)) * r.share_bps / 10000.0)::bigint AS cents
      FROM smarter_private.player_rake_share_rules r
      CROSS JOIN launch l
      CROSS JOIN bounds b
      JOIN public.rake_attributions ra
        ON ra.club_id = r.club_id
       AND ra.player_id = r.from_user
       AND ra.created_at >= r.effective_from
       AND ra.created_at < least(
             coalesce(r.effective_until, 'infinity'::timestamptz),
             ((((r.effective_from AT TIME ZONE 'UTC')::date + 1)::timestamp) AT TIME ZONE 'UTC')
           )
     WHERE r.club_id = p_club_id
       AND (p_user_id IS NULL OR p_user_id IN (r.from_user, r.to_user))
       AND r.effective_from > (date_trunc('day', r.effective_from AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')
       AND (r.effective_from AT TIME ZONE 'UTC')::date >= b.from_day
       AND (p_to IS NULL OR (r.effective_from AT TIME ZONE 'UTC')::date <= p_to)
       AND ra.rake_amount > 0
       AND (l.cutoff IS NULL OR EXISTS (
         SELECT 1 FROM public.rake_records rr
          WHERE rr.id = ra.rake_record_id
            AND rr.created_at IS NOT NULL
            AND isfinite(rr.created_at)
            AND rr.created_at >= l.cutoff))
     GROUP BY r.rule_key, r.club_id, r.from_user, r.to_user, r.share_bps, 4
    UNION ALL
    -- Trailing partial UTC day when effective_until is non-null, not UTC midnight,
    -- and falls on a later UTC day than effective_from.
    SELECT r.club_id, r.from_user, r.to_user,
           (ra.created_at AT TIME ZONE 'UTC')::date AS day,
           round(sum(round(ra.rake_amount * 100)) * r.share_bps / 10000.0)::bigint AS cents
      FROM smarter_private.player_rake_share_rules r
      CROSS JOIN launch l
      CROSS JOIN bounds b
      JOIN public.rake_attributions ra
        ON ra.club_id = r.club_id
       AND ra.player_id = r.from_user
       AND ra.created_at >= (((r.effective_until AT TIME ZONE 'UTC')::date::timestamp) AT TIME ZONE 'UTC')
       AND ra.created_at < r.effective_until
     WHERE r.club_id = p_club_id
       AND (p_user_id IS NULL OR p_user_id IN (r.from_user, r.to_user))
       AND r.effective_until IS NOT NULL
       AND r.effective_until > (date_trunc('day', r.effective_until AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')
       AND (r.effective_until AT TIME ZONE 'UTC')::date > (r.effective_from AT TIME ZONE 'UTC')::date
       AND (r.effective_until AT TIME ZONE 'UTC')::date >= b.from_day
       AND (p_to IS NULL OR (r.effective_until AT TIME ZONE 'UTC')::date <= p_to)
       AND ra.rake_amount > 0
       AND (l.cutoff IS NULL OR EXISTS (
         SELECT 1 FROM public.rake_records rr
          WHERE rr.id = ra.rake_record_id
            AND rr.created_at IS NOT NULL
            AND isfinite(rr.created_at)
            AND rr.created_at >= l.cutoff))
     GROUP BY r.rule_key, r.club_id, r.from_user, r.to_user, r.share_bps, 4
  ), cash AS (
    SELECT d.user_id AS uid, sum(d.rake_cents)::numeric / 100 AS fees
      FROM (
        SELECT du.user_id, du.rake_cents
          FROM public.ca_club_rake_daily_user du
          CROSS JOIN bounds b
         WHERE du.club_id = p_club_id
           AND du.day >= b.from_day
           AND (p_to IS NULL OR du.day <= p_to)
           AND (p_user_id IS NULL OR du.user_id = p_user_id)
        UNION ALL
        SELECT fr.user_id, -fr.amount_cents
          FROM smarter_private.player_fee_redemptions fr
          CROSS JOIN bounds b
         WHERE fr.club_id = p_club_id
           AND fr.effective_on >= b.from_day
           AND (p_to IS NULL OR fr.effective_on <= p_to)
           AND (p_user_id IS NULL OR fr.user_id = p_user_id)
        UNION ALL
        SELECT s.from_user, -s.cents
          FROM share s
         WHERE p_user_id IS NULL OR s.from_user = p_user_id
        UNION ALL
        SELECT s.to_user, s.cents
          FROM share s
         WHERE p_user_id IS NULL OR s.to_user = p_user_id
      ) d
     GROUP BY d.user_id
  ), tournament_share AS MATERIALIZED (
    -- All earned rake includes tournament entry/rebuy/add-on fee receipts.
    -- Round per rule and UTC day; identical cents leave and arrive.
    SELECT r.club_id, r.from_user, r.to_user,
           (s.charged_at AT TIME ZONE 'UTC')::date AS day,
           round(sum(s.rake_credit) * 100 * r.share_bps / 10000.0) / 100 AS fees
      FROM smarter_private.player_rake_share_rules r
      JOIN public.accounting_tournament_fee_sources s
        ON s.club_id = r.club_id
       AND s.player_id = r.from_user
       AND s.charged_at >= (r.tournament_effective_from::timestamp AT TIME ZONE 'UTC')
       AND (r.effective_until IS NULL OR s.charged_at < r.effective_until)
      CROSS JOIN bounds b
     WHERE r.club_id = p_club_id
       AND r.tournament_effective_from IS NOT NULL
       AND (p_user_id IS NULL OR p_user_id IN (r.from_user, r.to_user))
       AND (s.charged_at AT TIME ZONE 'UTC')::date >= b.from_day
       AND (p_to IS NULL OR (s.charged_at AT TIME ZONE 'UTC')::date <= p_to)
     GROUP BY r.rule_key, r.club_id, r.from_user, r.to_user, r.share_bps, 4
  ), mtt AS (
    SELECT t.user_id AS uid, sum(t.fees) AS fees
      FROM (
        SELECT td.user_id, td.fees
          FROM public.ca_club_member_tournament_fee_daily td
          CROSS JOIN bounds b
         WHERE td.club_id = p_club_id
           AND td.day >= b.from_day
           AND (p_to IS NULL OR td.day <= p_to)
           AND (p_user_id IS NULL OR td.user_id = p_user_id)
        UNION ALL
        SELECT ts.from_user, -ts.fees
          FROM tournament_share ts
         WHERE p_user_id IS NULL OR ts.from_user = p_user_id
        UNION ALL
        SELECT ts.to_user, ts.fees
          FROM tournament_share ts
         WHERE p_user_id IS NULL OR ts.to_user = p_user_id
      ) t
     GROUP BY t.user_id
  )
  SELECT coalesce(c.uid, m.uid),
         round(coalesce(c.fees, 0), 2),
         round(coalesce(m.fees, 0), 2),
         round(coalesce(c.fees, 0) + coalesce(m.fees, 0), 2)
    FROM cash c
    FULL JOIN mtt m ON m.uid = c.uid;
$function$;

-- 2. Set-based ca_club_members_win_loss (eliminates up to 300 N+1 queries per batch)
CREATE OR REPLACE FUNCTION public.ca_club_members_win_loss(
  p_club_id uuid,
  p_user_ids uuid[],
  p_period text DEFAULT 'overall'::text
)
 RETURNS TABLE(user_id uuid, cash numeric, mtt numeric, net numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_period text := lower(btrim(coalesce(p_period, 'overall')));
  v_chicago_today date := (now() AT TIME ZONE 'America/Chicago')::date;
  v_from date;
  v_start timestamptz;
  v_end timestamptz := (v_chicago_today + 1)::timestamp AT TIME ZONE 'America/Chicago';
  v_actor uuid := auth.uid();
  v_service boolean := coalesce(auth.role(), 'service_role') = 'service_role';
  v_cashier_scope text;
  v_is_staff boolean := false;
  v_is_agent boolean := false;
  v_allowed_ids uuid[];
  v_launch_cutoff timestamptz;
  v_allow_partial_unknown boolean := coalesce(
    (coalesce(nullif(current_setting('request.headers', true), ''), '{}')::jsonb
      ->> 'x-client-info') = 'club-arena-member-results/2',
    false
  );
  v_has_unknown_jackpot boolean := false;
BEGIN
  IF v_period NOT IN ('today', 'week', 'month', 'overall') THEN
    RAISE EXCEPTION 'Invalid win loss period' USING ERRCODE = '22023';
  END IF;
  IF coalesce(cardinality(p_user_ids), 0) > 100 THEN
    RAISE EXCEPTION 'At most 100 members per call' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.club_member_daily_facts_state WHERE singleton AND initialized) THEN
    RAISE EXCEPTION 'Member daily facts are not initialized';
  END IF;

  IF p_club_id IS NULL OR coalesce(cardinality(p_user_ids), 0) = 0 THEN
    RETURN;
  END IF;

  -- Resolve caller authority ONCE per batch instead of per requested member.
  IF v_service THEN
    v_is_staff := true;
  ELSIF v_actor IS NULL THEN
    RETURN;
  ELSE
    v_cashier_scope := coalesce(public.fn_club_cashier_scope(p_club_id), 'none');
    IF v_cashier_scope <> 'downline' THEN
      v_is_staff :=
        EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = v_actor AND coalesce(p.is_admin, false))
        OR coalesce(public.fn_is_union_overseer(p_club_id, v_actor), false)
        OR EXISTS (
          SELECT 1 FROM public.club_members actor
           WHERE actor.user_id = v_actor
             AND actor.club_id = p_club_id
             AND actor.role IN ('owner', 'co_owner', 'admin')
             AND coalesce(actor.status, 'approved') IN ('active', 'approved')
        );
    END IF;
    IF NOT v_is_staff THEN
      v_is_agent := EXISTS (
        SELECT 1 FROM public.club_members actor
         WHERE actor.user_id = v_actor
           AND actor.club_id = p_club_id
           AND actor.role IN ('super_agent', 'agent', 'sub_agent')
           AND coalesce(actor.status, 'approved') IN ('active', 'approved')
      );
    END IF;
  END IF;

  IF NOT v_is_staff AND NOT v_is_agent THEN
    RETURN;
  END IF;

  IF v_is_staff THEN
    SELECT coalesce(array_agg(DISTINCT cm.user_id), ARRAY[]::uuid[])
      INTO v_allowed_ids
      FROM public.club_members cm
     WHERE cm.club_id = p_club_id
       AND cm.user_id = ANY(p_user_ids)
       AND coalesce(cm.status, 'approved') IN ('active', 'approved');
  ELSE
    WITH RECURSIVE asked AS MATERIALIZED (
      SELECT DISTINCT cm.user_id AS uid
        FROM public.club_members cm
       WHERE cm.club_id = p_club_id
         AND cm.user_id = ANY(p_user_ids)
         AND coalesce(cm.status, 'approved') IN ('active', 'approved')
    ), edges AS MATERIALIZED (
      SELECT cm.agent_id AS parent, cm.user_id AS child
        FROM public.club_members cm
       WHERE cm.club_id = p_club_id
         AND cm.agent_id IS NOT NULL
         AND cm.agent_id <> cm.user_id
         AND coalesce(cm.status, 'approved') IN ('active', 'approved')
    ), tree(child, depth, path) AS (
      SELECT e.child, 1, ARRAY[v_actor, e.child]
        FROM edges e
       WHERE e.parent = v_actor
      UNION ALL
      SELECT e.child, t.depth + 1, t.path || e.child
        FROM tree t
        JOIN edges e ON e.parent = t.child
       WHERE t.depth < 20
         AND NOT e.child = ANY(t.path)
    ), visible_set AS MATERIALIZED (
      SELECT v_actor AS uid
      UNION
      SELECT t.child AS uid FROM tree t
    )
    SELECT coalesce(array_agg(a.uid), ARRAY[]::uuid[])
      INTO v_allowed_ids
      FROM asked a
      JOIN visible_set vs ON vs.uid = a.uid
     WHERE v_cashier_scope <> 'downline'
        OR public.fn_can_read_club_member_data(p_club_id, a.uid);
  END IF;

  IF coalesce(cardinality(v_allowed_ids), 0) = 0 THEN
    RETURN;
  END IF;

  -- Every period except Overall begins at 12:00 AM Chicago.
  v_from := CASE v_period
    WHEN 'today' THEN v_chicago_today
    WHEN 'week' THEN date_trunc('week', v_chicago_today::timestamp)::date
    WHEN 'month' THEN date_trunc('month', v_chicago_today::timestamp)::date
    ELSE NULL END;
  v_start := v_from::timestamp AT TIME ZONE 'America/Chicago';
  v_launch_cutoff := public.fn_ca_launch_accounting_cutoff('club', p_club_id);

  IF NOT v_allow_partial_unknown THEN
    SELECT EXISTS (
      SELECT 1
        FROM public.ca_paid_jackpot_reporting r
       WHERE r.user_id = ANY(v_allowed_ids)
         AND r.amount > 0
         AND NOT r.display_only
         AND r.club_id IS NULL
         AND (v_from IS NULL OR r.created_at >= v_start)
         AND (v_from IS NULL OR r.created_at < v_end)
         AND (v_launch_cutoff IS NULL
              OR (r.created_at IS NOT NULL AND isfinite(r.created_at) AND r.created_at >= v_launch_cutoff))
    ) INTO v_has_unknown_jackpot;
    IF v_has_unknown_jackpot THEN
      RAISE EXCEPTION 'Paid jackpot ownership evidence is unavailable' USING ERRCODE = '55000';
    END IF;
  END IF;

  RETURN QUERY
  WITH jackpot AS MATERIALIZED (
    SELECT r.user_id AS uid,
           CASE
             WHEN count(*) FILTER (WHERE r.club_id IS NULL) > 0 THEN NULL::numeric
             ELSE coalesce(sum(r.amount) FILTER (WHERE r.club_id = p_club_id), 0)
           END AS jp_net
      FROM public.ca_paid_jackpot_reporting r
     WHERE r.user_id = ANY(v_allowed_ids)
       AND r.amount > 0
       AND NOT r.display_only
       AND (r.club_id = p_club_id OR r.club_id IS NULL)
       AND (v_from IS NULL OR r.created_at >= v_start)
       AND (v_from IS NULL OR r.created_at < v_end)
       AND (v_launch_cutoff IS NULL
            OR (r.created_at IS NOT NULL AND isfinite(r.created_at) AND r.created_at >= v_launch_cutoff))
     GROUP BY r.user_id
  ), cash AS MATERIALIZED (
    SELECT c.user_id AS uid,
           CASE
             WHEN j.uid IS NOT NULL AND j.jp_net IS NULL THEN NULL::numeric
             ELSE c.cash_net + coalesce(j.jp_net, 0)
           END AS cash_net
      FROM public.ca_club_members_cash_window(
        p_club_id,
        v_allowed_ids,
        v_from,
        CASE WHEN v_from IS NULL THEN NULL ELSE v_chicago_today + 1 END
      ) c
      LEFT JOIN jackpot j ON j.uid = c.user_id
  ), mtt_legs AS (
    SELECT l.to_entity_id AS uid, l.amount AS signed
      FROM public.chip_ledger l
     WHERE l.club_id = p_club_id
       AND l.to_entity_id = ANY(v_allowed_ids)
       AND l.to_type = 'player_wallet'
       AND l.from_type = 'prize_liability'
       AND l.tournament_id IS NOT NULL
       AND l.status = 'posted'
       AND (v_from IS NULL OR l.created_at >= v_start)
       AND (v_period <> 'today' OR l.created_at < v_end)
    UNION ALL
    SELECT l.from_entity_id AS uid, -l.amount AS signed
      FROM public.chip_ledger l
     WHERE l.club_id = p_club_id
       AND l.from_entity_id = ANY(v_allowed_ids)
       AND l.from_type = 'player_wallet'
       AND l.to_type = 'prize_liability'
       AND l.tournament_id IS NOT NULL
       AND l.status = 'posted'
       AND (v_from IS NULL OR l.created_at >= v_start)
       AND (v_period <> 'today' OR l.created_at < v_end)
  ), mtt AS MATERIALIZED (
    SELECT leg.uid, coalesce(sum(leg.signed), 0) AS mtt_net
      FROM mtt_legs leg
     GROUP BY leg.uid
  )
  SELECT c.uid,
         round(c.cash_net, 2),
         round(coalesce(m.mtt_net, 0), 2),
         round(c.cash_net + coalesce(m.mtt_net, 0), 2)
    FROM cash c
    LEFT JOIN mtt m ON m.uid = c.uid;
END;
$function$;

REVOKE ALL ON FUNCTION public.ca_club_members_win_loss(uuid, uuid[], text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ca_club_members_win_loss(uuid, uuid[], text) TO service_role;

-- 3. Inlined-active-check fn_club_is_in_downline
CREATE OR REPLACE FUNCTION public.fn_club_is_in_downline(
  p_club_id uuid,
  p_upline_user_id uuid,
  p_member_user_id uuid
)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH RECURSIVE chain(parent, depth, path) AS (
    SELECT m.agent_id, 1, ARRAY[m.user_id]
      FROM public.club_members m
     WHERE m.club_id = p_club_id
       AND m.user_id = p_member_user_id
       AND m.agent_id IS NOT NULL
       AND p_upline_user_id IS NOT NULL
       AND p_member_user_id IS NOT NULL
       AND p_upline_user_id <> p_member_user_id
       AND coalesce(m.status, 'active') IN ('active', 'approved')
       AND NOT EXISTS (
         SELECT 1 FROM public.profiles p
          WHERE p.id = m.user_id AND p.status = 'deleted'
       )
       AND (
         coalesce(m.role, 'player') NOT IN ('super_agent', 'agent', 'sub_agent')
         OR EXISTS (
           SELECT 1 FROM public.agents a
            WHERE a.club_id = m.club_id
              AND a.user_id = m.user_id
              AND a.status = 'active'
         )
       )
    UNION ALL
    SELECT m.agent_id, c.depth + 1, c.path || m.user_id
      FROM chain c
      JOIN public.club_members m
        ON m.club_id = p_club_id
       AND m.user_id = c.parent
     WHERE c.depth < 20
       AND m.agent_id IS NOT NULL
       AND NOT m.user_id = ANY(c.path)
       AND coalesce(m.status, 'active') IN ('active', 'approved')
       AND NOT EXISTS (
         SELECT 1 FROM public.profiles p
          WHERE p.id = m.user_id AND p.status = 'deleted'
       )
       AND (
         coalesce(m.role, 'player') NOT IN ('super_agent', 'agent', 'sub_agent')
         OR EXISTS (
           SELECT 1 FROM public.agents a
            WHERE a.club_id = m.club_id
              AND a.user_id = m.user_id
              AND a.status = 'active'
         )
       )
  )
  SELECT EXISTS (SELECT 1 FROM chain WHERE parent = p_upline_user_id);
$function$;

REVOKE ALL ON FUNCTION public.fn_club_is_in_downline(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_club_is_in_downline(uuid, uuid, uuid) TO service_role;

-- 4. Single-scope fn_can_read_club_member_data
CREATE OR REPLACE FUNCTION public.fn_can_read_club_member_data(p_club_id uuid, p_user_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT auth.uid() IS NOT NULL
     AND (
       p_user_id = auth.uid()
       OR CASE public.fn_club_cashier_scope(p_club_id)
            WHEN 'all' THEN true
            WHEN 'downline' THEN public.fn_club_is_in_downline(p_club_id, auth.uid(), p_user_id)
            ELSE false
          END
     );
$function$;

REVOKE ALL ON FUNCTION public.fn_can_read_club_member_data(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_can_read_club_member_data(uuid, uuid) TO authenticated, service_role;

-- Exercise all four redefined readers inside a rolled-back subtransaction before commit.
-- @probe-for: public.ca_club_members_win_loss
DO $probe$
BEGIN
  PERFORM public.ca_club_member_fee_totals('a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid);
  BEGIN
    PERFORM public.ca_club_members_win_loss('a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid, ARRAY[]::uuid[], 'overall');
  EXCEPTION WHEN raise_exception THEN
    -- An empty schema-only rehearsal DB has no club_member_daily_facts_state row;
    -- live production has singleton=true, initialized=true and returns 0 rows cleanly.
    IF SQLERRM <> 'Member daily facts are not initialized' THEN RAISE; END IF;
  END;
  PERFORM public.fn_can_read_club_member_data('a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid, '00000000-0000-0000-0000-000000000000'::uuid);
  PERFORM public.fn_club_is_in_downline('a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid, '00000000-0000-0000-0000-000000000001'::uuid, '00000000-0000-0000-0000-000000000002'::uuid);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
