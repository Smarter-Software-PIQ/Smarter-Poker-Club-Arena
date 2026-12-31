-- One union week: six clubs, each with an owner, a super agent, his agent and that agent's zero percent sub agent,
-- and eight players. Written in replica mode with the agreements the accounting history would have recorded.
\set ON_ERROR_STOP 1
set client_min_messages=error;
set session_replication_role=replica;
select rr.onion('U',0);
insert into clubs(id,club_id,name,owner_id,union_id,is_union) values(rr.u('U'),991999,'Union games',rr.u('U.boss'),rr.u('U'),true);
insert into profiles(id,username) values('47965354-0e56-43ef-931c-ddaab82af765','report') on conflict do nothing;
insert into auth.users(id) values('47965354-0e56-43ef-931c-ddaab82af765') on conflict do nothing;
do $$declare c int;p int;k text;up text;begin for c in 1..6 loop k:='C'||c;
 perform rr.club(k); if c%2=1 then perform rr.owner_agent(k,0.20); end if;
 perform rr.agent(k,k||'.SA',null,0.30,'super_agent'); perform rr.agent(k,k||'.AG',k||'.SA',0.20,'agent'); perform rr.agent(k,k||'.SUB',k||'.AG',0,'sub_agent');
 for p in 1..8 loop up:=case p%5 when 0 then null when 1 then '.owner' when 2 then '.SA' when 3 then '.AG' else '.SUB' end;
  perform rr.member(k,k||'.P'||p,k||up,case p%5 when 0 then 0.05 when 1 then 0.27 when 2 then 0.13 when 3 then 0.09 else 0.45 end); end loop;end loop;end$$;
insert into accounting_agreement_history(entity_type,entity_key,club_id,union_id,subject_user_id,event_type,observed_at,transaction_id,after_terms)
  select 'union_clubs',id::text,club_id,null::uuid,null::uuid,'baseline',now(),txid_current(),to_jsonb(c) from union_clubs c
  union all select 'club_members',club_id||':'||user_id,club_id,null,user_id,'baseline',now(),txid_current(),to_jsonb(m) from club_members m
  union all select 'agents',id::text,club_id,null,user_id,'baseline',now(),txid_current(),to_jsonb(a) from agents a;
set session_replication_role=origin;
