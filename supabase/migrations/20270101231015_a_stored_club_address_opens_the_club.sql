-- 20270101231015_a_stored_club_address_opens_the_club.sql
--
-- A STORED CLUB ADDRESS OPENS THE CLUB (2027-01-01)
--
-- A club's page is /hub/club-arena/clubs/<id>. Three writers stored something else:
--   smarter_private.weekly_payout_finalize   /club/<id>                  (Weekly Rakeback Received)
--   fn_ca_promo_only_heater_scan             /hub/club-arena/club/<id>   (Promo-Only Heater)
--   fn_notification_action_url               /club/<id>                  (any kind with a club and no link)
-- /club/<id> is World Hub's page of a card room, which answers a club's id with
-- "Venue Not Found"; under /hub/club-arena it is no page at all. A phone push copies
-- the stored address (fn_mirror_notification_to_push_outbox: link, then action_url), so
-- a tapped push went there too, with no app code in between to correct it.
--
-- Two of the writers are corrected here. weekly_payout_finalize pays the weekly rakeback
-- and is not touched: fn_notification_fill_action_url already runs before every
-- notification is stored, and now also turns the old address of the club the notice
-- itself names into the right one. The push is queued from the stored row, after it.
--
-- '/club/' || v_pageid stays: a notice with page_type and page_id is about a page of
-- World Hub. No stored row changes; both bells already open the old ones.
--
-- Regression: tests/unit/aStoredClubAddressOpensTheClub.pg.test.ts and
-- tests/no-function-stores-a-card-room-address-for-a-club.law.test.ts.
--
-- @replaces-md5: public.fn_notification_action_url(text,jsonb,jsonb)=b9120a5238a41e1960da7ac244493dab
-- @replaces-md5: public.fn_notification_fill_action_url()=75cf1f6fe863aa76a27bb7f6889f6b4f
-- @replaces-md5: public.fn_ca_promo_only_heater_scan(integer)=872c0627b0e3018d66d00c01963d7550
-- @live-proof: md5(pg_get_functiondef('public.fn_notification_action_url(text,jsonb,jsonb)'::regprocedure))='1a920fe7e43e4f8e17558dcd595b998a' AND md5(pg_get_functiondef('public.fn_notification_fill_action_url()'::regprocedure))='8b8bede95d0707bc682c4013d95a3cb4' AND md5(pg_get_functiondef('public.fn_ca_promo_only_heater_scan(integer)'::regprocedure))='5ae00a8fe8ebebdce96364a0f7a9f1e6'

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.fn_notification_action_url(text,jsonb,jsonb)'::regprocedure)) <> 'b9120a5238a41e1960da7ac244493dab' THEN
    RAISE EXCEPTION 'fn_notification_action_url is not the reviewed definition';
  END IF;
  IF md5(pg_get_functiondef('public.fn_notification_fill_action_url()'::regprocedure)) <> '75cf1f6fe863aa76a27bb7f6889f6b4f' THEN
    RAISE EXCEPTION 'fn_notification_fill_action_url is not the reviewed definition';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_promo_only_heater_scan(integer)'::regprocedure)) <> '872c0627b0e3018d66d00c01963d7550' THEN
    RAISE EXCEPTION 'fn_ca_promo_only_heater_scan is not the reviewed definition';
  END IF;
END $pre$;

CREATE OR REPLACE FUNCTION public.fn_notification_action_url(p_type text, p_data jsonb, p_metadata jsonb)
 RETURNS text
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
DECLARE
    d          jsonb := COALESCE(p_metadata, '{}'::jsonb) || COALESCE(p_data, '{}'::jsonb);
    t          text  := COALESCE(btrim(p_type), '');
    ca         text  := '/hub/club-arena';
    v_table    text  := COALESCE(d->>'table_id',      d->>'tableId');
    v_union    text  := COALESCE(d->>'union_id',      d->>'unionId');
    v_club     text  := COALESCE(d->>'club_id',       d->>'clubId');
    v_post     text  := COALESCE(d->>'post_id',       d->>'postId');
    v_tourn    text  := COALESCE(d->>'tournament_id', d->>'tournamentId');
    v_convo    text  := COALESCE(d->>'conversation_id', d->>'conversationId');
    v_pagetype text  := COALESCE(d->>'page_type',     d->>'pageType');
    v_pageid   text  := COALESCE(d->>'page_id',       d->>'pageId');
    v_sender   text  := COALESCE(d->>'sender_id',     d->>'actor_id', d->>'senderId');
    v_username text;
    v_is_reel  boolean := (d->>'is_reel') = 'true' OR (d->>'post_type') = 'reel';
BEGIN
    IF t IN ('waitlist_seat_open','seat_available','waitlist_ready','table_ready') THEN
        RETURN CASE WHEN v_table IS NOT NULL THEN ca || '/table/' || v_table ELSE ca || '/waitlist' END;
    END IF;
    IF t IN ('table_invite','your_turn','your_turn_reminder','time_bank_active','hand_won') THEN
        RETURN CASE WHEN v_table IS NOT NULL THEN ca || '/table/' || v_table ELSE NULL END;
    END IF;
    IF t IN ('tournament_starting','tournament_start','tournament_registered') THEN
        RETURN CASE WHEN v_tourn IS NOT NULL THEN ca || '/tournaments/' || v_tourn ELSE ca || '/tournaments' END;
    END IF;
    IF t = 'union_invoice' THEN
        RETURN CASE WHEN v_union IS NOT NULL THEN ca || '/unions/' || v_union || '/statements' ELSE ca || '/unions' END;
    END IF;
    IF t IN ('settlement','settlement_failed') THEN
        IF v_union IS NOT NULL THEN RETURN ca || '/unions/' || v_union || '/settlement'; END IF;
        IF v_club  IS NOT NULL THEN RETURN ca || '/clubs/'  || v_club  || '/settlement'; END IF;
        RETURN ca || '/settlement-dashboard';
    END IF;
    IF t IN ('cashout_request','cashout_approved','cashout_denied') THEN
        RETURN CASE WHEN v_club IS NOT NULL THEN ca || '/clubs/' || v_club || '/financials' ELSE ca || '/wallet' END;
    END IF;
    IF t IN ('club_announcement','club_invite') THEN
        RETURN CASE WHEN v_club IS NOT NULL THEN ca || '/clubs/' || v_club ELSE NULL END;
    END IF;
    IF t IN ('bonus','promotion','rakeback') THEN
        RETURN CASE WHEN v_club IS NOT NULL THEN ca || '/clubs/' || v_club || '/promotions' ELSE ca || '/bonuses' END;
    END IF;
    IF t IN ('achievement','achievement_unlocked') THEN
        RETURN ca || '/achievements';
    END IF;
    IF t IN ('like','comment','mention','post_like','post_comment','reply','tag') THEN
        IF v_post IS NOT NULL THEN
            RETURN CASE WHEN v_is_reel THEN '/hub/reels?id=' || v_post ELSE '/hub/social-media?post=' || v_post END;
        END IF;
        RETURN '/hub/social-media';
    END IF;
    IF t IN ('friend_request','friend_accept','friend_accepted','new_follow','follow','follow_request') THEN
        IF v_sender IS NOT NULL THEN
            BEGIN
                SELECT username INTO v_username FROM public.profiles WHERE id = v_sender::uuid LIMIT 1;
            EXCEPTION WHEN OTHERS THEN
                v_username := NULL;
            END;
        END IF;
        RETURN CASE WHEN v_username IS NOT NULL AND btrim(v_username) <> ''
                    THEN '/hub/user/' || public.fn_url_encode_segment(v_username)
                    ELSE '/hub/friends' END;
    END IF;
    IF t IN ('message','direct_message','new_message') THEN
        RETURN CASE WHEN v_convo IS NOT NULL THEN '/hub/messenger?conversation=' || v_convo ELSE '/hub/messenger' END;
    END IF;
    IF v_pagetype IS NOT NULL AND v_pageid IS NOT NULL THEN
        IF v_pagetype = 'venue'  THEN RETURN '/hub/venues/' || v_pageid; END IF;
        IF v_pagetype = 'tour'   THEN RETURN '/hub/tours/'  || v_pageid; END IF;
        IF v_pagetype = 'series' THEN RETURN '/hub/series/' || v_pageid; END IF;
        RETURN '/club/' || v_pageid;
    END IF;
    IF v_club   IS NOT NULL THEN RETURN ca || '/clubs/' || v_club; END IF;
    IF v_pageid IS NOT NULL THEN RETURN '/hub/social-pages/' || v_pageid; END IF;
    IF v_post   IS NOT NULL THEN
        RETURN CASE WHEN v_is_reel THEN '/hub/reels?id=' || v_post ELSE '/hub/social-media?post=' || v_post END;
    END IF;
    IF v_tourn  IS NOT NULL THEN RETURN ca || '/tournaments/' || v_tourn; END IF;
    IF v_table  IS NOT NULL THEN RETURN ca || '/table/' || v_table; END IF;
    RETURN NULL;
END $function$
;

CREATE OR REPLACE FUNCTION public.fn_notification_fill_action_url()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
    v_club text := COALESCE(NEW.data->>'club_id', NEW.data->>'clubId', NEW.metadata->>'club_id', NEW.metadata->>'clubId');
BEGIN
    -- A writer that stored the old address of the club this notice names means the club.
    -- Any other /club/ address is a card room's page and is left as it was written.
    IF btrim(NEW.link) IN ('/club/' || v_club, '/hub/club-arena/club/' || v_club) THEN
        NEW.link := '/hub/club-arena/clubs/' || v_club;
    END IF;
    IF btrim(NEW.action_url) IN ('/club/' || v_club, '/hub/club-arena/club/' || v_club) THEN
        NEW.action_url := '/hub/club-arena/clubs/' || v_club;
    END IF;
    IF NULLIF(btrim(COALESCE(NEW.link, '')), '') IS NULL
       AND NULLIF(btrim(COALESCE(NEW.action_url, '')), '') IS NULL THEN
        BEGIN
            NEW.action_url := public.fn_notification_action_url(NEW.type, NEW.data, NEW.metadata);
        EXCEPTION WHEN OTHERS THEN
            RAISE WARNING 'fn_notification_fill_action_url failed for type %: %', NEW.type, SQLERRM;
        END;
    END IF;
    RETURN NEW;
END $function$
;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_only_heater_scan(p_limit integer DEFAULT 25)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_mult numeric;
  v_sent integer := 0;
  v_name text;
  r record;
BEGIN
  SELECT s.promo_only_heater_alert_multiplier INTO v_mult FROM public.ca_promo_only_policy s WHERE s.id;
  v_mult := COALESCE(v_mult, 10);

  FOR r IN
    WITH granted AS MATERIALIZED (
      SELECT g.club_id, g.user_id, sum(g.amount) AS promo
        FROM public.ca_promo_play_through_grants g
        JOIN public.profiles p ON p.id = g.user_id
       WHERE NOT COALESCE(p.is_horse, false)
       GROUP BY g.club_id, g.user_id
    ), held AS MATERIALIZED (
      SELECT x.club_id, x.user_id, x.promo,
             COALESCE(m.chip_balance, 0) + COALESCE((
               SELECT sum(ts.stack) FROM public.table_seats ts
                 JOIN public.tables t ON t.id = ts.table_id
                WHERE ts.user_id = x.user_id AND ts.club_id = x.club_id
                  AND ts.left_at IS NULL AND t.tournament_id IS NULL), 0) AS chips
        FROM granted x
        JOIN public.club_members m ON m.club_id = x.club_id AND m.user_id = x.user_id
    ), hot AS MATERIALIZED (
      SELECT h.* FROM held h WHERE h.chips >= GREATEST(h.promo * v_mult, 100)
    )
    SELECT h.club_id, h.user_id, h.promo, h.chips, c.owner_id,
           COALESCE(NULLIF(btrim(c.name), ''), 'Club') AS club_name
      FROM hot h
      JOIN public.clubs c ON c.id = h.club_id
     WHERE c.owner_id IS NOT NULL
       AND public.fn_ca_is_promo_only_player(h.club_id, h.user_id)
       AND NOT EXISTS (
         SELECT 1 FROM public.notifications n
          WHERE n.user_id = c.owner_id
            AND n.type = 'promo_heater_alert'
            AND n.data ->> 'player_id' = h.user_id::text
            AND n.data ->> 'club_id' = h.club_id::text
            -- Once, then again only when the run has doubled since the last one.
            AND h.chips < 2 * COALESCE((n.data ->> 'balance')::numeric, h.chips))
     ORDER BY h.chips DESC
     LIMIT LEAST(GREATEST(COALESCE(p_limit, 25), 1), 100)
  LOOP
    v_name := public.fn_notify_display_name(r.user_id);
    INSERT INTO public.notifications (user_id, type, title, message, link, action_url, data)
    VALUES (
      r.owner_id,
      'promo_heater_alert',
      'Promo-Only Heater: ' || v_name,
      v_name || ' (0 Deposits) Has ' || trim(to_char(r.chips, 'FM999,999,990.00')) || ' Chips In '
        || r.club_name || ' From ' || trim(to_char(r.promo, 'FM999,999,990.00')) || ' Promo Chips.',
      '/hub/club-arena/clubs/' || r.club_id::text,
      '/hub/club-arena/clubs/' || r.club_id::text,
      jsonb_build_object('club_id', r.club_id, 'player_id', r.user_id,
                         'balance', round(r.chips, 2), 'promo_granted', round(r.promo, 2))
    );
    v_sent := v_sent + 1;
  END LOOP;
  RETURN v_sent;
END;
$function$
;

REVOKE ALL ON FUNCTION public.fn_ca_promo_only_heater_scan(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_only_heater_scan(integer) TO service_role;

DO $post$
BEGIN
  IF md5(pg_get_functiondef('public.fn_notification_action_url(text,jsonb,jsonb)'::regprocedure)) <> '1a920fe7e43e4f8e17558dcd595b998a' THEN
    RAISE EXCEPTION 'fn_notification_action_url was not installed as written';
  END IF;
  IF md5(pg_get_functiondef('public.fn_notification_fill_action_url()'::regprocedure)) <> '8b8bede95d0707bc682c4013d95a3cb4' THEN
    RAISE EXCEPTION 'fn_notification_fill_action_url was not installed as written';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_promo_only_heater_scan(integer)'::regprocedure)) <> '5ae00a8fe8ebebdce96364a0f7a9f1e6' THEN
    RAISE EXCEPTION 'fn_ca_promo_only_heater_scan was not installed as written';
  END IF;
END $post$;

-- @probe-for: public.fn_notification_action_url
-- @probe-for: public.fn_notification_fill_action_url
-- @probe-for: public.fn_ca_promo_only_heater_scan
DO $probe$
DECLARE
  v_club text := gen_random_uuid()::text;
  v_user uuid;
  v_link text;
BEGIN
  IF public.fn_notification_action_url('a kind nobody named', jsonb_build_object('club_id', v_club), NULL)
       IS DISTINCT FROM '/hub/club-arena/clubs/' || v_club
     OR public.fn_notification_action_url('x', jsonb_build_object('page_type', 'club', 'page_id', v_club), NULL)
       IS DISTINCT FROM '/club/' || v_club THEN
    RAISE EXCEPTION 'a notice is addressed wrongly';
  END IF;
  -- Stored and undone; _push keeps it off every phone.
  SELECT p.id INTO v_user FROM public.profiles p LIMIT 1;
  IF v_user IS NOT NULL THEN
    INSERT INTO public.notifications (user_id, type, title, message, data, link)
    VALUES (v_user, 'rakeback_received', 'Probe', 'Probe',
            jsonb_build_object('club_id', v_club, '_push', 'probe'), '/club/' || v_club)
    RETURNING link INTO v_link;
    -- No row comes back when this player turned the kind off.
    IF v_link IS NOT NULL AND v_link <> '/hub/club-arena/clubs/' || v_club THEN
      RAISE EXCEPTION 'the old address of a club was stored: %', v_link;
    END IF;
  END IF;
  PERFORM public.fn_ca_promo_only_heater_scan(1);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
