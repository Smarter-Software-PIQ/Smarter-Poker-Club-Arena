-- Tournament invites: a player chooses, the invitation leads to a game he can
-- enter, and what came of it is on record (owner, December 28, 2026: "FULLY
-- BUILD, FIX AND ENHANCE ALL OF THESE", the list naming each part below).
--
-- WHAT WENT WRONG: on December 27 the reminder told 11 people and none opened
-- it or entered. It left at 5:11 PM with one satellite still ahead, opened the
-- 100 chip event for people who held less than 15, and reached one phone,
-- because enrolling a phone stores marketing off and nobody was ever asked.
--
-- 1. THE CHOICE. fn_set_tournament_invites stores a player's own yes or no in
--    notification_preferences. No always wins. Yes lets these invitations
--    through although marketing still holds its stored default of off. Marketing
--    that was on when he answered and is now off is a no. Nothing is switched on
--    for anybody. No answer: the rule is what it was.
--    smarter_private.tournament_invites_reach is now the one place that says who
--    is left alone; both messages below ask it.
-- 2. THE INVITATION leaves at 3:31 PM Chicago instead of 5:11 PM, before the
--    evening's games. Enough chips for the event: it opens the
--    event. Enough for a satellite: the next satellite. Neither: the next Free
--    Buy, and with none nobody is told. WHO widens to match: any tournament in
--    the union in 60 days, at most once a week. Past players: as before.
-- 3. THE DAY AFTER. Whoever played his first guaranteed Mystery Bounty last
--    night hears at noon where he finished and when the next one starts.
-- 4. THE RECORD. fn_mystery_bounty_message_results and
--    fn_add_on_heads_up_results count, for a platform admin, who was told,
--    reached on a phone, opened it and entered, and who saw the add-on notice
--    and bought. The first reads rows that exist; the notice was never stored.
--
-- The 5 PM job answers nothing from here on (its hour is not 3 PM) and is retired
-- by 20261228164351.
-- UNCHANGED: one promotional message a day, bell and phone. No chips move.
-- COST: each message once a day; under 1 s each on production, December 28. LOCKS: no existing table is altered.
--
-- @replaces-md5: smarter_private.invite_past_mystery_bounty_players(timestamp with time zone)=aabc87d6a7059ad51ff822a00550cd1c
-- @live-proof: SELECT to_regprocedure('public.fn_set_tournament_invites(boolean)') IS NOT NULL AND (SELECT count(*) FROM cron.job WHERE jobname IN ('mystery-bounty-invite-330pm','mystery-bounty-first-timer-noon') AND active) = 2

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

-- What he chose about invitations; what blocks every message is separate.
CREATE FUNCTION smarter_private.tournament_invites_chosen(p_user uuid)
 RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT COALESCE((
    SELECT CASE x.preferences #>> '{tournament_invites,answer}'
             WHEN 'no' THEN false
             WHEN 'yes' THEN NOT ((x.preferences #>> '{tournament_invites,marketing}') = 'true'
                                  AND x.marketing_enabled IS NOT TRUE)
             ELSE x.marketing_enabled IS NOT FALSE END
      FROM public.notification_preferences x WHERE x.user_id = p_user), true)
$function$;

-- Self-exclusion, a limit, everything muted, tournament alerts off, unsubscribed.
CREATE FUNCTION smarter_private.tournament_invites_blocked(p_user uuid, p_now timestamptz)
 RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT EXISTS (SELECT 1 FROM public.responsible_gaming_limits x WHERE x.user_id = p_user
               AND (x.self_excluded_until > p_now OR x.cooling_off_until > p_now
                 OR num_nonnulls(x.daily_deposit_limit, x.weekly_deposit_limit, x.monthly_deposit_limit, x.daily_loss_limit) > 0))
      OR EXISTS (SELECT 1 FROM public.notification_preferences x WHERE x.user_id = p_user
               AND (x.mute_all IS TRUE OR x.tournament_alerts IS FALSE))
      OR EXISTS (SELECT 1 FROM public.email_preferences x WHERE x.user_id = p_user AND x.unsubscribed_at IS NOT NULL)
$function$;

CREATE FUNCTION smarter_private.tournament_invites_reach(p_user uuid, p_now timestamptz)
 RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT smarter_private.tournament_invites_chosen(p_user)
     AND NOT smarter_private.tournament_invites_blocked(p_user, p_now)
     AND NOT public.fn_ca_is_cert_account(p_user) AND NOT public.fn_ca_is_fixture_account(p_user)
$function$;

-- Every guaranteed Mystery Bounty started before the moment named. Read once and
-- matched on (tournament_id, user_id): 0.7 s for a whole field on production,
-- where reading each player's history took 10.5 s.
CREATE OR REPLACE FUNCTION smarter_private.mystery_bounty_events(p_before timestamptz)
 RETURNS uuid[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT COALESCE(array_agg(t.id), '{}') FROM public.tournaments t
   WHERE t.is_mystery_bounty AND t.free_buy IS NOT TRUE AND t.guaranteed_prize > 0
     AND t.status <> 'CANCELLED' AND t.start_time < p_before
$function$;

CREATE FUNCTION public.fn_tournament_invites()
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_me uuid := auth.uid();
  v_on boolean;
BEGIN
  IF v_me IS NULL THEN RETURN jsonb_build_object('on', false, 'ask', false); END IF;
  v_on := smarter_private.tournament_invites_chosen(v_me);
  RETURN jsonb_build_object('on', v_on, 'ask',
    -- Asked once: a phone is enrolled, he plays tournaments, he never answered.
    NOT v_on
    AND EXISTS (SELECT 1 FROM public.push_subscriptions s WHERE s.user_id = v_me AND s.is_active)
    AND NOT EXISTS (SELECT 1 FROM public.notification_preferences x WHERE x.user_id = v_me
                      AND x.preferences #>> '{tournament_invites,answer}' IS NOT NULL)
    AND NOT smarter_private.tournament_invites_blocked(v_me, now())
    AND EXISTS (SELECT 1 FROM public.tournament_players tp
                 CROSS JOIN LATERAL (SELECT 1 FROM public.tournaments t WHERE t.id = tp.tournament_id
                                        AND t.start_time > now() - interval '60 days' OFFSET 0) e
                 WHERE tp.user_id = v_me));
END
$function$;

CREATE FUNCTION public.fn_set_tournament_invites(p_on boolean)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE v_me uuid := auth.uid();
BEGIN
  IF v_me IS NULL OR p_on IS NULL THEN
    RAISE EXCEPTION 'a signed-in player answers yes or no' USING ERRCODE = '22023';
  END IF;
  -- A new row leaves marketing unanswered: this is a choice about tournaments only.
  INSERT INTO public.notification_preferences AS x (user_id, marketing_enabled, preferences)
  VALUES (v_me, NULL, jsonb_build_object('tournament_invites',
            jsonb_build_object('answer', CASE WHEN p_on THEN 'yes' ELSE 'no' END, 'at', now(), 'marketing', NULL)))
  ON CONFLICT (user_id) DO UPDATE
     SET preferences = COALESCE(x.preferences, '{}'::jsonb) || jsonb_build_object('tournament_invites',
           jsonb_build_object('answer', CASE WHEN p_on THEN 'yes' ELSE 'no' END, 'at', now(), 'marketing', x.marketing_enabled)),
         updated_at = now();
  RETURN public.fn_tournament_invites();
END
$function$;

CREATE OR REPLACE FUNCTION smarter_private.invite_past_mystery_bounty_players(p_now timestamptz DEFAULT now())
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_event record;
  v_satellite record;
  v_free record;
  v_player record;
  v_claim jsonb;
  v_way text;
  v_open uuid;
  v_title text;
  v_text text;
  v_played uuid[];
  v_sent integer := 0;
BEGIN
  -- pg_cron runs in UTC; both hours that can be 3 PM in Chicago are scheduled.
  IF extract(hour FROM p_now AT TIME ZONE 'America/Chicago') <> 15 THEN RETURN 0; END IF;

  SELECT t.id, t.union_id, t.start_time,
         t.buy_in_amount + COALESCE(t.buy_in_fee, 0) AS price,
         regexp_replace(t.name, '\s*\([^)]*\)\s*$', '') AS name,
         trim(to_char(t.guaranteed_prize, 'FM999,999,999')) || ' Chips Guaranteed.' AS pool,
         trim(to_char(t.start_time AT TIME ZONE 'America/Chicago', 'FMHH12:MI AM')) AS at
    INTO v_event
    FROM public.tournaments t
   WHERE t.status IN ('ANNOUNCED', 'REGISTERING')
     AND t.start_time > p_now + interval '1 hour' AND t.start_time < p_now + interval '7 hours'
     AND t.is_mystery_bounty AND t.free_buy IS NOT TRUE
     AND t.guaranteed_prize > 0 AND t.union_id IS NOT NULL
   ORDER BY t.guaranteed_prize DESC, t.start_time LIMIT 1;
  IF NOT FOUND THEN RETURN 0; END IF;

  -- The cheapest way in that is still open, and of those the next to start.
  SELECT s.id, s.buy_in_amount + COALESCE(s.buy_in_fee, 0) AS price,
         trim(to_char(ceil(s.buy_in_amount + COALESCE(s.buy_in_fee, 0)), 'FM999,999')) AS cost,
         trim(to_char(s.start_time AT TIME ZONE 'America/Chicago', 'FMHH12:MI AM')) AS at
    INTO v_satellite
    FROM public.tournaments s
   WHERE s.satellite_target_id = v_event.id AND s.status IN ('ANNOUNCED', 'REGISTERING')
     AND s.start_time > p_now + interval '15 minutes' AND s.start_time < v_event.start_time
   ORDER BY 2, s.start_time LIMIT 1;

  -- One that can finish before the event starts.
  SELECT f.id, regexp_replace(f.name, '\s*\([^)]*\)\s*$', '') AS name,
         trim(to_char(f.start_time AT TIME ZONE 'America/Chicago', 'FMHH12:MI AM')) AS at
    INTO v_free
    FROM public.tournaments f
   WHERE f.union_id = v_event.union_id AND f.free_buy AND f.status IN ('ANNOUNCED', 'REGISTERING')
     AND f.start_time > p_now + interval '15 minutes' AND f.start_time <= v_event.start_time - interval '3 hours'
   ORDER BY f.start_time LIMIT 1;
  v_played := smarter_private.mystery_bounty_events(p_now);

  FOR v_player IN
    WITH people AS MATERIALIZED (
      SELECT p.id, b.chips FROM public.profiles p
       CROSS JOIN LATERAL (SELECT max(COALESCE(m.chip_balance, 0)) AS chips
                             FROM public.club_members m JOIN public.clubs c ON c.id = m.club_id
                            WHERE m.user_id = p.id AND c.union_id = v_event.union_id
                              AND m.status IN ('active', 'approved') AND COALESCE(m.is_active, true)) b
       WHERE p.is_horse IS NOT TRUE AND b.chips IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM public.low_chip_notices x WHERE x.user_id = p.id
               AND x.stage = 'mystery_bounty_invite' AND x.created_at > p_now - interval '71 hours')
         AND NOT EXISTS (SELECT 1 FROM public.tournament_players x
               WHERE x.tournament_id = v_event.id AND x.user_id = p.id)
    ), history AS MATERIALIZED (
      -- An aggregate over his own entries. As EXISTS the planner turned this
      -- into a read of all 3.4 million entries: 11.7 s against 0.9 s on
      -- production, December 28, with the job stopped at 15 s.
      SELECT x.id, h.recent, h.past FROM people x
       CROSS JOIN LATERAL (
         SELECT bool_or(e.union_id = v_event.union_id AND e.start_time > p_now - interval '60 days') AS recent,
                bool_or(e.free_buy IS NOT TRUE AND (e.is_mystery_bounty OR e.into_one)) AS past
           FROM public.tournament_players tp
          CROSS JOIN LATERAL (
            SELECT t.union_id, t.start_time, t.free_buy, t.is_mystery_bounty,
                   (SELECT g.is_mystery_bounty FROM public.tournaments g WHERE g.id = t.satellite_target_id) AS into_one
              FROM public.tournaments t
             WHERE t.id = tp.tournament_id AND t.start_time > p_now - interval '90 days' AND t.start_time < p_now
            OFFSET 0) e
          WHERE tp.user_id = x.id) h
    )
    SELECT x.id, x.chips FROM people x JOIN history h ON h.id = x.id
     WHERE (h.past OR (h.recent AND NOT EXISTS (
             SELECT 1 FROM public.low_chip_notices n WHERE n.user_id = x.id
                AND n.stage = 'mystery_bounty_invite' AND n.created_at > p_now - interval '167 hours')))
       AND smarter_private.tournament_invites_reach(x.id, p_now)
     ORDER BY x.id
     LIMIT 500
  LOOP
    v_title := left('Tonight: ' || v_event.name || ', ' || v_event.at || ' CT', 120);
    IF v_player.chips >= v_event.price THEN
      v_way := 'event'; v_open := v_event.id;
      v_text := v_event.pool || COALESCE(' Satellites From ' || v_satellite.cost || ' Chips.', '') || ' Tap To See It.';
    ELSIF v_player.chips >= v_satellite.price THEN
      v_way := 'satellite'; v_open := v_satellite.id;
      v_text := v_event.pool || ' Win Your Seat For ' || v_satellite.cost || ' Chips: Next Satellite At '
             || v_satellite.at || '. Tap To Enter It.';
    ELSIF v_free.id IS NOT NULL THEN
      v_way := 'free_buy'; v_open := v_free.id;
      v_title := left('Free To Enter: ' || v_free.name || ', ' || v_free.at || ' CT', 120);
      v_text := CASE WHEN EXISTS (SELECT 1 FROM public.tournament_players a
                                WHERE a.user_id = v_player.id AND a.tournament_id = ANY (v_played))
                  THEN 'Win Chips There And Play Tonight''s '
                  ELSE 'The Best Finish By A Mystery Bounty First-Timer Wins A Free Seat In Tonight''s ' END
             || v_event.name || ' At ' || v_event.at || '. Tap To Enter.';
    ELSE CONTINUE;
    END IF;
    v_claim := public.fn_promo_message_claim(v_player.id, 'mystery_bounty_invite', 'mystery_bounty:' || v_event.id, 'push');
    CONTINUE WHEN (v_claim ->> 'ok') IS DISTINCT FROM 'true';
    INSERT INTO public.notifications (user_id, type, title, message, data, action_url)
    VALUES (v_player.id, 'tournament_starting', v_title, v_text,
      jsonb_build_object('tournament_id', v_open, 'event_id', v_event.id, 'way', v_way, 'source', 'mystery_bounty_invite'),
      '/hub/club-arena/tournaments/' || v_open);
    PERFORM public.fn_promo_message_finish((v_claim ->> 'id')::uuid, 'push', 'sent');
    v_sent := v_sent + 1;
  END LOOP;
  RETURN v_sent;
END
$function$;

CREATE FUNCTION smarter_private.follow_up_mystery_bounty_first_timers(p_now timestamptz DEFAULT now())
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_today date := (p_now AT TIME ZONE 'America/Chicago')::date;
  v_next record;
  v_player record;
  v_claim jsonb;
  v_played uuid[];
  v_sent integer := 0;
BEGIN
  IF extract(hour FROM p_now AT TIME ZONE 'America/Chicago') <> 12 THEN RETURN 0; END IF;
  v_played := smarter_private.mystery_bounty_events(((v_today - 1)::timestamp) AT TIME ZONE 'America/Chicago');
  FOR v_player IN
    SELECT tp.user_id, tp.position AS place, t.id AS event_id, t.union_id,
           (SELECT count(*) FROM public.tournament_players a WHERE a.tournament_id = t.id) AS field
      FROM public.tournaments t
      JOIN public.tournament_players tp ON tp.tournament_id = t.id
      JOIN public.profiles p ON p.id = tp.user_id
     WHERE t.status = 'COMPLETED' AND t.is_mystery_bounty AND t.free_buy IS NOT TRUE
       AND t.guaranteed_prize > 0 AND t.union_id IS NOT NULL
       AND t.start_time > p_now - interval '37 hours' AND t.start_time < p_now
       AND (t.start_time AT TIME ZONE 'America/Chicago')::date = v_today - 1
       AND p.is_horse IS NOT TRUE AND tp.position > 0
       -- None on any earlier day: two on one night are still his first night.
       AND NOT EXISTS (SELECT 1 FROM public.tournament_players a
                        WHERE a.user_id = tp.user_id AND a.tournament_id = ANY (v_played))
       AND smarter_private.tournament_invites_reach(tp.user_id, p_now)
     ORDER BY tp.user_id
  LOOP
    SELECT n.id, trim(to_char(n.start_time AT TIME ZONE 'America/Chicago', 'FMHH12:MI AM')) AS at,
           trim(to_char(n.guaranteed_prize, 'FM999,999,999')) AS pool
      INTO v_next
      FROM public.tournaments n
     WHERE n.union_id = v_player.union_id AND n.is_mystery_bounty AND n.free_buy IS NOT TRUE
       AND n.guaranteed_prize > 0 AND n.status IN ('ANNOUNCED', 'REGISTERING') AND n.start_time > p_now
       AND (n.start_time AT TIME ZONE 'America/Chicago')::date = v_today
     ORDER BY n.guaranteed_prize DESC, n.start_time LIMIT 1;
    CONTINUE WHEN NOT FOUND;
    CONTINUE WHEN EXISTS (SELECT 1 FROM public.tournament_players x
                           WHERE x.tournament_id = v_next.id AND x.user_id = v_player.user_id);
    v_claim := public.fn_promo_message_claim(v_player.user_id, 'mystery_bounty_result', 'mystery_bounty_result:' || v_player.event_id, 'push');
    CONTINUE WHEN (v_claim ->> 'ok') IS DISTINCT FROM 'true';
    INSERT INTO public.notifications (user_id, type, title, message, data, action_url)
    VALUES (v_player.user_id, 'tournament_starting',
      'You Finished ' || v_player.place
        || CASE WHEN v_player.place % 100 IN (11, 12, 13) THEN 'th' WHEN v_player.place % 10 = 1 THEN 'st'
                WHEN v_player.place % 10 = 2 THEN 'nd' WHEN v_player.place % 10 = 3 THEN 'rd' ELSE 'th' END
        || ' Of ' || v_player.field || ' In Your First Mystery Bounty',
      'The Next One Is Tonight At ' || v_next.at || ' CT With ' || v_next.pool || ' Chips Guaranteed. Tap To See It.',
      jsonb_build_object('tournament_id', v_next.id, 'event_id', v_next.id, 'way', 'event',
                         'played_id', v_player.event_id, 'source', 'mystery_bounty_result'),
      '/hub/club-arena/tournaments/' || v_next.id);
    PERFORM public.fn_promo_message_finish((v_claim ->> 'id')::uuid, 'push', 'sent');
    v_sent := v_sent + 1;
  END LOOP;
  RETURN v_sent;
END
$function$;

-- Whether a seated player saw the add-on notice. The notice itself is unchanged.
CREATE TABLE smarter_private.add_on_heads_ups (
  tournament_id uuid NOT NULL,
  user_id uuid NOT NULL,
  seen_at timestamptz NOT NULL DEFAULT now(),
  could_afford boolean,
  PRIMARY KEY (tournament_id, user_id)
);
ALTER TABLE smarter_private.add_on_heads_ups ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON smarter_private.add_on_heads_ups FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.fn_record_add_on_heads_up(p_tournament_id uuid)
 RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path TO 'pg_catalog', 'public'
AS $function$
  -- Only his own, only for an event he is in, the first time.
  INSERT INTO smarter_private.add_on_heads_ups (tournament_id, user_id, could_afford)
  SELECT tp.tournament_id, tp.user_id,
         CASE WHEN public.fn_poker_diamond_tournament(t.id) THEN NULL ELSE
           (SELECT m.chip_balance >= t.addon_cost FROM public.club_members m
             WHERE m.user_id = tp.user_id AND m.club_id = tp.club_id LIMIT 1) END
    FROM public.tournament_players tp JOIN public.tournaments t ON t.id = tp.tournament_id
   WHERE tp.tournament_id = p_tournament_id AND tp.user_id = auth.uid() AND t.add_on_available
   LIMIT 1
  ON CONFLICT DO NOTHING
$function$;

CREATE FUNCTION public.fn_mystery_bounty_message_results(p_days integer DEFAULT 14)
 RETURNS TABLE(day date, message text, way text, told bigint, phone bigint, opened bigint,
               entered_event bigint, entered_satellite bigint, entered_free_buy bigint)
 LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
  IF public.fn_is_platform_admin() IS NOT TRUE THEN RAISE EXCEPTION 'platform admins only' USING ERRCODE = '42501'; END IF;
  RETURN QUERY
  WITH sent AS (
    SELECT n.id, n.user_id, n.created_at, n.data ->> 'source' AS source,
           COALESCE(n.data ->> 'way', 'event') AS way,
           COALESCE(n.data ->> 'event_id', n.data ->> 'tournament_id')::uuid AS event_id,
           (n.read_at IS NOT NULL OR n.is_read IS TRUE OR n.read IS TRUE) AS opened
      FROM public.low_chip_notices l
      JOIN public.notifications n ON n.user_id = l.user_id AND n.data ->> 'source' = l.stage
       AND n.created_at BETWEEN l.created_at - interval '1 minute' AND l.created_at + interval '1 minute'
     WHERE l.stage IN ('mystery_bounty_invite', 'mystery_bounty_result')
       AND l.created_at > now() - make_interval(days => LEAST(GREATEST(p_days, 1), 90))
  ), counted AS (
    SELECT s.*,
           EXISTS (SELECT 1 FROM public.push_outbox o WHERE o.recipient_user_id = s.user_id
                    AND o.related_entity_id::text = s.id::text AND o.sent_at IS NOT NULL) AS phoned,
           h.in_event, h.in_satellite, h.in_free
      FROM sent s
     CROSS JOIN LATERAL (
       SELECT bool_or(e.id = s.event_id) AS in_event, bool_or(e.satellite_target_id = s.event_id) AS in_satellite,
              bool_or(e.free_buy AND tp.registered_at < s.created_at + interval '6 hours') AS in_free
         FROM public.tournament_players tp
        CROSS JOIN LATERAL (SELECT t.id, t.satellite_target_id, t.free_buy FROM public.tournaments t
                             WHERE t.id = tp.tournament_id OFFSET 0) e
        WHERE tp.user_id = s.user_id AND tp.registered_at > s.created_at) h
  )
  SELECT (c.created_at AT TIME ZONE 'America/Chicago')::date, c.source, c.way, count(*),
         count(*) FILTER (WHERE c.phoned), count(*) FILTER (WHERE c.opened), count(*) FILTER (WHERE c.in_event),
         count(*) FILTER (WHERE c.in_satellite), count(*) FILTER (WHERE c.in_free)
    FROM counted c GROUP BY 1, 2, 3 ORDER BY 1 DESC, 2, 3;
END
$function$;

CREATE FUNCTION public.fn_add_on_heads_up_results(p_days integer DEFAULT 14)
 RETURNS TABLE(day date, saw bigint, bought bigint, could_afford bigint, could_afford_and_bought bigint)
 LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
  IF public.fn_is_platform_admin() IS NOT TRUE THEN RAISE EXCEPTION 'platform admins only' USING ERRCODE = '42501'; END IF;
  RETURN QUERY
  SELECT (h.seen_at AT TIME ZONE 'America/Chicago')::date, count(*), count(*) FILTER (WHERE tp.add_on),
         count(*) FILTER (WHERE h.could_afford), count(*) FILTER (WHERE h.could_afford AND tp.add_on)
    FROM smarter_private.add_on_heads_ups h
    LEFT JOIN public.tournament_players tp ON tp.tournament_id = h.tournament_id AND tp.user_id = h.user_id
   WHERE h.seen_at > now() - make_interval(days => LEAST(GREATEST(p_days, 1), 90))
   GROUP BY 1 ORDER BY 1 DESC;
END
$function$;

REVOKE ALL ON FUNCTION smarter_private.tournament_invites_chosen(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.tournament_invites_blocked(uuid, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.tournament_invites_reach(uuid, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.mystery_bounty_events(timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.invite_past_mystery_bounty_players(timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.follow_up_mystery_bounty_first_timers(timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_tournament_invites() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.fn_set_tournament_invites(boolean) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.fn_record_add_on_heads_up(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.fn_mystery_bounty_message_results(integer) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.fn_add_on_heads_up_results(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_tournament_invites() TO authenticated;
GRANT EXECUTE ON FUNCTION public.fn_set_tournament_invites(boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.fn_record_add_on_heads_up(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.fn_mystery_bounty_message_results(integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.fn_add_on_heads_up_results(integer) TO authenticated;

-- @probe-for: smarter_private.invite_past_mystery_bounty_players
-- @probe-for: smarter_private.follow_up_mystery_bounty_first_timers
DO $probe$
BEGIN
  -- 6 PM in Chicago: the clock check alone answers, and nobody is messaged.
  IF smarter_private.invite_past_mystery_bounty_players('2026-12-29 00:00+00') <> 0
     OR smarter_private.follow_up_mystery_bounty_first_timers('2026-12-29 00:00+00') <> 0 THEN
    RAISE EXCEPTION 'a message left outside its hour';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_tournament_invites
-- @probe-for: public.fn_set_tournament_invites
DO $probe$
DECLARE v_me uuid := (SELECT p.id FROM public.profiles p WHERE p.is_horse IS NOT TRUE LIMIT 1);
BEGIN
  IF (public.fn_tournament_invites() ->> 'ask') <> 'false' THEN
    RAISE EXCEPTION 'somebody signed out was asked';
  END IF;
  PERFORM set_config('request.jwt.claim.sub', COALESCE(v_me, gen_random_uuid())::text, true);
  PERFORM public.fn_tournament_invites();
  IF v_me IS NOT NULL AND ((public.fn_set_tournament_invites(false) ->> 'on') <> 'false'
                        OR (public.fn_set_tournament_invites(true) ->> 'on') <> 'true') THEN
    RAISE EXCEPTION 'the choice was not stored';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_mystery_bounty_message_results
-- @probe-for: public.fn_add_on_heads_up_results
DO $probe$
DECLARE v_admin uuid := (SELECT p.id FROM public.profiles p WHERE p.role = 'god' LIMIT 1);
BEGIN
  IF v_admin IS NULL THEN
    -- A copy with no players: a refusal is the only answer to check.
    BEGIN
      PERFORM * FROM public.fn_mystery_bounty_message_results(1);
      RAISE EXCEPTION 'the results were given to nobody in particular';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    BEGIN
      PERFORM * FROM public.fn_add_on_heads_up_results(1);
      RAISE EXCEPTION 'the results were given to nobody in particular';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  ELSE
    PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
    PERFORM * FROM public.fn_mystery_bounty_message_results(3);
    PERFORM * FROM public.fn_add_on_heads_up_results(3);
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- periodic-work: the clock is the product: one invitation at 3:31 PM Chicago on the day of the event, and one note at noon the day after a first one; nothing upstream failed or is being caught up.
DO $cron$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule(
      'mystery-bounty-invite-330pm',
      '31 20,21 * * *',
      $job$SET statement_timeout = '15s'; SET lock_timeout = '1s'; SELECT smarter_private.invite_past_mystery_bounty_players();$job$
    );
    PERFORM cron.schedule(
      'mystery-bounty-first-timer-noon',
      '3 17,18 * * *',
      $job$SET statement_timeout = '15s'; SET lock_timeout = '1s'; SELECT smarter_private.follow_up_mystery_bounty_first_timers();$job$
    );
  END IF;
END
$cron$;

COMMIT;
