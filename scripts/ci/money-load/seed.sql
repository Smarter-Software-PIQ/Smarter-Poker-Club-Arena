-- Synthetic people, wallets, tables and events for the money load. Rows are put in place in
-- replica mode; from then on chips move only through production's own functions.
\set ON_ERROR_STOP 1
SET session_replication_role = replica;
CREATE SCHEMA load;
CREATE FUNCTION load.id(text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$SELECT md5('load '||$1)::uuid$$;
CREATE TABLE load.who AS SELECT n, load.id('player '||n) AS id FROM generate_series(1, :players) n;
INSERT INTO load.who VALUES (0, load.id('owner'));
INSERT INTO auth.users(id,email) SELECT id, 'load'||n||'@players.example' FROM load.who;
INSERT INTO auth.sessions(id,user_id) SELECT load.id('session '||n), id FROM load.who;
INSERT INTO profiles(id,username,display_name) SELECT id,'load'||n,'Load '||n FROM load.who;
INSERT INTO unions(id,name,slug,owner_id) VALUES (load.id('union'),'Load Union','load-union',load.id('owner'));
INSERT INTO union_wallets(union_id,chip_balance,rake_wallet) VALUES (load.id('union'),0,0);
INSERT INTO clubs(id,club_id,name,owner_id,union_id,chip_treasury,bbj_rake_enabled) VALUES (load.id('club'),991777,'Load Club',load.id('owner'),load.id('union'),100000,true);
-- A union's games belong to the club that carries the union's own id; the players belong to a member club.
INSERT INTO clubs(id,club_id,name,owner_id,union_id,chip_treasury,bbj_rake_enabled,is_union) VALUES (load.id('union'),991778,'Load Union Games',load.id('owner'),load.id('union'),0,true,true);
INSERT INTO club_wallets(club_id,chip_balance) VALUES (load.id('club'),0),(load.id('union'),0);
INSERT INTO club_members(club_id,user_id,role,status,chip_balance,joined_at)
  SELECT load.id('club'),id,CASE n WHEN 0 THEN 'owner' ELSE 'player' END,'active',5000,now()-interval '9 days' FROM load.who;
INSERT INTO agents(id,user_id,club_id,role,commission_rate,player_rakeback_rate,agent_wallet_balance) VALUES (load.id('agent row'),load.id('owner'),load.id('club'),'agent',0,0,1000000);
INSERT INTO bbj_pools(id,union_id,main_balance,backup_balance,promo_balance,status) VALUES (load.id('pool'),load.id('union'),0,0,0,'active');
INSERT INTO cash_games(id,club_id,union_id,name,template_name,variant,sb,bb,handedness,ruleset_snapshot,must_move)
  SELECT load.id('game '||n),load.id('union'),load.id('union'),'Load '||n,'classic','nlh',1,2,6,'{}',false FROM generate_series(1, :tables) n;
INSERT INTO tables(cluster_id,id,name,club_id,union_id,small_blind,big_blind,min_buy_in,max_buy_in,max_players,status,game_variant,game_type,current_players)
  SELECT load.id('game '||n),load.id('table '||n),'Load '||n,load.id('union'),load.id('union'),1,2,40,400,6,'waiting','nlh','cash',0 FROM generate_series(1, :tables) n;
INSERT INTO engine_table_leases(table_id,instance_id,lease_generation,protocol_version,heartbeat_at)
  SELECT id,'load-engine',load.id('lease'),2,now()+interval '1 day' FROM tables WHERE club_id=load.id('union');
SET session_replication_role = origin;
SET session_replication_role = replica;
INSERT INTO union_clubs(union_id,club_id) VALUES (load.id('union'),load.id('club')),(load.id('union'),load.id('union'));
INSERT INTO ca_bbj_policy(id,pivot_threshold,standard_main,standard_backup,pivot_main,pivot_backup,updated_at) VALUES (1,100000,0.5,0.25,0.25,0.25,now()) ON CONFLICT DO NOTHING;
-- What the accounting history would have recorded when these people and clubs joined.
INSERT INTO accounting_agreement_history(entity_type,entity_key,club_id,union_id,subject_user_id,event_type,observed_at,transaction_id,after_terms)
  SELECT 'union_clubs',id::text,club_id,NULL::uuid,NULL::uuid,'baseline',now()-interval '9 days',txid_current(),to_jsonb(c) FROM union_clubs c WHERE union_id=load.id('union')
  UNION ALL SELECT 'club_members',club_id||':'||user_id,club_id,NULL,user_id,'baseline',now()-interval '9 days',txid_current(),to_jsonb(m) FROM club_members m WHERE club_id=load.id('club')
  UNION ALL SELECT 'agents',club_id||':'||user_id,club_id,NULL,user_id,'baseline',now()-interval '9 days',txid_current(),to_jsonb(a) FROM agents a WHERE club_id=load.id('club');
SET session_replication_role = origin;
-- One finished hand at a table, as the engine would send it.
CREATE FUNCTION load.settle(t uuid, hn bigint, w uuid, put numeric, rake numeric, bbj numeric) returns jsonb language plpgsql as $$
declare st jsonb; tb jsonb; pp jsonb; con jsonb; pot numeric; h jsonb; n int;
begin
 select count(*), jsonb_object_agg(user_id, put) into n, con from table_seats where table_id=t and left_at is null;
 pot:=put*n;
 select jsonb_agg(jsonb_build_object('user_id',user_id,'seat_id',id,'seat_joined_at',joined_at,'stack_before',stack,'stack',stack-put+case when user_id=w then pot-rake-bbj else 0 end)),
        jsonb_agg(jsonb_build_object('user_id',user_id,'seat_id',id,'seat_joined_at',joined_at,'uses_remaining',3,'seconds_remaining',30)),
        jsonb_agg(jsonb_build_object('club_id',load.id('union'),'user_id',user_id,'wagered',put))
   into st,tb,pp from table_seats where table_id=t and left_at is null;
 h:=jsonb_build_object('table_id',t,'hand_number',hn,'pot_size',pot,'small_blind',1,'big_blind',2,'rake_amount',rake,'bbj_amount',bbj,'game_variant','nlh',
   'community_cards',jsonb_build_array('2c','3d','4h','5s','9c'),'winners',jsonb_build_array(jsonb_build_object('userId',w,'amount',pot-rake-bbj)),
   'players',(select jsonb_agg(jsonb_build_object('userId',user_id,'seat',seat_number,'stack',stack)) from table_seats where table_id=t and left_at is null),
   'actions','[]'::jsonb,'started_at',now(),'ended_at',now(),'has_human',true,
   '_accepted_post_commit_facts',jsonb_build_object('contributions',con,'returned_uncalled','{}'::jsonb,'insurance','[]'::jsonb));
 return jsonb_build_array(st,h,jsonb_build_object('version',1,'time_banks',tb,'promo_playthrough',pp,'insurance','[]'::jsonb,
   'pending_addons',jsonb_build_object('enabled',true,'max_buy_in',400),
   'rake',case when rake>0 then jsonb_build_object('club_id',load.id('union'),'amount',rake,'bbj',bbj,'pot',pot,'num_players',n,'contributions',con,'returned_uncalled','{}'::jsonb,'method','WEIGHTED_CONTRIBUTED','tournament_id',null) end,
   'bbj_contribution',case when bbj>0 then jsonb_build_object('club_id',load.id('union'),'amount',bbj,'big_blind',2) end),
   (select jsonb_agg(jsonb_build_object('user_id',user_id,'seat_id',id,'occupancy_id',occupancy_id,'seat_joined_at',joined_at,'stack_before',stack,'is_horse',false)) from table_seats where table_id=t and left_at is null));
end$$;
