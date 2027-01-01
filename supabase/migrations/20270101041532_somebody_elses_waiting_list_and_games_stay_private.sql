-- 20270101041532_somebody_elses_waiting_list_and_games_stay_private.sql
--
-- SOMEBODY ELSE'S WAITING LIST AND GAMES STAY PRIVATE (2026-12-31)
--
-- The second half of 20270101041528, for the tables the poker engine writes.
--
--  * cash_games and tournament_schedules answered every signed-in account about
--    every club: each cash game with its rules, each daily event. table_waitlist
--    named who was waiting, at any table. They now follow the games themselves:
--    the club's members, its union's players, and everybody in the Diamond Arena.
--  * 7 policies took any membership row for a member, as in 20270101041528:
--    rake records, jackpot drops, cheating flags and the rest.
--
-- Policies only, so the engine, which is not subject to them, is unchanged.
-- ALTER POLICY takes a lock every hand would wait behind, so this is installed
-- while the floor is frozen.
--
-- @install-window: daily-maintenance
-- @locks: public.anti_cheat_events, public.bbj_contributions, public.cash_games, public.rake_records, public.seven_deuce_bounties, public.table_chat_mutes, public.table_waitlist, public.tournament_schedules, public.union_clubs
--
-- Regression: tests/unit/aFormerMemberReadsNothingOfTheClub.pg.test.ts.
--
-- @live-proof: EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'tournament_schedules' AND policyname = 'tsched_read' AND qual <> 'true')

BEGIN;

SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

ALTER POLICY "anti_cheat_events_select_staff" ON public.anti_cheat_events
  USING ((EXISTS ( SELECT 1
   FROM club_members cm
  WHERE ((cm.club_id = anti_cheat_events.club_id) AND (cm.user_id = ( SELECT auth.uid() AS uid)) AND (COALESCE(cm.status, 'active'::text) = ANY (ARRAY['active'::text, 'approved'::text])) AND (cm.role = ANY (ARRAY['owner'::text, 'co_owner'::text, 'admin'::text]))))));
ALTER POLICY "bbj_contributions_select_member" ON public.bbj_contributions
  USING ((EXISTS ( SELECT 1
   FROM club_members cm
  WHERE ((cm.club_id = bbj_contributions.club_id) AND (cm.user_id = ( SELECT auth.uid() AS uid)) AND (COALESCE(cm.status, 'active'::text) = ANY (ARRAY['active'::text, 'approved'::text]))))));
ALTER POLICY "rake_records_read" ON public.rake_records
  USING ((EXISTS ( SELECT 1
   FROM club_members cm
  WHERE ((cm.club_id = rake_records.club_id) AND (cm.user_id = ( SELECT auth.uid() AS uid)) AND (COALESCE(cm.status, 'active'::text) = ANY (ARRAY['active'::text, 'approved'::text])) AND (cm.role = ANY (ARRAY['owner'::text, 'co_owner'::text, 'admin'::text, 'agent'::text]))))));
ALTER POLICY "seven_deuce_bounties_select" ON public.seven_deuce_bounties
  USING ((EXISTS ( SELECT 1
   FROM club_members cm
  WHERE ((cm.club_id = seven_deuce_bounties.club_id) AND (cm.user_id = ( SELECT auth.uid() AS uid)) AND (COALESCE(cm.status, 'active'::text) = ANY (ARRAY['active'::text, 'approved'::text]))))));
ALTER POLICY "mutes_admin_manage" ON public.table_chat_mutes
  USING ((EXISTS ( SELECT 1
   FROM (tables pt
     JOIN club_members cm ON (((cm.club_id = pt.club_id) AND (cm.user_id = ( SELECT auth.uid() AS uid)) AND (COALESCE(cm.status, 'active'::text) = ANY (ARRAY['active'::text, 'approved'::text])))))
  WHERE ((pt.id = table_chat_mutes.table_id) AND (cm.role = ANY (ARRAY['owner'::text, 'co_owner'::text, 'admin'::text, 'super_agent'::text]))))));
ALTER POLICY "waitlist_admin_read" ON public.table_waitlist
  USING ((EXISTS ( SELECT 1
   FROM (tables pt
     JOIN club_members cm ON (((cm.club_id = pt.club_id) AND (cm.user_id = ( SELECT auth.uid() AS uid)) AND (COALESCE(cm.status, 'active'::text) = ANY (ARRAY['active'::text, 'approved'::text])))))
  WHERE ((pt.id = table_waitlist.table_id) AND (cm.role = ANY (ARRAY['owner'::text, 'co_owner'::text, 'admin'::text, 'super_agent'::text]))))));
ALTER POLICY "union_clubs_read" ON public.union_clubs
  USING (((EXISTS ( SELECT 1
   FROM union_admins ua
  WHERE ((ua.union_id = union_clubs.union_id) AND (ua.user_id = ( SELECT auth.uid() AS uid))))) OR (EXISTS ( SELECT 1
   FROM clubs c
  WHERE ((c.id = union_clubs.club_id) AND (c.owner_id = ( SELECT auth.uid() AS uid))))) OR (EXISTS ( SELECT 1
   FROM club_members cm
  WHERE ((cm.club_id = union_clubs.club_id) AND (cm.user_id = ( SELECT auth.uid() AS uid)) AND (COALESCE(cm.status, 'active'::text) = ANY (ARRAY['active'::text, 'approved'::text])))))));

ALTER POLICY "tsched_read" ON public.tournament_schedules
  USING (public.fn_poker_can_read_games(COALESCE(union_id, club_id)));
ALTER POLICY "waitlist_public_queue_read" ON public.table_waitlist
  USING (status = ANY (ARRAY['waiting'::text, 'notified'::text]) AND public.fn_ca_can_read_table_chat(table_id));
ALTER POLICY "cash_games_read" ON public.cash_games
  USING (public.fn_poker_can_read_games(COALESCE(union_id, club_id)) AND ((NOT COALESCE((((ruleset_snapshot -> 'options'::text) ->> 'is_private'::text))::boolean, false)) OR (EXISTS ( SELECT 1
   FROM clubs c
  WHERE ((c.id = cash_games.club_id) AND (c.owner_id = ( SELECT auth.uid() AS uid))))) OR (EXISTS ( SELECT 1
   FROM club_members cm
  WHERE ((cm.club_id = cash_games.club_id) AND (cm.user_id = ( SELECT auth.uid() AS uid)) AND (cm.status = ANY (ARRAY['active'::text, 'approved'::text])))))));

DO $post$
DECLARE v text;
BEGIN
  SELECT string_agg(p.tablename || '.' || p.policyname, ', ') INTO v
    FROM pg_policies p
   WHERE p.schemaname = 'public' AND p.tablename IN ('anti_cheat_events', 'bbj_contributions', 'rake_records', 'seven_deuce_bounties', 'table_chat_mutes', 'table_waitlist', 'union_clubs')
     AND COALESCE(p.qual, '') || COALESCE(p.with_check, '') LIKE '%club_members%'
     AND COALESCE(p.qual, '') || COALESCE(p.with_check, '') !~ '(cm|m|club_members)\.status';
  IF v IS NOT NULL THEN RAISE EXCEPTION 'still open to a former member: %', v; END IF;
END $post$;

COMMIT;
