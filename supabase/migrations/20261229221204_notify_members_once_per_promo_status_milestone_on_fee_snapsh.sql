-- The existing daytime notice job owns all of these milestones. It never issues chips.
-- @replaces-md5: public.fn_ca_promo_send_rule_notices(integer)=e5ba0f28626e2c9864fed7baabf20ca1
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_promo_send_rule_notices(integer)'::regprocedure)) = 'c0bf55069d9ef18ca7dd9147bf278d27' AND position('PROMO_MEMBER_MILESTONES_20261229' in pg_get_functiondef('public.fn_ca_promo_send_rule_notices(integer)'::regprocedure)) > 0 AND NOT has_function_privilege('authenticated','public.fn_ca_promo_send_rule_notices(integer)','execute')
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';
DO $guard$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_promo_send_rule_notices(integer)'::regprocedure)) IS DISTINCT FROM 'e5ba0f28626e2c9864fed7baabf20ca1'
     OR to_regprocedure('smarter_private.member_promo_status(uuid,uuid)') IS NULL THEN
    RAISE EXCEPTION 'Missing member status or notice definition changed';
  END IF;
END $guard$;
ALTER TABLE public.ca_promo_rule_notices DROP CONSTRAINT ca_promo_rule_notices_kind_check;
ALTER TABLE public.ca_promo_rule_notices ADD CONSTRAINT ca_promo_rule_notices_kind_check
  CHECK (kind IN ('idle_7d', 'idle_48h', 'can_cash_out', 'payout_due', 'weekly_report', 'follow_up',
                  'first_hand_2d', 'first_hand_back', 'first_unlock', 'cap_near',
                  'fees_25', 'fees_50', 'fees_75', 'account_age')) NOT VALID;
ALTER TABLE public.ca_promo_rule_notices VALIDATE CONSTRAINT ca_promo_rule_notices_kind_check;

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
  v_local timestamp := v_now AT TIME ZONE 'America/Chicago';
  v_id uuid;
  v_idle integer := 0;
  v_ready integer := 0;
  v_milestones integer := 0;
  v_status jsonb;
  v_kind text;
  v_key text;
  v_mark integer;
  v_message text;
  v_due integer := 0;
  v_weekly integer := 0;
  r record;
BEGIN
  IF public.fn_caller_is_engine() IS NOT TRUE THEN
    RAISE EXCEPTION 'service_role_required' USING ERRCODE = '42501';
  END IF;
  SELECT s.promo_only_profit_inactivity_days, s.profit_inactivity_counts_from,
         s.promo_only_min_account_age_days
    INTO v_days, v_from, v_age FROM public.ca_promo_only_policy s WHERE s.id;
  IF v_days IS NULL OR v_from IS NULL THEN
    RETURN jsonb_build_object('skipped', 'no_policy');
  END IF;
  -- NOTICES_KEEP_THE_DAY_20261226: 9 AM to 8 PM Central, for every message below.
  IF EXTRACT(hour FROM v_local) NOT BETWEEN 9 AND 19 THEN
    RETURN jsonb_build_object('skipped', 'night');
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
        SELECT h.*, GREATEST(v_from, h.granted_at, public.fn_ca_promo_last_play(h.club_id, h.user_id),
                             CASE WHEN NOT public.fn_ca_is_promo_only_player(h.club_id, h.user_id)
                                  THEN (SELECT s.deposit_keeps_rules_from FROM public.ca_promo_only_policy s WHERE s.id) END)
                    + make_interval(days => v_days) AS due_at
          FROM held h
      )
      SELECT d.*, CASE WHEN d.due_at <= v_now + interval '48 hours' THEN 'idle_48h' ELSE 'idle_7d' END AS kind
        FROM due d
       WHERE d.due_at > v_now AND d.due_at <= v_now + interval '7 days'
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
    SELECT g.club_id, g.user_id, m.chip_balance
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
       AND NOT EXISTS (SELECT 1 FROM public.cashout_requests q
                        WHERE q.club_id = g.club_id AND q.player_id = g.user_id AND q.status = 'pending')
     GROUP BY g.club_id, g.user_id, m.chip_balance
     -- Rotate bounded checks so a member on cooldown cannot block the next page.
     ORDER BY md5(g.club_id::text || g.user_id::text || v_now::text)
     LIMIT v_limit
  LOOP
    -- A met grant and a positive balance alone never prove that a request can be made.
    v_status := smarter_private.member_promo_status(r.club_id, r.user_id);
    CONTINUE WHEN COALESCE((v_status->>'available_now')::numeric, 0) <= 0;
    v_id := gen_random_uuid();
    INSERT INTO public.ca_promo_rule_notices (kind, subject, user_id, notification_id)
    VALUES ('can_cash_out', r.club_id || ':' || r.user_id, r.user_id, v_id) ON CONFLICT DO NOTHING;
    CONTINUE WHEN NOT FOUND;
    INSERT INTO public.notifications (id, user_id, type, title, message, link, action_url, data)
    VALUES (v_id, r.user_id, 'promo_play_through', 'You Can Cash Out Now',
      'Your Promo Requirements Are Met. Request Your Cashout In The Cashier.'
        || CASE WHEN public.fn_ca_promo_payout_opens_at(v_now) > v_now
                 AND public.fn_ca_promo_cashout_is_promo(r.club_id, r.user_id, (v_status->>'available_now')::numeric, 0)
                THEN ' Promo Cashouts Are Paid From '
                  || to_char(public.fn_ca_promo_payout_opens_at(v_now) AT TIME ZONE 'America/Chicago', 'FMMonth FMDD') || '.'
                ELSE '' END,
      '/hub/club-arena/clubs/' || r.club_id || '/cashier?view=cashout',
      '/hub/club-arena/clubs/' || r.club_id || '/cashier?view=cashout',
      jsonb_build_object('club_id', r.club_id, 'milestone', 'can_cash_out', 'balance', r.chip_balance, 'available_now', (v_status->>'available_now')::numeric));
    v_ready := v_ready + 1;
  END LOOP;

  -- PROMO_MEMBER_MILESTONES_20261229. Use the existing snapshot to shortlist
  -- recipients, never a trigger on a fee source. Confirm the live, cumulative
  -- threshold before writing. A jump over several thresholds sends only one.
  FOR r IN
    WITH candidates AS (
      SELECT k.club_id, k.user_id, k.club_id || ':' || k.user_id AS subject,
             p.created_at + make_interval(days => v_age) AS age_at,
             CASE WHEN (a.row->>'fees')::numeric >= (a.row->>'consumed_prefix')::numeric * 0.75 THEN 75
                  WHEN (a.row->>'fees')::numeric >= (a.row->>'consumed_prefix')::numeric * 0.50 THEN 50
                  WHEN (a.row->>'fees')::numeric >= (a.row->>'consumed_prefix')::numeric * 0.25 THEN 25 ELSE 0 END AS mark
        FROM public.ca_promo_fee_state_cache k
        JOIN public.profiles p ON p.id = k.user_id AND NOT COALESCE(p.is_horse, false)
        CROSS JOIN LATERAL (SELECT jsonb_path_query_first(k.state,
          '$[*] ? (@.principal_state == "locked" && @.consumed_prefix > 0)') AS row) a
       WHERE a.row IS NOT NULL AND k.computed_at >= v_from
      UNION ALL
      -- Age is independent of play. A new player can have no fee snapshot.
      SELECT g.club_id, g.user_id, g.club_id || ':' || g.user_id,
             p.created_at + make_interval(days => v_age), 0
        FROM public.ca_promo_play_through_grants g
        JOIN public.profiles p ON p.id = g.user_id AND NOT COALESCE(p.is_horse, false)
       WHERE g.closed_at IS NULL AND v_age > 0
         AND p.created_at BETWEEN v_now - make_interval(days => v_age + 1)
                              AND v_now - make_interval(days => v_age)
    )
    SELECT c.club_id, c.user_id, c.subject, c.age_at FROM candidates c
     WHERE (c.mark > 0 AND NOT EXISTS (
         SELECT 1 FROM public.ca_promo_rule_notices n WHERE n.subject = c.subject
          AND n.kind IN ('fees_25','fees_50','fees_75') AND n.kind >= 'fees_' || c.mark))
        OR (v_age > 0 AND c.age_at BETWEEN v_now - interval '1 day' AND v_now
            AND NOT EXISTS (SELECT 1 FROM public.ca_promo_rule_notices n
                             WHERE n.subject = c.subject AND n.kind = 'account_age'))
     GROUP BY c.club_id, c.user_id, c.subject, c.age_at
     ORDER BY md5(c.subject || v_now::text)
     LIMIT v_limit
  LOOP
    v_key := r.subject;
    CONTINUE WHEN NOT pg_try_advisory_xact_lock(hashtextextended('promo-notice:' || v_key, 0));
    v_status := smarter_private.member_promo_status(r.club_id, r.user_id);
    CONTINUE WHEN (v_status->>'verified')::boolean IS NOT TRUE
               OR COALESCE((v_status->>'fee_remaining')::numeric, 0) <= 0
               OR COALESCE((v_status->>'locked')::numeric, 0) <= 0;
    v_mark := 25 * ((v_status->>'percent')::integer / 25);
    v_kind := NULL;
    IF v_mark IN (25,50,75) AND NOT EXISTS (
      SELECT 1 FROM public.ca_promo_rule_notices n WHERE n.subject = v_key
        AND n.kind IN ('fees_25','fees_50','fees_75') AND n.kind >= 'fees_' || v_mark)
    THEN
      v_kind := 'fees_' || v_mark;
    ELSIF v_age > 0 AND r.age_at BETWEEN v_now - interval '1 day' AND v_now THEN
      v_kind := 'account_age';
    END IF;
    CONTINUE WHEN v_kind IS NULL;
    v_id := gen_random_uuid();
    INSERT INTO public.ca_promo_rule_notices (kind, subject, user_id, notification_id)
    VALUES (v_kind, v_key, r.user_id, v_id) ON CONFLICT DO NOTHING;
    CONTINUE WHEN NOT FOUND;
    v_message := CASE WHEN v_kind = 'account_age' THEN 'Your account has met the age requirement. '
                      ELSE 'You have paid ' || (v_status->>'percent') || '% of the fees for your promo chips. ' END
       || round((v_status->>'fee_remaining')::numeric, 2) || ' in fees remain. Check Promo Status for all cashout requirements.';
    INSERT INTO public.notifications (id, user_id, type, title, message, link, action_url, data)
    VALUES (v_id, r.user_id, 'promo_play_through',
      CASE WHEN v_kind = 'account_age' THEN 'Account Age Requirement Met' ELSE 'Promo Fee Progress' END,
      v_message, '/hub/club-arena/wallet?club=' || r.club_id, '/hub/club-arena/wallet?club=' || r.club_id,
      jsonb_build_object('club_id', r.club_id, 'milestone', v_kind, 'fee_remaining', (v_status->>'fee_remaining')::numeric));
    v_milestones := v_milestones + 1;
  END LOOP;

  -- 3. PROMO_WAITS_FOR_THE_OWNER_20261227: owners and co-owners, once a day from the day
  --    before the payout date until every promo cashout is approved or declined.
  FOR r IN
    WITH owed AS (
      SELECT cr.club_id, count(*) AS n, round(sum(cr.amount), 2) AS total,
             min((cr.payout_opens_at AT TIME ZONE 'America/Chicago')::date) AS opens_on
        FROM public.cashout_requests cr
       WHERE cr.status = 'pending'
         AND (cr.payout_opens_at AT TIME ZONE 'America/Chicago')::date <= v_local::date + 1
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
      CASE WHEN r.opens_on > v_local::date THEN 'Promo Cashouts Are Due Tomorrow'
           WHEN r.opens_on = v_local::date THEN 'Promo Cashouts Are Due Today'
           ELSE 'Promo Cashouts Still Need Your Approval' END,
      r.n || CASE WHEN r.n = 1 THEN ' Promo Cashout Totaling ' ELSE ' Promo Cashouts Totaling ' END
        || trim(to_char(r.total, 'FM999,999,990.00')) || ' Chips In ' || COALESCE(NULLIF(btrim(r.name), ''), 'Your Club')
        || CASE WHEN r.opens_on < v_local::date
                THEN CASE WHEN r.n = 1 THEN ' Has' ELSE ' Have' END || ' Waited Since '
                  || to_char(r.opens_on, 'FMMonth FMDD') || '.' ELSE '.' END,
      '/hub/club-arena/clubs/' || r.club_id || '/cashier', '/hub/club-arena/clubs/' || r.club_id || '/cashier',
      jsonb_build_object('club_id', r.club_id, 'count', r.n, 'total', r.total, 'opens_on', r.opens_on));
    v_due := v_due + 1;
  END LOOP;

  -- First hand, chips gone back, first unlock and the limit.
  PERFORM public.fn_ca_promo_send_play_notices(v_limit);

  -- 4. The weekly promo report, Mondays from 9 AM.
  v_weekly := public.fn_ca_promo_send_weekly_reports(5);

  RETURN jsonb_build_object('idle', v_idle, 'milestones', v_milestones, 'can_cash_out', v_ready, 'payout_due', v_due, 'weekly_report', v_weekly);
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_promo_send_rule_notices(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_send_rule_notices(integer) TO service_role;

-- @probe-exempt: public.fn_ca_promo_send_rule_notices sends real notices to existing users and must only execute on isolated fixtures
COMMIT;
