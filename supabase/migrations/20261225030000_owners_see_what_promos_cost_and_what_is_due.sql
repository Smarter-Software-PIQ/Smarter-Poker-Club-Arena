-- Owners could see how many promo chips were given, but not what came of them:
-- fees paid, chips returned, promo money cashed out, or who became a depositor.
-- Promo cashouts due on the 15th were spread through the ordinary queue.
--
-- fees_paid is every fee those players paid in the window. It is not a claim
-- that the promo caused it. Humans only. Every read is bounded by the clubs'
-- promo players or their pending requests; no ledger is scanned.
--
-- @replaces-md5: public.fn_ca_promo_roi_summary(text,uuid,integer)=c6319d34ff24b7713785ad1d8eeb01e6
-- @replaces-md5: public.fn_ca_promo_send_rule_notices(integer)=21847ba1413b2bc34561ee1ffd79e0d5
-- @live-proof: to_regprocedure('public.fn_ca_promo_cashouts_due(uuid)') IS NOT NULL AND position('fn_ca_promo_send_weekly_reports' in (SELECT prosrc FROM pg_proc WHERE oid = to_regprocedure('public.fn_ca_promo_send_rule_notices(integer)'))) > 0

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

ALTER TABLE public.ca_promo_rule_notices DROP CONSTRAINT IF EXISTS ca_promo_rule_notices_kind_check;
ALTER TABLE public.ca_promo_rule_notices ADD CONSTRAINT ca_promo_rule_notices_kind_check
  CHECK (kind IN ('idle_7d', 'idle_48h', 'can_cash_out', 'payout_due', 'weekly_report')) NOT VALID;
ALTER TABLE public.ca_promo_rule_notices VALIDATE CONSTRAINT ca_promo_rule_notices_kind_check;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_report_figures(p_club_ids uuid[], p_since timestamptz)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH wallet AS MATERIALIZED (
    SELECT g.club_id, g.user_id, min(g.granted_at) AS first_promo,
           COALESCE(sum(g.amount) FILTER (WHERE g.granted_at >= p_since), 0) AS given
      FROM public.ca_promo_play_through_grants g
      JOIN public.profiles p ON p.id = g.user_id AND NOT COALESCE(p.is_horse, false)
     WHERE g.club_id = ANY (p_club_ids)
     GROUP BY g.club_id, g.user_id
  ), active AS (
    SELECT * FROM wallet WHERE given > 0
  ), fees AS (
    SELECT round(COALESCE(sum(u.rake_cents), 0)::numeric / 100.0, 2) AS paid
      FROM active a
      JOIN public.ca_club_rake_daily_user u ON u.club_id = a.club_id AND u.user_id = a.user_id
     WHERE u.day >= (p_since AT TIME ZONE 'America/Chicago')::date
  ), returned AS (
    SELECT round(COALESCE(sum(l.amount), 0), 2) AS amount
      FROM wallet w
      JOIN public.chip_ledger l ON l.club_id = w.club_id AND l.from_entity_id = w.user_id
     WHERE l.created_at >= p_since AND l.from_type = 'player_wallet' AND l.amount > 0
       AND COALESCE(l.status, 'posted') = 'posted'
       AND ((l.to_type = 'promo_wallet' AND l.category IN ('reversal', 'club_bank_claim'))
         OR (l.to_type = 'union_wallet' AND l.category = 'reversal'))
  ), cashed AS (
    SELECT round(COALESCE(sum(cr.amount), 0), 2) AS amount
      FROM wallet w
      JOIN public.cashout_requests cr ON cr.club_id = w.club_id AND cr.player_id = w.user_id
     WHERE cr.status = 'approved' AND cr.payout_opens_at IS NOT NULL
       AND COALESCE(cr.completed_at, cr.updated_at, cr.created_at) >= p_since
  ), first_deposit AS MATERIALIZED (
    -- The first deposit ever came after the first promo chips, inside the window.
    -- Worked out first: the depositor rule below then runs for these few only,
    -- never for every player of the club.
    SELECT w.club_id, w.user_id
      FROM wallet w
      JOIN LATERAL (
        SELECT l.created_at AS at FROM public.chip_ledger l
         WHERE l.club_id = w.club_id AND l.to_entity_id = w.user_id AND l.to_type = 'player_wallet'
           AND l.category IN ('agent_send', 'club_bank_send', 'deposit', 'buyin_deposit')
           AND l.amount > 0 AND COALESCE(l.status, 'posted') = 'posted'
         ORDER BY l.created_at LIMIT 1) d ON d.at > w.first_promo AND d.at >= p_since
  ), depositor AS (
    -- And he counts as a depositor today (25 chips that stayed).
    SELECT count(DISTINCT f.user_id) AS n
      FROM first_deposit f
     WHERE NOT public.fn_ca_is_promo_only_player(f.club_id, f.user_id)
  )
  SELECT jsonb_build_object(
    'promo_players', (SELECT count(DISTINCT user_id) FROM active),
    'promo_given', (SELECT round(COALESCE(sum(given), 0), 2) FROM active),
    'fees_paid', (SELECT paid FROM fees),
    'returned_to_fund', (SELECT amount FROM returned),
    'promo_cashed_out', (SELECT amount FROM cashed),
    'became_depositors', (SELECT n FROM depositor));
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_roi_summary(
  p_scope_type text,
  p_scope_id uuid,
  p_days integer DEFAULT 30
)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_days integer := LEAST(GREATEST(COALESCE(p_days, 30), 1), 365);
  v_since timestamptz := clock_timestamp() - make_interval(days => v_days);
  v_club_ids uuid[];
  v_buckets jsonb := '[]'::jsonb;
  v_total_granted numeric := 0;
  v_total_cashouts_approved numeric := 0;
  v_net_cashout_ratio numeric := 0;
  v_figures jsonb := '{}'::jsonb;
BEGIN
  -- PROMO_P2_OPERATOR_RISK_20261221
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_signed_in');
  END IF;
  IF p_scope_id IS NULL OR p_scope_type IS NULL OR p_scope_type NOT IN ('club', 'union') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_scope');
  END IF;
  IF p_scope_type = 'club' AND NOT public.fn_ca_is_club_staff(p_scope_id, v_uid) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_authorized');
  END IF;
  IF p_scope_type = 'union' AND NOT public.fn_is_union_operator(p_scope_id, v_uid) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_authorized');
  END IF;

  IF p_scope_type = 'club' THEN
    SELECT array_agg(c.id) INTO v_club_ids FROM public.clubs c WHERE c.id = p_scope_id;
  ELSE
    SELECT array_agg(DISTINCT c.id)
      INTO v_club_ids
      FROM public.clubs c
     WHERE c.union_id = p_scope_id
        OR EXISTS (
          SELECT 1 FROM public.union_clubs uc
           WHERE uc.union_id = p_scope_id AND uc.club_id = c.id
        );
  END IF;

  IF v_club_ids IS NOT NULL AND cardinality(v_club_ids) > 0 THEN
    WITH all_buckets(bucket, sort_order) AS (
      VALUES
        ('freeroll', 1),
        ('leaderboard', 2),
        ('wheel_arcade', 3),
        ('promo_ticket', 4),
        ('club_union_promo', 5),
        ('agent_promo', 6)
    ),
    classified AS (
      SELECT
        CASE
          WHEN g.source_ref LIKE 'freeroll%' THEN 'freeroll'
          WHEN g.source_ref LIKE 'leaderboard%' THEN 'leaderboard'
          WHEN g.source_kind = 'wheel_prize' THEN 'wheel_arcade'
          WHEN g.source_kind IN ('promo_ticket_prize', 'promo_ticket_redeem') THEN 'promo_ticket'
          WHEN g.source_kind = 'agent_promo' THEN 'agent_promo'
          ELSE 'club_union_promo'
        END AS bucket,
        g.user_id,
        g.amount,
        g.remaining,
        g.multiplier,
        COALESCE((to_jsonb(g) ->> 'fee_target')::numeric, round(g.amount * g.multiplier, 4)) AS fee_target,
        g.closed_at,
        g.close_reason
        FROM public.ca_promo_play_through_grants g
        LEFT JOIN public.profiles p ON p.id = g.user_id
       WHERE g.club_id = ANY(v_club_ids)
         AND g.granted_at >= v_since
         AND COALESCE((to_jsonb(p) ->> 'is_horse')::boolean, false) = false
    ),
    agg AS (
      SELECT
        ab.bucket,
        ab.sort_order,
        round(COALESCE(sum(c.amount), 0), 2) AS granted,
        round(COALESCE(sum(c.remaining) FILTER (WHERE c.closed_at IS NULL), 0), 2) AS open_locked,
        round(COALESCE(sum(c.amount) FILTER (WHERE c.close_reason IN ('met', 'override')), 0), 2) AS unlocked,
        round(COALESCE(sum(c.amount) FILTER (WHERE c.close_reason IN ('expired', 'returned', 'left_club')), 0), 2) AS expired_reclaimed,
        round(COALESCE(sum(c.amount) FILTER (WHERE c.close_reason = 'spent'), 0), 2) AS spent,
        round(COALESCE(sum(c.fee_target), 0), 2) AS estimated_fee_target,
        count(DISTINCT c.user_id)::integer AS human_players
        FROM all_buckets ab
        LEFT JOIN classified c ON c.bucket = ab.bucket
       GROUP BY ab.bucket, ab.sort_order
    )
    SELECT
      COALESCE(jsonb_agg(
        jsonb_build_object(
          'bucket', a.bucket,
          'granted', a.granted,
          'open_locked', a.open_locked,
          'unlocked', a.unlocked,
          'expired_reclaimed', a.expired_reclaimed,
          'spent', a.spent,
          'estimated_fee_target', a.estimated_fee_target,
          'human_players', a.human_players
        ) ORDER BY a.sort_order
      ), '[]'::jsonb),
      round(COALESCE(sum(a.granted), 0), 2)
      INTO v_buckets, v_total_granted
      FROM agg a;

    SELECT round(COALESCE(sum(cr.amount), 0), 2)
      INTO v_total_cashouts_approved
      FROM public.cashout_requests cr
      LEFT JOIN public.profiles p ON p.id = cr.player_id
     WHERE cr.club_id = ANY(v_club_ids)
       AND cr.status = 'approved'
       AND COALESCE(cr.completed_at, cr.updated_at, cr.created_at) >= v_since
       AND COALESCE((to_jsonb(p) ->> 'is_horse')::boolean, false) = false;

    v_figures := public.fn_ca_promo_report_figures(v_club_ids, v_since);

    IF v_total_granted > 0 THEN
      v_net_cashout_ratio := round(v_total_cashouts_approved / v_total_granted, 4);
    ELSE
      v_net_cashout_ratio := 0;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'contract', 'promo_roi_summary.v1',
    'scope_type', p_scope_type,
    'scope_id', p_scope_id,
    'days', v_days,
    'buckets', v_buckets,
    'total_granted', v_total_granted,
    'total_cashouts_approved', v_total_cashouts_approved,
    'net_cashout_ratio', v_net_cashout_ratio
  ) || v_figures;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_cashouts_due(p_club_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_rows jsonb;
  v_count integer;
  v_total numeric;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_signed_in');
  END IF;
  IF p_club_id IS NULL OR public.fn_ca_is_club_staff(p_club_id, v_uid) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_authorized');
  END IF;
  SELECT count(*), round(COALESCE(sum(cr.amount), 0), 2) INTO v_count, v_total
    FROM public.cashout_requests cr
   WHERE cr.club_id = p_club_id AND cr.status = 'pending' AND cr.payout_opens_at IS NOT NULL;
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'cashout_id', d.id, 'player_id', d.player_id,
           'player_name', public.fn_notify_display_name(d.player_id),
           'amount', round(d.amount, 2), 'requested_at', d.created_at,
           'payout_opens_at', d.payout_opens_at,
           'linked_signals', COALESCE(public.fn_ca_promo_cluster_matches(d.player_id) -> 'signals', '[]'::jsonb)
         ) ORDER BY d.payout_opens_at, d.created_at, d.id), '[]'::jsonb)
    INTO v_rows
    FROM (SELECT cr.* FROM public.cashout_requests cr
           WHERE cr.club_id = p_club_id AND cr.status = 'pending' AND cr.payout_opens_at IS NOT NULL
           ORDER BY cr.payout_opens_at, cr.created_at, cr.id LIMIT 100) d;
  RETURN jsonb_build_object('ok', true, 'contract', 'promo_cashouts_due.v1', 'club_id', p_club_id,
    'count', v_count, 'total', v_total, 'requests', v_rows);
END;
$function$;

-- One report a club and week, to the owner, when humans received promo chips.
CREATE OR REPLACE FUNCTION public.fn_ca_promo_send_weekly_reports(p_limit integer DEFAULT 5, p_now timestamptz DEFAULT clock_timestamp())
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_local timestamp := p_now AT TIME ZONE 'America/Chicago';
  v_since timestamptz := p_now - interval '7 days';
  v_sent integer := 0;
  v_id uuid;
  f jsonb;
  r record;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'service_role_required' USING ERRCODE = '42501';
  END IF;
  IF EXTRACT(isodow FROM v_local) <> 1 OR EXTRACT(hour FROM v_local) < 9 THEN
    RETURN 0;
  END IF;
  FOR r IN
    SELECT c.id, c.owner_id, COALESCE(NULLIF(btrim(c.name), ''), 'Your Club') AS name
      FROM public.clubs c
     WHERE c.owner_id IS NOT NULL
       AND c.id IN (SELECT g.club_id FROM public.ca_promo_play_through_grants g
                      JOIN public.profiles p ON p.id = g.user_id AND NOT COALESCE(p.is_horse, false)
                     WHERE g.granted_at >= v_since AND g.granted_at < p_now)
       AND NOT EXISTS (SELECT 1 FROM public.ca_promo_rule_notices n
                        WHERE n.kind = 'weekly_report' AND n.subject = c.id || ':' || v_local::date)
     ORDER BY c.id
     LIMIT LEAST(GREATEST(COALESCE(p_limit, 5), 1), 25)
  LOOP
    v_id := gen_random_uuid();
    INSERT INTO public.ca_promo_rule_notices (kind, subject, user_id, notification_id)
    VALUES ('weekly_report', r.id || ':' || v_local::date, r.owner_id, v_id) ON CONFLICT DO NOTHING;
    CONTINUE WHEN NOT FOUND;
    f := public.fn_ca_promo_report_figures(ARRAY[r.id], v_since);
    INSERT INTO public.notifications (id, user_id, type, title, message, link, action_url, data)
    VALUES (v_id, r.owner_id, 'promo_weekly_report', 'Your Weekly Promo Report',
      r.name || ' Last 7 Days: ' || trim(to_char((f ->> 'promo_given')::numeric, 'FM999,999,990.00')) || ' Promo Chips To '
        || (f ->> 'promo_players') || CASE WHEN f ->> 'promo_players' = '1' THEN ' Player' ELSE ' Players' END
        || '. Fees They Paid: ' || trim(to_char((f ->> 'fees_paid')::numeric, 'FM999,999,990.00'))
        || '. Returned: ' || trim(to_char((f ->> 'returned_to_fund')::numeric, 'FM999,999,990.00'))
        || '. Promo Cashed Out: ' || trim(to_char((f ->> 'promo_cashed_out')::numeric, 'FM999,999,990.00'))
        || '. New Depositors: ' || (f ->> 'became_depositors') || '.',
      '/hub/club-arena/clubs/' || r.id || '/settings', '/hub/club-arena/clubs/' || r.id || '/settings',
      f || jsonb_build_object('club_id', r.id, 'since', v_since));
    v_sent := v_sent + 1;
  END LOOP;
  RETURN v_sent;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_send_rule_notices(p_limit integer DEFAULT 50)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_now timestamptz := clock_timestamp();
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200);
  v_days integer;
  v_from timestamptz;
  v_age integer;
  v_day integer;
  v_local timestamp := v_now AT TIME ZONE 'America/Chicago';
  v_id uuid;
  v_idle integer := 0;
  v_ready integer := 0;
  v_due integer := 0;
  v_weekly integer := 0;
  r record;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'service_role_required' USING ERRCODE = '42501';
  END IF;
  SELECT s.promo_only_profit_inactivity_days, s.profit_inactivity_counts_from,
         s.promo_only_min_account_age_days, s.promo_only_payout_day_of_month
    INTO v_days, v_from, v_age, v_day FROM public.ca_promo_only_policy s WHERE s.id;
  IF v_days IS NULL OR v_from IS NULL THEN
    RETURN jsonb_build_object('skipped', 'no_policy');
  END IF;

  -- 1. Locked winnings that will go back for inactivity: 7 days ahead, then 48 hours.
  --    The deadline is the one fn_ca_promo_expire_inactive_profits uses.
  IF v_now >= v_from + make_interval(days => v_days - 7) THEN
    FOR r IN
      WITH held AS MATERIALIZED (
        SELECT c.club_id, c.user_id, round(sum(c.amount), 2) AS amount, max(g.granted_at) AS granted_at
          FROM public.ca_promo_profit_custody c
          JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id AND w.unlocked_at IS NULL
          JOIN public.ca_promo_play_through_grants g ON g.id = c.grant_id
          JOIN public.profiles p ON p.id = c.user_id AND NOT COALESCE(p.is_horse, false)
         WHERE c.amount > 0
           AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id)
         GROUP BY c.club_id, c.user_id
        HAVING bool_and(c.kind = 'player_wallet' AND g.club_id = c.club_id)
      ), due AS (
        SELECT h.*, GREATEST(v_from, h.granted_at, spent.at, received.at) + make_interval(days => v_days) AS due_at
          FROM held h
          LEFT JOIN LATERAL (
            SELECT l.created_at AS at FROM public.chip_ledger l
             WHERE l.club_id = h.club_id AND l.from_entity_id = h.user_id AND l.from_type = 'player_wallet'
             ORDER BY l.created_at DESC LIMIT 1) spent ON true
          LEFT JOIN LATERAL (
            SELECT l.created_at AS at FROM public.chip_ledger l
             WHERE l.club_id = h.club_id AND l.to_entity_id = h.user_id AND l.to_type = 'player_wallet'
             ORDER BY l.created_at DESC LIMIT 1) received ON true
      )
      SELECT d.*, CASE WHEN d.due_at <= v_now + interval '48 hours' THEN 'idle_48h' ELSE 'idle_7d' END AS kind
        FROM due d
       WHERE d.due_at > v_now AND d.due_at <= v_now + interval '7 days'
         AND public.fn_ca_is_promo_only_player(d.club_id, d.user_id)
         AND NOT EXISTS (
           SELECT 1 FROM public.ca_promo_rule_notices n
            WHERE n.kind = CASE WHEN d.due_at <= v_now + interval '48 hours' THEN 'idle_48h' ELSE 'idle_7d' END
              AND n.subject = d.club_id || ':' || d.user_id || ':' || d.due_at::date)
       ORDER BY d.due_at LIMIT v_limit
    LOOP
      v_id := gen_random_uuid();
      INSERT INTO public.ca_promo_rule_notices (kind, subject, user_id, notification_id)
      VALUES (r.kind, r.club_id || ':' || r.user_id || ':' || r.due_at::date, r.user_id, v_id)
      ON CONFLICT DO NOTHING;
      CONTINUE WHEN NOT FOUND;
      INSERT INTO public.notifications (id, user_id, type, title, message, link, action_url, data)
      VALUES (v_id, r.user_id, 'promo_play_through',
        CASE r.kind WHEN 'idle_48h' THEN 'Promo Winnings Go Back Within 48 Hours' ELSE 'Promo Winnings Go Back In 7 Days' END,
        trim(to_char(r.amount, 'FM999,999,990.00')) || ' Locked Promo Winnings Go Back On '
          || trim(to_char(r.due_at AT TIME ZONE 'America/Chicago', 'FMMonth FMDD')) || ' Unless You Play Before Then.',
        '/hub/club-arena/wallet?club=' || r.club_id, '/hub/club-arena/wallet?club=' || r.club_id,
        jsonb_build_object('club_id', r.club_id, 'milestone', r.kind, 'amount', r.amount, 'expires_at', r.due_at));
      v_idle := v_idle + 1;
    END LOOP;
  END IF;

  -- 2. Every promo requirement met, account old enough, enough to cash out.
  FOR r IN
    SELECT DISTINCT g.club_id, g.user_id, m.chip_balance
      FROM public.ca_promo_play_through_grants g
      JOIN public.profiles p ON p.id = g.user_id AND NOT COALESCE(p.is_horse, false)
      JOIN public.club_members m ON m.club_id = g.club_id AND m.user_id = g.user_id
       AND COALESCE(m.status, 'active') IN ('active', 'approved')
     WHERE g.close_reason = 'met'
       AND p.created_at <= v_now - make_interval(days => v_age)
       AND GREATEST(g.closed_at, p.created_at + make_interval(days => v_age)) >= v_from
       AND m.chip_balance >= public.fn_club_effective_min_cashout(g.club_id)
       AND NOT EXISTS (SELECT 1 FROM public.ca_promo_play_through_grants o
                        WHERE o.club_id = g.club_id AND o.user_id = g.user_id AND o.closed_at IS NULL)
       AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_custody c
                         JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id AND w.unlocked_at IS NULL
                        WHERE c.club_id = g.club_id AND c.user_id = g.user_id AND c.amount > 0)
       AND NOT EXISTS (SELECT 1 FROM public.ca_promo_rule_notices n
                        WHERE n.kind = 'can_cash_out' AND n.subject = g.club_id || ':' || g.user_id)
     LIMIT v_limit
  LOOP
    v_id := gen_random_uuid();
    INSERT INTO public.ca_promo_rule_notices (kind, subject, user_id, notification_id)
    VALUES ('can_cash_out', r.club_id || ':' || r.user_id, r.user_id, v_id) ON CONFLICT DO NOTHING;
    CONTINUE WHEN NOT FOUND;
    INSERT INTO public.notifications (id, user_id, type, title, message, link, action_url, data)
    VALUES (v_id, r.user_id, 'promo_play_through', 'You Can Cash Out Now',
      'Your Promo Requirements Are Met. Request Your Cashout In The Cashier.',
      '/hub/club-arena/clubs/' || r.club_id || '/cashier?view=cashout',
      '/hub/club-arena/clubs/' || r.club_id || '/cashier?view=cashout',
      jsonb_build_object('club_id', r.club_id, 'milestone', 'can_cash_out', 'balance', r.chip_balance));
    v_ready := v_ready + 1;
  END LOOP;

  -- 3. Owners and co-owners: the day before the payout day and on it, from 9 AM.
  IF EXTRACT(day FROM v_local + interval '1 day') = v_day OR EXTRACT(day FROM v_local) = v_day THEN
    IF EXTRACT(hour FROM v_local) >= 9 THEN
      FOR r IN
        WITH owed AS (
          SELECT cr.club_id, count(*) AS n, round(sum(cr.amount), 2) AS total
            FROM public.cashout_requests cr
           WHERE cr.status = 'pending' AND cr.payout_opens_at IS NOT NULL
             AND cr.payout_opens_at <= v_now + interval '1 day'
           GROUP BY cr.club_id
        ), staff AS (
          SELECT o.*, c.owner_id AS uid, c.name FROM owed o JOIN public.clubs c ON c.id = o.club_id WHERE c.owner_id IS NOT NULL
          UNION
          SELECT o.*, m.user_id, c.name FROM owed o JOIN public.clubs c ON c.id = o.club_id
            JOIN public.club_members m ON m.club_id = o.club_id
             AND public.fn_club_notice_role(o.club_id, m.user_id) = 'co_owner'
        )
        SELECT s.* FROM staff s
         WHERE NOT EXISTS (SELECT 1 FROM public.ca_promo_rule_notices n
                WHERE n.kind = 'payout_due' AND n.subject = s.club_id || ':' || s.uid || ':' || v_local::date)
         LIMIT v_limit
      LOOP
        v_id := gen_random_uuid();
        INSERT INTO public.ca_promo_rule_notices (kind, subject, user_id, notification_id)
        VALUES ('payout_due', r.club_id || ':' || r.uid || ':' || v_local::date, r.uid, v_id) ON CONFLICT DO NOTHING;
        CONTINUE WHEN NOT FOUND;
        INSERT INTO public.notifications (id, user_id, type, title, message, link, action_url, data)
        VALUES (v_id, r.uid, 'promo_payout_due',
          CASE WHEN EXTRACT(day FROM v_local) = v_day THEN 'Promo Cashouts Are Due Today' ELSE 'Promo Cashouts Are Due Tomorrow' END,
          r.n || CASE WHEN r.n = 1 THEN ' Promo Cashout Totaling ' ELSE ' Promo Cashouts Totaling ' END
            || trim(to_char(r.total, 'FM999,999,990.00')) || ' Chips In ' || COALESCE(NULLIF(btrim(r.name), ''), 'Your Club') || '.',
          '/hub/club-arena/clubs/' || r.club_id || '/cashier', '/hub/club-arena/clubs/' || r.club_id || '/cashier',
          jsonb_build_object('club_id', r.club_id, 'count', r.n, 'total', r.total));
        v_due := v_due + 1;
      END LOOP;
    END IF;
  END IF;

  -- 4. The weekly promo report, Mondays from 9 AM.
  v_weekly := public.fn_ca_promo_send_weekly_reports(5);

  RETURN jsonb_build_object('idle', v_idle, 'can_cash_out', v_ready, 'payout_due', v_due, 'weekly_report', v_weekly);
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_report_figures(uuid[], timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_report_figures(uuid[], timestamptz) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_send_weekly_reports(integer, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_send_weekly_reports(integer, timestamptz) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_send_rule_notices(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_send_rule_notices(integer) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_cashouts_due(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_cashouts_due(uuid) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_roi_summary(text, uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_roi_summary(text, uuid, integer) TO authenticated, service_role;

-- @probe-for: public.fn_ca_promo_report_figures
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_report_figures(ARRAY['00000000-0000-0000-0000-000000000000'::uuid], now());
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.fn_ca_promo_roi_summary
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_roi_summary('club', '00000000-0000-0000-0000-000000000000', 7);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.fn_ca_promo_cashouts_due
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_cashouts_due('00000000-0000-0000-0000-000000000000');
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.fn_ca_promo_send_weekly_reports
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_send_weekly_reports(1);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.fn_ca_promo_send_rule_notices
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_send_rule_notices(1);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
