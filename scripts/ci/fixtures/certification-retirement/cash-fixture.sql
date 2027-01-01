-- Standalone, empty database in the disposable certification cluster.
-- Model external authorities at their boundaries. The whole service RPC
-- including locking, eligibility, balance writes and replay runs unmodified.
create schema auth;
create schema smarter_private;
create function auth.role() returns text language sql as $$select 'service_role'::text$$;
create table auth.users(id uuid,email text, deleted_at timestamptz);
create table profiles(id uuid,email text,role text,status text,is_admin bool default false);
create table clubs(id uuid primary key,name text,description text,asset text,is_public bool,lifecycle_status text,owner_id uuid,chip_treasury numeric,promo_balance numeric,union_id uuid,is_union bool,is_platform bool,updated_at timestamptz);
create table club_creation_requests(club_id uuid,user_id uuid);
create table club_welcome_package_receipts(club_id uuid,actor_id uuid);
create table club_welcome_reset_receipts(club_id uuid primary key,actor_id uuid,result jsonb);
create table union_clubs(club_id uuid,union_id uuid);
create table agents(club_id uuid);
create table club_members(club_id uuid,user_id uuid,role text,chip_balance numeric,promo_balance numeric,credit_used numeric,credit_limit numeric,held_chips numeric,locked_chips numeric);
create table tables(id uuid,name text,club_id uuid,status text,tournament_id uuid);
create table table_seats(table_id uuid,user_id uuid,left_at timestamptz);
create table hand_history(id uuid,table_id uuid,hand_number int,ended_at timestamptz,bbj_amount numeric,rake_amount numeric,tournament_id uuid);
create table hand_bank_obligation_pending(table_id uuid);
create table cash_rake_pending(table_id uuid);
create table hand_wallet_return_pending(club_id uuid);
create table tournaments(id uuid,club_id uuid);
create table tournament_players(tournament_id uuid);
create table bbj_pools(id uuid,club_id uuid,main_balance numeric,backup_balance numeric,promo_balance numeric,status text,total_contributed numeric,total_paid_out numeric,hit_count integer,union_id uuid,merged_into_pool_id uuid,updated_at timestamptz);
create table bbj_payouts(pool_id uuid);
create table bbj_contributions(pool_id uuid,table_id uuid,hand_id uuid,club_id uuid,hand_number int,amount numeric,main_portion numeric,backup_portion numeric,promo_portion numeric);
create table ca_mint_ledger(op_id text,holder_type text,holder_id uuid,asset text,action text,amount numeric,balance_before numeric,balance_after numeric);
create table chip_transactions(club_id uuid,transaction_type text,amount numeric,balance_after numeric,metadata jsonb);
create table chip_ledger(club_id uuid,performed_by uuid,category text,amount numeric,from_type text,to_type text,to_label text,from_entity_id uuid,to_entity_id uuid,table_id uuid,status text default 'posted');
create function fn_platform_frozen() returns boolean language sql as $$select false$$;
create function fn_ca_lock_settlement_lane_for_club(uuid) returns void language plpgsql as $$begin return;end$$;
create function fn_ca_ledger_declaration_save(text[]) returns jsonb language sql as $$select '{}'::jsonb$$;
create function fn_ca_declare_ledger(text,text,uuid,text,text,text) returns void language plpgsql as $$
begin
 if $1 <> 'burn' or $2 <> 'chip_retirement' then raise exception 'unexpected destination';end if;
 perform set_config('test.burn','yes',true);
end$$;
create function fn_ca_ledger_declaration_restore(jsonb) returns void language plpgsql as $$begin perform set_config('test.burn','no',true);end$$;
create function record_burn() returns trigger language plpgsql as $$
declare amount_left numeric; target uuid;
begin
 if current_setting('test.burn',true)='yes' then
   if tg_table_name='clubs' then
     target:=new.id;
     amount_left:=old.promo_balance-new.promo_balance+old.chip_treasury-new.chip_treasury;
   else
     target:=new.club_id;
     amount_left:=old.main_balance-new.main_balance+old.backup_balance-new.backup_balance;
   end if;
   insert into chip_ledger(club_id,category,amount,to_type) values(target,'burn',amount_left,'chip_retirement');
 end if;
 return new;
end$$;
create trigger burn after update on clubs for each row execute function record_burn();
create trigger burn after update on bbj_pools for each row execute function record_burn();
create function smarter_private.unwind_cash_fixture(uuid,uuid,numeric) returns jsonb language plpgsql as $$
declare r jsonb:=jsonb_build_object('ok',true,'certification_cash_drop',$3);
begin
 if not exists(select from bbj_pools where club_id=$1 and main_balance=100 and backup_balance=0 and total_contributed=$3)
   or not exists(select from clubs where id=$1 and promo_balance=0) then raise exception 'invalid residual';end if;
 insert into club_welcome_reset_receipts select id,owner_id,r from clubs where id=$1;
 update clubs set chip_treasury=chip_treasury+300 where id=$1;
 return r;
end$$;
create function fn_club_retirement_impact(uuid) returns jsonb language sql as $$
 select jsonb_build_object('wallet_chips',chip_treasury,'open_obligations',0,'diamonds',0,'inventory_items',0,'running_tables',0,'active_tournaments',0) from clubs where id=$1
$$;
create function fn_retire_settled_club(uuid,text,text) returns jsonb language sql as $$
 update clubs set lifecycle_status='retired' where id=$1 and chip_treasury=0 returning jsonb_build_object('success',true,'club_id',id)
$$;
create table cash_hand_participant_manifests(table_id uuid);
create table ca_certification_vip_grants(user_id uuid,op_id text,operator text,ended_at timestamptz);
