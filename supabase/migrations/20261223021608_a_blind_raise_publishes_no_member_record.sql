-- ═══════════════════════════════════════════════════════════════════════
-- 20261223021608_a_blind_raise_publishes_no_member_record.sql
-- ═══════════════════════════════════════════════════════════════════════
-- TIER:         3
-- AUTHOR:       Production alerts fleet (PRIMARY)
-- AFFECTS:      function public.fn_publish_member_record_context(), one condition.
--               No table, trigger, column, index, cron or grant change. No chips
--               move. No table lock.
-- IRREVERSIBLE: no (rollback below)
--
-- WHY: in a large event a blind raise could stop hands being saved for 8 seconds.
--   fn_publish_tournament_blind_level holds the event's settlement lane and
--   rewrites blinds, ante and `stakes` on every open table. The trigger
--   member_record_table saw `stakes` change and republished the member record,
--   club roster and wallet of every seated player, one by one, in that same
--   transaction. Each player also makes the transaction's "already sent" lists
--   longer, so the cost grows with the square of the field: 0.4 s for 200
--   players, 1.4 s for 400, 5.5 s for 802 (measured on PostgreSQL 16 with the
--   production functions).
--
--   In production the call was cancelled at its 8 s limit at 2026-12-23
--   02:01:49 UTC, and four times in a row from 2026-12-22 15:28:15. At 02:01
--   twelve hand saves of that event waited 7.6 to 8 s for the lane and were then
--   cancelled too, and DatabaseRepliesLost fired (113 lost replies in one minute).
--
-- WHAT CHANGES: a table that belongs to a tournament no longer publishes when
--   only its stakes changed. Its stakes are the blind level, and no member
--   record, roster or wallet reads them. Every other change to a tournament
--   table, and every change to a cash table, publishes as before.
--
-- NOT CHANGED: the growing lists themselves. A club rename still publishes every
--   member in one transaction.
--
-- @live-proof: md5(pg_get_functiondef('public.fn_publish_member_record_context()'::regprocedure)) = '8974684be522271f04afd1842e79c12a'
--
-- ROLLBACK (a new migration, one BEGIN/COMMIT): reinstall the body from
--   20261018195412_member_record_all_field_source_events.sql, restoring md5
--   0705c55c836ed5a95491891070fa66dd.
-- ═══════════════════════════════════════════════════════════════════════

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.fn_publish_member_record_context()'::regprocedure))
     IS DISTINCT FROM '0705c55c836ed5a95491891070fa66dd' THEN
    RAISE EXCEPTION 'pre-flight failed: fn_publish_member_record_context changed since it was read';
  END IF;
END
$pre$;

CREATE OR REPLACE FUNCTION public.fn_publish_member_record_context() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE u uuid;
BEGIN
 IF TG_TABLE_NAME='clubs' THEN
   IF NEW.name IS NOT DISTINCT FROM OLD.name THEN RETURN NULL; END IF;
   FOR u IN SELECT DISTINCT user_id FROM public.club_members WHERE club_id=NEW.id LOOP
     PERFORM public.fn_publish_member_record_user(u);
   END LOOP;
 ELSE
   -- A tournament's stakes are its blind level. A blind raise rewrites them on
   -- every table of the event while the event's settlement lane is held, and no
   -- member record, roster or wallet reads them, so it publishes nobody.
   IF ROW(NEW.status,NEW.club_id,NEW.name,NEW.tournament_id,NEW.is_deleted) IS NOT DISTINCT FROM ROW(OLD.status,OLD.club_id,OLD.name,OLD.tournament_id,OLD.is_deleted)
      AND (NEW.tournament_id IS NOT NULL OR NEW.stakes IS NOT DISTINCT FROM OLD.stakes) THEN RETURN NULL; END IF;
   FOR u IN SELECT DISTINCT user_id FROM public.table_seats WHERE table_id=NEW.id AND left_at IS NULL LOOP
     PERFORM public.fn_publish_member_record_user(u);
   END LOOP;
 END IF;
 RETURN NULL;
END $$;

REVOKE ALL ON FUNCTION public.fn_publish_member_record_context() FROM PUBLIC, anon, authenticated, service_role;

DO $post$
BEGIN
  IF md5(pg_get_functiondef('public.fn_publish_member_record_context()'::regprocedure))
     IS DISTINCT FROM '8974684be522271f04afd1842e79c12a' THEN
    RAISE EXCEPTION 'post-apply failed: fn_publish_member_record_context is not the reviewed body';
  END IF;
END
$post$;

COMMIT;
