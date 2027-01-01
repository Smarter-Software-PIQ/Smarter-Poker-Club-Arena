-- 20270101163046_an_owner_whose_club_is_still_empty_is_told_once.sql
--
-- AN OWNER WHOSE CLUB IS STILL EMPTY IS TOLD ONCE (2027-01-01).
--
-- WHAT WAS TRUE. A club nobody joins closes itself after seven days, and nothing
-- was ever said to its owner before that. Nine real clubs went that way in
-- December, most of them still called "Poker Club" and eight characters.
--
-- THE RULE. One day after a club opens, if nobody but its owner has ever been in
-- it, its owner gets one notice with his own invite link and one sentence on how
-- to use it. While the club still has the name it was given, the notice asks him
-- to name it first and opens Club Settings; otherwise it opens the club with Share
-- And Invite already up.
--
-- THE DAY IT CLOSES is in the notice, and is the closing rule's own answer. The age
-- was typed in the rule and again in its run; abandoned_club_age() is now the one
-- place, and abandoned_club_closes_on() asks the rule itself. A club that will not
-- close (in a union, the platform owner's, or holding diamonds, inventory, a ticket
-- or an open cashier request) is not told that it will. Which clubs close, and when,
-- does not change.
--
-- NEVER TWICE. smarter_private.empty_club_nudges holds one row a club, for good.
-- The row and the notice are written in one transaction, and the notice's id is
-- made from the club's, so neither exists without the other. Two ticks at once:
-- the second waits on the first one's row and then writes nothing.
--
-- NEVER TO: a certification or test club (ca_is_test_club), a Horse's club (a
-- Horse has no bell to read), a closed or suspended club, a union, the platform's
-- own club, a closed account, or an owner who turned club notices off. That owner
-- gets no row either. A club older than seven days is never written to, so the
-- first run does not reach back.
--
-- WHEN. ca-empty-club-nudge runs at minute 45, the quietest minute of the hour,
-- and the function itself refuses outside 10 AM to 8 PM Chicago, in summer and
-- winter. No existing tick fits: each reminder job belongs to one product and
-- stands down with that product's own switch.
--
-- DELIVERY is the notifications table, with the bell, the phone bridge, the
-- preferences and the audience rule that are already on it. Nothing the poker
-- engine reads or writes is altered; clubs and club_members are read only.
--
-- @notification-audience: club_empty_nudge=person
-- @standalone-clubs: the same notice for both; the union test only keeps the union's own owner, whom the rule adds, from counting as a player who joined.
-- @replaces-md5: smarter_private.notification_audience(text)=942ea9a1ef1b77cd2298030f1e456740
-- @replaces-md5: smarter_private.abandoned_club_reason(uuid)=3487898f4a229a89518f6152f3e63260
-- @replaces-md5: smarter_private.close_abandoned_clubs_tick()=996a4ca8f94365247d04ef95a110a76d
-- @replaces-md5: smarter_private.abandoned_club_age()=none
-- @replaces-md5: smarter_private.abandoned_club_reason_at(uuid,timestamp with time zone)=none
-- @replaces-md5: smarter_private.abandoned_club_closes_on(uuid)=none
-- @replaces-md5: smarter_private.ca_is_test_club(uuid)=none
-- @replaces-md5: smarter_private.empty_clubs_due(timestamp with time zone)=none
-- @replaces-md5: smarter_private.empty_club_nudge_tick(timestamp with time zone)=none
-- @live-proof: smarter_private.notification_audience('club_empty_nudge') = 'person' AND smarter_private.notification_audience('table_invite') = 'club'
-- @live-proof: md5(pg_get_functiondef('smarter_private.notification_audience(text)'::regprocedure)) = '90064d36a136d31a398c5d5a7fc6ec5f'
-- @live-proof: md5(pg_get_functiondef('smarter_private.abandoned_club_reason(uuid)'::regprocedure)) = 'dfd7c632b441bca8dbff0926693ffa5e'
-- @live-proof: md5(pg_get_functiondef('smarter_private.close_abandoned_clubs_tick()'::regprocedure)) = '5c4ee8f19af45538f82cb254c72a2e70'
-- @live-proof: EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'ca-empty-club-nudge' AND active)
-- @live-proof: NOT has_function_privilege('authenticated', 'smarter_private.empty_club_nudge_tick(timestamp with time zone)', 'EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('smarter_private.notification_audience(text)'::regprocedure)) <> '942ea9a1ef1b77cd2298030f1e456740' THEN
    RAISE EXCEPTION 'notification_audience is not the definition this was written against';
  END IF;
  IF md5(pg_get_functiondef('smarter_private.abandoned_club_reason(uuid)'::regprocedure)) <> '3487898f4a229a89518f6152f3e63260'
     OR md5(pg_get_functiondef('smarter_private.close_abandoned_clubs_tick()'::regprocedure)) <> '996a4ca8f94365247d04ef95a110a76d' THEN
    RAISE EXCEPTION 'the closing rule is not the definition this was written against';
  END IF;
END $pre$;

-- The whole list 20270101041530 installed, with club_empty_nudge: it is about the
-- owner's own club and goes to nobody else.
CREATE OR REPLACE FUNCTION smarter_private.notification_audience(p_type text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO 'pg_catalog'
AS $function$
  SELECT CASE WHEN p_type IN (
      'accounting_invoice', 'accounting_invoice_detail', 'agent_weekly_statement',
       'bankroll_challenge_ended', 'bonus', 'cashout_approved', 'cashout_cancelled',
       'cashout_denied', 'cashout_expired_refund', 'cashout_overdue',
       'cashout_prebreach_warning', 'cashout_request', 'cashout_request_escrow',
       'chip_request', 'club_empty_nudge', 'club_invite', 'club_invite_joined', 'club_invite_signup',
       'club_invite_verified', 'club_join_request', 'club_member_left', 'club_monthly_pnl',
       'club_role_changed', 'club_security', 'credit_approved', 'credit_cancelled',
       'credit_denied', 'credit_request', 'diamond_spin_owner_credit',
       'diamond_spin_settlement', 'dispute_resolved', 'financial_digest',
       'financial_incident', 'guarantee_bank_short', 'invoice_overdue_reminder',
       'invoice_payment_corrected', 'invoice_payment_not_received',
       'invoice_payment_reported', 'invoice_reminder', 'kings_club_ad_offer_unlocked',
       'kings_club_reload_ready', 'member_joined', 'new_message', 'pnm_follow_update',
       'promo_follow_up', 'promo_heater_alert', 'promo_play_through', 'promo_weekly_report',
       'rakeback_received', 'referral_agent_goal_reached', 'referral_email_unverified',
       'referral_phone_unverified', 'referral_rakeback_paid', 'referral_signup_chips_owed',
       'referral_verified_unlocked', 'referral_verify_to_be_paid', 'relaunch_chips_landed',
       'settlement', 'settlement_dispute_filed', 'system', 'ticket_cancelled',
       'ticket_received', 'tournament_cash', 'trivia_nightly_reminder', 'trivia_round_open',
       'union_invoice', 'union_statements_issued', 'weekly_rakeback_credit',
       'welcome_back_chips'
    ) THEN 'person' ELSE 'club' END
$function$;

REVOKE ALL ON FUNCTION smarter_private.notification_audience(text) FROM PUBLIC, anon, authenticated;

CREATE TABLE smarter_private.empty_club_nudges (
  club_id uuid PRIMARY KEY,
  owner_id uuid NOT NULL,
  notification_id uuid NOT NULL UNIQUE,
  invite_code text NOT NULL,
  asked_for_a_name boolean NOT NULL,
  sent_at timestamptz NOT NULL
);
ALTER TABLE smarter_private.empty_club_nudges ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE smarter_private.empty_club_nudges FROM PUBLIC, anon, authenticated, service_role;

-- A club the platform made to test itself. The owner's account says so while it is
-- marked; some early certification accounts lost the mark, so the names and the
-- description the certificates write are read too. The three ids are one-off test
-- clubs from before either existed.
CREATE OR REPLACE FUNCTION smarter_private.ca_is_test_club(p_club_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.clubs c
     WHERE c.id = p_club_id
       AND (c.id IN ('e14bc9f7-736d-425f-8f2c-e78305ebac1d',  -- Lightning Internal Pilot
                     'adc6b650-5b9b-4e1c-944e-43230f5ccc87',  -- RH Verify 11020815
                     'fae7f1b7-e4cc-451b-b388-616c41c549b8')  -- Audit Club 139667
            OR c.name ~ '^(Cert (RH|HU) [0-9]{8}$|(Preset )?Crest Cert )'
            OR c.description LIKE '%(reserved certification accounts only)%'
            OR COALESCE(public.fn_ca_is_fixture_account(c.owner_id), false)));
$function$;

-- How long an empty club stays open. The rule that closes it, the run that looks
-- for it and the notice that names the day all read this one line.
CREATE OR REPLACE FUNCTION smarter_private.abandoned_club_age()
 RETURNS interval
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO 'pg_catalog'
AS $function$ SELECT interval '7 days' $function$;

-- 20261231085204's rule, word for word, asked about any moment instead of now.
CREATE OR REPLACE FUNCTION smarter_private.abandoned_club_reason_at(p_club_id uuid, p_at timestamptz)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT CASE
           WHEN NOT EXISTS (SELECT 1 FROM public.club_members m
                             WHERE m.club_id = c.id AND m.user_id <> c.owner_id)
             THEN 'Closed Automatically: Nobody Joined Within 7 Days'
           WHEN NOT EXISTS (SELECT 1 FROM public.table_seats s JOIN public.tables t ON t.id = s.table_id
                             WHERE t.club_id = c.id)
            AND NOT EXISTS (SELECT 1 FROM public.tournament_players p JOIN public.tournaments t ON t.id = p.tournament_id
                             WHERE t.club_id = c.id)
            AND NOT EXISTS (SELECT 1 FROM public.chip_ledger l
                             WHERE l.club_id = c.id AND l.category NOT IN ('mint', 'club_opening_allocation'))
             THEN 'Closed Automatically: Nothing Happened Within 7 Days'
         END
    FROM public.clubs c
   WHERE c.id = p_club_id
     AND c.lifecycle_status = 'active'
     AND c.asset = 'chips'
     AND c.created_at <= p_at - smarter_private.abandoned_club_age()
     AND c.union_id IS NULL
     AND NOT COALESCE(c.is_union, false)
     AND NOT COALESCE(c.is_platform, false)
     AND NOT EXISTS (SELECT 1 FROM public.unions u WHERE u.id = c.id)
     AND NOT EXISTS (SELECT 1 FROM public.union_clubs uc WHERE uc.club_id = c.id OR uc.union_id = c.id)
     -- Never a club the platform owner owns.
     AND NOT EXISTS (SELECT 1 FROM public.ca_incident_recipients r
                      WHERE r.scope = 'platform' AND r.active AND r.user_id = c.owner_id);
$function$;

CREATE OR REPLACE FUNCTION smarter_private.abandoned_club_reason(p_club_id uuid)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$ SELECT smarter_private.abandoned_club_reason_at(p_club_id, now()) $function$;

-- 20261231175831's run, with the age read from the line above.
CREATE OR REPLACE FUNCTION smarter_private.close_abandoned_clubs_tick()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_club uuid;
  v_closed jsonb;
  v_refused jsonb := '[]'::jsonb;
BEGIN
  IF public.fn_platform_frozen() THEN
    RETURN jsonb_build_object('closed', NULL, 'reason', 'platform_frozen');
  END IF;
  FOR v_club IN
    SELECT c.id FROM public.clubs c
     WHERE c.lifecycle_status = 'active' AND c.created_at <= now() - smarter_private.abandoned_club_age()
       AND smarter_private.abandoned_club_reason(c.id) IS NOT NULL
     ORDER BY random() LIMIT 5
  LOOP
    v_closed := NULL;
    BEGIN
      v_closed := smarter_private.close_abandoned_club(v_club);
    EXCEPTION WHEN OTHERS THEN
      IF SQLSTATE IN ('40P01', '40001', '57014', '53300') THEN
        RAISE;
      END IF;
      v_refused := v_refused || jsonb_build_object('club_id', v_club, 'why', SQLERRM);
      RAISE WARNING 'abandoned club % stays open: %', v_club, SQLERRM;
    END;
    IF v_closed IS NOT NULL THEN
      -- The club is closed. Telling its owner never undoes that.
      BEGIN
        INSERT INTO public.notifications (user_id, type, title, message, action_url, data)
        SELECT c.owner_id, 'system', 'Your Club Was Closed',
               c.name || CASE WHEN v_closed ->> 'reason' LIKE '%Nobody Joined%'
                              THEN ' Closed Because Nobody Joined It Within 7 Days.'
                              ELSE ' Closed Because Nothing Happened In It Within 7 Days.' END,
               '/hub/club-arena',
               jsonb_build_object('kind', 'abandoned_club_closed', 'club_id', c.id)
          FROM public.clubs c WHERE c.id = v_club;
      EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'abandoned club % closed, but its owner was not told: %', v_club, SQLERRM;
      END;
      RETURN jsonb_build_object('closed', v_closed, 'refused', v_refused);
    END IF;
  END LOOP;
  RETURN jsonb_build_object('closed', NULL, 'refused', v_refused);
END
$function$;

-- The day, in Chicago, this club closes if nothing changes, or NULL when it will
-- not. Runs end at 17:57 UTC (close-abandoned-clubs), so a club that comes of age
-- after that closes the next morning. The rule is asked about that moment; what is
-- held below is what makes the closing door refuse a club nobody joined.
CREATE OR REPLACE FUNCTION smarter_private.abandoned_club_closes_on(p_club_id uuid)
 RETURNS date
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT (a.at AT TIME ZONE 'UTC')::date
         + CASE WHEN (a.at AT TIME ZONE 'UTC')::time > time '17:57' THEN 1 ELSE 0 END
    FROM public.clubs c
   CROSS JOIN LATERAL (SELECT c.created_at + smarter_private.abandoned_club_age() AS at) a
   WHERE c.id = p_club_id
     AND smarter_private.abandoned_club_reason_at(c.id, a.at) IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.club_diamond_wallets w WHERE w.club_id = c.id AND w.balance <> 0)
     AND NOT EXISTS (SELECT 1 FROM public.club_members m WHERE m.club_id = c.id AND m.diamonds <> 0)
     AND NOT EXISTS (SELECT 1 FROM public.promo_vault_inventory i WHERE i.club_id = c.id AND i.quantity <> 0)
     AND NOT EXISTS (SELECT 1 FROM public.tournament_tickets k WHERE k.club_id = c.id AND k.status = 'issued')
     AND NOT EXISTS (SELECT 1 FROM public.chip_requests r WHERE r.club_id = c.id AND r.status = 'pending')
     AND NOT EXISTS (SELECT 1 FROM public.cashout_requests r
                      WHERE r.club_id = c.id AND (r.status = 'pending' OR (r.status = 'approved' AND r.completed_at IS NULL)));
$function$;

-- The clubs whose owners are owed the notice at p_at.
CREATE OR REPLACE FUNCTION smarter_private.empty_clubs_due(p_at timestamptz)
 RETURNS TABLE (club_id uuid, owner_id uuid, club_name text, unnamed boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT c.id, c.owner_id, c.name, c.name ~ '^Poker Club [0-9a-f]{8}$'
    FROM public.clubs c
    JOIN public.profiles p ON p.id = c.owner_id
   WHERE c.created_at <= p_at - interval '1 day'
     AND c.created_at > p_at - smarter_private.abandoned_club_age()
     AND c.lifecycle_status = 'active'
     AND COALESCE(c.status, 'active') = 'active'
     AND c.asset = 'chips'
     AND NOT COALESCE(c.is_union, false)
     AND NOT COALESCE(c.is_platform, false)
     AND p.status IS DISTINCT FROM 'deleted'
     -- A Horse has no bell: nobody would read it.
     AND NOT COALESCE(p.is_horse, false)
     AND NOT EXISTS (SELECT 1 FROM smarter_private.empty_club_nudges n WHERE n.club_id = c.id)
     -- Anybody at all, waiting or gone again. The union's own owner is put in every
     -- club of his union by rule and did not join it.
     AND NOT EXISTS (
       SELECT 1 FROM public.club_members m
        WHERE m.club_id = c.id AND m.user_id <> c.owner_id
          AND NOT EXISTS (SELECT 1 FROM public.unions u
                           WHERE u.id = c.union_id AND u.owner_id = m.user_id))
     AND NOT EXISTS (
       SELECT 1 FROM public.notification_preferences np
        WHERE np.user_id = c.owner_id
          AND (COALESCE(np.mute_all, false)
               OR public.fn_notification_pref_off(
                    np.push_type_prefs -> public.fn_notification_type_pref_key('club_empty_nudge'), p_at)))
     AND NOT EXISTS (
       SELECT 1 FROM public.user_notification_preferences up
        WHERE up.user_id = c.owner_id AND up.club_updates IS FALSE)
     AND NOT smarter_private.ca_is_test_club(c.id);
$function$;

CREATE OR REPLACE FUNCTION smarter_private.empty_club_nudge_tick(p_at timestamptz DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_hour integer := extract(hour FROM p_at AT TIME ZONE 'America/Chicago');
  v_club uuid;
  c record;
  v_link jsonb;
  v_code text;
  v_note uuid;
  v_path text;
  v_sent integer := 0;
  v_refused jsonb := '[]'::jsonb;
  v_claims text := current_setting('request.jwt.claims', true);
  v_sub text := current_setting('request.jwt.claim.sub', true);
BEGIN
  IF v_hour < 10 OR v_hour >= 20 THEN
    RETURN jsonb_build_object('sent', 0, 'reason', 'quiet_hours');
  END IF;
  FOR v_club IN SELECT d.club_id FROM smarter_private.empty_clubs_due(p_at) d ORDER BY d.club_id LIMIT 50
  LOOP
    BEGIN
      -- Read again: somebody may have joined since the list was made.
      SELECT * INTO c FROM smarter_private.empty_clubs_due(p_at) d WHERE d.club_id = v_club;
      CONTINUE WHEN NOT FOUND;
      -- The same link his own Share And Invite screen shows him.
      PERFORM set_config('request.jwt.claims',
        jsonb_build_object('sub', c.owner_id, 'role', 'authenticated')::text, true);
      PERFORM set_config('request.jwt.claim.sub', c.owner_id::text, true);
      v_link := public.fn_club_invite_link(c.club_id);
      PERFORM set_config('request.jwt.claims', COALESCE(v_claims, ''), true);
      PERFORM set_config('request.jwt.claim.sub', COALESCE(v_sub, ''), true);
      v_code := v_link ->> 'code';
      IF (v_link ->> 'success')::boolean IS NOT TRUE OR v_code IS NULL THEN
        RAISE EXCEPTION 'no invite link: %', v_link;
      END IF;
      v_note := smarter_private.notification_producer_id('empty-club-nudge', c.club_id::text);
      INSERT INTO smarter_private.empty_club_nudges
        (club_id, owner_id, notification_id, invite_code, asked_for_a_name, sent_at)
      VALUES (c.club_id, c.owner_id, v_note, v_code, c.unnamed, p_at)
      ON CONFLICT (club_id) DO NOTHING;
      CONTINUE WHEN NOT FOUND;
      v_path := '/hub/club-arena/clubs/' || c.club_id::text
        || CASE WHEN c.unnamed THEN '/settings' ELSE '?invite=1' END;
      INSERT INTO public.notifications (id, user_id, type, title, message, link, action_url, data)
      VALUES (v_note, c.owner_id, 'club_empty_nudge', 'Nobody Has Joined Your Club Yet',
        COALESCE('A Club Nobody Joins Closes On '
                 || to_char(smarter_private.abandoned_club_closes_on(c.club_id), 'FMDay, FMMonth FMDD') || '. ', '')
          || CASE WHEN c.unnamed THEN 'Name Your Club First, In Club Settings. Then Text This Link To Your Players So They Can Join: '
                  ELSE 'Text This Link To Your Players So They Can Join ' || left(c.club_name, 40) || ': ' END
          || 'https://smarter.poker/i/' || v_code,
        v_path, v_path,
        jsonb_build_object('club_id', c.club_id, 'invite_code', v_code, 'asked_for_a_name', c.unnamed))
      RETURNING id INTO v_note;
      IF v_note IS NULL THEN
        -- A guard kept the notice out, so there is no receipt either.
        RAISE EXCEPTION 'the notice was not accepted';
      END IF;
      v_sent := v_sent + 1;
    EXCEPTION WHEN OTHERS THEN
      v_refused := v_refused || jsonb_build_object('club_id', v_club, 'why', SQLERRM);
      RAISE WARNING 'empty club % was not written to: %', v_club, SQLERRM;
    END;
  END LOOP;
  -- One bad club never holds up the others, and never stays quiet either: once
  -- there is nobody left to write to, the run fails and the cron check names it.
  IF v_sent = 0 AND v_refused <> '[]'::jsonb THEN
    RAISE EXCEPTION 'empty club nudge refused: %', v_refused;
  END IF;
  RETURN jsonb_build_object('sent', v_sent, 'refused', v_refused);
END
$function$;

REVOKE ALL ON FUNCTION smarter_private.abandoned_club_age() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.abandoned_club_reason_at(uuid, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.abandoned_club_reason(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.close_abandoned_clubs_tick() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.abandoned_club_closes_on(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.ca_is_test_club(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.empty_clubs_due(timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.empty_club_nudge_tick(timestamptz) FROM PUBLIC, anon, authenticated;

-- periodic-work: the clock is the product: one reminder, a day after a club opens,
-- in the owner's daytime.
DO $cron$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule(
      'ca-empty-club-nudge',
      '45 15-23,0-1 * * *',
      $job$SET statement_timeout = '20s'; SET lock_timeout = '1s'; SELECT smarter_private.empty_club_nudge_tick();$job$
    );
  END IF;
END
$cron$;

DO $post$
BEGIN
  IF md5(pg_get_functiondef('smarter_private.notification_audience(text)'::regprocedure)) <> '90064d36a136d31a398c5d5a7fc6ec5f'
     OR md5(pg_get_functiondef('smarter_private.abandoned_club_reason(uuid)'::regprocedure)) <> 'dfd7c632b441bca8dbff0926693ffa5e'
     OR md5(pg_get_functiondef('smarter_private.close_abandoned_clubs_tick()'::regprocedure)) <> '5c4ee8f19af45538f82cb254c72a2e70' THEN
    RAISE EXCEPTION 'a function is not installed as this file writes it';
  END IF;
END $post$;

-- Every notice below is unwound with the block: nobody is told anything by the install.
-- @probe-for: smarter_private.notification_audience
-- @probe-for: smarter_private.ca_is_test_club
-- @probe-for: smarter_private.abandoned_club_age
-- @probe-for: smarter_private.abandoned_club_reason_at
-- @probe-for: smarter_private.abandoned_club_reason
-- @probe-for: smarter_private.abandoned_club_closes_on
-- @probe-exempt: smarter_private.close_abandoned_clubs_tick it would close a real club inside the install; it runs in tests/unit/anAbandonedClubClosesItself.pg.test.ts
-- @probe-for: smarter_private.empty_clubs_due
-- @probe-for: smarter_private.empty_club_nudge_tick
DO $probe$
DECLARE
  v_noon timestamptz := (date_trunc('day', now() AT TIME ZONE 'America/Chicago') + interval '12 hours') AT TIME ZONE 'America/Chicago';
  v_answer jsonb;
  v_due bigint;
BEGIN
  IF smarter_private.notification_audience('club_empty_nudge') <> 'person' OR smarter_private.notification_audience('table_invite') <> 'club' THEN
    RAISE EXCEPTION 'an audience is wrong';
  END IF;
  IF smarter_private.ca_is_test_club(gen_random_uuid()) THEN
    RAISE EXCEPTION 'a club that does not exist is a test club';
  END IF;
  IF smarter_private.empty_club_nudge_tick(v_noon - interval '5 hours') ->> 'reason' IS DISTINCT FROM 'quiet_hours' THEN
    RAISE EXCEPTION 'it runs at seven in the morning';
  END IF;
  IF smarter_private.abandoned_club_age() <> interval '7 days'
     OR smarter_private.abandoned_club_closes_on(gen_random_uuid()) IS NOT NULL
     OR EXISTS (SELECT 1 FROM public.clubs c
                 WHERE smarter_private.abandoned_club_reason(c.id)
                       IS DISTINCT FROM smarter_private.abandoned_club_reason_at(c.id, now())) THEN
    RAISE EXCEPTION 'the closing rule changed';
  END IF;
  SELECT count(*) INTO v_due FROM smarter_private.empty_clubs_due(v_noon);
  v_answer := smarter_private.empty_club_nudge_tick(v_noon);
  IF (v_answer ->> 'sent')::bigint <> LEAST(v_due, 50) OR v_answer -> 'refused' <> '[]'::jsonb THEN
    RAISE EXCEPTION 'the real clubs: % due, %', v_due, v_answer;
  END IF;
  IF (smarter_private.empty_club_nudge_tick(v_noon) ->> 'sent')::bigint <> GREATEST(v_due - 50, 0) THEN
    RAISE EXCEPTION 'a second run wrote again';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
