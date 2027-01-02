-- One raked hand of 20 with 2 of rake, between the same two players, at a game :owner makes in :host.
\set ON_ERROR_STOP 1
set client_min_messages=warning;
select j.engine() \g /dev/null
select fn_ca_fund_club(j.u(902),1000,'journey funding',:'tag')->>'ok';
select j.as_user(j.u(2)) \g /dev/null
select fn_club_bank_send(j.u(902),j.u(11),300,'player_wallet',NULL,gen_random_uuid())->>'success',fn_club_bank_send(j.u(902),j.u(12),300,'player_wallet',NULL,gen_random_uuid())->>'success';
select j.as_user(:'owner') \g /dev/null
select fn_cash_game_create(:'host','classic','nlh',:sb,:bb,9) as g \gset
select :'g'::jsonb->>'ok', :'g'::jsonb->>'error';
select :'g'::jsonb->>'table_id' as t \gset
select club_id,union_id from tables where id=:'t';
select j.engine() \g /dev/null
select atomic_table_buyin(j.u(11),:'t',1,100,false,j.u(902),gen_random_uuid());
select atomic_table_buyin(j.u(12),:'t',2,100,false,j.u(902),gen_random_uuid());
update tables set status='running' where id=:'t';
call j.deal(:'t',:n,20,2);
select atomic_table_cashout(j.u(11),:'t',1), atomic_table_cashout(j.u(12),:'t',2);
select club_id,coordinator_union_id,sum(rake_credit) from accounting_cash_rake_sources group by 1,2;
select j.chips(), j.minted();
