-- A CRUMB NEVER HOLDS UP AN EXPIRY WARNING, AND ONE CHIP IS ONE FREE CHIP.
--
-- Found on December 25, 2026, reading 20261226023818 again after it was installed:
--
-- 1. The expiry warnings took the first 100 players due and only then left out anybody
--    with under one chip or warned in the last 20 hours. Those are never marked, so they
--    keep their place at the front of every run. With 100 of them nobody else would ever
--    be warned. 23 of 244 players hold under one chip today, so nobody has missed one.
--    The list now leaves them out before it is cut.
-- 2. "You Got 1 Free Chips" went to real players tonight.
-- 3. The same list turned each Horse's whole profile into JSON to read one flag: 1.2 s for
--    27 days of promos. It reads the column.
-- 4. A warning went out at whatever hour a promo came within 7 days, 48 hours or 24 hours of
--    its end: phones rang at 5:50 and 7:50 AM on December 25. It waits for 9 AM, unless the
--    promo ends within 14 hours, which no player should learn too late.
--
-- No chips move in this file. The check inside the loop stays: it is what stops two runs
-- at once from warning one player twice.
--
-- @replaces-md5: public.fn_ca_promo_send_expiry_reminders(integer)=0b14cfcab7893a810c95e2484717cd5e
-- @replaces-md5: smarter_private.promo_rule_words(text,uuid,uuid,uuid[],text,numeric,numeric)=14bd3e19b8b9390e41cf6562a663292e
-- @live-proof: position('WARNINGS_KEEP_THE_DAY_20261226' in pg_get_functiondef('public.fn_ca_promo_send_expiry_reminders(integer)'::regprocedure)) > 0 AND position('FILTER_THEN_LIMIT_20261226' in pg_get_functiondef('public.fn_ca_promo_send_expiry_reminders(integer)'::regprocedure)) > 0 AND position('Free Chip''' in pg_get_functiondef('smarter_private.promo_rule_words(text,uuid,uuid,uuid[],text,numeric,numeric)'::regprocedure)) > 0

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION smarter_private.promo_rule_words(p_milestone text, p_club uuid, p_user uuid, p_grants uuid[], p_from text, p_chips numeric, p_fees numeric)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
DECLARE
  v_x numeric := smarter_private.promo_winnings_play_through();
  v_held numeric;
  v_others boolean;
BEGIN
  IF p_milestone = 'received' THEN
    -- Another lot still open, or paid off with its winnings still held, is on the same bill.
    SELECT EXISTS (SELECT 1 FROM public.ca_promo_play_through_grants g
      WHERE g.club_id = p_club AND g.user_id = p_user AND NOT g.id = ANY (p_grants)
        AND (g.closed_at IS NULL OR EXISTS (SELECT 1 FROM public.ca_promo_profit_custody c JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id
               WHERE c.grant_id = g.id AND c.amount > 0 AND w.unlocked_at IS NULL
                 AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = g.id)))) INTO v_others;
    RETURN 'You Got ' || trim_scale(p_chips)::text || CASE WHEN p_chips = 1 THEN ' Free Chip' ELSE ' Free Chips' END || COALESCE(' From ' || p_from, '') || '.'
      -- WHOLE_4X_WORDS_20261225: the whole 4x, then the 2x. Nothing in between.
      || CASE WHEN p_chips = 1 THEN ' Play With It Right Away.' ELSE ' Play With All Of Them Right Away.' END
      || ' Pay ' || trim_scale(p_fees)::text || ' In Fees'
      || CASE WHEN v_others THEN ', On Top Of What You Still Owe On Your Other Promo Chips,' ELSE '' END
      || CASE WHEN p_chips = 1 THEN ' To Cash It Out, Then ' ELSE ' To Cash Them All Out, Then ' END || trim_scale(v_x)::text || 'x In Fees On What You Win With ' || CASE WHEN p_chips = 1 THEN 'It.' ELSE 'Them.' END
      || smarter_private.promo_cashouts_open_words(p_user);
  END IF;
  -- The winnings the check holds: every locked lot in this club, wherever the chips are now.
  SELECT COALESCE(sum(c.amount), 0) INTO v_held FROM public.ca_promo_profit_custody c JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id
   WHERE c.club_id = p_club AND c.user_id = p_user AND c.amount > 0 AND w.unlocked_at IS NULL
     AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id);
  IF p_milestone = 'unlocked' THEN
    -- CASHIER_WORDS_20261226: the fees are paid; what comes next is the cashier's answer.
    RETURN 'You Paid The Fees On ' || trim_scale(p_chips)::text || CASE WHEN p_chips = 1 THEN ' Free Chip' ELSE ' Free Chips' END || COALESCE(' From ' || p_from, '') || '.'
      || CASE WHEN v_held > 0 THEN ' The ' || trim_scale(v_held)::text || ' You Won With Your Promo Chips Can Be Cashed Out After ' || trim_scale(v_x)::text
           || 'x That In Fees, ' || trim_scale(round(v_held * v_x, 2))::text || ' In All.' ELSE '' END
      || smarter_private.promo_cashout_next_words(p_club, p_user);
  END IF;
  RETURN 'Pay ' || trim_scale(p_fees)::text || ' More In Fees To Cash Out Your Free Chips'
    || CASE WHEN v_held > 0 THEN ', Then ' || trim_scale(round(v_held * v_x, 2))::text || ' To Cash Out The ' || trim_scale(v_held)::text || ' You Won With Them' ELSE '' END || '.';
END
$fn$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_send_expiry_reminders(p_limit integer DEFAULT 100)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- PROMO_EXPIRY_48H_PUSH_20261225 / PROMO_HARDENING_20261221 / PROMO_PLAIN_WORDS_20261222
  -- ONE_WARNING_A_DAY_20261226: one warning a day for a player in a club, for everything
  -- that ends in that time and in the day after it. Plinko balls need no rule of their own.
  v_now      timestamptz := clock_timestamp();
  v_sent     integer := 0;
  v_limit    integer := LEAST(GREATEST(COALESCE(p_limit, 100), 1), 100);
  v_id       uuid;
  v_grants   uuid[];
  v_amount   numeric;
  v_first    timestamptz;
  v_grant    uuid;
  v_target   numeric;
  v_span     interval;
  v_words    text;
  -- WARNINGS_KEEP_THE_DAY_20261226: 9 AM to 8 PM Central, unless it ends before a morning
  -- warning would leave him time to play.
  v_day      boolean := extract(hour FROM clock_timestamp() AT TIME ZONE 'America/Chicago') BETWEEN 9 AND 19;
  r          record;
BEGIN
  FOR r IN
    WITH open_now AS (
      SELECT g.id, g.club_id, g.user_id, g.expires_at,
             CASE WHEN g.expires_at <= v_now + interval '24 hours' THEN '24h'
                  WHEN g.expires_at <= v_now + interval '48 hours' THEN '48h' ELSE '7d' END AS kind
        FROM public.ca_promo_play_through_grants g
        JOIN public.profiles p ON p.id = g.user_id
       WHERE g.closed_at IS NULL AND g.remaining > 0
         AND g.expires_at > v_now AND g.expires_at <= v_now + interval '7 days'
         AND p.is_horse IS NOT TRUE
    ), due AS (
    SELECT o.club_id, o.user_id,
           (array_agg(o.kind ORDER BY o.expires_at))[1] AS kind,
           min(o.expires_at) AS first_ends
      FROM open_now o
     WHERE CASE WHEN o.kind = '48h'
                THEN NOT EXISTS (SELECT 1 FROM public.promo_notice_expiry_48h q WHERE q.grant_id = o.id)
                ELSE NOT EXISTS (SELECT 1 FROM public.ca_promo_expiry_reminders q
                                  WHERE q.grant_id = o.id AND q.window_kind = o.kind) END
     GROUP BY o.club_id, o.user_id
    )
    -- FILTER_THEN_LIMIT_20261226: only a warning that can go out now takes a place in the
    -- run. Crumbs, and players warned in the last 20 hours, used to be skipped after the
    -- limit and were never marked, so enough of them would have held up everybody else.
    SELECT d.club_id, d.user_id, d.kind
      FROM due d
     WHERE (v_day OR d.first_ends <= v_now + interval '14 hours')
       AND (SELECT sum(g.remaining) FROM public.ca_promo_play_through_grants g
             WHERE g.club_id = d.club_id AND g.user_id = d.user_id AND g.closed_at IS NULL AND g.remaining > 0
               AND g.expires_at > v_now
               AND g.expires_at <= v_now + interval '1 day' + CASE d.kind WHEN '24h' THEN interval '24 hours'
                     WHEN '48h' THEN interval '48 hours' ELSE interval '7 days' END) >= 1
       AND NOT EXISTS (
         SELECT 1 FROM public.ca_promo_play_through_grants g
          WHERE g.club_id = d.club_id AND g.user_id = d.user_id
            AND (EXISTS (SELECT 1 FROM public.ca_promo_expiry_reminders q WHERE q.grant_id = g.id
                           AND q.notification_id IS NOT NULL AND q.sent_at > v_now - interval '20 hours')
              OR EXISTS (SELECT 1 FROM public.promo_notice_expiry_48h q WHERE q.grant_id = g.id
                           AND q.notification_id IS NOT NULL AND q.sent_at > v_now - interval '20 hours')))
     ORDER BY d.first_ends, d.user_id
     LIMIT v_limit
  LOOP
    -- One run at a time for this player, and never two warnings inside 20 hours.
    CONTINUE WHEN NOT pg_try_advisory_xact_lock(hashtextextended('ca-promo-expiry:' || r.club_id || ':' || r.user_id, 0));
    CONTINUE WHEN EXISTS (
      SELECT 1 FROM public.ca_promo_play_through_grants g
       WHERE g.club_id = r.club_id AND g.user_id = r.user_id
         AND (EXISTS (SELECT 1 FROM public.ca_promo_expiry_reminders q WHERE q.grant_id = g.id
                        AND q.notification_id IS NOT NULL AND q.sent_at > v_now - interval '20 hours')
           OR EXISTS (SELECT 1 FROM public.promo_notice_expiry_48h q WHERE q.grant_id = g.id
                        AND q.notification_id IS NOT NULL AND q.sent_at > v_now - interval '20 hours')));
    v_span := CASE r.kind WHEN '24h' THEN interval '24 hours' WHEN '48h' THEN interval '48 hours' ELSE interval '7 days' END;
    SELECT array_agg(g.id ORDER BY g.expires_at, g.id), sum(g.remaining), min(g.expires_at),
           (array_agg(g.id ORDER BY g.expires_at, g.id))[1], sum(g.fee_target)
      INTO v_grants, v_amount, v_first, v_grant, v_target
      FROM public.ca_promo_play_through_grants g
     WHERE g.club_id = r.club_id AND g.user_id = r.user_id AND g.closed_at IS NULL AND g.remaining > 0
       AND g.expires_at > v_now AND g.expires_at <= v_now + v_span + interval '1 day';
    -- Under one chip is not worth a push. The wallet still shows it.
    CONTINUE WHEN COALESCE(v_amount, 0) < 1;

    v_id := gen_random_uuid();
    IF r.kind = '48h' THEN
      INSERT INTO public.promo_notice_expiry_48h (grant_id, notification_id)
      SELECT x.id, CASE WHEN x.id = v_grant THEN v_id END FROM unnest(v_grants) x(id)
      ON CONFLICT (grant_id) DO UPDATE SET notification_id = COALESCE(promo_notice_expiry_48h.notification_id, EXCLUDED.notification_id),
        sent_at = clock_timestamp();
    ELSE
      INSERT INTO public.ca_promo_expiry_reminders (grant_id, window_kind, notification_id)
      SELECT x.id, r.kind, CASE WHEN x.id = v_grant THEN v_id END FROM unnest(v_grants) x(id)
      ON CONFLICT (grant_id, window_kind) DO UPDATE SET notification_id = COALESCE(ca_promo_expiry_reminders.notification_id, EXCLUDED.notification_id),
        sent_at = clock_timestamp();
    END IF;

    v_words := CASE r.kind WHEN '24h' THEN '24 Hours' WHEN '48h' THEN '48 Hours' ELSE '7 Days' END;
    INSERT INTO public.notifications (id, user_id, type, title, message, link, action_url, data)
    VALUES (v_id, r.user_id, 'promo_play_through', 'Promo Chips Expiring Within ' || v_words,
      regexp_replace(trim(to_char(v_amount, 'FM999999999999990.00')), '\.00$', '')
        || CASE WHEN cardinality(v_grants) > 1 THEN ' Free Chips Start To Expire Within '
                WHEN v_amount = 1 THEN ' Free Chip Expires Within ' ELSE ' Free Chips Expire Within ' END
        || v_words || '. Finish Paying The Fees To Keep ' || CASE WHEN v_amount = 1 THEN 'It.' ELSE 'Them.' END,
      '/hub/club-arena/wallet?club=' || r.club_id::text, '/hub/club-arena/wallet?club=' || r.club_id::text,
      jsonb_build_object('club_id', r.club_id, 'grant_id', v_grant, 'grants', cardinality(v_grants),
        'milestone', 'expiry_' || r.kind, 'principal', v_amount, 'fee_target', v_target, 'expires_at', v_first));
    v_sent := v_sent + 1;
  END LOOP;
  RETURN v_sent;
END;
$function$;

REVOKE ALL ON FUNCTION smarter_private.promo_rule_words(text, uuid, uuid, uuid[], text, numeric, numeric) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_send_expiry_reminders(integer) FROM PUBLIC, anon, authenticated, service_role;

-- @probe-exempt: public.fn_ca_promo_send_expiry_reminders writes real notices; tests/promo-notices-match-the-cashier.law.test.ts plays it
-- @probe-exempt: smarter_private.promo_rule_words tests/promo-notices-match-the-cashier.law.test.ts

COMMIT;
