-- The Mystery Bounty reminder also reaches tournament players who can play it
-- tonight (owner, December 27, 2026: "FULLY BUILD, FIX AND ENHANCE ALL OF
-- THESE", the list naming the wider group as its next improvement).
--
-- WHY: the first night told 11 past Mystery Bounty and satellite players. None
-- opened it or entered. Nine of the eleven held less than the 15 chips the
-- cheapest satellite costs, so the notice named a game they could not enter.
--
-- WHO IS ADDED: a person who played any tournament in the event's union in the
-- last 60 days AND holds, in one club of that union, the cheapest way in (a
-- satellite still open, or the event itself). At most once a week. Past Mystery
-- Bounty players keep their own rule (90 days, once in three days).
-- UNCHANGED: everybody 20261227214427 leaves alone, one promotional message a
-- day, 5 PM Chicago, the same job, bell and phone. It reads a chip balance to
-- decide whom to tell and moves nothing.
-- COST: once a day; the added lookup is 0.1 s on production, December 27.
-- LOCKS: no table is altered.
--
-- @live-proof: SELECT pg_get_functiondef('smarter_private.invite_past_mystery_bounty_players(timestamptz)'::regprocedure) LIKE '%able AS MATERIALIZED%'

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION smarter_private.invite_past_mystery_bounty_players(p_now timestamptz DEFAULT now())
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_event record;
  v_satellite numeric;
  v_player uuid;
  v_claim jsonb;
  v_sent integer := 0;
BEGIN
  -- pg_cron runs in UTC; both hours that can be 5 PM in Chicago are scheduled.
  IF extract(hour FROM p_now AT TIME ZONE 'America/Chicago') <> 17 THEN RETURN 0; END IF;

  SELECT t.id, t.union_id, t.start_time, t.guaranteed_prize,
         t.buy_in_amount + COALESCE(t.buy_in_fee, 0) AS price,
         regexp_replace(t.name, '\s*\([^)]*\)\s*$', '') AS name
    INTO v_event
    FROM public.tournaments t
   WHERE t.status IN ('ANNOUNCED', 'REGISTERING')
     AND t.start_time > p_now + interval '1 hour' AND t.start_time < p_now + interval '7 hours'
     AND t.is_mystery_bounty AND t.free_buy IS NOT TRUE
     AND t.guaranteed_prize > 0 AND t.union_id IS NOT NULL
   ORDER BY t.guaranteed_prize DESC, t.start_time LIMIT 1;
  IF NOT FOUND THEN RETURN 0; END IF;

  SELECT min(s.buy_in_amount + COALESCE(s.buy_in_fee, 0)) INTO v_satellite
    FROM public.tournaments s
   WHERE s.satellite_target_id = v_event.id AND s.status IN ('ANNOUNCED', 'REGISTERING')
     AND s.start_time > p_now + interval '15 minutes' AND s.start_time < v_event.start_time;

  FOR v_player IN
    WITH people AS MATERIALIZED (
      SELECT p.id FROM public.profiles p
       WHERE p.is_horse IS NOT TRUE
         AND EXISTS (SELECT 1 FROM public.club_members m JOIN public.clubs c ON c.id = m.club_id
                      WHERE m.user_id = p.id AND c.union_id = v_event.union_id
                        AND m.status IN ('active', 'approved') AND COALESCE(m.is_active, true))
         AND NOT EXISTS (SELECT 1 FROM public.responsible_gaming_limits x WHERE x.user_id = p.id
               AND (x.self_excluded_until > p_now OR x.cooling_off_until > p_now
                 OR num_nonnulls(x.daily_deposit_limit, x.weekly_deposit_limit, x.monthly_deposit_limit, x.daily_loss_limit) > 0))
         AND NOT EXISTS (SELECT 1 FROM public.notification_preferences x WHERE x.user_id = p.id
               AND (x.mute_all IS TRUE OR x.marketing_enabled IS FALSE OR x.tournament_alerts IS FALSE))
         AND NOT EXISTS (SELECT 1 FROM public.email_preferences x WHERE x.user_id = p.id AND x.unsubscribed_at IS NOT NULL)
         AND NOT EXISTS (SELECT 1 FROM public.low_chip_notices x WHERE x.user_id = p.id
               AND x.stage = 'mystery_bounty_invite' AND x.created_at > p_now - interval '71 hours')
         AND NOT EXISTS (SELECT 1 FROM public.tournament_players x
               WHERE x.tournament_id = v_event.id AND x.user_id = p.id)
    ), past AS MATERIALIZED (
      SELECT x.id FROM people x
       WHERE EXISTS (
             SELECT 1 FROM public.tournament_players tp
               JOIN public.tournaments e ON e.id = tp.tournament_id
               LEFT JOIN public.tournaments g ON g.id = e.satellite_target_id
              WHERE tp.user_id = x.id AND e.free_buy IS NOT TRUE
                AND e.start_time > p_now - interval '90 days' AND e.start_time < p_now
                AND (e.is_mystery_bounty OR g.is_mystery_bounty))
    ), able AS MATERIALIZED (
      -- Any tournament here in 60 days, chips for the cheapest way in, once a week.
      SELECT x.id FROM people x
       WHERE EXISTS (SELECT 1 FROM public.club_members m JOIN public.clubs c ON c.id = m.club_id
                      WHERE m.user_id = x.id AND c.union_id = v_event.union_id
                        AND m.status IN ('active', 'approved') AND COALESCE(m.is_active, true)
                        AND m.chip_balance >= LEAST(v_satellite, v_event.price))
         -- OFFSET 0 keeps this on the player's own entries: as a plain join the
         -- planner re-read every tournament for each player (6.9 s; this is 0.1 s).
         AND EXISTS (SELECT 1 FROM public.tournament_players tp
                      CROSS JOIN LATERAL (SELECT t.union_id, t.start_time FROM public.tournaments t
                                           WHERE t.id = tp.tournament_id OFFSET 0) e
                      WHERE tp.user_id = x.id AND e.union_id = v_event.union_id
                        AND e.start_time > p_now - interval '60 days' AND e.start_time < p_now)
         AND NOT EXISTS (SELECT 1 FROM public.low_chip_notices n WHERE n.user_id = x.id
                      AND n.stage = 'mystery_bounty_invite' AND n.created_at > p_now - interval '167 hours')
    )
    SELECT x.id FROM (SELECT id FROM past UNION SELECT id FROM able) x
     WHERE NOT public.fn_ca_is_cert_account(x.id) AND NOT public.fn_ca_is_fixture_account(x.id)
     ORDER BY x.id
     LIMIT 500
  LOOP
    v_claim := public.fn_promo_message_claim(v_player, 'mystery_bounty_invite', 'mystery_bounty:' || v_event.id, 'push');
    CONTINUE WHEN (v_claim ->> 'ok') IS DISTINCT FROM 'true';
    INSERT INTO public.notifications (user_id, type, title, message, data, action_url)
    VALUES (
      v_player, 'tournament_starting',
      left('Tonight: ' || v_event.name || ', '
        || trim(to_char(v_event.start_time AT TIME ZONE 'America/Chicago', 'FMHH12:MI AM')) || ' CT', 120),
      trim(to_char(v_event.guaranteed_prize, 'FM999,999,999')) || ' Chips Guaranteed.'
        || COALESCE(' Satellites From ' || trim(to_char(ceil(v_satellite), 'FM999,999')) || ' Chips.', '')
        || ' Tap To See It.',
      jsonb_build_object('tournament_id', v_event.id, 'source', 'mystery_bounty_invite'),
      '/hub/club-arena/tournaments/' || v_event.id);
    PERFORM public.fn_promo_message_finish((v_claim ->> 'id')::uuid, 'push', 'sent');
    v_sent := v_sent + 1;
  END LOOP;
  RETURN v_sent;
END
$function$;
REVOKE ALL ON FUNCTION smarter_private.invite_past_mystery_bounty_players(timestamptz) FROM PUBLIC, anon, authenticated;

-- @probe-for: smarter_private.invite_past_mystery_bounty_players
DO $probe$
BEGIN
  -- Noon in Chicago: the clock check alone answers, and nobody is messaged.
  IF smarter_private.invite_past_mystery_bounty_players('2026-12-27 18:00+00') <> 0 THEN
    RAISE EXCEPTION 'the invitation left outside its hour';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
