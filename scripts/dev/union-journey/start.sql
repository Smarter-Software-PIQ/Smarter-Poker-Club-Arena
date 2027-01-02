-- A union with one club, and a standalone club with an owner, an agent, his player and four others: money sent down the
-- ladder, one cash game, two raked hands.
\set ON_ERROR_STOP 1
\pset footer off
set client_min_messages=warning;
select set_config('app.club_membership_source','join_club',false) \g /dev/null
INSERT INTO clubs(id,name,owner_id,club_id,slug,is_union,asset,chip_treasury) VALUES (j.u(900),'Union House',j.u(1),90001,'uh',true,'chips',0);
INSERT INTO clubs(id,name,owner_id,club_id,slug,is_union,asset) VALUES (j.u(901),'Sibling',j.u(3),90002,'sib',false,'chips');
INSERT INTO clubs(id,name,owner_id,club_id,slug,is_union,asset) VALUES (j.u(902),'Crossing',j.u(2),90003,'cross',false,'chips');
INSERT INTO club_members(club_id,user_id,role,status,chip_balance) VALUES (j.u(900),j.u(1),'owner','active',0),(j.u(901),j.u(3),'owner','active',0),(j.u(902),j.u(2),'owner','active',0) ON CONFLICT DO NOTHING;
INSERT INTO club_members(club_id,user_id,role,status,chip_balance) SELECT j.u(902),j.u(n),'player','active',0 FROM generate_series(10,15) n;
INSERT INTO club_members(club_id,user_id,role,status,chip_balance) SELECT j.u(901),j.u(n),'player','active',0 FROM generate_series(16,19) n;
INSERT INTO union_creators(user_id) VALUES (j.u(1)) ON CONFLICT DO NOTHING;
INSERT INTO unions(id,name,owner_id) VALUES (j.u(900),'Test Union',j.u(1));
INSERT INTO union_wallets(union_id,chip_balance) VALUES (j.u(900),0) ON CONFLICT DO NOTHING;
\echo == roles
select j.as_user(j.u(2)) \g /dev/null
select fn_club_set_member_role(j.u(902),j.u(10),'agent',NULL,0.3,NULL,false,500);
select fn_agent_attach_player(j.u(902),j.u(10),j.u(11));
select fn_club_bank_send(j.u(902),j.u(10),1000,'agent_wallet',NULL,gen_random_uuid());
select fn_club_bank_send(j.u(902),j.u(12),500,'player_wallet',NULL,gen_random_uuid())->>'success';
select fn_club_bank_send(j.u(902),j.u(13),500,'player_wallet',NULL,gen_random_uuid())->>'success';
select j.as_user(j.u(10)) \g /dev/null
select fn_agent_wallet_send(j.u(902),j.u(11),400,'player_wallet',NULL,gen_random_uuid())->>'success';
select j.chips(), j.minted();

\echo == game
select j.as_user(j.u(2)) \g /dev/null
select fn_cash_game_create(j.u(902),'classic','nlh',1,2,9)->>'table_id' as t \gset
select j.engine() \g /dev/null
select atomic_table_buyin(j.u(11),:'t',1,200,false,j.u(902),gen_random_uuid());
select atomic_table_buyin(j.u(12),:'t',2,200,false,j.u(902),gen_random_uuid());
update tables set status='running' where id=:'t';
call j.deal(:'t',1000101,20,2);
call j.deal(:'t',1000102,20,2);
select user_id,stack from table_seats where left_at is null;
select player_id,club_id,coordinator_union_id,rake_credit from accounting_cash_rake_sources;
select j.chips(), j.minted();
