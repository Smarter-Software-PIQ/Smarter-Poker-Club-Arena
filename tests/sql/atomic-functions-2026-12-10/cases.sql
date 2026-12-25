-- Cases for the 2026-12-10 atomic-function migrations. Every statement runs in
-- a subtransaction that is rolled back (t.run_as, t.run_many), so the cases
-- leave the scratch database as they found it and can run three times.
\set MEMBER_A '''a0000000-0000-0000-0000-000000000002'''
\set OWNER_A '''a0000000-0000-0000-0000-000000000001'''
\set MEMBER_B '''b0000000-0000-0000-0000-000000000001'''
\set STRANGER '''c0000000-0000-0000-0000-000000000001'''

-- ---- 20261210071226: promo code redemption claims ----------------------------
SELECT t.expect(:'phase', 'promo RESTRICTED a signed-in account cannot claim a use for itself or anyone', t.run_as('authenticated', :STRANGER,
  $$SELECT public.fn_promo_code_claim('OPEN', 'c0000000-0000-0000-0000-000000000001')::text$$), 'ERROR 42501');
SELECT t.expect(:'phase', 'promo RESTRICTED a signed-in account cannot give a use back', t.run_as('authenticated', :STRANGER,
  $$SELECT public.fn_promo_code_release(gen_random_uuid(), 'c0000000-0000-0000-0000-000000000001')::text$$), 'ERROR 42501');
SELECT t.expect(:'phase', 'promo RESTRICTED the public key cannot claim', t.run_as('anon', NULL,
  $$SELECT public.fn_promo_code_claim('OPEN', 'c0000000-0000-0000-0000-000000000001')::text$$), 'ERROR 42501');
SELECT t.expect(:'phase', 'promo the server claims an open code: one redemption row and one use, in one call', t.run_many('service_role', NULL, ARRAY[
  $$SELECT public.fn_promo_code_claim(' open ', 'a0000000-0000-0000-0000-000000000002')->>'reward_type'$$,
  $$SELECT times_used::text FROM public.promo_codes WHERE code = 'OPEN'$$,
  $$SELECT count(*)::text FROM public.promo_code_redemptions$$]), 'vip_days|1|1');
SELECT t.expect(:'phase', 'promo RESTRICTED a second claim by the same account is refused and writes nothing', t.run_many('service_role', NULL, ARRAY[
  $$SELECT public.fn_promo_code_claim('OPEN', 'a0000000-0000-0000-0000-000000000002')->>'ok'$$,
  $$SELECT public.fn_promo_code_claim('OPEN', 'a0000000-0000-0000-0000-000000000002')->>'reason'$$,
  $$SELECT times_used || '/' || (SELECT count(*) FROM public.promo_code_redemptions) FROM public.promo_codes WHERE code = 'OPEN'$$]), 'true|already_redeemed|1/1');
SELECT t.expect(:'phase', 'promo RESTRICTED a used-up code is refused for the next account and writes nothing', t.run_many('service_role', NULL, ARRAY[
  $$SELECT public.fn_promo_code_claim('ONEUSE', 'a0000000-0000-0000-0000-000000000002')->>'ok'$$,
  $$SELECT public.fn_promo_code_claim('ONEUSE', 'b0000000-0000-0000-0000-000000000001')->>'reason'$$,
  $$SELECT times_used || '/' || (SELECT count(*) FROM public.promo_code_redemptions) FROM public.promo_codes WHERE code = 'ONEUSE'$$]), 'true|cap_reached|1/1');
SELECT t.expect(:'phase', 'promo expired, inactive and unknown codes are refused and write nothing', t.run_many('service_role', NULL, ARRAY[
  $$SELECT public.fn_promo_code_claim('EXPIRED', 'a0000000-0000-0000-0000-000000000002')->>'reason'$$,
  $$SELECT public.fn_promo_code_claim('OFF', 'a0000000-0000-0000-0000-000000000002')->>'reason'$$,
  $$SELECT public.fn_promo_code_claim('NOPE', 'a0000000-0000-0000-0000-000000000002')->>'reason'$$,
  $$SELECT (SELECT sum(times_used) FROM public.promo_codes) || '/' || (SELECT count(*) FROM public.promo_code_redemptions)$$]), 'expired|inactive|not_found|0/0');
SELECT t.expect(:'phase', 'promo a use whose reward could not be applied is given back in one call', t.run_many('service_role', NULL, ARRAY[
  $$SELECT public.fn_promo_code_claim('ONEUSE', 'a0000000-0000-0000-0000-000000000002')->>'ok'$$,
  $$SELECT public.fn_promo_code_release((SELECT id FROM public.promo_codes WHERE code = 'ONEUSE'), 'a0000000-0000-0000-0000-000000000002')->>'ok'$$,
  $$SELECT times_used || '/' || (SELECT count(*) FROM public.promo_code_redemptions) FROM public.promo_codes WHERE code = 'ONEUSE'$$,
  $$SELECT public.fn_promo_code_claim('ONEUSE', 'b0000000-0000-0000-0000-000000000001')->>'ok'$$]), 'true|true|0/0|true');
SELECT t.expect(:'phase', 'promo RESTRICTED a redemption whose reward is recorded is never given back', t.run_many('service_role', NULL, ARRAY[
  $$SELECT public.fn_promo_code_claim('TWOUSE', 'a0000000-0000-0000-0000-000000000002')->>'ok'$$,
  $$WITH u AS (UPDATE public.promo_code_redemptions SET reward_applied = '{"diamonds":50}' RETURNING 1) SELECT count(*)::text FROM u$$,
  $$SELECT public.fn_promo_code_release((SELECT id FROM public.promo_codes WHERE code = 'TWOUSE'), 'a0000000-0000-0000-0000-000000000002')->>'reason'$$,
  $$SELECT times_used::text FROM public.promo_codes WHERE code = 'TWOUSE'$$]), 'true|1|reward_already_recorded|1');

-- ---- 20261210071232: Commander desk value -----------------------------------------
SELECT t.expect(:'phase', 'desk RESTRICTED a signed-in account cannot patch a room''s desk value', t.run_as('authenticated', :STRANGER,
  $$SELECT public.fn_commander_desk_patch(1, ARRAY['vault'], '{}'::jsonb)::text$$), 'ERROR 42501');
SELECT t.expect(:'phase', 'desk the server sets one key and every other key stays', t.run_many('service_role', NULL, ARRAY[
  $$SELECT public.fn_commander_desk_patch(1, ARRAY['markers'], '[7]'::jsonb)->>'ok'$$,
  $$SELECT (desk_customization->'vault'->>'cash') || ':' || (desk_customization->>'markers') FROM public.commander_venue_settings WHERE venue_id = 1$$,
  $$SELECT (updated_at > '2026-12-01 10:00:00+00')::text FROM public.commander_venue_settings WHERE venue_id = 1$$]), 'true|100:[7]|true');
SELECT t.expect(:'phase', 'desk the server sets a second-level key and its siblings stay', t.run_many('service_role', NULL, ARRAY[
  $$SELECT public.fn_commander_desk_patch(1, ARRAY['vault', 'chips'], '5'::jsonb)->>'ok'$$,
  $$SELECT desk_customization->>'vault' FROM public.commander_venue_settings WHERE venue_id = 1$$]), 'true|{"cash": 100, "chips": 5}');
SELECT t.expect(:'phase', 'desk a NULL value removes the key', t.run_many('service_role', NULL, ARRAY[
  $$SELECT public.fn_commander_desk_patch(1, ARRAY['markers'], NULL)->>'ok'$$,
  $$SELECT (desk_customization ? 'markers')::text FROM public.commander_venue_settings WHERE venue_id = 1$$]), 'true|false');
SELECT t.expect(:'phase', 'desk RESTRICTED a patch computed from an older version is refused and writes nothing', t.run_many('service_role', NULL, ARRAY[
  $$SELECT public.fn_commander_desk_patch(1, ARRAY['markers'], '[1]'::jsonb, '2026-11-30 10:00:00+00')->>'reason'$$,
  $$SELECT (desk_customization->>'markers') || '/' || (updated_at = '2026-12-01 10:00:00+00')::text FROM public.commander_venue_settings WHERE venue_id = 1$$]), 'desk_changed|[]/true');
SELECT t.expect(:'phase', 'desk a patch of the version it read goes through', t.run_many('service_role', NULL, ARRAY[
  $$SELECT public.fn_commander_desk_patch(1, ARRAY['markers'], '[1]'::jsonb, '2026-12-01 10:00:00+00')->>'ok'$$]), 'true');
SELECT t.expect(:'phase', 'desk a room with no settings row gets one; a versioned patch of a missing row leaves none', t.run_many('service_role', NULL, ARRAY[
  $$SELECT public.fn_commander_desk_patch(77, ARRAY['vault'], '{"cash":1}'::jsonb)->>'created'$$,
  $$SELECT public.fn_commander_desk_patch(78, ARRAY['vault'], '{"cash":1}'::jsonb, now())->>'reason'$$,
  $$SELECT string_agg(venue_id::text, ',' ORDER BY venue_id) FROM public.commander_venue_settings WHERE venue_id IN (77, 78)$$]), 'true|desk_changed|77');
SELECT t.expect(:'phase', 'desk a path of no key or three keys is refused', t.run_many('service_role', NULL, ARRAY[
  $$SELECT public.fn_commander_desk_patch(1, ARRAY[]::text[], '1'::jsonb)->>'reason'$$,
  $$SELECT public.fn_commander_desk_patch(1, ARRAY['a', 'b', 'c'], '1'::jsonb)->>'reason'$$]), 'path_must_name_one_or_two_keys|path_must_name_one_or_two_keys');

-- ---- 20261210071238: tournament payouts ----------------------------------------------
SELECT t.expect(:'phase', 'payout RESTRICTED a signed-in account cannot record payouts', t.run_as('authenticated', :STRANGER,
  $$SELECT public.fn_commander_record_tournament_payouts('34000000-0000-0000-0000-000000000000', '[{"entry_id":"35000000-0000-0000-0000-000000000001","payout_amount":1}]', 1000)::text$$), 'ERROR 42501');
SELECT t.expect(:'phase', 'payout the server records payouts inside the ceiling; a cancelled entry''s old amount does not count', t.run_many('service_role', NULL, ARRAY[
  $$SELECT public.fn_commander_record_tournament_payouts('34000000-0000-0000-0000-000000000000',
     '[{"entry_id":"35000000-0000-0000-0000-000000000001","payout_amount":600,"payout_position":1,"finish_position":1,"status":"winner"},
       {"entry_id":"35000000-0000-0000-0000-000000000002","payout_amount":300,"payout_position":2,"finish_position":2,"status":"cashed"}]', 1000)->>'recorded_total'$$,
  $$SELECT string_agg(status || ':' || payout_amount, ',' ORDER BY id) FROM public.commander_tournament_entries WHERE tournament_id = '34000000-0000-0000-0000-000000000000' AND payout_amount IS NOT NULL$$]),
  '900|winner:600,cashed:300,cancelled:900');
SELECT t.expect(:'phase', 'payout RESTRICTED a save that would pass the prize pool is refused and writes nothing', t.run_many('service_role', NULL, ARRAY[
  $$SELECT public.fn_commander_record_tournament_payouts('34000000-0000-0000-0000-000000000000',
     '[{"entry_id":"35000000-0000-0000-0000-000000000001","payout_amount":600},{"entry_id":"35000000-0000-0000-0000-000000000002","payout_amount":500}]', 1000)->>'reason'$$,
  $$SELECT count(*)::text FROM public.commander_tournament_entries WHERE tournament_id = '34000000-0000-0000-0000-000000000000' AND status <> 'cancelled' AND payout_amount IS NOT NULL$$]),
  'payouts_exceed_prize_pool|0');
SELECT t.expect(:'phase', 'payout an amount written onto a cancelled entry counts towards the pool', t.run_many('service_role', NULL, ARRAY[
  $$SELECT public.fn_commander_record_tournament_payouts('34000000-0000-0000-0000-000000000000',
     '[{"entry_id":"35000000-0000-0000-0000-000000000001","payout_amount":600},{"entry_id":"35000000-0000-0000-0000-000000000004","payout_amount":500}]', 1000)->>'reason'$$]),
  'payouts_exceed_prize_pool');
SELECT t.expect(:'phase', 'payout a correction downwards always goes through, even with no ceiling', t.run_many('service_role', NULL, ARRAY[
  $$SELECT public.fn_commander_record_tournament_payouts('34000000-0000-0000-0000-000000000000',
     '[{"entry_id":"35000000-0000-0000-0000-000000000001","payout_amount":600}]', 1000)->>'ok'$$,
  $$SELECT public.fn_commander_record_tournament_payouts('34000000-0000-0000-0000-000000000000',
     '[{"entry_id":"35000000-0000-0000-0000-000000000001","payout_amount":400}]', NULL)->>'recorded_total'$$]), 'true|400');
SELECT t.expect(:'phase', 'payout RESTRICTED an entry of another tournament, a bad status or a repeated entry is refused', t.run_many('service_role', NULL, ARRAY[
  $$SELECT public.fn_commander_record_tournament_payouts('34000000-0000-0000-0000-000000000000',
     '[{"entry_id":"35000000-0000-0000-0000-000000000011","payout_amount":1}]', 1000)->>'reason'$$,
  $$SELECT public.fn_commander_record_tournament_payouts('34000000-0000-0000-0000-000000000000',
     '[{"entry_id":"35000000-0000-0000-0000-000000000001","payout_amount":1,"status":"registered"}]', 1000)->>'reason'$$,
  $$SELECT public.fn_commander_record_tournament_payouts('34000000-0000-0000-0000-000000000000',
     '[{"entry_id":"35000000-0000-0000-0000-000000000001","payout_amount":1},{"entry_id":"35000000-0000-0000-0000-000000000001","payout_amount":2}]', 1000)->>'reason'$$]),
  'entry_not_in_tournament|invalid_row|an_entry_is_named_twice');

-- ---- 20261210071250: NIT check ---------------------------------------------------------
SELECT t.expect(:'phase', 'nit RESTRICTED a signed-in account cannot read another player''s VPIP', t.run_as('authenticated', :STRANGER,
  $$SELECT public.fn_nit_check('20000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000002')->>'reason'$$), 'ERROR 42501');
SELECT t.expect(:'phase', 'nit a player still reads their own verdict', t.run_as('authenticated', :MEMBER_A,
  $$SELECT public.fn_nit_check('20000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000002')->>'reason'$$), 'career_vpip');
SELECT t.expect(:'phase', 'nit the engine reads any seat', t.run_as('service_role', NULL,
  $$SELECT public.fn_nit_check('20000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000002')->>'vpip'$$), '10.0');
SELECT t.expect(:'phase', 'nit the server-only definer caller still judges every seat', t.run_as('service_role', NULL,
  $$SELECT public.fn_nit_evictions('20000000-0000-0000-0000-000000000001')::text$$), '["a0000000-0000-0000-0000-000000000002"]');
SELECT t.expect(:'phase', 'nit the public key holds no grant', t.run_as('anon', NULL,
  $$SELECT public.fn_nit_check('20000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000002')::text$$), 'ERROR 42501');

-- ---- 20261210071250: mystery bounty readers --------------------------------------------
SELECT t.expect(:'phase', 'mystery RESTRICTED an outsider cannot list the awards of a private club tournament', t.run_as('authenticated', :STRANGER,
  $$SELECT (r->>'total') || '/' || jsonb_array_length(r->'rows') FROM public.fn_mystery_bounty_awards('10000000-0000-0000-0000-000000000004') r$$), '0/0');
SELECT t.expect(:'phase', 'mystery RESTRICTED an outsider cannot read the chest ladder of a private club tournament', t.run_as('authenticated', :STRANGER,
  $$SELECT COALESCE(public.fn_mystery_bounty_inventory('10000000-0000-0000-0000-000000000004')::text, 'none')$$), 'none');
SELECT t.expect(:'phase', 'mystery RESTRICTED an outsider cannot read the winners of a private club tournament', t.run_as('authenticated', :STRANGER,
  $$SELECT jsonb_array_length(public.fn_mystery_bounty_leaderboard('10000000-0000-0000-0000-000000000004')->'rows')::text$$), '0');
SELECT t.expect(:'phase', 'mystery RESTRICTED an outsider cannot read a chest offer of a private club tournament', t.run_as('authenticated', :STRANGER,
  $$SELECT public.fn_mystery_bounty_offer('40000000-0000-0000-0000-000000000001')->>'reason'$$), 'award_not_found');
SELECT t.expect(:'phase', 'mystery RESTRICTED an outsider cannot read the open chests of a private club table', t.run_as('authenticated', :STRANGER,
  $$SELECT jsonb_array_length(public.fn_mystery_bounty_table_state('20000000-0000-0000-0000-000000000001')->'open')::text$$), '0');
SELECT t.expect(:'phase', 'mystery a club member reads all five', t.run_as('authenticated', :MEMBER_A,
  $$SELECT (public.fn_mystery_bounty_awards('10000000-0000-0000-0000-000000000004')->>'total') || '/' ||
           (public.fn_mystery_bounty_inventory('10000000-0000-0000-0000-000000000004')->>'pool_cents') || '/' ||
           jsonb_array_length(public.fn_mystery_bounty_leaderboard('10000000-0000-0000-0000-000000000004')->'rows') || '/' ||
           (public.fn_mystery_bounty_offer('40000000-0000-0000-0000-000000000001')->>'ok') || '/' ||
           jsonb_array_length(public.fn_mystery_bounty_table_state('20000000-0000-0000-0000-000000000001')->'open')$$), '1/500000/1/true/2');
SELECT t.expect(:'phase', 'mystery anyone signed in reads a platform tournament', t.run_as('authenticated', :STRANGER,
  $$SELECT (public.fn_mystery_bounty_awards('10000000-0000-0000-0000-000000000002')->>'total') || '/' ||
           (public.fn_mystery_bounty_offer('40000000-0000-0000-0000-000000000003')->>'ok')$$), '1/true');
SELECT t.expect(:'phase', 'mystery the engine reads a private club tournament', t.run_as('service_role', NULL,
  $$SELECT (public.fn_mystery_bounty_awards('10000000-0000-0000-0000-000000000004')->>'total') || '/' ||
           jsonb_array_length(public.fn_mystery_bounty_table_state('20000000-0000-0000-0000-000000000001')->'open')$$), '1/2');

-- ---- 20261210071256: second-factor proof epoch ----------------------------------------
SELECT t.expect(:'phase', 'mfa every factor has a proof epoch, 0 to start', t.run_as('service_role', NULL,
  $$SELECT bool_and(proof_epoch = 0)::text FROM public.user_mfa_factors$$), 'true');
SELECT t.expect(:'phase', 'mfa RESTRICTED the owner of a factor cannot read its proof epoch from the browser', t.run_as('authenticated', :OWNER_A,
  $$SELECT proof_epoch::text FROM public.user_mfa_factors$$), 'ERROR 42501');
SELECT t.expect(:'phase', 'mfa the owner still reads whether their factor is on', t.run_as('authenticated', :OWNER_A,
  $$SELECT enabled::text FROM public.user_mfa_factors$$), 'true');

-- ---- 20261210073440: club funding and the mint policy ---------------------------------
SELECT t.expect(:'phase', 'fund a funding inside the policy writes the treasury, one keyed journal leg and one register row', t.run_many('service_role', NULL, ARRAY[
  $$SELECT public.fn_ca_fund_club('bbbbbbbb-0000-0000-0000-000000000000', 500, 'opening float for the club', 'fund-case-1')->>'treasury_after'$$,
  $$SELECT string_agg(concat_ws(':', amount, from_type, to_type, category, idempotency_key), ',') FROM public.chip_ledger$$,
  $$SELECT string_agg(concat_ws(':', op_id, action, asset, holder_type, holder_label, amount, balance_before, balance_after, supply_after, reason, performed_by_label,
      (chip_ledger_id = (SELECT id FROM public.chip_ledger WHERE idempotency_key = 'fund-case-1'))::text), ',') FROM public.ca_mint_ledger$$]),
  '1500|500:system_mint:club_treasury:mint:fund-case-1|fund-case-1:mint:chips:club:Club B:500:1000:1500:500:opening float for the club:fn_ca_fund_club:true');
SELECT t.expect(:'phase', 'fund a replayed key is a no-op', t.run_many('service_role', NULL, ARRAY[
  $$SELECT public.fn_ca_fund_club('bbbbbbbb-0000-0000-0000-000000000000', 500, 'opening float for the club', 'fund-case-2')->>'replayed'$$,
  $$SELECT public.fn_ca_fund_club('bbbbbbbb-0000-0000-0000-000000000000', 500, 'opening float for the club', 'fund-case-2')->>'replayed'$$,
  $$SELECT chip_treasury::text FROM public.clubs WHERE id = 'bbbbbbbb-0000-0000-0000-000000000000'$$]), 'false|true|1500');
SELECT t.expect(:'phase', 'fund RESTRICTED a funding over the per-operation ceiling is refused before it writes', t.run_many('service_role', NULL, ARRAY[
  $$SELECT public.fn_ca_fund_club('bbbbbbbb-0000-0000-0000-000000000000', 10000000.01, 'a deliberate large batch', 'fund-case-3')->>'ok'$$]), 'ERROR P0403');
SELECT t.expect(:'phase', 'fund RESTRICTED a funding over the rolling 24-hour ceiling is refused before it writes', t.run_many('service_role', NULL, ARRAY[
  $$WITH i AS (INSERT INTO public.ca_mint_ledger (op_id, action, asset, amount) VALUES ('earlier', 'mint', 'chips', 20000000) RETURNING 1) SELECT count(*)::text FROM i$$,
  $$SELECT public.fn_ca_fund_club('bbbbbbbb-0000-0000-0000-000000000000', 5000000.01, 'a deliberate large batch', 'fund-case-4')->>'ok'$$]), '1|ERROR P0403');
SELECT t.expect(:'phase', 'fund a baseline register row does not count towards the rolling ceiling', t.run_many('service_role', NULL, ARRAY[
  $$WITH i AS (INSERT INTO public.ca_mint_ledger (op_id, action, asset, amount, origin) VALUES ('baseline', 'mint', 'chips', 20000000, 'baseline') RETURNING 1) SELECT count(*)::text FROM i$$,
  $$SELECT public.fn_ca_fund_club('bbbbbbbb-0000-0000-0000-000000000000', 6000000, 'a deliberate large batch', 'fund-case-5')->>'ok'$$]), '1|true');
