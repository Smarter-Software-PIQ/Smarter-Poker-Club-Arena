-- TIER: 2. AUTHOR: Home Games. AFFECTS: optional confirmation notifications.
-- IRREVERSIBLE: no. WHY: rescheduling clears confirmed_at but the lifetime
-- game key suppressed the next confirmation. HOW: only a null-to-confirmed
-- transition issues a key, scoped to its persisted instant in every time zone.
-- Existing messages and operation keys are retained. Nothing is replayed.
-- ROLLBACK: restore hg_match_due and hg_match_event from 20261217031000_home_game_match_actions.sql.
-- Also restore hg_filter_alert from 20261217183142_home_game_alert_fatigue_and_email.sql for rollback.
-- @live-proof: md5(pg_get_functiondef('smarter_private.hg_filter_alert(public.notifications)'::regprocedure)) = 'd4f6836c9470ad73e363e845efd51f3f'
-- @live-proof: md5(pg_get_functiondef('smarter_private.hg_match_due()'::regprocedure)) = 'fcdcd16d1b57dae52c70d1926b3722a9'
-- @live-proof: md5(pg_get_functiondef('smarter_private.hg_match_event()'::regprocedure)) = '9a2636a672d7c2a83d3185d7489fa0c8'
BEGIN;
SET LOCAL lock_timeout='3s';
DO $pre$
BEGIN
 IF md5(pg_get_functiondef('smarter_private.hg_match_event()'::regprocedure))
    IS DISTINCT FROM '094825fbaaadab2093f4fad2f12534e8' THEN RAISE EXCEPTION 'hg_match_event preimage drift'; END IF;
 IF md5(pg_get_functiondef('smarter_private.hg_filter_alert(public.notifications)'::regprocedure))
    IS DISTINCT FROM 'b7a4ba69aad287f8fb9ea22748e8b52a' THEN RAISE EXCEPTION 'hg_filter_alert preimage drift'; END IF;
 IF md5(pg_get_functiondef('smarter_private.hg_match_due()'::regprocedure))
    IS DISTINCT FROM 'ad0017d131ffcf093ee159ba475e5768' THEN RAISE EXCEPTION 'hg_match_due preimage drift'; END IF;
END $pre$;
CREATE OR REPLACE FUNCTION smarter_private.hg_match_event() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,extensions AS $$
DECLARE
 before_member public.commander_home_members%ROWTYPE;
 before_decision public.hg_decisions%ROWTYPE;
 after_decision public.hg_decisions%ROWTYPE;
 before_game public.commander_home_games%ROWTYPE;
 after_game public.commander_home_games%ROWTYPE;
 before_rsvp public.commander_home_rsvps%ROWTYPE;
 after_rsvp public.commander_home_rsvps%ROWTYPE;
 before_seat public.commander_home_seat_reservations%ROWTYPE;
 after_seat public.commander_home_seat_reservations%ROWTYPE;
BEGIN
 IF TG_TABLE_NAME='commander_home_members' THEN
   before_member:=OLD;
   DELETE FROM public.hg_match_settings WHERE member_id=before_member.id;
   DELETE FROM public.hg_match_replies WHERE member_id=before_member.id;
 ELSIF TG_TABLE_NAME='hg_decisions' THEN
   before_decision:=OLD;
   after_decision:=NEW;
   IF after_decision.confirmed_at IS NOT NULL AND (TG_OP='INSERT' OR before_decision.confirmed_at IS NULL) THEN
     PERFORM smarter_private.hg_match_notice(after_decision.game_id,'confirmed',
       'game-on:'||after_decision.game_id||':'||extract(epoch FROM after_decision.confirmed_at),auth.uid());
   END IF;
 ELSIF TG_TABLE_NAME='commander_home_games' THEN
   before_game:=OLD;
   after_game:=NEW;
   IF (after_game.scheduled_date,after_game.start_time,after_game.timezone) IS DISTINCT FROM (before_game.scheduled_date,before_game.start_time,before_game.timezone) THEN
     DELETE FROM public.hg_match_replies WHERE game_id=after_game.id AND reply='confirm';
   ELSIF (after_game.address,after_game.location_notes) IS DISTINCT FROM (before_game.address,before_game.location_notes) THEN
     PERFORM smarter_private.hg_match_notice(after_game.id,'location','location:'||gen_random_uuid(),after_game.host_id);
   END IF;
 ELSIF TG_TABLE_NAME='commander_home_rsvps' THEN
   before_rsvp:=OLD;
   after_rsvp:=NEW;
   IF TG_OP='UPDATE' AND before_rsvp.response='yes' AND after_rsvp.response IS DISTINCT FROM 'yes' THEN
     DELETE FROM public.hg_match_replies w USING public.commander_home_members b,public.commander_home_games e
     WHERE w.game_id=after_rsvp.game_id AND w.member_id=b.id AND b.user_id=after_rsvp.user_id AND b.group_id=e.group_id AND e.id=after_rsvp.game_id AND w.reply='confirm';
   ELSIF after_rsvp.response='yes' AND (TG_OP='INSERT' OR before_rsvp.response IS DISTINCT FROM 'yes')
    AND EXISTS(SELECT 1 FROM public.commander_home_games e JOIN public.commander_home_members m ON m.group_id=e.group_id
      JOIN public.hg_match_settings p ON p.member_id=m.id AND 'friend'=ANY(p.topics)
      WHERE e.id=after_rsvp.game_id AND m.user_id=after_rsvp.user_id AND m.status='approved' AND m.banned_at IS NULL)
   THEN PERFORM smarter_private.hg_match_notice(after_rsvp.game_id,'friend','friend:'||after_rsvp.game_id||':'||after_rsvp.user_id,after_rsvp.user_id);
   END IF;
 ELSIF TG_TABLE_NAME='commander_home_seat_reservations' THEN
   before_seat:=OLD;
   after_seat:=NEW;
   IF before_seat.status IN ('reserved','seated') AND after_seat.status NOT IN ('reserved','seated')
   AND NOT EXISTS(SELECT 1 FROM public.hg_exchange x WHERE x.game_id=before_seat.seat_event_id AND x.state='moving')
   AND EXISTS(SELECT 1 FROM public.commander_home_game_tables t WHERE t.id=before_seat.table_id AND t.status='open_for_rsvp') THEN
   PERFORM smarter_private.hg_match_notice(before_seat.seat_event_id,'preferred','preferred:'||before_seat.id,before_seat.user_id,before_seat.seat_number);
 END IF;
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION smarter_private.hg_match_event() FROM PUBLIC,anon,authenticated,service_role;
CREATE OR REPLACE FUNCTION smarter_private.hg_filter_alert(n notifications)
 RETURNS notifications
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
 epoch_ text;
 gid uuid; game uuid;
 kind text; local_time time; owner_ uuid; host_ uuid; state_ text; dest text; zone_ text; pushed_ int;
 prefs public.hg_alert_settings%ROWTYPE;
 m public.commander_home_members%ROWTYPE;
 p public.user_notification_preferences%ROWTYPE;
BEGIN
 IF NOT (coalesce(n.data,'{}') ?| ARRAY['group_id','game_id']) THEN RETURN n; END IF;
 gid:=(n.data->>'group_id')::uuid; game:=(n.data->>'game_id')::uuid;
 kind:=CASE n.type
  WHEN 'home_game_new' THEN 'new' WHEN 'home_game_new_followed' THEN 'new'
  WHEN 'home_game_cancelled' THEN 'cancelled' WHEN 'home_game_rsvp' THEN 'rsvp'
  WHEN 'home_game_rsvp_confirmed' THEN 'rsvp' WHEN 'home_game_waitlist_promoted' THEN 'promoted'
  WHEN 'home_group_announcement' THEN 'announcement' WHEN 'home_group_announcement_followed' THEN 'announcement'
  ELSE n.data->>'alert_kind' END;
 IF game IS NOT NULL THEN
   SELECT g.group_id,g.host_id,g.status INTO gid,host_,state_ FROM public.commander_home_games g
    WHERE g.id=game AND (gid IS NULL OR g.group_id=gid);
   IF gid IS NULL OR state_='draft' OR (state_ IN ('cancelled','completed') AND kind NOT IN ('cancelled','ended'))
     OR (kind IN ('24h','2h') AND (state_ NOT IN ('scheduled','confirmed') OR
       NOT EXISTS (SELECT 1 FROM public.commander_home_rsvps r WHERE r.game_id=game AND r.user_id=n.user_id AND r.response='yes')))
     OR (kind='promoted' AND n.type='home_game_seat' AND NOT EXISTS (
       SELECT 1 FROM public.hg_seat_queue q WHERE q.game_id=game AND q.user_id=n.user_id AND q.state='offered'
       AND q.offered_until=(n.data->>'expires_at')::timestamptz AND q.offered_until>now()))
    THEN RETURN NULL; END IF;
 END IF;
 IF kind='available' AND EXISTS(SELECT 1 FROM public.hg_match_replies w JOIN public.commander_home_members b ON b.id=w.member_id
    WHERE w.game_id=game AND b.user_id=n.user_id AND w.reply='pass') THEN RETURN NULL; END IF;
 IF n.data->>'purpose' IN ('location','deadline','friend','preferred','reconfirm','confirmed') AND NOT smarter_private.hg_match_eligible(game,n.user_id,n.data->>'purpose') THEN RETURN NULL; END IF;
 -- A time zone edit can change the instant without changing the wall clock.
 IF n.data->>'purpose'='deadline' THEN
   SELECT extract(epoch FROM ((e.scheduled_date+e.start_time) AT TIME ZONE coalesce(nullif(e.timezone,''),nullif(g.timezone,''),'UTC')))||':'||d.lead_minutes INTO epoch_
   FROM public.hg_decisions d JOIN public.commander_home_games e ON e.id=d.game_id
   JOIN public.commander_home_groups g ON g.id=e.group_id WHERE e.id=game;
   IF epoch_ IS NULL OR (n.data ? 'decision_epoch' AND n.data->>'decision_epoch' IS DISTINCT FROM epoch_) THEN
     RETURN NULL;
   END IF;
   n.data:=n.data||jsonb_build_object('decision_epoch',epoch_);
 END IF;
 -- Stamp the persisted confirmation at insert. At push or email claim,
 -- refuse a queued item from a superseded confirmation. Older untagged
 -- items are valid only if created on or after the current confirmation.
 IF n.data->>'purpose'='confirmed' THEN
   SELECT extract(epoch FROM d.confirmed_at)::text INTO epoch_
   FROM public.hg_decisions d WHERE d.game_id=game AND d.confirmed_at IS NOT NULL
    AND (n.data ? 'confirmation_epoch' OR n.created_at>=d.confirmed_at);
   IF epoch_ IS NULL OR (n.data ? 'confirmation_epoch' AND n.data->>'confirmation_epoch' IS DISTINCT FROM epoch_) THEN
     RETURN NULL;
   END IF;
   n.data:=n.data||jsonb_build_object('confirmation_epoch',epoch_);
 END IF;
 IF kind='2h' AND smarter_private.hg_match_eligible(game,n.user_id,'reconfirm') THEN
    n.title:='Still Playing?'; n.message:='Reconfirm Your RSVP Or Tell The Host If You Are Late.';
    n.data:=n.data||jsonb_build_object('purpose','reconfirm');
 END IF;
 IF gid IS NULL OR kind IS NULL THEN RETURN n; END IF;
 SELECT owner_id,timezone INTO owner_,zone_ FROM public.commander_home_groups WHERE id=gid AND is_active;
 IF owner_ IS NULL THEN RETURN NULL; END IF;
 SELECT * INTO m FROM public.commander_home_members WHERE group_id=gid AND user_id=n.user_id;
 IF m.banned_at IS NOT NULL OR m.notifications_enabled IS FALSE OR m.status IN ('removed','banned','declined')
  OR (kind='new' AND m.notify_new_games IS FALSE)
  OR (kind IN ('24h','2h','changed','started','ended') AND m.notify_game_reminders IS FALSE)
  OR (kind IN ('announcement','stream','table') AND m.notify_announcements IS FALSE)
  OR (kind IN ('rsvp','reserved','available','promoted','late') AND m.notify_rsvp_updates IS FALSE)
 THEN RETURN NULL; END IF;
 IF n.user_id IS DISTINCT FROM owner_ AND n.user_id IS DISTINCT FROM host_ AND m.status IS DISTINCT FROM 'approved'
 AND NOT (kind IN ('new','announcement') AND EXISTS (SELECT 1 FROM public.commander_home_group_follows f
   WHERE f.group_id=gid AND f.user_id=n.user_id AND CASE WHEN kind='new' THEN f.notify_new_games ELSE f.notify_announcements END))
 THEN RETURN NULL; END IF;
 SELECT * INTO p FROM public.user_notification_preferences WHERE user_id=n.user_id;
 IF (kind='new' AND p.home_game_new_game_posted IS FALSE)
 OR (kind='cancelled' AND p.home_game_cancellations IS FALSE)
 OR (kind IN ('24h','2h','changed','started','ended') AND p.home_game_reminders IS FALSE)
 OR (kind IN ('announcement','stream','table') AND p.home_game_announcements IS FALSE)
 OR (kind='stream' AND p.live_notifications IS FALSE)
 OR (kind IN ('reserved','available','promoted') AND p.home_game_rsvp_confirmations IS FALSE)
 OR (kind='late' AND p.home_game_host_requests IS FALSE)
 THEN RETURN NULL; END IF;
 IF kind<>'announcement' AND EXISTS(SELECT 1 FROM public.hg_alert_settings
   WHERE group_id=gid AND user_id=owner_ AND host AND kind=ANY(muted)) THEN RETURN NULL; END IF;
 SELECT * INTO prefs FROM public.hg_alert_settings WHERE group_id=gid AND user_id=n.user_id AND NOT host;
 IF kind=ANY(prefs.muted) OR (kind='stream' AND prefs.user_id IS NULL) THEN RETURN NULL; END IF;
 local_time:=(now() AT TIME ZONE prefs.zone)::time;
 IF prefs.frequency='off' OR (prefs.frequency='essential' AND kind NOT IN ('cancelled','changed','reserved','promoted','2h','late'))
 OR (prefs.quiet_start<prefs.quiet_end AND local_time>=prefs.quiet_start AND local_time<prefs.quiet_end)
 OR (prefs.quiet_start>prefs.quiet_end AND (local_time>=prefs.quiet_start OR local_time<prefs.quiet_end))
 THEN n.data:=n.data||'{"_push":"in_app_only"}'::jsonb; END IF;
 -- Fatigue cap (20261217183142): six non-urgent Home Game pushes per player per
 -- local day of this alert's group, across every group. Decided once, at insert.
 IF NOT (n.data ? '_push') AND NOT smarter_private.hg_alert_urgent(kind,n.data->>'purpose')
  AND NOT EXISTS(SELECT 1 FROM public.notifications e WHERE e.id=n.id) THEN
   SELECT count(*) INTO pushed_ FROM public.notifications x JOIN public.hg_alert_log l ON l.notification_id=x.id
    WHERE x.user_id=n.user_id
      AND x.created_at>=(date_trunc('day',now() AT TIME ZONE zone_) AT TIME ZONE zone_)
      AND NOT (x.data ? '_push') AND NOT smarter_private.hg_alert_urgent(l.kind,x.data->>'purpose');
   IF pushed_>=6 THEN n.data:=n.data||'{"_push":"in_app_only","hg_capped":true}'::jsonb; END IF;
 END IF;
 IF kind='announcement' AND NOT n.data ? 'audience' THEN
   n.data:=n.data||jsonb_build_object('audience',CASE WHEN n.type='home_group_announcement_followed' THEN 'followers' ELSE 'members' END);
 END IF;
 IF game IS NOT NULL THEN
   SELECT '/hub/home-games/'||slug INTO dest FROM public.social_pages
     WHERE linked_entity_type='home_group' AND linked_entity_id=gid::text LIMIT 1;
   dest:=coalesce(dest,'/hub/commander/home-games/'||gid);
   n.link:=CASE WHEN n.data->>'purpose'='deadline' THEN '/hub/commander/home-games/'||gid||'/manage?tab=night'
     WHEN kind='cancelled' THEN dest||'?lineupEvent='||game||'&rsvpAction=ack#lineup'
     WHEN kind='ended' THEN dest
     ELSE dest||'?lineupEvent='||game||CASE WHEN kind IN ('available','promoted') THEN '&rsvpAction=seat' ELSE '' END||'#lineup' END;
 END IF;
 IF kind='cancelled' THEN
   n.title:='Home Game Cancelled'; n.message:='Open Your Home Game For Details.';
   n.data:=n.data-'reason';
 END IF;
 n.data:=n.data||jsonb_build_object('group_id',gid,'alert_kind',kind);
 RETURN n;
END $function$;
REVOKE ALL ON FUNCTION smarter_private.hg_filter_alert(public.notifications) FROM PUBLIC,anon,authenticated,service_role;
-- @probe-for: smarter_private.hg_filter_alert
DO $probe$
BEGIN
 PERFORM smarter_private.hg_filter_alert(NULL::public.notifications);
END $probe$;

-- Retain previous deliveries on this schedule. A time zone alias with
-- the same instant also keeps the same key. No alerts are sent here.
INSERT INTO public.hg_alert_keys(group_id,operation,digest,result)
 SELECT e.group_id,'decision-at:'||e.id||':'||extract(epoch FROM ((e.scheduled_date+e.start_time) AT TIME ZONE coalesce(nullif(e.timezone,''),nullif(g.timezone,''),'UTC')))||':'||d.lead_minutes,k.digest,k.result
 FROM public.hg_decisions d JOIN public.commander_home_games e ON e.id=d.game_id
 JOIN public.commander_home_groups g ON g.id=e.group_id
 JOIN public.hg_alert_keys k ON k.group_id=e.group_id AND k.operation='decision:'||e.id||':'||e.scheduled_date||':'||e.start_time||':'||d.lead_minutes
 WHERE e.status IN ('scheduled','confirmed') AND e.scheduled_date>=current_date-1
 ON CONFLICT DO NOTHING;

CREATE OR REPLACE FUNCTION smarter_private.hg_match_due()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE item record; failed int:=0;
BEGIN
 FOR item IN
   SELECT x.id,x.key FROM (
     SELECT e.id,e.group_id,'decision-at:'||e.id||':'||extract(epoch FROM ((e.scheduled_date+e.start_time) AT TIME ZONE coalesce(nullif(e.timezone,''),nullif(g.timezone,''),'UTC')))||':'||d.lead_minutes AS key,
       (e.scheduled_date+e.start_time) AT TIME ZONE coalesce(nullif(e.timezone,''),nullif(g.timezone,''),'UTC') AS starts,
       make_interval(mins=>d.lead_minutes) AS lead
     FROM public.hg_decisions d JOIN public.commander_home_games e ON e.id=d.game_id
     JOIN public.commander_home_groups g ON g.id=e.group_id AND g.is_active
     WHERE e.status IN ('scheduled','confirmed') AND d.confirmed_at IS NULL AND e.scheduled_date BETWEEN current_date-1 AND current_date+9
       AND smarter_private.hg_match_eligible(e.id,e.host_id,'deadline')
   ) x WHERE now()>=x.starts-x.lead AND now()<x.starts+interval '5 minutes'
     AND NOT EXISTS(SELECT 1 FROM public.hg_alert_keys k WHERE k.group_id=x.group_id AND k.operation=x.key)
   ORDER BY x.starts LIMIT 50
 LOOP
   BEGIN
     PERFORM smarter_private.hg_match_notice(item.id,'deadline',item.key);
   EXCEPTION WHEN OTHERS THEN
     failed:=failed+1; RAISE WARNING 'Decision notification failed: %',SQLSTATE;
   END;
 END LOOP;
 RETURN failed;
END $function$;
REVOKE ALL ON FUNCTION smarter_private.hg_match_due() FROM PUBLIC,anon,authenticated,service_role;
-- @probe-for: smarter_private.hg_match_due
DO $probe$
BEGIN
 PERFORM smarter_private.hg_match_due();
 RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
 IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
DO $verify$
BEGIN
 IF NOT (md5(pg_get_functiondef('smarter_private.hg_filter_alert(public.notifications)'::regprocedure)) = 'd4f6836c9470ad73e363e845efd51f3f'
    AND md5(pg_get_functiondef('smarter_private.hg_match_due()'::regprocedure)) = 'fcdcd16d1b57dae52c70d1926b3722a9'
    AND md5(pg_get_functiondef('smarter_private.hg_match_event()'::regprocedure)) = '9a2636a672d7c2a83d3185d7489fa0c8') THEN RAISE EXCEPTION 'Unexpected Home Games function definition'; END IF;
END $verify$;
COMMIT;
