-- Catalog readback for the 2026-12-10 access-rule migrations. Read-only.
--   bash scripts/dev/rehearse-migration.sh tests/sql/access-rules-2026-12-10/verify.sql --wait
-- Every row must read ok = true. Rows 8 to 10 belong to the daily-maintenance
-- window file and read false until it has installed.
SELECT n, what, ok FROM (VALUES
 (1, 'no browser role executes a server-only helper predicate',
     NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
                  WHERE ns.nspname = 'public'
                    AND p.proname IN ('ca_is_reserved_certification_identity', 'check_duplicate_clips', 'fn_are_friends', 'fn_audit_actor_role',
                      'fn_ca_club_actor_role', 'fn_ca_entry_scope_ok', 'fn_ca_is_club_staff', 'fn_cash_rejoin_floor', 'fn_club_role', 'fn_has_club_role',
                      'fn_home_is_approved_member', 'fn_is_agent_ancestor', 'fn_is_agent_of_player', 'fn_resolve_player_club_for_agent', 'sp_theme_asset_is_owned')
                    AND (has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE')))),
 (2, 'the server keeps the helpers',
     has_function_privilege('service_role', 'public.fn_cash_rejoin_floor(uuid,uuid)', 'EXECUTE')
     AND has_function_privilege('service_role', 'public.fn_ca_entry_scope_ok(uuid,uuid)', 'EXECUTE')),
 (3, 'the schedule spawn register is not readable by a browser role',
     NOT has_table_privilege('anon', 'public.tournament_schedule_spawns', 'SELECT')
     AND NOT has_table_privilege('authenticated', 'public.tournament_schedule_spawns', 'SELECT')),
 (4, 'the first write of club art asks who is calling',
     EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname = 'club cards authenticated insert'
              AND with_check ~ 'fn_ca_can_write_club_art')
     AND EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname = 'club cards owner update'
                  AND qual ~ 'fn_ca_can_write_club_art' AND qual ~ 'fn_ca_can_overwrite_club_card')),
 (5, 'room check-ins are read by room staff only',
     EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'commander_checkins' AND policyname = 'commander_checkins_read_by_room_staff')
     AND NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'commander_checkins' AND qual = 'true' AND NOT (roles = ARRAY['service_role']::name[]))
     AND NOT has_any_column_privilege('anon', 'public.commander_checkins', 'SELECT')),
 (6, 'the private table and tournament topics have their three policies',
     (SELECT count(*) FROM pg_policies WHERE schemaname = 'realtime' AND tablename = 'messages'
       AND policyname IN ('table viewers receive table topics', 'table viewers send on table topics', 'tournament viewers receive tournament events')) = 3),
 (7, 'the topic helpers are for signed-in callers',
     NOT has_function_privilege('anon', 'public.fn_ca_realtime_table_viewer(text)', 'EXECUTE')
     AND NOT has_function_privilege('anon', 'public.fn_ca_realtime_tournament_viewer(text)', 'EXECUTE')
     AND has_function_privilege('authenticated', 'public.fn_ca_realtime_table_viewer(text)', 'EXECUTE')),
 (8, 'WINDOW: bounties, deal votes and final table events follow the tournament',
     NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public'
                  AND tablename IN ('tournament_bounties', 'tournament_deal_votes', 'tournament_final_table_events')
                  AND cmd = 'SELECT' AND permissive = 'PERMISSIVE' AND NOT (roles = ARRAY['service_role']::name[])
                  AND qual !~ 'fn_ca_can_read_tournament_roster')),
 (9, 'WINDOW: the closed-person policies ask the function',
     (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'tournament_players'
       AND permissive = 'RESTRICTIVE' AND qual ~ 'fn_ca_player_account_is_closed') = 2),
 (10, 'WINDOW: no browser role selects the closed-person list',
     NOT has_table_privilege('anon', 'public.ca_closed_player_labels', 'SELECT')
     AND NOT has_table_privilege('authenticated', 'public.ca_closed_player_labels', 'SELECT'))
) AS v(n, what, ok) ORDER BY n;
