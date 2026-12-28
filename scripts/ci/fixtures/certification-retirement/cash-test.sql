BEGIN;
DO $test$
DECLARE cid uuid:=gen_random_uuid(); uid uuid:=gen_random_uuid(); fid uuid:=gen_random_uuid(); hid uuid:=gen_random_uuid(); bid uuid:=gen_random_uuid(); resp jsonb; n int;
BEGIN
insert into clubs(id,name,description,asset,is_public,lifecycle_status,owner_id,chip_treasury,promo_balance)
values(cid,'Cert RH 12345678','River squeeze certification (reserved certification accounts only)','chips',false,'active',uid,99699.69,.01);
insert into club_creation_requests(club_id,user_id) values(cid,uid);
insert into club_welcome_package_receipts(club_id,actor_id) values(cid,uid);
insert into auth.users(id,email) values(uid,'ca-customization-cert-postdeploy-native@example.invalid');
insert into profiles(id,email,role,status) select id,email,'user','active' from auth.users where id=uid;
insert into club_members(club_id,user_id,role,chip_balance,promo_balance,credit_used,credit_limit,held_chips,locked_chips) values(cid,uid,'owner',0,0,0,0,0,0);
insert into tables(id,name,club_id,status) values(fid,'Cert RH',cid,'closed');
insert into hand_history(id,table_id,hand_number,ended_at,bbj_amount,rake_amount) values(hid,fid,7,now(),.06,.25);
insert into bbj_pools(id,club_id,main_balance,backup_balance,promo_balance,status,total_contributed,total_paid_out,hit_count) values(bid,cid,100.03,.02,0,'active',.06,0,0);
insert into bbj_contributions(pool_id,table_id,hand_id,club_id,hand_number,amount,main_portion,backup_portion,promo_portion) values(bid,fid,hid,cid,7,.06,.03,.02,.01);
insert into ca_mint_ledger(op_id,holder_type,holder_id,asset,action,amount,balance_before,balance_after) values('club-opening-grant:'||cid,'club',cid,'chips','mint',100000,0,100000);
insert into chip_transactions(club_id,transaction_type,amount,balance_after,metadata) values(cid,'club_opening_grant',100000,100000,jsonb_build_object('mint_op_id','club-opening-grant:'||cid));
insert into chip_ledger(club_id,performed_by,category,amount,from_type,to_type,to_label,from_entity_id,to_entity_id,table_id) values
(cid,uid,'mint',100000,'issuance_reserve','club_treasury',null,null,cid,null),
(cid,uid,'burn',.25,'table_stack','chip_retirement',null,fid,null,fid),
(cid,uid,'bbj_contribution',.03,'table_stack','bbj_pool','bbj_pools.main_balance',fid,bid,fid),
(cid,uid,'bbj_contribution',.02,'table_stack','bbj_pool','bbj_pools.backup_balance',fid,bid,fid),
(cid,uid,'bbj_contribution',.01,'table_stack','bbj_pool','bbj_pools.promo_balance',fid,bid,fid),
(cid,uid,'promo',.01,'bbj_pool','promo_wallet',null,bid,cid,null);
begin
 update auth.users set email='real@example.invalid' where id=uid;
 perform fn_ca_retire_cash_fixture(cid);
 raise exception 'unreserved identity accepted';
exception when raise_exception then if sqlerrm<>'Fixture membership or custody refused' then raise;end if;end;
begin
 update clubs set is_public=true where id=cid;
 perform fn_ca_retire_cash_fixture(cid);
 raise exception 'public club accepted';
exception when insufficient_privilege then null;end;
begin
 update bbj_contributions set amount=.05 where pool_id=bid;
 perform fn_ca_retire_cash_fixture(cid);
 raise exception 'bad amount accepted';
exception when raise_exception then if sqlerrm<>'Unreconciled certification jackpot' then raise;end if;end;
begin
 update club_members set held_chips=1 where user_id=uid;
 perform fn_ca_retire_cash_fixture(cid);
 raise exception 'custody accepted';
exception when raise_exception then if sqlerrm<>'Fixture membership or custody refused' then raise;end if;end;
begin
 update chip_ledger set to_label='bbj_pools.main_balance' where club_id=cid and to_label='bbj_pools.backup_balance';
 perform fn_ca_retire_cash_fixture(cid);
 raise exception 'wrong ledger destination accepted';
exception when raise_exception then if sqlerrm<>'Fixture opening grant or posted charges disagree' then raise;end if;end;
begin
 insert into bbj_payouts values(bid);
 perform fn_ca_retire_cash_fixture(cid);
 raise exception 'paid jackpot accepted';
exception when raise_exception then if sqlerrm<>'Unreconciled certification jackpot' then raise;end if;end;
resp:=fn_ca_retire_cash_fixture(cid);
if (resp->>'drop_retired')::numeric is distinct from .06
 or (resp->>'treasury_retired')::numeric is distinct from 99999.69
 or (resp->>'rake_already_retired')::numeric is distinct from .25
 or (select sum(amount) from chip_ledger where category='burn' and club_id=cid) is distinct from 100000
 or (select amount from bbj_contributions where pool_id=bid) is distinct from .06 then raise exception 'cash reconciliation failed';end if;
raise notice 'settled %',resp->>'drop_retired';
select count(*) into n from chip_ledger where club_id=cid;
if (fn_ca_retire_cash_fixture(cid)->>'already_retired') is distinct from 'true' or n<>(select count(*) from chip_ledger where club_id=cid) then raise exception 'replay';end if;
END $test$;
ROLLBACK;
