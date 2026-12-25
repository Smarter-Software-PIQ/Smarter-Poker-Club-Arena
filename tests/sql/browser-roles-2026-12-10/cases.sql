\set STRANGER '''c0000000-0000-0000-0000-000000000001'''
\set PLAYER '''a0000000-0000-0000-0000-000000000001'''

-- spin_bonus_pools: a money table no browser role reads.
SELECT t.expect(:'phase', 'spin pool RESTRICTED the public key cannot read any pool balance', t.run_as('anon', NULL,
  $$SELECT sum(balance)::text FROM public.spin_bonus_pools$$), 'ERROR 42501');
SELECT t.expect(:'phase', 'spin pool RESTRICTED a signed-in account cannot read any pool balance', t.run_as('authenticated', :STRANGER,
  $$SELECT sum(balance)::text FROM public.spin_bonus_pools$$), 'ERROR 42501');
SELECT t.expect(:'phase', 'spin pool the engine and World Hub (service role) read every pool', t.run_as('service_role', NULL,
  $$SELECT count(*) FROM public.spin_bonus_pools$$), '2');
SELECT t.expect(:'phase', 'spin pool a signed-in lobby still reads one boolean per club, unchanged', t.run_as('authenticated', :STRANGER,
  $$SELECT string_agg(club_id || '=' || can_draw_100x, ',' ORDER BY club_id) FROM public.v_spin_tier_availability$$),
  'aaaaaaaa-0000-0000-0000-000000000001=true,aaaaaaaa-0000-0000-0000-000000000002=false');
SELECT t.expect(:'phase', 'spin pool the availability view keeps only the club id and the boolean', t.run_as('authenticated', :STRANGER,
  $$SELECT count(*) FROM information_schema.columns WHERE table_name = 'v_spin_tier_availability' AND column_name NOT IN ('club_id', 'can_draw_100x')$$), '0');

SELECT t.expect(:'phase', 'spin pool a signed-out visitor reads no availability (it could not before either: fn_spin_reserve_owner was never anon-executable)', t.run_as('anon', NULL,
  $$SELECT count(*) FROM public.v_spin_tier_availability$$), 'ERROR 42501');

-- Four cold tables with account ids.
SELECT t.expect(:'phase', 'announcements RESTRICTED the public key cannot read union staff messages', t.run_as('anon', NULL,
  $$SELECT count(*) FROM public.union_announcements$$), 'ERROR 42501');
SELECT t.expect(:'phase', 'daily spins RESTRICTED the public key cannot read another account''s rewards', t.run_as('anon', NULL,
  $$SELECT count(*) FROM public.daily_spins$$), 'ERROR 42501');
SELECT t.expect(:'phase', 'daily spins RESTRICTED a signed-in account cannot read another account''s rewards', t.run_as('authenticated', :STRANGER,
  $$SELECT count(*) FROM public.daily_spins$$), 'ERROR 42501');
SELECT t.expect(:'phase', 'table activity RESTRICTED a signed-in account cannot read who cashed out what', t.run_as('authenticated', :STRANGER,
  $$SELECT sum(chips_cashed_out)::text FROM public.table_activity$$), 'ERROR 42501');
SELECT t.expect(:'phase', 'flash pool RESTRICTED a signed-in account cannot read pool buy-ins', t.run_as('authenticated', :STRANGER,
  $$SELECT sum(buy_in)::text FROM public.flash_pool_players$$), 'ERROR 42501');
SELECT t.expect(:'phase', 'cold tables the service role still reads all four', t.run_as('service_role', NULL,
  $$SELECT ((SELECT count(*) FROM public.union_announcements) + (SELECT count(*) FROM public.daily_spins)
          + (SELECT count(*) FROM public.table_activity) + (SELECT count(*) FROM public.flash_pool_players))::text$$), '4');

-- Three definer functions answer the server only.
SELECT t.expect(:'phase', 'gift cap RESTRICTED a signed-in account cannot read another sender''s totals', t.run_as('authenticated', :STRANGER,
  $$SELECT public.fn_check_anti_farming_gift_cap('a0000000-0000-0000-0000-000000000001', 'b0000000-0000-0000-0000-000000000001', 1)::text$$), 'ERROR 42501');
SELECT t.expect(:'phase', 'rakeback RESTRICTED a signed-in account cannot read another player''s deal', t.run_as('authenticated', :STRANGER,
  $$SELECT public.fn_player_rakeback_rate('a0000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000002', 0)::text$$), 'ERROR 42501');
SELECT t.expect(:'phase', 'player count RESTRICTED a signed-in account cannot count another club''s players', t.run_as('authenticated', :STRANGER,
  $$SELECT public.get_unique_players_24h('aaaaaaaa-0000-0000-0000-000000000002')::text$$), 'ERROR 42501');
SELECT t.expect(:'phase', 'rakeback a definer caller (member pages) still computes a rate', t.run_as('authenticated', :PLAYER,
  $$SELECT public.t_definer_caller_of_rate('a0000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000002')::text$$), '0.25');
SELECT t.expect(:'phase', 'server the World Hub route (service role) still counts players and checks gift caps', t.run_as('service_role', NULL,
  $$SELECT public.get_unique_players_24h('aaaaaaaa-0000-0000-0000-000000000002')::text || '/' || (public.fn_check_anti_farming_gift_cap('a0000000-0000-0000-0000-000000000001', 'b0000000-0000-0000-0000-000000000001', 1)->>'allowed')$$), '7/true');
