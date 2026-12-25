-- What fn_cashier_cashout_transition reaches, cut to the columns it reads and writes.
-- The function itself is taken from its migration, never copied here.
alter table profiles add column if not exists display_name text;
alter table clubs add column if not exists chip_treasury numeric default 0, add column if not exists settings jsonb,
  add column if not exists union_id uuid, add column if not exists updated_at timestamptz;
alter table club_members add column if not exists role text default 'player', add column if not exists agent_id uuid, add column if not exists updated_at timestamptz;
alter table cashout_requests add column if not exists agent_id uuid, add column if not exists player_note text, add column if not exists agent_note text,
  add column if not exists acknowledged_at timestamptz, add column if not exists completed_at timestamptz, add column if not exists cancelled_at timestamptz, add column if not exists updated_at timestamptz;
alter table chip_ledger add column if not exists idempotency_key text;
alter table chip_transactions add column if not exists id uuid, add column if not exists related_cashout_id uuid, add column if not exists created_at timestamptz;
create unique index if not exists agents_one_per_club on agents(club_id,user_id);
create table if not exists chip_escrow(id uuid primary key,cashout_request_id uuid,club_id uuid,player_id uuid,amount numeric,table_id uuid,locked_at timestamptz,released_at timestamptz,release_type text);
create table if not exists club_cashout_escalations(cashout_id uuid primary key);
create table if not exists settlement_invoices(id uuid primary key,club_id uuid,invoice_type text,from_entity_type text,from_entity_id text,to_entity_type text,to_entity_id text,gross_amount numeric,net_amount numeric,deductions numeric,breakdown jsonb,status text,chips_transferred boolean,transferred_at timestamptz,source_ledger_id uuid,notes text,created_at timestamptz,updated_at timestamptz);
create table if not exists accounting_cashier_events(id uuid primary key,contract_version int,cashout_id uuid,escrow_id uuid,source_transaction_id uuid,source_ledger_id uuid,invoice_id uuid,event_slot text,event_kind text,hold_event_id uuid,hold_invoice_id uuid,club_id uuid,player_id uuid,assigned_agent_id uuid,actor_user_id uuid,actor_role text,ledger_actor_user_id uuid,issuer_representative_id uuid,issuer_name text,player_name text,audience_user_ids uuid[],op_id uuid,operation_fingerprint jsonb,accepted_note text,transaction_note text,amount numeric,ledger_from_type text,ledger_from_entity_id uuid,ledger_to_type text,ledger_to_entity_id uuid,wallet_owner_id uuid,wallet_before numeric,wallet_after numeric,occurred_at timestamptz,issued_at timestamptz);
create or replace function desk_role(p_user uuid) returns text language sql stable as $$
 select case when exists(select 1 from clubs c where c.id=cl() and c.owner_id=p_user) then 'owner' else (select m.role from club_members m where m.user_id=p_user and m.club_id=cl()) end$$;
create or replace function fn_club_bank_role(uuid,uuid) returns text language sql stable as 'select desk_role($2)';
create or replace function fn_club_notice_role(uuid,uuid) returns text language sql stable as 'select desk_role($2)';
create or replace function fn_club_cashier_can_transact(uuid,uuid,uuid) returns boolean language sql as 'select true';
create or replace function fn_cashier_lock_authority(uuid,uuid,uuid,uuid) returns void language sql as 'select';
create or replace function fn_ca_resolve_club_cashout_caps_internal(uuid) returns jsonb language sql as $$select '{}'::jsonb$$;
create or replace function fn_ensure_agent_row(p_club uuid,p_user uuid,p_role text) returns uuid language sql as $$
 insert into agents(id,club_id,user_id,agent_wallet_balance) values(gen_random_uuid(),p_club,p_user,0) on conflict(club_id,user_id) do update set updated_at=now() returning id$$;
-- Production's wallet triggers write one leg for each declared move; so does this.
drop function if exists fn_ca_declare_ledger(text,text,uuid,uuid,text,text[]);
create function fn_ca_declare_ledger(p_category text,p_counterparty text,p_entity uuid,p_settlement uuid,p_key text,p_skip text[]) returns void language plpgsql as $$begin
 perform set_config('app.ledger_category',p_category,true); perform set_config('app.ledger_counterparty',p_counterparty,true);
 perform set_config('app.ledger_counterparty_entity',p_entity::text,true); perform set_config('app.ledger_idempotency_key',p_key,true); end$$;
create or replace function desk_leg() returns trigger language plpgsql as $$
declare k text:=current_setting('app.ledger_idempotency_key',true); e uuid; w text; d numeric; begin
 if coalesce(k,'')='' or coalesce(current_setting('app.ledger_counterparty',true),'')<>'escrow' then return new; end if;
 e:=current_setting('app.ledger_counterparty_entity',true)::uuid;
 if tg_table_name='agents' then w:='agent_wallet'; d:=new.agent_wallet_balance-old.agent_wallet_balance; else w:='player_wallet'; d:=new.chip_balance-old.chip_balance; end if;
 insert into chip_ledger(id,from_type,from_entity_id,to_type,to_entity_id,category,amount,club_id,performed_by,status,created_at,idempotency_key)
  values(gen_random_uuid(),case when d<0 then w else 'escrow' end,case when d<0 then new.user_id else e end,case when d<0 then 'escrow' else w end,case when d<0 then e else new.user_id end,
   current_setting('app.ledger_category',true),abs(d),new.club_id,new.user_id,'posted',clock_timestamp(),k); return new; end$$;
create trigger desk_leg_player after update of chip_balance on club_members for each row execute function desk_leg();
create trigger desk_leg_agent after update of agent_wallet_balance on agents for each row execute function desk_leg();
create or replace function fn_cashier_event_payload(e accounting_cashier_events) returns jsonb language sql as $$select jsonb_build_object('event_id',e.id)$$;
create or replace function fn_cashier_operation_receipt(p_event uuid,p_replayed boolean) returns jsonb language sql as $$
 select jsonb_build_object('success',true,'replayed',p_replayed,'cashout_id',e.cashout_id,'event_kind',e.event_kind,'amount',e.amount) from accounting_cashier_events e where e.id=p_event$$;
-- The three doors the app presses, as the signed-in person.
create or replace function d_as(l text) returns void language sql as $$select set_config('lab.me',lu(l)::text,false)$$;
create or replace function d_ask(l text,a numeric) returns jsonb language plpgsql as $$begin perform d_as(l); return fn_cashier_cashout_transition('hold',cl(),null,a,lu(l),gen_random_uuid(),null); end$$;
create or replace function d_decide(who text,l text,act text) returns jsonb language plpgsql as $$declare r cashout_requests; begin
 select * into r from cashout_requests where player_id=lu(l) and status='pending'; perform d_as(who);
 return fn_cashier_cashout_transition(act,cl(),r.id,r.amount,lu(who),gen_random_uuid(),null); end$$;
