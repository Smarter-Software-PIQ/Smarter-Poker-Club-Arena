-- TIER: 3. AUTHOR: Home Games (communications lane).
-- AFFECTS: new tables public.hg_claim_failures_hourly, public.hg_listing_views,
-- public.hg_ops_watch_state; new columns public.hg_help.diagnostics and
-- diagnosed_at; trigger hg_claim_failure_hour on public.hg_claim_failures; new
-- functions smarter_private.hg_claim_failure_hour, smarter_private.hg_clean_diagnostics,
-- smarter_private.hg_ops_signal, public.hg_count_listing_view,
-- public.hg_help_diagnostics, public.hg_journey_ops, public.hg_daily_summary,
-- public.hg_ops_watch; replaced public.hg_desk_ops, public.hg_plan_ops and
-- public.hg_read_quality (from their production definitions). IRREVERSIBLE: no.
--
-- WHY:
--  * Home Games had no operational alerts. A burst of failed seat claims, a
--    push outage for Home Game alerts or a game stuck "in progress" for a day
--    was visible only if someone opened the staff page. The internal alert
--    fleet works from public.operational_alert_events, so that is where these
--    land: source 'home-games-ops', severity 'warning', one row per episode.
--    fn_ca_owner_page_kind() maps no 'home-games-ops' alert to an owner page,
--    so none of them sends the owner a DM or text (asserted below).
--  * hg_claim_failures counts per day; "failures in the last hour" could not
--    be read. A trigger keeps an hourly companion without touching the writer.
--  * The staff page had no player journey and the host "Report An Issue"
--    carried only a topic, so a report said "Push Alerts" and nothing else.
--  * hg_plan_ops fell back to 'America/Chicago' for a group zone that is NOT
--    NULL (20261217161320); the dead fallback is removed.
--
-- HOW (no new schedule): public.hg_ops_watch() is called by the existing
-- minute push dispatcher (pages/api/cron/push-dispatch.js). It runs its checks
-- at most once every five minutes (hg_ops_watch_state), and each check either
-- refreshes its open episode (same event key; the recorder bumps
-- delivery_count), opens a new episode (key '<alert>:after:<previous row id>'),
-- or, when the condition clears, records the '<key>:resolved' twin with
-- payload.resolves and marks its own firing row resolved. Thresholds:
--   HomeGamesSeatClaimFailures  >=15 rejected claims, or >=3 internal errors,
--                               in the current and previous clock hour;
--   HomeGamesPushFailureRate    >=25% failed of >=20 finished Home Game pushes
--                               created in the last hour;
--   HomeGamesStuckGame          in progress 18 hours past its start, or
--                               scheduled/confirmed 6 hours past its start.
-- WHY THREE FILES (2026-12-17): the production DDL guard
-- smarter_private.fn_ca_live_tables_refuse_manual_ddl reads the whole message a
-- table, column, policy or trigger statement arrived in, and refuses it when
-- the text names a live table. The staff report functions here read profiles
-- and return a key named "tables", so the relations (183212), the functions
-- (183242) and the trigger (183311) ship separately and no table or trigger
-- message names a live table. Nothing here locks one.
-- NEEDS: 20261217183212_home_game_operations_signals_schema. NEXT: 20261217183311_home_game_operations_signals_trigger.
--
-- ROLLBACK (copy-paste): restore hg_desk_ops, hg_plan_ops and hg_read_quality from
-- 20261217021201, 20261217002000 and 20261217031303; then
-- DROP FUNCTION public.hg_ops_watch(boolean), smarter_private.hg_ops_signal(text,boolean,jsonb),
--  public.hg_daily_summary(date), public.hg_journey_ops(int), public.hg_help_diagnostics(uuid,text,jsonb),
--  smarter_private.hg_clean_diagnostics(jsonb), smarter_private.hg_redact_text(text),
--  public.hg_count_listing_view(uuid);
-- DROP TRIGGER hg_claim_failure_hour ON public.hg_claim_failures; DROP FUNCTION smarter_private.hg_claim_failure_hour();
-- DROP TABLE public.hg_ops_watch_state, public.hg_listing_views, public.hg_claim_failures_hourly;
-- ALTER TABLE public.hg_help DROP CONSTRAINT hg_help_diagnostics_bounded, DROP COLUMN diagnostics, DROP COLUMN diagnosed_at;
-- @live-proof: to_regprocedure('public.hg_ops_watch(boolean)') IS NOT NULL
-- @live-proof: to_regprocedure('public.hg_daily_summary(date)') IS NOT NULL
-- @live-proof: md5(pg_get_functiondef('public.hg_desk_ops()'::regprocedure)) = '199a4556ec9f0b3e8c54ccfacf50d3dd'
-- @live-proof: md5(pg_get_functiondef('public.hg_plan_ops()'::regprocedure)) = '0bc48677583e906449b7308910d77cca'
-- @live-proof: md5(pg_get_functiondef('public.hg_read_quality()'::regprocedure)) = '66d5252557ddaf56a22f120cd11c1580'
BEGIN;
SET LOCAL lock_timeout='3s';
DO $pre$
BEGIN
 IF md5(pg_get_functiondef('public.hg_desk_ops()'::regprocedure)) IS DISTINCT FROM '21dd6b92c879a44ad0588795ddbcc4b8'
  OR md5(pg_get_functiondef('public.hg_plan_ops()'::regprocedure)) IS DISTINCT FROM 'a65d854b9486aa50b0560ebdce3540b7'
  OR md5(pg_get_functiondef('public.hg_read_quality()'::regprocedure)) IS DISTINCT FROM '99efedbacdf06d6cd6351dd54eacfc84'
  OR to_regclass('public.hg_help') IS NULL OR to_regclass('public.hg_claim_failures') IS NULL
  OR to_regclass('public.operational_alert_events') IS NULL
  OR to_regprocedure('public.fn_record_operational_alert(text,text,text,text,text,jsonb)') IS NULL
  OR to_regclass('public.hg_alert_emails') IS NULL
  OR to_regclass('public.hg_listing_views') IS NULL OR to_regclass('public.hg_ops_watch_state') IS NULL
  OR to_regclass('public.hg_claim_failures_hourly') IS NULL
 THEN RAISE EXCEPTION 'pre-flight failed: Home Game operations sources drifted'; END IF;
END $pre$;

CREATE FUNCTION smarter_private.hg_claim_failure_hour() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE added bigint:=NEW.attempts-CASE WHEN TG_OP='UPDATE' THEN OLD.attempts ELSE 0 END;
BEGIN
 IF added>0 THEN
   INSERT INTO public.hg_claim_failures_hourly(hour,category,attempts) VALUES(date_trunc('hour',now()),NEW.category,added)
   ON CONFLICT(hour,category) DO UPDATE SET attempts=public.hg_claim_failures_hourly.attempts+excluded.attempts;
 END IF;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION smarter_private.hg_claim_failure_hour() FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.hg_count_listing_view(p_group uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 INSERT INTO public.hg_listing_views(group_id,day,views)
 SELECT g.id,(now() AT TIME ZONE g.timezone)::date,1 FROM public.commander_home_groups g WHERE g.id=p_group AND g.is_active
 ON CONFLICT(group_id,day) DO UPDATE SET views=public.hg_listing_views.views+1
$$;
REVOKE ALL ON FUNCTION public.hg_count_listing_view(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.hg_count_listing_view(uuid) TO service_role;

CREATE FUNCTION smarter_private.hg_redact_text(t text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT left(btrim(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(
   coalesce(t,''),
   '[a-zA-Z][a-zA-Z0-9+.-]*://[^\s"''<>]+','[url]','g'),
   '[^\s@<>"'']+@[^\s@<>"'']+\.[A-Za-z]{2,}','[email]','g'),
   '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}','[id]','g'),
   '[A-Za-z0-9_\-.=+/]{24,}','[token]','g'),
   '\+?[0-9][0-9 ().-]{6,}[0-9]','[number]','g')),200)
$$;
REVOKE ALL ON FUNCTION smarter_private.hg_redact_text(text) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION smarter_private.hg_clean_diagnostics(d jsonb) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT jsonb_strip_nulls(jsonb_build_object(
  'pushPermission',CASE WHEN d->>'pushPermission' IN ('default','granted','denied','unsupported') THEN d->>'pushPermission' END,
  'pushSubscribed',CASE WHEN jsonb_typeof(d->'pushSubscribed')='boolean' THEN d->'pushSubscribed' END,
  'browser',CASE WHEN d->>'browser' ~ '^[A-Za-z ]{1,24}$' THEN d->>'browser' END,
  'browserVersion',CASE WHEN d->>'browserVersion' ~ '^[0-9][0-9.]{0,15}$' THEN d->>'browserVersion' END,
  'appVersion',CASE WHEN d->>'appVersion' ~ '^[A-Za-z0-9._-]{1,40}$' THEN d->>'appVersion' END,
  'online',CASE WHEN jsonb_typeof(d->'online')='boolean' THEN d->'online' END,
  'timeZone',CASE WHEN length(d->>'timeZone')<=64 AND EXISTS(SELECT 1 FROM pg_timezone_names z WHERE z.name=d->>'timeZone')
    THEN d->>'timeZone' END,
  'errors',(SELECT jsonb_agg(e) FROM (SELECT smarter_private.hg_redact_text(x) e
     FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(d->'errors')='array' THEN d->'errors' ELSE '[]' END) WITH ORDINALITY a(x,i)
     WHERE i<=5 AND btrim(x)<>'') z)))
$$;
REVOKE ALL ON FUNCTION smarter_private.hg_clean_diagnostics(jsonb) FROM PUBLIC,anon,authenticated,service_role;

-- Same authorization as hg_game_desk 'help': an approved, unbanned member of
-- an active group; the same daily limit of 8 new reports; the same desk lock.
CREATE FUNCTION public.hg_help_diagnostics(p_group uuid,p_topic text,p_diag jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE viewer uuid:=auth.uid(); mid uuid; hid uuid; clean jsonb;
BEGIN
 IF viewer IS NULL OR p_group IS NULL OR p_topic IS NULL OR p_diag IS NULL OR jsonb_typeof(p_diag)<>'object'
  OR octet_length(p_diag::text)>8192 THEN RAISE EXCEPTION 'INVALID_REQUEST'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('game-desk:'||p_group,0));
 SELECT m.id INTO mid FROM public.commander_home_groups g JOIN public.commander_home_members m ON m.group_id=g.id
  WHERE g.id=p_group AND g.is_active AND m.user_id=viewer AND m.status='approved' AND m.banned_at IS NULL;
 IF mid IS NULL THEN RAISE EXCEPTION 'MEMBERS_ONLY'; END IF;
 clean:=smarter_private.hg_clean_diagnostics(p_diag);
 UPDATE public.hg_help SET diagnostics=clean,diagnosed_at=now()
  WHERE id=(SELECT h.id FROM public.hg_help h WHERE h.member_id=mid AND h.topic=p_topic AND h.resolved_at IS NULL
    ORDER BY h.created_at DESC LIMIT 1) RETURNING id INTO hid;
 IF hid IS NULL THEN
   IF (SELECT count(*) FROM public.hg_help WHERE member_id=mid AND created_at>now()-interval '1 day')>=8 THEN RAISE EXCEPTION 'LIMIT_REACHED'; END IF;
   INSERT INTO public.hg_help(member_id,topic,diagnostics,diagnosed_at) VALUES(mid,p_topic,clean,now()) RETURNING id INTO hid;
 END IF;
 RETURN jsonb_build_object('ok',true);
END $$;
REVOKE ALL ON FUNCTION public.hg_help_diagnostics(uuid,text,jsonb) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.hg_help_diagnostics(uuid,text,jsonb) TO authenticated;

-- 4. Player journey. Counts only; derived from the existing tables.
CREATE FUNCTION public.hg_journey_ops(p_days int DEFAULT 30) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 WITH w AS (SELECT least(greatest(coalesce(p_days,30),1),365) AS days,
   now()-make_interval(days=>least(greatest(coalesce(p_days,30),1),365)) AS since)
 SELECT jsonb_build_object('days',w.days,
  'listingViews',(SELECT coalesce(sum(v.views),0) FROM public.hg_listing_views v WHERE v.day>=(w.since)::date),
  'joinRequests',(SELECT count(*) FROM public.commander_home_members m JOIN public.commander_home_groups g ON g.id=m.group_id
     WHERE m.created_at>=w.since AND m.user_id IS NOT NULL AND m.user_id<>g.owner_id AND NOT m.is_roster_only),
  'approvals',(SELECT count(*) FROM public.commander_home_members m JOIN public.commander_home_groups g ON g.id=m.group_id
     WHERE m.status='approved' AND coalesce(m.joined_at,m.created_at)>=w.since AND m.user_id IS NOT NULL
       AND m.user_id<>g.owner_id AND NOT m.is_roster_only),
  'firstRsvp',(SELECT count(*) FROM (SELECT r.user_id,min(r.responded_at) AS first_at FROM public.commander_home_rsvps r
     WHERE r.response='yes' GROUP BY r.user_id) f WHERE f.first_at>=w.since),
  'firstSeatLock',(SELECT count(*) FROM (SELECT s.user_id,min(s.claimed_at) AS first_at FROM public.commander_home_seat_reservations s
     WHERE s.user_id IS NOT NULL GROUP BY s.user_id) f WHERE f.first_at>=w.since),
  'firstCheckIn',(SELECT count(*) FROM (SELECT r.user_id,min(r.checked_in_at) AS first_at FROM public.commander_home_rsvps r
     WHERE r.checked_in_at IS NOT NULL GROUP BY r.user_id) f WHERE f.first_at>=w.since),
  'returnedForSecond',(SELECT count(*) FROM (SELECT r.user_id,(array_agg(r.checked_in_at ORDER BY r.checked_in_at))[2] AS second_at
     FROM public.commander_home_rsvps r WHERE r.checked_in_at IS NOT NULL GROUP BY r.user_id) f WHERE f.second_at>=w.since))
 FROM w
$$;
REVOKE ALL ON FUNCTION public.hg_journey_ops(int) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.hg_journey_ops(int) TO service_role;

-- 5. Daily digest figures for one Central day (the digest's day).
CREATE FUNCTION public.hg_daily_summary(p_day date) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 WITH w AS (SELECT p_day::timestamp AT TIME ZONE 'America/Chicago' AS lo,(p_day+1)::timestamp AT TIME ZONE 'America/Chicago' AS hi)
 SELECT jsonb_build_object('day',p_day,
  'newGroups',(SELECT count(*) FROM public.commander_home_groups g WHERE g.created_at>=w.lo AND g.created_at<w.hi),
  'gamesRun',(SELECT count(*) FROM public.commander_home_games e WHERE e.scheduled_date=p_day AND e.status IN ('in_progress','completed')),
  'seatsFilled',(SELECT count(*) FROM public.commander_home_seat_reservations s JOIN public.commander_home_games e ON e.id=s.seat_event_id
     WHERE e.scheduled_date=p_day AND e.status IN ('in_progress','completed') AND (s.status IN ('reserved','seated') OR s.seated_at IS NOT NULL)),
  'alertsCreated',(SELECT count(*) FROM public.hg_alert_log l WHERE l.created_at>=w.lo AND l.created_at<w.hi),
  'failedAlerts',(SELECT count(DISTINCT o.id) FROM public.hg_alert_log l JOIN public.push_outbox o ON o.related_entity_id=l.notification_id
     WHERE l.created_at>=w.lo AND l.created_at<w.hi AND o.status='failed')
    +(SELECT count(*) FROM public.hg_alert_emails e WHERE e.created_at>=w.lo AND e.created_at<w.hi AND e.status='failed'),
  'emailsSent',(SELECT count(*) FROM public.hg_alert_emails e WHERE e.sent_at>=w.lo AND e.sent_at<w.hi),
  'cappedPushes',(SELECT count(*) FROM public.hg_alert_log l JOIN public.notifications n ON n.id=l.notification_id
     WHERE l.created_at>=w.lo AND l.created_at<w.hi AND n.data->>'hg_capped'='true'),
  'newSupport',(SELECT count(*) FROM public.hg_help h WHERE h.created_at>=w.lo AND h.created_at<w.hi),
  'openSupport',(SELECT count(*) FROM public.hg_help h WHERE h.resolved_at IS NULL),
  'openOpsAlerts',(SELECT count(*) FROM public.operational_alert_events a WHERE a.source='home-games-ops'
     AND a.status='firing' AND a.investigation_status IN ('new','investigating')))
 FROM w
$$;
REVOKE ALL ON FUNCTION public.hg_daily_summary(date) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.hg_daily_summary(date) TO service_role;


CREATE FUNCTION smarter_private.hg_ops_signal(alert text,firing boolean,evidence jsonb) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE last_ record; key_ text;
BEGIN
 SELECT a.id,a.event_key,a.status,a.investigation_status INTO last_ FROM public.operational_alert_events a
  WHERE a.source='home-games-ops' AND a.alertname=alert ORDER BY a.id DESC LIMIT 1;
 IF firing THEN
   key_:=CASE WHEN last_.status='firing' AND last_.investigation_status IN ('new','investigating') THEN last_.event_key
     ELSE alert||':after:'||coalesce(last_.id::text,'0') END;
   PERFORM public.fn_record_operational_alert('home-games-ops',key_,alert,'firing','warning',
     evidence||jsonb_build_object('check',alert,'target_task_id','01a09b86-5ba8-7290-8657-1041f13dd3ca'));
   RETURN 'firing';
 ELSIF last_.status='firing' AND last_.investigation_status IN ('new','investigating') THEN
   PERFORM public.fn_record_operational_alert('home-games-ops',last_.event_key||':resolved',alert,'resolved','warning',
     evidence||jsonb_build_object('check',alert,'resolves',last_.id,'summary',alert||' cleared on direct observation',
       'target_task_id','01a09b86-5ba8-7290-8657-1041f13dd3ca'));
   -- The resolved twin resolves its own firing row (the 2026-11-24 convention),
   -- so an open count never includes a cleared episode.
   UPDATE public.operational_alert_events SET status='resolved',
     payload=payload||jsonb_build_object('resolved_at',now(),'resolved_by','home-games-ops direct observation')
   WHERE id=last_.id AND status='firing';
   RETURN 'resolved';
 END IF;
 RETURN 'clear';
END $$;
REVOKE ALL ON FUNCTION smarter_private.hg_ops_signal(text,boolean,jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.hg_ops_watch(p_force boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE claims_ bigint; internal_ bigint; sent_ bigint; failed_ bigint; stuck_ jsonb; stuck_count int; out_ jsonb;
BEGIN
 UPDATE public.hg_ops_watch_state SET last_run=now() WHERE id AND (p_force OR last_run<now()-interval '5 minutes');
 IF NOT FOUND THEN RETURN jsonb_build_object('ran',false); END IF;
 SELECT coalesce(sum(attempts),0),coalesce(sum(attempts) FILTER(WHERE category='internal'),0) INTO claims_,internal_
  FROM public.hg_claim_failures_hourly WHERE hour>=date_trunc('hour',now())-interval '1 hour';
 SELECT count(*) FILTER(WHERE o.status='sent'),count(*) FILTER(WHERE o.status='failed') INTO sent_,failed_
  FROM public.push_outbox o WHERE o.created_at>now()-interval '1 hour' AND o.status IN ('sent','failed')
   AND o.event IN ('home_game_new','home_game_new_followed','home_game_cancelled','home_game_rsvp','home_game_rsvp_confirmed',
    'home_game_waitlist_promoted','home_group_announcement','home_group_announcement_followed','home_game_reminder',
    'home_game_seat','home_game_live','home_game_table','home_game_late','home_game_digest');
 SELECT count(*),coalesce(jsonb_agg(x.id) FILTER(WHERE x.n<=20),'[]') INTO stuck_count,stuck_ FROM (
   SELECT e.id,row_number() OVER(ORDER BY e.scheduled_date,e.start_time) n
   FROM public.commander_home_games e JOIN public.commander_home_groups g ON g.id=e.group_id
   WHERE g.is_active AND e.status IN ('in_progress','scheduled','confirmed')
     AND ((e.scheduled_date+e.start_time) AT TIME ZONE coalesce(nullif(e.timezone,''),g.timezone))
       < now()-CASE WHEN e.status='in_progress' THEN interval '18 hours' ELSE interval '6 hours' END) x;
 out_:=jsonb_build_object('ran',true,
  'HomeGamesSeatClaimFailures',smarter_private.hg_ops_signal('HomeGamesSeatClaimFailures',claims_>=15 OR internal_>=3,
    jsonb_build_object('summary','Home Game seat claims rejected: '||claims_||' ('||internal_||' internal) in the current and previous hour',
      'rejected',claims_,'internal',internal_,'threshold','>=15 rejected or >=3 internal')),
  'HomeGamesPushFailureRate',smarter_private.hg_ops_signal('HomeGamesPushFailureRate',
    sent_+failed_>=20 AND failed_*4>=sent_+failed_,
    jsonb_build_object('summary','Home Game pushes failed: '||failed_||' of '||(sent_+failed_)||' in the last hour',
      'failed',failed_,'sent',sent_,'threshold','>=25% of >=20')),
  'HomeGamesStuckGame',smarter_private.hg_ops_signal('HomeGamesStuckGame',stuck_count>0,
    jsonb_build_object('summary',stuck_count||' Home Game event(s) stuck past their start','games',stuck_,'count',stuck_count,
      'threshold','in progress 18h past start, or scheduled 6h past start')));
 RETURN out_;
END $$;
REVOKE ALL ON FUNCTION public.hg_ops_watch(boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.hg_ops_watch(boolean) TO service_role;

-- 7. Staff operations figures (replacements of the production definitions).
CREATE OR REPLACE FUNCTION public.hg_plan_ops()
 RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path TO 'pg_catalog','public' AS $function$
 SELECT jsonb_build_object('games',(SELECT count(*) FROM public.commander_home_groups WHERE is_active),
   'hosts',(SELECT count(DISTINCT owner_id) FROM public.commander_home_groups WHERE is_active),
   'memberships',(SELECT count(*) FROM public.commander_home_members WHERE status='approved'),
   'pending',(SELECT count(*) FROM public.commander_home_members WHERE status='pending'),
   'reservations',(SELECT count(*) FROM public.commander_home_seat_reservations WHERE status='reserved'),
   'live',(SELECT count(*) FROM public.commander_home_games WHERE status='in_progress'),
   'today',(SELECT count(*) FROM public.commander_home_games e JOIN public.commander_home_groups g ON g.id=e.group_id
     WHERE e.scheduled_date=(now() AT TIME ZONE coalesce(nullif(e.timezone,''),g.timezone))::date AND e.status<>'cancelled'),
   'inactive',(SELECT count(*) FROM public.commander_home_groups WHERE is_active AND greatest(created_at,last_activity_at)<now()-interval '45 days'),
   'invites',(SELECT count(*) FROM public.hg_invitations WHERE created_at>=now()-interval '30 days'),
   'accepted',(SELECT count(*) FROM public.hg_invitations WHERE created_at>=now()-interval '30 days' AND redeemed),
   'reports',(SELECT count(*) FROM public.commander_home_content_reports WHERE status='pending'))
$function$;

CREATE OR REPLACE FUNCTION public.hg_read_quality()
 RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path TO 'pg_catalog','public' AS $function$
 SELECT jsonb_build_object(
  'verifiedPhones',(SELECT count(DISTINCT g.owner_id) FROM public.commander_home_groups g JOIN public.profiles p ON p.id=g.owner_id WHERE g.is_active AND p.phone_verified),
  'claimFailures',coalesce(sum(attempts),0),'claimConflicts',coalesce(sum(attempts) FILTER(WHERE category='conflict'),0),
  'claimErrors',coalesce(sum(attempts) FILTER(WHERE category='internal'),0),
  'claimFailuresHour',(SELECT coalesce(sum(h.attempts),0) FROM public.hg_claim_failures_hourly h WHERE h.hour>=date_trunc('hour',now())-interval '1 hour'))
 FROM public.hg_claim_failures WHERE day BETWEEN current_date-6 AND current_date
$function$;

CREATE OR REPLACE FUNCTION public.hg_desk_ops()
 RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path TO 'pg_catalog','public' AS $function$
 SELECT public.hg_plan_ops()||jsonb_build_object(
  'created',(SELECT count(*) FROM public.commander_home_groups WHERE created_at>=now()-interval '30 days'),
  'onboarded',(SELECT count(*) FROM public.commander_home_groups g WHERE g.is_active AND EXISTS(SELECT 1 FROM public.commander_home_games e WHERE e.group_id=g.id)
      AND EXISTS(SELECT 1 FROM public.commander_home_members m WHERE m.group_id=g.id AND m.status='approved' AND m.user_id<>g.owner_id)),
  'tables',(SELECT count(*) FROM public.commander_home_game_tables WHERE status='running'),
  'possibleDuplicates',(SELECT count(*) FROM (SELECT lower(name),lower(city),lower(state) FROM public.commander_home_groups WHERE is_active GROUP BY 1,2,3 HAVING count(*)>1) d),
  'failedPush',(SELECT count(DISTINCT o.id) FROM public.hg_alert_log l JOIN public.notifications n ON n.id=l.notification_id JOIN public.push_outbox o
      ON o.recipient_user_id=n.user_id AND o.related_entity_id=n.id AND o.created_at BETWEEN l.created_at-interval '1 minute' AND l.created_at+interval '1 minute'
      WHERE l.created_at>=now()-interval '7 days' AND o.status='failed'),
  'emailSent',(SELECT count(*) FROM public.hg_alert_emails WHERE status='sent' AND created_at>=now()-interval '7 days'),
  'emailFailed',(SELECT count(*) FROM public.hg_alert_emails WHERE status='failed' AND created_at>=now()-interval '7 days'),
  'emailSkipped',(SELECT count(*) FROM public.hg_alert_emails WHERE status='skipped' AND created_at>=now()-interval '7 days'),
  'cappedPush',(SELECT count(*) FROM public.hg_alert_log l JOIN public.notifications n ON n.id=l.notification_id
      WHERE l.created_at>=now()-interval '7 days' AND n.data->>'hg_capped'='true'),
  'opsAlerts',(SELECT count(*) FROM public.operational_alert_events a WHERE a.source='home-games-ops'
      AND a.status='firing' AND a.investigation_status IN ('new','investigating')),
  'cases',(SELECT coalesce(jsonb_agg(c),'[]') FROM (SELECT h.id,h.topic,h.created_at,m.group_id,h.member_id,h.diagnostics,h.diagnosed_at
   FROM public.hg_help h JOIN public.commander_home_members m ON m.id=h.member_id WHERE h.resolved_at IS NULL ORDER BY h.created_at LIMIT 40) c),
  'support',(SELECT count(*) FROM public.hg_help WHERE resolved_at IS NULL),
  'topics',(SELECT coalesce(jsonb_agg(t),'[]') FROM (SELECT topic,count(*) open_count FROM public.hg_help WHERE resolved_at IS NULL GROUP BY topic) t))
$function$;

DO $post$
DECLARE a text;
BEGIN
 IF has_function_privilege('authenticated','public.hg_journey_ops(int)','EXECUTE')
  OR has_function_privilege('authenticated','public.hg_daily_summary(date)','EXECUTE')
  OR has_function_privilege('authenticated','public.hg_ops_watch(boolean)','EXECUTE')
  OR has_function_privilege('anon','public.hg_count_listing_view(uuid)','EXECUTE')
  OR has_function_privilege('authenticated','public.hg_count_listing_view(uuid)','EXECUTE')
  OR has_function_privilege('anon','public.hg_help_diagnostics(uuid,text,jsonb)','EXECUTE')
  OR has_function_privilege('authenticated','public.hg_desk_ops()','EXECUTE')
  OR NOT has_function_privilege('service_role','public.hg_journey_ops(int)','EXECUTE')
  OR has_table_privilege('service_role','public.hg_listing_views','SELECT')
 THEN RAISE EXCEPTION 'post-check failed: Home Game operations boundary'; END IF;
 -- No Home Games operational alert may page the owner.
 IF to_regprocedure('public.fn_ca_owner_page_kind(text,text,text)') IS NOT NULL THEN
   FOREACH a IN ARRAY ARRAY['HomeGamesSeatClaimFailures','HomeGamesPushFailureRate','HomeGamesStuckGame'] LOOP
     IF public.fn_ca_owner_page_kind('home-games-ops',a,'warning') IS NOT NULL
      OR public.fn_ca_owner_page_kind('home-games-ops',a,'critical') IS NOT NULL
     THEN RAISE EXCEPTION 'post-check failed: % would page the owner',a; END IF;
   END LOOP;
 END IF;
END $post$;
-- The grants production already holds, named here so no replaced function can be
-- left open to a signed-out caller (Club Arena definer law).
REVOKE ALL ON FUNCTION public.hg_plan_ops() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hg_plan_ops() TO service_role;
REVOKE ALL ON FUNCTION public.hg_read_quality() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hg_read_quality() TO service_role;
REVOKE ALL ON FUNCTION public.hg_desk_ops() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hg_desk_ops() TO service_role;

-- Function probes (Club Arena law a-migration-proves-its-functions-before-commit):
-- each runs the new body once as the first account found (or none), accepts the
-- function's own refusals for the made-up ids it is given, and is always undone.
-- @probe-for: public.hg_help_diagnostics
DO $probe$
DECLARE who uuid;
BEGIN
  IF to_regclass('auth.users') IS NOT NULL THEN
    EXECUTE 'SELECT id FROM auth.users ORDER BY id LIMIT 1' INTO who;
  END IF;
  PERFORM set_config('request.jwt.claim.sub', coalesce(who::text, ''), true);
  BEGIN
    PERFORM public.hg_help_diagnostics(gen_random_uuid(), 'push', '{}'::jsonb);
  EXCEPTION WHEN raise_exception OR insufficient_privilege OR invalid_parameter_value OR no_data_found THEN
    NULL; -- the function refused the made-up ids: its body ran
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: smarter_private.hg_ops_signal
DO $probe$
DECLARE who uuid;
BEGIN
  IF to_regclass('auth.users') IS NOT NULL THEN
    EXECUTE 'SELECT id FROM auth.users ORDER BY id LIMIT 1' INTO who;
  END IF;
  PERFORM set_config('request.jwt.claim.sub', coalesce(who::text, ''), true);
  BEGIN
    PERFORM smarter_private.hg_ops_signal('HomeGamesProbe', false, '{}'::jsonb);
  EXCEPTION WHEN raise_exception OR insufficient_privilege OR invalid_parameter_value OR no_data_found THEN
    NULL; -- the function refused the made-up ids: its body ran
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.hg_ops_watch
DO $probe$
DECLARE who uuid;
BEGIN
  IF to_regclass('auth.users') IS NOT NULL THEN
    EXECUTE 'SELECT id FROM auth.users ORDER BY id LIMIT 1' INTO who;
  END IF;
  PERFORM set_config('request.jwt.claim.sub', coalesce(who::text, ''), true);
  BEGIN
    PERFORM public.hg_ops_watch(true);
  EXCEPTION WHEN raise_exception OR insufficient_privilege OR invalid_parameter_value OR no_data_found THEN
    NULL; -- the function refused the made-up ids: its body ran
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- hg_ops_watch is called every minute by the push dispatcher (pages/api/cron/push-dispatch.js),
-- so it is not an unscheduled integrity check for fn_ca_orphaned_checks_watch.
DO $exempt$
BEGIN
  IF to_regclass('public.ca_check_sweep_exemptions') IS NOT NULL THEN
    INSERT INTO public.ca_check_sweep_exemptions (proname, reason) VALUES
      ('hg_ops_watch', 'Home Games operational watch, run every minute by the World Hub push dispatcher')
    ON CONFLICT DO NOTHING;
  END IF;
END $exempt$;

COMMIT;
