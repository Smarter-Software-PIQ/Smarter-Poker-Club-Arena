-- 20261223023741_a_blind_raise_never_refreshes_every_member.sql
--
-- TIER:         1
-- AUTHOR:       Tournaments (MTT table balancing takeover, 2026-12-22).
-- AFFECTS:      fn_publish_member_record_context: private refresh signals only.
--               No money, seat, roster or blind value is read or written.
-- IRREVERSIBLE: no.
-- @replaces-md5: public.fn_publish_member_record_context()=6b0f6378d29c42aad967956df2558f69
-- @live-proof: md5(pg_get_functiondef('public.fn_publish_member_record_context()'::regprocedure)) = '6b0f6378d29c42aad967956df2558f69'
-- @probe-exempt: public.fn_publish_member_record_context a trigger function cannot be called directly; proved by update on a local PostgreSQL, see the changelog.
--
-- WHY:
-- fn_publish_tournament_blind_level rewrites tables.stakes on every table of an
-- event while it holds the event's exclusive settlement lane, which every hand
-- save of that event shares. The member_record_table trigger took that text
-- change for a change to each seated member's record and signalled all of them.
-- 20261221203954 (#13921) added an owner wallet snapshot to each signal, and in
-- a large field the blind raise then ran past its 8 s statement limit: 0 such
-- timeouts in the 24 hours before it, 12 in the 23 hours after. Each one holds
-- every hand save of the event for 8 s, and it is retried a second later. The
-- Nightly 35K (90 tables, 774 players) stopped from 02:22 to 02:26 UTC on
-- 2026-12-23. The next level took 7.7 s.
--
-- No member record shows a table's stakes. A tournament table whose stakes
-- alone changed now signals nobody. A cash table's stakes, and a table's status,
-- name, club, tournament or deletion, signal exactly as before.
--
-- This body was installed directly on 2026-12-23 UTC as the outage route of
-- CLAUDE.md section 2 rule 11, so the pre-flight admits the body it replaces and
-- the body it installs; sending it again changes nothing. The @replaces-md5 line
-- names the body production holds now, which is the one this file installs. The
-- body it replaced there was 0705c55c836ed5a95491891070fa66dd. The REVOKE restates
-- the grants production already has (postgres only).
--
-- LOCKS: none on any table; one function body is replaced.
-- ROLLBACK: a new migration that restores the body 20261018195412 installed.
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='10s';
DO $pre$
BEGIN
 IF md5(pg_get_functiondef('public.fn_publish_member_record_context()'::regprocedure)) NOT IN ('0705c55c836ed5a95491891070fa66dd','6b0f6378d29c42aad967956df2558f69') THEN
  RAISE EXCEPTION 'pre-flight failed: fn_publish_member_record_context is not the installed body this file replaces' USING ERRCODE='55000'; END IF;
END $pre$;
CREATE OR REPLACE FUNCTION public.fn_publish_member_record_context()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE u uuid; was jsonb; is_now jsonb;
BEGIN
 IF TG_TABLE_NAME='clubs' THEN
   IF NEW.name IS NOT DISTINCT FROM OLD.name THEN RETURN NULL; END IF;
   FOR u IN SELECT DISTINCT user_id FROM public.club_members WHERE club_id=NEW.id LOOP
     PERFORM public.fn_publish_member_record_user(u);
   END LOOP;
 ELSE
   -- A tournament table's stakes text is its blind level. No member record
   -- shows it, and a level is published on every table of the event under the
   -- event's exclusive settlement lane, so it never signals members.
   was:=to_jsonb(OLD); is_now:=to_jsonb(NEW);
   IF NOT EXISTS (SELECT 1 FROM unnest(ARRAY['status','club_id','name','tournament_id','is_deleted']) k
                   WHERE is_now->k IS DISTINCT FROM was->k)
      AND (is_now->>'tournament_id' IS NOT NULL OR is_now->'stakes' IS NOT DISTINCT FROM was->'stakes') THEN RETURN NULL; END IF;
   FOR u IN SELECT DISTINCT user_id FROM public.table_seats WHERE table_id=NEW.id AND left_at IS NULL LOOP
     PERFORM public.fn_publish_member_record_user(u);
   END LOOP;
 END IF;
 RETURN NULL;
END $function$;
REVOKE EXECUTE ON FUNCTION public.fn_publish_member_record_context() FROM PUBLIC, anon, authenticated;
DO $post$
BEGIN
 IF md5(pg_get_functiondef('public.fn_publish_member_record_context()'::regprocedure)) IS DISTINCT FROM '6b0f6378d29c42aad967956df2558f69' THEN
  RAISE EXCEPTION 'post-image differs for fn_publish_member_record_context' USING ERRCODE='55000'; END IF;
END $post$;
COMMIT;
