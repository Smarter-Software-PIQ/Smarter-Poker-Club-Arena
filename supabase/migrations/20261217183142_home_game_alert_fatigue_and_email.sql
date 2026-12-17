-- TIER: 3. AUTHOR: Home Games (communications lane).
-- AFFECTS: smarter_private.hg_filter_alert and smarter_private.hg_deliver_alert
-- (both replaced from their production definitions; hg_deliver_alert only gains
-- the trust lane's announcement limit, so this must be applied AFTER
-- 20261217183046_home_game_trust_safety.sql), new smarter_private.hg_alert_urgent, new tables
-- public.hg_alert_emails and public.hg_alert_fatigue, new service functions
-- public.hg_claim_alert_emails, public.hg_finish_alert_email,
-- public.hg_fatigue_summaries, index hg_alert_log_created. IRREVERSIBLE: no.
--
-- WHY:
--  1. Fatigue. A player in three busy groups could receive dozens of Home Game
--     pushes a day (announcements, table openings, friend and preferred-seat
--     notices, reminders). Nothing limited the total, so the common response
--     was to switch Home Game pushes off entirely, which also silenced the
--     cancellations and seat offers that matter.
--  2. No fallback. A cancellation, schedule or location change, confirmed seat,
--     waitlist offer or "Game Is On" for a player with no working push device
--     reached the bell only. That player found out at the door.
--
-- HOW:
--  * smarter_private.hg_alert_urgent(kind,purpose) is the ONE definition of an
--    urgent Home Game alert: cancelled, changed (schedule change, location
--    update, "Game Is On"), reserved (seat confirmed) and promoted (waitlist
--    seat offer). The host "Decision Time" notice (changed + purpose deadline)
--    is not on the owner's urgent list and is capped like any other.
--  * hg_filter_alert keeps every production rule unchanged and adds the cap at
--    INSERT time only: a non-urgent alert that would be pushed is kept in-app
--    only (still in the bell, marked "_push":"in_app_only","hg_capped":true)
--    when the player already had 6 non-urgent Home Game pushes today across
--    all groups. "Today" is the local day in the time zone of the group the
--    alert belongs to (commander_home_groups.timezone, NOT NULL since
--    20261217161320). A player whose groups share a zone therefore gets an
--    exact per-local-day cap; UTC was rejected because its midnight falls at
--    18:00 Chicago, in the middle of a game night. Dispatch re-runs this filter
--    on rows that already exist; the cap is not re-evaluated there, so a
--    decision made at insert is never flipped by later rows.
--  * public.hg_fatigue_summaries() (called by the existing minute push
--    dispatcher, no new schedule) sends at most ONE "You Have N More Home Game
--    Updates" notification per player per local day, after capped alerts have
--    been quiet for 30 minutes or the first one is 3 hours old. The summary is
--    type home_game_digest, outside the Home Game gate, so the platform's
--    normal preference gate decides its push.
--  * public.hg_alert_emails is the email fallback queue, one row per
--    notification (the primary key is the dedupe). hg_claim_alert_emails()
--    enqueues urgent alerts at least one minute old whose recipient has no
--    working push subscription (none active, or every active one failed in the
--    last 24 hours) or whose push for that alert failed or found no device.
--    At claim time it re-runs hg_filter_alert, so mutes, opt-outs, banned or
--    removed memberships, the host's category mutes, quiet hours and an
--    expired seat offer all stop the email. The address comes from the
--    platform's existing verified-destination rule
--    (smarter_private.weekly_rakeback_email_destination: confirmed email,
--    email not disabled, not muted, not a synthetic mailbox). The text is a
--    fixed template per alert type plus the group name and the game link: no
--    street address, gate code, cancellation reason or host message can reach
--    an email. The worker sends through the existing Resend path
--    (src/lib/dailyDigest/delivery.mjs sendEmail) with Idempotency-Key
--    home-game-alert/<notification id>, then hg_finish_alert_email records
--    accepted or the failure, mirroring the weekly rakeback email receipts.
-- Proved by __tests__/home-game-alerts-postgres.test.mjs (fatigue cap, urgent
-- bypass, per-local-day reset, one summary, email selection, dedupe, consent
-- recheck, address and gate code never present).
--
-- ROLLBACK (copy-paste): restore hg_filter_alert from its production definition
-- recorded in 20261217031000_home_game_match_actions.sql (md5 7ebc6868...), then
-- DROP FUNCTION public.hg_finish_alert_email(uuid,uuid,text,text), public.hg_claim_alert_emails(),
--   public.hg_fatigue_summaries(), smarter_private.hg_has_working_push(uuid);
-- DROP TABLE public.hg_alert_emails, public.hg_alert_fatigue; DROP INDEX public.hg_alert_log_created;
-- DROP FUNCTION smarter_private.hg_alert_urgent(text,text);
-- Restore hg_deliver_alert from its production definition (md5 28d588a8...) to drop the hg_trust_take call.
-- @live-proof: to_regprocedure('public.hg_claim_alert_emails()') IS NOT NULL
-- @live-proof: to_regclass('public.hg_alert_emails') IS NOT NULL
-- @live-proof: EXISTS (SELECT 1 FROM pg_catalog.pg_index i JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid WHERE c.relname = 'hg_alert_log_created' AND c.relnamespace = 'public'::regnamespace AND i.indisvalid AND i.indisready)
-- @live-proof: md5(pg_get_functiondef('smarter_private.hg_filter_alert(public.notifications)'::regprocedure)) = 'b7a4ba69aad287f8fb9ea22748e8b52a'
-- @live-proof: md5(pg_get_functiondef('smarter_private.hg_deliver_alert(uuid,uuid,text,text,text,text,text,uuid,uuid,uuid,boolean,timestamp with time zone)'::regprocedure)) = '4ca4487336efc433322293cd391ece97'

-- Built outside the transaction so the alert log is never locked against
-- writers while it builds (Club Arena migration hygiene law).
CREATE INDEX CONCURRENTLY IF NOT EXISTS hg_alert_log_created
  ON public.hg_alert_log (created_at);

BEGIN;
SET LOCAL lock_timeout='3s';
DO $pre$
BEGIN
 IF md5(pg_get_functiondef('smarter_private.hg_filter_alert(public.notifications)'::regprocedure))
   IS DISTINCT FROM '7ebc6868e9e01b4a2ffb996bbcb7de3c'
  OR to_regclass('public.hg_alert_log') IS NULL OR to_regclass('public.push_subscriptions') IS NULL
  OR to_regprocedure('smarter_private.weekly_rakeback_email_destination(uuid,uuid,text)') IS NULL
  OR md5(pg_get_functiondef('smarter_private.hg_deliver_alert(uuid,uuid,text,text,text,text,text,uuid,uuid,uuid,boolean,timestamptz)'::regprocedure))
   IS DISTINCT FROM '28d588a82eb1e0fa30f8c4a4e1a9de39'
  OR to_regprocedure('smarter_private.hg_trust_take(text,uuid,uuid)') IS NULL
  OR to_regclass('public.hg_alert_emails') IS NOT NULL OR to_regclass('public.hg_alert_fatigue') IS NOT NULL
 THEN RAISE EXCEPTION 'pre-flight failed: Home Game alert filter drifted or objects already exist'; END IF;
END $pre$;

CREATE FUNCTION smarter_private.hg_alert_urgent(kind text,purpose text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT coalesce(kind IN ('cancelled','reserved','promoted')
   OR (kind='changed' AND coalesce(purpose,'') IN ('','location','confirmed')),false)
$$;
REVOKE ALL ON FUNCTION smarter_private.hg_alert_urgent(text,text) FROM PUBLIC,anon,authenticated,service_role;

DO $idx$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_index i JOIN pg_catalog.pg_class c ON c.oid=i.indexrelid
                 WHERE c.relname='hg_alert_log_created' AND c.relnamespace='public'::regnamespace
                   AND i.indisvalid AND i.indisready) THEN
  RAISE EXCEPTION 'index hg_alert_log_created is missing or invalid';
 END IF;
END $idx$;

CREATE OR REPLACE FUNCTION smarter_private.hg_filter_alert(n notifications)
 RETURNS notifications
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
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

-- Targeted announcements (hg_target_announcement, hg_roster send, smart fill)
-- count toward the trust lane's per-group daily announcement limit. Replaced
-- from the production definition; the only change is the hg_trust_take call.
CREATE OR REPLACE FUNCTION smarter_private.hg_deliver_alert(g uuid, event_id uuid, kind text, audience text, title_ text, body_ text, operation_ text, target_user uuid DEFAULT NULL::uuid, target_table uuid DEFAULT NULL::uuid, sender_ uuid DEFAULT NULL::uuid, push_ boolean DEFAULT true, expiry_ timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
 signature_ bytea; previous_ public.hg_alert_keys%ROWTYPE; result_ jsonb;
 heading text; event_type text; target_url text;
BEGIN
 SELECT name INTO heading FROM public.commander_home_groups WHERE id=g AND is_active;
 IF NOT FOUND THEN RAISE EXCEPTION 'Home game unavailable'; END IF;
 signature_:=sha256(convert_to(jsonb_build_array(event_id,kind,audience,title_,body_,target_user,target_table,sender_,push_,expiry_)::text,'UTF8'));
 INSERT INTO public.hg_alert_keys(group_id,operation,digest) VALUES(g,operation_,signature_) ON CONFLICT DO NOTHING;
 IF NOT FOUND THEN
    SELECT * INTO previous_ FROM public.hg_alert_keys WHERE group_id=g AND operation=operation_;
    IF previous_.digest IS DISTINCT FROM signature_ THEN RAISE EXCEPTION 'Announcement request conflict'; END IF;
    RETURN previous_.result;
 END IF;
 -- Targeted announcements share the trust lane's 20 per group per day limit
 -- (20261217183046). After the replay check, so a replay never spends it.
 IF kind='announcement' AND sender_ IS NOT NULL THEN
   PERFORM smarter_private.hg_trust_take('announcement',sender_,g);
 END IF;
 IF kind='announcement' AND public.fn_try_consume_home_rate_limit(sender_,'home_broadcast_group',5,60) IS NOT TRUE
 THEN RAISE EXCEPTION 'Announcement limit reached'; END IF;
 event_type:=CASE kind WHEN 'announcement' THEN 'home_group_announcement'
    WHEN 'stream' THEN 'home_game_live' WHEN 'table' THEN 'home_game_table'
    WHEN 'reserved' THEN 'home_game_seat' WHEN 'available' THEN 'home_game_seat'
    WHEN 'promoted' THEN 'home_game_seat' WHEN 'late' THEN 'home_game_late'
    WHEN 'new' THEN 'home_game_new' ELSE 'home_game_reminder' END;
 target_url:=CASE WHEN kind='stream' THEN '/room-live?group='||g ELSE '/hub/commander/home-games/'||g END;
 WITH recipients AS (
   SELECT m.user_id FROM public.commander_home_members m
   LEFT JOIN public.commander_home_rsvps r ON r.game_id=event_id AND r.user_id=m.user_id
   WHERE m.group_id=g AND m.user_id IS NOT NULL AND m.status='approved' AND m.banned_at IS NULL
   AND m.user_id IS DISTINCT FROM sender_ AND CASE audience
     WHEN 'members' THEN true
     WHEN 'regulars' THEN m.is_regular
     WHEN 'maybe' THEN r.response='maybe'
     WHEN 'last' THEN EXISTS(
       SELECT 1 FROM (SELECT h.id FROM public.commander_home_games h WHERE h.group_id=g AND h.status='completed'
          ORDER BY h.scheduled_date DESC,h.start_time DESC,h.id LIMIT 1) prev
       WHERE EXISTS(SELECT 1 FROM public.commander_home_rsvps past WHERE past.game_id=prev.id AND past.user_id=m.user_id AND past.checked_in_at IS NOT NULL)
          OR EXISTS(SELECT 1 FROM public.commander_home_seat_reservations s WHERE s.seat_event_id=prev.id
            AND (s.arrival_at IS NOT NULL OR s.seated_at IS NOT NULL OR s.status='seated')
            AND (s.user_id=m.user_id OR s.member_id=m.id OR EXISTS(SELECT 1 FROM public.hg_roster_info a WHERE a.member_id=s.member_id AND a.linked_to=m.id))))
     WHEN 'standby' THEN smarter_private.hg_seat_invite(event_id,m.user_id)
     WHEN 'confirmed' THEN r.response='yes'
     WHEN 'unanswered' THEN r.response IS NULL
     WHEN 'waiting' THEN r.response='waitlist' OR EXISTS(SELECT 1 FROM public.hg_seat_queue q
        WHERE q.game_id=event_id AND q.user_id=m.user_id AND q.state IN ('waiting','offered'))
     WHEN 'attending' THEN r.response IN ('yes','maybe','waitlist') OR EXISTS(SELECT 1 FROM public.hg_seat_queue q
        WHERE q.game_id=event_id AND q.user_id=m.user_id AND q.state IN ('waiting','offered'))
     WHEN 'unseated' THEN smarter_private.hg_seat_invite(event_id,m.user_id) OR r.response='yes' AND NOT EXISTS(SELECT 1 FROM public.commander_home_seat_reservations s
        WHERE s.seat_event_id=event_id AND s.user_id=m.user_id AND s.status IN ('reserved','seated'))
     WHEN 'seated' THEN EXISTS(SELECT 1 FROM public.commander_home_seat_reservations s
        WHERE s.seat_event_id=event_id AND s.user_id=m.user_id AND s.status='seated')
     WHEN 'table' THEN EXISTS(SELECT 1 FROM public.commander_home_seat_reservations s
        WHERE s.seat_event_id=event_id AND s.user_id=m.user_id AND s.status IN ('reserved','seated') AND s.table_id=target_table)
     ELSE left(audience,4)='tag:' AND EXISTS(SELECT 1 FROM public.hg_roster_info a
        WHERE a.member_id=m.id AND substr(audience,5)=ANY(a.tags)) END
   UNION SELECT target_user WHERE audience='direct' AND target_user IS NOT NULL
   UNION SELECT f.user_id FROM public.commander_home_group_follows f WHERE kind='new' AND f.group_id=g
    AND f.notify_new_games AND f.user_id<>sender_
    AND NOT EXISTS(SELECT 1 FROM public.commander_home_members m WHERE m.group_id=g AND m.user_id=f.user_id)
 ), inserted AS (
   INSERT INTO public.notifications(user_id,type,title,message,link,data,read)
   SELECT user_id,event_type,heading||': '||title_,body_,target_url,
      jsonb_strip_nulls(jsonb_build_object('group_id',g,'game_id',event_id,'alert_kind',kind,
       'audience',split_part(audience,':',1),'expires_at',expiry_,'_push',CASE WHEN NOT push_ THEN 'in_app_only' END)),false
   FROM recipients RETURNING id
 )
 SELECT jsonb_build_object('success',true,'total',count(*),'members_notified',count(*),'followers_notified',0)
    INTO result_ FROM inserted;
 UPDATE public.hg_alert_keys SET result=result_ WHERE group_id=g AND operation=operation_;
 RETURN result_;
END $function$;
REVOKE ALL ON FUNCTION smarter_private.hg_deliver_alert(uuid,uuid,text,text,text,text,text,uuid,uuid,uuid,boolean,timestamptz)
 FROM PUBLIC,anon,authenticated,service_role;

-- One summary per player per local day.
CREATE TABLE public.hg_alert_fatigue (
 user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
 day date NOT NULL, zone text NOT NULL, capped int NOT NULL CHECK(capped>0),
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(user_id,day)
);
-- Email fallback queue and receipt. One row per notification.
CREATE TABLE public.hg_alert_emails (
 notification_id uuid PRIMARY KEY REFERENCES public.notifications(id) ON DELETE CASCADE,
 user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
 group_id uuid NOT NULL REFERENCES public.commander_home_groups(id) ON DELETE CASCADE,
 kind text NOT NULL,
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','sending','sent','failed','skipped')),
 reason text CHECK(reason IS NULL OR length(reason)<=120),
 claim uuid, attempts int NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 10),
 provider_id text CHECK(provider_id IS NULL OR length(provider_id)<=200),
 first_attempt timestamptz, next_attempt timestamptz NOT NULL DEFAULT now(), sent_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX hg_alert_emails_due ON public.hg_alert_emails(next_attempt) WHERE status IN ('pending','sending');
CREATE INDEX hg_alert_emails_group ON public.hg_alert_emails(group_id,created_at DESC);
-- Every foreign key on the new table has a leading index (user_id: an account
-- deletion reads its emails by user).
CREATE INDEX hg_alert_emails_user ON public.hg_alert_emails(user_id);
ALTER TABLE public.hg_alert_fatigue ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hg_alert_emails ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.hg_alert_fatigue,public.hg_alert_emails FROM PUBLIC,anon,authenticated,service_role;
CREATE POLICY internal_only ON public.hg_alert_fatigue FOR ALL USING(false) WITH CHECK(false);
CREATE POLICY internal_only ON public.hg_alert_emails FOR ALL USING(false) WITH CHECK(false);

CREATE FUNCTION public.hg_fatigue_summaries() RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,extensions AS $$
DECLARE item record; sent_ int:=0;
BEGIN
 FOR item IN
   -- One row per player across every group: each capped alert counts on the
   -- local day of its own group, and only today's are summarized.
   SELECT x.user_id,min(h.timezone) AS zone,max((x.created_at AT TIME ZONE h.timezone)::date) AS day,count(*)::int AS capped
   FROM public.hg_alert_log l JOIN public.notifications x ON x.id=l.notification_id
   JOIN public.commander_home_groups h ON h.id=l.group_id
   WHERE l.created_at>now()-interval '30 hours' AND x.data->>'hg_capped'='true'
     AND (x.created_at AT TIME ZONE h.timezone)::date=(now() AT TIME ZONE h.timezone)::date
   GROUP BY 1
   HAVING max(x.created_at)<now()-interval '30 minutes' OR min(x.created_at)<now()-interval '3 hours'
 LOOP
   INSERT INTO public.hg_alert_fatigue(user_id,day,zone,capped) VALUES(item.user_id,item.day,item.zone,item.capped)
     ON CONFLICT DO NOTHING;
   IF NOT FOUND THEN CONTINUE; END IF;
   INSERT INTO public.notifications(user_id,type,title,message,link,data,read)
   VALUES(item.user_id,'home_game_digest',
     'You Have '||item.capped||' More Home Game Update'||CASE WHEN item.capped=1 THEN '' ELSE 's' END,
     'Open Your Notifications To Catch Up.','/hub/notifications',
     jsonb_build_object('source','home_game_fatigue','count',item.capped,'day',item.day),false);
   sent_:=sent_+1;
 END LOOP;
 RETURN sent_;
END $$;
REVOKE ALL ON FUNCTION public.hg_fatigue_summaries() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.hg_fatigue_summaries() TO service_role;

CREATE FUNCTION smarter_private.hg_has_working_push(u uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT EXISTS(SELECT 1 FROM public.push_subscriptions s WHERE s.user_id=u AND s.is_active
   AND NOT (s.failure_count>0 AND s.updated_at>now()-interval '24 hours'))
$$;
REVOKE ALL ON FUNCTION smarter_private.hg_has_working_push(uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.hg_claim_alert_emails()
RETURNS TABLE(notification_id uuid,claim uuid,address text,subject text,body text,link text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,extensions AS $$
DECLARE q public.hg_alert_emails%ROWTYPE; n public.notifications%ROWTYPE; current_ public.notifications%ROWTYPE;
 target text; heading text; detail text; purpose_ text; name_ text; path_ text; why text;
BEGIN
 INSERT INTO public.hg_alert_emails(notification_id,user_id,group_id,kind)
 SELECT x.id,x.user_id,l.group_id,l.kind FROM public.hg_alert_log l JOIN public.notifications x ON x.id=l.notification_id
 WHERE l.created_at>now()-interval '2 hours' AND l.created_at<=now()-interval '1 minute' AND x.user_id IS NOT NULL
   AND smarter_private.hg_alert_urgent(l.kind,x.data->>'purpose') AND NOT (x.data ? '_push')
   AND (NOT smarter_private.hg_has_working_push(x.user_id) OR EXISTS(SELECT 1 FROM public.push_outbox o
     WHERE o.related_entity_id=x.id AND o.recipient_user_id=x.user_id
       AND (o.status='failed' OR (o.status='skipped' AND o.failure_reason='no_subscription'))))
   AND NOT EXISTS(SELECT 1 FROM public.push_outbox o WHERE o.related_entity_id=x.id AND o.recipient_user_id=x.user_id AND o.status='sent')
 ON CONFLICT DO NOTHING;
 FOR q IN SELECT * FROM public.hg_alert_emails e WHERE e.status IN ('pending','sending') AND e.next_attempt<=now()
   ORDER BY e.next_attempt,e.notification_id LIMIT 10 FOR UPDATE SKIP LOCKED LOOP
   why:=NULL;
   SELECT * INTO n FROM public.notifications WHERE id=q.notification_id;
   current_:=smarter_private.hg_filter_alert(n);
   IF current_.id IS NULL OR current_.data ? '_push' THEN why:='alert_preferences';
   ELSIF (current_.data->>'expires_at')::timestamptz<=now() THEN why:='offer_expired';
   ELSIF EXISTS(SELECT 1 FROM public.push_outbox o WHERE o.related_entity_id=n.id AND o.recipient_user_id=n.user_id AND o.status='sent')
     THEN why:='push_accepted';
   END IF;
   target:=smarter_private.weekly_rakeback_email_destination(q.user_id,NULL,'player');
   IF why IS NULL AND target IS NULL THEN why:='no_eligible_verified_destination'; END IF;
   IF why IS NOT NULL THEN
     UPDATE public.hg_alert_emails SET status='skipped',reason=why,claim=NULL WHERE hg_alert_emails.notification_id=q.notification_id;
     CONTINUE;
   END IF;
   IF q.first_attempt<now()-interval '23 hours' OR q.attempts>=5 THEN
     UPDATE public.hg_alert_emails SET status='failed',reason=coalesce(reason,'provider_acceptance_unconfirmed'),claim=NULL
      WHERE hg_alert_emails.notification_id=q.notification_id;
     CONTINUE;
   END IF;
   purpose_:=current_.data->>'purpose';
   SELECT CASE WHEN q.kind='cancelled' THEN 'Home Game Cancelled'
     WHEN q.kind='reserved' THEN 'Seat Confirmed' WHEN q.kind='promoted' THEN 'A Seat Is Held For You'
     WHEN purpose_='location' THEN 'Game Location Updated' WHEN purpose_='confirmed' THEN 'Game Is On'
     ELSE 'Schedule Changed' END,
    CASE WHEN q.kind='cancelled' THEN 'Your Home Game Was Cancelled. Open The Game For Details.'
     WHEN q.kind='reserved' THEN 'Your Seat Is Reserved. Open The Lineup For Details.'
     WHEN q.kind='promoted' THEN 'Open The Lineup To Accept Your Waitlist Offer Before It Expires.'
     WHEN purpose_='location' THEN 'The Host Updated The Game Details. Review Them Before You Travel.'
     WHEN purpose_='confirmed' THEN 'The Host Confirmed Your Game. Open The Game For Details.'
     ELSE 'Check The Updated Date And Time Before You Travel.' END INTO heading,detail;
   SELECT name INTO name_ FROM public.commander_home_groups WHERE id=q.group_id;
   path_:=CASE WHEN current_.link ~ '^/[^/]' THEN current_.link ELSE '/hub/commander/home-games/'||q.group_id END;
   UPDATE public.hg_alert_emails SET claim=gen_random_uuid(),status='sending',attempts=attempts+1,
     first_attempt=coalesce(first_attempt,now()),next_attempt=now()+interval '5 minutes'
    WHERE hg_alert_emails.notification_id=q.notification_id;
   notification_id:=q.notification_id;
   claim:=(SELECT e.claim FROM public.hg_alert_emails e WHERE e.notification_id=q.notification_id);
   address:=target;
   subject:=left(coalesce(name_||': ','')||heading,200);
   body:=detail||E'\n\nOpen The Game: https://smarter.poker'||path_
     ||E'\n\nYou Are Getting This Email Because No Device Could Receive A Push Notification. '
     ||'Change Home Game Alerts From Your Game Settings.';
   link:='https://smarter.poker'||path_;
   RETURN NEXT;
 END LOOP;
END $$;
REVOKE ALL ON FUNCTION public.hg_claim_alert_emails() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.hg_claim_alert_emails() TO service_role;

CREATE FUNCTION public.hg_finish_alert_email(p_notification uuid,p_claim uuid,p_provider_id text,p_failure text DEFAULT NULL)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 UPDATE public.hg_alert_emails SET
   status=CASE WHEN nullif(p_provider_id,'') IS NOT NULL THEN 'sent' ELSE 'sending' END,
   provider_id=left(nullif(p_provider_id,''),200),
   reason=CASE WHEN nullif(p_provider_id,'') IS NOT NULL THEN NULL ELSE left(coalesce(p_failure,'provider_acceptance_unconfirmed'),120) END,
   sent_at=CASE WHEN nullif(p_provider_id,'') IS NOT NULL THEN now() END
 WHERE notification_id=p_notification AND claim=p_claim AND status='sending';
 RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION public.hg_finish_alert_email(uuid,uuid,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.hg_finish_alert_email(uuid,uuid,text,text) TO service_role;

DO $post$
BEGIN
 IF has_function_privilege('authenticated','public.hg_claim_alert_emails()','EXECUTE')
  OR has_function_privilege('anon','public.hg_fatigue_summaries()','EXECUTE')
  OR has_function_privilege('authenticated','public.hg_finish_alert_email(uuid,uuid,text,text)','EXECUTE')
  OR NOT has_function_privilege('service_role','public.hg_claim_alert_emails()','EXECUTE')
  OR has_table_privilege('authenticated','public.hg_alert_emails','SELECT')
  OR has_table_privilege('service_role','public.hg_alert_emails','SELECT')
  OR NOT smarter_private.hg_alert_urgent('changed',NULL) OR smarter_private.hg_alert_urgent('changed','deadline')
  OR smarter_private.hg_alert_urgent('announcement',NULL)
 THEN RAISE EXCEPTION 'post-check failed: Home Game alert boundary'; END IF;
END $post$;
-- Function probes (Club Arena law a-migration-proves-its-functions-before-commit):
-- each runs the new body once as the first account found (or none), accepts the
-- function's own refusals for the made-up ids it is given, and is always undone.
-- @probe-for: smarter_private.hg_filter_alert
DO $probe$
DECLARE who uuid;
BEGIN
  IF to_regclass('auth.users') IS NOT NULL THEN
    EXECUTE 'SELECT id FROM auth.users ORDER BY id LIMIT 1' INTO who;
  END IF;
  PERFORM set_config('request.jwt.claim.sub', coalesce(who::text, ''), true);
  BEGIN
    PERFORM smarter_private.hg_filter_alert(NULL::public.notifications);
  EXCEPTION WHEN raise_exception OR insufficient_privilege OR invalid_parameter_value OR no_data_found THEN
    NULL; -- the function refused the made-up ids: its body ran
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: smarter_private.hg_deliver_alert
DO $probe$
DECLARE who uuid;
BEGIN
  IF to_regclass('auth.users') IS NOT NULL THEN
    EXECUTE 'SELECT id FROM auth.users ORDER BY id LIMIT 1' INTO who;
  END IF;
  PERFORM set_config('request.jwt.claim.sub', coalesce(who::text, ''), true);
  BEGIN
    PERFORM smarter_private.hg_deliver_alert(gen_random_uuid(), gen_random_uuid(), 'changed', 'members', 'Probe', 'Probe', 'probe');
  EXCEPTION WHEN raise_exception OR insufficient_privilege OR invalid_parameter_value OR no_data_found THEN
    NULL; -- the function refused the made-up ids: its body ran
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.hg_fatigue_summaries
DO $probe$
DECLARE who uuid;
BEGIN
  IF to_regclass('auth.users') IS NOT NULL THEN
    EXECUTE 'SELECT id FROM auth.users ORDER BY id LIMIT 1' INTO who;
  END IF;
  PERFORM set_config('request.jwt.claim.sub', coalesce(who::text, ''), true);
  BEGIN
    PERFORM public.hg_fatigue_summaries();
  EXCEPTION WHEN raise_exception OR insufficient_privilege OR invalid_parameter_value OR no_data_found THEN
    NULL; -- the function refused the made-up ids: its body ran
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.hg_claim_alert_emails
DO $probe$
DECLARE who uuid;
BEGIN
  IF to_regclass('auth.users') IS NOT NULL THEN
    EXECUTE 'SELECT id FROM auth.users ORDER BY id LIMIT 1' INTO who;
  END IF;
  PERFORM set_config('request.jwt.claim.sub', coalesce(who::text, ''), true);
  BEGIN
    PERFORM * FROM public.hg_claim_alert_emails();
  EXCEPTION WHEN raise_exception OR insufficient_privilege OR invalid_parameter_value OR no_data_found THEN
    NULL; -- the function refused the made-up ids: its body ran
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.hg_finish_alert_email
DO $probe$
DECLARE who uuid;
BEGIN
  IF to_regclass('auth.users') IS NOT NULL THEN
    EXECUTE 'SELECT id FROM auth.users ORDER BY id LIMIT 1' INTO who;
  END IF;
  PERFORM set_config('request.jwt.claim.sub', coalesce(who::text, ''), true);
  BEGIN
    PERFORM public.hg_finish_alert_email(gen_random_uuid(), gen_random_uuid(), NULL, 'probe');
  EXCEPTION WHEN raise_exception OR insufficient_privilege OR invalid_parameter_value OR no_data_found THEN
    NULL; -- the function refused the made-up ids: its body ran
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
