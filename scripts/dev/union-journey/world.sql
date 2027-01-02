-- THE INVENTED PEOPLE AND THE HAND. A hand goes through the same three database steps the engine takes: keep it, commit
-- it, settle what it owes (rake, commission, promo). Everybody here is made up. Used by run.sh.
\set ON_ERROR_STOP 1
SET client_min_messages=warning;
CREATE SCHEMA j;
CREATE FUNCTION j.u(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$ SELECT ('00000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid $$;
CREATE FUNCTION j.as_user(u uuid) RETURNS void LANGUAGE sql AS $$ SELECT set_config('request.jwt.claims', jsonb_build_object('sub',u,'role','authenticated','session_id',md5('s'||u)::uuid)::text,false) $$;
CREATE FUNCTION j.engine() RETURNS void LANGUAGE sql AS $$ SELECT set_config('request.jwt.claims','{"role":"service_role"}',false) $$;
GRANT USAGE ON SCHEMA j TO PUBLIC;
SET session_replication_role=replica;
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT c.oid::regclass AS t FROM pg_index i JOIN pg_class c ON c.oid=i.indrelid JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum=i.indkey[0]
     WHERE i.indisprimary AND i.indnkeyatts=1 AND a.atttypid='boolean'::regtype AND c.relnamespace IN ('public'::regnamespace,'smarter_private'::regnamespace)
       AND NOT EXISTS (SELECT 1 FROM pg_attribute n WHERE n.attrelid=c.oid AND n.attnum>0 AND NOT n.attisdropped AND n.attnotnull AND NOT n.atthasdef)
  LOOP BEGIN EXECUTE format('INSERT INTO %s DEFAULT VALUES ON CONFLICT DO NOTHING',r.t); EXCEPTION WHEN OTHERS THEN NULL; END; END LOOP;
END $$;
INSERT INTO ca_emergency_stops (path) VALUES ('tournament_registration'),('positive_issuance'),('cashout') ON CONFLICT DO NOTHING;
INSERT INTO accounting_cash_accrual_cutover(starts_at) VALUES ('2026-10-01') ON CONFLICT (singleton) DO UPDATE SET starts_at='2026-10-01';
INSERT INTO accounting_tournament_fee_cutover(starts_at) VALUES ('2026-10-01') ON CONFLICT DO NOTHING;
INSERT INTO ca_chip_store_coverage (store,treatment,counted_by,notes) SELECT s,'counted','copy','invented' FROM pg_constraint c, regexp_matches(pg_get_constraintdef(c.oid),'''([a-z_]+)''::text','g') m, unnest(m) s WHERE c.conname='chip_ledger_from_type_check' ON CONFLICT DO NOTHING;
INSERT INTO auth.users(id,email,created_at) SELECT j.u(n),'u'||n||'@example.invalid',now()-interval '90 days' FROM generate_series(1,40) n UNION ALL SELECT '2d1cd6c3-5700-4af9-a271-d4863fdab20d','system@example.invalid',now();
INSERT INTO auth.sessions(id,user_id,created_at) SELECT md5('s'||j.u(n))::uuid,j.u(n),now() FROM generate_series(1,40) n;
INSERT INTO profiles(id,username,is_horse,created_at) SELECT j.u(n),'player'||n,n BETWEEN 21 AND 40,now()-interval '90 days' FROM generate_series(1,40) n UNION ALL SELECT '2d1cd6c3-5700-4af9-a271-d4863fdab20d','system',false,now();
INSERT INTO smarter_private.weekly_payout_phase_configuration(singleton,installed_at,cutover_period_end) VALUES (true,'2026-10-29','2026-11-02T08:00:00Z') ON CONFLICT DO NOTHING;
INSERT INTO smarter_private.weekly_payout_rounds_config(singleton,enabled,report_user_id) VALUES (true,true,j.u(1)) ON CONFLICT (singleton) DO UPDATE SET enabled=true;
INSERT INTO public.union_pnl_weekly_capture(singleton,captured_at,contract_version) VALUES (true,'2027-01-01',1) ON CONFLICT DO NOTHING;
INSERT INTO public.union_pnl_inventory_capture(singleton,captured_at,contract_version,source_counts) VALUES (true,'2027-01-01',1,'{}') ON CONFLICT DO NOTHING;
SET session_replication_role=origin;
CREATE FUNCTION j.hand(p_table uuid, p_number bigint, p_won numeric, p_rake numeric, p_bbj numeric DEFAULT 0) RETURNS jsonb LANGUAGE sql STABLE AS $$
  WITH s AS (SELECT ts.*, t.club_id AS tclub, t.big_blind bb, row_number() OVER (ORDER BY seat_number) AS k FROM public.table_seats ts JOIN public.tables t ON t.id=ts.table_id WHERE ts.table_id=p_table AND ts.left_at IS NULL),
       d AS (SELECT *, CASE k WHEN 1 THEN p_won-p_rake-p_bbj WHEN 2 THEN -p_won ELSE 0 END AS net FROM s),
       c AS (SELECT jsonb_object_agg(user_id,p_won) AS m FROM d WHERE k<=2)
  SELECT jsonb_build_object('p_bbj',p_bbj,'p_hand_number',p_number,'p_inflow',0,'p_instance_id','j','p_lease_generation',md5('lease')::uuid,'p_rake',p_rake,'p_ref','j','p_table_id',p_table,'p_units','[]'::jsonb,
    'p_stacks',(SELECT jsonb_agg(jsonb_build_object('user_id',user_id,'seat_id',id,'seat_joined_at',joined_at,'stack_before',stack,'stack',stack+net) ORDER BY k) FROM d),
    'p_hand_row',jsonb_build_object('id',md5('hand'||p_table||p_number)::uuid,'table_id',p_table,'hand_number',p_number,'tournament_id',NULL,'actions','[]'::jsonb,'pot_size',p_won*2,'big_blind',(SELECT max(bb) FROM s),'small_blind',1,
      'game_variant','nlh','community_cards','[]'::jsonb,'winners','[]'::jsonb,
      'players',(SELECT jsonb_agg(jsonb_build_object('userId',user_id,'seat',seat_number,'startingStack',stack,'endingStack',stack+net)) FROM d),
      '_accepted_post_commit_facts',jsonb_build_object('contributions',(SELECT m FROM c),'returned_uncalled','{}'::jsonb,'insurance','[]'::jsonb)),
    'p_post_commit_obligations',jsonb_build_object('version',1,'insurance','[]'::jsonb,
      'rake',CASE WHEN p_rake>0 THEN jsonb_build_object('amount',p_rake,'club_id',(SELECT max(tclub::text) FROM s),'bbj',p_bbj,'pot',p_won*2,'num_players',(SELECT count(*) FROM s),'tournament_id',NULL,'contributions',(SELECT m FROM c),'returned_uncalled','{}'::jsonb,'method','WEIGHTED_CONTRIBUTED') END,
      'bbj_contribution',CASE WHEN p_bbj>0 THEN jsonb_build_object('amount',p_bbj,'big_blind',(SELECT max(bb) FROM s),'club_id',(SELECT max(tclub::text) FROM s)) END,
      'time_banks',(SELECT jsonb_agg(jsonb_build_object('user_id',user_id,'seat_id',id,'seat_joined_at',joined_at,'uses_remaining',time_bank_uses_remaining,'seconds_remaining',time_bank_remaining)) FROM d),
      'promo_playthrough',(SELECT jsonb_agg(jsonb_build_object('club_id',tclub,'user_id',user_id,'wagered',p_won)) FROM d WHERE k<=2),
      'pending_addons','{"enabled": true, "max_buy_in": null}'::jsonb)) $$;
CREATE PROCEDURE j.deal(p_table uuid, p_number bigint, p_won numeric, p_rake numeric, p_bbj numeric DEFAULT 0) LANGUAGE plpgsql AS $$
DECLARE r jsonb; h uuid:=md5('hand'||p_table||p_number)::uuid; b jsonb; s uuid;
BEGIN
  INSERT INTO public.engine_table_leases(table_id,instance_id,lease_generation,protocol_version,heartbeat_at) VALUES (p_table,'j',md5('lease')::uuid,2,clock_timestamp()+interval '1 day')
   ON CONFLICT (table_id) DO UPDATE SET heartbeat_at=clock_timestamp()+interval '1 day';
  r:=public.fn_ca_retain_hand_submission(j.hand(p_table,p_number,p_won,p_rake,p_bbj));
  IF r IS NULL THEN RAISE EXCEPTION 'retain'; END IF;
  SELECT submission_id INTO s FROM smarter_private.hand_submissions WHERE table_id=p_table AND hand_number=p_number;
  COMMIT;
  r:=public.fn_ca_commit_hand_submission(s,'j',md5('lease')::uuid);
  IF r->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'commit %',r; END IF;
  COMMIT;
  r:=public.fn_ca_process_hand_post_commit_obligations(h);
  IF r->>'ok' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'post %',r; END IF;
  COMMIT;
  IF p_rake>0 THEN
    b:=public.fn_ca_bank_pending_cash_rake(h);
    IF b->>'status'<>'banked' THEN RAISE EXCEPTION 'bank %',b; END IF;
    b:=public.fn_accrue_cash_hand_commissions(h);
    IF b->>'status' IS DISTINCT FROM 'accrued' THEN RAISE EXCEPTION 'accrue %',b; END IF;
  END IF;
END $$;
CREATE FUNCTION j.chips() RETURNS numeric LANGUAGE sql STABLE AS $$
 SELECT (SELECT sum(coalesce(chip_treasury,0)+coalesce(promo_balance,0)+coalesce(insurance_balance,0)+coalesce(chip_pool,0)) FROM public.clubs)
 +(SELECT coalesce(sum(coalesce(chip_balance,0)+coalesce(promo_balance,0)+coalesce(held_chips,0)+coalesce(locked_chips,0)),0) FROM public.club_members)
 +(SELECT coalesce(sum(coalesce(business_balance,0)+coalesce(player_balance,0)+coalesce(promo_balance,0)),0) FROM public.agents)
 +(SELECT coalesce(sum(balance),0) FROM public.spin_bonus_pools)+(SELECT coalesce(sum(main_balance+backup_balance+promo_balance),0) FROM public.bbj_pools)
 +(SELECT coalesce(sum(stack),0) FROM public.table_seats WHERE left_at IS NULL)
 +(SELECT coalesce(sum(chip_balance+coalesce(rake_wallet,0)+coalesce(promo_wallet,0)+coalesce(bbj_wallet,0)+coalesce(insurance_wallet,0)+coalesce(spin_reserve_wallet,0)),0) FROM public.union_wallets)
 +(SELECT coalesce(sum(amount),0) FROM public.chip_escrow WHERE released_at IS NULL) $$;
CREATE FUNCTION j.minted() RETURNS numeric LANGUAGE sql STABLE AS $$ SELECT coalesce(sum(CASE WHEN from_type IN ('issuance_reserve','system_mint') THEN amount WHEN to_type='chip_retirement' THEN -amount ELSE 0 END),0) FROM public.chip_ledger $$;
