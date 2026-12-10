\set OWNER_A '''a0000000-0000-0000-0000-000000000001'''
\set MEMBER_A '''a0000000-0000-0000-0000-000000000002'''
\set MEMBER_B '''b0000000-0000-0000-0000-000000000001'''
\set ADMIN_B '''b0000000-0000-0000-0000-000000000002'''
\set STRANGER '''c0000000-0000-0000-0000-000000000001'''
\set STAFF_1 '''51000000-0000-0000-0000-000000000002'''
\set STAFF_2 '''52000000-0000-0000-0000-000000000001'''
\set PLAYER '''70000000-0000-0000-0000-000000000001'''
\set ADMIN '''99000000-0000-0000-0000-000000000001'''

-- ---- 20261210053025: helper predicates and two table grants ------------------
SELECT t.expect(:'phase', 'F5.11 RESTRICTED a signed-in account cannot ask what role another person holds in a club', t.run_as('authenticated', :STRANGER,
  $$SELECT public.fn_club_role('a0000000-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-000000000000')$$), 'ERROR 42501');
SELECT t.expect(:'phase', 'F5.11 RESTRICTED a signed-in account cannot ask whether another person is club staff', t.run_as('authenticated', :STRANGER,
  $$SELECT public.fn_ca_is_club_staff('aaaaaaaa-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-000000000001')$$), 'ERROR 42501');
SELECT t.expect(:'phase', 'F5.11 RESTRICTED a signed-in account cannot rank another person against a role', t.run_as('authenticated', :STRANGER,
  $$SELECT public.fn_has_club_role('a0000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000000', 'admin')$$), 'ERROR 42501');
SELECT t.expect(:'phase', 'F5.11 RESTRICTED no browser role holds EXECUTE on any of the fifteen helpers', t.run_as('service_role', NULL,
  $$SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace CROSS JOIN (VALUES ('anon'), ('authenticated')) r(role)
     WHERE n.nspname = 'public' AND p.proname IN ('ca_is_reserved_certification_identity', 'check_duplicate_clips', 'fn_are_friends', 'fn_audit_actor_role',
       'fn_ca_club_actor_role', 'fn_ca_entry_scope_ok', 'fn_ca_is_club_staff', 'fn_cash_rejoin_floor', 'fn_club_role', 'fn_has_club_role', 'fn_home_is_approved_member',
       'fn_is_agent_ancestor', 'fn_is_agent_of_player', 'fn_resolve_player_club_for_agent', 'sp_theme_asset_is_owned')
       AND has_function_privilege(r.role, p.oid, 'EXECUTE')$$), '0');
SELECT t.expect(:'phase', 'F5.11 all fifteen helpers are installed and the server executes every one', t.run_as('service_role', NULL,
  $$SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.proname IN ('ca_is_reserved_certification_identity', 'check_duplicate_clips', 'fn_are_friends', 'fn_audit_actor_role',
       'fn_ca_club_actor_role', 'fn_ca_entry_scope_ok', 'fn_ca_is_club_staff', 'fn_cash_rejoin_floor', 'fn_club_role', 'fn_has_club_role', 'fn_home_is_approved_member',
       'fn_is_agent_ancestor', 'fn_is_agent_of_player', 'fn_resolve_player_club_for_agent', 'sp_theme_asset_is_owned')
       AND has_function_privilege('service_role', p.oid, 'EXECUTE')$$), '15');
SELECT t.expect(:'phase', 'F5.11 a definer reader that calls a helper still answers a signed-in caller', t.run_as('authenticated', :OWNER_A,
  $$SELECT public.t_definer_reader_of_roles('a0000000-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-000000000000')$$), 'member');
SELECT t.expect(:'phase', 'F5.11 the server still calls a helper directly', t.run_as('service_role', NULL,
  $$SELECT public.fn_club_role('a0000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000000')$$), 'owner');
SELECT t.expect(:'phase', 'spawns RESTRICTED a signed-in account cannot read the schedule spawn register', t.run_as('authenticated', :STRANGER,
  $$SELECT count(*) FROM public.tournament_schedule_spawns$$), 'ERROR 42501');
SELECT t.expect(:'phase', 'spawns the engine reads the schedule spawn register', t.run_as('service_role', NULL,
  $$SELECT count(*) FROM public.tournament_schedule_spawns$$), '1');

-- ---- 20261210053032: club art ---------------------------------------------
SELECT t.expect(:'phase', 'club art RESTRICTED an account with no authority cannot plant the first card of a club', t.run_as('authenticated', :STRANGER,
  $$WITH i AS (INSERT INTO storage.objects (bucket_id, name, owner) VALUES ('club-assets', 'club-cards/222-card-v2.webp', 'c0000000-0000-0000-0000-000000000001') RETURNING 1) SELECT count(*) FROM i$$), 'ERROR 42501');
SELECT t.expect(:'phase', 'club art RESTRICTED a plain member cannot plant a banner for their own club', t.run_as('authenticated', :MEMBER_A,
  $$WITH i AS (INSERT INTO storage.objects (bucket_id, name, owner) VALUES ('club-assets', 'club-cards/aaaaaaaa-0000-0000-0000-000000000000-banner-0b0b0b0b-0000-4000-8000-000000000001.png', 'a0000000-0000-0000-0000-000000000002') RETURNING 1) SELECT count(*) FROM i$$), 'ERROR 42501');
SELECT t.expect(:'phase', 'club art RESTRICTED a name under club-cards that points at no club is refused', t.run_as('authenticated', :OWNER_A,
  $$WITH i AS (INSERT INTO storage.objects (bucket_id, name, owner) VALUES ('club-assets', 'club-cards/anything.png', 'a0000000-0000-0000-0000-000000000001') RETURNING 1) SELECT count(*) FROM i$$), 'ERROR 42501');
SELECT t.expect(:'phase', 'club art RESTRICTED the account that planted a card before today cannot overwrite it again', t.run_as('authenticated', :STRANGER,
  $$WITH u AS (UPDATE storage.objects SET metadata = '{"x":1}' WHERE bucket_id = 'club-assets' AND name = 'club-cards/333-card-v2.webp' RETURNING 1) SELECT count(*) FROM u$$), '0');
SELECT t.expect(:'phase', 'club art the owner writes the first card of their club', t.run_as('authenticated', 'b0000000-0000-0000-0000-000000000009',
  $$WITH i AS (INSERT INTO storage.objects (bucket_id, name, owner) VALUES ('club-assets', 'club-cards/222-card-v2.webp', 'b0000000-0000-0000-0000-000000000009') RETURNING 1) SELECT count(*) FROM i$$), '1');
SELECT t.expect(:'phase', 'club art a club admin writes the first card of their club', t.run_as('authenticated', :ADMIN_B,
  $$WITH i AS (INSERT INTO storage.objects (bucket_id, name, owner) VALUES ('club-assets', 'club-cards/222-card-v2.png', 'b0000000-0000-0000-0000-000000000002') RETURNING 1) SELECT count(*) FROM i$$), '1');
SELECT t.expect(:'phase', 'club art the owner uploads a banner for their club', t.run_as('authenticated', :OWNER_A,
  $$WITH i AS (INSERT INTO storage.objects (bucket_id, name, owner) VALUES ('club-assets', 'club-cards/aaaaaaaa-0000-0000-0000-000000000000-banner-0b0b0b0b-0000-4000-8000-000000000002.png', 'a0000000-0000-0000-0000-000000000001') RETURNING 1) SELECT count(*) FROM i$$), '1');
SELECT t.expect(:'phase', 'club art the owner still upserts over their own card', t.run_as('authenticated', :OWNER_A,
  $$WITH u AS (INSERT INTO storage.objects (bucket_id, name, owner) VALUES ('club-assets', 'club-cards/111-card-v2.webp', 'a0000000-0000-0000-0000-000000000001') ON CONFLICT (bucket_id, name) DO UPDATE SET metadata = '{"x":3}' RETURNING 1) SELECT count(*) FROM u$$), '1');
SELECT t.expect(:'phase', 'club art a signed-out visitor still reads club art', t.run_as('anon', NULL,
  $$SELECT count(*) FROM storage.objects WHERE bucket_id = 'club-assets' AND name = 'club-cards/111-card-v2.webp'$$), '1');

-- ---- 20261210053032: room check-ins -----------------------------------------
SELECT t.expect(:'phase', 'check-ins RESTRICTED a player reads no room check-in', t.run_as('authenticated', :PLAYER,
  $$SELECT count(*) FROM public.commander_checkins$$), '0');
SELECT t.expect(:'phase', 'check-ins RESTRICTED staff of another room read only their own room', t.run_as('authenticated', :STAFF_2,
  $$SELECT count(*) || '/' || count(*) FILTER (WHERE venue_id = 1) FROM public.commander_checkins$$), '1/0');
SELECT t.expect(:'phase', 'check-ins RESTRICTED the public key holds no grant on check-ins', t.run_as('anon', NULL,
  $$SELECT count(*) FROM public.commander_checkins$$), 'ERROR 42501');
SELECT t.expect(:'phase', 'check-ins room staff read their room, and an out-of-range room id does not raise', t.run_as('authenticated', :STAFF_1,
  $$SELECT count(*) FROM public.commander_checkins$$), '2');
SELECT t.expect(:'phase', 'check-ins the server reads every check-in', t.run_as('service_role', NULL,
  $$SELECT count(*) FROM public.commander_checkins$$), '4');

-- ---- 20261210053032: private table and tournament topics (F5.8) -------------
SELECT t.expect(:'phase', 'F5.8 a club member receives on the private topic of a table they may read', t.run_as('authenticated', :MEMBER_A,
  $$SELECT t.rt('table:20000000-0000-0000-0000-000000000001', 'read', 'broadcast')$$), '1');
SELECT t.expect(:'phase', 'F5.8 a club member sends on the private topic of a table they may read', t.run_as('authenticated', :MEMBER_A,
  $$SELECT t.rt('table:20000000-0000-0000-0000-000000000001', 'send', 'broadcast')$$), 'sent');
SELECT t.expect(:'phase', 'F5.8 a club member shares presence on the observers topic', t.run_as('authenticated', :MEMBER_A,
  $$SELECT t.rt('table-observers-20000000-0000-0000-0000-000000000001', 'send', 'presence') || '/' || t.rt('table-observers-20000000-0000-0000-0000-000000000001', 'read', 'presence')$$), 'sent/2');
SELECT t.expect(:'phase', 'F5.8 a club member receives the chest topic', t.run_as('authenticated', :MEMBER_A,
  $$SELECT t.rt('mystery-chest-20000000-0000-0000-0000-000000000001', 'read', 'broadcast')$$), '1');
SELECT t.expect(:'phase', 'F5.8 a member receives the event topic of a tournament they may read', t.run_as('authenticated', :MEMBER_A,
  $$SELECT t.rt('t-break-10000000-0000-0000-0000-000000000001', 'read', 'broadcast') || '/' || t.rt('t-break-10000000-0000-0000-0000-000000000004', 'read', 'broadcast')$$), '1/1');
SELECT t.expect(:'phase', 'F5.8 refused: an account outside the club receives nothing on its table topics', t.run_as('authenticated', :STRANGER,
  $$SELECT t.rt('table:20000000-0000-0000-0000-000000000001', 'read', 'broadcast') || '/' || t.rt('table:20000000-0000-0000-0000-000000000003', 'read', 'broadcast') || '/' || t.rt('mystery-chest-20000000-0000-0000-0000-000000000001', 'read', 'broadcast')$$), '0/0/0');
SELECT t.expect(:'phase', 'F5.8 refused: an account outside the club cannot send into its table topic', t.run_as('authenticated', :STRANGER,
  $$SELECT t.rt('table:20000000-0000-0000-0000-000000000001', 'send', 'broadcast')$$), 'ERROR 42501');
SELECT t.expect(:'phase', 'F5.8 refused: nobody but the engine sends on the chest topic', t.run_as('authenticated', :MEMBER_A,
  $$SELECT t.rt('mystery-chest-20000000-0000-0000-0000-000000000001', 'send', 'broadcast')$$), 'ERROR 42501');
SELECT t.expect(:'phase', 'F5.8 refused: no browser sends tournament events', t.run_as('authenticated', :MEMBER_A,
  $$SELECT t.rt('t-break-10000000-0000-0000-0000-000000000001', 'send', 'broadcast')$$), 'ERROR 42501');
SELECT t.expect(:'phase', 'F5.8 refused: an account outside the club receives no event of its tournaments', t.run_as('authenticated', :STRANGER,
  $$SELECT t.rt('t-break-10000000-0000-0000-0000-000000000001', 'read', 'broadcast') || '/' || t.rt('t-break-10000000-0000-0000-0000-000000000004', 'read', 'broadcast')$$), '0/0');
SELECT t.expect(:'phase', 'F5.8 a join on another kind of topic is still answered, and a malformed topic does not raise', t.run_as('authenticated', :MEMBER_A,
  $$SELECT t.rt('club:aaaaaaaa-0000-0000-0000-000000000000', 'read', 'presence') || '/' || t.rt('table:not-a-uuid', 'read', 'broadcast') || '/' || t.rt('t-break-', 'read', 'broadcast')$$), '1/0/0');

-- ---- 20261210053038: tournament children ------------------------------------
SELECT t.expect(:'phase', 'bounties RESTRICTED the public key reads no knockout of a club tournament', t.run_as('anon', NULL,
  $$SELECT count(*) FROM public.tournament_bounties WHERE tournament_id <> '10000000-0000-0000-0000-000000000002'$$), '0');
SELECT t.expect(:'phase', 'bounties RESTRICTED an account outside the club reads no knockout of its tournaments', t.run_as('authenticated', :STRANGER,
  $$SELECT count(*) FROM public.tournament_bounties WHERE tournament_id <> '10000000-0000-0000-0000-000000000002'$$), '0');
SELECT t.expect(:'phase', 'bounties a member reads the knockouts of their club tournaments', t.run_as('authenticated', :MEMBER_A,
  $$SELECT count(*) FROM public.tournament_bounties$$), '3');
SELECT t.expect(:'phase', 'bounties a visitor reads the knockouts of a platform tournament', t.run_as('anon', NULL,
  $$SELECT count(*) FROM public.tournament_bounties$$), '1');
SELECT t.expect(:'phase', 'bounties a player who left the club still reads the knockout they collected', t.run_as('authenticated', :MEMBER_B,
  $$SELECT count(*) FROM public.tournament_bounties WHERE tournament_id = '10000000-0000-0000-0000-000000000001'$$), '1');
SELECT t.expect(:'phase', 'deal votes RESTRICTED an account outside the club reads no deal vote', t.run_as('authenticated', :STRANGER,
  $$SELECT count(*) FROM public.tournament_deal_votes$$), '0');
SELECT t.expect(:'phase', 'deal votes RESTRICTED the public key holds no grant on deal votes', t.run_as('anon', NULL,
  $$SELECT count(*) FROM public.tournament_deal_votes$$), 'ERROR 42501');
SELECT t.expect(:'phase', 'deal votes a member reads the voters of their tournament', t.run_as('authenticated', :MEMBER_A,
  $$SELECT count(*) FROM public.tournament_deal_votes WHERE tournament_id = '10000000-0000-0000-0000-000000000001'$$), '2');
SELECT t.expect(:'phase', 'deal votes a former member still reads their own vote', t.run_as('authenticated', :MEMBER_B,
  $$SELECT count(*) FROM public.tournament_deal_votes$$), '1');
SELECT t.expect(:'phase', 'final table RESTRICTED the public key learns nothing about a club tournament', t.run_as('anon', NULL,
  $$SELECT count(*) FROM public.tournament_final_table_events WHERE tournament_id <> '10000000-0000-0000-0000-000000000002'$$), '0');
SELECT t.expect(:'phase', 'final table RESTRICTED an account outside the club learns nothing about its tournaments', t.run_as('authenticated', :STRANGER,
  $$SELECT count(*) FROM public.tournament_final_table_events WHERE tournament_id <> '10000000-0000-0000-0000-000000000002'$$), '0');
SELECT t.expect(:'phase', 'final table a member and a visitor read what their tournaments allow', t.run_as('authenticated', :MEMBER_A,
  $$SELECT count(*) FROM public.tournament_final_table_events$$) || '/' || t.run_as('anon', NULL,
  $$SELECT count(*) FROM public.tournament_final_table_events$$), '3/1');

-- ---- 20261210053038: the closed-person list ---------------------------------
SELECT t.expect(:'phase', 'closed list RESTRICTED a signed-in account cannot list closed people', t.run_as('authenticated', :STRANGER,
  $$SELECT count(*) FROM public.ca_closed_player_labels$$), 'ERROR 42501');
SELECT t.expect(:'phase', 'closed list RESTRICTED the public key cannot list closed people', t.run_as('anon', NULL,
  $$SELECT count(*) FROM public.ca_closed_player_labels$$), 'ERROR 42501');
SELECT t.expect(:'phase', 'closed list a member reading the roster table directly is still not shown a closed person', t.run_as('authenticated', :MEMBER_A,
  $$SELECT count(*) || '/' || count(*) FILTER (WHERE user_id = 'a0000000-0000-0000-0000-000000000003') FROM public.tournament_players WHERE tournament_id = '10000000-0000-0000-0000-000000000001'$$), '3/0');
SELECT t.expect(:'phase', 'closed list the public roster view still labels the closed person for a member', t.run_as('authenticated', :MEMBER_A,
  $$SELECT count(*) || '/' || count(*) FILTER (WHERE user_id = 'a0000000-0000-0000-0000-000000000003') FROM public.tournament_players_public WHERE tournament_id = '10000000-0000-0000-0000-000000000001'$$), '4/1');
SELECT t.expect(:'phase', 'closed list platform staff still read the closed person in the table', t.run_as('authenticated', :ADMIN,
  $$SELECT count(*) FROM public.tournament_players WHERE user_id = 'a0000000-0000-0000-0000-000000000003'$$), '1');
SELECT t.expect(:'phase', 'closed list a visitor still reads a platform roster', t.run_as('anon', NULL,
  $$SELECT count(*) FROM public.tournament_players$$), '1');
SELECT t.expect(:'phase', 'closed list the server reads the list', t.run_as('service_role', NULL,
  $$SELECT count(*) FROM public.ca_closed_player_labels$$), '1');
