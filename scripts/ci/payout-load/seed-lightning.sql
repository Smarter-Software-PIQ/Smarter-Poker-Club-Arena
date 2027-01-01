set client_min_messages=error;
set session_replication_role=replica;
update tables set cluster_id=load.id('game 1') where club_id=load.id('union');
update cash_games set template_name='action',ruleset_snapshot='{"template":"action"}',cluster_mode='lightning',lightning_enabled=true,cluster_epoch=1 where id=load.id('game 1');
insert into cash_cluster_epoch(cluster_id,epoch,mode) values(load.id('game 1'),1,'lightning');
set session_replication_role=origin;
-- A dealt Lightning hand: four of the seated players, the last one gone by a fast fold.
create sequence load.ln_no start 7000001;
create function load.ln_deal(p_name text,put numeric,rake numeric,bbj numeric) returns jsonb language plpgsql as $$
declare h uuid:=load.id(p_name);i uuid:=load.id('i '||p_name);p record;n int:=0;res jsonb:='[]';win uuid;begin
 perform set_config('session_replication_role','replica',true);
 insert into lightning_instance(id,cluster_id,cluster_epoch,state,hand_id,target_size,max_size,created_at,started_at,deadline_at) values(i,load.id('game 1'),1,'dealing',h,4,6,now(),now(),now()+interval '1 hour');
 insert into lightning_hand(hand_id,cluster_id,cluster_epoch,lightning_instance_id,formed_at,participants_locked_at,player_count,rules_version,matcher_version,blind_algorithm_version,lightning_version,rake_version,hand_number,host_table_id)
  values(h,load.id('game 1'),1,i,now(),now(),4,'1','1','1','1','1',nextval('load.ln_no'),load.id('table 1'));
 for p in select s.user_id,s.stack from table_seats s where s.left_at is null order by md5(p_name||s.user_id) limit 4 loop n:=n+1;
  insert into lightning_hand_player(hand_id,player_id,pool_slot_id,seat,stack_before,cluster_id,cluster_epoch,fold_type,folded_at,committed_at_fold)
   values(h,p.user_id,(select id from lightning_pool_slot where player_id=p.user_id and closed_at is null limit 1),n,p.stack,load.id('game 1'),1,case n when 4 then 'fast' else 'none' end,case n when 4 then now() end,case n when 4 then 1 end);
  res:=res||jsonb_build_object('player_id',p.user_id,'stack_after',case n when 1 then p.stack-put+put*3+1-rake-bbj when 4 then p.stack-1 else p.stack-put end,'contributed',case n when 4 then 1 else put end,'won',case n when 1 then put*3+1-rake-bbj else 0 end,'fold_type',case n when 4 then 'fast' else 'none' end,'showed',n<3);
  if n=1 then win:=p.user_id; end if; end loop;
 perform set_config('session_replication_role','origin',true);
 return jsonb_build_object('hand',h,'winner',win,'results',res,'row',jsonb_build_object('pot_size',put*3+1,'small_blind',1,'big_blind',2,'game_variant','nlh','community_cards',jsonb_build_array('2c','3d','4h','5s','9c'),'winners',jsonb_build_array(jsonb_build_object('userId',win,'amount',put*3+1-rake-bbj)),'actions','[]'::jsonb,'has_human',true));end$$;
select set_config('request.jwt.claims','{"role":"service_role"}',false);
select count(atomic_table_buyin(load.id('player '||n),load.id('table '||((n-1)/6+1)),(n-1)%6+1,400,false,load.id('club'),gen_random_uuid())) from generate_series(1,24) n;
-- What the accounting inventory recorded when the tables were opened.
insert into union_pnl_inventory_events(source_name,row_id,operation,observed_at,transaction_id,after_row)
 select 'tables',t.id,'INSERT',now()-interval '1 day',pg_current_xact_id(),to_jsonb(t) from tables t where club_id=load.id('union');
